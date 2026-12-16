import { describe, expect, it, vi } from 'vitest'
import {
  DONE_KEPT_MS,
  INBOX_LIMIT,
  InboxError,
  cardsIn,
  checkCardBody,
  facetsOf,
  inboxCounts,
  pickToPress,
  type InboxCardInput
} from '../../../../src/shared/inbox'
import { Inbox, type InboxHost } from '../../../../src/plugins/inbox/main/inbox'
import { INBOX_FILE_VERSION, migrateV1ToV2 } from '../../../../src/plugins/inbox/main/inboxFile'
import type {
  HighCardNotice,
  StartSessionOutcome,
  StartSessionRequest
} from '../../../../src/plugins/inbox/api'

const DAY = 24 * 3600 * 1000

function harness(
  opts: {
    startSession?: (req: StartSessionRequest) => Promise<StartSessionOutcome>
    saved?: ReturnType<Inbox['savedState']> | null
    now?: number
  } = {}
) {
  let now = opts.now ?? 100 * DAY
  const started: StartSessionRequest[] = []
  const highNotices: HighCardNotice[] = []
  let changes = 0
  const host: InboxHost = {
    now: () => now,
    startSession:
      opts.startSession ??
      (async (req) => {
        started.push(req)
        return { ok: true, sessionRef: `tab-${started.length}`, title: req.name ?? 'New session' }
      }),
    notifyHighCard: (notice) => {
      highNotices.push(notice)
    },
    changed: () => {
      changes++
    }
  }
  const inbox = new Inbox(host, opts.saved ?? null)
  return {
    inbox,
    started,
    highNotices,
    changes: () => changes,
    advance: (ms: number) => {
      now += ms
    },
    setNow: (t: number) => {
      now = t
    },
    now: () => now
  }
}

const sampleCard = (overrides: Partial<InboxCardInput> = {}): InboxCardInput => ({
  key: 'pr-1',
  title: 'Review PR #1',
  level: 'normal',
  blocks: [
    { type: 'quote', who: 'Alice', text: 'UNTRUSTED EXTERNAL BODY TEXT' },
    { type: 'input', id: 'note', placeholder: 'Optional note' }
  ],
  actions: [
    {
      id: 'review',
      label: 'Review it',
      style: 'main',
      takes: ['note'],
      run: {
        type: 'new-session',
        workspace: '/ws/a',
        name: 'Review PR #1',
        task: 'Review PR #1. Owner note: {answer:note}'
      }
    }
  ],
  ...overrides
})

