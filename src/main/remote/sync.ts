import { mapAtMost } from '@core/mapAtMost'
import { sizesOfTheFilesIn } from './mirrorSizes'
import { within } from '@core/within'
import type { FolderSplitByWorkspace } from '@core/agent/mirrorFolders'
import { A_COPY_IS_STOPPED_AFTER_MS, problemOf, refusedByAFullMaster, type RunResult } from './ssh'
import {
  heartbeatCmd,
  hookBellCmd,
  HOOKS_CHANGED,
  parseHeartbeat,
  NO_FILES_THERE,
  type MirrorStamps,
  type RemoteGitInfo,
  type ShellReport
} from './install'
import { sessionIdOfTmux } from './launch'
import type { HeartbeatPiece } from '@core/agent/agentsMain'
import type { AgentId } from '@core/agent/registry'

// PLATFORM§34
const HOOK_FLAGS = ['-I', '--inplace', '--delete']
const FAST_INTERVAL_MS = 2000
const IDLE_TAB_INTERVAL_MS = 5000
const IDLE_INTERVAL_MS = 20_000
const GIT_INTERVAL_MS = 20_000
const LONGEST_RETRY_WHILE_OUT_OF_TOUCH_MS = 60_000
const STAY_FAST_AFTER_WORK_OR_INPUT_MS = 30_000
const ROUNDS_FROM_THE_BELL_AT_LEAST_APART_MS = 300
const A_WORKING_BELL_LIVES_AT_LEAST_MS = 10_000
const BELL_TRIED_AGAIN_AFTER_A_QUICK_END_MS = 60_000
const LONGEST_WAIT_FOR_A_FRESH_GIT_ANSWER_MS = 3000
const LONGEST_WAIT_FOR_A_FRESH_PULL_MS = 10_000
const EXTRA_PULLS_BESIDE_THE_TRANSCRIPTS_AND_HOOKS = 2
// PLATFORM§34
const RSYNC_CODES_THAT_STILL_COPIED_THE_OTHER_FILES = new Set([0, 23, 24])

const copiedAllItCould = (r: RunResult): boolean =>
  r.code !== null && RSYNC_CODES_THAT_STILL_COPIED_THE_OTHER_FILES.has(r.code)

const failedRun = (e: unknown): RunResult => ({ code: null, stdout: '', stderr: String(e) })

export interface ExtraPull {
  from: string
  to: string
  flags: string[]
  flagsForSessions?: (sessionIds: string[]) => string[]
  holdsUpNoRound?: boolean
}

export interface RemoteTarget {
  host: string
  byWorkspace: FolderSplitByWorkspace[]
  mirrorHookDir: string
  extraPulls?: ExtraPull[]
  paths: string[]
  hasTabs: boolean
  agentTabs: boolean
  busy: boolean
  shellTabs?: string[]
}

export interface RemoteSyncDeps {
  run(host: string, cmd: string): Promise<RunResult>
  rsync(
    host: string,
    remoteDir: string,
    localDir: string,
    extra: string[],
    timeoutMs: number
  ): Promise<RunResult>
  listen(host: string, cmd: string, onLine: (line: string) => void, onEnd: () => void): () => void
  targets(): RemoteTarget[]
  heartbeatPieces(): readonly HeartbeatPiece[]
  onChange(host: string): void
  onLeft?(host: string, sessionIds: string[]): void
  onHooksPulled?(host: string): void
  onBellSaid?(host: string, line: string): void
  onBellSilent?(host: string): void
  onConnected?(host: string): void
  onConnectedRound?(host: string): void
  onShells?(host: string, shells: ShellReport[]): void
  onHeartbeat?(
    host: string,
    saidByAgent: ReadonlyMap<AgentId, readonly string[]> | null,
    at: number
  ): void
}

