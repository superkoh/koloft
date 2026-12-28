// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  CONNECTOR_SECRET_MAX_BYTES,
  CONNECTOR_SECRET_TOO_LARGE,
  type ConnectorSecretSubmitResult
} from '@core/connector'
import { ConnectorSecretModal } from '../../src/renderer/src/components/ConnectorSecretModal'

afterEach(() => cleanup())

type Submit = (raw: string) => Promise<ConnectorSecretSubmitResult>

function dialog(onSubmit: Submit, overTerminalShown?: boolean) {
  return (
    <ConnectorSecretModal
      title="Connect Chat Service"
      hint="Paste it"
      placeholder="Paste key"
      acceptJsonFile
      submitLabel="Save key"
      onSubmit={onSubmit}
      onCancel={() => {}}
      overTerminalShown={overTerminalShown}
    />
  )
}

const keyField = (): HTMLInputElement => screen.getByPlaceholderText('Paste key')
const fileField = (): HTMLInputElement =>
  document.querySelector<HTMLInputElement>('input[type="file"]')!

function chooseFile(file: File): void {
  Object.defineProperty(fileField(), 'files', { configurable: true, value: [file] })
  fireEvent.change(fileField())
}

describe('the secure paste / import dialog', () => {
  it('a .json credentials file is read and sent to Koloft as it is', async () => {
    const onSubmit = vi.fn<Submit>(async () => ({
      ok: true,
      accountId: 'a',
      label: 'alice',
      mode: 'add'
    }))
    render(dialog(onSubmit))
    const json = '{"identityKey":"alice","token":"T0KEN"}'
    chooseFile(new File([json], 'creds.json', { type: 'application/json' }))
    await waitFor(() => expect(screen.getByText(/Loaded creds\.json/)).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Save key' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(json))
  })

  it('a file over 64 KB is refused before it is read', async () => {
    const onSubmit = vi.fn<Submit>()
    render(dialog(onSubmit))
    const big = new File(['x'.repeat(CONNECTOR_SECRET_MAX_BYTES + 1)], 'big.json')
    const read = vi.spyOn(big, 'text')
    chooseFile(big)
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(CONNECTOR_SECRET_TOO_LARGE)
    )
    expect(read).not.toHaveBeenCalled()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('pasted text over 64 KB in bytes is refused and never sent', async () => {
    const onSubmit = vi.fn<Submit>()
    render(dialog(onSubmit))
    fireEvent.change(keyField(), {
      target: { value: 'é'.repeat(CONNECTOR_SECRET_MAX_BYTES / 2 + 1) }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save key' }))
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe(CONNECTOR_SECRET_TOO_LARGE)
    )
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('over a terminal, a wrong key shows the error, the dialog stays and the key field has the keys again', async () => {
    const onSubmit = vi.fn<Submit>(async () => {
      keyField().blur()
      return { ok: false, error: 'That key belongs to someone else.' }
    })
    render(<div className="term-wrap">{dialog(onSubmit, true)}</div>)
    await waitFor(() => expect(document.activeElement).toBe(keyField()))
    fireEvent.change(keyField(), { target: { value: 'wrong' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save key' }))
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe('That key belongs to someone else.')
    )
    expect(screen.getByRole('dialog', { name: 'Connect Chat Service' })).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(keyField()))
  })

  it('over a terminal it never takes the keys from a field the owner is typing in, nor while another dialog is open', async () => {
    render(<textarea aria-label="Owner note" />)
    screen.getByLabelText('Owner note').focus()
    const holder = document.createElement('div')
    holder.className = 'term-wrap'
    document.body.appendChild(holder)
    render(dialog(vi.fn<Submit>(), true), { container: holder })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })
    expect(document.activeElement).toBe(screen.getByLabelText('Owner note'))
    cleanup()
    holder.remove()

    const other = document.createElement('div')
    other.className = 'modal-backdrop'
    const otherField = document.createElement('input')
    other.appendChild(otherField)
    document.body.appendChild(other)
    otherField.focus()
    const wrap = document.createElement('div')
    wrap.className = 'term-wrap'
    document.body.appendChild(wrap)
    render(dialog(vi.fn<Submit>(), true), { container: wrap })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })
    expect(document.activeElement).not.toBe(keyField())
    other.remove()
    wrap.remove()
  })
})
