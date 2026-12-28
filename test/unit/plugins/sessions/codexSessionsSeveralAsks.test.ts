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
const LINK = { mode: 'url', message: 'Sign in', url: 'https://x.test' }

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

function waits(id: AskId, threadId: string, params: object = {}, method = COMMAND): CodexFrame {
  const frame = {
    id,
    method,
    params: { threadId, turnId: `turn of ${threadId}`, command: `touch ${id}`, ...params }
  }
  waiting.set(id, frame)
  return frame
}

const aLink = (id: AskId): CodexFrame => waits(id, MAIN, LINK, FORM)

const asks = (...ask: Parameters<typeof waits>): void => screen.fromServer(waits(...ask))

function asksAgain(threadId: string | undefined, its = { screen, waiting }): void {
  for (const frame of its.waiting.values())
    if (frame.params?.threadId === threadId) its.screen.fromServer(frame)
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

async function inTime<T>(said: Promise<T>): Promise<T> {
  await vi.advanceTimersByTimeAsync(LONG_PAST_ANY_BRIEF_WAIT_MS)
  return said
}

const asksToOpen = (threadId: string, requestId: number, method = 'thread/resume'): void =>
  screen.fromScreen({ id: requestId, method, params: { threadId } })

function opens(threadId: string, requestId: number, method = 'thread/resume', more = {}): void {
  asksToOpen(threadId, requestId, method)
  isOpened(threadId, requestId, more)
}

const isOpened = (threadId: string, requestId: number, more = {}): void =>
  screen.fromServer({
    id: requestId,
    result: {
      thread: { id: threadId, cwd: repo, createdAt: 1, status: { type: 'active' }, ...more }
    }
  })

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

type ServerReply = (method: string, params: { threadId?: string }) => Promise<unknown>

// CODEX§49
function serverReplies(index: number, reply: ServerReply): void {
  const its = { screen, waiting }
  transports[index].request.mockImplementation(
    async (method: string, params: { threadId?: string }) => {
      const result = await reply(method, params)
      await new Promise((arrives) => setTimeout(arrives))
      if (method === 'thread/resume') setTimeout(() => asksAgain(params.threadId, its))
      return result
    }
  )
}

function screenOf(index: number, keepsTheBoxOf?: (threadId: unknown) => boolean): void {
  wire = transports[index].options
  screen = new CodexScreen(wire, keepsTheBoxOf)
  transports[index].answer.mockImplementation(serverTakes)
  transports[index].letHeldFramesGo.mockImplementation(() => screen.heldFramesAreLetGo())
  serverReplies(index, async () => ({}))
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
      theClockIsOurs()
      await act()
      expect(reached.map(([id]) => id)).toEqual([1])
      asks(4, OTHER_HELPER)
      const answered: string[] = []
      for (let ask = named(); ask; ask = named()) {
        answered.push(rowSays()!)
        await inTime(answer('yes'))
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

  it('a link a tool asks to open is shown at once, though another ask is in the box, as no form can answer it; while it stays open the later asks still reach the screen, also after an Esc', async () => {
    await aTabWithTwoHelpers()
    asks(1, HELPER)
    asks(2, MAIN, LINK, FORM)
    asks(3, MAIN, { mode: 'form', message: 'Which?', requestedSchema: { properties: {} } }, FORM)
    expect(screen.asksGot()).toEqual([1, 2])
    pressInTheTerminal(ESC)
    expect(screen.asksGot()).toEqual([1, 2, 3])
    asks(4, OTHER_HELPER)
    over(3)
    expect(screen.asksGot()).toEqual([1, 2, 3, 4])
    theClockIsOurs()
    await inTime(answer('yes'))
    expect(reached.map(([id]) => id)).toEqual([1, 4])
  })

  it.each<[string, () => CodexFrame[]]>([
    ['alone', () => [aLink(1)]],
    ['with a command in the same moment', () => [aLink(1), waits(2, HELPER)]],
    ['with a command in the same moment, just before it', () => [waits(1, HELPER), aLink(2)]]
  ])(
    'a link a tool asks to open that comes %s reaches the screen as it is, and so does the command',
    async (_how, come) => {
      await aTabWithTwoHelpers()
      const frames = come()
      screen.got.length = 0
      screen.fromServer(...frames)
      expect(screen.got).toHaveLength(frames.length)
      expect(screen.got).toEqual(expect.arrayContaining(frames))
    }
  )

  it('an answer by id that could not be sent leaves the ask waiting, and a second try reaches it', async () => {
    await aTabWithTwoHelpers()
    screenReads = async () => undefined
    asks(1, HELPER)
    transports[0].answer.mockImplementationOnce(() => {
      throw new Error('Codex connection is closed')
    })
    await expect(answer('yes')).rejects.toThrow('Codex connection is closed')
    expect(rowSays()).toBe('Wants to run: touch 1')
    expect(await answer('yes')).toEqual({ taken: 'watch' })
    expect(reached).toEqual([[1, { decision: 'accept' }]])
  })

  it('an answer waits for a box that a fresh screen draws only after five seconds, and goes by its key', async () => {
    await aTabWithTwoHelpers()
    theClockIsOurs()
    const drawnAt = Date.now() + 5_000
    screenReads = async () => (Date.now() >= drawnAt ? screen.lines() : NO_BOX)
    asks(1, HELPER)
    const said = answer('yes')
    await vi.advanceTimersByTimeAsync(4_900)
    expect(reached).toEqual([])
    expect(await inTime(said)).toEqual({ taken: 'watch' })
    expect(reached).toEqual([[1, byKey('y')]])
  })

  it('an answer that names no ask waits for the box of the one the row names; when a person answers that one at the terminal meanwhile, it is refused and does not go to the next ask', async () => {
    await aTabWithTwoHelpers()
    asks(1, HELPER)
    asks(2, OTHER_HELPER)
    theClockIsOurs()
    screenReads = async () => NO_BOX
    const said = backend().answer(tab, undefined, 'yes', services())
    await vi.advanceTimersByTimeAsync(1)
    pressInTheTerminal('n')
    screenReads = async () => screen.lines()
    expect(await inTime(said)).toEqual({ refused: 'not-this-ask' })
    expect(reached).toEqual([[1, byKey('n')]])
    expect(pressed).toEqual([])
    expect(rowSays()).toBe('Wants to run: touch 2')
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

  const BY_ITS_KEY = 'comes once the keys are quiet: the answer waits for it and goes by its key'
  const BY_ID = 'does not come: the answer goes by id, and no key is typed'
  const NOTHING_DRAWN = 'no box is drawn'
  const THE_OLD_BOX = 'the box of the ask before is still drawn'

  it.each([
    [NOTHING_DRAWN, BY_ITS_KEY, true],
    [NOTHING_DRAWN, BY_ID, false],
    [THE_OLD_BOX, BY_ITS_KEY, true]
  ])(
    'an answer right after the one before, while %s and the box of the next ask %s',
    async (drawn, _what, comes) => {
      await aTabWithTwoHelpers()
      asks(1, HELPER)
      asks(2, OTHER_HELPER)
      theClockIsOurs()
      const before = drawn === THE_OLD_BOX ? screen.lines() : NO_BOX
      await answer('yes')
      backend().askGone(tab, true)
      expect(screen.asksGot()).toEqual([1, 2])
      const quietAt = Date.now() + A_BOX_COMES_ONCE_THE_KEYS_ARE_QUIET_FOR_MS
      screenReads = async () => (comes && Date.now() >= quietAt ? screen.lines() : before)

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

  it('a box left up, dead, counts as a panel, so no slash command is typed into it; the box of an ask that waits does not, in this conversation or in the one /new left', async () => {
    await aTabWithTwoHelpers({ keepsTheBoxOf: () => true })
    const showsAPanel = () => backend().showsAPanel(tab, screen.lines())
    asks(1, HELPER)
    expect(screen.boxUp()?.id).toBe(1)
    expect(await showsAPanel()).toBeUndefined()
    opens(NEXT_CONVERSATION, 2, 'thread/start')
    expect(await showsAPanel()).toBeUndefined()
    over(1)
    expect(screen.boxUp()?.id).toBe(1)
    expect(await showsAPanel()).toBe(true)
    pressInTheTerminal(ESC)
    expect(await showsAPanel()).toBeUndefined()
  })
})

// CODEX§49
describe('a message to a session whose Codex asks a question', () => {
  const asksAQuestion = (id: AskId, threadId: string): void =>
    asks(
      id,
      threadId,
      { questions: [{ id: 'colour', question: 'Which?', options: [{ label: 'Red' }] }] },
      'item/tool/requestUserInput'
    )
  const aMessageClosesIt = () =>
    backend().closeItsQuestionsForAMessage(tab, services(), 'prompting')
  const nothingWentOut = (): void => {
    expect(pressed).toEqual([])
    expect(transports[0].request).not.toHaveBeenCalledWith('turn/interrupt', expect.anything())
  }

  it.each([
    ['its box is up', () => screen.lines()],
    ['its box is not up', () => NO_BOX]
  ])(
    'closes nothing while another ask waits too, when %s; the question alone is closed',
    async (_what, shown) => {
      await aTabWithTwoHelpers()
      theClockIsOurs()
      screenReads = async () => shown()
      asksAQuestion(1, MAIN)
      asks(2, HELPER)
      expect(await inTime(aMessageClosesIt())).toBe(false)
      nothingWentOut()
      over(2)
      expect(await inTime(aMessageClosesIt())).toBe(true)
    }
  )

  it('closes nothing when another ask comes while Koloft waits for the box of the question', async () => {
    await aTabWithTwoHelpers()
    theClockIsOurs()
    screenReads = async () => NO_BOX
    asksAQuestion(1, MAIN)
    const closing = aMessageClosesIt()
    await vi.advanceTimersByTimeAsync(1)
    asks(2, HELPER)
    expect(await inTime(closing)).toBe(false)
    nothingWentOut()
  })

  it('closes nothing while an answer to it is on its way', async () => {
    await aTabWithTwoHelpers()
    transports[0].answer.mockImplementation(() => {})
    screenReads = async () => undefined
    asksAQuestion(1, MAIN)
    expect(await answer('1')).toEqual({ taken: 'watch' })
    expect(await aMessageClosesIt()).toBe(false)
    nothingWentOut()
    expect(transports[0].answer).toHaveBeenCalledTimes(1)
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
    theClockIsOurs()
    expect(await inTime(answer(reply))).toEqual({ taken: 'watch' })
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

// CODEX§34 CODEX§49
describe('an ask of an app-server that replaced one which died with an ask open, and which numbers its asks from the start again', () => {
  const THE_NUMBER_BOTH_USE = 0

  function theServerIsReplacedOnThisMac(): void {
    wire.onDisconnect!()
    wire.onServerReplaced!('cut off')
  }

  function theServerIsReplacedOnTheMachine(): void {
    wire.onServerReplaced!('may have ended')
    wire.onDisconnect!()
  }

  it.each([
    ['this Mac', undefined, theServerIsReplacedOnThisMac],
    ['another machine', 'box', theServerIsReplacedOnTheMachine]
  ])(
    'on %s: a yes for the old ask is refused and sends nothing; a yes for the new one, whose box is not up, goes out once under Codex’s own number, and the ask is over once Codex says so under that number',
    async (_where, machine, theServerIsReplaced) => {
      await aTabWithTwoHelpers({ machine })
      asks(THE_NUMBER_BOTH_USE, MAIN, { command: 'touch old' })
      const old = named()!.id
      theServerIsReplaced()
      waiting.clear()
      screenOf(0)
      const sent = transports[0].answer.mockImplementation(() => {})
      opens(MAIN, 9)
      server('turn/started', { threadId: MAIN, turn: { id: 'the next turn' } })
      asks(THE_NUMBER_BOTH_USE, MAIN, { command: 'touch new' })
      expect(rowSays()).toBe('Wants to run: touch new')
      theClockIsOurs()
      screenReads = async () => NO_BOX

      expect(await inTime(answer('yes', old))).toEqual({ refused: 'not-this-ask' })
      expect(sent).not.toHaveBeenCalled()

      expect(await inTime(answer('yes'))).toEqual({ taken: 'watch' })
      expect(sent.mock.calls).toEqual([[THE_NUMBER_BOTH_USE, { decision: 'accept' }]])
      expect(pressed).toEqual([])
      expect(rowSays()).toBe('Wants to run: touch new')
      over(THE_NUMBER_BOTH_USE)
      expect(named()).toBeUndefined()
    }
  )
})

// CODEX§49
describe('a helper’s ask that waited while the line to Codex was away', () => {
  const PLAIN = 'Wants to run: touch 1'
  const A_FEW_MORE_FRAMES_MS = 20
  let heardThatItWasTaken: number
  const HINT = `Open with /subagents: ${PLAIN}`

  function serverListsItsHelpers(index: number, listIsRead = async () => {}): void {
    serverReplies(index, async (method, { threadId }) => {
      if (method === 'thread/loaded/list') {
        await listIsRead()
        return { data: [MAIN, HELPER, OTHER_HELPER] }
      }
      if (method !== 'thread/read' || threadId === MAIN) return {}
      const itsAsk = [...waiting.values()].find(({ params }) => params?.threadId === threadId)
      const type = itsAsk ? 'active' : 'idle'
      const activeFlags = ['waitingOnApproval']
      return { thread: { id: threadId, parentThreadId: MAIN, status: { type, activeFlags } } }
    })
  }

  async function koloftStartsAgain(whileItReadsTheList?: () => void): Promise<void> {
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
    asks(1, HELPER)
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
    serverListsItsHelpers(transports.length - 1, async () => whileItReadsTheList?.())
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

  it('two helpers opened one right after the other, before Codex replied to the first, both count as opened: their asks come to the screen and the row gives no hint', async () => {
    await koloftStartsAgain()
    try {
      asksToOpen(HELPER, 2)
      asksToOpen(OTHER_HELPER, 3)
      isOpened(HELPER, 2, { parentThreadId: MAIN })
      isOpened(OTHER_HELPER, 3, { parentThreadId: MAIN })
      asks(1, HELPER)
      expect(rowSays()).toBe(PLAIN)
      over(1)
      asks(2, OTHER_HELPER)
      expect(rowSays()).toBe('Wants to run: touch 2')
      expect(screen.asksGot()).toEqual([1, 2])
    } finally {
      await quit()
    }
  })

  it('a helper the person opens while Koloft still reads the list of helpers counts as opened', async () => {
    await koloftStartsAgain(() => opens(HELPER, 2, 'thread/resume', { parentThreadId: MAIN }))
    try {
      expect(rowSays()).toBe(PLAIN)
      expect(screen.asksGot()).toEqual([1])
    } finally {
      await quit()
    }
  })

  it('after /new and /resume back the hint is gone, as Codex then opens the helpers itself', async () => {
    await koloftStartsAgain()
    try {
      opens(NEXT_CONVERSATION, 2, 'thread/start')
      opens(MAIN, 3)
      asks(1, HELPER)
      expect(rowSays()).toBe(PLAIN)
      expect(screen.asksGot()).toEqual([1])
    } finally {
      await quit()
    }
  })

  it('an ask answered by id stays the one the row names until Codex says it is over, though a newer one reached the screen meanwhile', async () => {
    await koloftStartsAgain()
    try {
      transports.at(-1)!.answer.mockImplementation(() => {})
      expect(await answer('yes')).toEqual({ taken: 'watch' })
      asks(2, MAIN)
      expect(screen.asksGot()).toEqual([2])
      expect(named()?.id).toBe('1')
      over(1)
      expect(named()?.id).toBe('2')
    } finally {
      await quit()
    }
  })

  function theSshLinkComesBack(): void {
    serverListsItsHelpers(0)
    const link = wire.upstream!(
      () => {},
      () => {},
      () => {}
    ) as unknown as { o: { rejoined(): void } }
    link.o.rejoined()
    asksAgain(MAIN)
  }

  async function koloftTookUpTheHelpers(): Promise<void> {
    await vi.waitFor(() => expect(transports[0].letHeldFramesGo).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, A_FEW_MORE_FRAMES_MS))
  }

  async function answeredJustBeforeTheLineDrops(
    [asker, next]: [string, string],
    machine?: string
  ): Promise<void> {
    vi.mocked(deps.pty.nextId).mockReturnValue('pty-1')
    await aTabWithTwoHelpers({ machine })
    heardThatItWasTaken = 0
    backend().listenToAsks({
      gone: () => void heardThatItWasTaken++,
      changed: () => {},
      asked: () => {}
    })
    transports[0].answer.mockImplementation(() => {})
    asks(1, asker)
    asks(2, next)
    screenReads = async () => undefined
    expect(await answer('yes')).toEqual({ taken: 'watch' })
    transports[0].answer.mockImplementation(serverTakes)
  }
  const codexTookItButTheLineWasDown = (): unknown => waiting.delete(1)

  it('an ask answered by id just before the SSH link dropped, which Codex does not ask again, leaves the row once Codex had its chance to, and the next one gets its box', async () => {
    await answeredJustBeforeTheLineDrops([MAIN, OTHER_HELPER], 'box')
    codexTookItButTheLineWasDown()
    theSshLinkComesBack()
    expect(named()?.id).toBe('1')
    await koloftTookUpTheHelpers()
    expect(rowSays()).toBe('Wants to run: touch 2')
    expect(screen.asksGot()).toEqual([1, 2])
    expect(heardThatItWasTaken).toBe(1)
  })

  it('an ask answered by id just before the Codex screen on this Mac lost its connection, which Codex does not ask again, leaves the row, and the next one is named and gets its box', async () => {
    await answeredJustBeforeTheLineDrops([MAIN, MAIN])
    codexTookItButTheLineWasDown()
    wire.onDisconnect!()
    screenOf(0)
    serverListsItsHelpers(0)
    opens(MAIN, 9)
    asksAgain(MAIN)
    await koloftTookUpTheHelpers()
    expect(rowSays()).toBe('Wants to run: touch 2')
    expect(screen.asksGot()).toEqual([2])
    screenReads = async () => screen.lines()
    await answer('yes')
    expect(reached).toEqual([[2, byKey('y')]])
  })

  it.each([
    ['the main agent', MAIN],
    ['a helper', HELPER]
  ])(
    'an answer by id to an ask of %s that was lost with the SSH link is not told as taken: Codex asks again, the ask waits on, and the next answer reaches it',
    async (_whose, asker) => {
      await answeredJustBeforeTheLineDrops([asker, OTHER_HELPER], 'box')
      theSshLinkComesBack()
      await koloftTookUpTheHelpers()
      expect(heardThatItWasTaken).toBe(0)
      expect(named()?.id).toBe('1')
      expect(await answer('yes')).toEqual({ taken: 'watch' })
      expect(reached).toEqual([[1, { decision: 'accept' }]])
      expect(heardThatItWasTaken).toBe(1)
      expect(rowSays()).toBe('Wants to run: touch 2')
    }
  )

  it.each([
    ['a helper', HELPER],
    ['the main agent', MAIN]
  ])(
    'after the SSH link dropped and came back under the same Codex screen, the box %s had up is there once, works, and the row gives no hint',
    async (_whose, asker) => {
      vi.mocked(deps.pty.nextId).mockReturnValue('pty-1')
      await aTabWithTwoHelpers({ machine: 'box' })
      asks(1, asker)
      theSshLinkComesBack()
      await koloftTookUpTheHelpers()
      expect(screen.asksGot()).toEqual([1])
      expect(rowSays()).toBe(PLAIN)
      await answer('yes')
      expect(reached).toEqual([[1, byKey('y')]])
    }
  )
})
