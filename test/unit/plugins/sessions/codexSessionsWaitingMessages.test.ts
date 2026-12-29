import path from 'path'
import { randomUUID } from 'crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  A,
  deps,
  directory,
  fakeMachine,
  mocks,
  repo,
  sessions,
  theSessionsAreNow,
  transports,
  useCodexSessions
} from '../../helpers/codexSessions'
import { CodexSessions } from '../../../../src/agents/codex/main/codexSessions'
import { codexBackend } from '../../../../src/agents/codex/main/backend'
import { codexSessionKey } from '../../../../src/agents/codex/main/codexSessionKey'
import { serverOfThreadCmd } from '../../../../src/agents/codex/main/codexMachine'
import {
  CodexRefused,
  type CodexTransportOptions
} from '../../../../src/agents/codex/main/codexTransport'
import { SessionAsks } from '../../../../src/plugins/sessions/main/sessionAsks'
import { HandOver } from '../../../../src/plugins/sessions/main/handOver'
import { THE_TURN_ENDS_AFTER_A_NO_WITHIN_MS } from '../../../../src/plugins/sessions/main/dialog'
import { SessionRuntime } from '../../../../src/core/agent/sessionRuntime'
import { keyedOn } from '@shared/remoteKey'

useCodexSessions()

const NEXT_CONVERSATION = '22222222-2222-4222-8222-222222222222'
const MACHINE = 'box'
const ESC = '\x1b'
const OWNERS_LINE = 'build it'
const LONGER_THAN_KOLOFT_WAITS_FOR_A_TURN_TO_END_MS = THE_TURN_ENDS_AFTER_A_NO_WITHIN_MS * 2
// CODEX§17
const A_TURN_ENDS_AFTER_AN_ESC_MS = 60
const KEEPS_THEM = {
  terminalsKeptHere: false,
  serversKeptOnMachines: false,
  whatIsNotBackYet: false
}

interface Waiting {
  id: string
  clientUserMessageId?: string
  input: { text: string }[]
}

// CODEX§17
class Codex {
  private queue: Waiting[] = []
  private turn: { id: string; asks: boolean } | undefined
  private theEscTakesEffect: Promise<void> = Promise.resolve()
  readonly began: string[] = []
  listCanBeRead: (threadId?: string) => Promise<void> = async () => {}

  private say(method: string, params: object, id?: string): void {
    const { onFrame } = transports.at(-1)!.options
    onFrame('server', {
      method,
      ...(id !== undefined && { id }),
      params: { threadId: A, ...params }
    })
  }

  private asksForAnApproval(): void {
    const { id: turnId } = this.turn!
    this.say(
      'item/commandExecution/requestApproval',
      { turnId, itemId: 'command-1', command: 'npm i' },
      `approval of ${turnId}`
    )
  }

  private begins(text: string, clientId: string | undefined, asks = false): void {
    this.turn = { id: randomUUID(), asks }
    this.began.push(text)
    this.say('turn/started', { turn: { id: this.turn.id } })
    this.say('item/started', {
      turnId: this.turn.id,
      item: { type: 'userMessage', id: `u-${this.turn.id}`, clientId, content: [] }
    })
    if (asks) this.asksForAnApproval()
  }

  private theAskIsOver({ id, asks }: { id: string; asks: boolean }): void {
    if (asks) this.say('serverRequest/resolved', { requestId: `approval of ${id}` })
  }

  private ends(status: string): void {
    const { id } = this.turn!
    this.turn = undefined
    this.say('turn/completed', { turn: { id, status } })
  }

  idsWaiting = (): unknown[] => this.queue.map((message) => message.clientUserMessageId)
  theOwnersLineRuns = (): void => this.begins(OWNERS_LINE, 'typed')
  waits = (): string[] => this.queue.map(({ input }) => input[0].text)
  theOwnersLineAsksForAnApproval = (): void => this.begins(OWNERS_LINE, 'typed', true)
  itsTurnEnds = (): void => {
    this.theAskIsOver(this.turn!)
    this.ends('completed')
  }
  escIsPressed = (): void => {
    this.theAskIsOver(this.turn!)
    this.theEscTakesEffect = new Promise((ended) =>
      setTimeout(() => {
        this.ends('interrupted')
        ended()
      }, A_TURN_ENDS_AFTER_AN_ESC_MS)
    )
  }
  theFirstWaitingBegins = (): void => {
    const first = this.queue.shift()!
    this.begins(first.input[0].text, first.clientUserMessageId)
  }

