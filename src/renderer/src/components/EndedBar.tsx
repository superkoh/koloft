import { useEffect, useState, type JSX } from 'react'
import { endedTabCanStartAgain, useStore } from '../store'

export function EndedBar({ tabId, why }: { tabId: string; why: string }): JSX.Element {
  const [canStartAgain, setCanStartAgain] = useState(false)
  useEffect(() => {
    let shown = true
    void endedTabCanStartAgain(tabId)
      .catch(() => false)
      .then((can) => shown && setCanStartAgain(can))
    return () => {
      shown = false
    }
  }, [tabId])
  return (
    <div className="wb-bar connector-setup-bar" role="status">
      <span className="wb-title">
        <span className="acct-status expired">Ended</span>
        <span className="nm">{why}</span>
      </span>
      {canStartAgain && (
        <button
          className="btn-primary mini"
          onClick={() => useStore.getState().restartActiveSession()}
        >
          Start again ⇧⌘R
        </button>
      )}
    </div>
  )
}
