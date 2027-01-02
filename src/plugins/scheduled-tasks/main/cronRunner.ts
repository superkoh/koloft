import { randomBytes, randomUUID } from 'node:crypto'
import type { AgentExit, LeftTab, TabEnded, TurnEnded } from '@core/moment'
import { isAbsoluteOnHost, isRemoteKey, parseRemoteKey } from '@shared/remoteKey'
import type { MovedRow } from '@shared/movedRow'
import { scopeName } from '@shared/scope'
import type { InboxLink } from '@shared/inbox'
import { openerLabel, type LaunchNotice, type SettingToOpen } from '@shared/pickAgain'
import type { InboxService, InboxSourceHandle } from '@plugins/inbox/api'
import { CRON_SAVE_MESSAGES } from '@shared/cronMessages'
import {
  cronBackend,
  CRON_PERMISSIONS,
  NEW_JOB_PERMISSION,
  slugOf,
  hasWordChar,
  isRunFolderOf,
  isValidModelName,
  worktreeBase,
  worktreeHomeOf
} from '@shared/cronNames'
import { BACKEND_LABEL, SKILL_PREFIX } from '@shared/sessionBackend'
import { agentManifest } from '@core/agent/registry'
import {
  isStepKind,
  isValidSchedule,
  onceNewlyInPast,
  parseDate,
  parseHHMM,
  sameOnce,
  onceAt
} from '@shared/schedule'
import {
  askOnlyWhatTheOwnerMustDecide,
  holdsTheNextRun,
  lastRunLine,
  oncePassed,
  openRunOf,
  ranOnceItWasDue,
  sessionsItStartedStillOpen,
  stillWaitingOn,
  runsStillWaitingOnWorkTheyLeft
} from '@shared/cronHistory'
import {
  CONNECTION_FULL_NOTICE,
  endedRowNote,
  isCronEffort,
  type BackendId,
  type CronEffort,
  type CronJob,
  type CronPermission,
  type CronRunNowResult,
  type CronSaveInput,
  type CronSaveResult,
  type CronState,
  type HistoryLine,
  type LaunchPermission,
  type LiveRun,
  type Schedule,
  type SessionStatus
} from '@shared/types'
import { MISS_WINDOW_MS, TICK_MS, WAKE_DELAY_MS, owedRun, type Owed } from './cronScheduler'
import type { TidyResult } from '@core/worktree'
import { errorText } from '@core/errorText'
import { AGENT_NO_LONGER_SUPPORTED_NOTE, MAX_HISTORY } from './cronStore'
import { errorOn, lastWordsOn } from './whyItDidNotStart'

const CLOSE_CHECK_FAILS_IN_A_ROW_BEFORE_SAYING_SO = 3
const MAX_WORKTREE_NAME = 64
const STAMP_LEN = 12
export const RUNS_LEFT_WAITING_AT_MOST = 3
const WAIT_FOR_THE_MACHINE_SHORTER_THAN_THE_MISS_WINDOW_MS = 3 * 60 * 1000
const TICKS_THIS_FAR_APART_MEAN_THE_MAC_SLEPT_MS = 2 * TICK_MS
const EVEN_SLOWED_TICKS_ARE_CLOSER_THAN_MS = 5 * 60 * 1000
const A_CLOCK_CORRECTION_IS_SMALLER_THAN_MS = 5 * 60 * 1000

interface BeforeTheLaunch {
  timesCheckedUntil?: number
  enabled: boolean
  missedLine?: HistoryLine
}

const LAUNCH_PERMISSION: Record<CronPermission, LaunchPermission> = {
  same: 'default',
  acceptEdits: 'acceptEdits',
  skipAll: 'bypass'
}

function firstPromptOf(job: CronJob, backend: BackendId): string {
  const opensWithACommand = ['/', SKILL_PREFIX[backend]].some((p) => job.task.startsWith(p))
  if (opensWithACommand) return job.task
  const agent = agentManifest(backend)
  return [
    lastRunLine(job.history, backend),
    job.task,
    job.autoClose &&
      agent.flags.asksWhatTheOwnerMustDecideWhenItsTaskSaysTo &&
      askOnlyWhatTheOwnerMustDecide(agent.questionToolName)
  ]
    .filter(Boolean)
    .join('\n\n')
}

function withSuffix(base: string, suffix: string): string {
  const over = base.length + suffix.length - MAX_WORKTREE_NAME
  if (over <= 0) return `${base}${suffix}`
  const stamp = base.slice(base.length - STAMP_LEN)
  const slug = base
    .slice(0, base.length - STAMP_LEN)
    .slice(0, -over)
    .replace(/-+$/g, '')
  return `${slug || 'job'}${stamp}${suffix}`
}

// CC§3
export async function worktreeNameFor(
  job: CronJob,
  dueAt: number,
  taken: (name: string) => Promise<boolean>
): Promise<string> {
  const base = worktreeBase(job.name, dueAt)
  if (!(await taken(base))) return base
  for (let i = 2; i <= 99; i++) {
    const name = withSuffix(base, `-${i}`)
    if (!(await taken(name))) return name
  }
  return withSuffix(base, `-${randomBytes(2).toString('hex')}`)
}

export type LaunchResult =
  { ok: true; tabId: string } | { ok: false; refused?: LaunchNotice; why?: string }

export type RunTabExit = AgentExit & Partial<Pick<TabEnded, 'asleep'>>

interface KeptTab {
  jobId: string
  root: string
  worktree: string
  sessionId?: string
  left: LeftTab
  closedWhileRunning?: true
}

export interface RunLeftovers {
  folders: string[]
  branched: string[] | null
}

export interface LaunchRequest {
  jobId: string
  backend: BackendId
  cwd: string
  worktree?: string
  model?: string
  effort?: CronEffort
  permission: LaunchPermission
  firstPrompt: string
  name: string
  manual: boolean
}

type MaybeAsync<T> = T | Promise<T>

interface NoFolder {
  reason: 'folder-missing' | 'unreachable'
  note: string
}

type FolderLook = NoFolder | { reason?: undefined; git: boolean }

export type CarryOn = 'told' | 'undelivered' | 'outlived' | 'ran-on'

function whenSettled<T>(value: MaybeAsync<T>, then: (settled: T) => void): void {
  if (value instanceof Promise) void value.then(then)
  else then(value)
}

const UNKNOWN_TRUST_READS_AS = true

function orIfFailed<T>(ask: () => MaybeAsync<T>, fallback: T): MaybeAsync<T> {
  try {
    const value = ask()
    return value instanceof Promise ? value.catch(() => fallback) : value
  } catch {
    return fallback
  }
}

export interface RunnerDeps {
  now(): number
  bootTime: number
  store: {
    load(): { jobs: CronJob[]; notes: Record<string, string> }
    save(jobs: CronJob[]): void
  }
  dirExists(p: string): MaybeAsync<boolean>
  isPinned(p: string): boolean
  gitDirExists(root: string): MaybeAsync<boolean>
  worktreeNameTaken(root: string, name: string): Promise<boolean>
  listRunFolders(root: string, slug: string): MaybeAsync<string[]>
  runLeftovers(root: string): Promise<RunLeftovers>
  tidyRun(root: string, worktree: string, sessionId?: string): Promise<TidyResult>
  foldersInUse(leavingTabId?: string): Set<string>
  quitting(): boolean
  turnedOff(backend: BackendId): string | null
  noUsableAccount(backend: BackendId): string | null
  trusted(wsPath: string, backend: BackendId): MaybeAsync<boolean>
  ready(): boolean
  launch(req: LaunchRequest): LaunchResult | Promise<LaunchResult>
  screenSinceItsLaunch(tabId: string): MaybeAsync<string[] | undefined>
  killTab(tabId: string): void
  stillWorking(tabId: string): Promise<boolean>
  parkedWork(tabId: string): string[]
  whatIsLeft(tabId: string, root: string, worktree?: string): Promise<string[]>
  sessionsItStartedOpen(tabId: string): Promise<number>
  closeForGood(tabId: string, root: string, worktree?: string): Promise<void>
  tellToCarryOn(tabId: string): Promise<CarryOn>
  tellItDidNothing(tabId: string): Promise<boolean>
  turnUnderWay(tabId: string): boolean
  failedTurn?(tabId: string): string | undefined
  toast(text: string): void
  notice(notice: LaunchNotice): void
  notify(title: string, body: string): void
  inbox: InboxService
  push(state: CronState): void
  killed(tabId: string): void
  endpointAccountWithModelOf(tabId: string): string | undefined
  bindDeadlineMs: number
  closeRecheckMs: number
  setInterval: typeof setInterval
  clearInterval: typeof clearInterval
  setTimeout: typeof setTimeout
  clearTimeout: typeof clearTimeout
}

export { CRON_SAVE_MESSAGES }

function stripControl(s: string): string {
  return s.replace(/\p{Cc}/gu, '')
}