  // CODEX§17
  isCutOffAndHoldsItsQueue(): void {
    this.turn = undefined
  }

  whatWaitsIsOnlySaidLater(inThread = A): { now(): Promise<void>; never(): Promise<void> } {
    let said!: () => void
    let failed!: (error: Error) => void
    const answered = new Promise<void>((resolve, reject) => {
      said = resolve
      failed = reject
    })
    const ofTheOthers = this.listCanBeRead
    this.listCanBeRead = (threadId) => (threadId === inThread ? answered : ofTheOthers(threadId))
    return {
      now: () => {
        said()
        return everyAnswerIsIn()
      },
      never: () => {
        failed(new Error('Codex RPC timed out: thread/queue/list'))
        return everyAnswerIsIn()
      }
    }
  }

  everyWaitingOneRuns(): void {
    while (this.queue.length) {
      if (this.turn) this.itsTurnEnds()
      this.theFirstWaitingBegins()
    }
  }

  shows(
    threadId: string,
    method = 'thread/resume',
    itsOwnTurn?: { id: string; asks: boolean }
  ): void {
    const { onFrame } = transports.at(-1)!.options
    const turn = threadId === A ? this.turn : itsOwnTurn
    const id = randomUUID()
    const thread = {
      id: threadId,
      cwd: repo,
      createdAt: 1,
      status: turn
        ? { type: 'active', activeFlags: turn.asks ? ['waitingOnApproval'] : [] }
        : { type: 'idle' },
      turns: turn ? [{ id: turn.id, status: 'inProgress', items: [] }] : []
    }
    onFrame('client', { id, method, params: { threadId } })
    onFrame('server', { id, result: { thread } })
    if (turn?.asks) this.asksForAnApproval()
  }

  // CODEX§34
  diesAndIsReplaced(): void {
    this.turn = undefined
    transports.at(-1)!.options.onServerReplaced!('cut off')
    this.shows(A)
  }

  answer = async (
    method: string,
    params: Partial<Waiting> & { threadId?: string }
  ): Promise<unknown> => {
    if (method === 'thread/queue/add') {
      const { clientUserMessageId, input = [] } = params
      const queuedSubmission = { id: randomUUID(), clientUserMessageId, input }
      this.queue.push(queuedSubmission)
      return { queuedSubmission }
    }
    if (method === 'thread/queue/list') {
      const data = params.threadId === A ? [...this.queue] : []
      await this.listCanBeRead(params.threadId)
      return { data, nextCursor: null }
    }
    if (method === 'thread/queue/start') {
      await this.theEscTakesEffect
      if (this.turn) throw new CodexRefused('thread already has an active or pending turn')
      if (!this.queue.length) throw new CodexRefused('queue is empty')
      this.theFirstWaitingBegins()
    }
    return {}
  }
}

let codex: Codex
let tabId: string
let agent: ReturnType<typeof codexBackend>
let asks: SessionAsks
let handOver: HandOver

function koloftWorksWith(koloft: CodexSessions): void {
  theSessionsAreNow(koloft)
  agent = codexBackend(
    koloft,
    {} as never,
    () => ({}) as never,
    async () => {},
    async () => undefined,
    () => false
  )
  const { runtime } = deps
  asks = new SessionAsks({
    showsPromptBeforeBind: () => false,
    boundKey: (tab) => koloft.sessionIdOf(tab),
    backendOf: () => 'codex',
    status: (tab) => runtime.statusOf(tab),
    awaitsInput: (tab) => runtime.awaitsInput(tab),
    turnOver: (tab) => runtime.turnOver(tab),
    type: async (_tab, keys) => {
      if (keys.includes(ESC)) codex.escIsPressed()
      return true
    },
    ownerTouchedSince: () => false,
    agents: {
      ownerOfTab: () => agent,
      everyAgent: () => [agent],
      queueDrained: (tab) => agent.queueDrained(tab)
    }
  })
  asks.watchAsks()
  handOver = new HandOver({
    backendOf: () => 'codex',
    boundKey: (tab) => koloft.sessionIdOf(tab),
    alive: () => true,
    typable: (tab) => asks.typable(tab),
    ready: async (_tab, ready) => ready(),
    type: async () => false,
    send: (_backend, tab, message) => agent.send(tab, message),
    modeOf: () => 'prompting',
    opensAsOnlyKoloftSends: () => true
  })
  runtime.on('status', ({ tabId: tab, prev }) => {
    if (prev === 'approval') asks.dialogGone(tab, false)
  })
}

