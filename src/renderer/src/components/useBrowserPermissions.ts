import { useCallback, useEffect, useRef, useState } from 'react'
import type { BrowserPermissionAsk, BrowserPermissionRefusal } from '@shared/types'

const PERMISSION_REFUSAL_NOTICE_MS = 4000

export function useBrowserPermissions(refusalIsHere: (r: BrowserPermissionRefusal) => boolean): {
  asks: readonly BrowserPermissionAsk[]
  refusal: BrowserPermissionRefusal | null
  answer: (id: string, granted: boolean) => void
  dismissRefusal: () => void
  cancelWhere: (match: (ask: BrowserPermissionAsk) => boolean) => void
} {
  const [asks, setAsks] = useState<readonly BrowserPermissionAsk[]>([])
  const [refusal, setRefusal] = useState<BrowserPermissionRefusal | null>(null)
  const asksNow = useRef(asks)
  asksNow.current = asks
  const isHere = useRef(refusalIsHere)
  isHere.current = refusalIsHere

  useEffect(() => {
    const offAsk = window.api.browser.onPermissionAsk((next) => setAsks((all) => [...all, next]))
    const offRefused = window.api.browser.onPermissionRefused((r) => {
      if (isHere.current(r)) setRefusal(r)
    })
    const offDrop = window.api.browser.onPermissionDrop((id) =>
      setAsks((all) => all.filter((a) => a.id !== id))
    )
    return () => {
      offAsk()
      offRefused()
      offDrop()
    }
  }, [])

  useEffect(() => {
    if (!refusal) return
    const timer = setTimeout(() => setRefusal(null), PERMISSION_REFUSAL_NOTICE_MS)
    return () => clearTimeout(timer)
  }, [refusal])

  const answer = useCallback((id: string, granted: boolean) => {
    window.api.browser.answerPermission(id, granted)
    setAsks((all) => all.filter((a) => a.id !== id))
  }, [])

  const dismissRefusal = useCallback(() => setRefusal(null), [])

  const cancelWhere = useCallback((match: (ask: BrowserPermissionAsk) => boolean): void => {
    const cancelled = asksNow.current.filter(match)
    if (cancelled.length === 0) return
    for (const ask of cancelled) window.api.browser.cancelPermission(ask.id)
    setAsks((all) => all.filter((a) => !cancelled.includes(a)))
  }, [])

  return { asks, refusal, answer, dismissRefusal, cancelWhere }
}
