import { app } from 'electron'
import fs from 'fs'
import path from 'path'
import { BackgroundFile } from './backgroundFile'

function pendingNudgesFile(): string {
  return path.join(app.getPath('userData'), 'pending-nudges.json')
}

export interface LastRunPendingNudges {
  owed: string[]
  repliedToItsStarter: string[]
}

const sessionIdsIn = (raw: unknown): string[] =>
  Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string' && !!id) : []

export function loadLastRunPendingNudges(): LastRunPendingNudges {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(pendingNudgesFile(), 'utf8'))
    if (Array.isArray(raw)) return { owed: sessionIdsIn(raw), repliedToItsStarter: [] }
    const saved = raw as Partial<Record<keyof LastRunPendingNudges, unknown>> | null
    return {
      owed: sessionIdsIn(saved?.owed),
      repliedToItsStarter: sessionIdsIn(saved?.repliedToItsStarter)
    }
  } catch {
    return { owed: [], repliedToItsStarter: [] }
  }
}

const pendingNudgesOnDisk = new BackgroundFile(pendingNudgesFile)

export function savePendingNudges(owed: string[], repliedToItsStarter: string[]): void {
  pendingNudgesOnDisk.write(JSON.stringify({ owed, repliedToItsStarter }))
}

export function flushPendingNudges(): void {
  pendingNudgesOnDisk.flushSync()
}