function scheduleErrors(s: unknown, now: number, saved?: Schedule): string[] {
  const errs: string[] = []
  const o = (s ?? {}) as Record<string, unknown>
  if (o.kind === 'once') {
    if (typeof o.date !== 'string' || parseDate(o.date) === null) errs.push(CRON_SAVE_MESSAGES.date)
    if (typeof o.at !== 'string' || parseHHMM(o.at) === null) errs.push(CRON_SAVE_MESSAGES.time)
    const once = s as { date: string; at: string }
    if (errs.length === 0 && onceNewlyInPast(once, now, saved)) errs.push(CRON_SAVE_MESSAGES.past)
    return errs
  }
  if (o.kind === 'daily') {
    if (!isValidSchedule(s)) errs.push(CRON_SAVE_MESSAGES.time)
    return errs
  }
  if (o.kind === 'weekly') {
    const days = o.days
    if (!Array.isArray(days) || days.length === 0) errs.push(CRON_SAVE_MESSAGES.days)
    if (typeof o.at !== 'string' || parseHHMM(o.at) === null) errs.push(CRON_SAVE_MESSAGES.time)
    if (errs.length === 0 && !isValidSchedule(s)) errs.push(CRON_SAVE_MESSAGES.days)
    return errs
  }
  if (isStepKind(o.kind)) {
    if (!isValidSchedule(s)) errs.push(CRON_SAVE_MESSAGES.every)
    return errs
  }
  errs.push(CRON_SAVE_MESSAGES.time)
  return errs
}

interface Clean {
  name: string
  task: string
  backend?: BackendId
  model?: string
  effort?: CronEffort
  permission: CronPermission
  autoClose?: true
}

function clean(input: CronSaveInput, savedBackend: string | undefined): Clean {
  const name = stripControl(String(input.name ?? '')).trim()
  const task = String(input.task ?? '')
    .replace(/\0/g, '')
    .trim()
  const permission = CRON_PERMISSIONS.includes(input.permission)
    ? input.permission
    : NEW_JOB_PERMISSION
  const model = typeof input.model === 'string' ? input.model.trim() : undefined
  const backend = cronBackend({ backend: input.backend ?? savedBackend })
  const effort = backend && isCronEffort(input.effort) ? input.effort : undefined
  return {
    name,
    task,
    ...(backend ? { backend } : {}),
    permission,
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(input.autoClose === true ? { autoClose: true } : {})
  }
}

function saveErrors(
  c: Clean,
  schedule: unknown,
  workspacePath: unknown,
  isPinned: (p: string) => boolean,
  now: number,
  saved?: Schedule
): string[] {
  const errs: string[] = []
  if (
    typeof workspacePath !== 'string' ||
    !isAbsoluteOnHost(workspacePath) ||
    !isPinned(workspacePath)
  ) {
    errs.push(CRON_SAVE_MESSAGES.workspace)
  }
  if (!c.name) errs.push(CRON_SAVE_MESSAGES.nameEmpty)
  else if (c.name.startsWith('-')) errs.push(CRON_SAVE_MESSAGES.nameDash)
  else if (!hasWordChar(c.name)) errs.push(CRON_SAVE_MESSAGES.nameNoWord)
  else if (c.name.length > 80) errs.push(CRON_SAVE_MESSAGES.nameLong)
  if (!c.task) errs.push(CRON_SAVE_MESSAGES.taskEmpty)
  else if (c.task.startsWith('-')) errs.push(CRON_SAVE_MESSAGES.taskDash)
  else if (c.task.length > 4096) errs.push(CRON_SAVE_MESSAGES.taskLong)
  errs.push(...scheduleErrors(schedule, now, saved))
  if (c.model !== undefined && !isValidModelName(c.model)) errs.push(CRON_SAVE_MESSAGES.model)
  if (!c.backend) errs.push(AGENT_NO_LONGER_SUPPORTED_NOTE)
  return errs
}

const MANUAL = { manual: true } as const

type RunFields = 'dueAt' | 'worktree' | 'manual' | 'sessionId' | 'note'

function lineOf(run: Pick<LiveRun, RunFields>): Pick<HistoryLine, RunFields> {
  return {
    dueAt: run.dueAt,
    ...(run.worktree ? { worktree: run.worktree } : {}),
    ...(run.manual ? MANUAL : {}),
    ...(run.sessionId ? { sessionId: run.sessionId } : {}),
    ...(run.note ? { note: run.note } : {})
  }
}

function lineForTheNextKoloft(run: LiveRun): HistoryLine {
  const line: HistoryLine = { ...lineOf(run), state: 'ended' }
  if (run.state === 'launching') return { ...line, startingInTab: run.tabId }
  if (!run.sessionId) return line
  return {
    ...line,
    liveState: run.state,
    ...(run.state === 'failed' && run.error ? { error: run.error } : {}),
    ...(run.letTheNextRunGo ? { letTheNextRunGo: true } : {}),
    ...(run.wasDone ? { wasDone: true } : {}),
    ...(run.closing === 'after-sessions-it-started'
      ? { sessionsItStartedOpen: run.sessionsItStartedOpen }
      : {})
  }
}

function addLine(history: HistoryLine[], line: HistoryLine, belowNewerRuns = false): void {
  const older = belowNewerRuns ? history.findIndex((h) => h.dueAt < line.dueAt) : 0
  const at = Math.min(older < 0 ? history.length : older, MAX_HISTORY - 1)
  history.splice(at, 0, line)
  if (history.length > MAX_HISTORY) history.length = MAX_HISTORY
}

function secondsOrMinutes(ms: number): string {
  const minutes = ms / 60_000
  return minutes < 2 ? `${Math.round(ms / 1000)} seconds` : `${Math.round(minutes)} minutes`
}

function headlines(left: string[]): string {
  return left.map((l) => l.split('\n')[0].replace(/:$/, '')).join('; ')
}

function noteFolder(line: HistoryLine, { removed, kept }: TidyResult): boolean {
  const before = `${line.removed}|${line.kept}`
  const reason = headlines(kept)
  if (removed) {
    line.removed = true
    delete line.kept
  } else if (reason) {
    line.kept = reason
    delete line.removed
  } else {
    delete line.kept
  }
  return `${line.removed}|${line.kept}` !== before
}

function runFolder(root: string, name: string): string {
  return `${worktreeHomeOf(root)}/${name}`
}

