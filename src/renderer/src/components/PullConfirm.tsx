import { useEffect, type JSX } from 'react'
import { IconClose } from '../icons'

const LATE_PRESS_MS = 500

function swallowPressesMeantForThisQuestion(): void {
  const swallow = (e: Event): void => e.stopImmediatePropagation()
  for (const press of ['keydown', 'pointerdown', 'click']) {
    window.addEventListener(press, swallow, true)
    setTimeout(() => window.removeEventListener(press, swallow, true), LATE_PRESS_MS)
  }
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
    swallowPressesMeantForThisQuestion()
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
