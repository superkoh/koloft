import {
  CRON_EFFORTS,
  isCronEffort,
  type BackendId,
  type CronEffort,
  type CronJob,
  type CronPermission,
  type CronRunNowResult,
  type CronSaveInput,
  type CronSaveResult,
  type CronState,
  type LiveRun,
  type Schedule
} from '@shared/types'
import {
  agentSessionId,
  BACKEND_LABEL,
  backendIdOf,
  SESSION_BACKENDS
} from '@shared/sessionBackend'
import { cronBackend, CRON_PERMISSIONS, NEW_JOB_PERMISSION } from '@shared/cronNames'
import { describeSchedule, DOW, localIso } from '@shared/schedule'
import {
  hasLeftTheList,
  histIso,
  histText,
  lastRunOf,
  liveRunsOf,
  liveWords,
  nextWords,
  oncePassed,
  whenLine
} from '@shared/cronHistory'
import {
  answered,
  EXIT_USAGE,
  fail,
  NOT_PINNED,
  refused,
  type AgentReply,
  type AgentVerb,
  type Parsed
} from '@core/command'
import type { Commands } from '@core/commands'
import { AGENT_NO_LONGER_SUPPORTED_NOTE } from './cronStore'

const SUBS = ['list', 'show', 'add', 'edit', 'rm', 'on', 'off', 'run'] as const
type Sub = (typeof SUBS)[number]
const TAKES_OPTIONS: Sub[] = ['add', 'edit']
const TAKES_NO_JOB: Sub[] = ['list', 'add']

const TIME_FLAGS = ['--every', '--daily', '--weekly', '--once', '--after']
const TIME_FLAG_WORDS = `${TIME_FLAGS.slice(0, -1).join(', ')} or ${TIME_FLAGS[TIME_FLAGS.length - 1]}`
const VALUE_FLAGS = [
  '--name',
  ...TIME_FLAGS,
  '--backend',
  '--model',
  '--effort',
  '--permission',
  '--when-done'
]
const WHEN_DONE = ['open', 'close'] as const
const BACKEND_WORDS = `${SESSION_BACKENDS.slice(0, -1).join(', ')} or ${SESSION_BACKENDS[SESSION_BACKENDS.length - 1]}`

export interface CronPatch {
  name?: string
  schedule?: Schedule
  backend?: BackendId
  model?: string
  effort?: CronEffort
  permission?: CronPermission
  autoClose?: boolean
  task?: string
}

export interface CronCommand {
  sub: Sub
  ref?: string
  patch: CronPatch
  workspace?: string
}

const WORKSPACE_FLAG = '--workspace'

export const CRON_NEEDS_A_WORKSPACE = `${NOT_PINNED} Or name one with ${WORKSPACE_FLAG} <workspace>; "koloft workspace list" shows them.`

export function parseSchedule(flag: string, value: string): Parsed<Schedule> {
  if (flag === '--every' || flag === '--after') {
    const m = /^(\d+)([mh])$/.exec(value)
    if (!m) return fail(`write ${flag} like 30m or 2h.`)
    const kind = flag === '--every' ? 'every' : 'after'
    return {
      ok: true,
      value: { kind, n: Number(m[1]), unit: m[2] === 'm' ? 'minutes' : 'hours' }
    }
  }
  if (flag === '--daily') return { ok: true, value: { kind: 'daily', at: value } }
  if (flag === '--once') {
    const [date, at, ...more] = value.split('@')
    if (at === undefined || more.length > 0) return fail('write --once like 2026-10-25@14:00.')
    return { ok: true, value: { kind: 'once', date, at } }
  }
  const at = value.lastIndexOf('@')
  if (at < 0) return fail('write --weekly like mon,wed,fri@09:00.')
  const days: number[] = []
  for (const word of value.slice(0, at).split(',')) {
    const day = DOW.findIndex((d) => d.toLowerCase() === word.trim().toLowerCase())
    if (day < 0) return fail(`"${word}" is not a day. Use ${DOW.slice(1).join(', ')} or Sun.`)
    if (!days.includes(day)) days.push(day)
  }
  days.sort((a, b) => a - b)
  const time = value.slice(at + 1)
  return {
    ok: true,
    value:
      days.length === DOW.length ? { kind: 'daily', at: time } : { kind: 'weekly', days, at: time }
  }
}

