// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import type {
  BackendId,
  CronJob,
  CronSaveInput,
  SessionDefaultsDraft
} from '../../src/shared/types'
import type { ModelChoices } from '../../src/shared/modelNames'

const LISTED: Partial<Record<BackendId, ModelChoices>> = {
  codex: {
    models: [
      { id: 'sol', label: 'Sol', efforts: ['low', 'high'] },
      { id: 'luna', label: 'Luna', efforts: ['low', 'high'] }
    ]
  },
  agy: { models: [{ id: 'neon', label: 'Neon', efforts: ['low', 'high'] }] }
}

const SAVED_PICKS = {
  claude: { model: 'glm-4.6' },
  codex: { model: 'gpt-6.1-sol', effort: 'high' as const },
  agy: { model: 'gemini-4-neon-high', effort: 'high' as const }
}

const job = (id: string, backend: BackendId, model: string, effort?: 'high'): CronJob => ({
  id,
  workspacePath: '/ws/app',
  name: `Job ${id}`,
  task: '/report',
  schedule: { kind: 'daily', at: '09:00' },
  backend,
  model,
  ...(effort && { effort }),
  permission: 'same',
  enabled: true,
  createdAt: Number(id),
  history: []
})

const JOBS = [
  job('1', 'claude', 'glm-4.6'),
  job('2', 'codex', 'gpt-6.1-sol', 'high'),
  job('3', 'agy', 'gemini-4-neon-high', 'high')
]

const written: SessionDefaultsDraft[] = []
const savedJobs: CronSaveInput[] = []

function stillWaiting(): unknown {
  const never: unknown = Object.assign(() => {}, {
    then: () => never,
    catch: () => never,
    finally: () => never
  })
  return never
}

const ANSWERS: Record<string, (...args: unknown[]) => unknown> = {
  '.models.choices': async (backend) => LISTED[backend as BackendId] ?? { notListed: 'not read' },
  '.sessionDefaults.read': async () => ({ ok: true, defaults: { picks: SAVED_PICKS } }),
  '.sessionDefaults.write': async (_ws, draft) => {
    written.push(draft as SessionDefaultsDraft)
    return { ok: true }
  },
  '.cron.list': async () => ({ jobs: JOBS, live: [], folders: {}, notes: {} }),
  '.cron.save': async (input) => {
    savedJobs.push(input as CronSaveInput)
    return { ok: true }
  },
  '.cron.skills': async () => [],
  '.cron.trusted': async () => true
}

function api(path: string): unknown {
  return new Proxy(function () {}, {
    get: (_t, k) => (k === 'then' ? undefined : api(`${path}.${String(k)}`)),
    apply: (_t, _this, args: unknown[]) => (ANSWERS[path] ?? stillWaiting)(...args)
  })
}
;(window as unknown as { api: unknown }).api = api('')

const { render, cleanup, fireEvent, screen, waitFor } = await import('@testing-library/react')
const { useStore } = await import('../../src/renderer/src/store')
const { DEFAULT_SETTINGS } = await import('../../src/shared/settingsOps')
const { SessionDefaultsDialog } =
  await import('../../src/renderer/src/components/SessionDefaultsDialog')
const { CronJobsDialog } = await import('../../src/plugins/scheduled-tasks/renderer/CronJobsDialog')

useStore.setState({
  settings: {
    ...DEFAULT_SETTINGS,
    sessionMethods: {
      ...DEFAULT_SETTINGS.sessionMethods,
      enabled: { claude: true, codex: true, agy: true }
    }
  }
})

afterEach(() => {
  cleanup()
  written.length = 0
  savedJobs.length = 0
})

const lit = (): string[] =>
  [...document.querySelectorAll('.chip.on')].map((c) => c.textContent ?? '')

const chip = (name: string): HTMLElement => {
  const found = [...document.querySelectorAll<HTMLElement>('.chip')].filter(
    (c) => c.textContent === name
  )
  expect(found).toHaveLength(1)
  return found[0]
}

describe('a saved model the owner does not touch stays exactly as it was saved', () => {
  it('in a workspace’s Session defaults saved without clicking a model, while gpt-6.1-sol lights Sol', async () => {
    render(<SessionDefaultsDialog wsPath="/ws/app" onClose={() => {}} />)
    await screen.findByText('Model')
    fireEvent.click(chip('Codex'))
    await waitFor(() => expect(lit()).toContain('Sol'))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(written).toHaveLength(1))
    expect(written[0].picks).toEqual(SAVED_PICKS)
  })

  it('in a workspace’s Session defaults, clicking a model stores that model’s short name', async () => {
    render(<SessionDefaultsDialog wsPath="/ws/app" onClose={() => {}} />)
    await screen.findByText('Model')
    fireEvent.click(chip('Codex'))
    await waitFor(() => expect(lit()).toContain('Sol'))
    fireEvent.click(chip('Luna'))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(written).toHaveLength(1))
    expect(written[0].picks.codex?.model).toBe('luna')
    expect(written[0].picks.agy).toEqual(SAVED_PICKS.agy)
  })

  for (const saved of JOBS)
    it(`in a scheduled job on ${saved.backend} edited and saved without clicking a model: ${saved.model}`, async () => {
      render(<CronJobsDialog wsPath="/ws/app" onClose={() => {}} />)
      fireEvent.click(await screen.findByRole('button', { name: `Edit ${saved.name}` }))
      if (saved.backend === 'codex') await waitFor(() => expect(lit()).toContain('Sol'))
      fireEvent.click(screen.getByRole('button', { name: 'Save job' }))
      await waitFor(() => expect(savedJobs).toHaveLength(1))
      expect(savedJobs[0]).toMatchObject({ id: saved.id, model: saved.model })
      expect(savedJobs[0].effort).toBe(saved.effort)
    })
})
