// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BackendId, OwnPick, Settings } from '../../src/shared/types'
import type { ModelChoices } from '../../src/shared/modelNames'

const LISTED: Partial<Record<BackendId, ModelChoices>> = {
  codex: {
    models: [
      { id: 'sol', label: 'Sol', efforts: ['low', 'high'] },
      { id: 'luna', label: 'Luna', efforts: ['low', 'medium', 'high', 'xhigh'] }
    ]
  },
  agy: { notListed: 'not read' }
}

const settingsSet: Partial<Settings>[] = []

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
  '.settings.set': async (patch) => {
    settingsSet.push(patch as Partial<Settings>)
  },
  '.sessionDefaults.read': async () => ({ ok: true, defaults: { picks: {} } })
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
const { DefaultModelSection } =
  await import('../../src/renderer/src/components/settings/DefaultModelSection')
const { SessionDefaultsDialog } =
  await import('../../src/renderer/src/components/SessionDefaultsDialog')

const SAVED: Partial<Record<BackendId, OwnPick>> = {
  claude: { model: 'opus', effort: 'high' },
  codex: { model: 'gpt-6.1-sol', effort: 'high' },
  agy: { model: 'gemini-4-argon' }
}

beforeEach(() => {
  settingsSet.length = 0
  useStore.setState({
    settings: {
      ...DEFAULT_SETTINGS,
      koloftPicks: SAVED,
      sessionMethods: {
        ...DEFAULT_SETTINGS.sessionMethods,
        enabled: { claude: true, codex: true, agy: true }
      }
    }
  })
})
afterEach(cleanup)

const rowButton = (agent: string): HTMLElement =>
  screen.getByRole('button', { name: new RegExp(`^${agent} default model: `) })
const chipRows = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>('.set-row.child .chips')
]
const texts = (row: HTMLElement, selector = 'button'): string[] =>
  [...row.querySelectorAll(selector)].map((b) => b.textContent ?? '')
const models = (): string[] => texts(chipRows()[0])
const litModel = (): string[] => texts(chipRows()[0], 'button.on')
const thinking = (): string[] => texts(chipRows()[1])
const litThinking = (): string[] => texts(chipRows()[1], 'button.on')
const savedPicks = (): Settings['koloftPicks'] | undefined =>
  settingsSet.filter((p) => p.koloftPicks).at(-1)?.koloftPicks

describe('Settings ▸ Sessions ▸ Default model uses the same picker as a workspace’s Session defaults', () => {
  it('names each agent’s saved model by its short label, so gpt-6.1-sol reads Sol', () => {
    render(<DefaultModelSection />)
    expect(rowButton('Claude').textContent).toBe('Opus · High')
    expect(rowButton('Codex').textContent).toBe('Sol · High')
    expect(rowButton('Antigravity').textContent).toBe('Argon')
  })

  it('offers Claude Opus, Sonnet, Haiku and Fable, and no box to type a model in', async () => {
    render(<DefaultModelSection />)
    fireEvent.click(rowButton('Claude'))
    await waitFor(() => expect(models()).toEqual(['Default', 'Opus', 'Sonnet', 'Haiku', 'Fable']))
    expect(litModel()).toEqual(['Opus'])
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('offers only the short names the Codex accounts list, lights Sol for a saved gpt-6.1-sol, and offers the thinking levels the list gives the model picked', async () => {
    render(<DefaultModelSection />)
    fireEvent.click(rowButton('Codex'))
    await waitFor(() => expect(models()).toEqual(['Default', 'Sol', 'Luna']))
    expect(litModel()).toEqual(['Sol'])
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(thinking()).toEqual(['Same as usual', 'Low', 'High'])
    expect(litThinking()).toEqual(['High'])
  })

  it('keeps the thinking level when the model picked takes it, and drops it when it does not', async () => {
    render(<DefaultModelSection />)
    fireEvent.click(rowButton('Codex'))
    await waitFor(() => expect(models()).toEqual(['Default', 'Sol', 'Luna']))

    fireEvent.click(screen.getByRole('button', { name: 'Luna' }))
    expect(savedPicks()?.codex).toEqual({ model: 'luna', effort: 'high' })
    expect(thinking()).toEqual(['Same as usual', 'Low', 'Medium', 'High', 'Extra high'])

    fireEvent.click(screen.getByRole('button', { name: 'Extra high' }))
    expect(savedPicks()?.codex).toEqual({ model: 'luna', effort: 'xhigh' })
    expect(litThinking()).toEqual(['Extra high'])

    fireEvent.click(screen.getByRole('button', { name: 'Sol' }))
    expect(savedPicks()?.codex).toEqual({ model: 'sol' })
    expect(litThinking()).toEqual(['Same as usual'])
    expect(savedPicks()?.claude).toEqual(SAVED.claude)
  })

  it('shows only Default and the saved model, lit and not red, with one grey line, when no Antigravity account’s list could be read', async () => {
    render(<DefaultModelSection />)
    fireEvent.click(rowButton('Antigravity'))
    await waitFor(() =>
      expect(screen.getByText('Koloft could not read the model list of any Antigravity account.'))
    )
    expect(models()).toEqual(['Default', 'Argon'])
    expect(litModel()).toEqual(['Argon'])
    expect(document.querySelector('.set-row.child .bad')).toBeNull()
  })
})

describe('a workspace’s Session defaults name Koloft’s default model by its short label', () => {
  it('Default = Settings ▸ Sessions ▸ Default model (now Sol) for a saved gpt-6.1-sol', async () => {
    render(<SessionDefaultsDialog wsPath="/ws/app" onClose={() => {}} />)
    await screen.findByText('Model')
    fireEvent.click(screen.getByRole('button', { name: 'Codex' }))
    await waitFor(() =>
      expect(
        screen.getByText('Default = Settings ▸ Sessions ▸ Default model (now Sol).')
      ).toBeTruthy()
    )
  })
})
