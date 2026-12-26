import path from 'path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  A as MAIN,
  deps,
  directory,
  fakeMachine,
  mocks,
  repo,
  sessions,
  transports,
  useCodexSessions
} from '../../helpers/codexSessions'
import { CodexScreen, type AskId, type CodexFrame } from '../../helpers/codexScreen'
import { codexBackend } from '../../../../src/agents/codex/main/backend'
import {
  CodexSessions,
  type CodexSessionDeps
} from '../../../../src/agents/codex/main/codexSessions'
import type { CodexTransportOptions } from '../../../../src/agents/codex/main/codexTransport'
import { askLine } from '../../../../src/main/rowActivity'
import { A_QUIT_ENDS_EVERYTHING } from '../../../../src/core/agent/sessionBackends'
import type { AskServices } from '../../../../src/core/agent/ask'
import { keyedOn } from '@shared/remoteKey'

useCodexSessions()

const NEXT_CONVERSATION = '22222222-2222-4222-8222-222222222222'
const HELPER = '33333333-3333-4333-8333-333333333333'
const OTHER_HELPER = '44444444-4444-4444-8444-444444444444'
const ESC = '\x1b'
// CODEX§49
const A_BOX_COMES_ONCE_THE_KEYS_ARE_QUIET_FOR_MS = 1000
const LONG_PAST_ANY_BRIEF_WAIT_MS = 10_000
const NO_BOX = ['• Working', '› Ask Codex to do anything', '  gpt-6.2-sol default']
const COMMAND = 'item/commandExecution/requestApproval'
const FORM = 'mcpServer/elicitation/request'

let tab: string
let there: CodexSessions
let wire: CodexTransportOptions
let screen: CodexScreen
let screenReads: () => Promise<string[] | undefined>
let waiting: Map<AskId, CodexFrame>
let reached: [AskId, unknown][]
let reachedNothing: AskId[]
let pressed: string[]

const server = (method: string, params: Record<string, unknown>, id?: AskId): void =>
  screen.fromServer({ method, ...(id !== undefined && { id }), params })

function asks(id: AskId, threadId: string, params: object = {}, method = COMMAND): void {
  const frame = {
    id,
    method,
    params: { threadId, turnId: `turn of ${threadId}`, command: `touch ${id}`, ...params }
  }
  waiting.set(id, frame)
  screen.fromServer(frame)
}

function over(id: AskId): void {
  const threadId = waiting.get(id)?.params?.threadId
  waiting.delete(id)
  server('serverRequest/resolved', { threadId, requestId: id })
}

function serverTakes(id: AskId, result: unknown): void {
  if (!waiting.has(id)) return void reachedNothing.push(id)
  reached.push([id, result])
  over(id)
}

const pressInTheTerminal = (key: string): void =>
  screen.press(key, ({ id }) => {
    screen.fromScreen({ id, result: { key } })
    serverTakes(id!, { key })
  })

const byKey = (key: string): unknown => ({ key })

const services = (): AskServices => ({
  status: () => deps.runtime.statusOf(tab),
  awaitsInput: () => false,
  turnOver: () => false,
  type: async (keys, stillWanted = () => true) => {
    for (const key of keys) {
      if (!stillWanted()) return false
      pressed.push(key)
      pressInTheTerminal(key)
    }
    return true
  },
  ownerTouchedSince: () => false,
  answered: () => {},
  goingIn: () => {}
})

const backend = () =>
  codexBackend(
    there,
    {} as never,
    () => ({}) as never,
    async () => {},
    async () => undefined,
    () => false
  )
const named = () => backend().askNow(tab)
const rowSays = (): string | undefined => {
  const ask = named()
  return ask && askLine(ask)
}
const answer = (reply: string, askId = named()?.id) =>
  backend().answer(tab, askId, reply, services())

const theClockIsOurs = (): unknown =>
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })

async function answerThoughNoBoxComes(reply: string): Promise<unknown> {
  theClockIsOurs()
  const said = answer(reply)
  await vi.advanceTimersByTimeAsync(LONG_PAST_ANY_BRIEF_WAIT_MS)
  return said
}

function opens(threadId: string, requestId: number, method = 'thread/resume', more = {}): void {
  screen.fromScreen({ id: requestId, method, params: { threadId } })
  screen.fromServer({
    id: requestId,
    result: {
      thread: { id: threadId, cwd: repo, createdAt: 1, status: { type: 'active' }, ...more }
    }
  })
}

