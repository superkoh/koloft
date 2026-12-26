import { describe, it, expect, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import type { ClaudeBackend, ClaudeBackendDeps } from '../../../../src/agents/claude/main/backend'
import type { PendingAsk } from '@core/agent/ask'
import type { SessionEvent } from '@shared/sessionEvent'
import type { SessionStatus } from '@shared/types'
import { encodeCwd } from '@shared/cwdKey'
import {
  FROM_SESSION_FIELD,
  SENT_TO_A_SESSION_EVENT,
  TO_SESSION_FIELD
} from '../../../../src/agents/claude/main/claudeHooks'
import { mirrorHookDir } from '../../../../src/main/remote/paths'
import {
  useSessionTrackers,
  home,
  projectsRoot,
  HANG_NOT_LATENCY_BUDGET_FOR_A_LOADED_CI_MS,
  READ_PIECE_HOLDING_MANY_RECORDS_BYTES,
  newTracker,
  runtimeOf,
  waitFor,
  human,
  said,
  text,
  toolCallAndItsResult,
  turnsEnded
} from '../../helpers/sessionTracker'
import { queued } from '../../helpers/claudeTurnLines'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-late-hooks-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

const LAST_WORDS_WAIT_THE_OWNER_CAN_PRESS_ESC_WITHIN_MS = 5000

useSessionTrackers(
  LAST_WORDS_WAIT_THE_OWNER_CAN_PRESS_ESC_WITHIN_MS,
  READ_PIECE_HOLDING_MANY_RECORDS_BYTES
)

const TAB = 'tabStopped'
const SID = '41380000-0001-4000-8222-222222222222'
const SENDER = '41380000-0002-4000-8222-222222222222'
const MACHINE = 'devbox'
const TMUX = `k-${SID}`
const CWD = '/home/koh/app'
const BEFORE_THE_ESC_MS = 2500
const TITLE_WRITTEN_LAST = 'renamed after the Esc'
const ASKS_FOR_PERMISSION = { message: 'Claude needs your permission to use Bash' }
const OVERLOADED = { message: 'API Error: 529 Overloaded' }
const ITS_QUESTION = {
  ask: {
    session_id: SID,
    hook_event_name: 'PermissionRequest',
    tool_name: 'Bash',
    tool_input: { command: 'npm run build' }
  }
}
const A_COMMAND_THAT_OPENS_NO_TURN = {
  type: 'user',
  isSidechain: false,
  message: { role: 'user', content: '/hold' }
}
const ESC = {
  type: 'user',
  isSidechain: false,
  message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] }
}
const ON_THIS_MAC = 'on this Mac'
const ON_A_MACHINE = 'on a remote machine'
const ON_A_MACHINE_60S_AHEAD = 'on a remote machine whose clock runs 60 s ahead'
const ON_A_MACHINE_60S_BEHIND = 'on a remote machine whose clock runs 60 s behind'
const ITS_CLOCK_IS_AHEAD_BY_MS = {
  [ON_THIS_MAC]: 0,
  [ON_A_MACHINE]: 0,
  [ON_A_MACHINE_60S_AHEAD]: 60_000,
  [ON_A_MACHINE_60S_BEHIND]: -60_000
}
type Where = keyof typeof ITS_CLOCK_IS_AHEAD_BY_MS

const inWholeSeconds = (ms: number): number => Math.floor(ms / 1000)

type HookRun = [event: string, ranAt: number, more?: object]

interface ClaudeTab {
  itsClock(): number
  status(): SessionStatus | undefined
  shows(status: SessionStatus): Promise<void>
  shownSince(): SessionStatus[]
  failure(): string | undefined
  questionOpen(): PendingAsk | undefined
  turnsHeardToStart(): number
  turnsEnded: { said: string[] }[]
  messagesTakenFrom: string[]
  heldByIt: Set<string>
  hookRan(...run: HookRun): void
  hooksRanReadInOneGo(...runs: HookRun[]): void
  everyHookLineIsRead(): Promise<void>
  everythingClaudeWroteIsRead(): Promise<void>
  claudeWrites(line: unknown, writtenAt?: number): number
  claudeWritesATurnThatFailed(writtenAt: number): void
  ownerPressesEsc(): number
  promptAndEscReadInOneGo(prompt: unknown, sentAt: number): void
}

