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
    const off = window.api.secret.onAsks(set)
    void window.api.secret.list().then(set)
    return off
  }, [on])
}
