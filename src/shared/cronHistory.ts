import type { BackendId, CronJob, HistoryLine, LiveRun } from '@shared/types'
import { agentSessionId, identityOf } from '@shared/sessionBackend'
import { describeSchedule, describeWhen, localIso, nextRun, onceAt, stepMs } from '@shared/schedule'

export function oncePassed(job: CronJob, now: Date): boolean {
  return job.schedule.kind === 'once' && onceAt(job.schedule).getTime() <= now.getTime()
}

export function ranOnceItWasDue(
  { schedule }: Pick<CronJob, 'schedule'>,
  run: Pick<HistoryLine, 'dueAt' | 'sessionId'>
): boolean {
  return schedule.kind === 'once' && !!run.sessionId && run.dueAt >= onceAt(schedule).getTime()
}

export function afterDueAt(job: CronJob, s: Parameters<typeof stepMs>[0]): number {
  return (job.waitFrom ?? job.createdAt) + stepMs(s)
}

export function nextDue(job: CronJob, now: Date, live: LiveRun[]): Date | null {
  if (!job.enabled) return null
  const s = job.schedule
  if (s.kind !== 'after') return nextRun(s, now)
  if (openRunOf(live, job.id)) return null
  return new Date(Math.max(afterDueAt(job, s), now.getTime()))
}

export function nextWords(job: CronJob, now: Date, live: LiveRun[]): string {
  if (oncePassed(job, now)) return 'time passed'
  if (!job.enabled) return 'off'
  const next = nextDue(job, now, live)
  return next ? `next ${describeWhen(next, now)}` : 'waits for the open run to end'
}

export function whenLine(job: CronJob, now: Date, live: LiveRun[]): string {
  return `${describeSchedule(job.schedule)} · ${nextWords(job, now, live)}`
}

export function histText(h: HistoryLine): string {
  const base = histBase(h)
  return h.note ? `${base} — ${h.note}` : base
}

function histBase(h: HistoryLine): string {
  if (h.state === 'closed') return 'Closed by you'
  if (h.state === 'slept') return 'Done — went to sleep'
  if (h.state === 'slept-asking') return 'Asked you — went to sleep'
  if (h.state === 'quit') return 'Agent quit'
  if (h.state === 'finished') return 'Done — closed itself'
  if (h.state === 'ended') return 'Ended — Koloft quit'
  const n = h.count ?? 1
  if (h.state === 'failed') return n > 1 ? `Could not start ${n} times` : 'Could not start'
  if (h.state === 'missed') {
    return n > 1
      ? `Missed ${n} times — Koloft was closed or asleep`
      : 'Missed — Koloft was closed or asleep'
  }
  const why = h.runsStillWaiting
    ? runsStillWaitingOnWorkTheyLeft(h.runsStillWaiting)
    : 'the last run was still open'
  return n > 1 ? `Skipped ${n} times — ${why}` : `Skipped — ${why}`
}

export function runsStillWaitingOnWorkTheyLeft(n: number): string {
  return `${n} runs are still waiting on work they left`
}

export function histFolder(h: HistoryLine): string {
  if (h.removed) return 'folder removed'
  return h.kept ? `folder kept: ${h.kept}` : ''
}

function histSpan(h: HistoryLine, when: (ms: number) => string): string {
  const end = histEnd(h)
  return end === h.dueAt ? when(h.dueAt) : `${when(h.dueAt)} → ${when(end)}`
}

export function histWhen(h: HistoryLine, now: Date): string {
  return histSpan(h, (ms) => describeWhen(new Date(ms), now))
}

export function histIso(h: HistoryLine): string {
  return histSpan(h, localIso)
}

export function lastRunLine(history: HistoryLine[], backend: BackendId): string | null {
  const last = history.find((h) => h.sessionId && identityOf(h.sessionId)?.backendId === backend)
  return last?.sessionId
    ? `Last run of this task: ${localIso(last.dueAt)}, session ${agentSessionId(last.sessionId)}.`
    : null
}

// CC§38 AGY§37 CODEX§41
export const askOnlyWhatTheOwnerMustDecide = (questionTool: string): string =>
  `If anything in this run needs the owner's decision, ask the owner with ${questionTool}, unless the task says not to ask.`

