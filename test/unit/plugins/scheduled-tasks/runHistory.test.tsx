// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BACKEND_LABEL, SESSION_BACKENDS } from '../../../../src/shared/sessionBackend'
import { DEFAULT_SETTINGS } from '../../../../src/shared/settingsOps'
import type {
  BackendId,
  CronJob,
  CronSaveInput,
  CronState,
  LiveRun
} from '../../../../src/shared/types'

const HERE = '/ws/app'
const THERE = 'ssh://devbox/home/me/api'

const due = (daysAgo: number): number => Date.now() - daysAgo * 24 * 60 * 60_000

const job = (id: string, over: Partial<CronJob> = {}): CronJob => ({
  id,
  workspacePath: HERE,
  name: id,
  task: 'go',
  schedule: { kind: 'daily', at: '09:00' },
  permission: 'same',
  enabled: true,
  createdAt: 0,
  history: [],
  ...over
})

const JOBS: CronJob[] = [
  job('nightly', {
    history: [
      { dueAt: due(1), state: 'closed', sessionId: 's-nightly' },
      { dueAt: due(4), state: 'failed', note: 'no usable account' },
      { dueAt: due(5), state: 'skipped', count: 1 },
      { dueAt: due(6), state: 'missed' }
    ]
  }),
  job('one shot', {
    workspacePath: THERE,
    schedule: { kind: 'once', date: '2026-01-02', at: '10:00' },
    enabled: false,
    leftTheList: true,
    history: [{ dueAt: due(2), state: 'finished', sessionId: 's-shot' }]
  }),
  job('hourly', { workspacePath: THERE })
]
const OPEN: LiveRun = {
  jobId: 'hourly',
  tabId: 'tab-hourly',
  state: 'done',
  sessionId: 's-hourly',
  startedAt: due(3),
  dueAt: due(3)
}
const STATE: CronState = { jobs: JOBS, live: [OPEN], folders: {}, notes: {} }

const planned: string[] = []
const deleted: string[] = []
const ranNow: string[] = []
const saved: CronSaveInput[] = []

function stillWaiting(): unknown {
  const never: unknown = Object.assign(() => {}, {
    then: () => never,
    catch: () => never,
    finally: () => never
  })
  return never
}

const ANSWERS: Record<string, (...args: unknown[]) => unknown> = {
  '.cron.list': async () => STATE,
  '.cron.skills': async () => [],
  '.cron.trusted': async () => true,
  '.cron.delete': async (id) => void deleted.push(id as string),
  '.cron.runNow': async (id) => void ranNow.push(id as string),
  '.cron.save': async (input) => {
    saved.push(input as CronSaveInput)
    return { ok: true }
  },
  '.sessions.resumePlan': async (id) => {
    planned.push(id as string)
    return { action: 'unavailable', reason: 'not-found' }
  }
}

function api(path: string): unknown {
  return new Proxy(function () {}, {
    get: (_t, k) => (k === 'then' ? undefined : api(`${path}.${String(k)}`)),
    apply: (_t, _this, args: unknown[]) => (ANSWERS[path] ?? stillWaiting)(...args)
  })
}
;(window as unknown as { api: unknown }).api = api('')

const { act, render, cleanup, fireEvent, screen, waitFor, within } =
  await import('@testing-library/react')
const { useStore } = await import('../../../../src/renderer/src/store')
const { CronJobsDialog } =
  await import('../../../../src/plugins/scheduled-tasks/renderer/CronJobsDialog')
const { setCron } = await import('../../../../src/plugins/scheduled-tasks/renderer/state')

let closed = 0

beforeEach(() => {
  setCron(STATE)
  useStore.setState({
    tabs: [{ id: OPEN.tabId, kind: 'claude', title: 'hourly', cwd: '/ws', alive: true }],
    sessions: [],
    workspaceRows: [],
    activeTabId: null,
    toast: null
  })
})

afterEach(() => {
  cleanup()
  closed = 0
  for (const list of [planned, deleted, ranNow, saved]) list.length = 0
})

function openDialog(over: { initialJobId?: string } = {}): void {
  render(<CronJobsDialog wsPath={HERE} onClose={() => void closed++} {...over} />)
}

const openHistory = (): void => {
  openDialog()
  fireEvent.click(screen.getByRole('button', { name: 'History' }))
}

const rows = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('.hist-row')]
const jobsShown = (): (string | null)[] =>
  rows().map((r) => r.querySelector('.hist-job')!.textContent)
const rowSaying = (words: string): HTMLElement => {
  const found = rows().filter((r) => r.textContent!.includes(words))
  expect(found).toHaveLength(1)
  return found[0]
}
const options = (label: string): (string | null)[] =>
  [...screen.getByRole('combobox', { name: label }).querySelectorAll('option')].map(
    (o) => o.textContent
  )
