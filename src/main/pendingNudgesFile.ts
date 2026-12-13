import { app } from 'electron'
import fs from 'fs'
import path from 'path'
import { BackgroundFile } from './backgroundFile'

function pendingNudgesFile(): string {
  return path.join(app.getPath('userData'), 'pending-nudges.json')
}

export function loadLastRunPendingNudges(): string[] {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(pendingNudgesFile(), 'utf8'))
    if (!Array.isArray(raw)) return []
    return raw.filter((id): id is string => typeof id === 'string' && !!id)
  } catch {
    return []
  }
}

const pendingNudgesOnDisk = new BackgroundFile(pendingNudgesFile)

export function savePendingNudges(sessionIds: string[]): void {
  pendingNudgesOnDisk.write(JSON.stringify(sessionIds))
}

export function flushPendingNudges(): void {
  pendingNudgesOnDisk.flushSync()
}