export function histEnd(h: HistoryLine): number {
  return h.until !== undefined && h.until > h.dueAt ? h.until : h.dueAt
}

const LIVE_WORDS: Record<LiveRun['state'], string> = {
  launching: 'starting',
  running: 'working',
  done: 'done — waiting for you',
  failed: 'turn failed'
}

export function sessionsItStartedStillOpen(count: number): string {
  return count === 1
    ? '1 session it started is still open'
    : `${count} sessions it started are still open`
}

export function stillWaitingOn(what: string): string {
  return `still waiting on ${what}`
}

export function liveWords(job: Pick<CronJob, 'autoClose'>, run: LiveRun): string {
  if (run.state === 'failed')
    return run.error ? `${LIVE_WORDS.failed}: ${run.error}` : LIVE_WORDS.failed
  if (run.state !== 'done' || !job.autoClose || !run.closing || run.kept) {
    return LIVE_WORDS[run.state]
  }
  if (run.closing === 'after-sessions-it-started')
    return `done — ${sessionsItStartedStillOpen(run.sessionsItStartedOpen ?? 1)}`
  if (run.closing === 'after-parked-work') return `done — ${stillWaitingOn(run.waitsOn ?? '')}`
  return run.closing === 'after-background-work' ? 'done — still finishing' : 'done — closing'
}

export function holdsTheNextRun(run: LiveRun): boolean {
  return !run.letTheNextRunGo
}

export const HIST_WORDS: Record<HistoryLine['state'], string> = {
  closed: 'closed by you',
  slept: 'done — went to sleep',
  'slept-asking': 'asked you — went to sleep',
  quit: 'agent quit',
  finished: 'done — closed itself',
  ended: 'ended — Koloft quit',
  failed: 'could not start',
  skipped: 'skipped',
  missed: 'missed'
}

export function liveRunsOf(live: LiveRun[], jobId: string): LiveRun[] {
  return live.filter((l) => l.jobId === jobId).sort((a, b) => b.dueAt - a.dueAt)
}

export function openRunOf(live: LiveRun[], jobId: string): LiveRun | undefined {
  return liveRunsOf(live, jobId).find(holdsTheNextRun)
}

interface RunWords {
  lead: string
  words: string
  done: boolean
}

function earlierRunsStillOpen(job: CronJob, runs: LiveRun[], now: Date): RunWords | null {
  const [run] = runs
  if (!run) return null
  const when = describeWhen(new Date(run.dueAt), now)
  return {
    lead:
      runs.length === 1
        ? `earlier run ${when} · `
        : `${runs.length} earlier runs still open, newest ${when} · `,
    words: liveWords(job, run),
    done: run.state === 'done'
  }
}

const TICKS_THAT_NEVER_RAN: ReadonlySet<HistoryLine['state']> = new Set([
  'skipped',
  'missed',
  'failed'
])

export function lastRunOf(
  job: CronJob,
  live: LiveRun[],
  now: Date
): (RunWords & { earlier: RunWords | null }) | null {
  const runs = liveRunsOf(live, job.id)
  const h: HistoryLine | undefined = job.history[0]
  const hAt = h ? histEnd(h) : 0
  const lead = (dueAt: number): string => `last run ${describeWhen(new Date(dueAt), now)} · `
  const [run] = runs
  const [lastThatRan] = job.history
    .filter((l) => !TICKS_THAT_NEVER_RAN.has(l.state))
    .sort((a, b) => b.dueAt - a.dueAt)
  if (run && (!lastThatRan || run.dueAt >= lastThatRan.dueAt)) {
    return {
      lead: lead(run.dueAt),
      words: liveWords(job, run),
      done: run.state === 'done',
      earlier: earlierRunsStillOpen(job, runs.slice(1), now)
    }
  }
  if (!h) return null
  return {
    lead: lead(hAt),
    words: HIST_WORDS[h.state],
    done: h.state === 'finished' || h.state === 'slept',
    earlier: earlierRunsStillOpen(job, runs, now)
  }
}
