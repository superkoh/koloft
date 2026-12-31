import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CodexObservation,
  userThread,
  type CodexEvent
} from '../../../../src/agents/codex/main/codexObservation'
import { TurnsLeftRunning } from '../../../../src/agents/codex/main/turnsLeftRunning'
import { SessionRuntime, turnOf, type StatusEdge } from '../../../../src/core/agent/sessionRuntime'
import { AttentionTracker } from '../../../../src/plugins/sessions/main/attention'
import { filesToldToASessionThatWroteThemAll } from '../../helpers/toldToAnotherSession'
import { PLAN_READY, type AttentionKind, type BackgroundItem } from '../../../../src/shared/types'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const thread = (id = A) => ({ id, cwd: '/repo', status: { type: 'idle' }, source: 'cli' })

const TAB = 'tab'

function fixture(leftRunning?: ConstructorParameters<typeof CodexObservation>[2]) {
  const runtime = new SessionRuntime()
  const events: CodexEvent[] = []
  const edges: StatusEdge[] = []
  const raised: AttentionKind[] = []
  const attention = new AttentionTracker((_pending, event) => {
    if (event) raised.push(event.kind)
  })
  runtime.on('status', (edge: StatusEdge) => {
    edges.push(edge)
    attention.asking(edge.tabId, edge.next === 'approval')
    attention.onStatusChange(edge.tabId, edge.prev, edge.next)
  })
  const observer = new CodexObservation(
    (event) => {
      events.push(event)
      if (event.type === 'bound') return runtime.forget(TAB)
      if (
        event.type === 'turn-failed' ||
        event.type === 'left-turn' ||
        event.type === 'follow-left-thread' ||
        event.type === 'interrupted' ||
        event.type === 'limits-picked'
      )
        return
      const turn = turnOf(event)
      if (turn) runtime.recordTurn(TAB, turn)
      else if (event.type === 'background-changed') runtime.setBackground(TAB, event.items)
    },
    undefined,
    leftRunning
  )
  const bound = () =>
    events.flatMap((e) => (e.type === 'bound' ? [{ thread: e.thread, change: e.change }] : []))
  const background = (): BackgroundItem[] | undefined =>
    events.flatMap((e) => (e.type === 'background-changed' ? [e.items] : [])).at(-1)
  const status = () => runtime.statusOf(TAB)
  const files = () => events.flatMap((e) => (e.type === 'files-changed' ? [e] : [])).at(-1)
  const turnDone = () => raised.filter((kind) => kind === 'turn-done').length
  const bind = (id = A, requestId = 1, method = 'thread/start', cwd?: string) => {
    observer.receive('client', { id: requestId, method, params: { cwd } })
    observer.receive('server', { id: requestId, result: { thread: thread(id) } })
  }
  const server = (method: string, params: object, id?: number) =>
    observer.receive('server', { id, method, params: { threadId: A, ...params } })
  return {
    runtime,
    events,
    edges,
    raised,
    attention,
    observer,
    bind,
    server,
    bound,
    background,
    files,
    status,
    turnDone
  }
}

// CODEX§17 CODEX§21
describe('CodexObservation: messages Koloft queued', () => {
  const userMessage = (clientId: string) => ({
    item: { type: 'userMessage', id: `u-${clientId}`, clientId, content: [] }
  })

  it('are still queued through the idle moment between two queued turns, and gone once the last one is taken', () => {
    const f = fixture()
    f.bind()
    f.observer.queuedMessage('koloft-a', 'a')
    f.observer.queuedMessage('koloft-b', 'b')
    f.server('turn/completed', { turn: { id: 't1' } })
    expect(f.observer.queueDrained()).toBe(false)
    f.server('turn/started', { turn: { id: 't2' } })
    f.server('item/started', userMessage('koloft-a'))
    expect(f.observer.queueDrained()).toBe(false)
    f.server('turn/started', { turn: { id: 't3' } })
    f.server('item/started', userMessage('koloft-b'))
    expect(f.observer.queueDrained()).toBe(true)
  })

  it('a refused one, or one left on a thread the session moved away from, does not hold the queue open', () => {
    const f = fixture()
    f.bind()
    f.observer.queuedMessage('koloft-a', 'a')
    f.observer.queueRefused('koloft-a')
    expect(f.observer.queueDrained()).toBe(true)
    f.observer.queuedMessage('koloft-b', 'b')
    f.bind(B, 2)
    expect(f.observer.queueDrained()).toBe(true)
  })

  // CODEX§34
  it('once an app-server dies, only a message whose turn began and never ended is handed back to send again; one still in Codex queue, one whose turn ended, even interrupted, is not', () => {
    const f = fixture()
    f.bind()
    f.observer.queuedMessage('koloft-done', 'answered')
    f.observer.queuedMessage('koloft-stopped', 'stopped by the owner')
    f.observer.queuedMessage('koloft-cut', 'the report')
    f.observer.queuedMessage('koloft-waiting', 'still queued')
    f.server('turn/started', { turn: { id: 't1' } })
    f.server('item/started', { ...userMessage('koloft-done'), turnId: 't1' })
    f.server('turn/completed', { turn: { id: 't1', status: 'completed' } })
    f.server('turn/started', { turn: { id: 't2' } })
    f.server('item/started', { ...userMessage('koloft-stopped'), turnId: 't2' })
    f.server('turn/completed', { turn: { id: 't2', status: 'interrupted' } })
    f.server('turn/started', { turn: { id: 't3' } })
    f.server('item/started', { ...userMessage('koloft-cut'), turnId: 't3' })
    expect(f.observer.takeQueuedCutOffByAReplacedServer()).toEqual([])
    f.observer.serverReplaced('cut off')
    expect(f.observer.takeQueuedCutOffByAReplacedServer().map((cut) => cut.text)).toEqual([
      'the report'
    ])
    expect(f.observer.takeQueuedCutOffByAReplacedServer()).toEqual([])
    expect(f.observer.queueDrained()).toBe(false)
  })

  // CODEX§34
  it('a message already sent again once comes back marked as such when that turn is cut off too', () => {
    const f = fixture()
    f.bind()
    f.observer.queuedMessage('koloft-again', 'the report', true)
    f.server('turn/started', { turn: { id: 't1' } })
    f.server('item/started', { ...userMessage('koloft-again'), turnId: 't1' })
    f.observer.serverReplaced('cut off')
    expect(f.observer.takeQueuedCutOffByAReplacedServer()).toEqual([
      expect.objectContaining({ text: 'the report', sentAgain: true })
    ])
  })

  // CODEX§34
  it('of two messages whose turns were never seen to end, only the one that started the turn the app-server died in is handed back, as the turn before it was over by then', () => {
    const f = fixture()
    f.bind()
    f.observer.queuedMessage('koloft-over', 'the first report')
    f.observer.queuedMessage('koloft-cut', 'the second report')
    f.server('turn/started', { turn: { id: 't1' } })
    f.server('item/started', { ...userMessage('koloft-over'), turnId: 't1' })
    f.server('turn/started', { turn: { id: 't2' } })
    f.server('item/started', { ...userMessage('koloft-cut'), turnId: 't2' })
    f.observer.serverReplaced('cut off')
    expect(f.observer.takeQueuedCutOffByAReplacedServer().map((cut) => cut.text)).toEqual([
      'the second report'
    ])
  })

  // CODEX§34
  it('a message whose turn began on a thread the session then left is not sent again', () => {
    const f = fixture()
    f.bind()
    f.observer.queuedMessage('koloft-cut', 'the report')
    f.server('turn/started', { turn: { id: 't1' } })
    f.server('item/started', { ...userMessage('koloft-cut'), turnId: 't1' })
    f.observer.serverReplaced('cut off')
    f.bind(B, 2)
    expect(f.observer.takeQueuedCutOffByAReplacedServer()).toEqual([])
  })
})

// CODEX§34
describe('CodexObservation: an app-server replaced under a tab with no turn running', () => {
  const taken = (f: ReturnType<typeof fixture>) => {
    f.observer.queuedMessage('koloft-a', 'the report')
    f.server('turn/started', { turn: { id: 't1' } })
    f.server('item/started', {
      item: { type: 'userMessage', id: 'u1', clientId: 'koloft-a', content: [] },
      turnId: 't1'
    })
  }

  it('does not have a message the new server is working on sent a second time', () => {
    const f = fixture()
    f.bind()
    f.observer.serverReplaced('none')
    taken(f)
    expect(f.observer.takeQueuedCutOffByAReplacedServer()).toEqual([])
  })

  it('still has the message sent again that an earlier server was working on when it died', () => {
    const f = fixture()
    f.bind()
    taken(f)
    f.observer.serverReplaced('cut off')
    f.observer.serverReplaced('none')
    expect(f.observer.takeQueuedCutOffByAReplacedServer().map((cut) => cut.text)).toEqual([
      'the report'
    ])
  })
})

// CODEX§34
describe('CodexObservation: a TUI that reconnects', () => {
  it('re-opening the thread it already shows keeps the running turn, so its end is still seen and what it said still counts', () => {
    const f = fixture()
    f.bind()
    f.server('turn/started', { turn: { id: 't1' } })
    f.server('item/completed', {
      item: { type: 'userMessage', id: 'u1', content: [{ type: 'text', text: 'hello' }] }
    })
    f.observer.receive('client', { id: 2, method: 'thread/resume', params: { threadId: A } })
    f.observer.receive('server', {
      id: 2,
      result: { thread: { ...thread(), status: { type: 'active', activeFlags: [] }, turns: [] } }
    })
    expect(f.status()).toBe('working')
    f.server('item/completed', { item: { type: 'agentMessage', id: 'a1', text: 'hi there' } })
    f.server('thread/status/changed', { status: { type: 'idle' } })
    f.server('turn/completed', { turn: { id: 't1', status: 'completed' } })
    expect(f.status()).toBe('waiting')
    const ended = f.events.flatMap((e) => (e.type === 'turn-ended' ? [e.turn] : []))
    expect(ended.map((turn) => [turn.said.map((line) => line.text), turn.reply])).toEqual([
      [['hello'], 'hi there']
    ])
  })

  it('once a new app-server took over, the turn the old one was running no longer counts as working, even before the screen is back', () => {
    const f = fixture()
    f.bind()
    f.server('turn/started', { turn: { id: 't1' } })
    expect(f.status()).toBe('working')
    f.observer.serverReplaced('cut off')
    expect(f.status()).toBe('waiting')
  })

  it.each([
    [
      'an approval',
      'waitingOnApproval',
      'item/commandExecution/requestApproval',
      { command: 'npm test' }
    ],
    [
      'an answer',
      'waitingOnUserInput',
      'item/tool/requestUserInput',
      { questions: [{ id: 'colour', question: 'Which?', options: [{ label: 'Red' }] }] }
    ]
  ])(
    'once a new app-server took over from one lost while the line to its machine was broken, %s the old one waited for is no longer asked, and the row ends rather than asks again when the screen is back on the idle thread',
    (_what, flag, method, params) => {
      const f = fixture()
      f.bind()
      f.server('turn/started', { turn: { id: 't1' } })
      f.server(method, params, 7)
      f.server('thread/status/changed', { status: { type: 'active', activeFlags: [flag] } })
      expect(f.status()).toBe('approval')
      expect(f.observer.asksStill('7')).toBe(true)

      f.observer.serverReplaced('may have ended')
      expect(f.observer.asksStill('7')).toBe(false)
      expect(f.observer.openAsk()).toBeUndefined()
      expect(f.status()).toBe('working')

      f.bind(A, 2, 'thread/resume')
      expect(f.status()).toBe('waiting')
    }
  )

  it('an ask of a new app-server never passes for one the old server asked, though the new one counts its asks from the same number again', () => {
    const asks = 'item/commandExecution/requestApproval'
    const f = fixture()
    f.bind()
    f.server('turn/started', { turn: { id: 't1' } })
    f.server(asks, { command: 'make a' }, 0)
    const before = String(f.observer.openAsk()!.id)

    f.observer.serverReplaced('cut off')
    f.bind(A, 2, 'thread/resume')
    f.server('turn/started', { turn: { id: 't2' } })
    f.server(asks, { command: 'rm -rf build' }, 0)
    expect(f.observer.openAsk()).toMatchObject({ command: 'rm -rf build' })
    expect(String(f.observer.openAsk()!.id)).not.toBe(before)
    expect(f.observer.asksStill(before)).toBe(false)
  })
})