const send = (text: string): Promise<unknown> =>
  agent.send(tabId, {
    text,
    koloftWroteTheOpening: false,
    sentBy: 'session',
    senderPermission: 'prompting',
    until: Date.now() + 1000
  })

const koloftTells = (text: string): Promise<boolean> =>
  handOver.tell({ key: A, name: 'A session', liveTab: () => tabId, open: async () => tabId }, text)

const answers = (reply: string): Promise<string | undefined> =>
  asks.answerSession(tabId, reply, {
    sayAsItsOwnMessage: async (words) => void (await send(words))
  })

const aSlashCommandGoesIn = (): boolean => asks.takesCommand(tabId)
function aSlashCommandIsHeldUntilItCanGoIn(): () => boolean {
  let wentIn = aSlashCommandGoesIn()
  vi.mocked(deps.pty.wakeReady).mockImplementation((tab) => {
    if (tab === tabId) wentIn ||= aSlashCommandGoesIn()
  })
  return () => wentIn
}
const everyAnswerIsIn = (): Promise<void> => new Promise((done) => setImmediate(done))

interface WayBack {
  way: string
  opens(): Promise<void>
  comesBack(): Promise<void>
}

async function opensIn(cwd: string): Promise<void> {
  koloftWorksWith(sessions)
  tabId = (await sessions.launch({ kind: 'codex', cwd })).id
  codex.shows(A, 'thread/start')
}

async function theNextKoloft(): Promise<CodexSessions> {
  await sessions.stopAll(KEEPS_THEM)
  deps.runtime = new SessionRuntime()
  const next = new CodexSessions(path.join(directory, 'sessions.json'), deps)
  koloftWorksWith(next)
  return next
}

// ADR-0062
const A_RESTART_ON_THIS_MAC: WayBack = {
  way: 'after a Koloft restart, in a tab on this Mac',
  opens: () => opensIn(repo),
  async comesBack() {
    sessions.noteFactsForTheNextKoloft()
    const [, noted] = vi.mocked(deps.pty.noteAgentFacts).mock.lastCall!
    const facts = JSON.parse(JSON.stringify(noted))
    await (await theNextKoloft()).takeBack({ tabId, facts, logBytesWhenKoloftLeft: 0 })
    codex.shows(A)
  }
}

// ADR-0039
const A_RESTART_WITH_THE_TAB_ON_ANOTHER_MACHINE: WayBack = {
  way: 'after a Koloft restart, in a tab on another machine',
  async opens() {
    const there = keyedOn(MACHINE, repo)!
    let serverRunsAs = ''
    deps.machine = fakeMachine({
      run: (cmd) => ({
        code: 0,
        stdout: cmd === serverOfThreadCmd('test', A) ? `${serverRunsAs}\n` : ''
      })
    })
    deps.remoteDirExists = async () => true
    deps.pinnedWorkspaces = () => [there]
    deps.projectInfo = (p) => ({ root: there, treeRoot: p })
    vi.mocked(sessions['program'].availability).mockRestore()
    await sessions.availability()
    await opensIn(there)
    serverRunsAs = tabId
  },
  async comesBack() {
    const next = await theNextKoloft()
    await next.availability()
    const cwd = keyedOn(MACHINE, repo)!
    const resumeSessionId = codexSessionKey(A, MACHINE)
    tabId = (await next.launch({ kind: 'codex', cwd, resumeSessionId })).id
    codex.shows(A)
  }
}

