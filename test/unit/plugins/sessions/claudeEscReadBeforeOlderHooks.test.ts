import { describe, it, expect, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import type { ClaudeBackend, ClaudeBackendDeps } from '../../../../src/agents/claude/main/backend'
import type { PendingAsk } from '@core/agent/ask'
import type { SessionEvent } from '@shared/sessionEvent'
import type { BackgroundItem, SessionStatus } from '@shared/types'
import { encodeCwd } from '@shared/cwdKey'
import {
  FROM_SESSION_FIELD,
  PROMPT_ID_FIELD,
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
const PAST_THE_WAIT_FOR_A_TURNS_LAST_WORDS_MS =
  LAST_WORDS_WAIT_THE_OWNER_CAN_PRESS_ESC_WITHIN_MS + 1000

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
const ASKS_FOR_PERMISSION = { message: 'Claude needs your permission to use Bash' }
const OVERLOADED = { message: 'API Error: 529 Overloaded' }
// CC§2
const THE_TURN_BEFORE = '41380000-0011-4000-8222-222222222222'
const THE_STOPPED_TURN = '41380000-0012-4000-8222-222222222222'
const A_NEW_TURN = '41380000-0013-4000-8222-222222222222'
const NOT_SAID = undefined
type TurnId = string | undefined
const hookOf = (id: TurnId): object => ({ [PROMPT_ID_FIELD]: id })
const recordOf = (id: TurnId, line: unknown): object => ({ ...(line as object), promptId: id })
const asksFor = (command: string, id: TurnId, over: object = {}): object => ({
  ask: {
    session_id: SID,
    prompt_id: id,
    hook_event_name: 'PermissionRequest',
    tool_name: 'Bash',
    tool_input: { command },
    ...over
  }
})
const SECONDS_EARLIER = 'seconds before the stopped one began'
const IN_THAT_VERY_SECOND = 'in the very second the stopped one began'
const HOW_THE_TURN_BEFORE_IS_HEARD_TO_END = [
  { ran: SECONDS_EARLIER, before: BEFORE_THE_ESC_MS, read: 'read in one go with' },
  { ran: SECONDS_EARLIER, before: BEFORE_THE_ESC_MS, read: 'read some time before' },
  { ran: IN_THAT_VERY_SECOND, before: 0, read: 'read in one go with' },
  { ran: IN_THAT_VERY_SECOND, before: 0, read: 'read some time before' }
]
const LEFT_RUNNING = { bgl: 'b7k2:shell' }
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
  leftRunning(): BackgroundItem[]
  questionOpen(): PendingAsk | undefined
  turnsHeardToStart(): number
  turnsEnded: { said: string[] }[]
  turnsReportedAsFailed: string[][]
  messagesTakenFrom: string[]
  heldByIt: Set<string>
  hookRan(...run: HookRun): void
  hooksRanReadInOneGo(...runs: HookRun[]): void
  everyHookLineIsRead(): Promise<void>
  everythingClaudeWroteIsRead(): Promise<void>
  claudeWrites(line: unknown, writtenAt?: number): number
  claudeWritesATurnThatFailed(writtenAt: number): void
  ownerPressesEsc(itsTurn?: TurnId): number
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
  const turnsReportedAsFailed: string[][] = []
  tracker.on('turn-ended', (e) => {
    if (e.turn.cutShort === 'failed' && !e.endedAfterTheNextBegan)
      turnsReportedAsFailed.push(e.turn.said.map((l) => l.text))
  })
  const shown: SessionStatus[] = []
  const messagesTakenFrom: string[] = []
  const heldByIt = new Set<string>()
  runtime.on('status', ({ prev, next }) => {
    shown.push(next)
    if (prev === 'working' && next === 'waiting') heldByIt.clear()
  })
  let titlesWritten = 0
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
    leftRunning: () => tracker.infoOf(TAB)?.background ?? [],
    questionOpen: () => backend.askNow(TAB),
    turnsHeardToStart: () => turnsHeardToStart,
    turnsEnded: ended,
    turnsReportedAsFailed,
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
      const customTitle = `renamed ${++titlesWritten}`
      claudeWrites({ type: 'custom-title', customTitle, sessionId: SID })
      await waitFor(tracker, (s) => s.tabId === TAB && s.title === customTitle)
    },
    claudeWrites,
    claudeWritesATurnThatFailed: (writtenAt) => {
      claudeWrites(recordOf(THE_TURN_BEFORE, human('read the notes', 0)), writtenAt)
      claudeWrites(said(text(OVERLOADED.message), 0, { isApiErrorMessage: true }), writtenAt)
    },
    ownerPressesEsc: (...itsTurn) =>
      claudeWrites(recordOf(itsTurn.length ? itsTurn[0] : THE_STOPPED_TURN, ESC)),
    promptAndEscReadInOneGo: (prompt, sentAt) =>
      inOneAppend(transcript, [
        writtenDown(recordOf(THE_STOPPED_TURN, prompt), sentAt),
        writtenDown(recordOf(THE_STOPPED_TURN, ESC), itsClock())
      ])
  }
}