// CODEX§21
describe('CodexObservation: a conversation the tab moved away from while it worked', () => {
  const CHILD = '33333333-3333-4333-8333-333333333333'
  const helper = (kind: 'started' | 'interrupted') => ({
    item: {
      type: 'subAgentActivity',
      id: 'call',
      kind,
      agentThreadId: CHILD,
      agentPath: '/root/x'
    }
  })
  const newsOf = (f: ReturnType<typeof fixture>) =>
    f.events.flatMap((e) => (e.type === 'left-turn' ? [[e.threadId, e.news]] : []))
  const leftWorking = (whileOnScreen: (f: ReturnType<typeof fixture>) => void = () => {}) => {
    const f = fixture()
    f.bind()
    f.server('turn/started', { turn: { id: 'left' } })
    whileOnScreen(f)
    f.bind(B, 2)
    return f
  }

  it('is told as working, as asking what it or a sub-agent of it asks until that is answered, and as ended, all under its own thread, while the conversation on screen stays as it is', () => {
    const f = leftWorking((onScreen) => onScreen.server('item/started', helper('started')))
    const onScreen = f.status()
    f.server('item/commandExecution/requestApproval', { command: 'npm test' }, 7)
    f.server('serverRequest/resolved', { requestId: 7 })
    const colour = { question: 'Which colour?', options: [{ label: 'Red' }, { label: 'Green' }] }
    f.server(
      'item/tool/requestUserInput',
      { threadId: CHILD, questions: [{ id: 'colour', header: 'Colour', ...colour }] },
      8
    )
    f.server('serverRequest/resolved', { threadId: CHILD, requestId: 8 })
    f.server('turn/completed', { turn: { id: 'left', status: 'completed' } })
    expect(newsOf(f)).toEqual([
      [A, { turn: 'working' }],
      [A, { turn: 'approval', ask: { id: 7, command: 'npm test' } }],
      [A, { turn: 'working' }],
      [
        A,
        {
          turn: 'approval',
          ask: expect.objectContaining({
            id: 8,
            questions: [expect.objectContaining({ question: 'Which colour?' })]
          })
        }
      ],
      [A, { turn: 'working' }],
      [A, { turn: 'ended' }]
    ])
    expect(f.status()).toBe(onScreen)
    expect(f.turnDone()).toBe(0)
  })

  it('is told as asking from the start when it was asking as the tab moved away', () => {
    const f = leftWorking((onScreen) =>
      onScreen.server('item/commandExecution/requestApproval', { command: 'npm test' }, 7)
    )
    expect(newsOf(f)).toEqual([[A, { turn: 'approval', ask: { id: 7, command: 'npm test' } }]])
    expect(f.status()).not.toBe('approval')
  })

  // CODEX§34
  it.each([
    { rawId: 0, asks: 'once the tab has moved away' },
    { rawId: 7, asks: 'once the tab has moved away' },
    { rawId: 0, asks: 'while it is on screen' },
    { rawId: 7, asks: 'while it is on screen' }
  ])(
    'whose app-server was replaced before and that asks $asks, as request $rawId, is told as working again as soon as that is answered',
    ({ rawId, asks }) => {
      const f = fixture()
      f.bind()
      f.observer.serverReplaced('none')
      f.bind(A, 2, 'thread/resume')
      f.server('turn/started', { turn: { id: 'left' } })
      const asksNow = (): void =>
        f.server('item/commandExecution/requestApproval', { command: 'npm test' }, rawId)
      if (asks === 'while it is on screen') asksNow()
      f.bind(B, 3)
      if (asks === 'once the tab has moved away') asksNow()
      expect(newsOf(f).at(-1)).toMatchObject([A, { turn: 'approval' }])
      f.server('serverRequest/resolved', { requestId: rawId })
      expect(newsOf(f).at(-1)).toEqual([A, { turn: 'working' }])
      expect(f.observer.unseenNow()).toEqual([{ threadId: A, asks: false }])
    }
  )

  it.each([
    [
      'a failed turn as ended with why',
      { status: 'failed', error: { message: 'quota hit' } },
      { turn: 'ended', failed: 'quota hit' }
    ],
    ['an interrupted turn as gone, never as ended', { status: 'interrupted' }, { turn: 'gone' }]
  ])('tells %s', (_how, turn, news) => {
    const f = leftWorking()
    f.server('turn/completed', { turn: { id: 'left', ...turn } })
    expect(newsOf(f).at(-1)).toEqual([A, news])
  })

  it('whose own turn was over as the tab moved away keeps asking what its sub-agent asked, and reads neither asking nor working once that is answered and the sub-agent has ended', () => {
    const f = fixture()
    f.bind()
    f.server('turn/started', { turn: { id: 'main' } })
    f.server('item/started', helper('started'))
    f.server('turn/started', { threadId: CHILD, turn: { id: 'child' } })
    f.server('turn/completed', { turn: { id: 'main', status: 'completed' } })
    f.server('item/commandExecution/requestApproval', { threadId: CHILD, command: 'ls' }, 7)
    f.bind(B, 2)
    expect(f.observer.unseenNow()).toEqual([{ threadId: A, asks: true }])
    f.server('serverRequest/resolved', { threadId: CHILD, requestId: 7 })
    f.server('turn/completed', { threadId: CHILD, turn: { id: 'child', status: 'completed' } })
    expect(f.observer.unseenNow()).toEqual([])
  })

  it('keeps asking what a sub-agent of it asked, though its own turn ends or its next one starts first, until that is answered', () => {
    const f = leftWorking((onScreen) => onScreen.server('item/started', helper('started')))
    const asks = () => f.observer.unseenNow().map((left) => left.asks)
    f.server('item/commandExecution/requestApproval', { threadId: CHILD, command: 'ls' }, 7)
    f.server('turn/completed', { turn: { id: 'left', status: 'completed' } })
    expect(asks()).toEqual([true])
    f.server('turn/started', { turn: { id: 'next' } })
    expect(asks()).toEqual([true])
    f.server('serverRequest/resolved', { threadId: CHILD, requestId: 7 })
    expect(asks()).toEqual([false])
    f.server('turn/completed', { turn: { id: 'next', status: 'completed' } })
    expect(asks()).toEqual([])
  })

  // CODEX§4
  it.each([
    [
      'closes',
      {
        item: {
          type: 'collabAgentToolCall',
          id: 'close',
          tool: 'closeAgent',
          status: 'completed',
          senderThreadId: A,
          receiverThreadIds: [CHILD],
          agentsStates: { [CHILD]: { status: 'running' } }
        }
      }
    ],
    ['interrupts', helper('interrupted')]
  ])(
    'no longer asks what a sub-agent of it asked once it %s that sub-agent, though the sub-agent has said nothing of its end yet',
    (_how, item) => {
      const f = leftWorking((onScreen) => onScreen.server('item/started', helper('started')))
      f.server('item/commandExecution/requestApproval', { threadId: CHILD, command: 'ls' }, 7)
      expect(f.observer.unseenNow()).toEqual([{ threadId: A, asks: true }])
      f.server('item/completed', item)
      expect(newsOf(f).at(-1)).toEqual([A, { turn: 'working' }])
      expect(f.observer.unseenNow()).toEqual([{ threadId: A, asks: false }])
    }
  )

  it('with two turns live stays working until the last of them ends', () => {
    const f = leftWorking((onScreen) => onScreen.server('turn/started', { turn: { id: 'next' } }))
    f.server('turn/completed', { turn: { id: 'left', status: 'completed' } })
    expect(newsOf(f)).toEqual([[A, { turn: 'working' }]])
    expect(f.observer.unseenNow()).toEqual([{ threadId: A, asks: false }])
    f.server('turn/completed', { turn: { id: 'next', status: 'completed' } })
    expect(newsOf(f).at(-1)).toEqual([A, { turn: 'ended' }])
    expect(f.observer.unseenNow()).toEqual([])
  })

  it('is held by the tab, left working or idle, until its server closes it or is replaced', () => {
    const f = leftWorking()
    expect([A, B, CHILD].map((id) => f.observer.holds(id))).toEqual([true, true, false])
    f.server('thread/closed', {})
    expect(f.observer.holds(A)).toBe(false)
    expect(newsOf(f).at(-1)).toEqual([A, { turn: 'gone' }])

    f.bind(CHILD, 3)
    expect(f.observer.holds(B)).toBe(true)
    f.observer.serverReplaced('none')
    expect([B, CHILD].map((id) => f.observer.holds(id))).toEqual([false, true])
  })

  // CODEX§34
  it.each(['none', 'cut off', 'may have ended'] as const)(
    'left at work is told as gone and no longer held once its server is replaced, when what is said of the turn on screen is “%s”',
    (itsTurn) => {
      const f = leftWorking()
      f.observer.serverReplaced(itsTurn)
      expect(newsOf(f).at(-1)).toEqual([A, { turn: 'gone' }])
      expect(f.observer.holds(A)).toBe(false)
    }
  )
})

const AN_UNFINISHED_CHILD = expect.objectContaining({
  kind: 'agent',
  state: 'waiting',
  letsTheSessionSleep: true
})