const NEW_THEN_RESUME: WayBack = {
  way: 'after /new and /resume back in the same tab, with no restart',
  opens: () => opensIn(repo),
  async comesBack() {
    codex.shows(NEXT_CONVERSATION, 'thread/start')
    codex.shows(A)
  }
}

const RESTARTS = [A_RESTART_ON_THIS_MAC, A_RESTART_WITH_THE_TAB_ON_ANOTHER_MACHINE]
const EVERY_WAY_BACK = [...RESTARTS, NEW_THEN_RESUME]

async function anApprovalIsOpenWhile(messages: string[], { opens }: WayBack): Promise<void> {
  await opens()
  codex.theOwnersLineAsksForAnApproval()
  for (const text of messages) await send(text)
}

beforeEach(() => {
  codex = new Codex()
  const kept = {
    relayDir: '/kept/relay',
    server: { pid: 4242, started: 'Mon Dec 21 10:00:00 2026', port: 4321, token: 't', owned: [] }
  }
  mocks.create.mockImplementation(async (options: CodexTransportOptions) => {
    const transport = {
      stop: vi.fn(async () => {}),
      request: vi.fn(codex.answer),
      answer: vi.fn(() => codex.escIsPressed()),
      letHeldFramesGo: vi.fn()
    }
    transports.push({ options, ...transport })
    return {
      url: 'unix:///kept/relay/rpc.sock',
      relayDir: kept.relayDir,
      kept: () => kept,
      ...transport
    }
  })
  Object.assign(deps.pty, {
    listenFor: vi.fn(),
    noteAgentFacts: vi.fn(),
    get: vi.fn((id: string) => ({ id, alive: true, proc: { hangUp: vi.fn() } }))
  })
})

