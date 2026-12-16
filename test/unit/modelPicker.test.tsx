// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState, type JSX } from 'react'
import type { ModelChoices } from '../../src/shared/modelNames'
import type { BackendId } from '../../src/shared/types'

type Answer = (backend: BackendId, waitForTheAccounts: boolean) => Promise<ModelChoices>

let answer: Answer
const asked: string[] = []

;(window as unknown as { api: unknown }).api = {
  models: {
    choices: (backend: BackendId, wait: boolean) => {
      asked.push(`${backend} ${wait ? 'waits' : 'at once'}`)
      return answer(backend, wait)
    }
  }
}

const listedBy =
  (everyAccountListed: boolean) =>
  (...labels: string[]): ModelChoices => ({
    models: labels.map((label) => ({
      id: label.toLowerCase().replace(' ', '-'),
      label,
      efforts: ['low', 'high']
    })),
    everyAccountListed
  })

const offered = listedBy(true)
const offeredBySomeAccounts = listedBy(false)

async function freshPicker() {
  vi.resetModules()
  const { ModelAndThinking } = await import('../../src/renderer/src/components/ModelAndThinking')
  const { useModelChoices } = await import('../../src/renderer/src/useModelChoices')
  return function Picker({
    backend,
    saved,
    unsetModelRuns
  }: {
    backend: BackendId
    saved: string
    unsetModelRuns?: string
  }): JSX.Element {
    const [model, setModel] = useState(saved)
    const choices = useModelChoices(backend)
    return (
      <div className="fgrid">
        <ModelAndThinking
          choices={choices}
          model={model}
          unsetModel="Default"
          unsetModelRuns={unsetModelRuns}
          onModel={setModel}
          efforts={choices.effortsOf(model || undefined)}
          effort=""
          unsetEffort="Same as usual"
          onEffort={() => {}}
          effortHint=""
        />
      </div>
    )
  }
}

const modelRow = (): HTMLElement => document.querySelectorAll<HTMLElement>('.chips')[0]
const buttons = (): string[] =>
  [...modelRow().querySelectorAll('button')].map((b) => b.textContent ?? '')
const lit = (): string[] =>
  [...modelRow().querySelectorAll('button.on')].map((b) => b.textContent ?? '')
const gone = (): string[] =>
  [...modelRow().querySelectorAll('button.gone')].map((b) => b.textContent ?? '')
const hints = (): Element[] => [...document.querySelectorAll('.field-hint')]
const redLines = (): string[] =>
  hints()
    .filter((h) => h.classList.contains('bad'))
    .map((h) => h.textContent ?? '')

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
}

beforeEach(() => {
  asked.length = 0
  answer = async () => ({ notListed: 'not read' })
})
afterEach(cleanup)

