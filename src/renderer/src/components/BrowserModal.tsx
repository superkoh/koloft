import { useLayoutEffect, useRef, useState, type JSX, type RefObject } from 'react'
import { createPortal } from 'react-dom'

const CAPTURE_BEFORE_XTERM = true

export const BOX_FIRST_FOCUSABLE = '.bmodal input, .bmodal-foot button'

export interface BrowserDialog {
  id: string
  kind: 'alert' | 'confirm' | 'prompt' | 'auth'
  origin: string
  message?: string
  defaultValue?: string
  realm?: string
  guestId?: number
}

export interface BrowserDialogAnswer {
  ok: boolean
  value?: string
  username?: string
  password?: string
}

export function BrowserModal({
  dialog,
  onAnswer,
  inOverlay = false,
  onPageIn
}: {
  dialog: BrowserDialog
  onAnswer: (id: string, answer: BrowserDialogAnswer) => void
  inOverlay?: boolean
  onPageIn?: RefObject<HTMLElement | null>
}): JSX.Element {
  const [value, setValue] = useState(dialog.kind === 'prompt' ? (dialog.defaultValue ?? '') : '')
  const [user, setUser] = useState('')
  const [pass, setPass] = useState('')
  const firstField = useRef<HTMLInputElement>(null)
  const safeButton = useRef<HTMLButtonElement>(null)
  const box = useRef<HTMLDivElement>(null)

  const takeTheKeys = (): void => (firstField.current ?? safeButton.current)?.focus()

  // PLATFORM§25
  useLayoutEffect(() => {
    const before = document.activeElement as HTMLElement | null
    const shown = box.current
    const keysAreElsewhere = onPageIn && !onPageIn.current?.contains(before)
    if (!keysAreElsewhere) takeTheKeys()
    return () => {
      if (shown?.contains(document.activeElement)) before?.focus()
    }
  }, [dialog.id])

  const accept = (): void => {
    if (dialog.kind === 'auth') onAnswer(dialog.id, { ok: true, username: user, password: pass })
    else if (dialog.kind === 'prompt') onAnswer(dialog.id, { ok: true, value })
    else onAnswer(dialog.id, { ok: true })
  }
  const cancel = (): void => onAnswer(dialog.id, { ok: false })
  const latestCancel = useRef(cancel)
  latestCancel.current = cancel

  // PLATFORM§25
  useLayoutEffect(() => {
    const escIsForThisBox = (): boolean => {
      const at = document.activeElement
      if (box.current?.contains(at)) return true
      return !onPageIn && !at?.closest('.bmodal')
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || !escIsForThisBox()) return
      e.preventDefault()
      e.stopPropagation()
      latestCancel.current()
    }
    window.addEventListener('keydown', onKey, CAPTURE_BEFORE_XTERM)
    return () => window.removeEventListener('keydown', onKey, CAPTURE_BEFORE_XTERM)
  }, [])

  const backdrop = (
    <div
      className={
        onPageIn
          ? 'bmodal-backdrop on-page'
          : inOverlay
            ? 'bmodal-backdrop wovl-modal'
            : 'bmodal-backdrop'
      }
      onMouseDown={
        onPageIn
          ? (e) => {
              e.preventDefault()
              takeTheKeys()
            }
          : cancel
      }
    >
      <div
        ref={box}
        className="bmodal"
        role="dialog"
        aria-modal="true"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) accept()
        }}
      >
        <div className="bmodal-head">
          <span className="bmodal-origin">{dialog.origin}</span>
          {dialog.realm && <span className="bmodal-realm">{dialog.realm}</span>}
        </div>
        <div className="bmodal-body">
          {dialog.kind === 'auth' ? (
            <>
              <div className="bmodal-msg">This site is asking for a username and password.</div>
              <input
                ref={firstField}
                className="bmodal-field"
                placeholder="Username"
                autoComplete="off"
                value={user}
                onChange={(e) => setUser(e.target.value)}
              />
              <input
                className="bmodal-field"
                type="password"
                placeholder="Password"
                autoComplete="off"
                value={pass}
                onChange={(e) => setPass(e.target.value)}
              />
            </>
          ) : (
            <>
              <div className="bmodal-msg">{dialog.message}</div>
              {dialog.kind === 'prompt' && (
                <input
                  ref={firstField}
                  className="bmodal-field"
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                />
              )}
            </>
          )}
        </div>
        <div className="bmodal-foot">
          {dialog.kind !== 'alert' && (
            <button className="mini" ref={safeButton} onClick={cancel}>
              Cancel
            </button>
          )}
          <button
            className="btn-primary"
            ref={dialog.kind === 'alert' ? safeButton : undefined}
            onClick={accept}
          >
            OK
          </button>
        </div>
      </div>
    </div>
  )
  if (onPageIn) return backdrop
  // ADR-0013
  return createPortal(backdrop, document.body)
}