// CODEX§17
describe('messages that wait in the queue of a Codex tab Koloft comes back to', () => {
  it.each(EVERY_WAY_BACK)(
    '$way: words the owner gives with a no go in behind a message that waits, once, though that message’s turn runs on, and the owner is not told they were not sent',
    async (wayBack) => {
      await anApprovalIsOpenWhile(['check the links'], wayBack)
      await wayBack.comesBack()
      await everyAnswerIsIn()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })

      const told = answers('no, use pnpm')
      await vi.advanceTimersByTimeAsync(LONGER_THAN_KOLOFT_WAITS_FOR_A_TURN_TO_END_MS)
      expect(await told).toBeUndefined()
      expect(codex.began).toEqual([OWNERS_LINE, 'check the links'])
      expect(codex.waits()).toEqual(['no, use pnpm'])
    }
  )

  it.each(EVERY_WAY_BACK)(
    '$way: a slash command waits until the last message that waits has run',
    async (wayBack) => {
      await anApprovalIsOpenWhile(['check the links', 'write it up'], wayBack)
      await wayBack.comesBack()
      await everyAnswerIsIn()

      codex.itsTurnEnds()
      expect(aSlashCommandGoesIn()).toBe(false)
      codex.theFirstWaitingBegins()
      codex.itsTurnEnds()
      expect(aSlashCommandGoesIn()).toBe(false)
      codex.theFirstWaitingBegins()
      codex.itsTurnEnds()
      expect(aSlashCommandGoesIn()).toBe(true)
    }
  )

  it('the tab is back before Codex has answered which messages wait, and one that begins to run meanwhile is not taken as still waiting, while the one behind it is', async () => {
    await anApprovalIsOpenWhile(['check the links', 'write it up'], A_RESTART_ON_THIS_MAC)
    const whatWaitsIsSaid = codex.whatWaitsIsOnlySaidLater()
    await A_RESTART_ON_THIS_MAC.comesBack()
    expect(sessions.list()).toMatchObject([
      { tabId, sessionId: codexSessionKey(A), status: 'approval' }
    ])

    codex.itsTurnEnds()
    codex.theFirstWaitingBegins()
    await whatWaitsIsSaid.now()
    codex.itsTurnEnds()
    expect(aSlashCommandGoesIn()).toBe(false)
    codex.theFirstWaitingBegins()
    codex.itsTurnEnds()
    expect(aSlashCommandGoesIn()).toBe(true)
  })

  it('when Codex does not say which messages wait, the tab still comes back, takes a slash command once its turn is over, and the owner is shown no error', async () => {
    await anApprovalIsOpenWhile(['check the links'], A_RESTART_ON_THIS_MAC)
    codex.listCanBeRead = async () => {
      throw new Error('Codex RPC timed out: thread/queue/list')
    }
    await A_RESTART_ON_THIS_MAC.comesBack()
    await everyAnswerIsIn()
    expect(sessions.list()).toMatchObject([{ tabId, status: 'approval' }])
    codex.itsTurnEnds()
    expect(aSlashCommandGoesIn()).toBe(true)
    expect(deps.error).not.toHaveBeenCalled()
  })

  it('a slash command after a Koloft restart waits for a message sent since, too, once the one from before the restart has run', async () => {
    await anApprovalIsOpenWhile(['sent before the restart'], A_RESTART_ON_THIS_MAC)
    await A_RESTART_ON_THIS_MAC.comesBack()
    await everyAnswerIsIn()
    await send('sent after it')

    codex.itsTurnEnds()
    codex.theFirstWaitingBegins()
    codex.itsTurnEnds()
    expect(codex.waits()).toEqual(['sent after it'])
    expect(aSlashCommandGoesIn()).toBe(false)
  })

  it.each(EVERY_WAY_BACK)(
    '$way: a slash command goes in at once to a conversation left idle by a cut, not waiting for a message Codex holds there and nothing starts',
    async (wayBack) => {
      await anApprovalIsOpenWhile(['check the links'], wayBack)
      codex.isCutOffAndHoldsItsQueue()
      await wayBack.comesBack()
      await everyAnswerIsIn()
      expect(codex.waits()).toEqual(['check the links'])
      expect(aSlashCommandGoesIn()).toBe(true)
    }
  )

  it('a stopped conversation Koloft opens again, whose waiting messages Koloft starts: a slash command waits until the last of them has run', async () => {
    await anApprovalIsOpenWhile(['check the links', 'write it up'], A_RESTART_ON_THIS_MAC)
    codex.isCutOffAndHoldsItsQueue()
    const next = await theNextKoloft()
    await next.availability()
    const resumeSessionId = codexSessionKey(A)
    tabId = (await next.launch({ kind: 'codex', cwd: repo, resumeSessionId })).id
    codex.shows(A)
    await everyAnswerIsIn()
    expect(codex.began).toEqual([OWNERS_LINE, 'check the links'])

    codex.itsTurnEnds()
    expect(aSlashCommandGoesIn()).toBe(false)
    codex.theFirstWaitingBegins()
    codex.itsTurnEnds()
    expect(aSlashCommandGoesIn()).toBe(true)
  })
})

// CODEX§17
describe('a Codex tab Koloft came back to, before Codex has said which messages wait', () => {
  it.each([
    ['run once, behind a message that turns out to wait', ['check the links'], 'check the links'],
    ['run at once and once, when nothing turns out to wait', [], 'no, use pnpm']
  ])(
    'words the owner gives with a no %s, and the owner is not told they were not sent',
    async (_, messages, runsNow) => {
      const wayBack = A_RESTART_WITH_THE_TAB_ON_ANOTHER_MACHINE
      await anApprovalIsOpenWhile(messages, wayBack)
      const whatWaitsIsSaid = codex.whatWaitsIsOnlySaidLater()
      await wayBack.comesBack()
      await everyAnswerIsIn()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })

      const told = answers('no, use pnpm')
      await whatWaitsIsSaid.now()
      await vi.advanceTimersByTimeAsync(LONGER_THAN_KOLOFT_WAITS_FOR_A_TURN_TO_END_MS)
      expect(await told).toBeUndefined()
      expect(codex.began).toEqual([OWNERS_LINE, runsNow])
      codex.everyWaitingOneRuns()
      expect(codex.began).toEqual([OWNERS_LINE, ...messages, 'no, use pnpm'])
    }
  )

  it('a slash command does not go in ahead of a message that waits', async () => {
    const wayBack = A_RESTART_WITH_THE_TAB_ON_ANOTHER_MACHINE
    await anApprovalIsOpenWhile(['check the links'], wayBack)
    const whatWaitsIsSaid = codex.whatWaitsIsOnlySaidLater()
    await wayBack.comesBack()
    codex.itsTurnEnds()
    expect(aSlashCommandGoesIn()).toBe(false)
    await whatWaitsIsSaid.now()
    expect(aSlashCommandGoesIn()).toBe(false)
    codex.theFirstWaitingBegins()
    codex.itsTurnEnds()
    expect(aSlashCommandGoesIn()).toBe(true)
  })

  it.each([
    ['says nothing waits', [], 'now'],
    ['fails to say what waits', ['check the links'], 'never']
  ] as const)(
    'a slash command held meanwhile goes in the moment Codex %s, with nothing else happening in the tab and no error shown',
    async (_, messages, answered) => {
      const wayBack = A_RESTART_WITH_THE_TAB_ON_ANOTHER_MACHINE
      await anApprovalIsOpenWhile([...messages], wayBack)
      const whatWaitsIsSaid = codex.whatWaitsIsOnlySaidLater()
      await wayBack.comesBack()
      codex.itsTurnEnds()
      const wentIn = aSlashCommandIsHeldUntilItCanGoIn()
      await everyAnswerIsIn()
      expect(wentIn()).toBe(false)

      await whatWaitsIsSaid[answered]()
      expect(wentIn()).toBe(true)
      expect(deps.error).not.toHaveBeenCalled()
    }
  )
})