const helperStarts = (helper: string): void =>
  server('item/completed', {
    threadId: MAIN,
    item: {
      type: 'subAgentActivity',
      id: `start of ${helper}`,
      kind: 'started',
      agentThreadId: helper,
      agentPath: '/root/helper'
    }
  })

function turnEnds(threadId: string, status: string): void {
  for (const [id, { params }] of waiting) if (params?.threadId === threadId) waiting.delete(id)
  server('turn/completed', { threadId, turn: { id: `turn of ${threadId}`, status } })
}

function screenOf(index: number, keepsTheBoxOf?: (threadId: unknown) => boolean): void {
  wire = transports[index].options
  screen = new CodexScreen(wire, keepsTheBoxOf)
  transports[index].answer.mockImplementation(serverTakes)
}

async function aTabWithTwoHelpers({
  machine,
  keepsTheBoxOf
}: { machine?: string; keepsTheBoxOf?: (t: unknown) => boolean } = {}): Promise<void> {
  const cwd = machine ? keyedOn(machine, repo)! : repo
  if (machine) {
    vi.mocked(sessions['program'].availability).mockRestore()
    await sessions.availability()
    deps.machine = fakeMachine()
    deps.remoteDirExists = async () => true
    deps.projectInfo = (p) => ({ root: cwd, treeRoot: p })
  }
  tab = (await sessions.launch({ kind: 'codex', cwd })).id
  there = sessions
  screenOf(0, keepsTheBoxOf)
  opens(MAIN, 1, 'thread/start')
  server('turn/started', { threadId: MAIN, turn: { id: `turn of ${MAIN}` } })
  helperStarts(HELPER)
  helperStarts(OTHER_HELPER)
}

beforeEach(() => {
  waiting = new Map()
  reached = []
  reachedNothing = []
  pressed = []
  screenReads = async () => screen.lines()
  deps.screenLines = () => screenReads()
})

