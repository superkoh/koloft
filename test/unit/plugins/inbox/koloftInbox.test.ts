import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { AttentionEvent, BackendId } from '../../../../src/shared/types'
import { Inbox, type InboxHost } from '../../../../src/plugins/inbox/main/inbox'
import { pickToPress, UNDO_MS, type InboxAnswers } from '../../../../src/shared/inbox'
import {
  ANSWER_NOT_TAKEN_ON_A_CARD,
  ASKED_BEFORE_IT_STOPPED,
  DENY_AFTER_STOP,
  SHOW_PLAN_AGAIN,
  KoloftInbox,
  KOLOFT_SOURCE,
  replyFor,
  type KoloftAsk,
  type KoloftInboxDeps
} from '../../../../src/plugins/inbox/main/koloftInbox'
import { inboxVerb } from '../../../../src/plugins/inbox/main/inboxVerb'
import { ANSWER_NOT_TAKEN } from '../../../../src/plugins/sessions/main/dialog'
import { SHOWS_NO_DIALOG } from '../../../../src/plugins/sessions/main/sessionAsks'
import type { AgentCaller } from '../../../../src/core/command'

function host(sent: [string, string][] = []): InboxHost {
  return {
    now: () => Date.now(),
    sendToSession: async (session, text) => {
      sent.push([session, text])
      return { ok: true, session }
    },
    answerSession: async () => ({ ok: true }),
    startSession: async () => ({ ok: true, session: 'new' }),
    footer: () => '',
    changed: () => {}
  }
}

const CARD_KEY = 'ask:s-t1:100'

const twoQuestions: KoloftAsk & { id: string } = {
  id: 'ask-1',
  kind: 'question',
  questions: [
    {
      question: 'Which colour?',
      options: [{ label: 'Red' }, { label: 'Blue' }],
      takesOwnWords: true,
      picksSeveral: false
    },
    {
      question: 'Which sizes?',
      options: [{ label: 'S' }, { label: 'M' }, { label: 'L' }],
      takesOwnWords: true,
      picksSeveral: true
    }
  ]
}

function world(over: Partial<KoloftInboxDeps> = {}) {
  const sent: [string, string][] = []
  const inbox = new Inbox(host(sent))
  let marks: AttentionEvent[] = []
  const answered: [string, string][] = []
  const deps: KoloftInboxDeps = {
    inbox,
    marks: () => marks,
    sessionOfTab: (tabId) => ({
      sessionId: `s-${tabId}`,
      tabId,
      title: 'Fix login',
      backend: 'claude',
      workspace: 'koloft'
    }),
    liveTabOf: (ref) => ({ tabId: ref.replace(/^s-/, ''), backend: 'claude' }),
    askOf: async () => twoQuestions,
    answer: async (tabId, reply) => {
      answered.push([tabId, reply])
      return undefined
    },
    butlerSide: () => false,
    watching: () => null,
    ...over
  }
  const koloft = new KoloftInbox(deps)
  return {
    inbox,
    koloft,
    answered,
    sent,
    mark: (m: AttentionEvent[]) => {
      marks = m
      koloft.sync()
    }
  }
}

const asking: AttentionEvent = { tabId: 't1', kind: 'approval', at: 100, sessionId: 's-t1' }
const stoppedAsking: AttentionEvent = { ...asking, kind: 'turn-done', wasAsking: true }