describe('CodexObservation', () => {
  it('binds only foreground user threads with valid identities', () => {
    for (const extra of [
      { ephemeral: true },
      { parentThreadId: B },
      { threadSource: 'system' },
      { canAcceptDirectInput: false },
      { source: { subAgent: 'review' } },
      { id: 'not-a-uuid' },
      { cwd: 'relative' }
    ]) {
      expect(userThread({ ...thread(), ...extra })).toBeNull()
    }
    expect(userThread({ ...thread(), forkedFromId: B })).not.toBeNull()
  })

  it('distinguishes replacement from switching and uses the requested runtime cwd', () => {
    const f = fixture()
    f.bind()
    f.bind(B, 2, 'thread/resume', '/chosen-checkout')
    expect(f.bound().map((b) => b.change)).toEqual(['replace', 'switch'])
    expect(f.bound().at(-1)?.thread.cwd).toBe('/chosen-checkout')
  })

  it('does not bind a delayed response over a newer foreground switch', () => {
    const f = fixture()
    f.observer.receive('client', { id: 1, method: 'thread/start' })
    f.observer.receive('client', { id: 2, method: 'thread/resume' })
    f.observer.receive('server', { id: 2, result: { thread: thread(B) } })
    f.observer.receive('server', { id: 1, result: { thread: thread() } })
    expect(f.bound()).toHaveLength(1)
    expect(f.bound()[0].thread.id).toBe(B)
  })

  it('uses the effective server cwd and model rather than the stored thread metadata', () => {
    const f = fixture()
    f.observer.receive('client', { id: 1, method: 'thread/resume', params: { cwd: '/requested' } })
    f.observer.receive('server', {
      id: 1,
      result: { cwd: '/effective', model: 'model-from-runtime', thread: thread() }
    })
    expect(f.bound().at(-1)?.thread).toMatchObject({
      cwd: '/effective',
      model: 'model-from-runtime'
    })
  })

  it('requires successful current unsubscribe before recognizing native exit', () => {
    const f = fixture()
    f.bind()
    f.observer.receive('client', { id: 2, method: 'thread/unsubscribe', params: { threadId: A } })
    expect(f.observer.unsubscribed).toBe(false)
    f.observer.receive('server', { id: 2, error: { message: 'refused' } })
    expect(f.observer.unsubscribed).toBe(false)
    f.observer.receive('client', { id: 3, method: 'thread/unsubscribe', params: { threadId: A } })
    f.observer.receive('server', { id: 3, result: { status: 'unsubscribed' } })
    expect(f.observer.unsubscribed).toBe(true)
    f.observer.receive('client', { id: 4, method: 'thread/resume' })
    f.observer.receive('server', { id: 4, error: { message: 'failed' } })
    expect(f.observer.unsubscribed).toBe(false)
  })

  it('ignores old turn completions after A to B to A without clearing current attention', () => {
    const f = fixture()
    f.bind()
    f.server('turn/started', { turn: { id: 'old' } })
    f.bind(B, 2, 'thread/resume')
    f.bind(A, 3, 'thread/resume')
    f.server('turn/started', { turn: { id: 'current' } })
    f.server('item/commandExecution/requestApproval', {}, 50)
    const edges = f.edges.length
    f.server('turn/completed', { turn: { id: 'old', status: 'completed' } })
    expect(f.edges).toHaveLength(edges)
    expect(f.status()).toBe('approval')
    expect(f.attention.list().map((e) => e.kind)).toEqual(['approval'])
  })

  it('a tool question holds across status updates and marks the row as needing you, as an approval or a Claude question does, until it is answered', () => {
    const f = fixture()
    f.bind()
    f.server('turn/started', { turn: { id: 'turn' } })
    f.server('item/tool/requestUserInput', {}, 50)
    f.server('thread/status/changed', { status: { type: 'active' } })
    expect(f.status()).toBe('approval')
    expect(f.attention.list()).toHaveLength(1)
    f.observer.receive('client', { id: 50, result: { answers: {} } })
    expect(f.status()).toBe('working')
  })

  // CODEX§20
  it('a tool question the TUI lets go with no answer stays marked as unanswered, through the end of that turn and a resume of the same thread, until the next turn starts or a later question is answered; an answered one or an error reply never is', () => {
    const f = fixture()
    f.bind()
    const ask = (id: number) =>
      f.server('item/tool/requestUserInput', { questions: [{ id: 'colour' }] }, id)
    const reply = (id: number, frame: object) => f.observer.receive('client', { id, ...frame })
    const green = { result: { answers: { colour: { answers: ['Green'] } } } }
    f.server('turn/started', { turn: { id: 'asked' } })
    ask(0)
    reply(0, green)
    ask(1)
    reply(1, { error: { code: -1, message: 'failed' } })
    expect(f.observer.questionWentUnanswered()).toBe(false)

    ask(2)
    reply(2, { result: { answers: {} } })
    f.server('turn/completed', { turn: { id: 'asked' } })
    f.bind(A, 9, 'thread/resume')
    expect(f.observer.questionWentUnanswered()).toBe(true)

    f.server('turn/started', { turn: { id: 'owner wrote' } })
    expect(f.observer.questionWentUnanswered()).toBe(false)
    ask(3)
    reply(3, { result: { answers: {} } })
    ask(4)
    reply(4, green)
    expect(f.observer.questionWentUnanswered()).toBe(false)
  })

  // CODEX§20
  it('holds an open question only in the shapes that were probed, questions with options or one enum field with options, until the TUI answers it', () => {
    const f = fixture()
    f.bind()
    f.server('turn/started', { turn: { id: 'turn' } })
    const colours = [
      { label: 'Red', description: 'Choose red.' },
      { label: 'Green', description: 'Choose green.' }
    ]
    const asked = { question: 'Which colour do you prefer?', options: colours }
    f.server(
      'item/tool/requestUserInput',
      {
        questions: [
          {
            id: 'colour',
            header: 'Colour',
            question: asked.question,
            isOther: true,
            options: colours
          }
        ]
      },
      0
    )
    expect(f.observer.openAsk()).toEqual({
      id: 0,
      questions: [{ ...asked, takesOwnWords: true, picksSeveral: false }],
      shownBy: expect.any(Number)
    })
    f.observer.receive('client', { id: 0, result: { answers: { colour: { answers: ['Green'] } } } })
    expect(f.observer.openAsk()).toBeUndefined()

    const enumField = {
      type: 'object',
      properties: { colour: { type: 'string', enum: ['Red', 'Green'] } }
    }
    f.server(
      'mcpServer/elicitation/request',
      { mode: 'form', message: 'Which?', requestedSchema: enumField },
      1
    )
    expect(f.observer.openAsk()).toEqual({
      id: 1,
      questions: [
        {
          question: 'Which?',
          options: [{ label: 'Red' }, { label: 'Green' }],
          takesOwnWords: false,
          picksSeveral: false
        }
      ],
      shownBy: expect.any(Number)
    })
    f.observer.receive('client', {
      id: 1,
      result: { action: 'accept', content: { colour: 'Red' } }
    })

    f.server(
      'item/tool/requestUserInput',
      {
        questions: [
          { id: 'a', question: 'A?', isOther: true, options: colours },
          { id: 'b', question: 'B?', options: colours }
        ]
      },
      2
    )
    expect(f.observer.openAsk()).toEqual({
      id: 2,
      questions: [
        { question: 'A?', options: colours, takesOwnWords: true, picksSeveral: false },
        { question: 'B?', options: colours, takesOwnWords: false, picksSeveral: false }
      ],
      shownBy: expect.any(Number)
    })
    f.observer.receive('client', {
      id: 2,
      result: { answers: { a: { answers: ['Red'] }, b: { answers: ['Green'] } } }
    })
    f.server(
      'item/tool/requestUserInput',
      { questions: [{ id: 'free', question: 'Name?', options: null }] },
      3
    )
    const twoFields = {
      type: 'object',
      properties: { a: { type: 'string', enum: ['x'] }, b: { type: 'string' } }
    }
    f.server(
      'mcpServer/elicitation/request',
      { mode: 'form', message: 'Two?', requestedSchema: twoFields },
      4
    )
    f.server(
      'mcpServer/elicitation/request',
      { mode: 'url', message: 'Open?', url: 'https://x' },
      5
    )
    expect(f.observer.openAsk()).toBeUndefined()
    expect(f.status()).toBe('approval')
  })

  // CODEX§26
  it('reads an MCP tool approval as one question, marked as a tool approval, with the choices Codex draws for it, and every parameter whole, laid out as Codex shows the first three', () => {
    const f = fixture()
    f.bind()
    const approval = (persist: unknown, params: { name: string; value: unknown }[]) => ({
      serverName: 'probe',
      mode: 'form',
      _meta: {
        codex_approval_kind: 'mcp_tool_call',
        ...(persist === undefined ? {} : { persist }),
        tool_name: 'ping',
        tool_params_display: params.map((p) => ({ ...p, display_name: p.name }))
      },
      message: 'Allow the probe MCP server to run tool "ping"?',
      requestedSchema: { type: 'object', properties: {} }
    })
    const asked = () => {
      const open = f.observer.openAsk()
      return (
        open &&
        'questions' in open && {
          id: open.id,
          questions: open.questions.map((q) => ({ ...q, options: q.options.map((o) => o.label) }))
        }
      )
    }

    f.server(
      'mcpServer/elicitation/request',
      approval(
        ['session', 'always'],
        [
          { name: 'a_long', value: `start-${'a'.repeat(200)}` },
          { name: 'b_nested', value: { deep: [1, { x: 'y' }] } },
          { name: 'c_note', value: 'line one\nline two' },
          { name: 'd_host', value: 'example.com' }
        ]
      ),
      0
    )
    expect(asked()).toEqual({
      id: 0,
      questions: [
        {
          question: [
            'Allow the probe MCP server to run tool "ping"?',
            '',
            `a_long: start-${'a'.repeat(200)}`,
            'b_nested: {"deep": [1, {"x": "y"}]}',
            'c_note: line one line two',
            'd_host: example.com'
          ].join('\n'),
          options: ['Allow', 'Allow for this session', 'Always allow', 'Cancel'],
          takesOwnWords: false,
          picksSeveral: false,
          approvesATool: true
        }
      ]
    })
    f.observer.receive('client', { id: 0, result: { action: 'cancel', content: null } })

    f.server('mcpServer/elicitation/request', approval(undefined, []), 1)
    expect(asked()).toEqual({
      id: 1,
      questions: [
        {
          question: 'Allow the probe MCP server to run tool "ping"?',
          options: ['Allow', 'Cancel'],
          takesOwnWords: false,
          picksSeveral: false,
          approvesATool: true
        }
      ]
    })
    f.observer.receive('client', { id: 1, result: { action: 'accept', content: null } })

    f.server('mcpServer/elicitation/request', approval(['session'], []), 2)
    expect(f.observer.openAsk()).toBeUndefined()
  })

  it('notifies once per live turn that ends, interrupted or completed, and never for a replayed completion', () => {
    const f = fixture()
    f.bind()
    f.server('turn/started', { turn: { id: 'first' } })
    f.server('turn/completed', { turn: { id: 'first', status: 'interrupted' } })
    f.server('turn/started', { turn: { id: 'second' } })
    f.server('turn/completed', { turn: { id: 'second', status: 'completed' } })
    f.server('turn/completed', { turn: { id: 'second', status: 'completed' } })
    expect(f.turnDone()).toBe(2)
  })

  // CODEX§13
  it('counts cached input apart from fresh input, prices the tokens by model, and reports context as a ratio', () => {
    const f = fixture()
    const usage = () => f.events.flatMap((e) => (e.type === 'usage' ? [e.usage] : []))
    f.observer.receive('client', { id: 1, method: 'thread/start', params: {} })
    f.observer.receive('server', { id: 1, result: { thread: thread(), model: 'gpt-5' } })
    f.server('thread/tokenUsage/updated', { tokenUsage: { total: {}, last: {} } })
    expect(usage()).toEqual([])
    f.server('thread/tokenUsage/updated', {
      tokenUsage: {
        total: { inputTokens: 1_000_000, outputTokens: 100_000, cachedInputTokens: 400_000 },
        last: { totalTokens: 25 },
        modelContextWindow: 100
      }
    })
    const last = usage().at(-1)!
    expect(last).toMatchObject({
      inTok: 600_000,
      cacheReadTok: 400_000,
      ctxPct: 0.25,
      cacheWriteTok: 0
    })
    expect(last.costUsd).toBeCloseTo(0.6 * 1.25 + 0.4 * 0.125 + 0.1 * 10)
  })

  // CODEX§13
  it('prices each request above 272K input at the long-context price, counting a repeated frame once', () => {
    const f = fixture()
    const cost = () =>
      f.events.flatMap((e) => (e.type === 'usage' ? [e.usage] : [])).at(-1)!.costUsd
    f.observer.receive('client', { id: 1, method: 'thread/start', params: {} })
    f.observer.receive('server', { id: 1, result: { thread: thread(), model: 'gpt-6.1-sol' } })
    const short = { inputTokens: 100_000, cachedInputTokens: 0, outputTokens: 1000 }
    f.server('thread/tokenUsage/updated', { tokenUsage: { total: short, last: short } })
    expect(cost()).toBeCloseTo(0.1 * 2 + 0.001 * 10)
    const long = { inputTokens: 300_000, cachedInputTokens: 100_000, outputTokens: 2000 }
    const total = { inputTokens: 400_000, cachedInputTokens: 100_000, outputTokens: 3000 }
    const frame = { tokenUsage: { total, last: long } }
    f.server('thread/tokenUsage/updated', frame)
    const shortTotal = 0.3 * 2 + 0.1 * 0.1 + 0.003 * 10
    const surcharge = 0.2 * 4 + 0.1 * 0.2 + 0.002 * 15 - (0.2 * 2 + 0.1 * 0.1 + 0.002 * 10)
    expect(cost()).toBeCloseTo(shortTotal + surcharge)
    f.server('thread/tokenUsage/updated', frame)
    expect(cost()).toBeCloseTo(shortTotal + surcharge)
  })

  it('leaves the cost out when the model has no known price', () => {
    const f = fixture()
    f.bind()
    f.server('thread/tokenUsage/updated', {
      tokenUsage: { total: { inputTokens: 50, outputTokens: 5, cachedInputTokens: 10 }, last: {} }
    })
    const last = f.events.flatMap((e) => (e.type === 'usage' ? [e.usage] : [])).at(-1)!
    expect(last.inTok).toBe(40)
    expect(last.costUsd).toBeUndefined()
  })

  // CODEX§4
  it('keeps a main turn working until its spawned child finishes, without rebinding to the child', () => {
    const f = fixture()
    f.bind()
    f.server('turn/started', { turn: { id: 'main' } })
    f.server('item/completed', {
      item: {
        type: 'collabAgentToolCall',
        id: 'spawn',
        tool: 'spawnAgent',
        status: 'completed',
        senderThreadId: A,
        receiverThreadIds: [B],
        agentsStates: { [B]: { status: 'pendingInit' } }
      }
    })
    f.server('thread/status/changed', { threadId: B, status: { type: 'active', activeFlags: [] } })
    f.server('turn/started', { threadId: B, turn: { id: 'child' } })
    f.server('thread/status/changed', { status: { type: 'idle' } })
    f.server('turn/completed', { turn: { id: 'main', status: 'completed' } })
    expect(f.status()).toBe('working')
    expect(f.background()).toEqual([expect.objectContaining({ kind: 'agent', state: 'working' })])
    expect(f.turnDone()).toBe(0)
    f.server('thread/status/changed', { threadId: B, status: { type: 'idle' } })
    f.server('turn/completed', { threadId: B, turn: { id: 'child', status: 'completed' } })
    expect(f.status()).toBe('waiting')
    expect(f.turnDone()).toBe(1)
    expect(f.bound()).toHaveLength(1)
  })

  // CODEX§4
  it('keeps a main turn working until a child announced as sub-agent activity finishes, in the order Codex sends it', () => {
    const f = fixture()
    f.bind()
    f.server('turn/started', { turn: { id: 'main' } })
    const activity = (kind: string) => ({
      item: { type: 'subAgentActivity', id: 'call', kind, agentThreadId: B, agentPath: '/root/x' }
    })
    f.server('item/started', activity('started'))
    f.server('thread/status/changed', { threadId: B, status: { type: 'idle' } })
    f.server('item/completed', activity('started'))
    f.server('thread/status/changed', { threadId: B, status: { type: 'active', activeFlags: [] } })
    f.server('turn/started', { threadId: B, turn: { id: 'child' } })
    f.server('thread/status/changed', { status: { type: 'idle' } })
    f.server('turn/completed', { turn: { id: 'main', status: 'completed' } })
    expect(f.status()).toBe('working')
    expect(f.background()).toEqual([expect.objectContaining({ kind: 'agent', state: 'working' })])
    expect(f.turnDone()).toBe(0)
    f.server('item/started', activity('completed'))
    f.server('thread/status/changed', { threadId: B, status: { type: 'idle' } })
    f.server('turn/completed', { threadId: B, turn: { id: 'child', status: 'completed' } })
    f.server('item/completed', activity('completed'))
    expect(f.status()).toBe('waiting')
    expect(f.background()).toEqual([])
    expect(f.turnDone()).toBe(1)
    expect(f.bound()).toHaveLength(1)
  })

  const callOnTheChild = (tool: string, status: string) => ({
    item: {
      type: 'collabAgentToolCall',
      id: tool,
      tool,
      status: 'completed',
      senderThreadId: A,
      receiverThreadIds: [B],
      agentsStates: { [B]: { status } }
    }
  })
  const childActivity = (kind: string) => ({
    item: { type: 'subAgentActivity', id: 'call', kind, agentThreadId: B }
  })
  const SPAWNED_BY_A_TOOL_CALL = callOnTheChild('spawnAgent', 'pendingInit')

  // CODEX§4
  describe.each([
    { how: 'a tool call', started: SPAWNED_BY_A_TOOL_CALL },
    ...[true, false].map((endToldFirst) => ({
      how: `sub-agent activity, whose end is told ${endToldFirst ? 'before' : 'after'} its last turn is over`,
      started: childActivity('started'),
      ended: { toldFirst: endToldFirst, ...childActivity('completed') }
    }))
  ])('a turn that ended over a child spawned by $how', (row) => {
    const { started, ended }: { started: object; ended?: { toldFirst: boolean } } = row
    const overAChild = () => {
      const f = fixture()
      f.bind()
      const held = async () => ({
        working: await f.runtime.stillWorking(TAB),
        waitsOn: f.runtime.parkedWork(TAB)
      })
      const childStarts = (id: string) => {
        f.server('thread/status/changed', {
          threadId: B,
          status: { type: 'active', activeFlags: [] }
        })
        f.server('turn/started', { threadId: B, turn: { id } })
      }
      const childSaysIdleThenItsTurnIsOver = async (id: string, status: string) => {
        f.server('thread/status/changed', { threadId: B, status: { type: 'idle' } })
        const known = status === 'completed' && ended?.toldFirst
        expect(await held(), 'idle, its turn not over').toEqual({ working: !known, waitsOn: [] })
        f.server('turn/completed', { threadId: B, turn: { id, status } })
      }
      const childEnds = async (id: string) => {
        if (ended?.toldFirst) f.server('item/started', ended)
        await childSaysIdleThenItsTurnIsOver(id, 'completed')
        if (!ended) return
        if (!ended.toldFirst) f.server('item/started', ended)
        f.server('item/completed', ended)
      }
      const childStopsShort = async (id: string, status: 'failed' | 'interrupted') => {
        if (status === 'interrupted') return childSaysIdleThenItsTurnIsOver(id, status)
        f.server('thread/status/changed', { threadId: B, status: { type: 'systemError' } })
        f.server('turn/completed', { threadId: B, turn: { id, status } })
      }
      f.server('turn/started', { turn: { id: 'main' } })
      f.server('item/completed', started)
      childStarts('child')
      f.server('turn/completed', { turn: { id: 'main', status: 'completed' } })
      return { f, held, childStarts, childEnds, childStopsShort }
    }

    it('still works while the child works or asks, until its turn is over and not just until it is idle, and has nothing left to wait for once the child is done, though nobody closed it', async () => {
      const { f, held, childStarts, childEnds } = overAChild()
      expect(await held()).toEqual({ working: true, waitsOn: [] })
      for (const [id, ask] of [
        'item/commandExecution/requestApproval',
        'item/tool/requestUserInput'
      ].entries()) {
        f.server(ask, { threadId: B }, id)
        expect(await held(), ask).toEqual({ working: true, waitsOn: [] })
        f.observer.receive('client', { id, result: {} })
      }
      await childEnds('child')
      expect(await held()).toEqual({ working: false, waitsOn: [] })
      if (ended) return
      childStarts('new work')
      expect(await held()).toEqual({ working: true, waitsOn: [] })
      await childEnds('new work')
      expect(await held()).toEqual({ working: false, waitsOn: [] })
    })

    it.each(['failed', 'interrupted'] as const)(
      'waits on the child once its last turn ended as “%s”, though the session may sleep over it, until new work it was given ends well',
      async (status) => {
        const { held, childStarts, childEnds, childStopsShort } = overAChild()
        await childStopsShort('child', status)
        const waitsOnTheChild = { working: false, waitsOn: [AN_UNFINISHED_CHILD] }
        expect(await held()).toEqual(waitsOnTheChild)
        childStarts('new work')
        expect(await held()).toEqual({ working: true, waitsOn: [] })
        await childStopsShort('new work', status)
        expect(await held()).toEqual(waitsOnTheChild)
        childStarts('more work')
        await childEnds('more work')
        expect(await held()).toEqual({ working: false, waitsOn: [] })
      }
    )
  })

  // CODEX§4
  it.each(['errored', 'interrupted'])(
    'a child known only from a later tool call to have ended as “%s” is waited on, until new work it was given ends well',
    async (status) => {
      const f = fixture()
      f.bind()
      f.server('turn/started', { turn: { id: 'main' } })
      f.server('item/completed', SPAWNED_BY_A_TOOL_CALL)
      f.server('item/completed', callOnTheChild('wait', status))
      f.server('turn/completed', { turn: { id: 'main', status: 'completed' } })
      expect(f.runtime.parkedWork(TAB)).toEqual([AN_UNFINISHED_CHILD])
      expect(await f.runtime.stillWorking(TAB)).toBe(false)
      f.server('turn/started', { threadId: B, turn: { id: 'new work' } })
      expect(f.runtime.parkedWork(TAB)).toEqual([])
      expect(await f.runtime.stillWorking(TAB)).toBe(true)
      f.server('turn/completed', { threadId: B, turn: { id: 'new work', status: 'completed' } })
      expect(f.runtime.parkedWork(TAB)).toEqual([])
      expect(await f.runtime.stillWorking(TAB)).toBe(false)
    }
  )

  // CODEX§4
  describe('a child whose turn Koloft knows, but never hears the end of,', () => {
    type Seen = ReturnType<typeof fixture>
    const says = (f: Seen, type: string) =>
      f.server('thread/status/changed', { threadId: B, status: { type } })
    const AT_REST = { kind: 'agent', state: 'waiting' }
    const SPAWNED_AS_ACTIVITY = childActivity('started')

    it.each<[string, object, (f: Seen) => void, object[], object[]]>([
      [
        'at rest and waited on once Codex unloads it',
        SPAWNED_BY_A_TOOL_CALL,
        (f) => says(f, 'notLoaded'),
        [AT_REST],
        [AN_UNFINISHED_CHILD]
      ],
      [
        'at rest and waited on, for one with a task name, once Codex unloads it',
        SPAWNED_AS_ACTIVITY,
        (f) => says(f, 'notLoaded'),
        [AT_REST],
        [AN_UNFINISHED_CHILD]
      ],
      [
        'at rest and waited on once it has a system error',
        SPAWNED_BY_A_TOOL_CALL,
        (f) => says(f, 'systemError'),
        [AT_REST],
        [AN_UNFINISHED_CHILD]
      ],
      [
        'at rest and waited on, for one with a task name, once it has a system error',
        SPAWNED_AS_ACTIVITY,
        (f) => says(f, 'systemError'),
        [AT_REST],
        [AN_UNFINISHED_CHILD]
      ],
      [
        'off the list once the main agent closes it',
        SPAWNED_BY_A_TOOL_CALL,
        (f) => f.server('item/completed', callOnTheChild('closeAgent', 'completed')),
        [],
        []
      ],
      ...['completed', 'interrupted'].map((kind): [string, object, (f: Seen) => void, [], []] => [
        `off the list, for one with a task name, once the main agent is told “${kind}” of it`,
        SPAWNED_AS_ACTIVITY,
        (f) => f.server('item/completed', childActivity(kind)),
        [],
        []
      ]),
      ...(['none', 'cut off', 'may have ended'] as const).map(
        (itsTurn): [string, object, (f: Seen) => void, [], []] => [
          `off the list once its server is replaced, when what is said of the turn on screen is “${itsTurn}”`,
          SPAWNED_BY_A_TOOL_CALL,
          (f) => f.observer.serverReplaced(itsTurn),
          [],
          []
        ]
      )
    ])(
      'is still at work while it is only idle, and is %s, which leaves the session with nothing at work',
      async (_what, spawned, happens, listed, waitsOn) => {
        const f = fixture()
        f.bind()
        f.server('turn/started', { turn: { id: 'main' } })
        f.server('item/completed', spawned)
        says(f, 'active')
        f.server('turn/started', { threadId: B, turn: { id: 'child' } })
        f.server('turn/completed', { turn: { id: 'main', status: 'completed' } })
        says(f, 'idle')
        expect(await f.runtime.stillWorking(TAB)).toBe(true)
        happens(f)
        expect(f.background()).toEqual(listed.map((child) => expect.objectContaining(child)))
        expect(f.runtime.parkedWork(TAB)).toEqual(waitsOn)
        expect(await f.runtime.stillWorking(TAB)).toBe(false)
      }
    )
  })

  // CODEX§4
  it.each<[string, string | undefined, object[]]>([
    ['is waited on after its last turn failed', 'failed', [AN_UNFINISHED_CHILD]],
    ['is waited on after its last turn was interrupted', 'interrupted', [AN_UNFINISHED_CHILD]],
    ['is not waited on after its last turn completed', 'completed', []],
    ['is waited on when Koloft knows nothing of its last turn', undefined, [AN_UNFINISHED_CHILD]]
  ])(
    'a child Codex had unloaded and the main agent brings back without new work %s',
    async (_what, itsLastTurn, waitsOn) => {
      const f = fixture()
      f.bind()
      const childIs = (type: string) =>
        f.server('thread/status/changed', { threadId: B, status: { type } })
      if (itsLastTurn) {
        f.server('turn/started', { turn: { id: 'main' } })
        f.server('item/completed', SPAWNED_BY_A_TOOL_CALL)
        f.server('turn/started', { threadId: B, turn: { id: 'child' } })
        f.server('turn/completed', { turn: { id: 'main', status: 'completed' } })
        childIs(itsLastTurn === 'failed' ? 'systemError' : 'idle')
        f.server('turn/completed', { threadId: B, turn: { id: 'child', status: itsLastTurn } })
        childIs('notLoaded')
        expect(f.runtime.parkedWork(TAB)).toEqual(waitsOn)
      }
      f.server('turn/started', { turn: { id: 'back' } })
      const { item } = callOnTheChild('resumeAgent', 'pendingInit')
      f.server('item/started', { item: { ...item, status: 'inProgress', agentsStates: {} } })
      childIs('idle')
      f.server('item/completed', { item })
      f.server('turn/completed', { turn: { id: 'back', status: 'completed' } })
      expect(f.background()).toEqual([expect.objectContaining({ state: 'waiting' })])
      expect(f.runtime.parkedWork(TAB)).toEqual(waitsOn)
      expect(await f.runtime.stillWorking(TAB)).toBe(false)
    }
  )

  // CODEX§4
  it('a child that says only that it is idle, after the tab went to another conversation, is at rest and waited on once the tab is back', async () => {
    const f = fixture()
    f.bind()
    f.server('turn/started', { turn: { id: 'main' } })
    f.server('item/completed', SPAWNED_BY_A_TOOL_CALL)
    f.server('turn/started', { threadId: B, turn: { id: 'child' } })
    f.server('turn/completed', { turn: { id: 'main', status: 'completed' } })
    f.bind('44444444-4444-4444-8444-444444444444', 2)
    f.server('thread/status/changed', { threadId: B, status: { type: 'idle' } })
    f.bind(A, 3, 'thread/resume')
    expect(f.runtime.parkedWork(TAB)).toEqual([AN_UNFINISHED_CHILD])
    expect(await f.runtime.stillWorking(TAB)).toBe(false)
  })

  // CODEX§4
  it('names a child announced as sub-agent activity by the last part of its agent path', () => {
    const f = fixture()
    f.bind()
    f.server('turn/started', { turn: { id: 'main' } })
    f.server('item/started', {
      item: {
        type: 'subAgentActivity',
        id: 'call',
        kind: 'started',
        agentThreadId: B,
        agentPath: '/root/plan/lint_checker'
      }
    })
    expect(f.background()).toEqual([expect.objectContaining({ label: 'lint_checker' })])
  })

  // CODEX§4
  describe('a helper with a task name', () => {
    type Fixture = ReturnType<typeof fixture>
    const AT_WORK = [
      expect.objectContaining({ kind: 'agent', label: 'lint_checker', state: 'working' })
    ]
    const activity = (kind: string, id: string) => ({
      item: {
        type: 'subAgentActivity',
        id,
        kind,
        agentThreadId: B,
        agentPath: '/root/plan/lint_checker'
      }
    })
    const helperIs = (f: Fixture, type: string) =>
      f.server('thread/status/changed', {
        threadId: B,
        status: type === 'active' ? { type, activeFlags: [] } : { type }
      })
    const turnOver = (f: Fixture, id: string, status: string) =>
      f.server('turn/completed', { threadId: B, turn: { id, status } })
    const begins = (f: Fixture, id: string) => {
      helperIs(f, 'active')
      f.server('turn/started', { threadId: B, turn: { id } })
    }
    const ends = (f: Fixture, id: string) => {
      f.server('item/started', activity('completed', `subagent-completed-${id}`))
      helperIs(f, 'idle')
      turnOver(f, id, 'completed')
      f.server('item/completed', activity('completed', `subagent-completed-${id}`))
    }
    const endsAsCodex161TellsIt = (f: Fixture, id: string) => {
      helperIs(f, 'idle')
      turnOver(f, id, 'completed')
      f.server('item/started', activity('completed', `subagent-completed-${id}`))
      f.server('item/completed', activity('completed', `subagent-completed-${id}`))
    }
    const isInterrupted = (f: Fixture, id: string) => {
      f.server('item/started', activity('interrupted', 'call-interrupt'))
      f.server('item/completed', activity('interrupted', 'call-interrupt'))
      helperIs(f, 'idle')
      turnOver(f, id, 'interrupted')
    }
    const isInterruptedByTheOwner = (f: Fixture, id: string) => {
      helperIs(f, 'idle')
      turnOver(f, id, 'interrupted')
    }
    const holdsNothing = async (f: Fixture) => {
      expect(f.background()).toEqual([])
      expect(f.status()).toBe('waiting')
      expect(f.runtime.parkedWork(TAB)).toEqual([])
      expect(await f.runtime.stillWorking(TAB)).toBe(false)
    }
    const fails = (f: Fixture, id: string) => {
      helperIs(f, 'systemError')
      turnOver(f, id, 'failed')
    }
    const inAMainTurn = (f: Fixture, id: string, whatItDoes: () => void) => {
      f.server('turn/started', { turn: { id } })
      whatItDoes()
      f.server('turn/completed', { turn: { id, status: 'completed' } })
    }
    const isSpokenTo = (f: Fixture) => {
      f.server('item/started', activity('interacted', 'call-speak'))
      f.server('item/completed', activity('interacted', 'call-speak'))
    }
    const withAHelperAtWork = () => {
      const f = fixture()
      f.bind()
      inAMainTurn(f, 'main', () => {
        f.server('item/started', activity('started', 'call-spawn'))
        helperIs(f, 'idle')
        f.server('item/completed', activity('started', 'call-spawn'))
        begins(f, 'first')
      })
      expect(f.background()).toEqual(AT_WORK)
      return f
    }
    const givenNewWorkAfterIt =
      (itStops: (f: Fixture, id: string) => void, itEnds = ends) =>
      (f: Fixture) => {
        itStops(f, 'first')
        inAMainTurn(f, 'more', () => {
          isSpokenTo(f)
          begins(f, 'second')
        })
        return itEnds
      }

    it.each<[string, (f: Fixture) => typeof ends]>([
      ['after it finished', givenNewWorkAfterIt(ends)],
      [
        'after it finished, on a Codex that says so only after its turn is over',
        givenNewWorkAfterIt(endsAsCodex161TellsIt, endsAsCodex161TellsIt)
      ],
      ['after its turn failed', givenNewWorkAfterIt(fails)],
      ['after the main agent interrupted it', givenNewWorkAfterIt(isInterrupted)],
      ['after the owner interrupted it', givenNewWorkAfterIt(isInterruptedByTheOwner)],
      [
        'it was given while still at its first',
        (f) => {
          inAMainTurn(f, 'more', () => isSpokenTo(f))
          expect(f.background()).toEqual(AT_WORK)
          ends(f, 'first')
          begins(f, 'second')
          return ends
        }
      ]
    ])(
      'is listed as working again under its name, and keeps the session working, when it does new work %s, until that work ends; then it is off the list and holds nothing',
      async (_when, doesNewWork) => {
        const f = withAHelperAtWork()
        const itEnds = doesNewWork(f)
        expect(f.background()).toEqual(AT_WORK)
        expect(f.status()).toBe('working')
        expect(await f.runtime.stillWorking(TAB)).toBe(true)
        itEnds(f, 'second')
        await holdsNothing(f)
      }
    )

    it('makes the session ask for an approval it needs in new work given after it finished, and working again once the owner says yes', () => {
      const f = withAHelperAtWork()
      givenNewWorkAfterIt(ends)(f)
      f.server('thread/status/changed', {
        threadId: B,
        status: { type: 'active', activeFlags: ['waitingOnApproval'] }
      })
      f.server(
        'item/commandExecution/requestApproval',
        { threadId: B, turnId: 'second', command: 'npm test' },
        7
      )
      expect(f.status()).toBe('approval')
      f.observer.receive('client', { id: 7, result: { decision: 'accept' } })
      helperIs(f, 'active')
      expect(f.status()).toBe('working')
      expect(f.background()).toEqual(AT_WORK)
    })

    it.each<[string, (f: Fixture) => void]>([
      [
        'after it finished',
        (f) => {
          ends(f, 'first')
          inAMainTurn(f, 'more', () => isSpokenTo(f))
        }
      ],
      [
        'while it works, once that work ends',
        (f) => {
          inAMainTurn(f, 'more', () => isSpokenTo(f))
          expect(f.background()).toEqual(AT_WORK)
          ends(f, 'first')
        }
      ]
    ])(
      'is not listed, leaves the session waiting and holds nothing, when it gets a plain message %s',
      async (_when, getsAMessage) => {
        const f = withAHelperAtWork()
        getsAMessage(f)
        await holdsNothing(f)
      }
    )
  })

  it('shows a surviving command as unclassified background while the turn itself lands waiting', () => {
    const f = fixture()
    f.bind()
    f.server('turn/started', { turn: { id: 'main' } })
    const command = {
      type: 'commandExecution',
      id: 'command',
      command: 'sleep 12',
      processId: '66395',
      source: 'unifiedExecStartup',
      status: 'inProgress'
    }
    f.server('item/started', { item: command, turnId: 'main' })
    expect(f.background()).toEqual([])
    f.server('turn/completed', { turn: { id: 'main', status: 'completed' } })
    expect(f.status()).toBe('waiting')
    expect(f.background()).toEqual([
      expect.objectContaining({ kind: 'command', label: 'sleep 12', state: 'unknown' })
    ])
    expect(f.turnDone()).toBe(1)
    f.server('item/completed', {
      item: { ...command, status: 'completed', exitCode: 0 },
      turnId: 'main'
    })
    expect(f.background()).toEqual([])
    expect(f.status()).toBe('waiting')
    expect(f.turnDone()).toBe(1)
  })

  // CODEX§4
  it('lists a child as working while the turn that started it waits on a question, so the tab is kept awake, until Codex says with the question still open that the child completed', () => {
    const f = fixture()
    f.bind()
    f.server('turn/started', { turn: { id: 'main' } })
    const activity = (kind: string) => ({
      item: { type: 'subAgentActivity', id: 'call', kind, agentThreadId: B, agentPath: '/root/x' }
    })
    f.server('item/started', activity('started'))
    f.server('item/completed', activity('started'))
    f.server('turn/started', { threadId: B, turn: { id: 'child' } })
    f.server('item/tool/requestUserInput', {}, 50)
    expect(f.status()).toBe('approval')
    expect(f.background()).toEqual([expect.objectContaining({ kind: 'agent', state: 'working' })])
    f.server('item/started', activity('completed'))
    f.server('turn/completed', { threadId: B, turn: { id: 'child', status: 'completed' } })
    expect(f.status()).toBe('approval')
    expect(f.background()).toEqual([])
  })

  // CODEX§4
  it('lists a command left running in the background while the same turn waits on a question, so the tab is kept awake, until that command ends with the question still open; one that waits on an approval of its own is not running yet and is not listed', () => {
    const f = fixture()
    f.bind()
    f.server('turn/started', { turn: { id: 'main' } })
    const command = {
      type: 'commandExecution',
      id: 'command',
      command: 'sleep 25',
      source: 'unifiedExecStartup',
      status: 'inProgress'
    }
    f.server('item/started', { item: command, turnId: 'main' })
    f.server('item/commandExecution/requestApproval', { itemId: 'command' }, 49)
    expect(f.status()).toBe('approval')
    expect(f.background()).toEqual([])
    f.observer.receive('client', { id: 49, result: { decision: 'accept' } })
    f.server('item/tool/requestUserInput', {}, 50)
    expect(f.status()).toBe('approval')
    expect(f.background()).toEqual([
      expect.objectContaining({ kind: 'command', label: 'sleep 25' })
    ])
    f.server('item/completed', {
      item: { ...command, status: 'completed', exitCode: 0 },
      turnId: 'main'
    })
    expect(f.status()).toBe('approval')
    expect(f.background()).toEqual([])
  })

  it('says a background command printed only once its turn is over, so output inside the turn never counts as a sign of life', () => {
    const f = fixture()
    f.bind()
    f.server('turn/started', { turn: { id: 'main' } })
    const command = { type: 'commandExecution', id: 'tick', command: 'tick', status: 'inProgress' }
    f.server('item/started', { item: command, turnId: 'main' })
    const delta = () =>
      f.server('item/commandExecution/outputDelta', { turnId: 'main', itemId: 'tick', delta: 'x' })
    const printed = () => f.events.filter((e) => e.type === 'background-printed')
    delta()
    expect(printed()).toEqual([])
    f.server('turn/completed', { turn: { id: 'main', status: 'completed' } })
    const [shown] = f.background() ?? []
    delta()
    expect(printed()).toEqual([{ type: 'background-printed', ids: [shown.id] }])
  })

  // CODEX§4
  describe("a command a child agent leaves running is listed with a Stop that goes to the child's thread", () => {
    const command = {
      type: 'commandExecution',
      id: 'call_c3',
      command: 'npm run dev',
      processId: '19270',
      source: 'unifiedExecStartup',
      status: 'inProgress'
    }
    const listedWithStop = [
      expect.objectContaining({ kind: 'command', label: 'npm run dev', stoppable: true })
    ]
    const commandIn = (f: ReturnType<typeof fixture>) =>
      f.background()?.find((item) => item.kind === 'command')

    it('a child spawned by a tool call: once its turn ends', () => {
      const f = fixture()
      f.bind()
      f.server('item/completed', {
        item: {
          type: 'collabAgentToolCall',
          id: 'spawn',
          tool: 'spawnAgent',
          status: 'completed',
          senderThreadId: A,
          receiverThreadIds: [B],
          agentsStates: { [B]: { status: 'pendingInit' } }
        }
      })
      f.server('turn/started', { threadId: B, turn: { id: 'child' } })
      f.server('item/started', { threadId: B, item: command })
      expect(commandIn(f)).toBeUndefined()
      f.server('turn/completed', { threadId: B, turn: { id: 'child', status: 'completed' } })
      expect(f.background()?.filter((item) => item.kind === 'command')).toEqual(listedWithStop)
      expect(f.observer.processOf(commandIn(f)!.id)).toEqual({ threadId: B, processId: '19270' })
    })

    type Fixture = ReturnType<typeof fixture>
    const isTold = (f: Fixture, method: string, kind: string) =>
      f.server(method, {
        item: { type: 'subAgentActivity', id: 'call', kind, agentThreadId: B, agentPath: '/root/x' }
      })
    const turnEnds = (f: Fixture, status: string) => {
      f.server('thread/status/changed', { threadId: B, status: { type: 'idle' } })
      f.server('turn/completed', { threadId: B, turn: { id: 'child', status } })
    }

    it.each<[string, (f: Fixture) => void, object]>([
      [
        'whose end Codex sends before its last turn completes',
        (f) => {
          isTold(f, 'item/started', 'completed')
          turnEnds(f, 'completed')
          isTold(f, 'item/completed', 'completed')
        },
        { status: 'failed', exitCode: -1 }
      ],
      [
        'that the main agent interrupts',
        (f) => {
          isTold(f, 'item/started', 'interrupted')
          isTold(f, 'item/completed', 'interrupted')
          turnEnds(f, 'interrupted')
        },
        { status: 'completed', exitCode: 0 }
      ]
    ])(
      'a child announced as sub-agent activity, %s; its prints and its end still count, and until that end the session still works',
      async (_what, stops, itsEnd) => {
        const f = fixture()
        f.bind()
        f.server('turn/started', { turn: { id: 'main' } })
        isTold(f, 'item/started', 'started')
        isTold(f, 'item/completed', 'started')
        f.server('turn/started', { threadId: B, turn: { id: 'child' } })
        f.server('item/started', { threadId: B, item: command })
        f.server('turn/completed', { turn: { id: 'main', status: 'completed' } })
        stops(f)
        expect(f.background()).toEqual(listedWithStop)
        expect(await f.runtime.stillWorking(TAB)).toBe(true)
        const { id } = commandIn(f)!
        expect(f.observer.processOf(id)).toEqual({ threadId: B, processId: '19270' })
        f.server('item/commandExecution/outputDelta', {
          threadId: B,
          itemId: 'call_c3',
          delta: 'x'
        })
        expect(f.events.filter((e) => e.type === 'background-printed')).toEqual([
          { type: 'background-printed', ids: [id] }
        ])
        f.server('item/completed', { threadId: B, item: { ...command, ...itsEnd } })
        expect(f.background()).toEqual([])
        expect(f.runtime.parkedWork(TAB)).toEqual([])
        expect(await f.runtime.stillWorking(TAB)).toBe(false)
      }
    )

    it('and goes with its child when the session closes that child, as Codex ends the command then without a word', () => {
      const f = fixture()
      f.bind()
      f.server('item/completed', {
        item: {
          type: 'collabAgentToolCall',
          id: 'spawn',
          tool: 'spawnAgent',
          status: 'completed',
          senderThreadId: A,
          receiverThreadIds: [B],
          agentsStates: { [B]: { status: 'pendingInit' } }
        }
      })
      f.server('turn/started', { threadId: B, turn: { id: 'child' } })
      f.server('item/started', { threadId: B, item: command })
      f.server('turn/completed', { threadId: B, turn: { id: 'child', status: 'completed' } })
      expect(commandIn(f)).toBeDefined()
      f.server('thread/status/changed', { threadId: B, status: { type: 'notLoaded' } })
      f.server('item/completed', {
        item: {
          type: 'collabAgentToolCall',
          id: 'close',
          tool: 'closeAgent',
          status: 'completed',
          senderThreadId: A,
          receiverThreadIds: [B],
          agentsStates: { [B]: { status: 'completed' } }
        }
      })
      expect(f.background()).toEqual([])
    })
  })

  it('does not import arbitrary system-thread activity as a child or block completion', () => {
    const f = fixture()
    f.bind()
    f.server('turn/started', { turn: { id: 'main' } })
    f.server('thread/status/changed', { threadId: B, status: { type: 'active' } })
    f.server('item/started', {
      threadId: B,
      item: { type: 'commandExecution', id: 'other', command: 'unrelated', status: 'inProgress' }
    })
    f.server('turn/completed', { turn: { id: 'main', status: 'completed' } })
    expect(f.background()).toEqual([])
    expect(f.turnDone()).toBe(1)
  })

  it('keeps child permission request zero pending when the parent turn completes', () => {
    const f = fixture()
    f.bind()
    f.server('turn/started', { turn: { id: 'main' } })
    f.server('item/completed', {
      item: {
        type: 'collabAgentToolCall',
        id: 'spawn',
        tool: 'spawnAgent',
        status: 'completed',
        senderThreadId: A,
        receiverThreadIds: [B],
        agentsStates: { [B]: { status: 'running' } }
      }
    })
    f.server('item/commandExecution/requestApproval', { threadId: B }, 0)
    f.server('turn/completed', { turn: { id: 'main', status: 'completed' } })
    expect(f.status()).toBe('approval')
    expect(f.raised.at(-1)).toBe('approval')
    f.observer.receive('client', { id: 0, result: { decision: 'accept' } })
    expect(f.status()).toBe('working')
    expect(f.turnDone()).toBe(0)
  })

  it('does not let old background activity change the new foreground session or replay completion on return', () => {
    const f = fixture()
    const child = '33333333-3333-4333-8333-333333333333'
    f.bind()
    f.server('turn/started', { turn: { id: 'main' } })
    f.server('item/completed', {
      item: {
        type: 'collabAgentToolCall',
        id: 'spawn',
        tool: 'spawnAgent',
        status: 'completed',
        senderThreadId: A,
        receiverThreadIds: [child],
        agentsStates: { [child]: { status: 'running' } }
      }
    })
    f.server('turn/completed', { turn: { id: 'main', status: 'completed' } })
    f.bind(B, 2, 'thread/resume')
    const edges = f.edges.length
    const raised = f.raised.length
    f.server('thread/status/changed', { threadId: child, status: { type: 'idle' } })
    expect(f.edges).toHaveLength(edges)
    expect(f.raised).toHaveLength(raised)
    f.bind(A, 3, 'thread/resume')
    expect(f.background()).toEqual([expect.objectContaining({ state: 'waiting' })])
    expect(f.turnDone()).toBe(0)
  })

  // CODEX§4
  describe('a command left running in a conversation the tab moved away from', () => {
    const CHILD = '33333333-3333-4333-8333-333333333333'
    const C = '44444444-4444-4444-8444-444444444444'
    const OPENED_BY = [
      ['/new', 'thread/start'],
      ['/resume', 'thread/resume']
    ]
    const spawned = {
      item: {
        type: 'collabAgentToolCall',
        id: 'spawn',
        tool: 'spawnAgent',
        status: 'completed',
        senderThreadId: A,
        receiverThreadIds: [CHILD],
        agentsStates: { [CHILD]: { status: 'pendingInit' } }
      }
    }
    const helperActivity = (kind: string) => ({
      item: { type: 'subAgentActivity', id: 'call', kind, agentThreadId: CHILD, agentPath: '/r/x' }
    })
    const ran = (id: string, status: string) => ({
      item: { type: 'commandExecution', id, command: id, processId: `p-${id}`, status }
    })
    const shown = (f: ReturnType<typeof fixture>) => f.background()?.map((item) => item.label)
    const ofALeftConversation = (f: ReturnType<typeof fixture>) =>
      f.background()?.flatMap((item) => (item.ofALeftConversation ? [item.label] : []))
    const followed = (f: ReturnType<typeof fixture>) =>
      f.events.flatMap((e) => (e.type === 'follow-left-thread' ? [[e.threadId, e.follow]] : []))
    const runsAndLeaves = (f: ReturnType<typeof fixture>, threadId: string, command: string) => {
      const turn = { id: `turn of ${command}` }
      f.server('turn/started', { threadId, turn })
      f.server('item/started', { threadId, turnId: turn.id, ...ran(command, 'inProgress') })
      f.server('turn/completed', { threadId, turn: { ...turn, status: 'completed' } })
    }
    const screenLetsGoOf = (f: ReturnType<typeof fixture>, threadId: string) => {
      const id = `let go of ${threadId}`
      f.observer.receive('client', { id, method: 'thread/unsubscribe', params: { threadId } })
      f.observer.receive('server', { id, result: { status: 'unsubscribed' } })
    }
    const OWNERS: [string, string, (f: ReturnType<typeof fixture>) => void][] = [
      ['its own', A, (f) => runsAndLeaves(f, A, 'npm run dev')],
      [
        'one of a helper spawned by a tool call',
        CHILD,
        (f) => {
          f.server('item/completed', spawned)
          runsAndLeaves(f, CHILD, 'npm run dev')
        }
      ],
      [
        'one of a helper Codex already said is done',
        CHILD,
        (f) => {
          f.server('item/started', helperActivity('started'))
          runsAndLeaves(f, CHILD, 'npm run dev')
          f.server('item/started', helperActivity('completed'))
          f.server('item/completed', helperActivity('completed'))
        }
      ]
    ]

    it.each(OWNERS)(
      '%s: stays on the row with a Stop on its own thread, and Koloft follows that thread from when the screen lets it go until the command ends, so Codex neither kills it nor hides its end; a conversation that left nothing running is not followed',
      (_whose, owner, leavesIt) => {
        const f = fixture()
        f.bind()
        leavesIt(f)
        f.bind(B, 2)
        const left = [expect.objectContaining({ label: 'npm run dev', stoppable: true })]
        expect(f.background()).toEqual(left)
        expect(followed(f)).toEqual([])
        screenLetsGoOf(f, A)
        screenLetsGoOf(f, CHILD)
        expect(followed(f)).toContainEqual([owner, true])
        expect(f.status()).toBe('waiting')
        const [{ id }] = f.background()!
        expect(f.observer.processOf(id)).toEqual({ threadId: owner, processId: 'p-npm run dev' })

        f.bind(C, 3)
        screenLetsGoOf(f, B)
        expect(followed(f)).not.toContainEqual([B, true])
        expect(followed(f)).not.toContainEqual([owner, false])

        f.server('item/completed', { threadId: owner, ...ran('npm run dev', 'failed') })
        expect(f.background()).toEqual([])
        expect(followed(f)).toContainEqual([owner, false])
      }
    )

    it.each(OWNERS)(
      '%s: goes from the row when Codex closes the thread it ran in, as Codex kills it then without a word',
      (_whose, owner, leavesIt) => {
        const f = fixture()
        f.bind()
        leavesIt(f)
        f.bind(B, 2)
        expect(shown(f)).toEqual(['npm run dev'])
        f.server('thread/status/changed', { threadId: owner, status: { type: 'notLoaded' } })
        f.server('thread/closed', { threadId: owner })
        expect(f.background()).toEqual([])
      }
    )

    it.each(OPENED_BY)(
      'left by %s: only its commands are marked as of a left conversation, the last of them to end lets the thread go, and a command of the conversation on screen does not hold it',
      (_by, method) => {
        const f = fixture()
        f.bind()
        runsAndLeaves(f, A, 'npm run dev')
        runsAndLeaves(f, A, 'npm test')
        f.bind(B, 2, method)
        screenLetsGoOf(f, A)
        runsAndLeaves(f, B, 'tail -f log')
        expect(shown(f)).toEqual(['npm run dev', 'npm test', 'tail -f log'])
        expect(ofALeftConversation(f)).toEqual(['npm run dev', 'npm test'])
        f.server('item/completed', ran('npm test', 'completed'))
        expect(shown(f)).toEqual(['npm run dev', 'tail -f log'])
        expect(followed(f)).toEqual([[A, true]])
        f.server('item/completed', ran('npm run dev', 'completed'))
        expect(shown(f)).toEqual(['tail -f log'])
        expect(followed(f)).toEqual([
          [A, true],
          [A, false]
        ])
      }
    )

    it('back on its conversation, it is no longer marked as left, and its end never takes that thread from the screen, not even while the screen still opens it; left a second time, the thread is followed again', () => {
      const f = fixture()
      f.bind()
      runsAndLeaves(f, A, 'npm run dev')
      runsAndLeaves(f, A, 'npm test')
      f.bind(B, 2)
      screenLetsGoOf(f, A)
      f.bind(A, 3, 'thread/resume')
      expect(shown(f)).toEqual(['npm run dev', 'npm test'])
      expect(ofALeftConversation(f)).toEqual([])
      f.server('item/completed', ran('npm test', 'completed'))
      f.bind(B, 4, 'thread/resume')
      screenLetsGoOf(f, A)
      f.observer.receive('client', { id: 5, method: 'thread/resume', params: { threadId: A } })
      f.server('item/completed', ran('npm run dev', 'completed'))
      f.observer.receive('server', { id: 5, result: { thread: thread(A) } })
      expect(f.background()).toEqual([])
      expect(followed(f)).toEqual([
        [A, true],
        [A, true]
      ])
    })

    it('started by a turn that still ran when the tab moved away, it joins the row once that turn ends and leaves it once it ends itself, while the row says only what the conversation on screen does', () => {
      const f = fixture()
      f.bind()
      f.server('turn/started', { turn: { id: 'left' } })
      f.server('item/started', { turnId: 'left', ...ran('npm run dev', 'inProgress') })
      f.bind(B, 2)
      expect(f.background()).toEqual([])
      const edges = f.edges.length
      f.server('turn/completed', { turn: { id: 'left', status: 'completed' } })
      expect(shown(f)).toEqual(['npm run dev'])
      f.server('item/completed', ran('npm run dev', 'completed'))
      expect(f.background()).toEqual([])
      expect(f.edges).toHaveLength(edges)
    })
  })

  // CODEX§39
  it('keeps the run-state through a model error: a turn Codex retries is still working, a failed turn ends and the next one works, a child whose turn failed waits, none marks the status unavailable, and only the failed main turn is told', () => {
    const f = fixture()
    const degraded = () => f.events.filter((e) => e.type === 'degraded')
    const told = () => f.events.flatMap((e) => (e.type === 'turn-failed' ? [e.message] : []))
    const error = (turnId: string, willRetry: boolean) =>
      f.server('error', {
        error: { message: willRetry ? 'Reconnecting... 1/2' : 'quota used up' },
        willRetry,
        turnId
      })
    f.bind()
    f.server('turn/started', { turn: { id: 'retried' } })
    error('retried', true)
    expect(f.status()).toBe('working')
    f.server('turn/completed', { turn: { id: 'retried', status: 'completed' } })
    expect(f.status()).toBe('waiting')
    f.server('turn/started', { turn: { id: 'failed' } })
    f.server('thread/status/changed', { status: { type: 'systemError' } })
    error('failed', false)
    expect(f.status()).toBe('working')
    f.server('turn/completed', { turn: { id: 'failed', status: 'failed' } })
    expect(f.status()).toBe('waiting')
    f.server('thread/status/changed', { status: { type: 'active', activeFlags: [] } })
    f.server('turn/started', { turn: { id: 'next' } })
    expect(f.status()).toBe('working')
    f.server('item/completed', {
      item: {
        type: 'collabAgentToolCall',
        id: 'spawn',
        tool: 'spawnAgent',
        status: 'completed',
        senderThreadId: A,
        receiverThreadIds: [B],
        agentsStates: { [B]: { status: 'running' } }
      }
    })
    f.server('thread/status/changed', { threadId: B, status: { type: 'systemError' } })
    expect(f.background()).toEqual([expect.objectContaining({ kind: 'agent', state: 'waiting' })])
    expect(degraded()).toEqual([])
    expect(told()).toEqual(['quota used up'])
  })

  // CODEX§45
  it('tells that a turn waits on a model at capacity, known by the error kind or the error words, marks a later wait in the same turn as told already, and ends a wait once the turn moves on; a dropped stream is no busy model, and no end of the wait either', () => {
    const f = fixture()
    const busy = () => f.events.flatMap((e) => (e.type === 'model-busy' ? [e.busy] : []))
    const atCapacity = 'Selected model is at capacity. Please try a different model.'
    const streamDropped = { responseStreamDisconnected: { httpStatusCode: null } }
    const retry = (turnId: string, codexErrorInfo: unknown, additionalDetails: string) =>
      f.server('error', {
        error: { message: 'Reconnecting... 1/5', codexErrorInfo, additionalDetails },
        willRetry: true,
        turnId
      })
    f.bind()
    f.server('turn/started', { turn: { id: 'main' } })
    retry('main', 'serverOverloaded', atCapacity)
    retry('main', streamDropped, 'stream disconnected before completion')
    retry('main', streamDropped, atCapacity)
    expect(busy()).toEqual([true])
    f.server('item/started', { turnId: 'main', item: { type: 'agentMessage', id: 'm1' } })
    expect(busy()).toEqual([true, false])
    retry('main', streamDropped, atCapacity)
    f.server('thread/tokenUsage/updated', { turnId: 'main', tokenUsage: {} })
    retry('main', streamDropped, atCapacity)
    f.server('turn/completed', { turn: { id: 'main', status: 'completed' } })
    expect(busy()).toEqual([true, false, true, false, true, false])
    expect(f.events.flatMap((e) => (e.type === 'model-busy' && e.busy ? [e.tell] : []))).toEqual([
      true,
      false,
      false
    ])
    f.server('turn/started', { turn: { id: 'next' } })
    retry('next', streamDropped, 'stream disconnected before completion')
    expect(busy()).toEqual([true, false, true, false, true, false])
    expect(f.status()).toBe('working')
  })

  // CODEX§45
  it('a tab that opens another thread while waiting on a busy model ends that wait, so the other thread’s own wait is told', () => {
    const f = fixture()
    const busy = () => f.events.flatMap((e) => (e.type === 'model-busy' ? [e.busy] : []))
    const atCapacity = {
      error: { message: 'Reconnecting... 1/5', codexErrorInfo: 'serverOverloaded' },
      willRetry: true
    }
    f.bind()
    f.server('turn/started', { turn: { id: 'main' } })
    f.server('error', { ...atCapacity, turnId: 'main' })
    f.bind(B, 2, 'thread/resume')
    expect(busy()).toEqual([true, false])
    f.server('error', { ...atCapacity, threadId: B, turnId: 'other' })
    expect(busy()).toEqual([true, false, true])
  })

  it('does not misreport a snapshot waiting for user input as work in progress', () => {
    const f = fixture()
    f.bind()
    f.server('turn/started', { turn: { id: 'main' } })
    f.server('thread/status/changed', {
      status: { type: 'active', activeFlags: ['waitingOnUserInput'] }
    })
    expect(f.status()).toBe('approval')
  })

  const patch = (status: string, changes: object[]) => ({
    item: { type: 'fileChange', id: 'patch', status, changes }
  })
  const command = (command: string, commandActions: object[]) => ({
    item: {
      type: 'commandExecution',
      id: 'cmd-' + command,
      status: 'completed',
      command: `/bin/zsh -lc '${command}'`,
      cwd: '/repo',
      commandActions
    }
  })

  it('lists the files a patch wrote, with line counts, and a file a command read, from the item shapes Codex sends', () => {
    const f = fixture()
    f.bind()
    f.server(
      'item/completed',
      patch('completed', [
        { path: '/repo/added.txt', kind: { type: 'add' }, diff: 'hi\n' },
        {
          path: '/repo/notes.txt',
          kind: { type: 'update', move_path: null },
          diff: '@@ -1 +1 @@\n-old line\n+new line\n'
        }
      ])
    )
    f.server(
      'item/completed',
      command('cat docs/a.md', [
        { type: 'read', command: 'cat docs/a.md', name: 'a.md', path: '/repo/docs/a.md' }
      ])
    )
    expect(f.files()).toEqual({
      type: 'files-changed',
      files: [
        {
          src: '/repo/added.txt',
          label: 'added.txt',
          access: 'wrote',
          added: 1,
          wroteAt: expect.any(Number)
        },
        {
          src: '/repo/notes.txt',
          label: 'notes.txt',
          access: 'wrote',
          added: 1,
          removed: 1,
          wroteAt: expect.any(Number)
        },
        { src: '/repo/docs/a.md', label: 'a.md', access: 'read' }
      ],
      lastTouched: '/repo/docs/a.md',
      lastWritten: '/repo/notes.txt',
      liveWrites: 1
    })
  })

  it('says on the row what the session itself last finished, a command that ran and exited non-zero too (a failed read as the command it ran), a ready plan until the next turn starts, and nothing declined, stopped from outside, failed to apply, still running or from another thread', () => {
    const f = fixture()
    const did = () => f.events.flatMap((e) => (e.type === 'did' ? [e.what] : []))
    const ended = (status: string, exitCode: number | null, run: string, actions?: object[]) => ({
      item: {
        ...command(run, actions ?? [{ type: 'unknown', command: run }]).item,
        status,
        exitCode
      }
    })
    f.bind()
    f.server('item/started', { item: { ...command('npm test', []).item, status: 'inProgress' } })
    expect(did()).toEqual([])
    f.server('item/completed', command('npm test', [{ type: 'unknown', command: 'npm test' }]))
    f.server('item/completed', ended('failed', 1, 'npm run lint'))
    f.server(
      'item/completed',
      ended('failed', 1, 'cat missing.md', [{ type: 'read', path: '/repo/missing.md' }])
    )
    f.server('item/completed', ended('failed', -1, 'python3 -m http.server 18799'))
    f.server('item/completed', ended('declined', null, 'rm -rf /'))
    f.server(
      'item/completed',
      patch('completed', [{ path: '/repo/src/foo.ts', kind: { type: 'add' }, diff: 'x\n' }])
    )
    f.server(
      'item/completed',
      patch('declined', [{ path: '/repo/src/bar.ts', kind: { type: 'add' }, diff: 'x\n' }])
    )
    f.server(
      'item/completed',
      patch('failed', [{ path: '/repo/src/baz.ts', kind: { type: 'add' }, diff: 'x\n' }])
    )
    f.server('item/completed', command('cat a.md', [{ type: 'read', path: '/repo/a.md' }]))
    f.server(
      'item/completed',
      command('cat a.md && rm -rf build', [
        { type: 'read', path: '/repo/a.md' },
        { type: 'unknown', command: 'rm -rf build' }
      ])
    )
    f.observer.receive('server', {
      method: 'item/completed',
      params: { threadId: A, item: { type: 'plan', id: 't-plan', text: '1. a\n2. b' } }
    })
    expect(did()).toEqual([
      'Ran npm test',
      'Ran npm run lint',
      'Ran cat missing.md',
      'Edited foo.ts',
      'Read a.md',
      'Ran cat a.md && rm -rf build',
      PLAN_READY
    ])
    f.server('turn/started', { turn: { id: 'next' } })
    expect(did().at(-1)).toBeUndefined()
    f.server('turn/started', { turn: { id: 'another' } })
    expect(did()).toHaveLength(8)
    f.observer.receive('server', {
      method: 'item/completed',
      params: { threadId: B, item: command('ls', [{ type: 'unknown', command: 'ls' }]).item }
    })
    expect(did()).toHaveLength(8)
  })

  it('says on the row that the session searched the web, opened a page, searched in it or started a helper, the way Claude and Antigravity rows do, and nothing for a spawn that started no child', () => {
    const f = fixture()
    const did = () => f.events.flatMap((e) => (e.type === 'did' ? [e.what] : []))
    const done = (item: object) =>
      f.server('item/completed', { item: { id: 'i', startedAtMs: 1, completedAtMs: 2, ...item } })
    f.bind()
    f.server('item/started', {
      item: { type: 'webSearch', id: 'ws', query: '', action: { type: 'other' }, results: null }
    })
    done({
      type: 'webSearch',
      query: 'vitest workspaces',
      action: { type: 'search', query: 'vitest workspaces', queries: null },
      results: null
    })
    done({
      type: 'webSearch',
      query: 'https://example.com/page',
      action: { type: 'openPage', url: 'https://example.com/page' },
      results: null
    })
    done({
      type: 'collabAgentToolCall',
      tool: 'spawnAgent',
      status: 'completed',
      senderThreadId: A,
      receiverThreadIds: ['child-1'],
      prompt: 'Check the lint config',
      agentsStates: { 'child-1': { status: 'pendingInit', message: null } }
    })
    done({
      type: 'webSearch',
      query: 'https://example.com/page',
      action: { type: 'findInPage', url: 'https://example.com/page', pattern: 'timeout' },
      results: null
    })
    done({
      type: 'collabAgentToolCall',
      tool: 'spawnAgent',
      status: 'completed',
      senderThreadId: A,
      receiverThreadIds: [],
      prompt: 'Never started',
      agentsStates: {}
    })
    done({
      type: 'collabAgentToolCall',
      tool: 'wait',
      status: 'completed',
      senderThreadId: A,
      receiverThreadIds: ['child-1'],
      agentsStates: {}
    })
    done({
      type: 'subAgentActivity',
      kind: 'started',
      agentThreadId: 'child-2',
      agentPath: '/root/lint_checker'
    })
    done({
      type: 'subAgentActivity',
      kind: 'completed',
      agentThreadId: 'child-2',
      agentPath: '/root/lint_checker'
    })
    expect(did()).toEqual([
      'Searched the web for vitest workspaces',
      'Opened https://example.com/page',
      'Started a helper: Check the lint config',
      'Searched https://example.com/page for timeout',
      'Started a helper: lint_checker'
    ])
  })

  it('says on the row that the session used an MCP tool once the call finishes, by the tool name alone as a Claude Code row does, and nothing while it still runs', () => {
    const f = fixture()
    const did = () => f.events.flatMap((e) => (e.type === 'did' ? [e.what] : []))
    const call = {
      type: 'mcpToolCall',
      id: 'mcp-1',
      server: 'github',
      tool: 'create_issue',
      arguments: { title: 'Flaky test' },
      result: null,
      error: null,
      durationMs: null
    }
    f.bind()
    f.server('item/started', { item: { ...call, status: 'inProgress' } })
    expect(did()).toEqual([])
    f.server('item/completed', {
      item: {
        ...call,
        status: 'completed',
        result: { content: [{ type: 'text', text: 'ok' }], structuredContent: null },
        durationMs: 40
      }
    })
    expect(did()).toEqual(['Used create_issue'])
  })

  it.each([
    ['the main agent', A],
    ['a helper', B]
  ])('a patch Codex asks to apply for %s names the file it would change', (_whose, threadId) => {
    const f = fixture()
    f.bind()
    f.server('item/completed', {
      item: {
        type: 'subAgentActivity',
        id: 'call',
        kind: 'started',
        agentThreadId: B,
        agentPath: '/root/x'
      }
    })
    f.server('item/started', {
      threadId,
      ...patch('inProgress', [{ path: '/repo/src/foo.ts', kind: { type: 'add' }, diff: 'x\n' }])
    })
    f.server('item/fileChange/requestApproval', { threadId, itemId: 'patch', reason: 'outside' }, 7)
    expect(f.observer.openAsk()).toEqual({
      id: 7,
      file: '/repo/src/foo.ts',
      reason: 'outside'
    })
  })

  it('ignores a declined patch and a shell command that only writes through the shell', () => {
    const f = fixture()
    f.bind()
    f.server(
      'item/completed',
      patch('declined', [{ path: '/repo/a.txt', kind: { type: 'add' }, diff: 'x\n' }])
    )
    f.server(
      'item/completed',
      command('echo hello > b.txt', [{ type: 'unknown', command: 'echo hello > b.txt' }])
    )
    expect(f.files()?.files).toEqual([])
  })

  it('starts a fresh file list when the foreground session changes, empty until the new session touches a file (/clear)', () => {
    const f = fixture()
    f.bind()
    f.server(
      'item/completed',
      patch('completed', [{ path: '/repo/a.txt', kind: { type: 'add' }, diff: 'a\n' }])
    )
    f.bind(B, 2, 'thread/start')
    expect(f.files()?.files).toEqual([])
    f.observer.receive('server', {
      method: 'item/completed',
      params: {
        threadId: B,
        ...patch('completed', [{ path: '/repo/b.txt', kind: { type: 'add' }, diff: 'b\n' }])
      }
    })
    expect(f.files()?.files.map((file) => file.src)).toEqual(['/repo/b.txt'])
  })

  const added = (file: string) =>
    patch('completed', [{ path: file, kind: { type: 'add' }, diff: 'x\n' }])
  const resumedAfter = (...items: object[]) => {
    const f = fixture()
    const turns = [{ id: 'old-turn', status: 'completed', items }]
    f.observer.receive('client', { id: 1, method: 'thread/resume', params: {} })
    f.observer.receive('server', { id: 1, result: { thread: { ...thread(), turns } } })
    return f
  }

  it('lists the files of a resumed session from the old turns in the resume reply, as history rather than live writes', () => {
    const f = resumedAfter(
      { type: 'userMessage', id: 'u' },
      added('/repo/old.txt').item,
      command('cat docs/a.md', [
        { type: 'read', command: 'cat docs/a.md', name: 'a.md', path: '/repo/docs/a.md' }
      ]).item
    )
    expect(f.files()).toEqual({
      type: 'files-changed',
      files: [
        {
          src: '/repo/old.txt',
          label: 'old.txt',
          access: 'wrote',
          added: 1,
          wroteAt: expect.any(Number),
          onlyInHistory: true
        },
        { src: '/repo/docs/a.md', label: 'a.md', access: 'read' }
      ],
      lastTouched: '/repo/docs/a.md',
      lastWritten: '/repo/old.txt',
      liveWrites: 0
    })
  })

  it('another open session is told only of what a resumed session writes now, a file from its old turns written again included, not of the rest of its old files', async () => {
    const f = resumedAfter(added('/repo/old.txt').item, added('/repo/again.txt').item)
    f.server('item/completed', added('/repo/again.txt'))
    f.server('item/completed', added('/repo/new.txt'))
    expect(await filesToldToASessionThatWroteThemAll('/repo', f.files()!)).toEqual([
      'again.txt',
      'new.txt'
    ])
  })

  it('turns an open command Codex ran into an open request, but only one with a single target, like the open shim', () => {
    const f = fixture()
    f.bind()
    const ran = (line: string, status = 'completed') =>
      f.server('item/completed', {
        item: {
          ...command(line, [{ type: 'unknown', command: line }]).item,
          status
        }
      })
    ran('open ./report.html')
    ran("open 'docs/a b.md'", 'failed')
    ran('open https://example.test/x')
    ran('open -a Safari page.html')
    ran('open one.html two.html')
    ran('open ./declined.html', 'declined')
    ran('echo open ./not-a-command.html')
    expect(f.events.flatMap((e) => (e.type === 'open' ? [e.target] : []))).toEqual([
      '/repo/report.html',
      '/repo/docs/a b.md',
      'https://example.test/x'
    ])
  })

  it("leaves an open to Koloft's open shim when the shim says it already asked, and opens it from the frame when the shim was blocked or never ran", () => {
    const f = fixture()
    f.bind()
    const ran = (line: string, aggregatedOutput: string) =>
      f.server('item/completed', {
        item: {
          ...command(line, [{ type: 'unknown', command: line }]).item,
          status: 'completed',
          aggregatedOutput
        }
      })
    ran('open ./sent.html', 'koloft-open:sent\n')
    ran('open ./blocked.html', 'koloft-open:blocked\n')
    ran('open ./no-shim.html', '')
    expect(f.events.flatMap((e) => (e.type === 'open' ? [e.target] : []))).toEqual([
      '/repo/blocked.html',
      '/repo/no-shim.html'
    ])
  })
})

