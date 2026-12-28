import { useEffect, useRef, useState, type JSX } from 'react'
import type { BackendId } from '@shared/types'
import { agentUi } from '@agents/uis'
import { SkipAsksChoice } from './SkipAsksChoice'

export function SkipAsksDialog(): JSX.Element | null {
  const [agent, setAgent] = useState<BackendId | null>(null)
  useEffect(() => {
    const { askedAbout, onQuestion } = window.api.skipAsks
    void askedAbout().then(setAgent)
    return onQuestion(setAgent)
  }, [])
  return agent && <Question agent={agent} />
}

function Question({ agent }: { agent: BackendId }): JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const { answer, callOff } = window.api.skipAsks

  useEffect(() => {
    box.current?.focus()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.isComposing) return
      e.stopPropagation()
      e.preventDefault()
      callOff()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [callOff])

  return (
    <div className="modal-backdrop" onClick={callOff}>
      <div
        ref={box}
        tabIndex={-1}
        className="modal assist-modal"
        role="dialog"
        aria-label="Before your first session"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">Before your first session</div>
        <div className="modal-body">
          <div className="assist-setup">
            <SkipAsksChoice
              whatAskingMeans={agentUi(agent).welcome.whatItsSessionsAsk.asks}
              onAnswer={answer}
            />
          </div>
        </div>
      </div>
    </div>
  )
}