describe('Koloft source — a session waiting on the owner is a card, and the card follows the session', () => {
  it('a session that asks gets a high card with every question on it', async () => {
    const w = world()
    w.mark([asking])
    await vi.waitFor(() => expect(w.inbox.all()).toHaveLength(1))
    const card = w.inbox.all()[0]
    expect(card).toMatchObject({ level: 'high', state: 'needs-you', session: 's-t1' })
    expect(card.blocks[0]).toMatchObject({ type: 'choice' })
  })

  it('answered in its tab, the card closes on its own', async () => {
    const w = world()
    w.mark([asking])
    await vi.waitFor(() => expect(w.inbox.all()).toHaveLength(1))
    w.mark([])
    expect(w.inbox.all()[0]).toMatchObject({ state: 'closed', status: 'Handled in its tab' })
  })

  async function pressAfterTheUndo(
    w: ReturnType<typeof world>,
    action: string,
    answers: InboxAnswers = {}
  ): Promise<void> {
    vi.useFakeTimers()
    try {
      w.inbox.press(w.inbox.all()[0].id, action, answers)
      await vi.advanceTimersByTimeAsync(UNDO_MS)
    } finally {
      vi.useRealTimers()
    }
  }

  it('a question still waiting when its session stops (a Koloft restart, a tab restart) keeps its options and own-words answers in Needs you; an answer goes to the session as a message naming the question and the pick, and the card moves to Done as Answered', async () => {
    const w = world()
    w.mark([asking])
    await vi.waitFor(() => expect(w.inbox.all()).toHaveLength(1))
    w.mark([stoppedAsking])
    const card = w.inbox.all()[0]
    expect(card).toMatchObject({
      state: 'needs-you',
      actions: [{ label: 'Send answers', takes: ['q'] }],
      blocks: [
        { type: 'choice', questions: [{ ownAnswer: true }, { ownAnswer: true }] },
        { type: 'text', text: ASKED_BEFORE_IT_STOPPED }
      ]
    })
    await pressAfterTheUndo(w, 'answer', {
      q: { q0: ['o1'], q1: { own: 'just M' } }
    })
    expect(w.sent).toHaveLength(1)
    expect(w.sent[0][0]).toBe('s-t1')
    expect(w.sent[0][1]).toContain('Which colour? «Blue»; Which sizes? «just M»')
    expect(w.answered).toEqual([])
    expect(w.inbox.all()[0]).toMatchObject({ state: 'closed', status: 'Answered' })
  })

  it('a command still waiting when its session stops is allowed or denied by a message to the session', async () => {
    const w = world({
      askOf: async () => ({ id: 'ask-1', kind: 'approval', command: 'rm -rf build' })
    })
    w.mark([asking])
    await vi.waitFor(() => expect(w.inbox.all()).toHaveLength(1))
    w.mark([stoppedAsking])
    expect(w.inbox.all()[0].actions.map((a) => a.label)).toEqual(['Allow', 'Deny'])
    await pressAfterTheUndo(w, 'deny')
    expect(w.sent[0][1]).toContain(DENY_AFTER_STOP)
    expect(w.answered).toEqual([])
  })

  function sessionWorld(
    over: Partial<KoloftInboxDeps>,
    on: { machine?: string; backend?: BackendId } = {}
  ) {
    let live = true
    const backend = on.backend ?? 'claude'
    const w = world({
      liveTabOf: (ref) => (live ? { tabId: ref.replace(/^s-/, ''), backend } : undefined),
      sessionOfTab: (tabId) => ({
        sessionId: `s-${tabId}`,
        title: 'Fix login',
        backend,
        machine: on.machine
      }),
      ...over
    })
    return { w, setLive: (v: boolean) => (live = v) }
  }
  const aPlan = {
    askOf: async (): Promise<KoloftAsk & { id: string }> => ({
      id: 'ask-1',
      kind: 'approval',
      plan: ''
    })
  }

  it('a plan, even one with no text, still waiting when its local session stops is asked for once more, by its own “Show it again” with the usual undo, as soon as that session runs again; until then the owner may ask for it or reject it', async () => {
    const { w, setLive } = sessionWorld(aPlan)
    w.mark([asking])
    await vi.waitFor(() => expect(w.inbox.all()).toHaveLength(1))
    setLive(false)
    w.mark([stoppedAsking])
    expect(w.inbox.all()[0]).toMatchObject({
      state: 'needs-you',
      actions: [{ label: 'Show it again' }, { label: 'Reject' }]
    })
    vi.useFakeTimers()
    try {
      setLive(true)
      w.mark([stoppedAsking])
      w.mark([stoppedAsking])
      expect(w.inbox.all()[0].press?.action).toBe('approve')
      await vi.advanceTimersByTimeAsync(UNDO_MS)
    } finally {
      vi.useRealTimers()
    }
    expect(w.sent).toHaveLength(1)
    expect(w.sent[0][1]).toContain(SHOW_PLAN_AGAIN)
    expect(w.inbox.all()[0]).toMatchObject({ state: 'closed', status: 'Asked to show it again' })
  })

  it('an ask of a remote Claude Code or Antigravity session, whose agent lives on in tmux through a Koloft restart, keeps its live buttons, and pressing one before the session is back leaves the card waiting', async () => {
    const { w, setLive } = sessionWorld(aPlan, { machine: 'build-box' })
    w.mark([asking])
    await vi.waitFor(() => expect(w.inbox.all()).toHaveLength(1))
    setLive(false)
    w.mark([stoppedAsking])
    expect(w.inbox.all()[0].actions.map((a) => a.label)).toEqual(['Approve', 'Reject'])
    expect(await w.koloft.answer('s-t1', { pick: 'yes' }, CARD_KEY)).toMatchObject({ ok: false })
    expect(w.sent).toEqual([])
  })

  it('a question of a remote Codex session, whose turn the restart cuts off, is answered by message once its session is back; until then it keeps its live buttons', async () => {
    const { w, setLive } = sessionWorld({}, { machine: 'build-box', backend: 'codex' })
    w.mark([asking])
    await vi.waitFor(() => expect(w.inbox.all()).toHaveLength(1))
    setLive(false)
    w.mark([stoppedAsking])
    expect(w.inbox.all()[0].actions[0].run).toMatchObject({ answer: 'q' })
    setLive(true)
    w.mark([stoppedAsking])
    expect(w.inbox.all()[0].actions[0].run).toMatchObject({
      message: expect.stringContaining('{answer:q}')
    })
  })

  it('a card answered by message turns back into the same card answering the live question if its session turns out to still show it', async () => {
    const { w } = sessionWorld({}, { machine: 'build-box', backend: 'codex' })
    w.mark([asking])
    await vi.waitFor(() => expect(w.inbox.all()).toHaveLength(1))
    const id = w.inbox.all()[0].id
    w.mark([stoppedAsking])
    w.mark([asking])
    await vi.waitFor(() =>
      expect(w.inbox.all()).toEqual([
        expect.objectContaining({
          id,
          state: 'needs-you',
          actions: [expect.objectContaining({ run: expect.objectContaining({ answer: 'q' }) })]
        })
      ])
    )
  })

  const finished = (tabId: string): AttentionEvent => ({
    tabId,
    kind: 'turn-done',
    at: 7,
    sessionId: `s-${tabId}`
  })

  it('a turn judged as needing the owner gets a card with that turn’s reply and a reply box, only once the verdict is in', () => {
    const w = world()
    w.mark([finished('t1')])
    w.koloft.turnEnded('t1', 'Done. Shall I merge it?', false)
    expect(w.inbox.all()).toEqual([])
    w.koloft.judged('t1', { news: false })
    expect(w.inbox.all()[0]).toMatchObject({
      title: '“Fix login” finished and waits for you',
      blocks: [
        { type: 'quote', text: 'Done. Shall I merge it?' },
        { type: 'input', id: 'reply' }
      ]
    })
  })

  it('replies the Assist offered for a turn are one pick-one question whose pick sends at once, and the owner may still write their own', () => {
    const w = world()
    w.mark([finished('t1')])
    w.koloft.turnEnded('t1', 'PR #12 is green. Merge it?', false)
    w.koloft.judged('t1', {
      news: false,
      choices: { question: 'Merge PR #12?', options: ['Merge it', 'Not yet'] }
    })
    const card = w.inbox.all()[0]
    expect(card.blocks[1]).toMatchObject({
      type: 'choice',
      questions: [
        {
          text: 'Merge PR #12?',
          multi: false,
          ownAnswer: true,
          options: [{ label: 'Merge it' }, { label: 'Not yet' }]
        }
      ]
    })
    expect(pickToPress(card)?.action.id).toBe('reply')
  })

  it('a finished turn gets no card when it is only news, its reply went to another session, it is the butler’s, or the owner is watching it', () => {
    const w = world({ butlerSide: (tabId) => tabId === 't3', watching: () => 't4' })
    w.mark(['t1', 't2', 't3', 't4'].map(finished))
    w.koloft.turnEnded('t1', 'All done.', false)
    w.koloft.judged('t1', { news: true })
    w.koloft.turnEnded('t2', 'Here is what you asked for.', true)
    w.koloft.judged('t2', { news: false })
    w.koloft.turnEnded('t3', 'Hello from the butler.', false)
    w.koloft.judged('t3', { news: false })
    w.koloft.turnEnded('t4', 'Which one?', false)
    w.koloft.judged('t4', { news: false })
    expect(w.inbox.all()).toEqual([])
  })

  it('a question from the butler or its helpers gets a card too', async () => {
    const w = world({ butlerSide: () => true })
    w.mark([asking])
    await vi.waitFor(() => expect(w.inbox.all()).toHaveLength(1))
  })

  it('a finished-turn card closes once the session works again', () => {
    const w = world()
    w.mark([finished('t1')])
    w.koloft.turnEnded('t1', 'Which branch?', false)
    w.koloft.judged('t1', { news: false })
    w.mark([])
    expect(w.inbox.all()[0]).toMatchObject({ state: 'closed', status: 'It went on' })
  })

  it('a session that stopped unexpectedly, on this Mac or another machine, gets a card to start it again, hand it over or close it for good', async () => {
    for (const machine of [undefined, 'build-box']) {
      const { w } = sessionWorld({}, { machine })
      w.mark([{ tabId: 't1', kind: 'exited', at: 5, sessionId: 's-t1' }])
      await vi.waitFor(() => expect(w.inbox.all()).toHaveLength(1))
      expect(w.inbox.all()[0].actions.map((a) => a.id)).toEqual(['restart', 'handoff', 'close'])
    }
  })

  it('answers to several questions reach the session one line each, as option numbers', () => {
    const qs = [
      {
        id: 'q0',
        text: 'a',
        multi: false,
        ownAnswer: true,
        options: [
          { id: 'o0', label: 'x' },
          { id: 'o1', label: 'y' }
        ]
      },
      {
        id: 'q1',
        text: 'b',
        multi: true,
        ownAnswer: false,
        options: [
          { id: 'o0', label: 'S' },
          { id: 'o1', label: 'M' },
          { id: 'o2', label: 'L' }
        ]
      }
    ]
    expect(replyFor(qs, { q0: ['o1'], q1: ['o0', 'o2'] })).toBe('2\n1, 3')
    expect(replyFor(qs, { q0: { own: 'neither' }, q1: ['o1'] })).toBe('neither\n2')
    expect(replyFor(qs, { q0: ['o0'] })).toBeUndefined()
  })

  it('an answer for a session no longer asking ends as done elsewhere, and nothing is typed', async () => {
    const w = world()
    expect(await w.koloft.answer('s-t1', { pick: 'yes' }, CARD_KEY)).toMatchObject({
      elsewhere: true
    })
    expect(w.answered).toEqual([])
  })

  it('an answer the session no longer shows a dialog for ends as done elsewhere', async () => {
    const w = world({ answer: async () => SHOWS_NO_DIALOG })
    w.mark([asking])
    expect(await w.koloft.answer('s-t1', { pick: 'yes' }, CARD_KEY)).toMatchObject({
      elsewhere: true
    })
  })

  it('an answer is built from what the session asks right now', async () => {
    const w = world()
    w.mark([asking])
    await w.koloft.answer('s-t1', { answers: { q0: ['o1'], q1: ['o2'] } }, CARD_KEY)
    expect(w.answered).toEqual([['t1', '2\n3']])
  })

  it('an answer the session did not take ends as failed, and the card sends the owner to the session instead of offering a retry', async () => {
    const w = world({ answer: async () => ANSWER_NOT_TAKEN })
    w.mark([asking])
    expect(await w.koloft.answer('s-t1', { pick: 'yes' }, CARD_KEY)).toEqual({
      ok: false,
      why: ANSWER_NOT_TAKEN_ON_A_CARD,
      retryHelps: false
    })
  })
})