function applyFlag(patch: CronPatch, flag: string, value: string): string | null {
  if (flag === '--name') patch.name = value
  else if (flag === '--model') patch.model = value
  else if (flag === '--backend') {
    const backend = backendIdOf(value)
    if (!backend) return `--backend is ${BACKEND_WORDS}.`
    patch.backend = backend
  } else if (flag === '--effort') {
    if (!isCronEffort(value)) return `--effort is one of ${CRON_EFFORTS.join(', ')}.`
    patch.effort = value
  } else if (flag === '--permission') {
    const permission = CRON_PERMISSIONS.find((p) => p === value)
    if (!permission) return `--permission is one of ${CRON_PERMISSIONS.join(', ')}.`
    patch.permission = permission
  } else if (flag === '--when-done') {
    const whenDone = WHEN_DONE.find((w) => w === value)
    if (!whenDone) return `--when-done is one of ${WHEN_DONE.join(', ')}.`
    patch.autoClose = whenDone === 'close'
  } else {
    if (patch.schedule) return `give only one of ${TIME_FLAG_WORDS}.`
    const schedule = parseSchedule(flag, value)
    if (!schedule.ok) return schedule.error
    patch.schedule = schedule.value
  }
  return null
}

export function parseCronArgs(args: string[]): Parsed<CronCommand> {
  const [word, ...rest] = args
  const sub = SUBS.find((s) => s === word)
  if (!sub) {
    const what = word === undefined ? 'say what to do' : `there is no "${word}" command`
    return fail(`${what}: use ${SUBS.join(', ')}. Run "koloft help" to see how.`)
  }
  const patch: CronPatch = {}
  const nameWords: string[] = []
  let nameEnded = false
  let workspace: string | undefined
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]
    if (arg === '--') {
      patch.task = rest.slice(i + 1).join(' ')
      break
    }
    if (arg.startsWith('--')) {
      nameEnded = nameWords.length > 0
      if (!VALUE_FLAGS.includes(arg) && arg !== WORKSPACE_FLAG)
        return fail(`there is no ${arg} option.`)
      const value = rest[i + 1]
      if (value === undefined || value === '--') return fail(`${arg} needs a value.`)
      i++
      if (arg === WORKSPACE_FLAG) {
        workspace = value
        continue
      }
      const error = applyFlag(patch, arg, value)
      if (error) return fail(error)
      continue
    }
    if (!nameEnded && !TAKES_NO_JOB.includes(sub)) {
      nameWords.push(arg)
      continue
    }
    return fail(`did not expect "${arg}". Put what to do after --, like: -- "Run the tests"`)
  }
  const ref = nameWords.length > 0 ? nameWords.join(' ') : undefined
  if (!TAKES_OPTIONS.includes(sub) && Object.keys(patch).length > 0)
    return fail(`"koloft cron ${sub}" takes no options.`)
  if (!TAKES_NO_JOB.includes(sub) && ref === undefined)
    return fail(`say which task: koloft cron ${sub} <number or name>`)
  if (sub === 'add') {
    if (patch.name === undefined) return fail('give the task a name with --name.')
    if (!patch.schedule)
      return fail(
        'say when it runs: --every 30m, --daily 09:00, --weekly mon,wed,fri@09:00, --once 2026-10-25@14:00 or --after 2h.'
      )
    if (patch.task === undefined) return fail('put what to do after --, like: -- "Run the tests"')
  }
  if (sub === 'edit' && Object.keys(patch).length === 0) return fail('say what to change.')
  return { ok: true, value: { sub, ref, patch, ...(workspace !== undefined && { workspace }) } }
}

export function newJobInput(
  patch: CronPatch,
  workspacePath: string,
  callerBackend: BackendId
): CronSaveInput {
  const backend = patch.backend ?? callerBackend
  return {
    workspacePath,
    name: patch.name ?? '',
    task: patch.task ?? '',
    schedule: patch.schedule as Schedule,
    backend,
    model: patch.model,
    effort: patch.effort,
    permission: patch.permission ?? NEW_JOB_PERMISSION,
    ...(patch.autoClose ? { autoClose: true } : {}),
    enabled: true
  }
}

export function mergeEdit(job: CronJob, patch: CronPatch): CronSaveInput {
  const own: Partial<CronJob> = cronBackend(job) ? job : {}
  return {
    id: job.id,
    workspacePath: job.workspacePath,
    name: patch.name ?? job.name,
    task: patch.task ?? job.task,
    schedule: patch.schedule ?? job.schedule,
    backend: patch.backend ?? cronBackend(job),
    model: patch.model ?? own.model,
    effort: patch.effort ?? own.effort,
    permission: patch.permission ?? job.permission,
    ...((patch.autoClose ?? job.autoClose) ? { autoClose: true } : {}),
    enabled: job.enabled
  }
}

