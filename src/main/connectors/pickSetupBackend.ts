import { NO_AI_ACCOUNT_SETUP_MESSAGE } from '@core/connector'
import type { BackendAvailability, BackendId } from '@shared/types'

export type PickSetupBackendResult =
  | { ok: true; backend: BackendId }
  | { ok: false; code: 'no-ai-account' | 'unavailable'; error: string }

export interface PickSetupBackendInput {
  backends: readonly BackendId[]
  installed: readonly BackendAvailability[]
  turnedOff(backend: BackendId): string | null
  noUsableAccount(backend: BackendId): string | null
  notInstalledLine(backend: BackendId): string
  pick(usable: ReadonlySet<BackendId>): BackendId
}

export function pickSetupBackend(input: PickSetupBackendInput): PickSetupBackendResult {
  const byId = new Map(input.installed.map((a) => [a.id, a]))
  const missingCliOf = (backend: BackendId): string | null => {
    const entry = byId.get(backend)
    if (!entry || entry.available) return null
    return entry.reason ?? input.notInstalledLine(backend)
  }
  const enabledInstalled = input.backends.filter((b) => !input.turnedOff(b) && !missingCliOf(b))
  const usable = enabledInstalled.filter((b) => !input.noUsableAccount(b))
  if (usable.length > 0) return { ok: true, backend: input.pick(new Set(usable)) }
  if (enabledInstalled.length > 0) {
    return { ok: false, code: 'no-ai-account', error: NO_AI_ACCOUNT_SETUP_MESSAGE }
  }
  const fallback = input.pick(new Set(input.backends))
  const why =
    input.turnedOff(fallback) ??
    missingCliOf(fallback) ??
    'No AI assistant is available on this Mac.'
  return { ok: false, code: 'unavailable', error: why }
}
