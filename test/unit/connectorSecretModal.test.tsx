// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  CONNECTOR_SECRET_MAX_BYTES,
  CONNECTOR_SECRET_TOO_LARGE,
  type ConnectorIdentityField,
  type ConnectorPasteAskView,
  type ConnectorSecretSubmitResult
} from '@core/connector'
import {
  CONNECTOR_PASTE_OWNER_ASKS,
  ConnectorSecretModal
} from '../../src/renderer/src/components/ConnectorSecretModal'

afterEach(() => cleanup())

type Submit = (raw: string, identity?: string) => Promise<ConnectorSecretSubmitResult>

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

describe('the form of a service that wants an address and a key', () => {
  const KEY_PAGE = { label: 'Open the key page', url: 'https://acme.test/keys' }
  const openExternal = vi.fn()
  const addressField = (): HTMLInputElement => screen.getByPlaceholderText('you@acme.test')
  const connect = (): HTMLButtonElement => screen.getByRole('button', { name: 'Connect' })
  const saves = (): Submit => async () => ({ ok: true, accountId: 'a', label: 'a', mode: 'add' })

  const form = (onSubmit: Submit, identity: ConnectorIdentityField) => (
    <ConnectorSecretModal
      title="Connect a mailbox"
      hint="Paste it"
      placeholder="Paste key"
      acceptJsonFile={false}
      submitLabel="Connect"
      identity={identity}
      keyPage={KEY_PAGE}
      onSubmit={onSubmit}
      onCancel={() => {}}
    />
  )

  beforeEach(() => {
    openExternal.mockClear()
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { browser: { openExternal } }
    })
  })

  it('the owner starts in the address, can only submit once both are filled in, and both are handed over', async () => {
    const onSubmit = vi.fn(saves())
    render(form(onSubmit, { placeholder: 'you@acme.test' }))
    expect(document.activeElement).toBe(addressField())
    fireEvent.change(keyField(), { target: { value: 'the-key' } })
    expect(connect().disabled).toBe(true)
    fireEvent.change(addressField(), { target: { value: '  ' } })
    expect(connect().disabled).toBe(true)
    fireEvent.change(addressField(), { target: { value: 'sam@acme.test' } })
    fireEvent.click(connect())
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith('the-key', 'sam@acme.test'))
  })

  it('the page that gives the key opens in the system browser, and pressing its button submits nothing', () => {
    const onSubmit = vi.fn(saves())
    render(form(onSubmit, { placeholder: 'you@acme.test' }))
    fireEvent.change(addressField(), { target: { value: 'sam@acme.test' } })
    fireEvent.change(keyField(), { target: { value: 'the-key' } })
    fireEvent.click(screen.getByRole('button', { name: KEY_PAGE.label }))
    expect(openExternal.mock.calls).toEqual([[KEY_PAGE.url]])
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('a locked address cannot be changed: the owner starts in the key, and the address is handed over with it', async () => {
    const onSubmit = vi.fn(saves())
    render(form(onSubmit, { placeholder: 'you@acme.test', locked: 'sam@acme.test' }))
    expect(addressField().value).toBe('sam@acme.test')
    expect(addressField().disabled).toBe(true)
    expect(document.activeElement).toBe(keyField())
    fireEvent.change(keyField(), { target: { value: 'the-key' } })
    fireEvent.click(connect())
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith('the-key', 'sam@acme.test'))
  })

  it('standing over the terminal of the tab that asked, it has the same address, key and page button, and answers that ask with both', async () => {
    const ask: ConnectorPasteAskView = {
      id: 'ask-1',
      tabId: 'tab-asked',
      connectorId: 'mail-svc',
      connectorName: 'Mail Service',
      mode: 'add',
      title: 'Connect a mailbox',
      hint: 'Paste it',
      placeholder: 'Paste key',
      acceptJsonFile: false,
      submitLabel: 'Connect',
      identity: { placeholder: 'you@acme.test' },
      keyPage: KEY_PAGE
    }
    const submitPasteAsk = vi.fn().mockResolvedValue({ ok: false, error: 'Refused.' })
    Object.assign(window.api, {
      connectors: {
        listPasteAsks: async () => [ask],
        onPasteAsks: () => () => {},
        submitPasteAsk,
        cancelPasteAsk: vi.fn()
      }
    })
    function Terminal({ tabId }: { tabId: string }) {
      CONNECTOR_PASTE_OWNER_ASKS.useWatch(true)
      const over = CONNECTOR_PASTE_OWNER_ASKS.useOverTerminal(true)(tabId)
      return <div className="term-wrap">{over?.(true)}</div>
    }
    const other = render(<Terminal tabId="tab-other" />)
    await act(async () => {})
    expect(screen.queryByRole('dialog')).toBeNull()
    other.unmount()

    render(<Terminal tabId="tab-asked" />)
    await screen.findByRole('dialog', { name: 'Connect a mailbox' })
    fireEvent.click(screen.getByRole('button', { name: KEY_PAGE.label }))
    expect(openExternal).toHaveBeenCalledWith(KEY_PAGE.url)
    fireEvent.change(addressField(), { target: { value: 'sam@acme.test' } })
    fireEvent.change(keyField(), { target: { value: 'the-key' } })
    fireEvent.click(connect())
    await waitFor(() =>
      expect(submitPasteAsk).toHaveBeenCalledWith('ask-1', 'the-key', 'sam@acme.test')
    )
  })
})
