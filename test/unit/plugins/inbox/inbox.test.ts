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
  whereKeys,
  type InboxCardInput,
  type InboxLink,
  type InboxPlace
} from '../../../../src/shared/inbox'
import { Inbox, type InboxHost } from '../../../../src/plugins/inbox/main/inbox'
import { INBOX_FILE_VERSION, migrateV1ToV2 } from '../../../../src/plugins/inbox/main/inboxFile'
import type { SessionOnIt } from '../../../../src/core/sessionsOnThings'
import type {
  HighCardNotice,
  InboxSourceHandle,
  PlacesForHook,
  StartSessionOutcome,
  StartSessionRequest
} from '../../../../src/plugins/inbox/api'

const DAY = 24 * 3600 * 1000

function harness(
  opts: {
    startSession?: InboxHost['startSession']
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

  it('a dismissed card shows nowhere after 7 days and is deleted after 14, its key still remembered so a post does not bring it back; markSynced forgets the keys not seen for long', () => {
    const h1 = harness({ now: 100 * DAY })
    const gh1 = h1.inbox.register({ id: 'github', name: 'GitHub' })
    gh1.post(sampleCard({ key: 'old-pr', where: { workspace: '/ws/a' } }))
    gh1.post(sampleCard({ key: 'vanished-pr', title: 'Vanished PR' }))
    h1.inbox.dismiss('c1')
    h1.inbox.dismiss('c2')
    const disk = structuredClone(h1.inbox.savedState())

    const tenDaysLater = 110 * DAY
    const at10 = harness({ now: tenDaysLater, saved: structuredClone(disk) })
    const source = at10.inbox.register({ id: 'github', name: 'GitHub' })
    const cards = at10.inbox.all()
    expect(source.list()).toEqual([])
    expect(cardsIn(cards, 'closed', { sort: 'newest' }, tenDaysLater)).toEqual([])
    expect(inboxCounts(cards, tenDaysLater).byState.closed).toBe(0)
    expect(whereKeys(cards, 100 * DAY)).toEqual(['workspace'])
    expect(whereKeys(cards, tenDaysLater)).toEqual([])
    expect(source.post(sampleCard({ key: 'old-pr' }))).toMatchObject({ status: 'settled' })

    const h2 = harness({ now: 115 * DAY, saved: disk })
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

  it('a card withdrawn because a session took it links to that session after its own links; every link to its tab follows it once it has its id, after a /clear only the link Koloft made', () => {
    const h = harness()
    const src = h.inbox.register({ id: 'github', name: 'GitHub' })
    const toWhatWasSaid = (session: string): InboxLink => ({
      label: 'Read what it said',
      to: { type: 'session', session }
    })
    src.post(sampleCard({ links: [toWhatWasSaid('tab-3')] }))
    src.withdraw('pr-1', 'On it: “Fix it”', { sessionRef: 'tab-3', title: 'Fix it' })
    const linkTo = (session: string): object => ({
      label: 'Open “Fix it”',
      to: { type: 'session', session },
      auto: true
    })
    expect(h.inbox.all()[0]).toMatchObject({ outcome: 'withdrawn', status: 'On it: “Fix it”' })
    expect(h.inbox.all()[0].links).toEqual([toWhatWasSaid('tab-3'), linkTo('tab-3')])
    h.inbox.rekeySessionLink('tab-3', 'sess-3')
    expect(h.inbox.all()[0].links).toEqual([toWhatWasSaid('sess-3'), linkTo('sess-3')])
    h.inbox.conversationReplaced('sess-3', 'after-clear')
    expect(h.inbox.all()[0].links).toEqual([toWhatWasSaid('sess-3'), linkTo('after-clear')])
    expect(h.inbox.settledRecords()[0].session).toBe('after-clear')
  })

  const onIt = { sessionRef: 's1', title: 'Fix it' }
  type Closes = (inbox: Inbox, source: InboxSourceHandle) => void
  it.each<[string, Closes, Partial<SessionOnIt>]>([
    [
      'names the very same session already',
      (_, source) => source.withdraw('pr-1', 'On it: “Fix it”', onIt),
      onIt
    ],
    [
      'was closed for another reason',
      (_, source) => source.withdraw('pr-1', 'It was merged'),
      { title: 'New name' }
    ],
    ['was dismissed', (inbox) => inbox.dismiss('c1'), { title: 'New name' }],
    [
      'was handed to that session, renamed since',
      (inbox) => inbox.press('c1', 'review', {}),
      { sessionRef: 'tab-1', title: 'New name' }
    ]
  ])(
    'word of the session on a thing changes nothing on a card in Done that %s, and announces nothing',
    async (_, closes, now) => {
      const h = harness()
      const source = h.inbox.register({ id: 'github', name: 'GitHub' })
      source.post(sampleCard())
      closes(h.inbox, source)
      await vi.waitFor(() => expect(h.inbox.all()[0].state).toBe('closed'))
      const before = structuredClone(h.inbox.savedState())
      const announced = h.changes()
      h.advance(DAY)
      const session = { ...onIt, ...now }
      source.withdraw('pr-1', `On it: “${session.title}”`, session)
      expect(h.inbox.savedState()).toEqual(before)
      expect(h.changes()).toBe(announced)
    }
  )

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

  it('a start still waiting for the owner’s answer about skipping permission asks is no longer wanted once its card closes', () => {
    let stillWanted: () => boolean = () => false
    const h = harness({
      startSession: (_req, wanted) => {
        stillWanted = wanted
        return new Promise(() => {})
      }
    })
    const src = h.inbox.register({ id: 'github', name: 'GitHub' })
    src.post(sampleCard())
    h.inbox.press('c1', 'review', {})
    expect(stillWanted()).toBe(true)
    src.withdraw('pr-1', 'Closed upstream')
    expect(stillWanted()).toBe(false)
  })

  it('a pick-any answer counts and sends only the options still on the card', async () => {
    const h = harness()
    h.inbox.register({ id: 'mail', name: 'Mail' }).post(
      sampleCard({
        blocks: [
          {
            type: 'choice',
            id: 'who',
            questions: [
              {
                id: 'q',
                text: 'Who gets a reply?',
                multi: true,
                ownAnswer: false,
                options: [
                  { id: 'ann', label: 'Ann' },
                  { id: 'bob', label: 'Bob' }
                ]
              }
            ]
          }
        ],
        actions: [
          {
            id: 'reply',
            label: 'Write a reply',
            takes: ['who'],
            run: { type: 'new-session', task: 'Reply. {answer:who}' }
          }
        ]
      })
    )
    expect(() => h.inbox.press('c1', 'reply', { who: { q: ['gone'] } })).toThrow(InboxError)
    expect(h.started).toEqual([])

    h.inbox.press('c1', 'reply', { who: { q: ['gone', 'bob'] } })
    await vi.waitFor(() => expect(h.started).toHaveLength(1))
    expect(h.started[0].task.split('\n')[1]).toBe('Reply. Who gets a reply? «Bob»')
  })

  it('a button that names the issue or pull request its session is for hands it to the new session, also after Koloft restarted; a button that names none hands none', async () => {
    const before = harness()
    const run = { type: 'new-session' as const, task: 'Go' }
    before.inbox.register({ id: 'github', name: 'GitHub' }).post({
      key: 'pr-1',
      title: 'Review PR #1',
      level: 'normal',
      actions: [{ id: 'go', label: 'Go', run: { ...run, startedFor: 'github.com/acme/shop#1' } }]
    })
    before.inbox.register({ id: 'mail', name: 'Mail' }).post({
      key: 'mail-1',
      title: 'A mail',
      level: 'normal',
      actions: [{ id: 'go', label: 'Go', run }]
    })

    const after = harness({ saved: JSON.parse(JSON.stringify(before.inbox.savedState())) })
    after.inbox.register({ id: 'github', name: 'GitHub' })
    after.inbox.register({ id: 'mail', name: 'Mail' })
    after.inbox.press('c1', 'go', {})
    await vi.waitFor(() => expect(after.started).toHaveLength(1))
    after.inbox.press('c2', 'go', {})
    await vi.waitFor(() => expect(after.started).toHaveLength(2))
    expect(after.started.map((s) => s.startedFor)).toEqual(['github.com/acme/shop#1', undefined])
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
    expect(restored.note?.text).toMatch(/try again/i)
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

  it('a word of where a card comes from that its source keeps out of the filters stays on the card and brings no filter, open or in Done, also once read back from the saved file; its other words and those of other cards bring theirs', () => {
    const h = harness()
    const mail = h.inbox.register({ id: 'mail', name: 'Mail' })
    const git = h.inbox.register({ id: 'git', name: 'Git' })
    const where = { account: 'me@acme.test', from: 'Ann' }
    for (const key of ['open', 'done'])
      mail.post({ key, title: key, level: 'normal', where, whereWithoutAFilter: ['from'] })
    mail.withdraw('done', 'You answered it')
    git.post({ key: 'issue', title: 'Issue', level: 'normal', where: { repository: 'acme/shop' } })

    const restarted = harness({ saved: JSON.parse(JSON.stringify(h.inbox.savedState())) })
    for (const cards of [h.inbox.all(), restarted.inbox.all()]) {
      expect(cards.filter((c) => c.source === 'mail').map((c) => c.where)).toEqual([where, where])
      expect(whereKeys(cards, h.now()).sort()).toEqual(['account', 'repository'])
      expect(Object.keys(facetsOf(cards, 'needs-you', h.now())).sort()).toEqual([
        'account',
        'repository',
        'source'
      ])
      expect(Object.keys(facetsOf(cards, 'closed', h.now())).sort()).toEqual(['account', 'source'])
    }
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

describe('what a source may ask for with a card, and say around its cards', () => {
  const mail = (overrides: Partial<InboxCardInput> = {}): InboxCardInput => ({
    key: 'ann',
    title: 'Mail from Ann',
    level: 'normal',
    ...overrides
  })

  it('bringBack opens the same card again out of Done, with the new words and its history; dismissed once more, a post without it stays away', () => {
    const h = harness()
    const source = h.inbox.register({ id: 'mail', name: 'Mail' })
    source.post(mail())
    h.inbox.dismiss('c1')
    h.advance(DAY)

    expect(source.post(mail({ title: 'Ann wrote again' }), { bringBack: true })).toMatchObject({
      id: 'c1'
    })
    expect(h.inbox.all()).toHaveLength(1)
    const [card] = h.inbox.all()
    expect(card).toMatchObject({
      title: 'Ann wrote again',
      state: 'needs-you',
      stateSince: h.now(),
      closedAt: null,
      outcome: null
    })
    expect(card.history.map(({ from, to }) => [from, to])).toEqual([
      ['closed', 'needs-you'],
      ['needs-you', 'closed']
    ])

    h.inbox.dismiss('c1')
    expect(source.post(mail())).toMatchObject({ status: 'settled', outcome: 'dismissed' })
    expect(h.inbox.all()[0].state).toBe('closed')
  })

  it.each([
    { days: 8, was: 'the old card with its history', history: ['needs-you', 'closed'] },
    { days: 15, was: 'a new card', history: [] }
  ])(
    'bringBack $days days after the dismissal, Koloft restarted meanwhile, opens $was',
    ({ days, history }) => {
      const before = harness()
      before.inbox.register({ id: 'mail', name: 'Mail' }).post(mail())
      before.inbox.dismiss('c1')

      const after = harness({
        now: before.now() + days * DAY,
        saved: structuredClone(before.inbox.savedState())
      })
      const source = after.inbox.register({ id: 'mail', name: 'Mail' })
      expect(source.post(mail())).toMatchObject({ status: 'settled' })
      source.post(mail(), { bringBack: true })
      expect(source.list().map(({ key, state }) => [key, state])).toEqual([['ann', 'needs-you']])
      expect(after.inbox.all()[0].history.map(({ to }) => to)).toEqual(history)
    }
  )

  it('the workspace a card says it starts in follows each post of its source, also out of Done; one written into the card itself, as a session could, is not taken', () => {
    const h = harness()
    const source = h.inbox.register({ id: 'mail', name: 'Mail' })
    const shop = { workspace: '/ws/shop', name: 'shop' }
    const docs = { workspace: '/ws/docs', name: 'docs' }
    const startsIn = () => h.inbox.all()[0].startsIn

    source.post({ ...mail(), startsIn: shop } as InboxCardInput)
    expect(startsIn()).toBeUndefined()
    source.post(mail(), { startsIn: shop })
    expect(startsIn()).toEqual(shop)
    source.post(mail(), {})
    expect(startsIn()).toBeUndefined()

    source.post(mail(), { startsIn: shop })
    h.inbox.dismiss('c1')
    source.post(mail(), { startsIn: docs, bringBack: true })
    expect(startsIn()).toEqual(docs)
  })

  it('a quiet post never rings: not a new High card, not one that becomes High, not one brought back; without quiet each rings', () => {
    const ringsFor = (quiet: boolean): number => {
      const h = harness()
      const source = h.inbox.register({ id: 'mail', name: 'Mail' })
      source.post(mail({ level: 'high' }), { quiet })
      source.post(mail({ key: 'bob' }), { quiet })
      source.post(mail({ key: 'bob', level: 'high' }), { quiet })
      h.inbox.dismiss('c1')
      source.post(mail({ level: 'high' }), { quiet, bringBack: true })
      return h.highNotices.length
    }
    expect(ringsFor(true)).toBe(0)
    expect(ringsFor(false)).toBe(3)
  })

  it('Priority sorts by level, then the cards without an order, then by order, and a card posted again with another order moves', () => {
    const h = harness()
    const line = h.inbox.register({ id: 'mail', name: 'Mail' })
    const keys = (): string[] =>
      cardsIn(h.inbox.all(), 'needs-you', { sort: 'priority' }, h.now()).map((c) => c.key)
    line.post(mail({ key: 'second' }), { order: 40 })
    line.post(mail({ key: 'first' }), { order: 0 })
    line.post(mail({ key: 'small', level: 'low' }), { order: 0 })
    line.post(mail({ key: 'urgent', level: 'high' }), { order: 90 })
    h.advance(DAY)
    h.inbox.register({ id: 'koloft', name: 'Koloft' }).post(mail({ key: 'koloft’s own' }))
    expect(keys()).toEqual(['urgent', 'koloft’s own', 'first', 'second', 'small'])

    line.post(mail({ key: 'first' }), { order: 60 })
    expect(keys()).toEqual(['urgent', 'koloft’s own', 'second', 'first', 'small'])
  })

  it('what a source says above and below the cards reaches the page once, changes with its next words and goes with the source', () => {
    const h = harness()
    const mailSource = h.inbox.register({ id: 'mail', name: 'Mail' })
    h.inbox.register({ id: 'chat', name: 'Chat' }).say({ below: '3 more chats' })
    mailSource.say({ above: '2 new mails' })
    expect(h.inbox.snapshot().words).toEqual([{ above: '2 new mails' }, { below: '3 more chats' }])

    const told = h.changes()
    mailSource.say({ above: '2 new mails' })
    expect(h.changes()).toBe(told)

    mailSource.say({ above: '1 new mail' })
    expect(h.inbox.snapshot().words[0]).toEqual({ above: '1 new mail' })
    mailSource.unregister()
    expect(h.inbox.snapshot().words).toEqual([{ below: '3 more chats' }])
  })

  it('a source sees which of its cards is starting a session, also while the card asks where, and how many cards are open in the whole Inbox', async () => {
    const h = harness({ startSession: () => new Promise(() => {}) })
    const source = h.inbox.register({
      id: 'mail',
      name: 'Mail',
      placesFor: async () => [{ workspace: '/ws/a', name: 'a' }]
    })
    h.inbox.register({ id: 'koloft', name: 'Koloft' }).post(mail({ key: 'koloft’s own' }))
    source.post(sampleCard())
    source.post(mail())
    const starting = (): string[] =>
      source.list().flatMap(({ key, startingASession }) => (startingASession ? [key] : []))
    expect(starting()).toEqual([])
    expect(source.openInTheWholeInbox()).toBe(3)

    h.inbox.press('c2', 'review', {})
    expect(starting()).toEqual(['pr-1'])
    await vi.waitFor(() => expect(h.inbox.all()[1].askingWhere).toBeDefined())
    expect(starting()).toEqual(['pr-1'])
    h.inbox.startIn('c2', '/ws/a', false)
    expect(starting()).toEqual(['pr-1'])

    h.inbox.dismiss('c3')
    expect(source.openInTheWholeInbox()).toBe(2)
  })
})

describe('a source that offers workspaces for the new session', () => {
  const ACME: InboxPlace = {
    workspace: '/ws/acme',
    name: 'acme-site',
    tick: { label: 'Always use this account in acme-site' }
  }
  const BLOG: InboxPlace = { workspace: '/ws/blog', name: 'blog' }

  const everythingPendingIsDone = () => new Promise((r) => setTimeout(r, 20))

  function mailCard(
    opts: Parameters<typeof harness>[0] & {
      card?: InboxCardInput
      placesFor?: PlacesForHook
    } = {}
  ) {
    const events: string[] = []
    const h = harness({
      saved: opts.saved,
      startSession: async (req, stillWanted) => {
        events.push(`started in ${req.workspace}: ${req.task.split('\n')[1]}`)
        return opts.startSession
          ? opts.startSession(req, stillWanted)
          : { ok: true, sessionRef: 'tab-1', title: 'Review PR #1' }
      }
    })
    const placesFor = vi.fn<PlacesForHook>(opts.placesFor ?? (async () => [ACME, BLOG]))
    const source = h.inbox.register({
      id: 'mail',
      name: 'Mail',
      placesFor,
      beforeStart: async (_card, _action, picked) => {
        events.push(picked ? `told ${picked.workspace} ticked=${picked.ticked}` : 'told no pick')
        return { ok: true }
      }
    })
    if (!opts.saved) source.post(opts.card ?? sampleCard())
    const card = () => h.inbox.all()[0]
    return {
      inbox: h.inbox,
      source,
      placesFor,
      events,
      card,
      pressUntilAsked: async (note = 'be kind') => {
        h.inbox.press('c1', 'review', { note })
        await vi.waitFor(() => expect(card().askingWhere).toBeDefined())
      }
    }
  }

  it('an empty list starts the session at once, where the button says', async () => {
    const m = mailCard({ placesFor: async () => [] })
    m.inbox.press('c1', 'review', { note: 'be kind' })
    await vi.waitFor(() => expect(m.card().state).toBe('closed'))
    expect(m.events).toEqual([
      'told no pick',
      'started in /ws/a: Review PR #1. Owner note: «be kind»'
    ])
  })

  it('with a list nothing starts until a workspace is picked; then the source is told the pick and the tick first, and the session gets the answers', async () => {
    const m = mailCard()
    await m.pressUntilAsked()
    await everythingPendingIsDone()
    expect(m.events).toEqual([])
    expect(m.card()).toMatchObject({ state: 'needs-you', press: null, note: null })
    expect(m.card().askingWhere).toEqual([ACME, BLOG])

    m.inbox.startIn('c1', '/ws/acme', true)
    await vi.waitFor(() => expect(m.card().state).toBe('closed'))
    expect(m.events).toEqual([
      'told /ws/acme ticked=true',
      'started in /ws/acme: Review PR #1. Owner note: «be kind»'
    ])
    expect(m.card().outcome).toBe('handed-off')
  })

  it('refuses a workspace the card did not offer, and never tells the source "ticked" for one that offered no tick', async () => {
    const m = mailCard()
    await m.pressUntilAsked()
    expect(() => m.inbox.startIn('c1', '/ws/elsewhere', false)).toThrow(InboxError)
    await everythingPendingIsDone()
    expect(m.events).toEqual([])
    expect(m.card().askingWhere).toEqual([ACME, BLOG])

    m.inbox.startIn('c1', '/ws/blog', true)
    await vi.waitFor(() => expect(m.card().state).toBe('closed'))
    expect(m.events[0]).toBe('told /ws/blog ticked=false')
  })

  it('Cancel takes the question away with no session started, and pressing again asks with a fresh list', async () => {
    const lists = [[ACME, BLOG], [BLOG]]
    const m = mailCard({ placesFor: async () => lists.shift()! })
    await m.pressUntilAsked()
    m.inbox.cancelWhere('c1')
    await everythingPendingIsDone()
    expect(m.card()).toMatchObject({ state: 'needs-you', press: null, note: null })
    expect(m.card().askingWhere).toBeUndefined()
    expect(() => m.inbox.startIn('c1', '/ws/acme', false)).toThrow(InboxError)

    await m.pressUntilAsked()
    expect(m.card().askingWhere).toEqual([BLOG])
    expect(m.events).toEqual([])
  })

  it('when starting fails after the pick the card says why, and Try again uses the same workspace and tick without asking', async () => {
    const outcomes: StartSessionOutcome[] = [
      { ok: false, why: 'No usable account' },
      { ok: true, sessionRef: 'tab-1', title: 'Review PR #1' }
    ]
    const m = mailCard({ startSession: async () => outcomes.shift()! })
    await m.pressUntilAsked()
    m.inbox.startIn('c1', '/ws/acme', true)
    await vi.waitFor(() =>
      expect(m.card().note).toEqual({ text: 'No usable account', retry: true })
    )
    expect(m.card().state).toBe('needs-you')

    const firstTry = m.events.splice(0)
    m.inbox.retry('c1')
    await vi.waitFor(() => expect(m.card().state).toBe('closed'))
    expect(m.events).toEqual(firstTry)
    expect(m.events[0]).toBe('told /ws/acme ticked=true')
    expect(m.placesFor).toHaveBeenCalledTimes(1)
  })

  it('Try again keeps the picked workspace and tick when Koloft restarted while the session was starting', async () => {
    const before = mailCard({ startSession: () => new Promise(() => {}) })
    await before.pressUntilAsked()
    before.inbox.startIn('c1', '/ws/acme', true)
    await vi.waitFor(() => expect(before.events).toHaveLength(2))
    before.source.post(sampleCard({ title: 'Review PR #1 (updated)' }))

    const after = mailCard({ saved: JSON.parse(JSON.stringify(before.inbox.savedState())) })
    after.source.post(sampleCard({ title: 'Review PR #1 (updated)' }))
    expect(after.card().note?.retry).toBe(true)
    after.inbox.retry('c1')
    await vi.waitFor(() => expect(after.card().state).toBe('closed'))
    expect(after.events).toEqual(before.events)
    expect(after.placesFor).not.toHaveBeenCalled()
  })

  it.each([
    ['', 'Optional note'],
    [', also with an optional field left undefined', undefined]
  ])(
    'the same card posted again after a failed start and a restart keeps the failure note and Try again%s',
    async (_also, placeholder) => {
      const card = sampleCard({ blocks: [{ type: 'input', id: 'note', placeholder }] })
      const before = mailCard({
        card,
        startSession: async () => ({ ok: false, why: 'No usable account' })
      })
      await before.pressUntilAsked()
      before.inbox.startIn('c1', '/ws/acme', true)
      await vi.waitFor(() => expect(before.card().note).not.toBeNull())

      const after = mailCard({ saved: JSON.parse(JSON.stringify(before.inbox.savedState())) })
      after.source.post(card)
      expect(after.card().note).toEqual({ text: 'No usable account', retry: true })
      after.inbox.retry('c1')
      await vi.waitFor(() => expect(after.card().state).toBe('closed'))
      expect(after.events).toEqual(before.events)
    }
  )

  it('when finding the workspaces fails the card says why, and Try again asks', async () => {
    let offline = true
    const m = mailCard({
      placesFor: async () => {
        if (offline) throw new Error('the mail server did not answer')
        return [ACME, BLOG]
      }
    })
    m.inbox.press('c1', 'review', { note: 'be kind' })
    await vi.waitFor(() => expect(m.card().note?.retry).toBe(true))
    expect(m.card().note?.text).toContain('the mail server did not answer')
    expect(m.card()).toMatchObject({ state: 'needs-you', press: null })

    offline = false
    m.inbox.retry('c1')
    await vi.waitFor(() => expect(m.card().askingWhere).toEqual([ACME, BLOG]))
    expect(m.card().note).toBeNull()
    expect(m.events).toEqual([])
  })

  it('the owner asks for the list where a press would start at once: also when finding it failed, Try again asks and starts nothing', async () => {
    let offline = true
    const m = mailCard({
      placesFor: async (_card, _action, ownerPicks) => {
        if (offline) throw new Error('the mail server did not answer')
        return ownerPicks ? [ACME, BLOG] : []
      }
    })
    m.inbox.askWhere('c1')
    await vi.waitFor(() => expect(m.card().note?.retry).toBe(true))

    offline = false
    m.inbox.retry('c1')
    await vi.waitFor(() => expect(m.card().askingWhere).toEqual([ACME, BLOG]))
    expect(m.events).toEqual([])
  })

  const waysToClose: [string, (m: ReturnType<typeof mailCard>) => void][] = [
    ['dismissed', (m) => m.inbox.dismiss('c1')],
    ['withdrawn', (m) => m.source.withdraw('pr-1')]
  ]

  it.each(waysToClose)(
    'a card %s while it asks goes to Done and no session starts',
    async (outcome, close) => {
      const m = mailCard()
      await m.pressUntilAsked()
      close(m)
      expect(m.card()).toMatchObject({ state: 'closed', outcome })
      expect(() => m.inbox.startIn('c1', '/ws/acme', false)).toThrow(InboxError)
      await everythingPendingIsDone()
      expect(m.events).toEqual([])
    }
  )

  it('a card withdrawn while its source still works out the list goes to Done and the list is ignored', async () => {
    let listIsReady!: (places: InboxPlace[]) => void
    const m = mailCard({ placesFor: () => new Promise((r) => (listIsReady = r)) })
    m.inbox.press('c1', 'review', {})
    m.source.withdraw('pr-1')
    listIsReady([ACME, BLOG])
    await everythingPendingIsDone()
    expect(m.card()).toMatchObject({ state: 'closed', outcome: 'withdrawn' })
    expect(m.card().askingWhere).toBeUndefined()
    expect(m.events).toEqual([])
  })

  const toneCard = (
    change: {
      title?: string
      quote?: string
      ask?: string
      options?: string[]
      button?: string
      label?: string
      task?: string
    } = {}
  ): InboxCardInput => {
    const button = change.button ?? 'review'
    return sampleCard({
      title: change.title ?? 'Mail from Ann',
      blocks: [
        { type: 'quote', who: 'Ann', text: change.quote ?? 'Can we meet?' },
        {
          type: 'choice',
          id: 'tone',
          questions: [
            {
              id: 'how',
              text: change.ask ?? 'Which tone?',
              multi: false,
              ownAnswer: false,
              options: (change.options ?? ['Warm', 'Short']).map((label, i) => ({
                id: `o${i}`,
                label
              }))
            }
          ]
        }
      ],
      actions: [
        {
          id: button,
          label: change.label ?? 'Write a reply',
          takes: ['tone'],
          run: { type: 'new-session', task: change.task ?? 'Reply. {answer:tone}' }
        }
      ]
    })
  }

  const updatesThatOutdateThePress: [string, InboxCardInput][] = [
    ['takes the pressed button away', toneCard({ button: 'archive' })],
    ['changes the words of the pressed button', toneCard({ label: 'Archive it' })],
    ['changes what its session is told', toneCard({ task: 'Archive. {answer:tone}' })],
    ['changes the text of a question it takes', toneCard({ ask: 'Which language?' })],
    ['changes the options of a question it takes', toneCard({ options: ['English', 'Thai'] })]
  ]

  async function updatedWhile(
    moment: 'the card asks' | 'its source still works out the list',
    update: InboxCardInput
  ) {
    let listIsReady!: (places: InboxPlace[]) => void
    const m = mailCard({
      card: toneCard(),
      placesFor: () => new Promise((r) => (listIsReady = r))
    })
    m.inbox.press('c1', 'review', { tone: { how: ['o0'] } })
    if (moment === 'the card asks') {
      listIsReady([ACME, BLOG])
      await vi.waitFor(() => expect(m.card().askingWhere).toBeDefined())
    }
    m.source.post(update)
    listIsReady([ACME, BLOG])
    await everythingPendingIsDone()
    expect(m.events).toEqual([])
    expect(m.card()).toMatchObject({ state: 'needs-you', press: null, note: null })
    return m
  }

  describe.each(['the card asks', 'its source still works out the list'] as const)(
    'an update that arrives while %s',
    (moment) => {
      it('keeps the workspace question when only the title and another block changed, and the answers still reach the session', async () => {
        const update = toneCard({ title: 'Mail from Ann (2)', quote: 'Can we meet on Monday?' })
        const m = await updatedWhile(moment, update)
        expect(m.card().title).toBe('Mail from Ann (2)')
        expect(m.card().askingWhere).toEqual([ACME, BLOG])
        m.inbox.startIn('c1', '/ws/acme', false)
        await vi.waitFor(() => expect(m.card().state).toBe('closed'))
        expect(m.events[1]).toBe('started in /ws/acme: Reply. Which tone? «Warm»')
      })

      it.each(updatesThatOutdateThePress)(
        'leaves no workspace question when it %s',
        async (_what, update) => {
          const m = await updatedWhile(moment, update)
          expect(m.card().askingWhere).toBeUndefined()
          expect(m.card().blocks).toEqual(update.blocks)
          expect(m.card().actions).toEqual(update.actions)
          expect(() => m.inbox.startIn('c1', '/ws/acme', false)).toThrow(InboxError)
        }
      )
    }
  )

  describe('an update that arrives after a failed start', () => {
    async function updatedAfterFailedStart(update: InboxCardInput) {
      const m = mailCard({
        card: toneCard(),
        startSession: async () => ({ ok: false, why: 'No usable account' })
      })
      m.inbox.press('c1', 'review', { tone: { how: ['o0'] } })
      await vi.waitFor(() => expect(m.card().askingWhere).toBeDefined())
      m.inbox.startIn('c1', '/ws/acme', true)
      await vi.waitFor(() => expect(m.card().note?.retry).toBe(true))
      const firstTry = m.events.splice(0)
      m.source.post(update)
      m.inbox.retry('c1')
      await everythingPendingIsDone()
      return { m, firstTry }
    }

    it('keeps Try again, with the same answers, workspace and tick, when only the title and another block changed', async () => {
      const update = toneCard({ title: 'Mail from Ann (2)', quote: 'Can we meet on Monday?' })
      const { m, firstTry } = await updatedAfterFailedStart(update)
      expect(firstTry).toEqual([
        'told /ws/acme ticked=true',
        'started in /ws/acme: Reply. Which tone? «Warm»'
      ])
      expect(m.events).toEqual(firstTry)
    })

    it.each(updatesThatOutdateThePress)(
      'leaves nothing to try again and no failure line when it %s',
      async (_what, update) => {
        const { m } = await updatedAfterFailedStart(update)
        expect(m.events).toEqual([])
        expect(m.card()).toMatchObject({
          state: 'needs-you',
          press: null,
          lastPress: null,
          note: null
        })
        expect(m.card().askingWhere).toBeUndefined()
      }
    )
  })

  it('when the pressed button changes while the session is starting, neither a failed start nor a restart offers Try again', async () => {
    let finishStart!: (outcome: StartSessionOutcome) => void
    const m = mailCard({
      card: toneCard(),
      startSession: () => new Promise((r) => (finishStart = r))
    })
    m.inbox.press('c1', 'review', { tone: { how: ['o0'] } })
    await vi.waitFor(() => expect(m.card().askingWhere).toBeDefined())
    m.inbox.startIn('c1', '/ws/acme', true)
    await vi.waitFor(() => expect(m.events).toHaveLength(2))
    m.source.post(toneCard({ task: 'Archive. {answer:tone}' }))

    const restarted = mailCard({ saved: JSON.parse(JSON.stringify(m.inbox.savedState())) })
    expect(restarted.card()).toMatchObject({ state: 'needs-you', press: null })
    expect(restarted.card().note?.retry).toBeFalsy()
    expect(restarted.card().note?.text).toContain('Koloft restarted while starting the session')
    expect(restarted.card().note?.text).not.toMatch(/try again/i)
    restarted.inbox.retry('c1')
    await everythingPendingIsDone()
    expect(restarted.events).toEqual([])

    finishStart({ ok: false, why: 'No usable account' })
    await vi.waitFor(() => expect(m.card().note?.text).toBe('No usable account'))
    expect(m.card().note?.retry).toBeFalsy()
    m.inbox.retry('c1')
    await everythingPendingIsDone()
    expect(m.events).toHaveLength(2)
  })

  it('after a restart a card that was asking has its ordinary buttons again, and pressing asks again', async () => {
    const before = mailCard()
    await before.pressUntilAsked()

    const after = mailCard({ saved: structuredClone(before.inbox.savedState()) })
    expect(after.card()).toMatchObject({ state: 'needs-you', press: null, note: null })
    expect(after.card().askingWhere).toBeUndefined()
    await after.pressUntilAsked()
    expect(after.card().askingWhere).toEqual([ACME, BLOG])
    expect(after.events).toEqual([])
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
