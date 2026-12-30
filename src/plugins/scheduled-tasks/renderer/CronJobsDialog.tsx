import { useEffect, useLayoutEffect, useRef, useState, type JSX, type KeyboardEvent } from 'react'
import { IconClose, IconDelete, IconEdit, IconPlay } from '@renderer/icons'
import type {
  BackendId,
  CronJob,
  CronPermission,
  CronSaveInput,
  HistoryLine,
  SkillSuggestion
} from '@shared/types'
import { basename } from '@shared/preview'
import { scopeName } from '@shared/scope'
import { SESSION_WORKTREES_FOLDER } from '@shared/worktreeName'
import { cronBackend, slugOf } from '@shared/cronNames'
import { agentManifest } from '@core/agent/registry'
import {
  BACKEND_LABEL,
  BACKEND_PRODUCT,
  SKILL_PREFIX,
  effectiveBackend,
  identityOf,
  SESSION_BACKENDS
} from '@shared/sessionBackend'
import { describeSchedule, describeWhen, isStepKind, nextRun, stepMs } from '@shared/schedule'
import {
  histEnd,
  histFolder,
  histText,
  histWhen,
  lastRunOf,
  liveRunsOf,
  liveWords,
  oncePassed,
  whenLine
} from '@shared/cronHistory'
import {
  effortOf,
  emptyFields,
  fieldsToSchedule,
  scheduleToFields,
  suggest,
  validate,
  type JobFields,
  type WhenKind
} from './cronForm'
import { setCron, useCron } from './state'
import { useModelChoices } from '@renderer/useModelChoices'
import { isComposing } from '@renderer/keys'
import { useStore } from '@renderer/store'
import { openSessionById, visitAndReveal } from '@renderer/sessionClick'
import { mixesBackends } from '@renderer/sessionRows'
import { ModelAndThinking, useFieldFocus } from '@renderer/components/ModelAndThinking'
import { Switch } from '@renderer/components/settings/Switch'

const DAY_CHIPS: { d: number; label: string }[] = [
  { d: 1, label: 'Mon' },
  { d: 2, label: 'Tue' },
  { d: 3, label: 'Wed' },
  { d: 4, label: 'Thu' },
  { d: 5, label: 'Fri' },
  { d: 6, label: 'Sat' },
  { d: 0, label: 'Sun' }
]

const WHEN_CHIPS: { kind: WhenKind; label: string }[] = [
  { kind: 'daily', label: 'Every day' },
  { kind: 'weekly', label: 'Pick days' },
  { kind: 'every', label: 'Repeat every…' },
  { kind: 'once', label: 'Once' },
  { kind: 'after', label: 'After each run…' }
]

const AFTER_HINT =
  'The wait starts when a run\'s tab is gone. With "Leave it open", that is when you close it.'

const PERMISSION_CHIPS: { value: CronPermission; label: string }[] = [
  { value: 'same', label: 'Same as my other sessions' },
  { value: 'acceptEdits', label: 'Let it edit files without asking' },
  { value: 'skipAll', label: 'Never ask' }
]

const WHEN_DONE_CHIPS: { value: boolean; label: string }[] = [
  { value: false, label: 'Leave it open' },
  { value: true, label: 'Close it' }
]

const WHEN_DONE_HINT =
  'Close it = once the run has finished all its work, its tab, its row in the sidebar and its ' +
  'worktree go, so the next run is not skipped. A run that stops to ask you something, still has ' +
  'work running, or would lose a change or a commit stays open.'

const taskHint = (label: string, prefix: string): string =>
  `Type the skill's ${prefix}name, the same as in ${label} — or any message. It cannot start with a dash.`
const MODEL_HINT = 'Default = whatever a new session in this workspace would use.'
const effortHint = (label: string): string =>
  `How hard ${label} thinks before it answers. Same as usual = what your other sessions use.`
const NEVER_ASK_HINT =
  '"Never ask" can change files anywhere on this Mac, not only in the run\'s folder.'
const stillAsksBeforeCommandsHint = (label: string): string =>
  `${label} still asks before it runs a command, and the run waits until you answer. For a task ` +
  'that runs commands on its own, pick "Never ask", or "Same as my other sessions" with Skip ' +
  'permission prompts on in Settings ▸ Accounts.'
