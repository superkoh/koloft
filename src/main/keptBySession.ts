import fs from 'fs'
import { isDeepStrictEqual } from 'util'
import type { BackendId } from '@shared/types'
import { BackgroundFile } from './backgroundFile'

export const SESSIONS_REMEMBERED = 2000

function readKept<T>(
  file: string,
  clean: (raw: unknown) => T | undefined
): Iterable<readonly [string, T]> {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
    return Object.entries(raw).flatMap(([key, value]) => {
      const kept = clean(value)
      return kept === undefined ? [] : [[key, kept] as const]
    })
  } catch {
    return []
  }
}

export class KeptBySession<T> {
  private readonly byKey: Map<string, T>
  private readonly disk: BackgroundFile

  constructor(file: string, clean: (raw: unknown) => T | undefined) {
    this.byKey = new Map(readKept(file, clean))
    this.disk = new BackgroundFile(() => file)
  }

  of(backend: BackendId, sessionId: string | undefined): T | undefined {
    return sessionId ? this.byKey.get(`${backend}:${sessionId}`) : undefined
  }

  protected keep(
    sessions: readonly { backendId: BackendId; sessionId: string; value: T | undefined }[]
  ): void {
    let changed = false
    for (const { backendId, sessionId, value } of sessions) {
      const key = `${backendId}:${sessionId}`
      if (!sessionId || isDeepStrictEqual(this.byKey.get(key), value)) continue
      this.byKey.delete(key)
      if (value !== undefined) this.byKey.set(key, value)
      changed = true
    }
    if (!changed) return
    for (const key of this.byKey.keys()) {
      if (this.byKey.size <= SESSIONS_REMEMBERED) break
      this.byKey.delete(key)
    }
    this.disk.write(JSON.stringify(Object.fromEntries(this.byKey)))
  }

  flushSync(): void {
    this.disk.flushSync()
  }
}