// CODEX§49
describe('several asks wait in one Codex tab', () => {
  const EACH_FIRST_ANSWER: [string, () => unknown][] = [
    ['a no from outside', () => answer('no')],
    ['a yes from outside', () => answer('yes')],
    ['a "yes and don’t ask again" in the terminal', () => pressInTheTerminal('p')],
    ['an Esc in the terminal', () => pressInTheTerminal(ESC)]
  ]
  const EVERY_PLACE: [string, string | undefined][] = [
    ['this Mac', undefined],
    ['another machine', 'box']
  ]

  it.each(
    EVERY_PLACE.flatMap(([where, machine]) =>
      EACH_FIRST_ANSWER.map(([first, act]) => [first, where, machine, act] as const)
    )
  )(
    'after %s on %s each of the others, a new one too, is still named, and a yes reaches exactly the named one, by the key of its box and never as text in the message box',
    async (_first, _where, machine, act) => {
      await aTabWithTwoHelpers({ machine })
      asks(1, HELPER)
      asks(2, OTHER_HELPER)
      asks(3, MAIN)
      expect(rowSays()).toBe('Wants to run: touch 1')
      await act()
      expect(reached.map(([id]) => id)).toEqual([1])
      asks(4, OTHER_HELPER)
      const answered: string[] = []
      for (let ask = named(); ask; ask = named()) {
        answered.push(rowSays()!)
        await answer('yes')
        expect(String(reached.at(-1)![0])).toBe(ask.id)
        expect(reached.at(-1)![1]).toEqual(byKey('y'))
        backend().askGone(tab, true)
      }
      expect(answered).toEqual([2, 3, 4].map((id) => `Wants to run: touch ${id}`))
      expect(waiting.size).toBe(0)
      expect(screen.typedInTheMessageBox).toEqual([])
      expect(reachedNothing).toEqual([])
    }
  )

  const EACH_END: [string, () => void][] = [
    ['a yes in the terminal', () => pressInTheTerminal('y')],
    ['a no in the terminal', () => pressInTheTerminal('n')],
    ['Esc in the terminal', () => pressInTheTerminal(ESC)],
    ['the stop of its turn', () => turnEnds(HELPER, 'interrupted')],
    ['the end of its helper', () => server('thread/closed', { threadId: HELPER })],
    ['Codex taking it back', () => over(1)]
  ]

  it.each(EACH_END)(
    'the screen gets one ask at a time, and the next one at once when the one in the box ends by %s; an ask Codex closed meanwhile never shows',
    async (_end, end) => {
      await aTabWithTwoHelpers()
      asks(1, HELPER)
      asks(2, OTHER_HELPER)
      asks(3, MAIN)
      expect(screen.asksGot()).toEqual([1])
      over(2)
      expect(screen.asksGot()).toEqual([1])
      end()
      expect(screen.asksGot()).toEqual([1, 3])
      expect(rowSays()).toBe('Wants to run: touch 3')
    }
  )

  it.each([
    ['of the main agent', MAIN],
    ['of a helper', HELPER]
  ])(
    '/new while an ask %s is in the box and more wait: what the new conversation asks shows at once, is named, and takes the yes; the ones left behind never show',
    async (_whose, asker) => {
      await aTabWithTwoHelpers()
      asks(1, asker)
      asks(2, OTHER_HELPER)
      opens(NEXT_CONVERSATION, 2, 'thread/start')
      asks(5, NEXT_CONVERSATION)
      expect(screen.asksGot()).toEqual([1, 5])
      expect(rowSays()).toBe('Wants to run: touch 5')
      await answer('yes')
      expect(reached.map(([id]) => id)).toEqual([5])
      expect(screen.typedInTheMessageBox).toEqual([])
    }
  )

  it('a link a tool asks to open is shown at once, though another ask is in the box, as no form can answer it', async () => {
    await aTabWithTwoHelpers()
    asks(1, HELPER)
    asks(2, MAIN, { mode: 'url', message: 'Sign in', url: 'https://x.test' }, FORM)
    asks(3, MAIN, { mode: 'form', message: 'Which?', requestedSchema: { properties: {} } }, FORM)
    expect(screen.asksGot()).toEqual([1, 2])
  })

  it('an answer for an ask that no longer waits is refused and reaches nothing, also when it ends while Koloft looks at the screen', async () => {
    await aTabWithTwoHelpers()
    asks(1, HELPER)
    asks(2, OTHER_HELPER)
    asks(3, MAIN)
    pressInTheTerminal('y')
    expect(await answer('yes', '1')).toEqual({ refused: 'not-this-ask' })
    screenReads = async () => {
      const lines = screen.lines()
      pressInTheTerminal('n')
      return lines
    }
    expect(await answer('yes', '2')).toEqual({ refused: 'not-this-ask' })
    expect(reached).toEqual([
      [1, byKey('y')],
      [2, byKey('n')]
    ])
    expect(pressed).toEqual([])
    expect(reachedNothing).toEqual([])
  })

  it('a second answer while one sent by id is still on its way is refused, so Codex never hears two answers to one ask', async () => {
    await aTabWithTwoHelpers()
    const sent = transports[0].answer.mockImplementation(() => {})
    screenReads = async () => undefined
    asks(1, MAIN)
    expect(await answer('yes')).toEqual({ taken: 'watch' })
    expect(await answer('no')).toEqual({ refused: 'on-its-way' })
    expect(sent.mock.calls).toEqual([[1, { decision: 'accept' }]])
  })

  it.each([
    ['comes once the keys are quiet: the answer waits for it and goes by its key', true],
    ['does not come: the answer goes by id, and no key is typed', false]
  ])(
    'an answer right after the one before, when the next ask is at the screen but its box %s',
    async (_what, comes) => {
      await aTabWithTwoHelpers()
      asks(1, HELPER)
      asks(2, OTHER_HELPER)
      theClockIsOurs()
      await answer('yes')
      backend().askGone(tab, true)
      expect(screen.asksGot()).toEqual([1, 2])
      const quietAt = Date.now() + A_BOX_COMES_ONCE_THE_KEYS_ARE_QUIET_FOR_MS
      screenReads = async () => (comes && Date.now() >= quietAt ? screen.lines() : NO_BOX)

      const second = answer('yes')
      await vi.advanceTimersByTimeAsync(A_BOX_COMES_ONCE_THE_KEYS_ARE_QUIET_FOR_MS - 1)
      expect(reached).toEqual([[1, byKey('y')]])
      expect(pressed).toEqual(['y'])
      await vi.advanceTimersByTimeAsync(LONG_PAST_ANY_BRIEF_WAIT_MS)
      expect(await second).toEqual({ taken: 'watch' })
      expect(reached.slice(1)).toEqual([[2, comes ? byKey('y') : { decision: 'accept' }]])
      expect(pressed).toEqual(comes ? ['y', 'y'] : ['y'])
      expect(screen.typedInTheMessageBox).toEqual([])
    }
  )

  it('on a Codex that leaves a helper’s box up, dead, once its ask was answered by id, no later answer is typed into that box: each still reaches the ask the row names', async () => {
    await aTabWithTwoHelpers({ keepsTheBoxOf: (threadId) => threadId !== MAIN })
    asks(1, HELPER)
    asks(2, OTHER_HELPER)
    asks(3, MAIN)
    screenReads = async () => undefined
    await answer('yes')
    screenReads = async () => screen.lines()
    expect(screen.boxUp()?.id).toBe(1)
    await answer('yes')
    await answer('no')
    expect(reached).toEqual([
      [1, { decision: 'accept' }],
      [2, { decision: 'accept' }],
      [3, { decision: 'cancel' }]
    ])
    expect(pressed).toEqual([])
  })
})