const NO_GIT_NOTE = 'This folder is not a git repo, so the run works in the folder itself.'
const trustHint = (backend: BackendId): string =>
  `Koloft cannot see that ${BACKEND_LABEL[backend]} trusts this folder. Start one session here ` +
  `first — a scheduled run would stall on ${BACKEND_LABEL[backend]}'s "${agentManifest(backend).trustQuestion}" ` +
  'question and be stopped at the deadline.'

const MANY_RUN_FOLDERS = 10

type View = 'jobs' | 'history'

const VIEWS: { view: View; label: string }[] = [
  { view: 'jobs', label: 'Jobs' },
  { view: 'history', label: 'History' }
]

interface RunRow {
  key: string
  job: CronJob
  at: number
  when: string
  dot: string
  text: string
  worktree?: string
  folder?: string
  open?: () => void
}

function histDot(h: HistoryLine): string {
  if (h.state === 'skipped') return 'dot skip'
  if (h.state === 'failed' || h.state === 'quit') return 'dot bad'
  if (h.state === 'finished' || h.state === 'slept') return 'dot ok'
  return 'dot'
}

export function CronJobsDialog({
  wsPath,
  initialJobId,
  editAtOnce,
  onClose
}: {
  wsPath: string
  initialJobId?: string
  editAtOnce?: boolean
  onClose: () => void
}): JSX.Element {
  const cron = useCron()
  const settings = useStore((s) => s.settings)

  const jobs = cron.jobs
    .filter((j) => j.workspacePath === wsPath && !j.leftTheList)
    .slice()
    .sort((a, b) => a.createdAt - b.createdAt)

  const backends = SESSION_BACKENDS.filter((b) => settings.sessionMethods.enabled[b])
  const defaultBackend = effectiveBackend(settings.sessionMethods, new Set(backends))
  const mixed = mixesBackends(
    jobs.flatMap((j) => {
      const backendId = cronBackend(j)
      return backendId ? [{ backendId }] : []
    })
  )

  const [view, setView] = useState<View>('jobs')
  const [historyOf, setHistoryOf] = useState<{ wsPath?: string; jobId?: string }>({})
  const [confirmAt, setConfirmAt] = useState<string | null>(null)
  const [form, setForm] = useState<
    { mode: 'new' } | { mode: 'edit'; id: string; wsPath: string } | null
  >(null)
  const [fields, setFields] = useState<JobFields>(emptyFields())
  const [touched, setTouched] = useState(false)
  const [autoCloseBeforeAfter, setAutoCloseBeforeAfter] = useState<boolean | null>(null)
  const [serverErrors, setServerErrors] = useState<string[]>([])
  const [skills, setSkills] = useState<SkillSuggestion[]>([])
  const [trusted, setTrusted] = useState<boolean | null>(null)
  const [hot, setHot] = useState(0)
  const { inputCls, focusProps } = useFieldFocus()
  const modelChoices = useModelChoices(fields.backend)
  const efforts = modelChoices.effortsOf(fields.model || undefined)
  const nameRef = useRef<HTMLInputElement>(null)
  const editing = form?.mode === 'edit' ? cron.jobs.find((j) => j.id === form.id) : undefined
  const formWs = form?.mode === 'edit' ? form.wsPath : wsPath
  const isGit = useStore(
    (s) => s.workspaceRows.find((w) => w.workspace.path === formWs)?.workspace.isGit === true
  )

  useEffect(() => {
    const stateWhenAsked = useCron.getState()
    void window.api.cron
      .list()
      .then((s) => {
        if (useCron.getState() === stateWhenAsked) setCron(s)
      })
      .catch(() => {})
  }, [])

  useEffect(() => {
    if (!form) return
    let live = true
    setSkills([])
    void window.api.cron
      .skills(formWs, fields.backend)
      .then((s) => {
        if (live) setSkills(s)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [form, formWs, fields.backend])

  useEffect(() => {
    let live = true
    setTrusted(null)
    void window.api.cron
      .trusted(formWs, fields.backend)
      .then((t) => {
        if (live) setTrusted(t)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [formWs, fields.backend])

  useEffect(() => {
    if (form) nameRef.current?.focus()
  }, [form])

  // PLATFORM§25
  useLayoutEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      if (form) closeForm()
      else onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const closeForm = (): void => {
    setForm(null)
    setTouched(false)
    setServerErrors([])
  }

  const edit = (job: CronJob): void => {
    const own: Partial<CronJob> = cronBackend(job) ? job : {}
    const f = emptyFields(cronBackend(job) ?? defaultBackend)
    setFields({
      ...f,
      ...scheduleToFields(job.schedule),
      name: job.name,
      task: job.task,
      model: own.model ?? '',
      effort: own.effort ?? '',
      permission: job.permission,
      autoClose: job.autoClose === true
    })
    setTouched(false)
    setServerErrors([])
    setAutoCloseBeforeAfter(null)
    setForm({ mode: 'edit', id: job.id, wsPath: job.workspacePath })
  }

  const editStillAsked = useRef(editAtOnce)
  useEffect(() => {
    const job = editStillAsked.current && cron.jobs.find((j) => j.id === initialJobId)
    if (!job) return
    editStillAsked.current = false
    edit(job)
  }, [cron.jobs])

  const newJob = (): void => {
    setFields(emptyFields(defaultBackend))
    setTouched(false)
    setServerErrors([])
    setAutoCloseBeforeAfter(null)
    setForm({ mode: 'new' })
  }

  const patch = (p: Partial<JobFields>): void => {
    setTouched(true)
    setServerErrors([])
    setFields((f) => ({ ...f, ...p }))
  }

  const result = validate(fields, new Date(), editing?.schedule, efforts)
  const errors = result.ok ? {} : result.errors
  const err = (k: keyof JobFields): string | undefined => (touched ? errors[k] : undefined)

  const save = async (): Promise<void> => {
    if (!result.ok || !form) return
    const input: CronSaveInput = {
      ...result.input,
      workspacePath: formWs,
      enabled: editing ? editing.enabled : true
    }
    if (form.mode === 'edit') input.id = form.id
    const r = await window.api.cron.save(input)
    if (r.ok) {
      closeForm()
    } else {
      setServerErrors(r.errors)
    }
  }

  const sugs = suggest(fields.task, skills, SKILL_PREFIX[fields.backend])
  const pick = (s: SkillSuggestion): void => {
    patch({ task: s.name + ' ' })
    setHot(0)
  }

  const onTaskKey = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (sugs.length === 0 || isComposing(e)) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setHot((h) => (e.key === 'ArrowDown' ? Math.min(h + 1, sugs.length - 1) : Math.max(h - 1, 0)))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      pick(sugs[Math.min(hot, sugs.length - 1)])
    }
  }

  const lastLine = (job: CronJob): JSX.Element => {
    const folders = cron.folders[job.id] ?? 0
    const count = `${folders} run folder${folders === 1 ? '' : 's'} on disk`
    const foldersPart =
      folders === 0 ? null : (
        <>
          {' · '}
          {folders > MANY_RUN_FOLDERS ? <span className="am">{count}</span> : count}
        </>
      )
    const last = lastRunOf(job, cron.live, new Date())
    if (!last) return <>never run{foldersPart}</>
    const run = (r: { lead: string; words: string; done: boolean }): JSX.Element => (
      <>
        {r.lead}
        {r.done ? <span className="g">{r.words}</span> : r.words}
      </>
    )
    return (
      <>
        {run(last)}
        {last.earlier && <> · {run(last.earlier)}</>}
        {foldersPart}
      </>
    )
  }

  const agentLabel = (job: CronJob): string => {
    const backend = cronBackend(job)
    return backend ? BACKEND_LABEL[backend] : ''
  }

  const jobActs = (job: CronJob, at: string, runNow: JSX.Element): JSX.Element =>
    confirmAt === at ? (
      <div className="job-acts asking">
        <span className="field-hint">Delete this job and its history? Its sessions are kept.</span>
        <button
          className="mini danger"
          onClick={() => {
            setConfirmAt(null)
            void window.api.cron.delete(job.id)
          }}
        >
          Delete
        </button>
        <button className="mini" onClick={() => setConfirmAt(null)}>
          Keep
        </button>
      </div>
    ) : (
      <div className="job-acts">
        {runNow}
        <button className="ibtn" aria-label={`Edit ${job.name}`} onClick={() => edit(job)}>
          <IconEdit size={15} />
        </button>
        <button
          className="ibtn danger"
          aria-label={`Delete ${job.name}`}
          onClick={() => setConfirmAt(at)}
        >
          <IconDelete size={15} />
        </button>
      </div>
    )

  const renderCard = (job: CronJob): JSX.Element => (
    <div
      className={'job-row' + (job.enabled ? '' : ' off') + (job.id === initialJobId ? ' on' : '')}
      key={job.id}
    >
      <Switch
        checked={job.enabled}
        disabled={oncePassed(job, new Date()) || !cronBackend(job)}
        small
        ariaLabel={`${job.name} on`}
        onChange={(on) => void window.api.cron.setEnabled(job.id, on)}
      />
      <div
        className="job-main"
        onClick={() => {
          setHistoryOf({ wsPath, jobId: job.id })
          setView('history')
        }}
      >
        <div className="job-name">{job.name}</div>
        <div className="job-task">
          {[
            mixed ? agentLabel(job) : '',
            job.task,
            job.model,
            job.effort,
            job.autoClose ? 'closes when done' : ''
          ]
            .filter(Boolean)
            .join(' · ')}
        </div>
        {cron.notes[job.id] && <p className="field-hint bad">{cron.notes[job.id]}</p>}
        <div className="job-when">{whenLine(job, new Date(), cron.live)}</div>
        <div className="job-last">{lastLine(job)}</div>
      </div>
      {jobActs(
        job,
        job.id,
        <button
          className="mini"
          disabled={!cronBackend(job)}
          onClick={() => void window.api.cron.runNow(job.id)}
        >
          <IconPlay size={11} />
          Run now
        </button>
      )}
    </div>
  )

  const slug = slugOf(fields.name)
  const schedule = fieldsToSchedule(fields)
  const now = new Date()
  const firstRun =
    schedule?.kind === 'after'
      ? new Date(now.getTime() + stepMs(schedule))
      : schedule && nextRun(schedule, now)
  const preview = schedule
    ? describeSchedule(schedule) + (firstRun ? ` · next ${describeWhen(firstRun, now)}` : '')
    : ''
  const stepKind = isStepKind(fields.whenKind)

  const label = BACKEND_LABEL[fields.backend]

  const stillAsksBeforeCommands =
    fields.permission === 'acceptEdits' &&
    agentManifest(fields.backend).flags.asksBeforeEvenAPlainCommandWhenItMayEditFiles

  const sameAsOtherSessionsHint = settings.skipPermissions
    ? 'Today that means: skips all permission checks (your Accounts setting).'
    : `Today that means: ${label} asks before risky steps, like your other sessions.`

  const whereItRuns = (): JSX.Element =>
    isGit ? (
      <p className="fnote">
        A new copy of the repo every time —{' '}
        <span className="m">{`${SESSION_WORKTREES_FOLDER}/${slug}-<date>-<time>`}</span>, branch{' '}
        <span className="m">{`worktree-${slug}-…`}</span>. Your own files are never touched. When a
        run&apos;s tab closes, Koloft removes its folder and branch, unless they hold work not
        committed; its row in the sidebar still resumes it.
      </p>
    ) : (
      <p className="fnote">{NO_GIT_NOTE}</p>
    )

  const renderForm = (): JSX.Element => (
    <div className="fgrid">
      {(backends.length > 1 || (editing && !cronBackend(editing))) && (
        <>
          <span className="flabel">Runs in</span>
          <div className="fcol">
            <div className="chips">
              {backends.map((b) => (
                <button
                  key={b}
                  className={'chip' + (fields.backend === b ? ' on' : '')}
                  onClick={() => patch({ backend: b, ...(b !== fields.backend && { model: '' }) })}
                >
                  {BACKEND_LABEL[b]}
                </button>
              ))}
            </div>
            {editing && !cronBackend(editing) && cron.notes[editing.id] && (
              <p className="field-hint bad">{cron.notes[editing.id]}</p>
            )}
          </div>
        </>
      )}
      <span className="flabel">Name</span>
      <div className="fcol">
        <div className={inputCls('name')}>
          <input
            ref={nameRef}
            className="cb-field"
            aria-label="Name"
            spellCheck={false}
            autoComplete="off"
            value={fields.name}
            onChange={(e) => patch({ name: e.target.value })}
            {...focusProps('name')}
          />
        </div>
        {err('name') && <p className="field-hint bad">{err('name')}</p>}
      </div>

      <span className="flabel">What to run</span>
      <div className="fcol">
        <div className={inputCls('task')}>
          <textarea
            className="cb-field task"
            aria-label="What to run"
            rows={3}
            spellCheck={false}
            autoComplete="off"
            value={fields.task}
            onChange={(e) => {
              patch({ task: e.target.value })
              setHot(0)
            }}
            onKeyDown={onTaskKey}
            {...focusProps('task')}
          />
        </div>
        {sugs.length > 0 && (
          <div className="wt-list">
            {sugs.map((s, i) => (
              <div
                key={s.name + s.source}
                className={'cb-row' + (i === Math.min(hot, sugs.length - 1) ? ' hot' : '')}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(s)}
              >
                <span className="wt-name">{s.name}</span>
                <span className="note">{s.description ?? ''}</span>
              </div>
            ))}
          </div>
        )}
        <p className="field-hint">
          {taskHint(BACKEND_PRODUCT[fields.backend], SKILL_PREFIX[fields.backend])}
        </p>
        {err('task') && <p className="field-hint bad">{err('task')}</p>}
      </div>

      <span className="flabel">Where it runs</span>
      <div className="fcol">
        {whereItRuns()}
        {trusted === false && <p className="field-hint warn">{trustHint(fields.backend)}</p>}
      </div>

      <span className="flabel">When</span>
      <div className="fcol">
        <div className="chips">
          {WHEN_CHIPS.map((c) => (
            <button
              key={c.kind}
              className={'chip' + (fields.whenKind === c.kind ? ' on' : '')}
              onClick={() => {
                const entering = c.kind === 'after' && fields.whenKind !== 'after'
                const leaving = c.kind !== 'after' && fields.whenKind === 'after'
                if (entering) setAutoCloseBeforeAfter(fields.autoClose)
                if (leaving) setAutoCloseBeforeAfter(null)
                patch({
                  whenKind: c.kind,
                  ...(entering ? { autoClose: true } : {}),
                  ...(leaving && autoCloseBeforeAfter !== null
                    ? { autoClose: autoCloseBeforeAfter }
                    : {})
                })
              }}
            >
              {c.label}
            </button>
          ))}
        </div>
        {fields.whenKind === 'weekly' && (
          <div className="chips" style={{ paddingTop: 2 }}>
            {DAY_CHIPS.map((c) => (
              <button
                key={c.d}
                className={'chip day' + (fields.days.includes(c.d) ? ' on' : '')}
                onClick={() =>
                  patch({
                    days: fields.days.includes(c.d)
                      ? fields.days.filter((d) => d !== c.d)
                      : [...fields.days, c.d]
                  })
                }
              >
                {c.label}
              </button>
            ))}
          </div>
        )}
        {stepKind ? (
          <div className="inline">
            {fields.whenKind === 'after' && <span className="field-hint">wait</span>}
            <div className={inputCls('n')}>
              <input
                className="cb-field"
                type="number"
                aria-label={fields.whenKind === 'after' ? 'Wait' : 'Repeat every'}
                min={1}
                value={Number.isNaN(fields.n) ? '' : String(fields.n)}
                onChange={(e) =>
                  patch({ n: e.target.value === '' ? Number.NaN : Number(e.target.value) })
                }
                {...focusProps('n')}
              />
            </div>
            <select
              aria-label="unit"
              value={fields.unit}
              onChange={(e) => patch({ unit: e.target.value as JobFields['unit'] })}
            >
              <option value="minutes">minutes</option>
              <option value="hours">hours</option>
            </select>
            {preview && <span className="field-hint">{preview}</span>}
          </div>
        ) : (
          <div className="inline">
            {fields.whenKind === 'once' && (
              <>
                <span className="field-hint">on</span>
                <div className={inputCls('date') + ' date'}>
                  <input
                    className="cb-field"
                    type="date"
                    aria-label="on"
                    value={fields.date}
                    onChange={(e) => patch({ date: e.target.value })}
                    {...focusProps('date')}
                  />
                </div>
              </>
            )}
            <span className="field-hint">at</span>
            <div className={inputCls('at') + ' time'}>
              <input
                className="cb-field"
                type="time"
                aria-label="at"
                value={fields.at}
                onChange={(e) => patch({ at: e.target.value })}
                {...focusProps('at')}
              />
            </div>
            {preview && <span className="field-hint">{preview}</span>}
          </div>
        )}
        {fields.whenKind === 'after' && <p className="field-hint">{AFTER_HINT}</p>}
        {err('days') && <p className="field-hint bad">{err('days')}</p>}
        {err('date') && <p className="field-hint bad">{err('date')}</p>}
        {err('at') && <p className="field-hint bad">{err('at')}</p>}
        {err('n') && <p className="field-hint bad">{err('n')}</p>}
      </div>

      <ModelAndThinking
        choices={modelChoices}
        model={fields.model}
        unsetModel="Default"
        onModel={(model) => patch({ model })}
        modelHint={MODEL_HINT}
        efforts={efforts}
        effort={effortOf(fields, efforts)}
        unsetEffort="Same as usual"
        onEffort={(effort) => patch({ effort })}
        effortHint={effortHint(label)}
      />

      <span className="flabel">Permissions</span>
      <div className="fcol">
        <div className="chips">
          {PERMISSION_CHIPS.map((c) => (
            <button
              key={c.value}
              className={'chip' + (fields.permission === c.value ? ' on' : '')}
              onClick={() => patch({ permission: c.value })}
            >
              {c.label}
            </button>
          ))}
        </div>
        {stillAsksBeforeCommands && (
          <p className="field-hint warn">{stillAsksBeforeCommandsHint(label)}</p>
        )}
        <p className="field-hint">
          {stillAsksBeforeCommands
            ? NEVER_ASK_HINT
            : `${sameAsOtherSessionsHint} ${NEVER_ASK_HINT}`}
        </p>
      </div>

      <span className="flabel">When done</span>
      <div className="fcol">
        <div className="chips">
          {WHEN_DONE_CHIPS.map((c) => (
            <button
              key={c.label}
              className={'chip' + (fields.autoClose === c.value ? ' on' : '')}
              onClick={() => {
                setAutoCloseBeforeAfter(null)
                patch({ autoClose: c.value })
              }}
            >
              {c.label}
            </button>
          ))}
        </div>
        <p className="field-hint">{WHEN_DONE_HINT}</p>
      </div>

      {serverErrors.length > 0 && (
        <>
          <span className="flabel" />
          <div className="fcol">
            {serverErrors.map((m) => (
              <p className="field-hint bad" key={m}>
                {m}
              </p>
            ))}
          </div>
        </>
      )}
    </div>
  )

  const rowsOf = (job: CronJob, now: Date): { open: RunRow[]; past: RunRow[] } => ({
    open: liveRunsOf(cron.live, job.id).map((live) => {
      const words = liveWords(job, live)
      return {
        key: `${job.id}-live-${live.tabId}`,
        job,
        at: live.dueAt,
        when: describeWhen(new Date(live.dueAt), now),
        dot: live.state === 'failed' ? 'dot bad' : live.state === 'done' ? 'dot ok' : 'dot',
        text: live.kept
          ? `Done — not closed: ${live.kept}`
          : words.charAt(0).toUpperCase() + words.slice(1),
        worktree: live.worktree,
        open: () => visitAndReveal(live.tabId)
      }
    }),
    past: job.history.map((h, i) => {
      const id = h.sessionId
      const backendId = id && identityOf(id)?.backendId
      return {
        key: `${job.id}-${h.dueAt}-${i}`,
        job,
        at: histEnd(h),
        when: histWhen(h, now),
        dot: histDot(h),
        text: histText(h),
        worktree: h.worktree,
        folder: histFolder(h),
        open:
          id && backendId ? () => openSessionById({ id, backendId, title: job.name }) : undefined
      }
    })
  })

  const renderRow = (r: RunRow): JSX.Element => {
    const { open } = r
    return (
      <div
        className={'hist-row' + (open ? ' opens' : '')}
        key={r.key}
        title={open && "Open this run's session"}
        onClick={
          open &&
          (() => {
            onClose()
            open()
          })
        }
      >
        <span className="hist-when">{r.when}</span>
        <div className="hist-main">
          <div className="hist-line">
            <span className="hist-job">{r.job.name}</span>
            <span className="hist-state">
              <span className={r.dot} />
              {r.text}
            </span>
          </div>
          <div className="hist-under">
            {scopeName(r.job.workspacePath)}
            {r.job.schedule.kind === 'once' && ' · once'}
            {r.worktree && <span className="hist-wt">{` · ${r.worktree}`}</span>}
            {r.folder && <span className="hist-folder">{` · ${r.folder}`}</span>}
          </div>
        </div>
        {r.job.leftTheList && (
          <div className="hist-acts" onClick={(e) => e.stopPropagation()}>
            {jobActs(
              r.job,
              r.key,
              <button
                className="ibtn"
                aria-label={`Run ${r.job.name} now`}
                disabled={!cronBackend(r.job)}
                onClick={() => void window.api.cron.runNow(r.job.id)}
              >
                <IconPlay size={13} />
              </button>
            )}
          </div>
        )}
      </div>
    )
  }

  const renderHistory = (): JSX.Element => {
    const now = new Date()
    const workspaces = [...new Set(cron.jobs.map((j) => j.workspacePath))]
    const ofWs = workspaces.find((ws) => ws === historyOf.wsPath)
    const inWorkspace = cron.jobs.filter((j) => !ofWs || j.workspacePath === ofWs)
    const ofJob = inWorkspace.find((j) => j.id === historyOf.jobId)
    const rows = (ofJob ? [ofJob] : inWorkspace).map((j) => rowsOf(j, now))
    const newestFirst = (a: RunRow, b: RunRow): number => b.at - a.at
    const shown = [
      ...rows.flatMap((r) => r.open).sort(newestFirst),
      ...rows.flatMap((r) => r.past).sort(newestFirst)
    ]
    const jobLabel = (j: CronJob): string =>
      ofWs ? j.name : `${j.name} · ${scopeName(j.workspacePath)}`
    return (
      <div className="hist">
        <div className="inline">
          <select
            aria-label="Workspace"
            value={ofWs ?? ''}
            onChange={(e) => setHistoryOf({ wsPath: e.target.value || undefined })}
          >
            <option value="">All workspaces</option>
            {workspaces.map((ws) => (
              <option key={ws} value={ws}>
                {scopeName(ws)}
              </option>
            ))}
          </select>
          <select
            aria-label="Job"
            value={ofJob?.id ?? ''}
            onChange={(e) => setHistoryOf({ wsPath: ofWs, jobId: e.target.value || undefined })}
          >
            <option value="">All jobs</option>
            {inWorkspace.map((j) => (
              <option key={j.id} value={j.id}>
                {jobLabel(j)}
              </option>
            ))}
          </select>
        </div>
        {shown.length > 0 ? (
          <div className="hist-list">{shown.map(renderRow)}</div>
        ) : (
          <p className="field-hint">No runs yet.</p>
        )}
      </div>
    )
  }

  const header =
    (view === 'history' && !form ? 'Scheduled jobs' : `Scheduled jobs · ${basename(formWs)}`) +
    (form ? (form.mode === 'new' ? ' · new' : ' · edit') : '')

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal cronjobs"
        role="dialog"
        aria-label="Scheduled jobs"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <span>{header}</span>
          <span className="modal-close" onClick={onClose} aria-label="Close">
            <IconClose size={16} />
          </span>
        </div>
        <div className="modal-body">
          {form ? (
            renderForm()
          ) : (
            <>
              <div className="seg" role="group" aria-label="View">
                {VIEWS.map((v) => (
                  <button
                    key={v.view}
                    className={view === v.view ? 'on' : ''}
                    onClick={() => {
                      setHistoryOf({})
                      setView(v.view)
                    }}
                  >
                    {v.label}
                  </button>
                ))}
              </div>
              {view === 'history' ? (
                renderHistory()
              ) : (
                <>
                  {jobs.length > 0 && <div className="job-list">{jobs.map(renderCard)}</div>}
                  <button className="mini" onClick={newJob}>
                    ＋ New job
                  </button>
                </>
              )}
            </>
          )}
        </div>
        {form && (
          <div className="modal-foot">
            {form.mode === 'edit' && (
              <button
                className="mini danger"
                onClick={() => {
                  const id = form.id
                  closeForm()
                  void window.api.cron.delete(id)
                }}
              >
                Delete job and history
              </button>
            )}
            <span style={{ flex: 1 }} />
            <button className="mini" onClick={closeForm}>
              Cancel
            </button>
            <button className="btn-primary" disabled={!result.ok} onClick={() => void save()}>
              Save job
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
