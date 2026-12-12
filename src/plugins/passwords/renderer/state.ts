import { useEffect } from 'react'
import { create } from 'zustand'
import type { SecretAskView } from '@shared/types'

export const useSecretAsks = create<{ asks: SecretAskView[] }>(() => ({ asks: [] }))

export const NO_ASKS: readonly SecretAskView[] = []

export const useAsked = (on: boolean): readonly SecretAskView[] =>
  useSecretAsks((s) => (on ? s.asks : NO_ASKS))

export function useWatchSecretAsks(on: boolean): void {
  useEffect(() => {
    if (!on) return undefined
    const set = (asks: SecretAskView[]): void => useSecretAsks.setState({ asks })
    let listedTooLate = false
    const off = window.api.secret.onAsks((asks) => {
      listedTooLate = true
      set(asks)
    })
    window.api.secret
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
