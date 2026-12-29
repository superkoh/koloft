import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
  type JSX
} from 'react'
import { createPortal } from 'react-dom'
import { create } from 'zustand'
import {
  CONNECTOR_SECRET_MAX_BYTES,
  CONNECTOR_SECRET_TOO_LARGE,
  connectorSecretTooLarge,
  type ConnectorIdentityField,
  type ConnectorKeyPage,
  type ConnectorPasteAskView,
  type ConnectorSecretSubmitResult
} from '@core/connector'
import { focusOnceNoDialogIsOpen } from '../dialogOpen'
import { IconClose } from '../icons'
import type { OverTerminal, OwnerAsks } from '../slots'

export interface ConnectorSecretModalProps {
  title: string
  hint: string
  placeholder: string
  acceptJsonFile: boolean
  submitLabel: string
  identity?: ConnectorIdentityField
  keyPage?: ConnectorKeyPage
  onSubmit(rawSecret: string, identity?: string): Promise<ConnectorSecretSubmitResult>
  onCancel(): void
  overTerminalShown?: boolean
}

export function ConnectorSecretModal({
  title,
  hint,
  placeholder,
  acceptJsonFile,
  submitLabel,
  identity,
  keyPage,
  onSubmit,
  onCancel,
  overTerminalShown
}: ConnectorSecretModalProps): JSX.Element {
  const overTerminal = overTerminalShown !== undefined
  const [who, setWho] = useState(identity?.locked ?? '')
  const [pasted, setPasted] = useState('')
  const [fileName, setFileName] = useState<string | null>(null)
  const [fileContent, setFileContent] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const firstToFill = useRef<HTMLInputElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const onCancelRef = useRef(onCancel)
  onCancelRef.current = onCancel

  // PLATFORM§25
  useLayoutEffect(() => {
    const input = firstToFill.current
    if (busy || !input || overTerminalShown === false) return undefined
    if (overTerminal) return focusOnceNoDialogIsOpen(input)
    input.focus()
    return undefined
  }, [busy, overTerminal, overTerminalShown])

  // PLATFORM§25
  useLayoutEffect(() => {
    if (overTerminal) return undefined
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      if (!busy) onCancelRef.current()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [busy, overTerminal])

  const loadFile = async (file: File | undefined): Promise<void> => {
    if (!file) return
    if (file.size > CONNECTOR_SECRET_MAX_BYTES) {
      setError(CONNECTOR_SECRET_TOO_LARGE)
      return
    }
    try {
      const text = await file.text()
      if (!text.trim()) {
        setError('That file is empty.')
        return
      }
      setFileName(file.name)
      setFileContent(text)
      setPasted('')
      setError(null)
    } catch {
      setError('Could not read that file.')
    }
  }

  const onFileChange = (e: ChangeEvent<HTMLInputElement>): void => {
    const file = e.target.files?.[0]
    e.target.value = ''
    void loadFile(file)
  }

  const onDrop = (e: DragEvent<HTMLDivElement>): void => {
    e.preventDefault()
    setDragging(false)
    if (!acceptJsonFile || busy) return
    void loadFile(e.dataTransfer.files?.[0])
  }

  const clearFile = (): void => {
    setFileName(null)
    setFileContent(null)
    setError(null)
  }

  const payload = fileContent ?? pasted
  const canSubmit = !busy && payload.trim().length > 0 && (!identity || who.trim().length > 0)
  const whoIsTyped = !!identity && !identity.locked

  const handleSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    if (!canSubmit) return
    if (connectorSecretTooLarge(payload)) {
      setError(CONNECTOR_SECRET_TOO_LARGE)
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await (identity ? onSubmit(payload, who) : onSubmit(payload))
      if (!result.ok) {
        setError(result.error)
        return
      }
      setPasted('')
      setFileName(null)
      setFileContent(null)
    } catch {
      setError('Could not save this credential. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const modal = (
    <div
      className={overTerminal ? 'modal-backdrop in-session' : 'modal-backdrop'}
      onMouseDown={(e) => {
        if (!overTerminal && e.target === e.currentTarget && !busy) onCancel()
      }}
    >
      <div
        className="modal secret-modal"
        role="dialog"
        aria-modal={overTerminal ? undefined : true}
        aria-label={title}
        onKeyDown={(e) => {
          if (!overTerminal || e.key !== 'Escape') return
          e.preventDefault()
          e.stopPropagation()
          if (!busy) onCancel()
        }}
      >
        <div className="modal-header">
          <span>{title}</span>
          {!busy && (
            <span className="modal-close" onClick={onCancel} aria-label="Close">
              <IconClose size={16} />
            </span>
          )}
        </div>
        <form onSubmit={(e) => void handleSubmit(e)}>
          <div className="modal-body">
            <p className="field-hint">{hint}</p>
            {keyPage && (
              <button
                type="button"
                className="mini"
                style={{ alignSelf: 'flex-start' }}
                onClick={() => window.api.browser.openExternal(keyPage.url)}
              >
                {keyPage.label}
              </button>
            )}
            {identity && (
              <input
                ref={whoIsTyped ? firstToFill : undefined}
                className="set-input"
                autoComplete="off"
                spellCheck={false}
                disabled={busy || !whoIsTyped}
                placeholder={identity.placeholder}
                aria-label={identity.placeholder}
                value={who}
                onChange={(e) => {
                  setWho(e.target.value)
                  if (error) setError(null)
                }}
              />
            )}
            <input
              ref={whoIsTyped ? undefined : firstToFill}
              type="password"
              className="set-input"
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              placeholder={placeholder}
              value={pasted}
              onChange={(e) => {
                setPasted(e.target.value)
                if (fileName) {
                  setFileName(null)
                  setFileContent(null)
                }
                if (error) setError(null)
              }}
            />
            {acceptJsonFile && (
              <div
                className={'connector-dropzone' + (dragging ? ' over' : '')}
                onDragOver={(e) => {
                  e.preventDefault()
                  if (!busy) setDragging(true)
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={onDrop}
              >
                <input
                  ref={fileRef}
                  type="file"
                  accept=".json,application/json"
                  style={{ display: 'none' }}
                  onChange={onFileChange}
                />
                {fileName ? (
                  <div className="connector-dropzone-row">
                    <span className="acct-note">Loaded {fileName}</span>
                    <button type="button" className="mini" disabled={busy} onClick={clearFile}>
                      Clear file
                    </button>
                  </div>
                ) : (
                  <div className="connector-dropzone-row">
                    <span className="acct-note">Or drop a .json credentials file here</span>
                    <button
                      type="button"
                      className="mini"
                      disabled={busy}
                      onClick={() => fileRef.current?.click()}
                    >
                      Import .json file
                    </button>
                  </div>
                )}
              </div>
            )}
            <p className="field-hint">
              Koloft locks the credential and keeps it on this Mac. It is never sent to an AI
              session or written to any transcript.
            </p>
            {error && (
              <p className="field-hint bad" role="alert">
                {error}
              </p>
            )}
          </div>
          <div className="modal-foot">
            <button type="button" className="mini" disabled={busy} onClick={onCancel}>
              Cancel
            </button>
            <button type="submit" className="btn-primary" disabled={!canSubmit}>
              {busy ? 'Saving…' : submitLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  )

  return overTerminal ? modal : createPortal(modal, document.body)
}

const NO_PASTE_ASKS: readonly ConnectorPasteAskView[] = []
const NO_HELD_GUESTS: readonly number[] = []

const usePasteAsks = create<{ asks: readonly ConnectorPasteAskView[] }>(() => ({
  asks: NO_PASTE_ASKS
}))

function useWatchPasteAsks(on: boolean): void {
  useEffect(() => {
    if (!on) return undefined
    const set = (asks: readonly ConnectorPasteAskView[]): void => usePasteAsks.setState({ asks })
    let listedTooLate = false
    const off = window.api.connectors.onPasteAsks((asks) => {
      listedTooLate = true
      set(asks)
    })
    window.api.connectors
      .listPasteAsks()
      .then((asks) => listedTooLate || set(asks))
      .catch(() => undefined)
    return () => {
      listedTooLate = true
      off()
      set(NO_PASTE_ASKS)
    }
  }, [on])
}

const useAskedPasteTabs = (on: boolean): readonly ConnectorPasteAskView[] =>
  usePasteAsks((s) => (on ? s.asks : NO_PASTE_ASKS))

function usePasteOverTerminal(on: boolean): (tabId: string) => OverTerminal | undefined {
  const asks = useAskedPasteTabs(on)
  return (tabId) => {
    const ask = asks.find((a) => a.tabId === tabId)
    if (!ask) return undefined
    return (shown) => (
      <ConnectorSecretModal
        key={ask.id}
        title={ask.title}
        hint={ask.hint}
        placeholder={ask.placeholder}
        acceptJsonFile={ask.acceptJsonFile}
        submitLabel={ask.submitLabel}
        identity={ask.identity}
        keyPage={ask.keyPage}
        onSubmit={(rawSecret, identity) =>
          window.api.connectors.submitPasteAsk(ask.id, rawSecret, identity)
        }
        onCancel={() => window.api.connectors.cancelPasteAsk(ask.id)}
        overTerminalShown={shown}
      />
    )
  }
}

export const CONNECTOR_PASTE_OWNER_ASKS: OwnerAsks = {
  useWatch: useWatchPasteAsks,
  useAsked: useAskedPasteTabs,
  useOverTerminal: usePasteOverTerminal,
  usePageAsk: () => undefined,
  useHeldGuests: () => NO_HELD_GUESTS
}
