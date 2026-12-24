// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  InstructionsAskDialog,
  WorkspaceProjectSettingsDialog
} from '../../src/renderer/src/components/InstructionsChange'
import {
  START_WITHOUT_THEM,
  USE_THEM,
  type ProjectSettingsAskView
} from '../../src/plugins/sessions/shared/projectSettingsAsk'

const ask = (id = 'ask-1'): ProjectSettingsAskView => ({
  id,
  tabId: 't1',
  agent: 'codex',
  project: `project of ${id}`,
  projectKey: '/work/app',
  usesThem: false,
  settings: [{ kind: 'Folders', from: '.codex/config.toml', text: 'writable_roots = ["/data"]' }],
  offWithoutThem: 'What is off.',
  startsAgainAfterANoToo: false
})

let fromTheSession: ReturnType<typeof vi.fn>
let fromTheMenu: ReturnType<typeof vi.fn>

beforeEach(() => {
  fromTheSession = vi.fn(async () => {})
  fromTheMenu = vi.fn(async () => {})
  Object.assign(window, {
    api: { instructionAsks: { answer: fromTheSession }, projectSettings: { answer: fromTheMenu } }
  })
})
afterEach(cleanup)

const press = (button: string): void => void fireEvent.click(screen.getByText(button))
const cross = (): void => void fireEvent.click(screen.getByLabelText('Close'))
const escapeWhereTheKeysAre = (): void =>
  void fireEvent.keyDown(document.activeElement!, { key: 'Escape' })

// ADR-0068
describe('the question about a project’s own settings', () => {
  function overATerminalBeingTypedIn(): ReturnType<typeof vi.fn> {
    const answered = vi.fn()
    const tab = (open: boolean): React.JSX.Element => (
      <div className="term-wrap">
        <textarea aria-label="terminal" />
        {open && <InstructionsAskDialog ask={ask()} shown answered={answered} />}
      </div>
    )
    const { rerender } = render(tab(false))
    screen.getByLabelText('terminal').focus()
    rerender(tab(true))
    return answered
  }

  it('opening while the owner types in the terminal takes the keys and gives them to none of its buttons, so an Enter or a space on its way answers nothing', () => {
    overATerminalBeingTypedIn()
    expect(document.activeElement).toBe(screen.getByRole('dialog'))
    expect(fromTheSession).not.toHaveBeenCalled()
  })

  it.each([
    { act: () => press(USE_THEM), by: 'its yes button', agreed: true },
    { act: () => press(START_WITHOUT_THEM), by: 'its no button', agreed: false },
    { act: escapeWhereTheKeysAre, by: 'Escape', agreed: false },
    { act: cross, by: 'the cross', agreed: false }
  ])('over a session, $by answers it, agreed: $agreed', async ({ act, agreed }) => {
    const answered = overATerminalBeingTypedIn()
    act()
    expect(fromTheSession.mock.calls).toEqual([['ask-1', agreed]])
    await waitFor(() => expect(answered.mock.calls).toEqual([[agreed]]))
  })

  it.each([
    ['Escape, heard without a click in the window first', escapeWhereTheKeysAre],
    ['the cross', cross]
  ])('opened from the workspace’s menu, %s only closes it', async (_, act) => {
    const done = vi.fn()
    render(<WorkspaceProjectSettingsDialog asks={[ask()]} onDone={done} />)
    act()
    await waitFor(() => expect(done).toHaveBeenCalledOnce())
    expect(fromTheMenu).not.toHaveBeenCalled()
  })

  it('opened from the workspace’s menu, a button is an answer, and the next agent’s question follows', async () => {
    const done = vi.fn()
    render(<WorkspaceProjectSettingsDialog asks={[ask('first'), ask('second')]} onDone={done} />)
    press(START_WITHOUT_THEM)
    await waitFor(() => expect(fromTheMenu.mock.calls).toEqual([['first', false]]))
    await screen.findByText('project of second')
    press(USE_THEM)
    expect(fromTheMenu).toHaveBeenLastCalledWith('second', true)
    await waitFor(() => expect(done).toHaveBeenCalled())
  })
})