// CODEX§19
describe('CodexObservation — what each turn said', () => {
  const userMessage = (text: string) => ({
    type: 'userMessage',
    id: 'u1',
    clientId: null,
    content: [{ type: 'text', text, text_elements: [] }]
  })
  const agentMessage = (text: string, phase: string) => ({
    type: 'agentMessage',
    id: `m-${phase}`,
    text,
    phase
  })
  const ended = (f: ReturnType<typeof fixture>) =>
    f.events.flatMap((e) =>
      e.type === 'turn-ended'
        ? [{ said: e.turn.said.map((l) => [l.who, l.text]), reply: e.turn.reply }]
        : []
    )

  it('ends a turn with the owner’s message and every agent message of the thread, commentary included, and nothing from another thread', () => {
    const f = fixture()
    f.bind()
    f.server('turn/started', { turn: { id: 't1' } })
    f.server('item/started', { item: { ...agentMessage('', 'commentary') } })
    f.server('item/completed', { item: userMessage('run ls then say DONE') })
    f.server('item/completed', { item: agentMessage('I’ll list the files.\n', 'commentary') })
    f.server('item/completed', {
      item: { type: 'commandExecution', id: 'c1', status: 'completed', command: 'ls' }
    })
    f.observer.receive('server', {
      method: 'item/completed',
      params: { threadId: B, item: agentMessage('A title', 'final_answer') }
    })
    f.server('item/completed', { item: agentMessage('DONE\nhello.txt', 'final_answer') })
    f.server('turn/completed', {
      turn: { id: 't1', items: [agentMessage('DONE\nhello.txt', 'final_answer')] }
    })
    f.server('turn/completed', { turn: { id: 't1' } })
    expect(ended(f)).toEqual([
      {
        said: [['owner', 'run ls then say DONE']],
        reply: 'I’ll list the files.\n\nDONE\nhello.txt'
      }
    ])
  })

  it('an ended turn says when it failed or was interrupted, carries the error on both stop and turn-ended, and says nothing of how it ended when it completed', () => {
    const f = fixture()
    f.bind()
    f.server('turn/started', { turn: { id: 'failed' } })
    f.server('item/completed', { item: userMessage('go') })
    f.server('item/completed', { item: agentMessage('On it.', 'final_answer') })
    f.server('thread/status/changed', { status: { type: 'systemError' } })
    f.server('error', { willRetry: false, error: { message: 'stream cut' } })
    f.server('turn/completed', {
      turn: { id: 'failed', status: 'failed', error: { message: 'stream disconnected' } }
    })
    for (const status of ['interrupted', 'completed']) {
      f.server('turn/started', { turn: { id: status } })
      f.server('item/completed', { item: userMessage('go') })
      f.server('item/completed', { item: agentMessage('On it.', 'final_answer') })
      f.server('turn/completed', { turn: { id: status, status } })
    }
    expect(
      f.events.flatMap((e) =>
        e.type === 'turn-ended'
          ? [{ cutShort: e.turn.cutShort ?? 'not cut short', error: e.turn.error }]
          : []
      )
    ).toEqual([
      { cutShort: 'failed', error: 'stream disconnected' },
      { cutShort: 'interrupted', error: undefined },
      { cutShort: 'not cut short', error: undefined }
    ])
    expect(f.events.filter((e) => e.type === 'stop')).toEqual([
      { type: 'stop' },
      { type: 'stop', failed: 'stream disconnected' },
      { type: 'stop' },
      { type: 'stop' }
    ])
  })

  it('an ended turn says whether Codex used a tool in it', () => {
    const f = fixture()
    f.bind()
    const ls = { type: 'commandExecution', id: 'c1', status: 'completed', command: 'ls' }
    for (const [id, tools] of [
      ['no-tool', []],
      ['a-tool', [ls]]
    ] as const) {
      f.server('turn/started', { turn: { id } })
      for (const item of [userMessage('go'), ...tools, agentMessage('Done.', 'final_answer')])
        f.server('item/completed', { turnId: id, item })
      f.server('turn/completed', { turn: { id, status: 'completed' } })
    }
    expect(f.events.flatMap((e) => (e.type === 'turn-ended' ? [!!e.turn.usedATool] : []))).toEqual([
      false,
      true
    ])
  })

  it('a resumed thread starts with the turns its resume reply carried', () => {
    const f = fixture()
    f.observer.receive('client', { id: 1, method: 'thread/resume' })
    f.observer.receive('server', {
      id: 1,
      result: {
        thread: {
          ...thread(),
          turns: [
            {
              id: 'old',
              completedAt: 1791012578,
              items: [userMessage('say MANGO'), agentMessage('MANGO', 'final_answer')]
            }
          ]
        }
      }
    })
    expect(f.observer.turns.last(5)).toEqual([
      {
        said: [{ who: 'owner', text: 'say MANGO', at: 1791012578000 }],
        reply: 'MANGO',
        at: 1791012578000
      }
    ])
    f.server('turn/started', { turn: { id: 't2' } })
    f.server('item/completed', { item: agentMessage('woke up', 'final_answer') })
    f.server('turn/completed', { turn: { id: 't2' } })
    expect(ended(f)).toEqual([{ said: [], reply: 'woke up' }])
  })

  it('turn-ended carries lastReply as the text after the last tool item, ignoring reasoning and stale background completions, and falls back to the last spoken segment before a trailing tool call', () => {
    const f = fixture()
    f.bind()
    const lastReplies = () =>
      f.events.flatMap((e) =>
        e.type === 'turn-ended'
          ? [
              {
                reply: e.turn.reply,
                lastReply: e.lastReply,
                cutShort: e.turn.cutShort,
                error: e.turn.error
              }
            ]
          : []
      )

    f.server('turn/started', { turn: { id: 't1' } })
    f.server('item/completed', { turnId: 't1', item: userMessage('check') })
    f.server('item/completed', {
      turnId: 't1',
      item: agentMessage('Checking files.', 'commentary')
    })
    f.server('item/started', {
      turnId: 't1',
      item: { type: 'commandExecution', id: 'bg1', status: 'inProgress', command: 'sleep 10' }
    })
    f.server('item/completed', {
      turnId: 't1',
      item: agentMessage('Final answer.', 'final_answer')
    })
    f.server('item/completed', { turnId: 't1', item: { type: 'reasoning', id: 'r1' } })
    f.server('turn/completed', { turn: { id: 't1', status: 'completed' } })

    f.server('turn/started', { turn: { id: 't2' } })
    f.server('item/completed', { turnId: 't2', item: userMessage('simple') })
    f.server('item/completed', {
      turnId: 't2',
      item: agentMessage('Just one reply.', 'final_answer')
    })
    f.server('item/completed', {
      turnId: 't1',
      item: { type: 'commandExecution', id: 'bg1', status: 'completed', command: 'sleep 10' }
    })
    f.server('turn/completed', { turn: { id: 't2', status: 'completed' } })

    f.server('turn/started', { turn: { id: 't3' } })
    f.server('item/completed', { turnId: 't3', item: userMessage('ends on tool') })
    f.server('item/completed', { turnId: 't3', item: agentMessage('Step 1.', 'commentary') })
    f.server('item/completed', {
      turnId: 't3',
      item: { type: 'commandExecution', id: 'c1', status: 'completed', command: 'ls' }
    })
    f.server('item/completed', { turnId: 't3', item: agentMessage('Step 2.', 'commentary') })
    f.server('item/completed', {
      turnId: 't3',
      item: { type: 'fileChange', id: 'fc1', status: 'completed', changes: [] }
    })
    f.server('turn/completed', { turn: { id: 't3', status: 'completed' } })

    f.server('turn/started', { turn: { id: 't4' } })
    f.server('item/completed', { turnId: 't4', item: userMessage('fails mid-turn') })
    f.server('item/completed', { turnId: 't4', item: agentMessage('Step 1.', 'commentary') })
    f.server('item/completed', {
      turnId: 't4',
      item: { type: 'mcpToolCall', id: 'm1', status: 'completed' }
    })
    f.server('item/completed', { turnId: 't4', item: agentMessage('Step 2.', 'commentary') })
    f.server('turn/completed', {
      turn: { id: 't4', status: 'failed', error: { message: 'stream cut' } }
    })

    f.server('turn/started', { turn: { id: 't5' } })
    f.server('item/completed', {
      turnId: 't5',
      item: userMessage('background completes mid-reply')
    })
    f.server('item/completed', { turnId: 't5', item: agentMessage('Starting bg.', 'commentary') })
    f.server('item/started', {
      turnId: 't5',
      item: { type: 'commandExecution', id: 'bg2', status: 'inProgress', command: 'sleep 2' }
    })
    f.server('item/completed', {
      turnId: 't5',
      item: agentMessage('Findings: A, B.', 'commentary')
    })
    f.server('item/completed', {
      turnId: 't5',
      item: { type: 'commandExecution', id: 'bg2', status: 'completed', command: 'sleep 2' }
    })
    f.server('item/started', {
      turnId: 't5',
      item: { type: 'subAgentActivity', id: 'sa1', kind: 'completed', agentThreadId: B }
    })
    f.server('item/completed', {
      turnId: 't5',
      item: { type: 'subAgentActivity', id: 'sa1', kind: 'completed', agentThreadId: B }
    })
    f.server('item/completed', { turnId: 't5', item: agentMessage('That is all.', 'final_answer') })
    f.server('turn/completed', { turn: { id: 't5', status: 'completed' } })

    expect(lastReplies()).toEqual([
      {
        reply: 'Checking files.\n\nFinal answer.',
        lastReply: 'Final answer.',
        cutShort: undefined,
        error: undefined
      },
      {
        reply: 'Just one reply.',
        lastReply: undefined,
        cutShort: undefined,
        error: undefined
      },
      {
        reply: 'Step 1.\n\nStep 2.',
        lastReply: 'Step 2.',
        cutShort: undefined,
        error: undefined
      },
      {
        reply: 'Step 1.\n\nStep 2.',
        lastReply: 'Step 2.',
        cutShort: 'failed',
        error: 'stream cut'
      },
      {
        reply: 'Starting bg.\n\nFindings: A, B.\n\nThat is all.',
        lastReply: 'Findings: A, B.\n\nThat is all.',
        cutShort: undefined,
        error: undefined
      }
    ])
  })
})