const pick = (label: string, value: string): void => {
  fireEvent.change(screen.getByRole('combobox', { name: label }), { target: { value } })
}
const picked = (label: string): string | undefined =>
  screen.getByRole<HTMLSelectElement>('combobox', { name: label }).selectedOptions[0]?.text
const jobsGone = (gone: (j: CronJob) => boolean): void =>
  act(() => setCron({ ...STATE, jobs: JOBS.filter((j) => !gone(j)) }))

describe('the two views of Scheduled jobs', () => {
  it('opens on Jobs: this workspace’s jobs without the one-time ones that ran, no history under them, and the job it was opened for marked', () => {
    setCron({
      ...STATE,
      jobs: [...JOBS, { ...JOBS[1], id: 'ran here', workspacePath: HERE }, job('weekly')]
    })
    openDialog({ initialJobId: 'weekly' })
    const names = (of: string): (string | null)[] =>
      [...document.querySelectorAll(`${of} .job-name`)].map((n) => n.textContent)
    expect(names('.job-row')).toEqual(['nightly', 'weekly'])
    expect(names('.job-row.on')).toEqual(['weekly'])
    expect(rows()).toEqual([])
  })

  it('History shows the runs of every workspace, each with its own, the open ones first and then the newest first', () => {
    openHistory()
    expect(jobsShown()).toEqual(['hourly', 'nightly', 'one shot', 'nightly', 'nightly', 'nightly'])
    expect(rows().map((r) => r.querySelector('.hist-under')!.textContent)).toEqual([
      'api',
      'app',
      'api · once',
      'app',
      'app',
      'app'
    ])
  })

  it('a run that went to sleep has the green dot only when it was done', () => {
    setCron({
      ...STATE,
      live: [],
      jobs: [
        job('nightly', {
          history: [
            { dueAt: due(1), state: 'slept' },
            { dueAt: due(2), state: 'slept-unfinished' }
          ]
        })
      ]
    })
    openHistory()
    expect(
      rows().map((r) => [
        r.querySelector('.hist-state')!.textContent!.trim(),
        !!r.querySelector('.hist-state .dot.ok')
      ])
    ).toEqual([
      ['Done — went to sleep', true],
      ['Went to sleep', false]
    ])
  })

  it('its pickers narrow it to one workspace, then to one job of that workspace, and picking another workspace drops the job', () => {
    openHistory()
    pick('Workspace', THERE)
    expect(jobsShown()).toEqual(['hourly', 'one shot'])
    expect(options('Job')).toEqual(['All jobs', 'one shot', 'hourly'])
    pick('Job', 'one shot')
    expect(jobsShown()).toEqual(['one shot'])
    pick('Workspace', HERE)
    expect(jobsShown()).toEqual(['nightly', 'nightly', 'nightly', 'nightly'])
    pick('Workspace', '')
    expect(jobsShown()).toHaveLength(6)
  })

  it('once the job the picker is set to is deleted, the runs of the other jobs show again', () => {
    openHistory()
    pick('Workspace', THERE)
    pick('Job', 'one shot')
    jobsGone((j) => j.name === 'one shot')
    expect(picked('Job')).toBe('All jobs')
    expect(jobsShown()).toEqual(['hourly'])
  })

  it.each([
    ['the workspace the dialog was opened for', HERE, ['hourly', 'one shot']],
    ['another workspace', THERE, ['nightly', 'nightly', 'nightly', 'nightly']]
  ])(
    'once the last job of %s is deleted while the pickers are set to it, the runs of the other workspaces show again',
    (_which, ws, others) => {
      openHistory()
      pick('Workspace', ws)
      jobsGone((j) => j.workspacePath === ws)
      expect(jobsShown()).toEqual(others)
      expect([picked('Workspace'), picked('Job')]).toEqual(['All workspaces', 'All jobs'])
    }
  )

  it('a click on a job’s card shows that job’s history, and History again shows every job', () => {
    openDialog()
    fireEvent.click(screen.getByText('nightly'))
    expect(jobsShown()).toEqual(['nightly', 'nightly', 'nightly', 'nightly'])
    fireEvent.click(screen.getByRole('button', { name: 'History' }))
    expect(jobsShown()).toHaveLength(6)
  })
})

describe('a click on a run in History', () => {
  it('goes to the open tab of a run still open, and closes the dialog', () => {
    openHistory()
    fireEvent.click(rowSaying('Done — waiting for you'))
    expect(useStore.getState().activeTabId).toBe('tab-hourly')
    expect(closed).toBe(1)
    expect(planned).toEqual([])
  })

  it('resumes the session of a run that is over, closes the dialog, and says so when the session can no longer be found', async () => {
    openHistory()
    fireEvent.click(rowSaying('Done — closed itself'))
    expect(closed).toBe(1)
    await waitFor(() =>
      expect(useStore.getState().toast).toBe('This session can no longer be found.')
    )
    expect(planned).toEqual(['s-shot'])
  })

  it('does nothing on a run that never had a session: missed, skipped, could not start', () => {
    openHistory()
    for (const words of ['Missed', 'Skipped', 'Could not start']) fireEvent.click(rowSaying(words))
    expect(closed).toBe(0)
    expect(planned).toEqual([])
  })
})