// CODEX§17
describe('a Codex tab whose owner goes to another conversation before Codex has said which messages wait in the one before', () => {
  async function theOneBeforeIsStillReadAsTheNextOneOpens(messages: string[]) {
    await anApprovalIsOpenWhile(messages, NEW_THEN_RESUME)
    const whatWaitsBefore = codex.whatWaitsIsOnlySaidLater(NEXT_CONVERSATION)
    const whatWaitsHere = codex.whatWaitsIsOnlySaidLater(A)
    codex.shows(NEXT_CONVERSATION, 'thread/resume', { id: 'its own turn', asks: false })
    codex.shows(A)
    await whatWaitsBefore.now()
    return whatWaitsHere
  }

  it('a slash command goes in at once to the new one', async () => {
    await anApprovalIsOpenWhile(['check the links'], A_RESTART_ON_THIS_MAC)
    codex.whatWaitsIsOnlySaidLater()
    await A_RESTART_ON_THIS_MAC.comesBack()
    expect(aSlashCommandGoesIn()).toBe(false)
    codex.shows(NEXT_CONVERSATION, 'thread/start')
    expect(aSlashCommandGoesIn()).toBe(true)
  })

  it('a slash command still waits for the message that waits in the new one, though Codex answers for the one before first', async () => {
    const whatWaitsHere = await theOneBeforeIsStillReadAsTheNextOneOpens(['check the links'])
    codex.itsTurnEnds()
    expect(aSlashCommandGoesIn()).toBe(false)
    await whatWaitsHere.now()
    expect(aSlashCommandGoesIn()).toBe(false)
    codex.theFirstWaitingBegins()
    codex.itsTurnEnds()
    expect(aSlashCommandGoesIn()).toBe(true)
  })

  it('words the owner gives with a no in the new one still go in behind the message that waits there, though Codex answers for the one before first', async () => {
    const whatWaitsHere = await theOneBeforeIsStillReadAsTheNextOneOpens(['check the links'])
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const told = answers('no, use pnpm')
    await whatWaitsHere.now()
    await vi.advanceTimersByTimeAsync(LONGER_THAN_KOLOFT_WAITS_FOR_A_TURN_TO_END_MS)
    expect(await told).toBeUndefined()
    codex.everyWaitingOneRuns()
    expect(codex.began).toEqual([OWNERS_LINE, 'check the links', 'no, use pnpm'])
  })
})

