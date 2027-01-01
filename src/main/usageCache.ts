import crypto from 'crypto'
import fs from 'fs'
import type { BackendId, UsageRead, UsageRecord, UsageRow } from '@shared/types'
import { PrivateRecordFile } from '@core/privateFile'
import { mapAtMost } from '@core/mapAtMost'
import type {
  AgentUsage,
  CachedUsageFile,
  FileStat,
  ScannedFile,
  UsageFile
} from '@core/agent/usage'

export interface AgentWithUsage {
  id: BackendId
  usage: AgentUsage
}

export interface UsageCacheDeps {
  cacheFile: () => string
  scanner: () => string
  listFiles: () => Promise<UsageFile[]>
  stat: (file: string) => Promise<FileStat | undefined>
  scan: (files: UsageFile[], scanned: (file: ScannedFile) => void, ended: () => void) => void
  agents: () => readonly AgentWithUsage[]
  changed: (read: UsageRead) => void
}

const FILES_AT_ONCE = 16

const isUnchanged = (entry: CachedUsageFile | undefined, now: FileStat): entry is CachedUsageFile =>
  entry?.mtimeMs === now.mtimeMs && entry.size === now.size

export class UsageCache {
  private reading = false
  private lastSnapshot: Promise<unknown> = Promise.resolve()
  private readonly cached: PrivateRecordFile<CachedUsageFile>
  private readonly unchangedSince = new Map<BackendId, object>()

  constructor(private readonly deps: UsageCacheDeps) {
    this.cached = new PrivateRecordFile(deps.cacheFile)
  }

  async read(): Promise<UsageRead> {
    if (!this.reading) await this.refresh()
    return this.snapshot()
  }

  private snapshot(): Promise<UsageRead> {
    const next = this.lastSnapshot.then(async () => ({
      reading: this.reading,
      ...(await this.rows())
    }))
    this.lastSnapshot = next.catch(() => undefined)
    return next
  }

  private changedFilesOf(backend: BackendId): void {
    this.unchangedSince.set(backend, {})
  }

  private filesOfUnchangedSince(backend: BackendId): object {
    let mark = this.unchangedSince.get(backend)
    if (!mark) this.unchangedSince.set(backend, (mark = {}))
    return mark
  }

  private async refresh(): Promise<void> {
    this.reading = true
    const ended = (): void => {
      this.reading = false
      void this.snapshot().then(this.deps.changed)
    }
    try {
      const listed = await this.deps.listFiles()
      const stats = await mapAtMost(listed, FILES_AT_ONCE, (f) => this.deps.stat(f.file))
      const cached = this.cached.get()
      const present = new Set<string>()
      const stale = new Map<string, UsageFile & FileStat>()
      const scannedBy = this.deps.scanner()
      listed.forEach((f, i) => {
        const stat = stats[i]
        if (!stat) return
        present.add(f.file)
        const entry = cached[f.file]
        if (isUnchanged(entry, stat) && entry.scannedBy === scannedBy) entry.workspace = f.workspace
        else stale.set(f.file, { ...f, ...stat })
      })
      const gone = Object.keys(cached).filter((file) => !present.has(file))
      for (const file of gone) {
        this.changedFilesOf(cached[file].backend)
        delete cached[file]
      }
      if (!stale.size) {
        if (gone.length) this.cached.save()
        return ended()
      }
      this.deps.scan(
        [...stale.values()],
        ({ file, dbGone, ...scanned }) => {
          const f = stale.get(file)
          if (!f) return
          this.changedFilesOf(f.backend)
          const entry = cached[file]
          // AGY§8
          const onlyTheCacheKnowsItsModels =
            dbGone && isUnchanged(entry, f) && entry.records.some((r) => r.model)
          cached[file] = { ...(onlyTheCacheKnowsItsModels ? entry : scanned), ...f, scannedBy }
        },
        () => {
          this.cached.save()
          ended()
        }
      )
    } catch (error) {
      this.reading = false
      throw error
    }
  }

  private async rows(): Promise<Pick<UsageRead, 'rows' | 'titles'>> {
    const files = Object.values(this.cached.get())
    const agents = this.deps.agents()
    const recordsByFile = new Map<string, UsageRecord[]>()
    for (const { id, usage } of agents) {
      const own = files.filter((e) => e.backend === id)
      for (const [file, records] of await usage.recordsOf(own, this.filesOfUnchangedSince(id)))
        recordsByFile.set(file, records)
    }
    const entries = files
      .map((e) => {
        const records = recordsByFile.get(e.file)
        return records && records !== e.records ? { ...e, records } : e
      })
      .filter((e) => e.records.length)
    const places = new Map(agents.map(({ id, usage }) => [id, usage.placesNow()]))
    const titles: Record<string, string> = {}
    const rows = entries.flatMap((e) => {
      const placesOfItsAgent = places.get(e.backend)
      const workspace = placesOfItsAgent?.workspaceOf(e) ?? e.workspace
      return e.records.map((r): UsageRow => {
        titles[r.sessionId] ??= placesOfItsAgent?.titleOf(r.sessionId, e.host) ?? ''
        return { ...r, backend: e.backend, workspace }
      })
    })
    return { rows, titles }
  }
}

export async function usageFilesOf(
  agents: readonly AgentWithUsage[],
  machines: readonly string[]
): Promise<UsageFile[]> {
  const found = await Promise.all(
    [undefined, ...machines].flatMap((machine) => agents.map(({ usage }) => usage.filesIn(machine)))
  )
  return found.flat()
}

export function contentHashOf(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

export async function statOf(file: string): Promise<FileStat | undefined> {
  try {
    const { mtimeMs, size } = await fs.promises.stat(file)
    return { mtimeMs, size }
  } catch {
    return undefined
  }
}