export function findJob(listed: CronJob[], ref: string, leftTheList: CronJob[]): Parsed<CronJob> {
  if (/^\d+$/.test(ref)) {
    const job = listed[Number(ref) - 1]
    if (job) return { ok: true, value: job }
  }
  const byId = [...listed, ...leftTheList].find((j) => j.id === ref)
  if (byId) return { ok: true, value: byId }
  const named = listed.filter((j) => j.name === ref)
  if (named.length === 1) return { ok: true, value: named[0] }
  if (named.length > 1)
    return fail(`${named.length} tasks are named "${ref}". Use the number from "koloft cron list".`)
  const ran = leftTheList.filter((j) => j.name === ref)
  if (ran.length === 1) return { ok: true, value: ran[0] }
  if (ran.length > 1)
    return fail(
      `${ran.length} one-time tasks named "${ref}" already ran. Use the id of one, newest first: ${ran
        .map((j) => j.id)
        .reverse()
        .join(', ')}.`
    )
  return fail(`there is no task "${ref}" in this workspace. Run "koloft cron list" to see them.`)
}

function numberIn(listed: CronJob[], job: CronJob): number | null {
  const at = listed.findIndex((j) => j.id === job.id)
  return at < 0 ? null : at + 1
}

function lastText(job: CronJob, live: LiveRun[], now: Date): string {
  const last = lastRunOf(job, live, now)
  if (!last) return 'never run'
  const earlier = last.earlier ? ` · ${last.earlier.lead}${last.earlier.words}` : ''
  return `${last.lead}${last.words}${earlier}`
}

function nextText(job: CronJob, live: LiveRun[], now: Date): string {
  return job.enabled || oncePassed(job, now) ? nextWords(job, now, live) : 'no next run'
}

export function formatList(jobs: CronJob[], live: LiveRun[], now: Date): string {
  if (jobs.length === 0) return 'This workspace has no scheduled tasks.'
  return jobs
    .map((job, i) =>
      [
        `${i + 1}. ${job.name}`,
        describeSchedule(job.schedule),
        job.enabled ? 'on' : 'off',
        nextText(job, live, now),
        lastText(job, live, now)
      ].join(' · ')
    )
    .join('\n')
}

function runLine(when: string, sessionId: string | undefined, words: string): string {
  return `    ${when}${sessionId ? ` · session ${agentSessionId(sessionId)}` : ''} · ${words}`
}

const RUNS_SHOWN = 20

export function formatShow(
  job: CronJob,
  number: number | null,
  live: LiveRun[],
  now: Date
): string {
  const runs = [
    ...liveRunsOf(live, job.id).map((run) =>
      runLine(localIso(run.dueAt), run.sessionId, liveWords(job, run))
    ),
    ...job.history.slice(0, RUNS_SHOWN).map((h) => runLine(histIso(h), h.sessionId, histText(h)))
  ]
  const backend = cronBackend(job)
  return [
    number === null ? job.name : `${number}. ${job.name}`,
    `Id: ${job.id}`,
    `When: ${describeSchedule(job.schedule)}`,
    `On: ${job.enabled ? 'yes' : 'no'} · ${nextText(job, live, now)}`,
    backend ? `Runs as: ${BACKEND_LABEL[backend]}` : AGENT_NO_LONGER_SUPPORTED_NOTE,
    `Model: ${job.model ?? 'default'}`,
    `Effort: ${job.effort ?? 'default'}`,
    `Permission: ${job.permission}`,
    `When done: ${job.autoClose ? 'close' : 'open'}`,
    'What to do:',
    ...job.task.split('\n').map((line) => `    ${line}`),
    'Recent runs:',
    ...(runs.length > 0 ? runs : ['    none yet'])
  ].join('\n')
}

const RUN_REFUSED: Record<
  Exclude<CronRunNowResult, { ok: true } | { why: string }>['reason'],
  string
> = {
  skipped: 'the last run is still open.',
  failed: 'the session exited before it started.',
  'folder-missing': 'the workspace folder is missing.',
  'not-ready': 'Koloft is not ready yet. Try again in a moment.',
  'unknown-job': 'the task is gone.'
}

