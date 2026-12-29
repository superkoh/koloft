import { useEffect, useLayoutEffect, useRef, useState, type JSX } from 'react'
import { create } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import {
  WRITE_ALLOW_LABEL,
  WRITE_DECLINE_LABEL,
  WRITE_DISMISS_LABEL,
  WRITE_NOTHING_DONE_NOTE,
  WRITE_WORKING,
  type WriteAskView
} from '@core/connector/writeAsks'
import { focusOnceNoDialogIsOpen } from '@renderer/dialogOpen'
import { IconClose } from '@renderer/icons'
import type { OverTerminal, OwnerAsks } from '@renderer/slots'
import { useStore } from '@renderer/store'

export const WRITE_BODY_COLLAPSE_LINES = 6
export const WRITE_BODY_COLLAPSE_CHARS = 360

const NO_WRITE_ASKS: readonly WriteAskView[] = []
const NO_HELD_GUESTS: readonly number[] = []

export const useWriteAsks = create<{ asks: WriteAskView[] }>(() => ({ asks: [] }))

export function useWatchWriteAsks(on: boolean): void {
  useEffect(() => {
    if (!on) return undefined
    const set = (asks: WriteAskView[]): void => useWriteAsks.setState({ asks })
    let listedTooLate = false
    const off = window.api.writeAsks.onAsks((asks) => {
      listedTooLate = true
      set(asks)
    })
    window.api.writeAsks
      .list()
      .then((asks) => listedTooLate || set(asks))
      .catch(() => undefined)
    return () => {
      listedTooLate = true
      off()
      set([])
    }
  }, [on])
}

export const useAskedWriteTabs = (on: boolean): readonly WriteAskView[] =>
  useWriteAsks(
    useShallow((s) => (on ? s.asks.filter((a) => a.phase === 'pending') : NO_WRITE_ASKS))
  )

export function useWriteOverTerminal(on: boolean): (tabId: string) => OverTerminal | undefined {
  const asks = useWriteAsks((s) => (on ? s.asks : NO_WRITE_ASKS))
  const instructionAsks = useStore((s) => s.instructionAsks)
  return (tabId) => {
    const tabAsks = asks.filter((a) => a.tabId === tabId)
    if (tabAsks.length === 0) return undefined
    const hasBlocking = tabAsks.some((a) => a.phase !== 'failed')
    if (!hasBlocking && instructionAsks.some((a) => a.tabId === tabId)) return undefined
    return (shown) => <WriteAskBar asks={tabAsks} shown={shown} />
  }
}

export const WRITE_OWNER_ASKS: OwnerAsks = {
  useWatch: useWatchWriteAsks,
  useAsked: useAskedWriteTabs,
  useOverTerminal: useWriteOverTerminal,
  usePageAsk: () => undefined,
  useHeldGuests: () => NO_HELD_GUESTS
}

export function bodyExceedsPreview(body: string): boolean {
  if (body.length > WRITE_BODY_COLLAPSE_CHARS) return true
  return body.split('\n').length > WRITE_BODY_COLLAPSE_LINES
}

export function collapsedBodyPreview(body: string): string {
  const lines = body.split('\n')
  const clippedLines =
    lines.length > WRITE_BODY_COLLAPSE_LINES
      ? lines.slice(0, WRITE_BODY_COLLAPSE_LINES).join('\n')
      : body
  const clippedChars =
    clippedLines.length > WRITE_BODY_COLLAPSE_CHARS
      ? clippedLines.slice(0, WRITE_BODY_COLLAPSE_CHARS)
      : clippedLines
  return `${clippedChars.trimEnd()}…`
}

