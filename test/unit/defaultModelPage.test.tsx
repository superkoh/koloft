// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BackendId, OwnPick, Settings } from '../../src/shared/types'
import type { ModelChoices } from '../../src/shared/modelNames'
import type { JSX } from 'react'

const LISTED: Partial<Record<BackendId, ModelChoices>> = {
  codex: {
    models: [
      { id: 'sol', label: 'Sol', efforts: ['low', 'high'] },
      { id: 'luna', label: 'Luna', efforts: ['low', 'medium', 'high', 'xhigh'] }
    ],
    everyAccountListed: true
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

const { render, cleanup, fireEvent, screen, waitFor, act } = await import('@testing-library/react')
const { useStore } = await import('../../src/renderer/src/store')
const { DEFAULT_SETTINGS } = await import('../../src/shared/settingsOps')
const { DefaultModelSection } =
  await import('../../src/renderer/src/components/settings/DefaultModelSection')
const { SessionDefaultsDialog } =
  await import('../../src/renderer/src/components/SessionDefaultsDialog')
const { AssistRow } = await import('../../src/renderer/src/components/settings/AssistSection')
const { useAssistSetup } = await import('../../src/renderer/src/useAssistSetup')

function TitleJobRow(): JSX.Element {
  return (
    <AssistRow
      row="title"
      title="Name a new session"
      does="A short title."
      setup={useAssistSetup()}
    />
  )
}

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

describe('a saved model no account lists, and Pick again from the notice about it', () => {
  const scrolledTo: Element[] = []
  const readWorkspace = ANSWERS['.sessionDefaults.read']
  beforeEach(() => {
    scrolledTo.length = 0
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolledTo.push(this)
    }
    useStore.setState({ pickAgain: null })
  })
  afterEach(() => {
    ANSWERS['.sessionDefaults.read'] = readWorkspace
  })

  it('marks that agent’s Default model row red before it is opened, and no other row', async () => {
    useStore.setState((s) => ({
      settings: { ...s.settings, koloftPicks: { ...SAVED, codex: { model: 'gpt-6-astra' } } }
    }))
    render(<DefaultModelSection />)
    await waitFor(() => expect(rowButton('Codex').classList.contains('danger')).toBe(true))
    expect(rowButton('Claude').classList.contains('danger')).toBe(false)
    expect(rowButton('Antigravity').classList.contains('danger')).toBe(false)
  })

  it('does not mark a row red whose saved model the accounts list', async () => {
    render(<DefaultModelSection />)
    fireEvent.click(rowButton('Codex'))
    await waitFor(() => expect(models()).toEqual(['Default', 'Sol', 'Luna']))
    expect(rowButton('Codex').classList.contains('danger')).toBe(false)
  })

  it('opens the agent’s row in Settings ▸ Sessions and scrolls to it when the model was set there', async () => {
    useStore.setState((s) => ({
      settings: { ...s.settings, koloftPicks: { ...SAVED, codex: { model: 'gpt-6-astra' } } }
    }))
    render(<DefaultModelSection />)
    act(() => useStore.getState().openModelSetting({ at: 'koloft', backend: 'codex' }))
    await waitFor(() => expect(rowButton('Codex').getAttribute('aria-expanded')).toBe('true'))
    expect(rowButton('Claude').getAttribute('aria-expanded')).toBe('false')
    await waitFor(() => expect(scrolledTo).toContain(rowButton('Codex').closest('.set-row')))
    await waitFor(() =>
      expect(
        [...document.querySelectorAll('.set-row.child .bad')].map((l) => l.textContent)
      ).toEqual([expect.stringMatching(/^No Codex account has Astra\b/)])
    )
    expect(useStore.getState().pickAgain).toBeNull()
  })

  it('opens the workspace’s Session defaults on the agent named, its model field red, when the model was set there', async () => {
    ANSWERS['.sessionDefaults.read'] = async () => ({
      ok: true,
      defaults: { picks: { codex: { model: 'gpt-6-astra' } } }
    })
    render(<SessionDefaultsDialog wsPath="/ws/app" backend="codex" onClose={() => {}} />)
    await waitFor(() =>
      expect([...document.querySelectorAll('.field-hint.bad')].map((l) => l.textContent)).toEqual([
        expect.stringMatching(/^No Codex account has Astra\b/)
      ])
    )
  })
})

describe('an Assist small job’s row', () => {
  const listedCodex = LISTED.codex
  const titleRow = (): HTMLElement => screen.getByRole('button', { name: /^Name a new session: / })
  beforeEach(() => {
    Element.prototype.scrollIntoView = () => {}
    useStore.setState((s) => ({
      pickAgain: null,
      settings: { ...s.settings, assist: { rows: { title: { backend: 'codex' } } } }
    }))
  })
  afterEach(() => {
    LISTED.codex = listedCodex
  })

  it('is red, left on Default, while the model Koloft runs the job on is on no Codex account’s list', async () => {
    LISTED.codex = {
      models: [
        { id: 'sol', label: 'Sol', efforts: ['low', 'high'] },
        { id: 'astra', label: 'Astra', efforts: ['low', 'high'] }
      ],
      everyAccountListed: true
    }
    render(<TitleJobRow />)
    await waitFor(() => expect(titleRow().classList.contains('danger')).toBe(true))
  })

  it('is not red, left on Default, while an account lists the model Koloft runs the job on', async () => {
    render(<TitleJobRow />)
    fireEvent.click(titleRow())
    await waitFor(() => expect(models()).toEqual(['Default', 'Sol', 'Luna']))
    expect(titleRow().classList.contains('danger')).toBe(false)
  })

  it('opens when Pick again names it', async () => {
    render(<TitleJobRow />)
    act(() => useStore.getState().openModelSetting({ at: 'assist', row: 'title' }))
    await waitFor(() => expect(titleRow().getAttribute('aria-expanded')).toBe('true'))
    expect(useStore.getState().pickAgain).toBeNull()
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