async function aClaudeTab(where: Where): Promise<ClaudeTab> {
  const { ClaudeBackend } = await import('../../../../src/agents/claude/main/backend')
  const root = fs.mkdtempSync(path.join(home, 'tab-'))
  const onAMachine = where !== ON_THIS_MAC
  const itsClock = (): number => Date.now() + ITS_CLOCK_IS_AHEAD_BY_MS[where]
  const projects = onAMachine ? path.join(root, 'projects') : projectsRoot
  const transcript = path.join(projects, encodeCwd(CWD), `${SID}.jsonl`)
  const hooks = onAMachine ? mirrorHookDir(root, MACHINE) : path.join(root, 'hooks')
  for (const dir of [path.dirname(transcript), hooks]) fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    transcript,
    [human('earlier question', 1), said(text('earlier answer'), 2)]
      .map((l) => JSON.stringify(l) + '\n')
      .join('')
  )

  const tracker = newTracker()
  const runtime = runtimeOf(tracker)
  const ended = turnsEnded(tracker)
  const shown: SessionStatus[] = []
  const messagesTakenFrom: string[] = []
  const heldByIt = new Set<string>()
  runtime.on('status', ({ prev, next }) => {
    shown.push(next)
    if (prev === 'working' && next === 'waiting') heldByIt.clear()
  })
  let sendsRead = 0
  let turnsHeardToStart = 0
  const backend: ClaudeBackend = new ClaudeBackend({
    pty: {
      get: (id: string) => (id === TAB ? { alive: true, cwd: CWD } : undefined),
      pidOf: () => undefined
    },
    tracker,
    userData: () => root,
    remoteTargets: () => [{ host: MACHINE, paths: [] }],
    machines: {
      sizeInTheMirrorBeforeThisRun: () => 0,
      mirrorPulledThisRun: () => true,
      newInTheMirrorSince: () => Date.now()
    },
    messaged: (_tab: string, from: string, itsTurnIsOver: boolean) => {
      messagesTakenFrom.push(from)
      if (!itsTurnIsOver) heldByIt.add(from)
    },
    sentItself: () => sendsRead++,
    events: (id: string, event: SessionEvent) => {
      if (event.type === 'prompt') turnsHeardToStart++
      backend.observe(id, event)
    }
  } as unknown as ClaudeBackendDeps)

  tracker.track(
    TAB,
    CWD,
    onAMachine ? { host: MACHINE, projectsRoot: projects, tmuxName: TMUX } : undefined
  )
  tracker.bindSession(TAB, transcript, SID, CWD)
  await waitFor(tracker, (s) => s.tabId === TAB && s.title === 'earlier question')
  if (onAMachine) backend.watchRemoteHookMirrors()
  else backend.watchLocalHooks(hooks)

  const untilRead = { timeout: HANG_NOT_LATENCY_BUDGET_FOR_A_LOADED_CI_MS }
  const itsMachinesTmux = onAMachine ? TMUX : ''
  const inOneAppend = (file: string, lines: object[]): void =>
    fs.appendFileSync(file, lines.map((l) => JSON.stringify(l) + '\n').join(''))
  const log = (...lines: object[]): void =>
    inOneAppend(path.join(hooks, `${TAB}.status.jsonl`), lines)
  const hooksRanReadInOneGo = (...runs: HookRun[]): void =>
    log(
      ...runs.map(([event, ranAt, more]) => ({
        tabId: TAB,
        event,
        sessionId: SID,
        message: '',
        tmux: itsMachinesTmux,
        at: inWholeSeconds(ranAt),
        ...more
      }))
    )
  const status = (): SessionStatus | undefined => runtime.statusOf(TAB)
  const writtenDown = (line: unknown, writtenAt: number): object => ({
    ...(line as object),
    timestamp: new Date(writtenAt).toISOString()
  })
  const claudeWrites = (line: unknown, writtenAt = itsClock()): number => {
    inOneAppend(transcript, [writtenDown(line, writtenAt)])
    return writtenAt
  }
  return {
    itsClock,
    status,
    shows: (wanted) => expect.poll(status, untilRead).toBe(wanted),
    shownSince: () => shown.splice(0),
    failure: () => runtime.failedTurn(TAB),
    questionOpen: () => backend.askNow(TAB),
    turnsHeardToStart: () => turnsHeardToStart,
    turnsEnded: ended,
    messagesTakenFrom,
    heldByIt,
    hookRan: (...run) => hooksRanReadInOneGo(run),
    hooksRanReadInOneGo,
    everyHookLineIsRead: async () => {
      const before = sendsRead
      log({
        tabId: TAB,
        event: SENT_TO_A_SESSION_EVENT,
        sessionId: SID,
        tmux: itsMachinesTmux,
        [TO_SESSION_FIELD]: SID,
        fromSocket: '',
        at: inWholeSeconds(itsClock())
      })
      await expect.poll(() => sendsRead, untilRead).toBe(before + 1)
    },
    everythingClaudeWroteIsRead: async () => {
      claudeWrites({ type: 'custom-title', customTitle: TITLE_WRITTEN_LAST, sessionId: SID })
      await waitFor(tracker, (s) => s.tabId === TAB && s.title === TITLE_WRITTEN_LAST)
    },
    claudeWrites,
    claudeWritesATurnThatFailed: (writtenAt) => {
      claudeWrites(human('read the notes', 0), writtenAt)
      claudeWrites(said(text(OVERLOADED.message), 0, { isApiErrorMessage: true }), writtenAt)
    },
    ownerPressesEsc: () => claudeWrites(ESC),
    promptAndEscReadInOneGo: (prompt, sentAt) =>
      inOneAppend(transcript, [writtenDown(prompt, sentAt), writtenDown(ESC, itsClock())])
  }
}