interface HostState {
  alive: Set<string>
  git: Map<string, RemoteGitInfo>
  saidByAgent: Map<AgentId, string[]>
  gitAt: number
  waitingForGit: (() => void)[]
  connected: boolean
  failures: number
  problem?: string
  timer?: ReturnType<typeof setTimeout>
  dueAt: number
  fastUntil: number
  pulled: Record<string, string | undefined>
  pullRanOutOfTime: Set<string>
  pullsOneAtATime: boolean
  copyingBesideTheRounds?: Promise<void>
  running: boolean
  again: boolean
  waitingForNextPull: (() => void)[]
  roundEnded: boolean
  waitingForFirstRound: (() => void)[]
  stopBell?: () => void
  bellAfter: number
  rang: boolean
  endedAt: number
  lookedAt: number
  hookLinesPulledNowAreNewSince: number
}

interface Watch {
  count: number
  stamp?: string
  keepsStampAcrossUnwatch: boolean
  catchUpFrom?: string
  onChange: (stamp: string) => void
}

const UNWATCHED_BEFORE_ITS_FIRST_STAMP = '\0'

function letGo(waiting: (() => void)[]): void {
  for (const done of waiting) done()
}

function gitKey(git: Map<string, RemoteGitInfo>): string {
  return JSON.stringify([...git])
}

export class RemoteSync {
  private hosts = new Map<string, HostState>()
  private watches = new Map<string, Map<string, Watch>>()
  private stampsOfUnwatched = new Map<string, Map<string, string>>()
  private mirroredSizesBeforeThisRun = new Map<string, number>()
  private mirrorsSizedBeforeThisRun = new Set<string>()
  private mirrorsPulledThisRun = new Set<string>()
  private stopped = true

  constructor(private deps: RemoteSyncDeps) {}

  start(): void {
    if (!this.stopped) return
    this.stopped = false
    this.schedule(0)
  }

  stop(): void {
    this.stopped = true
    for (const [host, st] of this.hosts) {
      if (st.timer) clearTimeout(st.timer)
      this.silenceBell(host, st)
      this.roundOver(st)
      letGo(st.waitingForGit.splice(0))
    }
    this.hosts.clear()
  }

  alive(host: string): Set<string> {
    return this.hosts.get(host)?.alive ?? new Set()
  }

  gitInfo(host: string, path: string): RemoteGitInfo | undefined {
    return this.hosts.get(host)?.git.get(path)
  }

  heartbeatSaid(host: string, agent: AgentId): readonly string[] {
    return this.hosts.get(host)?.saidByAgent.get(agent) ?? []
  }

  connected(host: string): boolean {
    return this.hosts.get(host)?.connected ?? false
  }

  problem(host: string): string | undefined {
    return this.hosts.get(host)?.problem
  }

  watch(
    host: string,
    path: string,
    onChange: (stamp: string) => void,
    reportsWhatChangedWhileUnwatched = false
  ): void {
    let paths = this.watches.get(host)
    if (!paths) this.watches.set(host, (paths = new Map()))
    let w = paths.get(path)
    if (w) {
      w.count++
      w.keepsStampAcrossUnwatch ||= reportsWhatChangedWhileUnwatched
    } else {
      w = { count: 1, keepsStampAcrossUnwatch: reportsWhatChangedWhileUnwatched, onChange }
      paths.set(path, w)
    }
    if (!reportsWhatChangedWhileUnwatched) return
    const kept = this.stampsOfUnwatched.get(host)
    const stampWhenUnwatched = kept?.get(path)
    if (stampWhenUnwatched === undefined) return
    kept?.delete(path)
    w.catchUpFrom = stampWhenUnwatched
    this.askSoon(host)
  }

  unwatch(host: string, path: string): void {
    const paths = this.watches.get(host)
    const w = paths?.get(path)
    if (!paths || !w || --w.count > 0) return
    paths.delete(path)
    if (!w.keepsStampAcrossUnwatch) return
    let kept = this.stampsOfUnwatched.get(host)
    if (!kept) this.stampsOfUnwatched.set(host, (kept = new Map()))
    kept.set(path, w.catchUpFrom ?? w.stamp ?? UNWATCHED_BEFORE_ITS_FIRST_STAMP)
  }

  private askSoon(host: string): void {
    const st = this.hosts.get(host)
    if (this.stopped || !st || st.running || st.failures) return
    if (st.dueAt - Date.now() > FAST_INTERVAL_MS) this.next(host, st, 0)
  }