describe('koloft inbox — a session posts and moves its own cards', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const caller = (sessionId: string, tabId = 'tab-1'): AgentCaller =>
    ({ tabId, cwd: '/w', session: { sessionId } }) as unknown as AgentCaller

  function verb() {
    const inbox = new Inbox(host())
    const koloft = new KoloftInbox({
      inbox,
      marks: () => [],
      sessionOfTab: () => undefined,
      liveTabOf: () => undefined,
      askOf: async () => undefined,
      answer: async () => undefined,
      butlerSide: () => false,
      watching: () => null
    })
    const run = inboxVerb({ inbox: () => inbox, whereOf: () => ({ workspace: 'koloft' }) })
    return { inbox, koloft, run }
  }

  const card = JSON.stringify({ title: 'Pull request 8 is ready', level: 'normal' })

  it('a wrong call is answered with the usage line, exit code 2', async () => {
    const { run } = verb()
    expect(await run(['frob'], caller('s1'))).toEqual({
      exit: 2,
      text: "koloft inbox: add <key> -- '<card JSON>' | update <key> -- '<fields JSON>' | move <key> <needs-you|in-progress|closed> [-- \"<status>\"] | delete <key> | list [<state>]"
    })
  })

  it('a card a session posts is about that session and shows where it runs', async () => {
    const { inbox, run } = verb()
    await run(['add', 'pr-8', '--', card], caller('s1'))
    expect(inbox.all()[0]).toMatchObject({
      session: 's1',
      postedBy: 's1',
      where: { workspace: 'koloft' }
    })
  })

  it('another session cannot move it', async () => {
    const { run } = verb()
    await run(['add', 'pr-8', '--', card], caller('s1'))
    const out = await run(['move', 'pr-8', 'closed'], caller('s2', 'tab-2'))
    expect(out.exit).not.toBe(0)
  })

  it('a card posted before the session has its id stays its own once the id comes', async () => {
    const { inbox, koloft, run } = verb()
    await run(['add', 'pr-8', '--', card], caller('', 'tab-1'))
    koloft.rebound('tab-1', 's1')
    await run(['move', 'pr-8', 'closed', '--', 'Merged'], caller('s1'))
    expect(inbox.all()[0]).toMatchObject({ state: 'closed', status: 'Merged', session: 's1' })
  })
})