async function aTurnTheOwnerStoppedWithEsc(
  where: Where,
  itsTurn: TurnId = THE_STOPPED_TURN
): Promise<ClaudeTab & { escAt: number }> {
  const tab = await aClaudeTab(where)
  tab.hookRan('prompt', tab.itsClock(), hookOf(itsTurn))
  await tab.shows('working')
  tab.claudeWrites(recordOf(itsTurn, human('fix the login', 0)))
  const escAt = tab.ownerPressesEsc(itsTurn)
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
      if (fromAnotherSession)
        tab.hookRan('prompt', tab.itsClock() - BEFORE_THE_ESC_MS * 2, hookOf(THE_STOPPED_TURN))
      const words = fromAnotherSession
        ? queued('is the build done?', 'peer', 0)
        : human('fix the login', 0)
      const sentAt = tab.claudeWrites(
        recordOf(THE_STOPPED_TURN, words),
        tab.itsClock() - BEFORE_THE_ESC_MS
      )
      await tab.shows('working')
      tab.ownerPressesEsc()
      await tab.shows('waiting')
      tab.shownSince()
      const startsHeard = tab.turnsHeardToStart()

      tab.hookRan('prompt', sentAt, {
        ...hookOf(THE_STOPPED_TURN),
        ...(fromAnotherSession && { [FROM_SESSION_FIELD]: SENDER })
      })
      await tab.everyHookLineIsRead()
      expect(tab.shownSince()).toEqual([])
      expect(tab.status()).toBe('waiting')
      expect([...tab.heldByIt]).toEqual([])
      expect(tab.messagesTakenFrom).toEqual(fromAnotherSession ? [SENDER] : [])
      expect(tab.turnsHeardToStart()).toBe(startsHeard + 1)

      tab.claudeWrites(recordOf(A_NEW_TURN, human('now the tests', 0)))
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
      tab.hookRan('prompt', tab.itsClock() - BEFORE_THE_ESC_MS * 3, hookOf(THE_TURN_BEFORE))
      await tab.shows('working')
      if (onceTheEscIsRead === 'waiting') {
        tab.claudeWritesATurnThatFailed(tab.itsClock() - BEFORE_THE_ESC_MS * 3)
        tab.hookRan('stop-failed', tab.itsClock() - BEFORE_THE_ESC_MS * 2, {
          ...hookOf(THE_TURN_BEFORE),
          ...OVERLOADED
        })
        await tab.shows('waiting')
        expect(tab.failure()).toBe(OVERLOADED.message)
      }
      const sentAt = tab.itsClock() - BEFORE_THE_ESC_MS
      tab.promptAndEscReadInOneGo(human('fix the login', 0), sentAt)
      await tab.everythingClaudeWroteIsRead()
      expect(tab.status()).toBe(onceTheEscIsRead)
      tab.shownSince()

      tab.hookRan('prompt', sentAt, hookOf(THE_STOPPED_TURN))
      await tab.everyHookLineIsRead()
      expect(tab.shownSince()).toEqual(thenShows)
      expect(tab.failure()).toBeUndefined()

      tab.hookRan('prompt', sentAt, hookOf(THE_STOPPED_TURN))
      await tab.everyHookLineIsRead()
      expect(tab.shownSince()).toEqual([])
    }
  )

  // CC§34
  it.each(HOW_THE_TURN_BEFORE_IS_HEARD_TO_END)(
    'the report that the turn before failed $ran, $read the late report of the stopped prompt, leaves no failure on the stopped row and is not told as a second end of the stopped turn',
    async ({ read, before }) => {
      const tab = await aClaudeTab(ON_A_MACHINE)
      tab.hookRan('prompt', tab.itsClock() - BEFORE_THE_ESC_MS * 3, hookOf(THE_TURN_BEFORE))
      await tab.shows('working')
      tab.claudeWritesATurnThatFailed(tab.itsClock() - BEFORE_THE_ESC_MS * 3)
      const sentAt = tab.claudeWrites(
        recordOf(THE_STOPPED_TURN, human('fix the login', 0)),
        tab.itsClock() - BEFORE_THE_ESC_MS
      )
      tab.ownerPressesEsc()
      await tab.shows('waiting')
      tab.shownSince()

      const failed: HookRun = [
        'stop-failed',
        sentAt - before,
        { ...hookOf(THE_TURN_BEFORE), ...OVERLOADED }
      ]
      const prompted: HookRun = ['prompt', sentAt, hookOf(THE_STOPPED_TURN)]
      if (read === 'read some time before') {
        tab.hookRan(...failed)
        await expect
          .poll(tab.failure, { timeout: HANG_NOT_LATENCY_BUDGET_FOR_A_LOADED_CI_MS })
          .toBe(OVERLOADED.message)
        tab.hookRan(...prompted)
      } else tab.hooksRanReadInOneGo(failed, prompted)
      await tab.everyHookLineIsRead()
      await tab.everythingClaudeWroteIsRead()
      expect(tab.failure()).toBeUndefined()

      await new Promise((r) => setTimeout(r, PAST_THE_WAIT_FOR_A_TURNS_LAST_WORDS_MS))
      expect(tab.turnsReportedAsFailed).toEqual([])
      expect(tab.shownSince()).toEqual([])
      expect(tab.status()).toBe('waiting')
    }
  )

  // CC§8
  it.each(HOW_THE_TURN_BEFORE_IS_HEARD_TO_END)(
    'the report that the turn before ended $ran and left a command running, $read the late report of the stopped prompt, keeps that command on the row, which shows it still has work, and is not told as the end of the stopped turn',
    async ({ read, before }) => {
      const tab = await aClaudeTab(ON_A_MACHINE)
      tab.hookRan('prompt', tab.itsClock() - BEFORE_THE_ESC_MS * 3, hookOf(THE_TURN_BEFORE))
      await tab.shows('working')
      for (const line of [human('start the build', 0), said(text('It runs.'), 0)])
        tab.claudeWrites(recordOf(THE_TURN_BEFORE, line), tab.itsClock() - BEFORE_THE_ESC_MS * 3)
      const sentAt = tab.claudeWrites(
        recordOf(THE_STOPPED_TURN, human('fix the login', 0)),
        tab.itsClock() - BEFORE_THE_ESC_MS
      )
      tab.ownerPressesEsc()
      await tab.shows('waiting')
      tab.shownSince()

      const ended: HookRun = [
        'stop',
        sentAt - before,
        { ...hookOf(THE_TURN_BEFORE), ...LEFT_RUNNING }
      ]
      const prompted: HookRun = ['prompt', sentAt, hookOf(THE_STOPPED_TURN)]
      if (read === 'read some time before') {
        tab.hookRan(...ended)
        await tab.shows('working')
        tab.hookRan(...prompted)
      } else tab.hooksRanReadInOneGo(ended, prompted)
      await tab.everyHookLineIsRead()
      await tab.shows('working')
      const itsCommand = expect.objectContaining({ id: 'b7k2', kind: 'command', state: 'working' })
      expect(tab.leftRunning()).toEqual([itsCommand])

      await new Promise((r) => setTimeout(r, PAST_THE_WAIT_FOR_A_TURNS_LAST_WORDS_MS))
      expect(tab.turnsEnded.map((t) => t.said)).not.toContainEqual(['fix the login'])
      expect(tab.leftRunning()).toEqual([itsCommand])
      expect(tab.shownSince()).toEqual(['working'])
    }
  )

  it('a slash command stopped with Esc while the turn before still waited for its last words leaves the row stopped, with nobody waiting on it, when the late report of another session’s message is read only after that turn has ended', async () => {
    const tab = await aClaudeTab(ON_A_MACHINE)
    tab.hookRan('prompt', tab.itsClock(), hookOf(THE_TURN_BEFORE))
    await tab.shows('working')
    for (const line of [human('read the notes', 0), ...toolCallAndItsResult('toolu_read')])
      tab.claudeWrites(recordOf(THE_TURN_BEFORE, line))
    await tab.everythingClaudeWroteIsRead()
    tab.hookRan('stop', tab.itsClock(), hookOf(THE_TURN_BEFORE))
    await tab.shows('waiting')
    const commandAt = tab.claudeWrites(recordOf(THE_STOPPED_TURN, A_COMMAND_THAT_OPENS_NO_TURN))
    tab.hookRan('prompt', commandAt, hookOf(THE_STOPPED_TURN))
    await tab.shows('working')
    const escAt = tab.ownerPressesEsc()
    await tab.shows('waiting')
    expect(tab.turnsEnded).toEqual([])
    await expect
      .poll(() => tab.turnsEnded, { timeout: HANG_NOT_LATENCY_BUDGET_FOR_A_LOADED_CI_MS })
      .toEqual([expect.objectContaining({ said: ['read the notes'] })])
    tab.shownSince()

    tab.hookRan('prompt', escAt, {
      ...hookOf(THE_STOPPED_TURN),
      [FROM_SESSION_FIELD]: SENDER
    })
    await tab.everyHookLineIsRead()
    expect(tab.shownSince()).toEqual([])
    expect(tab.status()).toBe('waiting')
    expect(tab.messagesTakenFrom).toEqual([SENDER])
    expect([...tab.heldByIt]).toEqual([])
  })

  it('a new line the owner sent after the Esc keeps the row working when the older line’s report comes in after it', async () => {
    const tab = await aTurnTheOwnerStoppedWithEsc(ON_A_MACHINE)
    const sentAt = tab.claudeWrites(recordOf(A_NEW_TURN, human('now the tests', 0)))
    await tab.shows('working')
    tab.shownSince()

    tab.hookRan('prompt', tab.escAt - BEFORE_THE_ESC_MS, hookOf(THE_STOPPED_TURN))
    tab.hookRan('prompt', sentAt, hookOf(A_NEW_TURN))
    await tab.everyHookLineIsRead()
    expect(tab.shownSince()).toEqual([])
    expect(tab.status()).toBe('working')
  })

  it.each([
    { saying: 'that they are of the stopped turn', says: THE_STOPPED_TURN, before: 0 },
    { saying: 'no turn, as an older hook script writes them', says: NOT_SAID, before: 0 },
    {
      saying: 'another turn, but written seconds earlier',
      says: THE_TURN_BEFORE,
      before: BEFORE_THE_ESC_MS
    }
  ])(
    'late reports of a message, a permission question and its notification saying $saying count as from before the Esc, in its very second too: the row stays stopped, with no question open and nobody waiting on it, until Claude writes down a prompt that came after it',
    async ({ says, before }) => {
      const tab = await aTurnTheOwnerStoppedWithEsc(ON_A_MACHINE, says && THE_STOPPED_TURN)
      const ranAt = tab.escAt - before
      tab.hookRan('prompt', ranAt, { ...hookOf(says), [FROM_SESSION_FIELD]: SENDER })
      tab.hookRan('ask', ranAt, asksFor('npm run build', says))
      tab.hookRan('notify', ranAt, { ...hookOf(says), ...ASKS_FOR_PERMISSION })
      await tab.everyHookLineIsRead()
      expect(tab.shownSince()).toEqual([])
      expect(tab.status()).toBe('waiting')
      expect(tab.questionOpen()).toBeUndefined()
      expect([...tab.heldByIt]).toEqual([])

      tab.claudeWrites(recordOf(says && A_NEW_TURN, human('now the tests', 0)))
      await tab.shows('working')
    }
  )

  it('a permission question read before the Esc does not make the row ask for the owner when its notification is read only after it', async () => {
    const tab = await aClaudeTab(ON_A_MACHINE)
    const sentAt = tab.itsClock()
    tab.hookRan('prompt', sentAt, hookOf(THE_STOPPED_TURN))
    tab.claudeWrites(recordOf(THE_STOPPED_TURN, human('fix the login', 0)), sentAt)
    tab.hookRan('ask', sentAt, asksFor('npm run build', THE_STOPPED_TURN))
    await expect
      .poll(() => JSON.stringify(tab.questionOpen()), {
        timeout: HANG_NOT_LATENCY_BUDGET_FOR_A_LOADED_CI_MS
      })
      .toContain('npm run build')
    const escAt = tab.ownerPressesEsc()
    await tab.shows('waiting')
    tab.shownSince()

    tab.hookRan('notify', escAt, { ...hookOf(THE_STOPPED_TURN), ...ASKS_FOR_PERMISSION })
    await tab.everyHookLineIsRead()
    expect(tab.shownSince()).toEqual([])
    expect(tab.status()).toBe('waiting')
  })

  it.each([
    { where: ON_THIS_MAC, line: 'another session’s message' },
    { where: ON_A_MACHINE, line: 'another session’s message' },
    { where: ON_THIS_MAC, line: 'the owner’s own line' }
  ] as const)(
    '$where, $line that starts a new turn in the very second of the Esc shows the row working and its sender waiting, though its report is read before the line itself, and then the permission question that turn asks',
    async ({ where, line }) => {
      const tab = await aTurnTheOwnerStoppedWithEsc(where)
      const fromAnotherSession = line === 'another session’s message'
      const waiting = fromAnotherSession ? [SENDER] : []
      tab.hookRan('prompt', tab.escAt, {
        ...hookOf(A_NEW_TURN),
        ...(fromAnotherSession && { [FROM_SESSION_FIELD]: SENDER })
      })
      await tab.everyHookLineIsRead()
      expect(tab.shownSince()).toEqual(['working'])
      expect([...tab.heldByIt]).toEqual(waiting)

      const origin = { kind: fromAnotherSession ? 'peer' : 'human' }
      tab.claudeWrites({ ...recordOf(A_NEW_TURN, human('now the tests', 0)), origin })
      await tab.everythingClaudeWroteIsRead()
      expect(tab.shownSince()).toEqual([])
      expect([...tab.heldByIt]).toEqual(waiting)

      tab.hookRan('ask', tab.escAt, asksFor('npm test', A_NEW_TURN))
      tab.hookRan('notify', tab.escAt, { ...hookOf(A_NEW_TURN), ...ASKS_FOR_PERMISSION })
      await tab.shows('approval')
      expect(JSON.stringify(tab.questionOpen())).toContain('npm test')
    }
  )

  // CC§14
  it('a background agent’s permission question from before the Esc, which stops only the main turn, is still open and shown on the row', async () => {
    const tab = await aTurnTheOwnerStoppedWithEsc(ON_A_MACHINE)
    const ranAt = tab.escAt - BEFORE_THE_ESC_MS
    tab.hookRan('ask', ranAt, asksFor('npm audit', THE_STOPPED_TURN, { agent_id: 'a1b2c3' }))
    tab.hookRan('notify', ranAt, { ...hookOf(THE_STOPPED_TURN), ...ASKS_FOR_PERMISSION })
    await tab.everyHookLineIsRead()
    expect(JSON.stringify(tab.questionOpen())).toContain('npm audit')
    expect(tab.status()).toBe('approval')
  })
})