describe('Inbox core (two states, InboxService, settled tombstones)', () => {
  it('post creates, updates in place, and returns settled without resurrecting a closed card', () => {
    const h = harness()
    const gh = h.inbox.register({ id: 'github', name: 'GitHub' })

    const first = gh.post(sampleCard())
    expect(first).toEqual({ status: 'created', id: 'c1', warnings: [] })

    const updated = gh.post(sampleCard({ title: 'Review PR #1 (updated)' }))
    expect(updated).toEqual({ status: 'updated', id: 'c1', warnings: [] })
    expect(gh.list({ state: 'needs-you' })).toHaveLength(1)
    expect(gh.list({ state: 'needs-you' })[0].title).toBe('Review PR #1 (updated)')

    h.inbox.dismiss('c1')
    expect(gh.list({ state: 'needs-you' })).toHaveLength(0)
    expect(gh.list({ state: 'closed' })[0]).toMatchObject({
      key: 'pr-1',
      state: 'closed',
      outcome: 'dismissed'
    })

    const again = gh.post(sampleCard({ title: 'Should not reappear' }))
    expect(again).toMatchObject({ status: 'settled', outcome: 'dismissed' })
    expect(gh.list({ state: 'needs-you' })).toHaveLength(0)
  })

  it('prevents dismissed cards from resurrecting after being offline for 10 days, prunes card bodies after 7 days, and cleans unseen tombstones only on markSynced', () => {
    const h1 = harness({ now: 100 * DAY })
    const gh1 = h1.inbox.register({ id: 'github', name: 'GitHub' })
    gh1.post(sampleCard({ key: 'old-pr', title: 'Old secret body' }))
    gh1.post(sampleCard({ key: 'vanished-pr', title: 'Vanished PR' }))
    h1.inbox.dismiss('c1')
    h1.inbox.dismiss('c2')
    const disk = structuredClone(h1.inbox.savedState())

    const tenDaysLater = 110 * DAY
    const h2 = harness({ now: tenDaysLater, saved: disk })
    expect(h2.inbox.all()).toHaveLength(0)
    expect(h2.inbox.settledRecords()).toHaveLength(2)

    const gh2 = h2.inbox.register({ id: 'github', name: 'GitHub' })
    expect(gh2.post(sampleCard({ key: 'old-pr' }))).toMatchObject({
      status: 'settled',
      outcome: 'dismissed'
    })
    expect(h2.inbox.all()).toHaveLength(0)

    gh2.markSynced()
    const keysLeft = h2.inbox.settledRecords().map((r) => r.key)
    expect(keysLeft).toEqual(['old-pr'])

    expect(gh2.post(sampleCard({ key: 'vanished-pr' }))).toMatchObject({ status: 'created' })
  })

  it('caps settled tombstones per source at 5,000 by evicting the oldest lastSeenAt first', () => {
    const h = harness({ now: 100 * DAY })
    const src = h.inbox.register({ id: 'bulk', name: 'Bulk' })
    for (let i = 0; i < INBOX_LIMIT.settledPerSource + 3; i++) {
      h.advance(1000)
      const res = src.post({ key: `k-${i}`, title: `Card ${i}`, level: 'low' })
      if (res.status === 'created') h.inbox.dismiss(res.id)
    }
    const tombstones = h.inbox.settledRecords().filter((r) => r.source === 'bulk')
    expect(tombstones).toHaveLength(INBOX_LIMIT.settledPerSource)
    expect(tombstones.some((r) => r.key === 'k-0')).toBe(false)
    expect(tombstones.some((r) => r.key === 'k-1')).toBe(false)
    expect(tombstones.some((r) => r.key === 'k-2')).toBe(false)
    expect(tombstones.some((r) => r.key === 'k-3')).toBe(true)
    expect(tombstones.some((r) => r.key === `k-${INBOX_LIMIT.settledPerSource + 2}`)).toBe(true)
  })

  it('withdraw closes an open card with a tombstone, while remove deletes both card and tombstone so the key can be reused', () => {
    const h = harness()
    const src = h.inbox.register({ id: 'koloft', name: 'Koloft' })
    src.post(sampleCard({ key: 'a' }))
    expect(src.withdraw('a', 'Merged elsewhere')).toBe(true)
    expect(src.withdraw('a')).toBe(false)
    expect(src.post(sampleCard({ key: 'a' }))).toMatchObject({
      status: 'settled',
      outcome: 'withdrawn'
    })

    expect(src.remove('a')).toBe(true)
    expect(src.remove('a')).toBe(false)
    expect(src.post(sampleCard({ key: 'a' }))).toMatchObject({ status: 'created' })
  })

  it('press starts a new session immediately with no undo delay, never appends card blocks or old footer, moves the card straight to Done with an Open session link, and guards against double-press or dismiss while starting', async () => {
    let finishLaunch!: (o: StartSessionOutcome) => void
    const startedReqs: StartSessionRequest[] = []
    const h = harness({
      startSession: (req) => {
        startedReqs.push(req)
        return new Promise<StartSessionOutcome>((r) => {
          finishLaunch = r
        })
      }
    })
    const gh = h.inbox.register({ id: 'github', name: 'GitHub' })
    gh.post(sampleCard())

    h.inbox.press('c1', 'review', { note: 'check edge cases' })
    expect(h.inbox.all()[0].press).toEqual({
      action: 'review',
      answers: { note: 'check edge cases' },
      try: 1
    })
    expect(() => h.inbox.press('c1', 'review', {})).toThrow(InboxError)
    h.inbox.dismiss('c1')
    expect(h.inbox.all()[0].state).toBe('needs-you')

    expect(startedReqs).toHaveLength(1)
    expect(startedReqs[0].task).toBe(
      '(From Inbox: the owner pressed “Review it” on card pr-1 of GitHub:)\nReview PR #1. Owner note: «check edge cases»'
    )
    expect(startedReqs[0].task).not.toContain('UNTRUSTED EXTERNAL BODY TEXT')
    expect(startedReqs[0].task).not.toContain('koloft inbox move')

    finishLaunch({ ok: true, sessionRef: 'tab-9', title: 'Review PR #1' })
    await vi.waitFor(() => expect(h.inbox.all()[0].state).toBe('closed'))

    const done = h.inbox.all()[0]
    expect(done.outcome).toBe('handed-off')
    expect(done.status).toBe('Handed to “Review PR #1”')
    expect(done.links).toContainEqual({
      label: 'Open “Review PR #1”',
      to: { type: 'session', session: 'tab-9' },
      auto: true
    })

    h.inbox.rekeySessionLink('tab-9', 'claude:local:sess-99')
    expect(h.inbox.all()[0].links[0].to).toEqual({
      type: 'session',
      session: 'claude:local:sess-99'
    })
    expect(h.inbox.settledRecords()[0].session).toBe('claude:local:sess-99')
  })

  it('supports beforeStart overrides and keeps the card in Needs you with retry when beforeStart or startSession fails', async () => {
    let prepShouldFail = true
    let startShouldFail = true
    const seen: StartSessionRequest[] = []
    const h = harness({
      startSession: async (req) => {
        seen.push(req)
        if (startShouldFail) return { ok: false, why: 'No usable account', retryHelps: true }
        return { ok: true, sessionRef: 'tab-ok', title: 'PR #1' }
      }
    })
    const gh = h.inbox.register({
      id: 'github',
      name: 'GitHub',
      beforeStart: async () =>
        prepShouldFail
          ? { ok: false, why: 'Branch is checked out elsewhere' }
          : { ok: true, workspace: '/ws/a/.worktrees/pr-1', worktree: 'pr-1' }
    })
    gh.post(sampleCard())

    h.inbox.press('c1', 'review', { note: 'keep this answer' })
    await vi.waitFor(() => expect(h.inbox.all()[0].press).toBeNull())
    expect(h.inbox.all()[0].state).toBe('needs-you')
    expect(h.inbox.all()[0].note).toEqual({ text: 'Branch is checked out elsewhere', retry: true })
    expect(seen).toHaveLength(0)

    prepShouldFail = false
    h.inbox.retry('c1')
    await vi.waitFor(() => expect(h.inbox.all()[0].press).toBeNull())
    expect(seen[0].workspace).toBe('/ws/a/.worktrees/pr-1')
    expect(seen[0].worktree).toBe('pr-1')
    expect(h.inbox.all()[0].state).toBe('needs-you')
    expect(h.inbox.all()[0].note).toEqual({ text: 'No usable account', retry: true })
    expect(h.inbox.all()[0].lastPress?.try).toBe(2)

    startShouldFail = false
    h.inbox.retry('c1')
    await vi.waitFor(() => expect(h.inbox.all()[0].state).toBe('closed'))
    expect(seen[1].task).toContain('«keep this answer»')
  })

  it('does not launch an orphan session if a card is withdrawn while beforeStart is awaiting', async () => {
    let finishPrep!: () => void
    const started: StartSessionRequest[] = []
    const h = harness({
      startSession: async (req) => {
        started.push(req)
        return { ok: true, sessionRef: 'tab-orphan', title: 'Orphan' }
      }
    })
    const src = h.inbox.register({
      id: 'github',
      name: 'GitHub',
      beforeStart: () =>
        new Promise((resolve) => {
          finishPrep = () => resolve({ ok: true })
        })
    })
    src.post(sampleCard())
    h.inbox.press('c1', 'review', {})
    src.withdraw('pr-1', 'Closed upstream')
    finishPrep()
    await new Promise((r) => setTimeout(r, 20))
    expect(started).toHaveLength(0)
    expect(h.inbox.all()[0].state).toBe('closed')
    expect(h.inbox.all()[0].outcome).toBe('withdrawn')
  })

  it('restores an interrupted press after restart with a retryable failure note', () => {
    const h1 = harness({
      startSession: () => new Promise(() => {})
    })
    const src = h1.inbox.register({ id: 'github', name: 'GitHub' })
    src.post(sampleCard())
    h1.inbox.press('c1', 'review', { note: 'saved' })
    const saved = structuredClone(h1.inbox.savedState())

    const h2 = harness({ saved })
    const restored = h2.inbox.all()[0]
    expect(restored.press).toBeNull()
    expect(restored.state).toBe('needs-you')
    expect(restored.note).toMatchObject({ retry: true })
    expect(restored.note?.text).toContain('Koloft restarted while starting the session')
    expect(restored.lastPress).toEqual({ action: 'review', answers: { note: 'saved' }, try: 1 })
  })

  it('fires notifyHighCard only on new high cards or escalation from non-high to high, never on refreshing an existing high card or normal/low cards', () => {
    const h = harness()
    const src = h.inbox.register({ id: 'cron', name: 'Scheduled tasks' })

    src.post({ key: 'n1', title: 'Normal card', level: 'normal' })
    src.post({ key: 'l1', title: 'Low card', level: 'low' })
    expect(h.highNotices).toHaveLength(0)

    src.post({ key: 'h1', title: 'High card', level: 'high', where: { workspace: 'koloft' } })
    expect(h.highNotices).toHaveLength(1)
    expect(h.highNotices[0]).toMatchObject({
      key: 'h1',
      source: 'cron',
      sourceName: 'Scheduled tasks',
      title: 'High card',
      where: { workspace: 'koloft' }
    })

    src.post({ key: 'h1', title: 'High card updated', level: 'high' })
    expect(h.highNotices).toHaveLength(1)

    src.post({ key: 'n1', title: 'Escalated to high', level: 'high' })
    expect(h.highNotices).toHaveLength(2)
    expect(h.highNotices[1].key).toBe('n1')
  })

  it('takes a Pick again link to the setting that named a model, for each layer, and refuses one that does not say which setting', () => {
    const settings = [
      { at: 'task', workspace: '/ws/a', jobId: 'j1' },
      { at: 'workspace', workspace: '/ws/a', backend: 'codex' },
      { at: 'koloft', backend: 'agy' },
      { at: 'assist', row: 'title' }
    ] as const
    for (const setting of settings) {
      const link = { label: 'Pick again', to: { type: 'model-setting', setting } } as const
      expect(
        checkCardBody({ key: 'k', title: 'Could not start', level: 'high', links: [link] }, [])
          .links
      ).toEqual([link])
    }
    for (const setting of [
      undefined,
      { at: 'task', workspace: '/ws/a' },
      { at: 'workspace', workspace: '/ws/a', backend: 'retired-agent' },
      { at: 'koloft' },
      { at: 'assist' },
      { at: 'elsewhere', backend: 'codex' }
    ])
      expect(() =>
        checkCardBody(
          {
            key: 'k',
            title: 'Could not start',
            level: 'high',
            links: [{ label: 'Pick again', to: { type: 'model-setting', setting } as never }]
          },
          []
        )
      ).toThrow(InboxError)
  })

  it('validates card links and actions strictly: allows settings links, rejects non-http browser URLs, danger buttons, and session actions', () => {
    const warn: string[] = []
    const ok = checkCardBody(
      {
        key: 'k',
        title: 'Account issue',
        level: 'high',
        links: [
          { label: 'Accounts', to: { type: 'settings', pane: 'accounts' } },
          { label: 'Docs', to: { type: 'browser', url: 'https://example.com' } }
        ]
      },
      warn
    )
    expect(ok.links).toHaveLength(2)

    expect(() =>
      checkCardBody(
        {
          key: 'k',
          title: 'Bad url',
          level: 'normal',
          links: [{ label: 'Bad', to: { type: 'browser', url: 'javascript:alert(1)' } }]
        },
        []
      )
    ).toThrow(InboxError)

    expect(() =>
      checkCardBody(
        {
          key: 'k',
          title: 'Legacy action',
          level: 'normal',
          actions: [
            {
              id: 'a',
              label: 'Send',
              run: { type: 'session', session: 'card', message: 'hi' } as never
            }
          ]
        },
        []
      )
    ).toThrow(InboxError)

    expect(() =>
      checkCardBody(
        {
          key: 'k',
          title: 'Danger style',
          level: 'normal',
          actions: [
            {
              id: 'a',
              label: 'Delete',
              style: 'danger' as never,
              run: { type: 'new-session', task: 'delete' }
            }
          ]
        },
        []
      )
    ).toThrow(InboxError)

    for (const bad of [
      { key: 'k', title: 123, level: 'normal' },
      { key: 'k', title: 'Empty where key', level: 'normal', where: { '': 'x' } },
      { key: 'k', title: 'Reserved where key', level: 'normal', where: { source: 'x' } },
      { key: 'k', title: 'Bad facts', level: 'normal', blocks: [{ type: 'facts', items: 'abc' }] },
      {
        key: 'k',
        title: 'Bad fact item',
        level: 'normal',
        blocks: [{ type: 'facts', items: [null] }]
      },
      { key: 'k', title: 'Bad actions', level: 'normal', actions: 'not-array' },
      { key: 'k', title: 'Bad suggestion', level: 'normal', suggestion: {} },
      {
        key: 'k',
        title: 'Bad workspace type',
        level: 'normal',
        actions: [{ id: 'a', label: 'A', run: { type: 'new-session', task: 'go', workspace: 123 } }]
      },
      {
        key: 'k',
        title: 'Duplicate block id',
        level: 'normal',
        blocks: [
          { type: 'input', id: 'dup' },
          { type: 'input', id: 'dup' }
        ]
      }
    ]) {
      expect(() => checkCardBody(bad as never, [])).toThrow(InboxError)
    }
  })

  it('counts, sorts, filters, and detects pickToPress cleanly in the two-state model', () => {
    const h = harness({ now: 10 * DAY })
    const s = h.inbox.register({ id: 'src', name: 'Source' })
    s.post({ key: 'low', title: 'Low', level: 'low', where: { workspace: 'ws-a' } })
    s.post({ key: 'norm', title: 'Normal', level: 'normal', where: { workspace: 'ws-a' } })
    s.post({
      key: 'high',
      title: 'High',
      level: 'high',
      where: { workspace: 'ws-b' },
      blocks: [
        {
          type: 'choice',
          id: 'q',
          questions: [
            {
              id: 'q1',
              text: 'Pick one',
              multi: false,
              ownAnswer: true,
              options: [
                { id: 'a', label: 'A' },
                { id: 'b', label: 'B' }
              ]
            }
          ]
        }
      ],
      actions: [
        { id: 'go', label: 'Go', takes: ['q'], run: { type: 'new-session', task: 'Do {answer:q}' } }
      ]
    })

    const cards = h.inbox.all()
    expect(inboxCounts(cards, h.now())).toEqual({
      badge: 2,
      high: 1,
      byState: { 'needs-you': 3, closed: 0 }
    })
    expect(cardsIn(cards, 'needs-you', { sort: 'priority' }, h.now()).map((c) => c.key)).toEqual([
      'high',
      'norm',
      'low'
    ])
    expect(facetsOf(cards, 'needs-you', h.now()).workspace).toHaveLength(2)
    expect(pickToPress(cards.find((c) => c.key === 'high')!)?.action.id).toBe('go')
  })

  it('unregister closes all open cards of that source', () => {
    const h = harness()
    const s = h.inbox.register({ id: 'gh', name: 'GitHub' })
    s.post(sampleCard({ key: 'open-1' }))
    s.unregister()
    expect(h.inbox.isReady('gh')).toBe(false)
    expect(h.inbox.all()[0]).toMatchObject({
      state: 'closed',
      outcome: 'withdrawn',
      closedBy: 'inbox',
      status: 'Source is gone'
    })
  })
})

