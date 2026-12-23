import { useEffect, type JSX } from 'react'
import { IconClose } from '../icons'

const ENTER_MEANT_FOR_THE_CLOSED_QUESTION_MS = 500

function swallowEnterMeantForTheClosedQuestion(): void {
  const swallow = (e: globalThis.KeyboardEvent): void => {
    if (e.key !== 'Enter') return
    e.preventDefault()
    e.stopImmediatePropagation()
  }
  window.addEventListener('keydown', swallow, true)
  window.setTimeout(
    () => window.removeEventListener('keydown', swallow, true),
    ENTER_MEANT_FOR_THE_CLOSED_QUESTION_MS
  )
}

export function PullConfirm({
  count,
  pullStillApplies,
  onCancel,
  onConfirm
}: {
  count: number
  pullStillApplies: boolean
  onCancel: () => void
  onConfirm: () => void
}): JSX.Element {
  useEffect(() => {
    if (pullStillApplies) return
    swallowEnterMeantForTheClosedQuestion()
    onCancel()
  }, [pullStillApplies, onCancel])

  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          Pull into main?
          <span className="modal-close" onClick={onCancel} aria-label="Close">
            <IconClose size={16} />
          </span>
        </div>
        <div className="modal-body">
          <div className="field-hint">
            {count} Koloft session{count === 1 ? ' is' : 's are'} working on a task in this checkout
            — pulling will change files under {count === 1 ? 'it' : 'them'} mid-task. Worktree
            sessions are not affected.
          </div>
        </div>
        <div className="modal-foot">
          <button className="mini" onClick={onCancel}>
            Cancel
          </button>
          <button className="btn-primary" autoFocus onClick={onConfirm}>
            Pull anyway
          </button>
        </div>
      </div>
    </div>
  )
}