function formatHHMM(ts: number): string {
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function linkTo(opens: SettingToOpen): InboxLink {
  return {
    label: openerLabel(opens),
    to:
      opens.at === 'accounts'
        ? { type: 'settings', pane: 'accounts' }
        : { type: 'model-setting', setting: opens }
  }
}

function jobWhere(workspacePath: string): Record<string, string> {
  const machine = parseRemoteKey(workspacePath)?.host
  return {
    workspace: scopeName(workspacePath),
    ...(machine ? { machine } : {})
  }
}

export class CronRunner {
  private readonly d: RunnerDeps
  private readonly inboxHandle: InboxSourceHandle
  private jobs: CronJob[]
  private notes: Record<string, string>
  private folders: Record<string, number> = {}
  private foldersRound = 0
  private live = new Map<string, LiveRun>()
  private liveRunsSaved = '[]'
  private runEpoch = new Map<string, number>()
  private jobEpoch = new Map<string, number>()
  private cardCounts = new Map<string, number>()
  private lastNotedKept = new Map<string, string>()
  private awaitingCloseCheck = new Set<string>()
  private firstTurn = new Map<string, 'under-way' | 'its-end-is-awaited' | 'did-nothing'>()
  private latestCloseCheck = new WeakMap<LiveRun, symbol>()
  private closeChecksFailedInARow = new Map<string, number>()
  private saidCouldNotCheck = new Map<string, string>()
  private killedRuns = new Map<string, string>()
  private kept = new Map<string, KeptTab>()
  private windowShowsTabs = false
  private inFlight = new Set<string>()
  private launching = new Set<string>()
  private reopening = new Set<string>()
  private cutOffByTheRestart = new Map<string, { itsTurnEndedSince: boolean }>()
  private lookingAtFolder = new Set<string>()
  private awaySince = new Map<string, number>()
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  private timer: ReturnType<typeof setInterval> | null = null
  private resumeAt = 0
  private lastTickAt = 0
  private lastTickCameLate = false
  private aLateRunStartedThisTick = false
  private asBeforeTheLaunch = new Map<string, BeforeTheLaunch>()

  constructor(deps: RunnerDeps) {
    this.d = deps
    this.inboxHandle = deps.inbox.register({
      id: 'scheduled-tasks',
      name: 'Scheduled tasks'
    })
    const loaded = deps.store.load()
    this.jobs = loaded.jobs
    this.notes = loaded.notes
    this.refreshFolders()
  }

  start(): void {
    this.seedTimesChecked()
    this.lastTickAt = this.d.now()
    const t = this.d.setInterval(() => this.onTick(), TICK_MS)
    ;(t as unknown as { unref?: () => void }).unref?.()
    this.timer = t
  }

  private seedTimesChecked(): void {
    const unseeded = this.jobs.filter((job) => job.enabled && job.timesCheckedUntil === undefined)
    for (const job of unseeded) {
      const timesInHistory = job.history.map((line) => line.until ?? line.dueAt)
      this.countFrom(job, Math.max(this.d.bootTime - MISS_WINDOW_MS, ...timesInHistory))
    }
    this.pullBackMarksFarAhead()
    if (unseeded.length > 0) this.saveJobs()
  }

  private pullBackMarksFarAhead(): void {
    const now = this.d.now()
    for (const job of this.jobs) {
      const ahead = (job.timesCheckedUntil ?? now) - now
      if (ahead > A_CLOCK_CORRECTION_IS_SMALLER_THAN_MS) job.timesCheckedUntil = now
    }
  }

  stop(): void {
    if (this.timer !== null) this.d.clearInterval(this.timer)
    this.timer = null
    this.clearTimers()
  }

  private clearTimers(): void {
    for (const t of this.timers.values()) this.d.clearTimeout(t)
    this.timers.clear()
  }

  onResume(): void {
    this.resumeAt = this.d.now()
  }

  private onTick(): void {
    const now = this.d.now()
    const justWoke = this.justWoke()
    this.lastTickCameLate = this.isFarFromTheLastTick()
    this.lastTickAt = now
    this.aLateRunStartedThisTick = false
    if (justWoke) return this.startWaitsOver()
    if (!this.mayStartRuns()) return
    this.pullBackMarksFarAhead()
    for (const job of this.jobs) void this.startIfOwed(job)
  }

  private isFarFromTheLastTick(): boolean {
    return this.sinceTheLastTick() > TICKS_THIS_FAR_APART_MEAN_THE_MAC_SLEPT_MS
  }

  private sinceTheLastTick(): number {
    return this.d.now() - this.lastTickAt
  }

  // PLATFORM§3
  private justWoke(): boolean {
    const everyTickIsSlow =
      this.lastTickCameLate && this.sinceTheLastTick() < EVEN_SLOWED_TICKS_ARE_CLOSER_THAN_MS
    return this.isFarFromTheLastTick() && !everyTickIsSlow
  }

  private startWaitsOver(): void {
    this.resumeAt = this.d.now()
    this.awaySince.clear()
    for (const run of this.live.values())
      if (run.state === 'launching') this.armBindDeadline(run.tabId)
  }

  // PLATFORM§3
  private mayStartRuns(): boolean {
    const sinceTheWake = this.d.now() - this.resumeAt
    const wokeLately = this.justWoke() || (sinceTheWake >= 0 && sinceTheWake < WAKE_DELAY_MS)
    return !wokeLately && !this.d.quitting() && this.d.ready()
  }

  private async startIfOwed(job: CronJob): Promise<void> {
    if (this.lookingAtFolder.has(job.id) || !this.owedNow(job)) return
    this.lookingAtFolder.add(job.id)
    const folder = await this.lookAtFolder(job)
    this.lookingAtFolder.delete(job.id)
    if (folder.reason !== 'unreachable') this.awaySince.delete(job.id)
    if (!this.mayStartRuns() || this.byId(job.id) !== job) return
    const owed = this.owedNow(job)
    if (!owed) return
    if (folder.reason === 'unreachable' && this.stillWaitsForTheMachine(job)) return
    if (owed.late && !this.heldByItsOpenRuns(job.id)) {
      if (this.aLateRunStartedThisTick) return
      this.aLateRunStartedThisTick = true
    }
    this.settle(job, owed)
    let started = false
    try {
      if (owed.dueAt !== undefined) started = (await this.runDue(job, owed.dueAt, false, folder)).ok
    } finally {
      const theQuitCutItOff = this.d.quitting() && !started
      if (!theQuitCutItOff) this.asBeforeTheLaunch.delete(job.id)
      this.saveJobs()
    }
  }

  private owedNow(job: CronJob): Owed | null {
    if (this.launching.has(job.id)) return null
    if (job.schedule.kind === 'after' && this.waitsForARunToEnd(job)) return null
    return owedRun(job, this.d.now())
  }

  private waitsForARunToEnd(job: CronJob): boolean {
    const skipped = this.skipLineForTheRunsStillWaitingNow(job)
    return !!this.openRun(job.id) || (!!skipped && !skipped.manual)
  }

  private openRun(jobId: string): LiveRun | HistoryLine | undefined {
    return this.liveRunOf(jobId) ?? this.runComingBack(jobId)
  }

  private runsStillWaiting(jobId: string): LiveRun[] {
    return [...this.live.values()].filter(
      (r) => r.jobId === jobId && r.closing === 'after-parked-work'
    )
  }

  private skipLineForTheRunsStillWaitingNow(job: CronJob): HistoryLine | undefined {
    const waitingRuns = this.runsStillWaiting(job.id)
    const newest = job.history[0]
    const isForThem =
      waitingRuns.length >= RUNS_LEFT_WAITING_AT_MOST &&
      newest?.state === 'skipped' &&
      newest.runsStillWaiting &&
      waitingRuns.every((r) => newest.dueAt >= r.dueAt)
    return isForThem ? newest : undefined
  }

  private heldByItsOpenRuns(jobId: string): boolean {
    return !!this.openRun(jobId) || this.runsStillWaiting(jobId).length >= RUNS_LEFT_WAITING_AT_MOST
  }

  private async lookAtFolder({ workspacePath }: CronJob): Promise<FolderLook> {
    const remote = parseRemoteKey(workspacePath)
    try {
      if (!(await this.d.dirExists(workspacePath))) {
        const folder = remote ? `${remote.path} on ${remote.host}` : workspacePath
        return { reason: 'folder-missing', note: `the folder is missing: ${folder}` }
      }
      return { git: await this.d.gitDirExists(workspacePath) }
    } catch (error) {
      const why = errorText(error)
      const said = why === CONNECTION_FULL_NOTICE ? '' : ' cannot be reached'
      return { reason: 'unreachable', note: `${remote?.host}${said}: ${why}` }
    }
  }

  private stillWaitsForTheMachine(job: CronJob): boolean {
    const now = this.d.now()
    const since = Math.min(this.awaySince.get(job.id) ?? now, now)
    this.awaySince.set(job.id, since)
    return now - since < WAIT_FOR_THE_MACHINE_SHORTER_THAN_THE_MISS_WINDOW_MS
  }

  private settle(job: CronJob, { missed }: Owed): void {
    this.awaySince.delete(job.id)
    if (job.schedule.kind === 'after') return
    const { timesCheckedUntil, enabled } = job
    const missedLine: HistoryLine | undefined = missed.length
      ? {
          dueAt: missed[0],
          state: 'missed',
          ...(missed.length > 1 ? { count: missed.length, until: missed[missed.length - 1] } : {})
        }
      : undefined
    this.asBeforeTheLaunch.set(job.id, { timesCheckedUntil, enabled, missedLine })
    job.timesCheckedUntil = this.d.now()
    if (job.schedule.kind === 'once') job.enabled = false
    if (missedLine) addLine(job.history, missedLine)
    this.push()
  }

  private noteTimesNotRun(job: CronJob): void {
    const now = this.d.now()
    const owed = owedRun(job, now)
    if (!owed) return
    const { dueAt, missed } = owed
    const passedJustNow = dueAt !== undefined && dueAt !== now ? [dueAt] : []
    this.settle(job, { ...owed, missed: [...missed, ...passedJustNow] })
  }

  private dropRun(run: LiveRun): void {
    this.live.delete(run.tabId)
    this.runEpoch.delete(run.tabId)
    this.lastNotedKept.delete(run.tabId)
    this.awaitingCloseCheck.delete(run.tabId)
    this.firstTurn.delete(run.tabId)
    this.closeChecksFailedInARow.delete(run.tabId)
    this.saidCouldNotCheck.delete(run.tabId)
    this.cutOffByTheRestart.delete(run.tabId)
    if (holdsTheNextRun(run)) this.restartWait(run.jobId)
  }

  private restartWait(jobId: string): void {
    this.awaySince.delete(jobId)
    const job = this.byId(jobId)
    if (job?.schedule.kind === 'after') job.waitFrom = this.d.now()
  }

  onRendererTeardown(ptyAlive: (tabId: string) => boolean): void {
    this.windowShowsTabs = false
    for (const [tabId, kept] of [...this.kept]) if (!ptyAlive(tabId)) this.letGo(tabId, kept)
  }

  onRendererReady(): void {
    this.windowShowsTabs = true
  }

  private epochOf(jobId: string): number {
    return this.jobEpoch.get(jobId) ?? 0
  }

  private bumpEpoch(jobId: string): void {
    this.jobEpoch.set(jobId, this.epochOf(jobId) + 1)
  }

  private isCurrentRun(job: CronJob, epoch: number): boolean {
    return this.byId(job.id) === job && this.epochOf(job.id) === epoch
  }

  private async runDue(
    job: CronJob,
    dueAt: number,
    manual: boolean,
    alreadyLooked?: FolderLook
  ): Promise<CronRunNowResult> {
    if (this.launching.has(job.id)) return { ok: false, reason: 'skipped' }
    this.launching.add(job.id)
    const epoch = this.epochOf(job.id)
    const mark = manual ? MANUAL : {}
    try {
      if (this.skippedForOpenRun(job, dueAt, manual)) return { ok: false, reason: 'skipped' }

      const folder = alreadyLooked ?? (await this.lookAtFolder(job))
      if (folder.reason) {
        const { reason, note } = folder
        if (!this.isCurrentRun(job, epoch)) return { ok: false, reason: 'skipped' }
        this.refuse(job, dueAt, manual, note, undefined, epoch)
        return { ok: false, reason, why: note }
      }

      const backend = cronBackend(job)
      if (!backend) {
        this.refuse(job, dueAt, manual, AGENT_NO_LONGER_SUPPORTED_NOTE, undefined, epoch)
        return { ok: false, reason: 'turned-off', why: AGENT_NO_LONGER_SUPPORTED_NOTE }
      }
      const turnedOff = this.d.turnedOff(backend)
      if (turnedOff) {
        this.refuse(job, dueAt, manual, turnedOff, undefined, epoch)
        return { ok: false, reason: 'turned-off', why: turnedOff }
      }
      const noAccount = this.d.noUsableAccount(backend)
      if (noAccount) {
        this.refuse(job, dueAt, manual, noAccount, { at: 'accounts' }, epoch)
        return { ok: false, reason: 'no-account', why: noAccount }
      }

      if (!this.d.ready()) return { ok: false, reason: 'not-ready' }

      const worktree = folder.git
        ? await worktreeNameFor(job, dueAt, (n) => this.taken(job.workspacePath, n))
        : undefined
      if (!this.isCurrentRun(job, epoch) || this.d.quitting())
        return { ok: false, reason: 'skipped' }
      if (this.skippedForOpenRun(job, dueAt, manual)) return { ok: false, reason: 'skipped' }

      const res = await this.d.launch({
        jobId: job.id,
        backend,
        cwd: job.workspacePath,
        worktree,
        model: job.model,
        effort: job.effort,
        permission: LAUNCH_PERMISSION[job.permission],
        firstPrompt: firstPromptOf(job, backend),
        name: job.name,
        manual
      })
      if (!res.ok) {
        const label = BACKEND_LABEL[backend]
        const error = res.why && errorOn(res.why.split('\n'))
        const note = error
          ? `${label} did not start: ${error}`
          : `${label} exited before it started`
        const failed = { ok: false, reason: 'failed', why: error || note } as const
        if (!this.isCurrentRun(job, epoch) || this.d.quitting()) return failed
        if (res.refused) {
          this.refuse(job, dueAt, manual, res.refused.text, res.refused.opens, epoch)
          return { ok: false, reason: 'model', why: res.refused.text }
        }
        this.fail(job, dueAt, manual, note, undefined, epoch)
        return failed
      }
      const run: LiveRun = {
        jobId: job.id,
        tabId: res.tabId,
        state: 'launching',
        startedAt: this.d.now(),
        dueAt,
        ...(worktree ? { worktree } : {}),
        ...mark
      }
      this.live.set(res.tabId, run)
      this.firstTurn.set(res.tabId, 'under-way')
      this.runEpoch.set(res.tabId, epoch)
      this.launched(job, run)
      this.refreshFolders()
      this.push()
      return { ok: true }
    } finally {
      this.launching.delete(job.id)
    }
  }

  private skippedForOpenRun(job: CronJob, dueAt: number, manual: boolean): boolean {
    const open = this.openRun(job.id)
    if (!open) return this.skippedForRunsStillWaiting(job, dueAt, manual)
    const newest = job.history[0]
    if (newest && newest.state === 'skipped' && newest.dueAt > open.dueAt) {
      newest.count = (newest.count ?? 1) + 1
      newest.until = dueAt
      if (manual) newest.manual = true
      this.saveJobs()
      this.push()
      if (manual) this.d.toast(`⏰ ${job.name} skipped: the last run is still open`)
    } else {
      this.writeHistory(job, { dueAt, state: 'skipped', count: 1, ...(manual ? MANUAL : {}) })
      this.d.toast(`⏰ ${job.name} skipped: the last run is still open`)
    }
    return true
  }

  private skippedForRunsStillWaiting(job: CronJob, dueAt: number, manual: boolean): boolean {
    const waiting = this.runsStillWaiting(job.id).length
    if (waiting < RUNS_LEFT_WAITING_AT_MOST) return false
    const line = this.skipLineForTheRunsStillWaitingNow(job)
    if (line) {
      line.count = (line.count ?? 1) + 1
      line.until = dueAt
      line.runsStillWaiting = waiting
      if (!manual) delete line.manual
      this.saveJobs()
      this.push()
      if (!manual) return true
    } else {
      this.writeHistory(job, {
        dueAt,
        state: 'skipped',
        count: 1,
        runsStillWaiting: waiting,
        ...(manual ? MANUAL : {})
      })
    }
    const why = runsStillWaitingOnWorkTheyLeft(waiting)
    this.d.toast(`⏰ ${job.name} skipped: ${why}`)
    this.d.notify(job.name, `Skipped — ${why}`)
    return true
  }

  private async taken(root: string, name: string): Promise<boolean> {
    if (await this.d.worktreeNameTaken(root, name)) return true
    return this.jobs.some(
      (j) => j.workspacePath === root && j.history.some((h) => h.worktree === name)
    )
  }

  private fail(
    job: CronJob,
    dueAt: number,
    manual: boolean,
    note: string,
    opens?: SettingToOpen,
    epoch = this.epochOf(job.id)
  ): void {
    this.restartWait(job.id)
    this.writeHistory(job, { dueAt, state: 'failed', note, ...(manual ? MANUAL : {}) })
    const text = `⏰ ${job.name} could not start: ${note}`
    if (manual && opens) this.d.notice({ text, opens })
    else this.d.toast(text)
    if (!manual && this.isCurrentRun(job, epoch)) this.postFailedCard(job, dueAt, note, opens)
  }

  private refuse(
    job: CronJob,
    dueAt: number,
    manual: boolean,
    note: string,
    opens: SettingToOpen | undefined,
    epoch: number
  ): void {
    const same = manual ? undefined : this.sameRefusalAsTheNewestLine(job, note)
    if (!same) return this.fail(job, dueAt, manual, note, opens, epoch)
    this.restartWait(job.id)
    same.count = (same.count ?? 1) + 1
    same.until = dueAt
    this.saveJobs()
    this.push()
    if (this.isCurrentRun(job, epoch)) this.postFailedCard(job, dueAt, note, opens)
  }

  private sameRefusalAsTheNewestLine(job: CronJob, note: string): HistoryLine | undefined {
    const newest = job.history[0]
    if (newest?.state !== 'failed' || newest.note !== note || newest.manual) return undefined
    const ranSince = [...this.live.values()].some(
      (r) => r.jobId === job.id && r.dueAt > newest.dueAt
    )
    const cardFrom = this.openFailedCard(job.id)?.firstDueAt
    const itsCardIsOpen = cardFrom !== undefined && cardFrom <= newest.dueAt
    return ranSince || !itsCardIsOpen ? undefined : newest
  }

  private openFailedCard(jobId: string): { key: string; firstDueAt?: number } | undefined {
    const prefix = `failed:${jobId}:`
    const open = this.inboxHandle.list({ state: 'needs-you' }).find((c) => c.key.startsWith(prefix))
    if (!open) return undefined
    const parsed = Number(open.key.slice(prefix.length))
    return { key: open.key, ...(Number.isFinite(parsed) ? { firstDueAt: parsed } : {}) }
  }

  private postFailedCard(job: CronJob, dueAt: number, note: string, opens?: SettingToOpen): void {
    const open = this.openFailedCard(job.id)
    const firstDueAt = open?.firstDueAt ?? dueAt
    if (open && dueAt < firstDueAt) return
    const key = open ? open.key : `failed:${job.id}:${dueAt}`
    let sum = 0
    for (const line of job.history) {
      if (line.state !== 'failed' || line.dueAt < firstDueAt || line.manual) continue
      sum += line.count ?? 1
    }
    const prev = open ? (this.cardCounts.get(key) ?? 0) : 0
    const count = Math.max(1, sum, prev + 1)
    this.cardCounts.set(key, count)
    this.inboxHandle.post({
      key,
      title: `Scheduled task “${job.name}” could not start`,
      level: 'high',
      happenedAt: dueAt,
      where: jobWhere(job.workspacePath),
      blocks: [
        {
          type: 'text',
          text: count >= 2 ? `Failed ${count} times in a row: ${note}.` : note
        }
      ],
      actions: [],
      links: opens ? [linkTo(opens)] : []
    })
  }

  private withdrawJobCards(jobId: string, reason: string): void {
    const failedPrefix = `failed:${jobId}:`
    const missedPrefixOfOlderKolofts = `missed:${jobId}:`
    for (const card of this.inboxHandle.list({ state: 'needs-you' })) {
      if (card.key.startsWith(failedPrefix) || card.key.startsWith(missedPrefixOfOlderKolofts)) {
        this.cardCounts.delete(card.key)
        this.inboxHandle.withdraw(card.key, reason)
      }
    }
  }

  private withdrawFailedCard(jobId: string, reason: string): void {
    const open = this.openFailedCard(jobId)
    if (!open) return
    this.cardCounts.delete(open.key)
    this.inboxHandle.withdraw(open.key, reason)
  }

  private armTimer(tabId: string, ms: number, then: () => void): void {
    this.clearTimer(tabId)
    const t = this.d.setTimeout(() => {
      this.timers.delete(tabId)
      then()
    }, ms)
    this.timers.set(tabId, t)
  }

  private clearTimer(tabId: string): void {
    const t = this.timers.get(tabId)
    if (t === undefined) return
    this.d.clearTimeout(t)
    this.timers.delete(tabId)
  }

  private launched(job: CronJob, run: LiveRun): void {
    this.d.toast(`⏰ ${job.name} started`)
    this.armBindDeadline(run.tabId)
  }

  private armBindDeadline(tabId: string): void {
    this.armTimer(tabId, this.d.bindDeadlineMs, () => this.onDeadline(tabId))
  }

  private onDeadline(tabId: string): void {
    const run = this.live.get(tabId)
    if (!run || run.state !== 'launching') return
    if (this.justWoke()) return this.armBindDeadline(tabId)
    whenSettled(this.screenOf(run), (screen) => {
      const startsAnew = this.timers.has(tabId)
      if (this.live.get(tabId) !== run || run.state !== 'launching' || startsAnew) return
      if (this.justWoke()) return this.armBindDeadline(tabId)
      this.giveUpOn(run, screen)
    })
  }

  private screenOf(run: LiveRun): MaybeAsync<string[] | undefined> {
    return orIfFailed(() => this.d.screenSinceItsLaunch(run.tabId), undefined)
  }

  private giveUpOn(run: LiveRun, screen: string[] | undefined): void {
    const { tabId } = run
    const epoch = this.epochOfRun(run)
    this.killRun(tabId)
    const job = this.byId(run.jobId)
    const backend = job && cronBackend(job)
    if (!job || !backend) {
      this.push()
      return
    }
    const label = BACKEND_LABEL[backend]
    const said = screen && lastWordsOn(screen)
    const itsScreen = said ? `; its screen said “${said}”` : ' and said nothing'
    const late = `${label} did not start within ${secondsOrMinutes(this.d.bindDeadlineMs)}`
    const what = `${late}${screen ? itsScreen : ''}`
    // CC§9 CODEX§14
    const trust = orIfFailed(
      () => this.d.trusted(job.workspacePath, backend),
      UNKNOWN_TRUST_READS_AS
    )
    this.writeFailedStart(run, job, epoch, what, trust, (trusted) => ({
      what,
      hint: trusted
        ? ''
        : ` — Koloft cannot see that ${label} trusts this folder; start one session here first`
    }))
  }

  private epochOfRun(run: LiveRun): number {
    return this.runEpoch.get(run.tabId) ?? this.epochOf(run.jobId)
  }

  private writeFailedStart<T>(
    run: LiveRun,
    job: CronJob,
    epoch: number,
    knownNow: string,
    answer: MaybeAsync<T>,
    say: (answer: T) => { what: string; hint?: string }
  ): void {
    const line: HistoryLine = { ...lineOf(run), state: 'failed', note: knownNow }
    this.writeHistory(job, line)
    whenSettled(answer, (settled) => {
      if (this.byId(job.id) !== job) return
      const { what, hint = '' } = say(settled)
      const note = `${what}${hint}`
      line.note = note
      this.saveJobs()
      this.push()
      this.d.toast(`⏰ ${job.name} could not start: ${what}`)
      if (!run.manual && this.isCurrentRun(job, epoch)) this.postFailedCard(job, run.dueAt, note)
    })
  }

  onBound(tabId: string, sessionId: string): void {
    const run = this.live.get(tabId)
    if (!run) return
    run.sessionId = sessionId
    const job = this.byId(run.jobId)
    if (job && ranOnceItWasDue(job, run)) job.leftTheList = true
    const endpoint = job?.model && this.d.endpointAccountWithModelOf(tabId)
    if (endpoint) run.note = `model set by the endpoint account ${endpoint}`
    // CC§1
    if (run.state === 'launching') {
      run.state = 'running'
      this.clearTimer(tabId)
      this.bumpEpoch(run.jobId)
      this.withdrawJobCards(run.jobId, 'Started')
    }
    this.push()
  }

  ranTheSession(sessionId: string): boolean {
    return (
      [...this.live.values()].some((run) => run.sessionId === sessionId) ||
      this.jobs.some((job) => job.history.some((h) => h.sessionId === sessionId))
    )
  }

  expectReopened(sessionIds: string[]): void {
    const ids = new Set(sessionIds)
    for (const job of this.jobs)
      for (const h of job.history)
        if (h.liveState && h.sessionId && ids.has(h.sessionId)) this.reopening.add(h.sessionId)
  }

  reopenedIn(sessionId: string, tabId: string | undefined, holds = sessionId): void {
    if (!this.reopening.delete(sessionId) || !tabId) return
    for (const job of this.jobs) {
      const i = job.history.findIndex((h) => h.liveState && h.sessionId === sessionId)
      if (i < 0) continue
      const [line] = job.history.splice(i, 1)
      const run: LiveRun = {
        ...lineOf(line),
        sessionId: holds,
        jobId: job.id,
        tabId,
        state: line.liveState ?? 'done',
        ...(line.liveState === 'failed' && line.error ? { error: line.error } : {}),
        startedAt: this.d.now(),
        ...(line.letTheNextRunGo ? { letTheNextRunGo: true } : {}),
        ...(line.wasDone ? { wasDone: true } : {}),
        ...(job.autoClose && line.sessionsItStartedOpen
          ? {
              closing: 'after-sessions-it-started',
              sessionsItStartedOpen: line.sessionsItStartedOpen
            }
          : {})
      }
      this.live.set(tabId, run)
      if (run.state === 'done') this.closeAtTheNextCheck(run, job)
      else if (run.state === 'running') this.tellToCarryOn(run)
      this.saveJobs()
      this.push()
      return
    }
  }

  startingTabIsBack(tabId: string): void {
    for (const job of this.jobs) {
      const i = job.history.findIndex((h) => h.startingInTab === tabId)
      if (i < 0) continue
      const [line] = job.history.splice(i, 1)
      const startedAt = this.d.now()
      this.live.set(tabId, { ...lineOf(line), jobId: job.id, tabId, state: 'launching', startedAt })
      this.firstTurn.set(tabId, 'under-way')
      this.armBindDeadline(tabId)
      return this.push()
    }
  }

  private closeAtTheNextCheck(run: LiveRun, job: CronJob): void {
    if (job.autoClose) run.closing ??= 'soon'
    this.checkAgainLater(run)
  }

  private tellToCarryOn(run: LiveRun): void {
    const { tabId } = run
    const back = { itsTurnEndedSince: false }
    this.cutOffByTheRestart.set(tabId, back)
    const tellingOver = (told: CarryOn): void => {
      const job = this.byId(run.jobId)
      if (!this.cutOffByTheRestart.delete(tabId) || this.live.get(tabId) !== run || !job) return
      if (this.d.turnUnderWay(tabId) && told !== 'undelivered') return
      const failed = this.d.failedTurn?.(tabId)
      if (failed !== undefined) {
        this.markRunFailed(run, failed)
        return
      }
      if (told === 'outlived' && !back.itsTurnEndedSince) return
      run.state = 'done'
      this.closeAtTheNextCheck(run, job)
      this.push()
    }
    void this.d.tellToCarryOn(tabId).then(tellingOver, () => tellingOver('undelivered'))
  }

  reopeningOver(reopenedLater: ReadonlySet<string> = new Set()): void {
    for (const id of this.reopening) if (!reopenedLater.has(id)) this.reopening.delete(id)
    if (!this.dropReopenMarks()) return
    this.saveJobs()
    this.push()
  }

  private dropReopenMarks(): boolean {
    let dropped = false
    for (const job of this.jobs)
      for (const h of job.history)
        if (h.liveState && !(h.sessionId && this.reopening.has(h.sessionId))) {
          delete h.liveState
          delete h.error
          delete h.letTheNextRunGo
          delete h.wasDone
          delete h.sessionsItStartedOpen
          dropped = true
        }
    return dropped
  }

  private runComingBack(jobId: string): HistoryLine | undefined {
    return this.byId(jobId)?.history.find(
      (h) => h.liveState && !h.letTheNextRunGo && h.sessionId && this.reopening.has(h.sessionId)
    )
  }

  onStatus(tabId: string, prev: SessionStatus | undefined, next: SessionStatus): void {
    const run = this.live.get(tabId)
    if (!run) return
    const itsTurnEnded = next === 'waiting' && (prev === 'working' || prev === 'approval')
    const back = this.cutOffByTheRestart.get(tabId)
    if (back) {
      if (itsTurnEnded) back.itsTurnEndedSince = true
      return
    }
    if (next === 'approval') this.firstTurn.delete(tabId)
    let changed = false
    if (itsTurnEnded && run.state === 'running') {
      const failed = this.d.failedTurn?.(tabId)
      if (failed !== undefined) {
        this.markRunFailed(run, failed)
        return
      }
      run.state = 'done'
      this.awaitingCloseCheck.add(tabId)
      changed = true
    } else if (next === 'working' && (run.state === 'done' || run.state === 'failed')) {
      if (run.state === 'done') run.wasDone = true
      run.state = 'running'
      delete run.error
      this.firstTurn.delete(tabId)
      this.awaitingCloseCheck.delete(tabId)
      this.closeChecksFailedInARow.delete(tabId)
      delete run.kept
      if (holdsTheNextRun(run)) this.stopClosing(run)
      this.clearTimer(tabId)
      changed = true
    }
    if (!changed) return
    if (run.state === 'done') void this.closeIfFinished(run)
    this.push()
  }

  onTurnEnded({ tabId, turn, endedAfterTheNextBegan }: TurnEnded): void {
    const run = this.live.get(tabId)
    if (!run || !this.firstTurn.has(tabId)) return
    if (turn.usedATool || turn.cutShort || endedAfterTheNextBegan) this.firstTurn.delete(tabId)
    else this.firstTurn.set(tabId, 'did-nothing')
    if (!this.isStillDone(run)) return
    this.clearTimer(tabId)
    void this.closeIfFinished(run)
  }

  onTurnFailed(tabId: string, error: string): void {
    const run = this.live.get(tabId)
    if (!run || this.cutOffByTheRestart.has(tabId)) return
    if (run.state === 'failed') {
      if (!run.error && error) {
        run.error = error
        this.push()
      }
      return
    }
    if (run.state !== 'running' && run.state !== 'done') return
    this.markRunFailed(run, error)
  }

  private markRunFailed(run: LiveRun, error: string): void {
    run.state = 'failed'
    if (error) run.error = error
    else delete run.error
    this.awaitingCloseCheck.delete(run.tabId)
    this.closeChecksFailedInARow.delete(run.tabId)
    delete run.kept
    this.stopClosing(run)
    this.clearTimer(run.tabId)
    const job = this.byId(run.jobId)
    if (job?.autoClose)
      this.d.toast(
        `⏰ ${job.name} stopped on an error and was not closed${error ? `: ${error}` : ''}`
      )
    this.push()
  }

  private killRun(tabId: string): void {
    const run = this.live.get(tabId)
    if (run) this.killedRuns.set(tabId, run.jobId)
    this.d.killTab(tabId)
    this.d.killed(tabId)
    if (run) this.dropRun(run)
    this.refreshFolders()
  }

  private async closeIfFinished(run: LiveRun): Promise<void> {
    const { tabId } = run
    const job = this.byId(run.jobId)
    if (!job?.autoClose || !this.isStillDone(run)) {
      if (run.closing) {
        this.stopClosing(run)
        this.push()
      }
      return
    }
    run.closing ??= 'soon'
    const firstTurn = this.firstTurn.get(tabId)
    if (firstTurn === 'under-way') {
      this.firstTurn.set(tabId, 'its-end-is-awaited')
      return this.checkAgainLater(run)
    }
    this.firstTurn.delete(tabId)
    if (firstTurn === 'did-nothing') {
      await this.d.tellItDidNothing(tabId).catch(() => false)
      if (this.isStillDone(run)) this.checkAgainLater(run)
      return
    }
    const thisCheck = Symbol()
    this.latestCloseCheck.set(run, thisCheck)
    let checkFailed: unknown
    const held = await this.whatHoldsItOpen(run, job).catch((error: unknown) => {
      checkFailed = error
      return null
    })
    const aLaterTurnIsCheckedInstead = this.latestCloseCheck.get(run) !== thisCheck
    if (aLaterTurnIsCheckedInstead || !this.isStillDone(run)) return
    if (!held) return this.couldNotCheck(run, job, checkFailed)
    if (this.saidItCouldNotCheck(tabId)) {
      delete run.kept
      this.push()
    }
    this.closeChecksFailedInARow.delete(tabId)
    this.saidCouldNotCheck.delete(tabId)
    this.awaitingCloseCheck.delete(tabId)
    const { busy, left, open, waitsOn } = held
    if (left.length === 0) this.lastNotedKept.delete(tabId)
    if (open > 0)
      return this.letTheNextRunGoWhile(
        run,
        job,
        { closing: 'after-sessions-it-started', sessionsItStartedOpen: open },
        sessionsItStartedStillOpen(open)
      )
    if (waitsOn)
      return this.letTheNextRunGoWhile(
        run,
        job,
        { closing: 'after-parked-work', waitsOn },
        stillWaitingOn(waitsOn)
      )
    if (!busy && left.length === 0) {
      this.dropRun(run)
      const folder = run.worktree && runFolder(job.workspacePath, run.worktree)
      if (folder) this.inFlight.add(folder)
      void this.d
        .closeForGood(tabId, job.workspacePath, run.worktree)
        .then(
          () => this.refreshFolders(),
          (error) => this.d.toast(`⏰ ${job.name} could not be closed: ${String(error)}`)
        )
        .finally(() => folder && this.inFlight.delete(folder))
      this.writeHistory(job, { ...lineOf(run), state: 'finished' }, !holdsTheNextRun(run))
      this.d.toast(`⏰ ${job.name} finished and closed`)
      return
    }
    const closing = busy ? 'after-background-work' : 'soon'
    if (run.closing !== closing) {
      this.stopClosing(run)
      run.closing = closing
      this.push()
    }
    if (left.length > 0) this.keepOpen(run, job, left)
    this.checkAgainLater(run)
  }

  private couldNotCheck(run: LiveRun, job: CronJob, error: unknown): void {
    const failed = (this.closeChecksFailedInARow.get(run.tabId) ?? 0) + 1
    this.closeChecksFailedInARow.set(run.tabId, failed)
    if (failed === CLOSE_CHECK_FAILS_IN_A_ROW_BEFORE_SAYING_SO) {
      const why = headlines([`could not check whether it can close — ${errorText(error)}`])
      this.awaitingCloseCheck.delete(run.tabId)
      if (run.closing === 'after-background-work') run.closing = 'soon'
      run.kept = why
      if (this.saidCouldNotCheck.get(run.tabId) !== why) this.sayNotClosed(job, why)
      this.saidCouldNotCheck.set(run.tabId, why)
      this.push()
    }
    this.checkAgainLater(run)
  }

  private saidItCouldNotCheck(tabId: string): boolean {
    return (
      (this.closeChecksFailedInARow.get(tabId) ?? 0) >= CLOSE_CHECK_FAILS_IN_A_ROW_BEFORE_SAYING_SO
    )
  }

  private sayNotClosed(job: CronJob, why: string): void {
    this.d.toast(`⏰ ${job.name} finished but was not closed: ${why}`)
    this.d.notify(job.name, `Finished, but not closed — ${why}`)
  }

  private checkAgainLater(run: LiveRun): void {
    this.armTimer(run.tabId, this.d.closeRecheckMs, () => void this.closeIfFinished(run))
  }

  private async whatHoldsItOpen(
    run: LiveRun,
    job: CronJob
  ): Promise<{ busy: boolean; left: string[]; open: number; waitsOn?: string }> {
    const nothing = { busy: false, left: [], open: 0 }
    if (run.letTheNextRunGo || this.d.parkedWork(run.tabId).length > 0) {
      const open = await this.d.sessionsItStartedOpen(run.tabId)
      if (open > 0) return { ...nothing, open }
    }
    const parked = this.d.parkedWork(run.tabId)
    if (parked.length > 0) {
      const more = parked.length - 1
      return { ...nothing, waitsOn: more ? `${parked[0]} and ${more} more` : parked[0] }
    }
    if (await this.d.stillWorking(run.tabId)) return { ...nothing, busy: true }
    const left = await this.d.whatIsLeft(run.tabId, job.workspacePath, run.worktree)
    if (left.length > 0 || run.letTheNextRunGo) return { ...nothing, left }
    return { ...nothing, open: await this.d.sessionsItStartedOpen(run.tabId) }
  }

  private stopClosing(run: LiveRun): void {
    delete run.closing
    delete run.sessionsItStartedOpen
    delete run.waitsOn
  }

  private letTheNextRunGoWhile(
    run: LiveRun,
    job: CronJob,
    hold: Pick<LiveRun, 'closing' | 'sessionsItStartedOpen' | 'waitsOn'>,
    why: string
  ): void {
    const entering = holdsTheNextRun(run)
    if (
      entering ||
      run.closing !== hold.closing ||
      run.sessionsItStartedOpen !== hold.sessionsItStartedOpen ||
      run.waitsOn !== hold.waitsOn
    ) {
      this.stopClosing(run)
      delete run.kept
      run.letTheNextRunGo = true
      Object.assign(run, hold)
      this.push()
    }
    if (entering) {
      this.restartWait(job.id)
      this.sayNotClosed(job, why)
    }
    this.checkAgainLater(run)
  }

  private isStillDone(run: LiveRun): boolean {
    return this.live.get(run.tabId) === run && run.state === 'done'
  }

  private keepOpen(run: LiveRun, job: CronJob, left: string[]): void {
    const kept = headlines(left)
    if (run.kept === kept) return
    run.kept = kept
    if (this.lastNotedKept.get(run.tabId) !== kept) {
      this.lastNotedKept.set(run.tabId, kept)
      this.sayNotClosed(job, kept)
    }
    this.push()
  }

  onPtyExit(tabId: string, left?: LeftTab, exit?: RunTabExit): void {
    const run = this.live.get(tabId)
    const quitting = this.d.quitting()
    const wasKept = this.kept.get(tabId)
    this.kept.delete(tabId)
    if (run && !quitting) this.closeOut(run, exit)
    const killedJobId = this.killedRuns.get(tabId)
    this.killedRuns.delete(tabId)
    const restartedInPlace = !!wasKept && !left
    const stays =
      !quitting &&
      this.windowShowsTabs &&
      !wasKept?.closedWhileRunning &&
      (!!exit?.unexpected || restartedInPlace)
    const hold = run && this.runStarted(run) ? this.folderOf(run) : wasKept
    if (hold && stays) this.kept.set(tabId, { ...hold, left: left ?? wasKept?.left ?? {} })
    else if (wasKept) return this.letGo(tabId, { ...wasKept, left: left ?? wasKept.left })
    if (left) this.onTabGone(left, [run?.jobId, killedJobId], tabId)
  }

  runStartedIn(tabId: string): boolean {
    const run = this.live.get(tabId)
    return !!run && this.runStarted(run)
  }

  holdsOpenRunThatClosesItself(tabId: string): boolean {
    const run = this.live.get(tabId)
    return !!run && this.runStarted(run) && !!this.byId(run.jobId)?.autoClose
  }

  whyNotClosed(tabId: string): string | undefined {
    const run = this.live.get(tabId)
    if (
      !run ||
      run.state !== 'done' ||
      this.awaitingCloseCheck.has(tabId) ||
      !this.byId(run.jobId)?.autoClose
    )
      return undefined
    if (run.closing === 'after-background-work') return undefined
    if (run.kept) return run.kept
    if (run.closing === 'after-sessions-it-started')
      return sessionsItStartedStillOpen(run.sessionsItStartedOpen ?? 1)
    if (run.closing === 'after-parked-work' && run.waitsOn) return stillWaitingOn(run.waitsOn)
    return undefined
  }

  private runStarted(run: LiveRun): boolean {
    return run.state === 'running' || run.state === 'done' || run.state === 'failed'
  }

  private folderOf(run: LiveRun): Omit<KeptTab, 'left'> | undefined {
    const job = this.byId(run.jobId)
    if (!job || !run.worktree) return undefined
    return {
      jobId: job.id,
      root: job.workspacePath,
      worktree: run.worktree,
      ...(run.sessionId ? { sessionId: run.sessionId } : {})
    }
  }

  tabClosed(tabId: string, ptyAlive: boolean): void {
    const kept = this.kept.get(tabId)
    if (!kept) return
    if (ptyAlive) kept.closedWhileRunning = true
    else this.letGo(tabId, kept)
  }

  private letGo(tabId: string, kept: KeptTab): void {
    this.kept.delete(tabId)
    if (this.d.quitting()) return
    const job = this.byId(kept.jobId)
    if (job?.history.some((h) => h.worktree === kept.worktree))
      return this.onTabGone(kept.left, [job.id], tabId)
    void this.tidyFolderNoLineNames(kept, tabId)
  }

  private async tidyFolderNoLineNames(kept: KeptTab, tabId: string): Promise<void> {
    const { root, worktree } = kept
    if (!this.mayTidy(root, worktree, this.d.foldersInUse(tabId))) return
    try {
      const result = await this.tidyOne(root, worktree, kept.sessionId)
      const left = headlines(result.kept)
      if (!result.removed && left) this.d.toast(`⏰ ${worktree}: folder kept: ${left}`)
    } catch (error) {
      this.d.toast(`⏰ ${worktree}: ${String(error)}`)
    } finally {
      this.refreshFolders()
    }
  }

  private mayTidy(root: string, name: string, busy: Set<string>): boolean {
    const folder = runFolder(root, name)
    const open = [...this.live.values()].some((r) => r.worktree === name)
    return !open && !this.holdsFolder(folder) && !this.inFlight.has(folder) && !busy.has(folder)
  }

  private async tidyOne(root: string, name: string, sessionId?: string): Promise<TidyResult> {
    const folder = runFolder(root, name)
    this.inFlight.add(folder)
    try {
      return await this.d.tidyRun(root, name, sessionId)
    } finally {
      this.inFlight.delete(folder)
    }
  }

  private holdsFolder(folder: string): boolean {
    return [...this.kept.values()].some((k) => runFolder(k.root, k.worktree) === folder)
  }

  private boundFolderOf(run: LiveRun): string | undefined {
    const held = run.sessionId ? this.folderOf(run) : undefined
    return held && runFolder(held.root, held.worktree)
  }

  tidiesFolder(folder: string): boolean {
    return (
      this.holdsFolder(folder) ||
      [...this.live.values()].some((run) => this.boundFolderOf(run) === folder) ||
      this.jobs.some((job) =>
        job.history.some(
          (h) =>
            !!h.worktree && !!h.sessionId && runFolder(job.workspacePath, h.worktree) === folder
        )
      )
    )
  }

  tabMoved(oldTabId: string, newTabId: string): void {
    const kept = this.kept.get(oldTabId)
    if (!kept) return
    this.kept.delete(oldTabId)
    this.kept.set(newTabId, kept)
  }

  private closeOut(run: LiveRun, exit: RunTabExit | undefined): void {
    const epoch = this.epochOfRun(run)
    this.clearTimer(run.tabId)
    this.dropRun(run)
    this.refreshFolders()
    const job = this.byId(run.jobId)
    const backend = job && cronBackend(job)
    if (!job || !backend) {
      this.push()
      return
    }
    const line = lineOf(run)
    if (run.state === 'launching') {
      const how = exit?.unexpected ? endedRowNote(exit) : 'exited'
      const was = exit?.unexpected && exit.signal ? 'was ' : ''
      const what = `${BACKEND_LABEL[backend]} ${was}${how} before it started`
      const screen = exit?.unexpected ? this.screenOf(run) : undefined
      this.writeFailedStart(run, job, epoch, what, screen, (lines) => {
        const error = lines && errorOn(lines)
        return { what: error ? `${what}: ${error}` : what }
      })
    } else if (exit?.unexpected) {
      const how = endedRowNote(exit)
      this.writeHistory(
        job,
        { ...line, state: 'quit', note: line.note ? `${how}; ${line.note}` : how },
        !holdsTheNextRun(run)
      )
    } else {
      const done = run.state === 'done' || (run.state === 'running' && run.wasDone)
      const slept = done ? 'slept' : 'slept-unfinished'
      const state = exit?.asleep ? slept : 'closed'
      this.writeHistory(job, { ...line, state }, !holdsTheNextRun(run))
    }
  }

  onTabGone(left: LeftTab, jobIds: (string | undefined)[] = [], leavingTabId?: string): void {
    if (this.d.quitting()) return
    const toSweep = new Set<CronJob>()
    for (const id of jobIds) {
      const job = id ? this.byId(id) : undefined
      if (job) toSweep.add(job)
    }
    const name = left.treeRoot?.split('/').pop() ?? ''
    for (const job of this.jobs) {
      if (left.treeRoot !== runFolder(job.workspacePath, name)) continue
      const line = job.history.find((h) => h.worktree === name)
      if (!line && !isRunFolderOf(slugOf(job.name), name)) continue
      if (line && left.sessionId && !line.sessionId) {
        line.sessionId = left.sessionId
        this.saveJobs()
        this.push()
      }
      toSweep.add(job)
    }
    this.sweepSoon([...toSweep], leavingTabId)
  }

  sweepLeftFolders(): void {
    this.sweepSoon(this.jobs)
  }

  private sweepSoon(jobs: CronJob[], leavingTabId?: string): void {
    if (!jobs.length) return
    const roots = [...new Set(jobs.map((job) => job.workspacePath))]
    const leftovers = new Map(roots.map((root) => [root, this.d.runLeftovers(root)]))
    void Promise.allSettled(
      jobs.map((job) => this.sweep(job, leftovers.get(job.workspacePath)!, leavingTabId))
    ).then((results) => {
      results.forEach((r, i) => {
        if (r.status === 'rejected') this.d.toast(`⏰ ${jobs[i].name}: ${String(r.reason)}`)
      })
      this.refreshFolders()
    })
  }

  private async sweep(
    job: CronJob,
    leftovers: Promise<RunLeftovers>,
    leavingTabId?: string
  ): Promise<void> {
    const root = job.workspacePath
    const remote = isRemoteKey(root)
    const slug = slugOf(job.name)
    const { folders, branched } = await leftovers
    const mayBeLeft = (h: HistoryLine, name: string): boolean =>
      !branched || !!h.kept || folders.includes(name) || branched.includes(name)
    const listed = remote ? [] : folders.filter((name) => isRunFolderOf(slug, name))
    const named = job.history.flatMap((h) =>
      h.worktree && (!remote || h.sessionId) && mayBeLeft(h, h.worktree) ? [h.worktree] : []
    )
    let busy = this.d.foldersInUse(leavingTabId)
    let unreachable: TidyResult | undefined
    let changed = false
    for (const name of new Set([...listed, ...named])) {
      if (!this.mayTidy(root, name, busy)) continue
      const line = job.history.find((h) => h.worktree === name)
      let result = unreachable
      if (!result) {
        result = await this.tidyOne(root, name, line?.sessionId)
        busy = this.d.foldersInUse(leavingTabId)
        if (result.unreachable) unreachable = result
      }
      if (line && noteFolder(line, result)) changed = true
    }
    if (changed) {
      this.saveJobs()
      this.push()
    }
  }

  quitSweep(): void {
    this.clearTimers()
    if (!this.dropReopenMarks() && this.live.size === 0) return
    for (const run of [...this.live.values()]) {
      this.dropRun(run)
      const job = this.byId(run.jobId)
      if (!job) continue
      addLine(job.history, lineForTheNextKoloft(run), !holdsTheNextRun(run))
    }
    this.saveJobs()
    this.push()
  }

  state(): CronState {
    this.refreshFolders()
    return this.buildState()
  }

  jobsAndLive(): Pick<CronState, 'jobs' | 'live'> {
    return { jobs: this.jobs, live: [...this.live.values()] }
  }

  save(input: CronSaveInput): CronSaveResult {
    const existing = input.id ? this.byId(input.id) : undefined
    const c = clean(input, existing?.backend)
    const errors = saveErrors(
      c,
      input.schedule,
      input.workspacePath,
      (p) => this.d.isPinned(p),
      this.d.now(),
      existing?.schedule
    )
    if (errors.length > 0) return { ok: false, errors }
    const schedule = input.schedule as Schedule
    const newOnceTime = schedule.kind === 'once' && !sameOnce(schedule, existing?.schedule)

    let job: CronJob
    if (existing) {
      const wasEnabled = existing.enabled
      delete existing.model
      delete existing.effort
      delete existing.autoClose
      delete existing.waitFrom
      if (schedule.kind !== 'once' || newOnceTime) delete existing.leftTheList
      Object.assign(existing, c, {
        workspacePath: input.workspacePath,
        schedule,
        enabled: input.enabled === true || newOnceTime
      })
      job = existing
      delete this.notes[job.id]
      if (wasEnabled && !job.enabled) {
        this.bumpEpoch(job.id)
        this.withdrawJobCards(job.id, 'Task turned off')
      } else {
        this.withdrawFailedCard(job.id, 'Task changed')
      }
    } else {
      job = {
        ...c,
        id: input.id ?? randomUUID(),
        workspacePath: input.workspacePath,
        schedule,
        enabled: input.enabled === true,
        createdAt: this.d.now(),
        history: []
      }
      this.jobs.push(job)
    }
    this.restartWait(job.id)
    this.countFromNow(job)
    this.saveJobs()
    this.refreshFolders()
    this.push()
    return { ok: true, job }
  }

  setEnabled(jobId: string, on: boolean): void {
    const job = this.byId(jobId)
    if (!job || (on && (oncePassed(job, new Date(this.d.now())) || !cronBackend(job)))) return
    job.enabled = on
    if (on) this.restartWait(jobId)
    this.countFromNow(job)
    if (!on) {
      this.bumpEpoch(jobId)
      this.withdrawJobCards(jobId, 'Task turned off')
    }
    this.saveJobs()
    this.push()
  }

  delete(jobId: string): void {
    const i = this.jobs.findIndex((j) => j.id === jobId)
    if (i < 0) return
    this.jobs.splice(i, 1)
    this.forget(jobId)
    this.bumpEpoch(jobId)
    this.withdrawJobCards(jobId, 'Task deleted')
    this.saveJobs()
    this.refreshFolders()
    this.push()
  }

  async runNow(jobId: string): Promise<CronRunNowResult> {
    const job = this.byId(jobId)
    if (!job) return { ok: false, reason: 'unknown-job' }
    return this.runDue(job, this.d.now(), true)
  }

  jobCountFor(workspacePath: string): number {
    return this.jobs.filter((j) => j.workspacePath === workspacePath).length
  }

  removeWorkspace(path: string): void {
    const gone = this.jobs.filter((j) => j.workspacePath === path)
    if (gone.length === 0) return
    this.jobs = this.jobs.filter((j) => j.workspacePath !== path)
    for (const j of gone) {
      this.forget(j.id)
      this.bumpEpoch(j.id)
      this.withdrawJobCards(j.id, 'Workspace removed')
    }
    this.saveJobs()
    this.refreshFolders()
    this.push()
  }

  moveWorkspace({ from, to }: MovedRow): void {
    const moving = this.jobs.filter((j) => j.workspacePath === from)
    if (moving.length === 0) return
    const runThereAlready = this.jobs
      .filter((j) => j.workspacePath === to && j.enabled)
      .map((j) => j.name)
    for (const job of moving) {
      job.workspacePath = to
      this.noteTimesNotRun(job)
      if (runThereAlready.includes(job.name)) job.enabled = false
      this.restartWait(job.id)
      this.countFromNow(job)
      this.withdrawFailedCard(job.id, 'Workspace moved')
    }
    this.saveJobs()
    this.refreshFolders()
    this.push()
  }

  private byId(id: string): CronJob | undefined {
    return this.jobs.find((j) => j.id === id)
  }

  private liveRunOf(jobId: string): LiveRun | undefined {
    return openRunOf([...this.live.values()], jobId)
  }

  private countFromNow(job: CronJob): void {
    this.countFrom(job, this.d.now())
    this.asBeforeTheLaunch.delete(job.id)
  }

  private countFrom(job: CronJob, since: number): void {
    const { schedule } = job
    const itsOnlyTimeIsAhead = schedule.kind === 'once' && onceAt(schedule).getTime() > this.d.now()
    job.timesCheckedUntil = itsOnlyTimeIsAhead ? 0 : since
  }

  private forget(jobId: string): void {
    delete this.notes[jobId]
    for (const run of this.live.values()) if (run.jobId === jobId) this.clearTimer(run.tabId)
  }

  private writeHistory(job: CronJob, line: HistoryLine, belowNewerRuns = false): void {
    addLine(job.history, line, belowNewerRuns)
    this.saveJobs()
    this.push()
  }

  private refreshFolders(): void {
    const round = ++this.foldersRound
    const next: Record<string, number> = {}
    const listed = this.jobs.filter((job) => !job.leftTheList)
    let pending = listed.length
    let counting = true
    const settled = (): void => {
      if (--pending > 0 || round !== this.foldersRound) return
      this.folders = next
      if (!counting) this.push()
    }
    for (const j of listed) {
      const isGit = orIfFailed<boolean | 'no-answer'>(
        () => this.d.gitDirExists(j.workspacePath),
        'no-answer'
      )
      whenSettled(isGit, (git) => {
        if (git === 'no-answer' && j.id in this.folders) next[j.id] = this.folders[j.id]
        if (git !== true) return settled()
        whenSettled(this.d.listRunFolders(j.workspacePath, slugOf(j.name)), (names) => {
          next[j.id] = names.length
          settled()
        })
      })
    }
    counting = false
    if (listed.length === 0) this.folders = next
  }

  private buildState(): CronState {
    return {
      ...this.jobsAndLive(),
      folders: this.folders,
      notes: this.notes
    }
  }

  private stillOwedWhileLaunching(job: CronJob): CronJob {
    const before = this.asBeforeTheLaunch.get(job.id)
    if (!before) return job
    const { missedLine, ...owed } = before
    return { ...job, ...owed, history: job.history.filter((line) => line !== missedLine) }
  }

  // ADR-0062
  private saveJobs(): void {
    const runs = [...this.live.values()]
    this.liveRunsSaved = JSON.stringify(runs.map(lineForTheNextKoloft))
    this.d.store.save(
      this.jobs.map((current) => {
        const job = this.stillOwedWhileLaunching(current)
        const live = runs.filter((run) => run.jobId === job.id)
        if (!live.length) return job
        const history = [...job.history]
        for (const run of live) addLine(history, lineForTheNextKoloft(run), !holdsTheNextRun(run))
        return { ...job, history }
      })
    )
  }

  private push(): void {
    const live = JSON.stringify([...this.live.values()].map(lineForTheNextKoloft))
    if (live !== this.liveRunsSaved) this.saveJobs()
    this.d.push(this.buildState())
  }
}