describe('the History row of a one-time job that left the list', () => {
  const shot = (): ReturnType<typeof within> => within(rowSaying('Done — closed itself'))

  it('has Run now, Edit and Delete, which a run of a listed job has not', () => {
    openHistory()
    expect(shot().getByRole('button', { name: 'Edit one shot' })).toBeTruthy()
    for (const row of rows().filter((r) => !r.textContent!.includes('one shot')))
      expect(within(row).queryAllByRole('button')).toEqual([])
    fireEvent.click(shot().getByRole('button', { name: 'Run one shot now' }))
    expect(ranNow).toEqual(['one shot'])
    expect(planned).toEqual([])
    expect(closed).toBe(0)
  })

  it.each([
    ['', () => {}],
    [
      ', even when someone else deleted the job while the form was open',
      () => {
        fireEvent.change(screen.getByLabelText('on'), { target: { value: '2099-01-02' } })
        jobsGone((j) => j.name === 'one shot')
      }
    ]
  ])(
    'Edit keeps the job in its own workspace, not the one the dialog was opened for%s',
    async (_also, meanwhile) => {
      openHistory()
      fireEvent.click(shot().getByRole('button', { name: 'Edit one shot' }))
      fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), {
        target: { value: 'renamed' }
      })
      meanwhile()
      fireEvent.click(screen.getByRole('button', { name: 'Save job' }))
      await waitFor(() => expect(saved).toHaveLength(1))
      expect(saved[0]).toMatchObject({ name: 'renamed', workspacePath: THERE })
    }
  )

  it('Delete asks first, saying the history goes too, and neither answer opens the session', () => {
    openHistory()
    fireEvent.click(shot().getByRole('button', { name: 'Delete one shot' }))
    expect(shot().getByText('Delete this job and its history? Its sessions are kept.')).toBeTruthy()
    fireEvent.click(shot().getByRole('button', { name: 'Keep' }))
    expect(deleted).toEqual([])
    fireEvent.click(shot().getByRole('button', { name: 'Delete one shot' }))
    fireEvent.click(shot().getByRole('button', { name: 'Delete' }))
    expect(deleted).toEqual(['one shot'])
    expect(closed).toBe(0)
    expect(planned).toEqual([])
  })
})

describe('the permission a new job is given', () => {
  const SAME = 'Same as my other sessions'
  const MAY_EDIT = 'Let it edit files without asking'
  const NEVER_ASK = 'Never ask'
  const ASKS_BEFORE_COMMANDS_WHEN_IT_MAY_EDIT: Record<BackendId, boolean> = {
    claude: false,
    codex: false,
    agy: true
  }
  const commandsStillAskIn = (agent: string): RegExp =>
    new RegExp(
      `^${agent} still asks before it runs a command.*"${NEVER_ASK}".*"${SAME}" with Skip permission prompts on in Settings ▸ Accounts`
    )

  const choose = (chip: string): void =>
    void fireEvent.click(screen.getByRole('button', { name: chip }))
  const linesUnderPermissions = (): string[] =>
    [
      ...screen.getByRole('button', { name: NEVER_ASK }).closest('.fcol')!.querySelectorAll('p')
    ].map((p) => p.textContent!)

  it.each([
    ['off', false, (agent: string) => `${agent} asks before risky steps`],
    ['on', true, () => 'skips all permission checks']
  ])(
    'with Skip permission prompts %s, says that commands still ask, and what to pick instead, in place of what the other sessions do, only while the job may edit files and runs in an agent that asks before commands even then',
    (_onOrOff, skipPermissions, otherSessions) => {
      useStore.setState({
        settings: {
          ...DEFAULT_SETTINGS,
          skipPermissions,
          sessionMethods: {
            ...DEFAULT_SETTINGS.sessionMethods,
            enabled: { claude: true, codex: true, agy: true }
          }
        }
      })
      openDialog()
      choose('＋ New job')
      choose(MAY_EDIT)
      for (const agent of [...SESSION_BACKENDS, ...SESSION_BACKENDS]) {
        const name = BACKEND_LABEL[agent]
        const usual = [
          expect.stringMatching(
            `^Today that means: ${otherSessions(name)}.*"Never ask" can change files anywhere`
          )
        ]
        choose(name)
        expect(linesUnderPermissions(), name).toEqual(
          ASKS_BEFORE_COMMANDS_WHEN_IT_MAY_EDIT[agent]
            ? [
                expect.stringMatching(commandsStillAskIn(name)),
                expect.stringMatching(/^"Never ask" can change files anywhere/)
              ]
            : usual
        )
        for (const permission of [NEVER_ASK, SAME]) {
          choose(permission)
          expect(linesUnderPermissions(), `${name}, ${permission}`).toEqual(usual)
        }
        choose(MAY_EDIT)
      }
    }
  )
})
