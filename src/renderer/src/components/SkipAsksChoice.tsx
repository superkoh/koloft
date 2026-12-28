import type { JSX } from 'react'
import type { SkipAsksAnswer } from '@shared/types'

export function SkipAsksChoice({
  whatAskingMeans,
  onAnswer
}: {
  whatAskingMeans?: string
  onAnswer(answer: SkipAsksAnswer): void
}): JSX.Element {
  return (
    <>
      <div className="quiet">
        Koloft starts sessions without asking you before each file change or command. Is that OK?
      </div>
      <div className="ob-choices">
        <button className="choice" onClick={() => onAnswer('skip')}>
          <span className="choice-t">Yes, don’t ask</span>
          <span className="choice-d">
            Koloft remembers your answer. Your own agent settings stay as they are.
          </span>
        </button>
        <button className="choice" onClick={() => onAnswer('ask')}>
          <span className="choice-t">No, ask me first</span>
          <span className="choice-d">
            {whatAskingMeans && `${whatAskingMeans} `}Change it later in Settings ▸ Accounts.
          </span>
        </button>
      </div>
    </>
  )
}