  unwatchAll(): void {
    this.watches.clear()
    this.stampsOfUnwatched.clear()
  }

  private noticeStamps(host: string, asked: string[], stamps: string[]): void {
    const paths = this.watches.get(host)
    asked.forEach((path, i) => {
      const w = paths?.get(path)
      const stamp = stamps[i]
      if (!w || stamp === undefined) return
      const before = w.catchUpFrom ?? w.stamp
      w.stamp = stamp
      w.catchUpFrom = undefined
      if (before !== undefined && before !== stamp) w.onChange(stamp)
    })
  }

  newInTheMirrorSince(host: string): number {
    return this.hosts.get(host)?.hookLinesPulledNowAreNewSince ?? 0
  }

  sizeInTheMirrorBeforeThisRun(file: string): number {
    return this.mirroredSizesBeforeThisRun.get(file) ?? 0
  }

  cameToTheMirrorThisRun(host: string, file: string): boolean {
    return this.mirrorsSizedBeforeThisRun.has(host) && !this.mirroredSizesBeforeThisRun.has(file)
  }

  mirrorPulledThisRun(host: string): boolean {
    return this.mirrorsPulledThisRun.has(host)
  }

  private noteTheMirrorAsThisRunFoundIt(host: string, mirror: string): void {
    if (this.mirrorsSizedBeforeThisRun.has(host)) return
    this.mirrorsSizedBeforeThisRun.add(host)
    for (const [file, size] of sizesOfTheFilesIn(mirror))
      this.mirroredSizesBeforeThisRun.set(file, size)
  }

  nextPullDone(host: string): Promise<void> {
    return new Promise((done) => this.state(host).waitingForNextPull.push(done))
  }

  async hooksPulledFromNowOn(host: string): Promise<boolean> {
    const st = this.hosts.get(host)
    if (this.stopped || !st) return false
    const from = Date.now()
    const pulled = this.nextPullDone(host)
    if (st.running) st.again = true
    else this.next(host, st, 0)
    await within(pulled, LONGEST_WAIT_FOR_A_FRESH_PULL_MS, host).catch(() => undefined)
    return st.lookedAt >= from
  }

  firstRoundDone(host: string): Promise<void> {
    const st = this.state(host)
    if (this.stopped || st.roundEnded) return Promise.resolve()
    if (!st.running && !st.timer) this.next(host, st, 0)
    return new Promise((done) => st.waitingForFirstRound.push(done))
  }

  private roundOver(st: HostState): void {
    st.roundEnded = true
    for (const done of st.waitingForFirstRound.splice(0)) done()
  }

  pokeNow(host: string): void {
    if (this.stopped) return
    const st = this.state(host)
    st.gitAt = 0
    st.failures = 0
    st.pulled = {}
    st.bellAfter = 0
    st.fastUntil = Date.now() + STAY_FAST_AFTER_WORK_OR_INPUT_MS
    if (st.running) {
      st.again = true
      return
    }
    this.next(host, st, 0)
  }

  gitNow(host: string): Promise<void> {
    const st = this.hosts.get(host)
    if (this.stopped || !st?.connected) return Promise.resolve()
    const answered = new Promise<void>((done) => st.waitingForGit.push(done))
    if (st.running) st.again = true
    else this.next(host, st, 0)
    return within(answered, LONGEST_WAIT_FOR_A_FRESH_GIT_ANSWER_MS, host).catch(() => undefined)
  }

  typedInto(host: string): void {
    const st = this.hosts.get(host)
    if (this.stopped || !st) return
    st.fastUntil = Date.now() + STAY_FAST_AFTER_WORK_OR_INPUT_MS
    if (st.running || st.failures || st.dueAt - Date.now() <= FAST_INTERVAL_MS) return
    this.next(host, st, 0)
  }

  private rung(host: string, st: HostState): void {
    if (this.stopped || this.hosts.get(host) !== st || st.failures) return
    if (st.running) {
      st.rang = true
      return
    }
    const delay = this.nextBellRoundIn(st)
    if (!st.timer || st.dueAt > Date.now() + delay) this.next(host, st, delay)
  }