describe('Koloft source — an ask card answers only the ask it shows', () => {
  const approval = (id: string): KoloftAsk & { id: string } => ({
    id,
    kind: 'approval',
    command: 'npm test'
  })
  const answeringWorld = (over: Partial<KoloftInboxDeps> = {}) => {
    const gave: (string | undefined)[] = []
    const w = world({
      askOf: async () => approval('ask-1'),
      answer: async (_tab, _reply, askId) => void gave.push(askId),
      ...over
    })
    return { w, gave }
  }

  it('the same ask asked again while its card was still being read is read again, so the card answers the ask open now', async () => {
    let open = 'ask-1'
    let release!: () => void
    let held: Promise<void> | undefined = new Promise((r) => (release = r))
    const reads: string[] = []
    const { w, gave } = answeringWorld({
      askOf: async () => {
        const now = open
        reads.push(now)
        await held
        return approval(now)
      }
    })
    w.mark([asking])
    await vi.waitFor(() => expect(reads).toEqual(['ask-1']))
    open = 'ask-2'
    held = undefined
    w.koloft.asked('t1')
    release()
    await vi.waitFor(() => expect(reads).toEqual(['ask-1', 'ask-2']))
    await vi.waitFor(() => expect(w.inbox.all()).toHaveLength(1))
    await w.koloft.answer('s-t1', { pick: 'yes' }, CARD_KEY)
    expect(gave).toEqual(['ask-2'])
  })

  it('a card the butler moved to In progress still answers only its own ask after other cards come and go', async () => {
    const { w, gave } = answeringWorld()
    w.mark([asking])
    await vi.waitFor(() => expect(w.inbox.all()).toHaveLength(1))
    w.inbox.move({ source: KOLOFT_SOURCE.id }, CARD_KEY, 'in-progress')
    w.mark([asking, { ...asking, tabId: 't2', sessionId: 's-t2' }])
    await vi.waitFor(() => expect(w.inbox.all()).toHaveLength(2))
    await w.koloft.answer('s-t1', { pick: 'yes' }, CARD_KEY)
    expect(gave).toEqual(['ask-1'])
  })
})