function WriteAskCard({
  ask,
  shown,
  takeFocus,
  siblingCount
}: {
  ask: WriteAskView
  shown: boolean
  takeFocus: boolean
  siblingCount: number
}): JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const safeButton = useRef<HTMLButtonElement>(null)

  useLayoutEffect(() => {
    const btn = safeButton.current
    if (!shown || !takeFocus || !btn) return undefined
    const stack = btn.closest('.write-ask-stack')
    if (stack && document.activeElement && stack.contains(document.activeElement)) return undefined
    return focusOnceNoDialogIsOpen(btn)
  }, [shown, takeFocus, ask.id, ask.phase, siblingCount])

  const answer = (allowed: boolean): void => window.api.writeAsks.answer(ask.id, allowed)
  const dismiss = (): void => window.api.writeAsks.dismiss(ask.id)
  const onClose = (): void => {
    if (ask.phase === 'pending') answer(false)
    else if (ask.phase === 'failed') dismiss()
  }

  const body = ask.preview.body
  const canCollapse = body.length > 0 && bodyExceedsPreview(body)
  const visibleBody = canCollapse && !expanded ? collapsedBodyPreview(body) : body
  const attachments = ask.preview.attachments ?? []

  return (
    <div
      className="modal secret-modal write-ask-card"
      role="dialog"
      aria-label={`Confirm external write: ${ask.connectorName}`}
      data-write-ask-id={ask.id}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return
        if (ask.phase === 'running') return
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }}
    >
      <div className="modal-header">
        <span className="write-ask-title">
          <span>Confirm external write</span>
          <span className="write-ask-badge">{ask.connectorName}</span>
        </span>
        {ask.phase !== 'running' && (
          <span className="modal-close" onClick={onClose} aria-label="Close">
            <IconClose size={16} />
          </span>
        )}
      </div>
      <div className="modal-body">
        <p className="field-hint">
          <b>{ask.by}</b> wants to act through <b>{ask.connectorName}</b> using account{' '}
          <b>{ask.accountLabel}</b>.
        </p>
        <div className="write-ask-meta">
          <div className="write-ask-row">
            <span className="write-ask-k">Action</span>
            <span className="write-ask-v">{ask.preview.actionSummary}</span>
          </div>
          <div className="write-ask-row">
            <span className="write-ask-k">Target</span>
            <span className="write-ask-v">{ask.preview.target}</span>
          </div>
          {attachments.length > 0 && (
            <div className="write-ask-row">
              <span className="write-ask-k">Attachments</span>
              <ul className="write-ask-attachments">
                {attachments.map((name, i) => (
                  <li key={`${name}-${i}`} className="write-ask-attach">
                    {name}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
        {body.length > 0 && (
          <div className="write-ask-body-wrap">
            <pre className="write-ask-body">{visibleBody}</pre>
            {canCollapse && (
              <button
                type="button"
                className="mini write-ask-toggle"
                onClick={() => setExpanded((v) => !v)}
              >
                {expanded ? 'Show less' : 'Show full text'}
              </button>
            )}
          </div>
        )}
        {ask.phase === 'pending' && <p className="field-hint">{WRITE_NOTHING_DONE_NOTE}</p>}
        {ask.phase === 'running' && <p className="field-hint">{WRITE_WORKING}</p>}
        {ask.phase === 'failed' && (
          <p className="field-hint bad" role="alert">
            {ask.error}
          </p>
        )}
      </div>
      <div className="modal-foot">
        {ask.phase === 'pending' && (
          <>
            <button ref={safeButton} type="button" className="mini" onClick={() => answer(false)}>
              {WRITE_DECLINE_LABEL}
            </button>
            <button type="button" className="btn-primary" onClick={() => answer(true)}>
              {WRITE_ALLOW_LABEL}
            </button>
          </>
        )}
        {ask.phase === 'running' && (
          <>
            <button type="button" className="mini" disabled>
              {WRITE_DECLINE_LABEL}
            </button>
            <button type="button" className="btn-primary" disabled>
              {WRITE_WORKING}
            </button>
          </>
        )}
        {ask.phase === 'failed' && (
          <button ref={safeButton} type="button" className="mini" onClick={dismiss}>
            {WRITE_DISMISS_LABEL}
          </button>
        )}
      </div>
    </div>
  )
}

export function WriteAskBar({
  asks,
  shown
}: {
  asks: readonly WriteAskView[]
  shown: boolean
}): JSX.Element {
  const focusTarget =
    asks.find((a) => a.phase === 'pending')?.id ?? asks.find((a) => a.phase === 'failed')?.id
  return (
    <div className="modal-backdrop in-session write-ask-backdrop">
      <div className="write-ask-stack">
        {asks.map((ask) => (
          <WriteAskCard
            key={ask.id}
            ask={ask}
            shown={shown}
            takeFocus={ask.id === focusTarget}
            siblingCount={asks.length}
          />
        ))}
      </div>
    </div>
  )
}