  private nextBellRoundIn(st: HostState): number {
    return Math.max(0, st.endedAt + ROUNDS_FROM_THE_BELL_AT_LEAST_APART_MS - Date.now())
  }

  private startBell(host: string, st: HostState): void {
    if (st.stopBell || Date.now() < st.bellAfter) return
    const startedAt = Date.now()
    const stop = this.deps.listen(
      host,
      hookBellCmd(),
      (line) => {
        if (st.stopBell !== stop) return
        if (line === HOOKS_CHANGED) this.rung(host, st)
        else this.deps.onBellSaid?.(host, line)
      },
      () => {
        if (st.stopBell !== stop) return
        st.stopBell = undefined
        this.deps.onBellSilent?.(host)
        if (Date.now() - startedAt < A_WORKING_BELL_LIVES_AT_LEAST_MS)
          st.bellAfter = Date.now() + BELL_TRIED_AGAIN_AFTER_A_QUICK_END_MS
      }
    )
    st.stopBell = stop
  }

  private silenceBell(host: string, st: HostState): void {
    const stop = st.stopBell
    if (!stop) return
    st.stopBell = undefined
    stop()
    this.deps.onBellSilent?.(host)
  }

  private next(host: string, st: HostState, delay: number): void {
    if (st.timer) clearTimeout(st.timer)
    st.dueAt = Date.now() + delay
    st.timer = setTimeout(() => void this.round(host), delay)
    st.timer.unref?.()
  }

  private state(host: string): HostState {
    let st = this.hosts.get(host)
    if (!st)
      this.hosts.set(
        host,
        (st = {
          alive: new Set(),
          git: new Map(),
          saidByAgent: new Map(),
          gitAt: 0,
          waitingForGit: [],
          connected: false,
          failures: 0,
          dueAt: 0,
          fastUntil: 0,
          pulled: {},
          pullRanOutOfTime: new Set(),
          pullsOneAtATime: false,
          running: false,
          again: false,
          waitingForNextPull: [],
          roundEnded: false,
          waitingForFirstRound: [],
          bellAfter: 0,
          rang: false,
          endedAt: 0,
          lookedAt: 0,
          hookLinesPulledNowAreNewSince: 0
        })
      )
    return st
  }

  private schedule(delay: number): void {
    if (this.stopped) return
    const timer = setTimeout(() => {
      if (this.stopped) return
      const hosts = new Set(this.deps.targets().map((t) => t.host))
      for (const [host, st] of this.hosts) {
        if (hosts.has(host)) continue
        if (st.timer) clearTimeout(st.timer)
        this.silenceBell(host, st)
        this.roundOver(st)
        letGo(st.waitingForGit.splice(0))
        this.hosts.delete(host)
        this.stampsOfUnwatched.delete(host)
      }
      for (const host of hosts) {
        const st = this.state(host)
        if (!st.running && !st.timer) void this.round(host)
      }
      this.schedule(hosts.size ? FAST_INTERVAL_MS : IDLE_INTERVAL_MS)
    }, delay)
    timer.unref?.()
  }