// CODEX§26 CODEX§49
describe('an ask whose box is not up is answered by its id, in the words Codex’s own keys send, and no key is typed', () => {
  const PERMISSIONS = { network: { enabled: true }, fileSystem: null }
  const QUESTIONS = {
    questions: [
      { id: 'colour', question: 'Which?', isOther: true, options: [{ label: 'Red' }] },
      { id: 'size', question: 'How big?', isOther: true, options: [{ label: 'S' }, { label: 'L' }] }
    ]
  }
  const TOOL = {
    mode: 'form',
    message: 'Allow the probe MCP server to run tool "ping"?',
    _meta: { codex_approval_kind: 'mcp_tool_call', persist: ['session', 'always'] },
    requestedSchema: { type: 'object', properties: {} }
  }
  const ONE_FIELD = {
    mode: 'form',
    message: 'Which?',
    requestedSchema: { properties: { colour: { type: 'string', enum: ['Red', 'Green'] } } }
  }
  const FILE = 'item/fileChange/requestApproval'
  const PERMISSION = 'item/permissions/requestApproval'
  const QUESTION = 'item/tool/requestUserInput'
  const accepted = (content: unknown, _meta: unknown = null) => ({
    action: 'accept',
    content,
    _meta
  })
  const cancelled = { action: 'cancel', content: null, _meta: null }

  it.each<[string, string, object, string, unknown]>([
    ['a command', COMMAND, {}, 'yes', { decision: 'accept' }],
    ['a command', COMMAND, {}, 'no', { decision: 'cancel' }],
    ['a new file', FILE, { itemId: 'patch' }, 'yes', { decision: 'accept' }],
    ['a new file', FILE, { itemId: 'patch' }, 'no', { decision: 'cancel' }],
    [
      'a permission',
      PERMISSION,
      { permissions: PERMISSIONS },
      'yes',
      { permissions: PERMISSIONS, scope: 'turn' }
    ],
    [
      'a permission',
      PERMISSION,
      { permissions: PERMISSIONS },
      'no',
      { permissions: {}, scope: 'turn' }
    ],
    [
      'two questions',
      QUESTION,
      QUESTIONS,
      '1\nhuge',
      {
        answers: {
          colour: { answers: ['Red'] },
          size: { answers: ['None of the above', 'user_note: huge'] }
        }
      }
    ],
    ['a tool approval', FORM, TOOL, '1', accepted(null)],
    ['a tool approval', FORM, TOOL, '2', accepted(null, { persist: 'session' })],
    ['a tool approval', FORM, TOOL, '3', accepted(null, { persist: 'always' })],
    ['a tool approval', FORM, TOOL, '4', cancelled],
    ['a form', FORM, ONE_FIELD, 'Green', accepted({ colour: 'Green' })],
    ['a form', FORM, ONE_FIELD, 'no', cancelled]
  ])('%s (%s %j) answered %j', async (_what, method, params, reply, result) => {
    await aTabWithTwoHelpers()
    screenReads = async () => NO_BOX
    asks(7, MAIN, params, method)
    expect(await answerThoughNoBoxComes(reply)).toEqual({ taken: 'watch' })
    expect(reached).toEqual([[7, result]])
    expect(pressed).toEqual([])
    expect(named()).toBeUndefined()
  })

  it('a no to a question stops the turn that asked, as Esc in its box does, since no answer by id refuses a question', async () => {
    await aTabWithTwoHelpers()
    screenReads = async () => undefined
    asks(7, MAIN, QUESTIONS, QUESTION)
    expect(await answer('no')).toEqual({ taken: 'watch' })
    expect(transports[0].request).toHaveBeenCalledWith('turn/interrupt', {
      threadId: MAIN,
      turnId: `turn of ${MAIN}`
    })
    expect(reached).toEqual([])
    expect(pressed).toEqual([])
  })
})