const RUNNER_NOT_READY = 'koloft: Koloft is still starting. Try again in a moment.'

export interface CronRunnerApi {
  jobsAndLive(): Pick<CronState, 'jobs' | 'live'>
  save(input: CronSaveInput): CronSaveResult
  delete(jobId: string): void
  setEnabled(jobId: string, on: boolean): void
  runNow(jobId: string): Promise<CronRunNowResult>
}

export interface CronVerbDeps {
  runner(): CronRunnerApi | null
  pinnedWorkspaceOf(tabId: string): string | undefined
  resolveWorkspace(ref: string): Promise<Parsed<string>>
  toast(text: string): void
  now(): Date
}

export function registerCronCommand(commands: Commands, d: CronVerbDeps): void {
  commands.register({ cron: cronVerb(d) })
}

export function cronVerb(d: CronVerbDeps): AgentVerb {
  return async (args, caller): Promise<AgentReply> => {
    const parsed = parseCronArgs(args)
    if (!parsed.ok) return refused(`koloft cron: ${parsed.error}`, EXIT_USAGE)
    const named = parsed.value.workspace
    const resolved = named === undefined ? undefined : await d.resolveWorkspace(named)
    if (resolved && !resolved.ok) return refused(`koloft cron: ${resolved.error}`)
    const workspace = resolved ? resolved.value : d.pinnedWorkspaceOf(caller.tabId)
    if (!workspace) return refused(CRON_NEEDS_A_WORKSPACE)
    const runner = d.runner()
    if (!runner) return refused(RUNNER_NOT_READY)
    const { sub, ref, patch } = parsed.value
    const jobsHere = (): { listed: CronJob[]; leftTheList: CronJob[]; live: LiveRun[] } => {
      const { jobs, live } = runner.jobsAndLive()
      const here = jobs.filter((j) => j.workspacePath === workspace)
      return {
        listed: here.filter((j) => !hasLeftTheList(j, live)),
        leftTheList: here.filter((j) => hasLeftTheList(j, live)),
        live
      }
    }
    const { listed, leftTheList, live } = jobsHere()
    const now = d.now()
    const tell = (did: string, name: string): void =>
      d.toast(`⏰ ${caller.session.title} ${did} scheduled task ${name}`)
    const saved = (result: CronSaveResult, did: string, reply: string): AgentReply => {
      if (!result.ok) return refused(`koloft cron: ${result.errors.join(' ')}`)
      tell(did, result.job.name)
      const after = jobsHere()
      const number = numberIn(after.listed, result.job)
      return answered(
        `${reply} task ${number === null ? '' : `${number}. `}${result.job.name} · ${whenLine(result.job, now, after.live)}`
      )
    }

    if (sub === 'list') return answered(formatList(listed, live, now))
    if (sub === 'add') {
      return saved(
        runner.save(newJobInput(patch, workspace, caller.session.backendId)),
        'added',
        'Added'
      )
    }

    const found = findJob(listed, ref ?? '', leftTheList)
    if (!found.ok) return refused(`koloft cron: ${found.error}`)
    const job = found.value
    if (sub === 'show') return answered(formatShow(job, numberIn(listed, job), live, now))
    if (sub === 'edit') {
      return saved(runner.save(mergeEdit(job, patch)), 'changed', 'Changed')
    }
    if (sub === 'rm') {
      runner.delete(job.id)
      tell('removed', job.name)
      return answered(`Removed ${job.name} and its history.`)
    }
    if (sub === 'on' && oncePassed(job, now))
      return refused(
        `koloft cron: ${job.name} runs once and its time has passed. Give it a new time: koloft cron edit ${numberIn(listed, job) ?? job.id} --once <date>@<time>`
      )
    if (sub === 'on' && !cronBackend(job))
      return refused(`koloft cron: ${AGENT_NO_LONGER_SUPPORTED_NOTE}`)
    if (sub === 'on' || sub === 'off') {
      runner.setEnabled(job.id, sub === 'on')
      tell(`turned ${sub}`, job.name)
      return answered(`Turned ${sub} ${job.name}. ${whenLine(job, now, live)}`)
    }
    const result = await runner.runNow(job.id)
    if (result.ok) return answered(`Started ${job.name} in a new session tab.`)
    const why = 'why' in result ? result.why : RUN_REFUSED[result.reason]
    return refused(`koloft cron: ${job.name} did not start: ${why}`)
  }
}