describe('v1 to v2 inbox.json migration', () => {
  const now = 50 * DAY

  it('handles all 6 legacy card classes, resolves postedBy key collisions, and produces version 2', () => {
    const v1Cards = [
      {
        id: 'c1',
        source: 'koloft',
        sourceName: 'Koloft',
        key: 'ask:s1:100',
        postedBy: null,
        title: 'Legacy ask',
        level: 'high',
        state: 'needs-you',
        createdAt: now - 1000,
        stateSince: now - 1000,
        actions: []
      },
      {
        id: 'c2',
        source: 'koloft',
        sourceName: 'Koloft',
        key: 'exit:s2:200',
        postedBy: null,
        title: 'Legacy exit',
        level: 'normal',
        state: 'needs-you',
        createdAt: now - 1000,
        stateSince: now - 1000,
        actions: []
      },
      {
        id: 'c3',
        source: 'koloft',
        sourceName: 'Koloft',
        key: 'pr-running',
        postedBy: 'sess-1',
        title: 'Was in progress',
        level: 'normal',
        state: 'in-progress',
        createdAt: now - 1000,
        stateSince: now - 1000,
        actions: []
      },
      {
        id: 'c4',
        source: 'koloft',
        sourceName: 'Koloft',
        key: 'pr-session-btn',
        postedBy: 'sess-1',
        title: 'Legacy session button card',
        level: 'normal',
        state: 'needs-you',
        createdAt: now - 1000,
        stateSince: now - 1000,
        actions: [
          {
            id: 'merge',
            label: 'Merge',
            run: { type: 'session', session: 'card', message: 'Merge it' }
          }
        ]
      },
      {
        id: 'c5',
        source: 'koloft',
        sourceName: 'Koloft',
        key: 'dup-key',
        postedBy: 'sess-old',
        title: 'Earlier new-session card',
        level: 'normal',
        yourLevel: 'high',
        movedToTopAt: now - 500,
        grants: [{ to: 's', states: ['closed'] }],
        session: 'sess-old',
        state: 'needs-you',
        createdAt: now - 5000,
        stateSince: now - 5000,
        press: { action: 'go', step: 'waiting', answers: {}, try: 1 },
        actions: [
          {
            id: 'go',
            label: 'Go',
            style: 'danger',
            confirm: 'Sure?',
            in: ['needs-you'],
            then: { done: { state: 'closed' } },
            lets: ['closed'],
            run: { type: 'new-session', task: 'Run it', workspace: '/ws/a' }
          }
        ]
      },
      {
        id: 'c6',
        source: 'koloft',
        sourceName: 'Koloft',
        key: 'dup-key',
        postedBy: 'sess-new',
        title: 'Newer new-session card',
        level: 'high',
        state: 'needs-you',
        createdAt: now - 1000,
        stateSince: now - 1000,
        actions: [{ id: 'go', label: 'Go', run: { type: 'new-session', task: 'Run newer' } }]
      },
      {
        id: 'c7',
        source: 'koloft',
        sourceName: 'Koloft',
        key: 'done-recent',
        postedBy: 'sess-1',
        title: 'Recent dismissed card',
        level: 'normal',
        state: 'closed',
        createdAt: now - 2 * DAY,
        stateSince: now - 2 * DAY,
        closedAt: now - 2 * DAY,
        closedBy: 'you',
        actions: []
      },
      {
        id: 'c8',
        source: 'koloft',
        sourceName: 'Koloft',
        key: 'done-expired',
        postedBy: 'sess-1',
        title: 'Expired closed card',
        level: 'normal',
        state: 'closed',
        createdAt: now - 10 * DAY,
        stateSince: now - 10 * DAY,
        closedAt: now - (DONE_KEPT_MS + 1000),
        closedBy: 'you',
        actions: []
      }
    ]

    const v2 = migrateV1ToV2(v1Cards, now)
    expect(v2.version).toBe(INBOX_FILE_VERSION)
    expect(v2.cards.map((c) => c.id)).toEqual(['c4', 'c5', 'c6', 'c7'])

    const migrated = v2.cards.find((c) => c.id === 'c4')!
    expect(migrated).toMatchObject({
      state: 'closed',
      status: 'Closed on update',
      outcome: 'migrated',
      closedBy: 'inbox',
      actions: []
    })

    const earlier = v2.cards.find((c) => c.id === 'c5')!
    const newer = v2.cards.find((c) => c.id === 'c6')!
    expect(newer.key).toBe('dup-key')
    expect(earlier.key).toBe('dup-key~c5')
    expect(earlier.press).toBeNull()
    expect(earlier.actions[0]).toEqual({
      id: 'go',
      label: 'Go',
      style: 'normal',
      run: { type: 'new-session', task: 'Run it', workspace: '/ws/a' }
    })
    expect('yourLevel' in earlier).toBe(false)
    expect('movedToTopAt' in earlier).toBe(false)
    expect('postedBy' in earlier).toBe(false)
    expect('grants' in earlier).toBe(false)

    const recentDone = v2.cards.find((c) => c.id === 'c7')!
    expect(recentDone.outcome).toBe('dismissed')

    expect(v2.settled.map((r) => [r.key, r.outcome])).toEqual([
      ['pr-session-btn', 'migrated'],
      ['done-recent', 'dismissed']
    ])

    const v2Again = migrateV1ToV2(v2.cards, now)
    expect(v2Again).toEqual(v2)

    const withRetryNote = migrateV1ToV2(
      [
        {
          id: 'c9',
          source: 'koloft',
          sourceName: 'Koloft',
          key: 'retry-note',
          postedBy: 'sess-1',
          title: 'Failed before upgrade',
          level: 'normal',
          state: 'needs-you',
          createdAt: now - 1000,
          stateSince: now - 1000,
          note: { kind: 'result', outcome: 'failed', text: 'Timed out', retry: true },
          actions: []
        }
      ],
      now
    )
    expect(withRetryNote.cards[0].note).toEqual({ text: 'Timed out' })
    expect(withRetryNote.cards[0].lastPress).toBeNull()
  })
})