// CODEX§16
describe('CodexObservation: a turn on a machine that ended while Koloft was closed', () => {
  const folders: string[] = []
  afterEach(() => {
    for (const dir of folders.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
  })
  const sessionStore = (): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-turns-left-'))
    folders.push(dir)
    return path.join(dir, 'sessions.json')
  }
  const machineFor = (store: string) => {
    let there: () => Promise<unknown> = async () => []
    const m = {
      reads: [] as string[],
      start: () =>
        fixture({
          turns: TurnsLeftRunning.besideTheStore(store),
          readTurns: (threadId: string) => {
            m.reads.push(threadId)
            return there()
          }
        }),
      holds: (turns: object[]) => {
        there = async () => turns
      },
      answers: (read: () => Promise<unknown>) => {
        there = read
      }
    }
    return m
  }
  const settled = () => new Promise((resolve) => setImmediate(resolve))

  const said = (id: string, text: string) => ({
    type: 'userMessage',
    id,
    clientId: null,
    content: [{ type: 'text', text, text_elements: [] }]
  })
  const spoke = (id: string, text: string, phase = 'final_answer') => ({
    type: 'agentMessage',
    id,
    text,
    phase
  })
  const earlier = {
    id: 'earlier',
    status: 'completed',
    completedAt: 1791012000,
    items: [said('u0', 'say hi'), spoke('a0', 'hi')]
  }
  const leftRunning = (status: string, extra: object = {}) =>
    status === 'interrupted'
      ? { id: 'left', status, completedAt: null, items: [said('u1', 'check the logs')], ...extra }
      : {
          id: 'left',
          status,
          completedAt: 1791012578,
          items: [
            said('u1', 'check the logs'),
            spoke('a1', 'Looking.', 'commentary'),
            { type: 'commandExecution', id: 'c1', status: 'completed', command: 'tail log' },
            spoke('a2', 'All clear.')
          ],
          ...extra
        }
  const later = {
    id: 'later',
    status: 'completed',
    completedAt: 1791012600,
    items: [said('u2', 'and the queue?'), spoke('a3', 'Empty.')]
  }

  type Machine = ReturnType<typeof machineFor>
  const workWhenKoloftQuits = (m: Machine) => {
    const f = m.start()
    f.bind()
    f.server('turn/started', { turn: { id: 'earlier' } })
    f.server('turn/completed', { turn: { id: 'earlier', status: 'completed' } })
    f.server('turn/started', { turn: { id: 'left' } })
    return f
  }
  const quitWhile = (m: Machine, leftTurnEnds?: string) => {
    const f = workWhenKoloftQuits(m)
    if (leftTurnEnds) f.server('turn/completed', { turn: { id: 'left', status: leftTurnEnds } })
  }
  const resumeA = (m: Machine) => {
    const f = m.start()
    f.observer.receive('client', {
      id: 1,
      method: 'thread/resume',
      params: { threadId: A, excludeTurns: true }
    })
    f.observer.receive('server', { id: 1, result: { thread: { ...thread(), turns: [] } } })
    return f
  }
  const reopen = async (m: Machine) => {
    const f = resumeA(m)
    await settled()
    return f
  }
  const told = (f: ReturnType<typeof fixture>) =>
    f.events.flatMap((e) =>
      e.type === 'turn-ended'
        ? [
            {
              said: e.turn.said.map((line) => [line.who, line.text]),
              reply: e.turn.reply,
              lastReply: e.lastReply,
              cutShort: e.turn.cutShort,
              error: e.turn.error
            }
          ]
        : []
    )
  const wentWorkingThenEnded = (f: ReturnType<typeof fixture>) =>
    f.edges.map((edge) => edge.next).slice(-2)

  it('the turn working when Koloft quit, which ran to its end with no screen, is told when the reopened tab resumes its thread, whose resume reply carries no turns: working, then ended, with the owner’s prompt, the reply and the last words after its last tool', async () => {
    const m = machineFor(sessionStore())
    quitWhile(m)
    m.holds([earlier, leftRunning('completed')])
    const f = await reopen(m)
    expect(m.reads).toEqual([A])
    expect(wentWorkingThenEnded(f)).toEqual(['working', 'waiting'])
    expect(f.status()).toBe('waiting')
    expect(f.turnDone()).toBe(1)
    expect(f.events.filter((e) => e.type === 'stop').at(-1)).toEqual({ type: 'stop' })
    expect(told(f)).toEqual([
      {
        said: [['owner', 'check the logs']],
        reply: 'Looking.\n\nAll clear.',
        lastReply: 'All clear.',
        cutShort: undefined,
        error: undefined
      }
    ])
  })

  it('a turn working when Koloft quit that failed with no screen is told as ended with that failure', async () => {
    const m = machineFor(sessionStore())
    quitWhile(m)
    m.holds([earlier, leftRunning('failed', { error: { message: 'stream disconnected' } })])
    const f = await reopen(m)
    expect(wentWorkingThenEnded(f)).toEqual(['working', 'waiting'])
    expect(f.turnDone()).toBe(1)
    expect(f.events.filter((e) => e.type === 'stop').at(-1)).toEqual({
      type: 'stop',
      failed: 'stream disconnected'
    })
    expect(told(f)).toEqual([
      {
        said: [['owner', 'check the logs']],
        reply: 'Looking.\n\nAll clear.',
        lastReply: 'All clear.',
        cutShort: 'failed',
        error: 'stream disconnected'
      }
    ])
  })

  it('a turn working when Koloft quit that failed with no screen before it said anything is still told, as a failed turn with no words', async () => {
    const m = machineFor(sessionStore())
    quitWhile(m)
    m.holds([
      earlier,
      {
        id: 'left',
        status: 'failed',
        completedAt: 1791012578,
        error: { message: 'quota hit' },
        items: []
      }
    ])
    const f = await reopen(m)
    expect(f.turnDone()).toBe(1)
    expect(f.events.filter((e) => e.type === 'stop').at(-1)).toEqual({
      type: 'stop',
      failed: 'quota hit'
    })
    expect(told(f)).toEqual([
      { said: [], reply: '', lastReply: undefined, cutShort: 'failed', error: 'quota hit' }
    ])
  })

  it('is told once only: resuming that thread again after another restart tells nothing', async () => {
    const m = machineFor(sessionStore())
    quitWhile(m)
    m.holds([earlier, leftRunning('completed')])
    expect(told(await reopen(m))).toHaveLength(1)
    const again = await reopen(m)
    expect(told(again)).toEqual([])
    expect(again.turnDone()).toBe(0)
    expect(again.events.some((e) => e.type === 'prompt')).toBe(false)
  })

  it('a turn working when Koloft quit that came back interrupted, cut off by the next start ending the server left behind, is not told', async () => {
    const m = machineFor(sessionStore())
    quitWhile(m)
    m.holds([earlier, leftRunning('interrupted')])
    const f = await reopen(m)
    expect(m.reads).toEqual([A])
    expect(told(f)).toEqual([])
    expect(f.turnDone()).toBe(0)
    expect(f.events.some((e) => e.type === 'prompt')).toBe(false)
    expect(f.status()).toBe('waiting')
  })

  it('only the turn open at the quit is told, never an earlier turn of the thread nor one the thread ran after it', async () => {
    const m = machineFor(sessionStore())
    quitWhile(m)
    m.holds([earlier, leftRunning('completed'), later])
    const f = await reopen(m)
    expect(f.turnDone()).toBe(1)
    expect(told(f).map((turn) => turn.said)).toEqual([[['owner', 'check the logs']]])
  })

  it('a turn that ended while Koloft watched it tells nothing more when Koloft quits and the tab is reopened', async () => {
    const m = machineFor(sessionStore())
    quitWhile(m, 'completed')
    m.holds([earlier, leftRunning('completed')])
    const f = await reopen(m)
    expect(told(f)).toEqual([])
    expect(f.turnDone()).toBe(0)
    expect(f.events.some((e) => e.type === 'prompt')).toBe(false)
  })

  it('a turn the machine still runs at the reopen, or one whose turns could not be read, is not told yet, and is told once a later resume finds it ended', async () => {
    const m = machineFor(sessionStore())
    quitWhile(m)
    m.holds([earlier, leftRunning('inProgress')])
    const running = await reopen(m)
    expect(told(running)).toEqual([])
    expect(running.turnDone()).toBe(0)
    m.answers(async () => {
      throw new Error('ssh: connect to host box: timed out')
    })
    const unreadable = await reopen(m)
    expect(told(unreadable)).toEqual([])
    m.holds([earlier, leftRunning('completed')])
    const ended = await reopen(m)
    expect(m.reads).toEqual([A, A, A])
    expect(ended.turnDone()).toBe(1)
    expect(told(ended).map((turn) => turn.said)).toEqual([[['owner', 'check the logs']]])
  })

  const readHeldBack = (m: Machine): (() => void) => {
    let answer!: () => void
    m.answers(
      () =>
        new Promise((resolve) => {
          answer = () => resolve([earlier, leftRunning('completed')])
        })
    )
    return () => answer()
  }

  it('is not told when a newer turn starts on the tab while its turns are read, even one that already ended by then', async () => {
    for (const meanwhile of [
      (f: ReturnType<typeof fixture>) => f.server('turn/started', { turn: { id: 'next' } }),
      (f: ReturnType<typeof fixture>) => {
        f.server('turn/started', { turn: { id: 'next' } })
        f.server('turn/completed', { turn: { id: 'next', status: 'completed' } })
      }
    ]) {
      const m = machineFor(sessionStore())
      quitWhile(m)
      const answer = readHeldBack(m)
      const f = resumeA(m)
      meanwhile(f)
      const turnsDoneBefore = f.turnDone()
      answer()
      await settled()
      expect(m.reads).toEqual([A])
      expect(told(f).map((turn) => turn.said)).not.toContainEqual([['owner', 'check the logs']])
      expect(f.turnDone()).toBe(turnsDoneBefore)
    }
  })

  it('is not told while the tab has moved to another thread by the time its turns are read, and is told on that thread’s next resume', async () => {
    const m = machineFor(sessionStore())
    quitWhile(m)
    const answer = readHeldBack(m)
    const f = resumeA(m)
    f.bind(B, 2)
    answer()
    await settled()
    expect(told(f)).toEqual([])
    expect(f.turnDone()).toBe(0)
    m.holds([earlier, leftRunning('completed')])
    const back = await reopen(m)
    expect(back.turnDone()).toBe(1)
    expect(told(back).map((turn) => turn.said)).toEqual([[['owner', 'check the logs']]])
  })

  it('a turn the machine still ran at the reopen, which then ends while the owner watches the tab, is not told again after another restart', async () => {
    const m = machineFor(sessionStore())
    quitWhile(m)
    m.holds([earlier, leftRunning('inProgress')])
    const watching = await reopen(m)
    expect(told(watching)).toEqual([])
    watching.server('turn/completed', { turn: { id: 'left', status: 'completed' } })
    m.holds([earlier, leftRunning('completed')])
    const later = await reopen(m)
    expect(told(later)).toEqual([])
    expect(later.turnDone()).toBe(0)
  })

  // CODEX§21
  it('a turn the tab moved away from while it worked has its text told once the tab goes back to its thread, and once only; its end is announced there only when it still ran, never again when that was told while unseen, whether seen to end or found ended after a reconnect', async () => {
    for (const end of ['back on screen', 'unseen', 'found ended'] as const) {
      const endsUnseen = end !== 'back on screen'
      const m = machineFor(sessionStore())
      const f = workWhenKoloftQuits(m)
      const ends = () =>
        f.server('turn/completed', { turn: { id: 'left', status: 'completed', items: [] } })
      const goesBack = (requestId: number) => {
        const status = endsUnseen ? { type: 'idle' } : { type: 'active', activeFlags: [] }
        const params = { threadId: A, excludeTurns: true }
        f.observer.receive('client', { id: requestId, method: 'thread/resume', params })
        f.observer.receive('server', {
          id: requestId,
          result: { thread: { ...thread(), status, turns: [] } }
        })
      }
      f.bind(B, 2)
      if (end === 'unseen') ends()
      if (end === 'found ended') f.observer.foundLoaded(thread())
      expect(
        f.events.some((e) => e.type === 'left-turn' && e.news.turn === 'ended'),
        end
      ).toBe(endsUnseen)
      m.holds([earlier, leftRunning(endsUnseen ? 'completed' : 'inProgress')])
      const toldBefore = told(f).length
      const prompts = () => f.events.filter((e) => e.type === 'prompt').length
      const [turnsDoneBefore, promptsBefore] = [f.turnDone(), prompts()]
      goesBack(3)
      await settled()
      if (!endsUnseen) {
        expect(f.status()).toBe('working')
        f.server('item/completed', { item: spoke('a2', 'All clear.') })
        ends()
      }
      expect(f.status()).toBe('waiting')
      if (endsUnseen) expect(prompts(), end).toBe(promptsBefore)
      expect(f.turnDone(), end).toBe(turnsDoneBefore + (endsUnseen ? 0 : 1))
      expect(
        told(f)
          .slice(toldBefore)
          .map((turn) => turn.lastReply ?? turn.reply),
        end
      ).toEqual(['All clear.'])
      f.bind(B, 4, 'thread/resume')
      f.bind(A, 5, 'thread/resume')
      await settled()
      expect(told(f)).toHaveLength(toldBefore + 1)
    }
  })

  // CODEX§21
  it('a queued turn that started unseen, after the one the tab moved away from had ended, is seen to end once the tab is back on its thread', async () => {
    const m = machineFor(sessionStore())
    const f = workWhenKoloftQuits(m)
    f.bind(B, 2)
    f.server('turn/completed', { turn: { id: 'left', status: 'completed' } })
    f.server('turn/started', { turn: { id: 'later' } })
    m.holds([earlier, leftRunning('completed'), { ...later, status: 'inProgress' }])
    const status = { type: 'active', activeFlags: [] }
    f.observer.receive('client', { id: 3, method: 'thread/resume', params: { threadId: A } })
    f.observer.receive('server', {
      id: 3,
      result: { thread: { ...thread(), status, turns: [] } }
    })
    await settled()
    expect(f.status()).toBe('working')
    const doneBefore = f.turnDone()
    f.server('turn/completed', { turn: { id: 'later', status: 'completed' } })
    expect(f.status()).toBe('waiting')
    expect(f.turnDone()).toBe(doneBefore + 1)
  })

  // CODEX§34
  it('a turn that may have ended while the line to its machine was broken, before its server was replaced, keeps the tab working until the screen is back on an idle thread and is told then, and the message from Koloft that started it is never sent again, not even once a later server is cut off', async () => {
    const m = machineFor(sessionStore())
    m.holds([leftRunning('completed')])
    const f = m.start()
    f.bind()
    f.observer.queuedMessage('koloft-a', 'check the logs')
    f.server('turn/started', { turn: { id: 'left' } })
    f.server('item/started', {
      item: { type: 'userMessage', id: 'u1', clientId: 'koloft-a', content: [] },
      turnId: 'left'
    })
    f.observer.serverReplaced('may have ended')
    expect(f.status()).toBe('working')
    f.bind(A, 2, 'thread/resume')
    expect(f.observer.takeQueuedCutOffByAReplacedServer()).toEqual([])
    await settled()
    expect(told(f).map((turn) => turn.said)).toEqual([[['owner', 'check the logs']]])
    expect(f.status()).toBe('waiting')
    f.observer.serverReplaced('cut off')
    expect(f.observer.takeQueuedCutOffByAReplacedServer()).toEqual([])
  })

  it('with two turns live, the one still working after the other ended is the one told after the quit', async () => {
    const m = machineFor(sessionStore())
    const f = workWhenKoloftQuits(m)
    f.server('turn/started', { turn: { id: 'later' } })
    f.server('turn/completed', { turn: { id: 'later', status: 'completed' } })
    m.holds([earlier, leftRunning('completed'), later])
    const back = await reopen(m)
    expect(back.turnDone()).toBe(1)
    expect(told(back).map((turn) => turn.said)).toEqual([[['owner', 'check the logs']]])
  })
})
