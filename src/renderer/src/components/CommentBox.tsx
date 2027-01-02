import { useMemo, type JSX } from 'react'
import type { SessionInfo } from '@shared/types'
import { isComposing } from '../keys'
import { useStore } from '../store'
import { CHANGES_MSG, commentBlocked, type HunkPrompt } from './changesModel'
import '../changesView.css'

export interface CommentTarget {
  blocked: string | null
  blockedNow: () => string | null
  put: (prompt: HunkPrompt) => void
}

const COMMENT_BUTTON_ROOM_PX = 90
const COMMENT_BUTTON_H_PX = 26
const COMMENT_BUTTON_GAP_PX = 4

export function underTheSelection(
  right: number,
  bottom: number,
  box: { width: number; height: number }
): { x: number; y: number } {
  return {
    x: Math.max(0, Math.min(right, box.width - COMMENT_BUTTON_ROOM_PX)),
    y: Math.min(bottom + COMMENT_BUTTON_GAP_PX, box.height - COMMENT_BUTTON_H_PX)
  }
}

export function CommentButton({
  at,
  blocked,
  onClick
}: {
  at: { x: number; y: number }
  blocked: string | null
  onClick: () => void
}): JSX.Element {
  return (
    <button
      type="button"
      className="md-cmt"
      style={{ left: at.x, top: at.y }}
      disabled={!!blocked}
      title={blocked ?? CHANGES_MSG.commentPassage}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      ✎ comment
    </button>
  )
}

export function useCommentTarget(
  session: SessionInfo | null,
  onReturnFocus: () => void
): CommentTarget {
  const tab = session?.tabId ?? null
  const blocked = commentBlocked(session)
  return useMemo(
    () => ({
      blocked,
      blockedNow: () =>
        commentBlocked(useStore.getState().sessions.find((s) => s.tabId === tab) ?? null),
      put: ({ pasted, typed }) => {
        if (!tab) return
        window.api.terminal
          .paste(tab, pasted, typed)
          .then(onReturnFocus, () => useStore.getState().showToast(CHANGES_MSG.commentNotPasted))
      }
    }),
    [tab, blocked, onReturnFocus]
  )
}

export function CommentBox({
  on,
  head,
  blocked,
  note,
  setNote,
  onClose,
  onPut
}: {
  on: 'hunk' | 'passage'
  head?: string
  blocked: string | null
  note: string
  setNote: (note: string) => void
  onClose: () => void
  onPut: () => void
}): JSX.Element {
  const put = (): void => {
    if (!blocked) onPut()
  }
  return (
    <form
      className="cv-comment"
      aria-label={`Comment on this ${on}`}
      onSubmit={(e) => {
        e.preventDefault()
        put()
      }}
    >
      {head && (
        <div className="cv-hunk">
          <span className="cv-hunk-hd">{head}</span>
        </div>
      )}
      <textarea
        className="ed-area"
        rows={3}
        autoFocus
        placeholder={`Your note on this ${on}…`}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose()
          if (e.key !== 'Enter' || e.shiftKey || isComposing(e)) return
          e.preventDefault()
          put()
        }}
      />
      <div className="cv-comment-row">
        <span className="cv-comment-hint">
          {blocked ??
            `Lands in the session’s input box with the ${on} — you press ⏎ there to send it. ⏎ here · ⇧⏎ new line · Esc closes`}
        </span>
        <button type="button" className="cv-retry" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn-primary" disabled={!!blocked}>
          Put in session
        </button>
      </div>
    </form>
  )
}