async function aTurnTheOwnerStoppedWithEsc(where: Where): Promise<ClaudeTab & { escAt: number }> {
  const tab = await aClaudeTab(where)
  tab.hookRan('prompt', tab.itsClock())
  await tab.shows('working')
  tab.claudeWrites(human('fix the login', 0))
  const escAt = tab.ownerPressesEsc()
  await tab.shows('waiting')
  tab.shownSince()
  return { ...tab, escAt }
}

// CC§2
describe('a Claude Code turn the owner stopped with Esc, when Koloft reads the Esc before what an older hook reported', () => {
  // CC§13
  it.each([
    { line: 'the owner’s prompt', where: ON_THIS_MAC },
    { line: 'the owner’s prompt', where: ON_A_MACHINE_60S_AHEAD },
    { line: 'another session’s message', where: ON_A_MACHINE }
  ] as const)(
    '$where, the late report of $line changes nothing on the stopped row, not even for a moment, and leaves nobody waiting on it, while the rest of Koloft hears that a turn had started and whose message it took; the owner’s next line shows it working, still with nobody waiting on it',
    async ({ line, where }) => {
      const tab = await aClaudeTab(where)
      const fromAnotherSession = line !== 'the owner’s prompt'
      if (fromAnotherSession) tab.hookRan('prompt', tab.itsClock() - BEFORE_THE_ESC_MS * 2)
      const words = fromAnotherSession
        ? queued('is the build done?', 'peer', 0)
        : human('fix the login', 0)
      const sentAt = tab.claudeWrites(words, tab.itsClock() - BEFORE_THE_ESC_MS)
      await tab.shows('working')
      tab.ownerPressesEsc()
      await tab.shows('waiting')
      tab.shownSince()
      const startsHeard = tab.turnsHeardToStart()

      tab.hookRan('prompt', sentAt, fromAnotherSession ? { [FROM_SESSION_FIELD]: SENDER } : {})
      await tab.everyHookLineIsRead()
      expect(tab.shownSince()).toEqual([])
      expect(tab.status()).toBe('waiting')
      expect([...tab.heldByIt]).toEqual([])
      expect(tab.messagesTakenFrom).toEqual(fromAnotherSession ? [SENDER] : [])
      expect(tab.turnsHeardToStart()).toBe(startsHeard + 1)

      tab.claudeWrites(human('now the tests', 0))
      await tab.shows('working')
      expect([...tab.heldByIt]).toEqual([])
    }
  )

  it.each([
    {
      row: 'still showing that the turn before failed, as the prompt and the Esc were read in one go,',
      where: ON_A_MACHINE,
      onceTheEscIsRead: 'waiting',
      thenShows: ['working', 'waiting']
    },
    {
      row: 'still showing working, as on a remote machine whose clock runs 60 s behind,',
      where: ON_A_MACHINE_60S_BEHIND,
      onceTheEscIsRead: 'working',
      thenShows: ['waiting']
    }
  ] as const)(
    'a row $row goes through the stopped turn once when the late report of its prompt is read: it ends stopped, with no failure left on it, and a second late report changes nothing',
    async ({ where, onceTheEscIsRead, thenShows }) => {
      const tab = await aClaudeTab(where)
      tab.hookRan('prompt', tab.itsClock() - BEFORE_THE_ESC_MS * 3)
      await tab.shows('working')
      if (onceTheEscIsRead === 'waiting') {
        tab.claudeWritesATurnThatFailed(tab.itsClock() - BEFORE_THE_ESC_MS * 3)
        tab.hookRan('stop-failed', tab.itsClock() - BEFORE_THE_ESC_MS * 2, OVERLOADED)
        await tab.shows('waiting')
        expect(tab.failure()).toBe(OVERLOADED.message)
      }
      const sentAt = tab.itsClock() - BEFORE_THE_ESC_MS
      tab.promptAndEscReadInOneGo(human('fix the login', 0), sentAt)
      await tab.everythingClaudeWroteIsRead()
      expect(tab.status()).toBe(onceTheEscIsRead)
      tab.shownSince()

      tab.hookRan('prompt', sentAt)
      await tab.everyHookLineIsRead()
      expect(tab.shownSince()).toEqual(thenShows)
      expect(tab.failure()).toBeUndefined()

      tab.hookRan('prompt', sentAt)
      await tab.everyHookLineIsRead()
      expect(tab.shownSince()).toEqual([])
    }
  )

  // CC§34
  it('the report that the turn before failed, read in one go with the late report of the stopped prompt, does not mark the stopped row as failed', async () => {
    const tab = await aClaudeTab(ON_A_MACHINE)
    tab.hookRan('prompt', tab.itsClock() - BEFORE_THE_ESC_MS * 3)
    await tab.shows('working')
    tab.claudeWritesATurnThatFailed(tab.itsClock() - BEFORE_THE_ESC_MS * 3)
    const sentAt = tab.claudeWrites(human('fix the login', 0), tab.itsClock() - BEFORE_THE_ESC_MS)
    tab.ownerPressesEsc()
    await tab.shows('waiting')
    tab.shownSince()

    tab.hooksRanReadInOneGo(
      ['stop-failed', sentAt - BEFORE_THE_ESC_MS, OVERLOADED],
      ['prompt', sentAt]
    )
    await tab.everyHookLineIsRead()
    await tab.everythingClaudeWroteIsRead()
    expect(tab.failure()).toBeUndefined()
    expect(tab.shownSince()).toEqual([])
    expect(tab.status()).toBe('waiting')
  })

  it('a slash command stopped with Esc while the turn before still waited for its last words leaves the row stopped, with nobody waiting on it, when the late report of another session’s message is read only after that turn has ended', async () => {
    const tab = await aClaudeTab(ON_A_MACHINE)
    tab.hookRan('prompt', tab.itsClock())
    await tab.shows('working')
    for (const line of [human('read the notes', 0), ...toolCallAndItsResult('toolu_read')])
      tab.claudeWrites(line)
    await tab.everythingClaudeWroteIsRead()
    tab.hookRan('stop', tab.itsClock())
    await tab.shows('waiting')
    tab.hookRan('prompt', tab.claudeWrites(A_COMMAND_THAT_OPENS_NO_TURN))
    await tab.shows('working')
    const escAt = tab.ownerPressesEsc()
    await tab.shows('waiting')
    expect(tab.turnsEnded).toEqual([])
    await expect
      .poll(() => tab.turnsEnded, { timeout: HANG_NOT_LATENCY_BUDGET_FOR_A_LOADED_CI_MS })
      .toEqual([expect.objectContaining({ said: ['read the notes'] })])
    tab.shownSince()

    tab.hookRan('prompt', escAt, { [FROM_SESSION_FIELD]: SENDER })
    await tab.everyHookLineIsRead()
    expect(tab.shownSince()).toEqual([])
    expect(tab.status()).toBe('waiting')
    expect(tab.messagesTakenFrom).toEqual([SENDER])
    expect([...tab.heldByIt]).toEqual([])
  })

  it('a new line the owner sent after the Esc keeps the row working when the older line’s report comes in after it', async () => {
    const tab = await aTurnTheOwnerStoppedWithEsc(ON_A_MACHINE)
    const sentAt = tab.claudeWrites(human('now the tests', 0))
    await tab.shows('working')
    tab.shownSince()

    tab.hookRan('prompt', tab.escAt - BEFORE_THE_ESC_MS)
    tab.hookRan('prompt', sentAt)
    await tab.everyHookLineIsRead()
    expect(tab.shownSince()).toEqual([])
    expect(tab.status()).toBe('working')
  })

  it('a permission question and its notification from before the Esc never make the row ask for the owner, and leave no question open', async () => {
    const tab = await aTurnTheOwnerStoppedWithEsc(ON_A_MACHINE)
    tab.hookRan('ask', tab.escAt - BEFORE_THE_ESC_MS, ITS_QUESTION)
    tab.hookRan('notify', tab.escAt - BEFORE_THE_ESC_MS, ASKS_FOR_PERMISSION)
    await tab.everyHookLineIsRead()
    expect(tab.shownSince()).toEqual([])
    expect(tab.status()).toBe('waiting')
    expect(tab.questionOpen()).toBeUndefined()
  })

  it('a prompt, a permission question and its notification reported in the same second as the Esc count as from before it: the row stays stopped with no question open, and shows working once Claude writes down a prompt that really came after it', async () => {
    const tab = await aTurnTheOwnerStoppedWithEsc(ON_A_MACHINE)
    tab.hookRan('prompt', tab.escAt)
    tab.hookRan('ask', tab.escAt, ITS_QUESTION)
    tab.hookRan('notify', tab.escAt, ASKS_FOR_PERMISSION)
    await tab.everyHookLineIsRead()
    expect(tab.shownSince()).toEqual([])
    expect(tab.status()).toBe('waiting')
    expect(tab.questionOpen()).toBeUndefined()

    tab.claudeWrites(human('now the tests', 0))
    await tab.shows('working')
  })
})
