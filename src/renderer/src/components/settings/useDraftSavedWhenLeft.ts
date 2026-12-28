import { useEffect, useRef, useState } from 'react'

export function useDraftSavedWhenLeft(
  saved: string,
  keep: (draft: string) => string
): {
  value: string
  onChange: (e: { target: { value: string } }) => void
  onBlur: (e: { currentTarget: Element }) => void
  saveNow: () => void
} {
  const [draft, setDraft] = useState(saved)
  useEffect(() => setDraft(saved), [saved])
  const saveNow = (): void => {
    if (draft !== saved) setDraft(keep(draft))
  }
  const saveRef = useRef(saveNow)
  saveRef.current = saveNow
  useEffect(() => {
    const saveUnfinished = (): void => saveRef.current()
    window.addEventListener('pagehide', saveUnfinished)
    return () => {
      window.removeEventListener('pagehide', saveUnfinished)
      saveUnfinished()
    }
  }, [])
  return {
    value: draft,
    onChange: (e) => setDraft(e.target.value),
    onBlur: (e) => {
      const onlyTheWindowLostFocus = document.activeElement === e.currentTarget
      if (!onlyTheWindowLostFocus) saveNow()
    },
    saveNow
  }
}