// CODEX§49
describe('a helper’s ask that waited while the line to Codex was away', () => {
  const PLAIN = 'Wants to run: touch 1'
  const HINT = `Open with /subagents: ${PLAIN}`

  function serverHoldsAHelperThatAsks(index: number): void {
    transports[index].request.mockImplementation(
      async (method: string, { threadId }: { threadId?: string }) => {
        if (method === 'thread/loaded/list') return { data: [MAIN, HELPER, OTHER_HELPER] }
        if (method === 'thread/resume') {
          if (threadId === HELPER) setTimeout(() => asks(1, HELPER))
          return {}
        }
        if (method !== 'thread/read' || threadId === MAIN) return {}
        const type = threadId === HELPER ? 'active' : 'idle'
        const activeFlags = ['waitingOnApproval']
        return { thread: { id: threadId, parentThreadId: MAIN, status: { type, activeFlags } } }
      }
    )
  }

  async function koloftStartsAgain(): Promise<void> {
    const KEPT = {
      relayDir: '/kept/relay',
      server: { pid: 1, started: 'Mon Dec 21 10:00:00 2026', port: 1, token: 't', owned: [] }
    }
    const create = mocks.create.getMockImplementation()!
    mocks.create.mockImplementation(async (options: CodexTransportOptions) => ({
      ...(await create(options)),
      kept: () => KEPT
    }))
    Object.assign(deps.pty, { listenFor: vi.fn(), noteAgentFacts: vi.fn() })
    await aTabWithTwoHelpers()
    sessions.noteFactsForTheNextKoloft()
    const [[tabId, facts]] = vi.mocked(deps.pty.noteAgentFacts).mock.calls
    there = new CodexSessions(path.join(directory, 'next.json'), {
      ...deps,
      pty: {
        ...deps.pty,
        get: vi.fn(() => ({ id: tabId, proc: { hangUp: vi.fn() } }))
      } as unknown as CodexSessionDeps['pty']
    })
    await there.takeBack({
      tabId,
      facts: JSON.parse(JSON.stringify(facts)),
      logBytesWhenKoloftLeft: 0
    })
    screenOf(transports.length - 1)
    serverHoldsAHelperThatAsks(transports.length - 1)
    opens(MAIN, 1)
    await vi.waitFor(() => expect(named()).toBeDefined())
  }
  const quit = () => there.stopAll({ ...A_QUIT_ENDS_EVERYTHING })

  it('after Koloft restarts the row names it and says to open it with /subagents, as its box cannot come up by itself; an answer reaches it by id', async () => {
    await koloftStartsAgain()
    try {
      expect(rowSays()).toBe(HINT)
      expect(screen.asksGot()).toEqual([])
      asks(2, MAIN)
      expect(rowSays()).toBe('Wants to run: touch 2')
      await answer('yes')
      backend().askGone(tab, true)
      expect(rowSays()).toBe(HINT)
      await answer('yes')
      expect(reached).toEqual([
        [2, byKey('y')],
        [1, { decision: 'accept' }]
      ])
      expect(named()).toBeUndefined()
      expect(screen.typedInTheMessageBox).toEqual([])
    } finally {
      await quit()
    }
  })

  it('once the person opens that helper its box comes up, the row no longer says how to open it, and an answer goes by the key of the box', async () => {
    await koloftStartsAgain()
    try {
      opens(HELPER, 2, 'thread/resume', { parentThreadId: MAIN })
      asks(1, HELPER)
      expect(screen.asksGot()).toEqual([1])
      expect(rowSays()).toBe(PLAIN)
      await answer('yes')
      expect(reached).toEqual([[1, byKey('y')]])
    } finally {
      await quit()
    }
  })

  it.each([
    ['a helper', HELPER],
    ['the main agent', MAIN]
  ])(
    'after the SSH link dropped and came back under the same Codex screen, the box %s had up is there once, works, and the row gives no hint',
    async (_whose, asker) => {
      vi.mocked(deps.pty.nextId).mockReturnValue('pty-1')
      await aTabWithTwoHelpers({ machine: 'box' })
      asks(1, asker)
      serverHoldsAHelperThatAsks(0)
      const link = wire.upstream!(
        () => {},
        () => {},
        () => {}
      ) as unknown as { o: { rejoined(): void } }
      if (asker === MAIN) asks(1, MAIN)
      link.o.rejoined()
      await vi.waitFor(() =>
        expect(transports[0].request).toHaveBeenCalledWith(
          'thread/resume',
          expect.objectContaining({ threadId: HELPER })
        )
      )
      await new Promise((resolve) => setTimeout(resolve))
      expect(screen.asksGot()).toEqual([1])
      expect(rowSays()).toBe(PLAIN)
      await answer('yes')
      expect(reached).toEqual([[1, byKey('y')]])
    }
  )
})