  private async round(host: string): Promise<void> {
    const st = this.state(host)
    st.timer = undefined
    if (this.stopped || st.running) return
    const target = this.deps.targets().find((t) => t.host === host)
    if (!target) {
      letGo(st.waitingForGit.splice(0))
      return this.roundOver(st)
    }
    this.noteTheMirrorAsThisRunFoundIt(host, target.mirrorHookDir)
    st.running = true
    let copiesRanOutOfTime = false
    let heartbeatRanOutOfTime = false
    let copyAfterTheRound: (() => Promise<void>) | undefined
    const waiting = st.waitingForNextPull.splice(0)
    const gitWanted = st.waitingForGit.splice(0)
    try {
      const before = {
        connected: st.connected,
        problem: st.problem,
        alive: [...st.alive].sort().join(','),
        git: gitKey(st.git)
      }
      const askGit = gitWanted.length > 0 || Date.now() - st.gitAt >= GIT_INTERVAL_MS
      const watched = [...(this.watches.get(host)?.keys() ?? [])]
      const subfoldersNow = (folder: FolderSplitByWorkspace): string[] =>
        target.paths.map((p) => folder.subfolderOf(st.git.get(p)?.real ?? p))
      const extras = target.extraPulls ?? []
      const pieces = this.deps.heartbeatPieces()
      const askedAt = Date.now()
      const hb = await this.deps
        .run(
          host,
          heartbeatCmd(
            pieces,
            askGit ? target.paths : [],
            watched,
            target.byWorkspace.map((f) => ({ folder: f.from, subfolders: subfoldersNow(f) })),
            extras.map((e) => e.from),
            target.shellTabs
          )
        )
        .catch(failedRun)
      let mirrors: MirrorStamps = { byWorkspace: [], extras: [] }
      if (hb.code === 0) {
        st.connected = true
        st.failures = 0
        const parsed = parseHeartbeat(hb.stdout, pieces)
        mirrors = parsed.mirrors
        this.noticeStamps(host, watched, parsed.stamps)
        st.saidByAgent = parsed.saidByAgent
        this.deps.onShells?.(host, parsed.shells)
        this.deps.onHeartbeat?.(host, parsed.saidByAgent, askedAt)
        const prevAlive = st.alive
        st.alive = new Set(
          parsed.alive.map((n) => sessionIdOfTmux(n)).filter((id): id is string => !!id)
        )
        const left = [...prevAlive].filter((id) => !st.alive.has(id))
        if (left.length) this.deps.onLeft?.(host, left)
        if (askGit) {
          st.git = parsed.git
          st.gitAt = Date.now()
        }
      } else {
        this.deps.onHeartbeat?.(host, null, askedAt)
        st.connected = false
        st.failures++
        st.problem = problemOf(hb)
        heartbeatRanOutOfTime = hb.code === null
      }
      letGo(gitWanted.splice(0))
      if (st.connected) {
        const pull = async (
          which: string,
          stamp: string | undefined,
          remoteDir: string,
          localDir: string,
          flags: string[],
          flagsForSessions?: (sessionIds: string[]) => string[]
        ): Promise<RunResult | undefined> => {
          if (stamp === NO_FILES_THERE) return undefined
          if (stamp !== undefined && st.pulled[which] === stamp) return undefined
          const stopAt = Date.now() + A_COPY_IS_STOPPED_AFTER_MS
          const copy = (withFlags: string[]): Promise<RunResult> =>
            this.deps
              .rsync(host, remoteDir, localDir, withFlags, Math.max(1, stopAt - Date.now()))
              .catch(failedRun)
          // PLATFORM§34
          if (flagsForSessions && st.pullRanOutOfTime.has(which) && st.alive.size) {
            const ofOpenSessions = await copy(flagsForSessions([...st.alive]))
            if (!copiedAllItCould(ofOpenSessions)) return ofOpenSessions
          }
          const r = await copy(flags)
          st.pulled[which] = r.code === 0 ? stamp : undefined
          if (r.code === null) st.pullRanOutOfTime.add(which)
          else if (copiedAllItCould(r)) st.pullRanOutOfTime.delete(which)
          return r
        }
        if (st.pullsOneAtATime) await st.copyingBesideTheRounds
        const transcriptsPulled = target.byWorkspace.map((folder, i) => {
          const subfolders = subfoldersNow(folder)
          const stamp = mirrors.byWorkspace[i]
          return pull(
            `by workspace ${folder.from}`,
            stamp && `${subfolders.join(' ')} ${stamp}`,
            folder.from,
            folder.to,
            folder.flagsFor(subfolders),
            (sessionIds) => folder.flagsForSessions(subfolders, sessionIds)
          )
        })
        const stamped = extras.map((extra, i) => ({ extra, stamp: mirrors.extras[i] }))
        const pullExtras = (
          those: typeof stamped,
          atOnce: number
        ): Promise<(RunResult | undefined)[]> =>
          mapAtMost(those, atOnce, ({ extra, stamp }) =>
            pull(
              `extra ${extra.from}`,
              stamp,
              extra.from,
              extra.to,
              extra.flags,
              extra.flagsForSessions
            )
          )
        const ofTheRound = stamped.filter(({ extra }) => !extra.holdsUpNoRound)
        const besideTheRounds = stamped.filter(({ extra }) => extra.holdsUpNoRound)
        // PLATFORM§33 PLATFORM§34
        const extrasPulled = st.pullsOneAtATime
          ? undefined
          : pullExtras(ofTheRound, EXTRA_PULLS_BESIDE_THE_TRANSCRIPTS_AND_HOOKS)
        const noteAFullMaster = (results: (RunResult | undefined)[]): void => {
          if (results.some((r) => r && refusedByAFullMaster(r))) st.pullsOneAtATime = true
        }
        const copyTheRest = (): Promise<void> =>
          (st.copyingBesideTheRounds ??= pullExtras(besideTheRounds, 1)
            .then(noteAFullMaster)
            .finally(() => (st.copyingBesideTheRounds = undefined)))
        // PLATFORM§34
        if (st.pullsOneAtATime) copyAfterTheRound = copyTheRest
        else void copyTheRest()
        const transcripts: (RunResult | undefined)[] = []
        for (const pulled of transcriptsPulled) transcripts.push(await pulled)
        st.hookLinesPulledNowAreNewSince = st.lookedAt
        const hooks = await pull(
          'hooks',
          mirrors.hooks,
          '.koloft/hook-sessions',
          target.mirrorHookDir,
          HOOK_FLAGS
        )
        const extraResults = await (extrasPulled ?? pullExtras(ofTheRound, 1))
        const pulls = [...transcripts, hooks, ...extraResults]
        noteAFullMaster(pulls)
        const failed = pulls.find((r) => r && r.code !== 0)
        st.problem = failed && problemOf(failed)
        copiesRanOutOfTime = pulls.some((r) => r?.code === null)
        if (!hooks || copiedAllItCould(hooks)) {
          if (!hooks || hooks.code === 0) st.lookedAt = askedAt
          this.mirrorsPulledThisRun.add(host)
          this.deps.onHooksPulled?.(host)
        }
      }
      if (
        before.connected !== st.connected ||
        before.problem !== st.problem ||
        before.alive !== [...st.alive].sort().join(',') ||
        before.git !== gitKey(st.git)
      ) {
        this.deps.onChange(host)
      }
      if (!before.connected && st.connected) this.deps.onConnected?.(host)
      if (st.connected) this.deps.onConnectedRound?.(host)
      await copyAfterTheRound?.()
    } finally {
      st.running = false
      st.endedAt = Date.now()
      letGo(gitWanted)
      for (const done of waiting) done()
      this.roundOver(st)
      if (this.stopped) return
      const again = st.again
      const rang = st.rang && !st.failures
      st.again = false
      st.rang = false
      if (target.busy) st.fastUntil = Date.now() + STAY_FAST_AFTER_WORK_OR_INPUT_MS
      const fast = Date.now() < st.fastUntil
      if (st.connected && target.agentTabs && (fast || copiesRanOutOfTime)) this.startBell(host, st)
      else if (!heartbeatRanOutOfTime || !target.agentTabs) this.silenceBell(host, st)
      const steady = fast
        ? FAST_INTERVAL_MS
        : target.hasTabs
          ? IDLE_TAB_INTERVAL_MS
          : IDLE_INTERVAL_MS
      const backoff = st.failures
        ? Math.min(FAST_INTERVAL_MS * 2 ** (st.failures - 1), LONGEST_RETRY_WHILE_OUT_OF_TOUCH_MS)
        : 0
      this.next(host, st, again ? 0 : rang ? this.nextBellRoundIn(st) : Math.max(steady, backoff))
    }
  }
}

// PLATFORM§35
export function launchMode(opts: {
  alive: ReadonlySet<string>
  killed: ReadonlySet<string>
  sessionId: string
}): 'start' | 'attach' {
  return opts.alive.has(opts.sessionId) && !opts.killed.has(opts.sessionId) ? 'attach' : 'start'
}