describe('the model buttons of every picker — workspace defaults, a scheduled job, an Assist job, the butler', () => {
  it('offer Claude’s Opus, Sonnet, Haiku and Fable, and no Other… box, without reading any account', async () => {
    const Picker = await freshPicker()
    render(<Picker backend="claude" saved="" />)
    await settle()
    expect(buttons()).toEqual(['Default', 'Opus', 'Sonnet', 'Haiku', 'Fable'])
    expect(lit()).toEqual(['Default'])
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(asked).toEqual([])
  })

  it('offer the short names the accounts list, no Other… box, and light Sol for a saved gpt-6.1-sol', async () => {
    answer = async () => offered('Sol', 'Luna')
    const Picker = await freshPicker()
    render(<Picker backend="codex" saved="gpt-6.1-sol" />)
    await settle()
    expect(buttons()).toEqual(['Default', 'Sol', 'Luna'])
    expect(lit()).toEqual(['Sol'])
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('show a saved model that no account lists, once every account’s list was read, as one more lit button under its short name, in red with a red line naming it, until another is picked', async () => {
    answer = async () => offered('Neon', 'Hydrogen')
    const Picker = await freshPicker()
    render(<Picker backend="agy" saved="gemini-4-argon" />)
    await settle()
    expect(buttons()).toEqual(['Default', 'Neon', 'Hydrogen', 'Argon'])
    expect(lit()).toEqual(['Argon'])
    expect(gone()).toEqual(['Argon'])
    expect(redLines()).toEqual([expect.stringMatching(/^No Antigravity account has Argon\b/)])
    fireEvent.click(screen.getByRole('button', { name: 'Neon' }))
    expect(buttons()).toEqual(['Default', 'Neon', 'Hydrogen'])
    expect(lit()).toEqual(['Neon'])
    expect(gone()).toEqual([])
    expect(redLines()).toEqual([])
  })

  it('show a saved model named with its thinking level without red when the lists have that model', async () => {
    answer = async () => offered('Neon', 'Hydrogen')
    const Picker = await freshPicker()
    render(<Picker backend="agy" saved="gemini-4-neon-high" />)
    await settle()
    expect(gone()).toEqual([])
    expect(redLines()).toEqual([])
  })

  it('name a saved model with its thinking level, that no account lists, by its family alone in the red line', async () => {
    answer = async () => offered('Neon', 'Hydrogen')
    const Picker = await freshPicker()
    render(<Picker backend="agy" saved="gemini-4-argon-low" />)
    await settle()
    expect(redLines()).toEqual([expect.stringMatching(/^No Antigravity account has Argon\./)])
  })

  it('show a saved model no list has without red while some account’s list could not be read, as that account may have it', async () => {
    answer = async () => offeredBySomeAccounts('Neon', 'Hydrogen')
    const Picker = await freshPicker()
    render(<Picker backend="agy" saved="gemini-4-argon" />)
    await settle()
    expect(lit()).toEqual(['Argon'])
    expect(gone()).toEqual([])
    expect(redLines()).toEqual([])
  })

  it('stop showing a saved model red once a list read again has it', async () => {
    answer = async () => offered('Neon', 'Hydrogen')
    const Picker = await freshPicker()
    const first = render(<Picker backend="agy" saved="gemini-4-argon" />)
    await settle()
    expect(redLines()).toHaveLength(1)
    first.unmount()
    answer = async () => offered('Neon', 'Hydrogen', 'Argon')
    render(<Picker backend="agy" saved="gemini-4-argon" />)
    await settle()
    expect(lit()).toEqual(['Argon'])
    expect(gone()).toEqual([])
    expect(redLines()).toEqual([])
  })

  it('show Default red, with a red line, when the field is left on Default and the model Koloft runs for it is on no account’s list', async () => {
    answer = async () => offered('Sol', 'Astra')
    const Picker = await freshPicker()
    render(<Picker backend="codex" saved="" unsetModelRuns="gpt-6-luna" />)
    await settle()
    expect(lit()).toEqual(['Default'])
    expect(gone()).toEqual(['Default'])
    expect(redLines()).toEqual([expect.stringMatching(/^No Codex account has Luna\b/)])
    fireEvent.click(screen.getByRole('button', { name: 'Sol' }))
    expect(gone()).toEqual([])
    expect(redLines()).toEqual([])
  })

  it('show Default without red when the model Koloft runs for it is on an account’s list', async () => {
    answer = async () => offered('Sol', 'Luna')
    const Picker = await freshPicker()
    render(<Picker backend="codex" saved="" unsetModelRuns="gpt-6-luna" />)
    await settle()
    expect(gone()).toEqual([])
    expect(redLines()).toEqual([])
  })

  it('never show a Claude model red, as Claude lists no models', async () => {
    const Picker = await freshPicker()
    render(<Picker backend="claude" saved="mistral" />)
    await settle()
    expect(gone()).toEqual([])
    expect(redLines()).toEqual([])
  })

  it('offer Antigravity’s other makers’ models under their short names', async () => {
    answer = async () => offered('Neon', 'Claude Opus', 'Claude Sonnet')
    const Picker = await freshPicker()
    render(<Picker backend="agy" saved="claude-opus" />)
    await settle()
    expect(buttons()).toEqual(['Default', 'Neon', 'Claude Opus', 'Claude Sonnet'])
    expect(lit()).toEqual(['Claude Opus'])
  })

  it('show only Default and the saved model, with one grey line, when no account of the agent is on and signed in', async () => {
    answer = async () => ({ notListed: 'no account' })
    const Picker = await freshPicker()
    render(<Picker backend="codex" saved="gpt-6.1-sol" />)
    await settle()
    expect(buttons()).toEqual(['Default', 'Sol'])
    expect(lit()).toEqual(['Sol'])
    const line = hints().filter((h) => /account/.test(h.textContent ?? ''))
    expect(line.map((h) => h.textContent)).toEqual([
      'No Codex account is on and signed in — Settings ▸ Accounts.'
    ])
    expect(line[0].classList.contains('bad')).toBe(false)
  })

  it('show only Default and the saved model, with one grey line, when no account’s list could be read', async () => {
    answer = async () => ({ notListed: 'not read' })
    const Picker = await freshPicker()
    render(<Picker backend="agy" saved="" />)
    await settle()
    expect(buttons()).toEqual(['Default'])
    const line = hints().filter((h) => /account/.test(h.textContent ?? ''))
    expect(line.map((h) => h.textContent)).toEqual([
      'Koloft could not read the model list of any Antigravity account.'
    ])
    expect(line[0].classList.contains('bad')).toBe(false)
  })

  it('say they are being read when no list was ever read, then show the list once it is read; opened again, show that list at once and the new one when the read in the background finishes', async () => {
    let finish: (choices: ModelChoices) => void = () => {}
    answer = (_b, wait) =>
      wait
        ? new Promise((resolve) => {
            finish = resolve
          })
        : Promise.resolve({ notListed: 'reading' })
    const Picker = await freshPicker()
    const first = render(<Picker backend="codex" saved="" />)
    await settle()
    expect(buttons()).toEqual(['Default'])
    expect(hints().some((h) => /Reading/.test(h.textContent ?? ''))).toBe(true)
    await act(async () => finish(offered('Sol')))
    expect(buttons()).toEqual(['Default', 'Sol'])
    expect(hints().some((h) => /Reading/.test(h.textContent ?? ''))).toBe(false)
    first.unmount()

    render(<Picker backend="codex" saved="" />)
    expect(buttons()).toEqual(['Default', 'Sol'])
    await settle()
    expect(buttons()).toEqual(['Default', 'Sol'])
    await act(async () => finish(offered('Sol', 'Nova')))
    expect(buttons()).toEqual(['Default', 'Sol', 'Nova'])
  })
})