// CODEX§17
describe('a notice of Koloft’s own that waits when Koloft restarts, and one it gives after', () => {
  async function bothWait({ opens, comesBack }: WayBack): Promise<void> {
    await opens()
    codex.theOwnersLineRuns()
    expect(await koloftTells('the older notice')).toBe(true)
    await comesBack()
    await everyAnswerIsIn()
    expect(await koloftTells('the newer notice')).toBe(true)
    expect(codex.waits()).toEqual(['the older notice', 'the newer notice'])
  }

  it('have different ids', async () => {
    await bothWait(A_RESTART_ON_THIS_MAC)
    const [older, newer] = codex.idsWaiting()
    expect(older).toMatch(/^koloft-notice-/)
    expect(newer).toMatch(/^koloft-notice-/)
    expect(newer).not.toBe(older)
  })

  it.each(RESTARTS)('$way: a slash command waits for both, and each runs once', async (wayBack) => {
    await bothWait(wayBack)
    codex.itsTurnEnds()
    codex.theFirstWaitingBegins()
    codex.itsTurnEnds()
    expect(aSlashCommandGoesIn()).toBe(false)
    codex.theFirstWaitingBegins()
    codex.itsTurnEnds()
    expect(aSlashCommandGoesIn()).toBe(true)
    expect(codex.began).toEqual([OWNERS_LINE, 'the older notice', 'the newer notice'])
  })

  // CODEX§34
  it.each(RESTARTS)(
    '$way: when the Codex app-server is replaced while the older one runs, that one is sent again once and the newer one still runs once',
    async (wayBack) => {
      await bothWait(wayBack)
      codex.itsTurnEnds()
      codex.theFirstWaitingBegins()
      codex.diesAndIsReplaced()
      await everyAnswerIsIn()
      codex.everyWaitingOneRuns()
      expect(codex.began).toEqual([
        OWNERS_LINE,
        'the older notice',
        'the newer notice',
        'the older notice'
      ])
    }
  )
})

// CODEX§34
describe('messages that waited when Koloft restarted, once the Codex app-server dies and is replaced', () => {
  it.each(RESTARTS)(
    '$way: the one it died in is sent again once, behind the one that only waits, which is not sent again; when it dies in that second sending too, the owner is told and nothing is sent a third time',
    async (wayBack) => {
      await anApprovalIsOpenWhile(['check the links', 'write it up'], wayBack)
      await wayBack.comesBack()
      await everyAnswerIsIn()
      codex.itsTurnEnds()
      codex.theFirstWaitingBegins()

      codex.diesAndIsReplaced()
      await everyAnswerIsIn()
      codex.everyWaitingOneRuns()
      const each = [OWNERS_LINE, 'check the links', 'write it up', 'check the links']
      expect(codex.began).toEqual(each)

      codex.diesAndIsReplaced()
      await everyAnswerIsIn()
      expect([...codex.began, ...codex.waits()]).toEqual(each)
      expect(deps.error).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining('did not send it a third time')
      )
    }
  )

  it('one that was already sent a second time before the restart is not sent a third time', async () => {
    await anApprovalIsOpenWhile(['check the links'], A_RESTART_ON_THIS_MAC)
    codex.itsTurnEnds()
    codex.theFirstWaitingBegins()
    codex.diesAndIsReplaced()
    codex.theOwnersLineAsksForAnApproval()
    await everyAnswerIsIn()
    expect(codex.waits()).toEqual(['check the links'])

    await A_RESTART_ON_THIS_MAC.comesBack()
    await everyAnswerIsIn()
    codex.itsTurnEnds()
    codex.theFirstWaitingBegins()
    codex.diesAndIsReplaced()
    await everyAnswerIsIn()
    expect([...codex.began, ...codex.waits()].filter((text) => text !== OWNERS_LINE)).toEqual([
      'check the links',
      'check the links'
    ])
  })

  it('one sent after the restart that only waits is not sent again when the server dies in one from before it', async () => {
    await anApprovalIsOpenWhile(['sent before the restart'], A_RESTART_ON_THIS_MAC)
    await A_RESTART_ON_THIS_MAC.comesBack()
    await everyAnswerIsIn()
    await send('sent after it')
    codex.itsTurnEnds()
    codex.theFirstWaitingBegins()

    codex.diesAndIsReplaced()
    await everyAnswerIsIn()
    codex.everyWaitingOneRuns()
    expect(codex.began.filter((text) => text === 'sent after it')).toHaveLength(1)
    expect(codex.began.filter((text) => text === 'sent before the restart')).toHaveLength(2)
  })
})
