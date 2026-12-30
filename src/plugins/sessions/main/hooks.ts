import { app } from 'electron'
import fs from 'fs'
import path from 'path'
import type { SentNote } from '@core/agent/sessionBackends'
import { openingsKoloftMustHaveSent } from '@core/hookMoments'
import {
  SENT_NOTES_KEPT_PER_TAB,
  SENT_NOTES_TRIMMED_ONCE_PAST,
  sentIdsFile,
  sentWordsFile,
  sentWordsLine
} from '../../../main/hookFiles'

export interface HookDirs {
  hookDir: string
  settingsDir: string
  regDir: string
}

export function pruneStale(
  dir: string,
  maxAgeMs = 12 * 60 * 60 * 1000,
  everyEntry = false,
  stillNeeded: (name: string) => boolean = () => false
): void {
  let names: string[]
  try {
    names = fs.readdirSync(dir)
  } catch {
    return
  }
  const now = Date.now()
  for (const name of names) {
    if (!everyEntry && !name.endsWith('.json') && !name.endsWith('.jsonl')) continue
    if (stillNeeded(name)) continue
    const full = path.join(dir, name)
    try {
      if (now - fs.statSync(full).mtimeMs > maxAgeMs)
        fs.rmSync(full, { recursive: everyEntry, force: true })
    } catch {}
  }
}

const TAB_MARKER =
  /^(.+)\.(answerable|conductor|said|said\.task-first|said\.said-to-the-starter|typed|level|discord-ids|discord-said|allow|beside-first|launched|standing|notice(\.\w+)*)$/

// ADR-0004
function pruneMarkersOfDeadTabs(regDir: string, peerOwnsTab: (tabId: string) => boolean): void {
  let names: string[]
  try {
    names = fs.readdirSync(regDir)
  } catch {
    return
  }
  for (const name of names) {
    const tabId = TAB_MARKER.exec(name)?.[1]
    if (tabId && !peerOwnsTab(tabId)) fs.rmSync(path.join(regDir, name), { force: true })
  }
}

export function setupHooks(
  peerOwnsTab: (tabId: string) => boolean,
  settingsStoppedJobsStartFrom: readonly string[]
): HookDirs {
  const base = app.getPath('userData')
  const hookDir = path.join(base, 'hooks')
  const settingsDir = path.join(hookDir, 'settings')
  const regDir = path.join(base, 'hook-sessions')

  fs.mkdirSync(settingsDir, { recursive: true })
  fs.mkdirSync(regDir, { recursive: true })
  const ofAPeersTab = (name: string): boolean => peerOwnsTab(name.split('.')[0])
  pruneStale(regDir, undefined, false, ofAPeersTab)
  pruneStale(
    settingsDir,
    undefined,
    false,
    (name) => ofAPeersTab(name) || settingsStoppedJobsStartFrom.includes(name)
  )
  pruneMarkersOfDeadTabs(regDir, peerOwnsTab)

  return { hookDir, settingsDir, regDir }
}

// ADR-0028
export function opensAsOnlyKoloftSends(text: string): boolean {
  return openingsKoloftMustHaveSent().some(
    (o) => text.startsWith(o) || text === o.trimEnd() || text.startsWith(`${o.trimEnd()}\n`)
  )
}

export function noteSent(regDir: string, tabId: string, note: SentNote): void {
  const [file, line] =
    'id' in note
      ? [sentIdsFile(regDir, tabId), `${note.id}\n`]
      : [sentWordsFile(regDir, tabId), sentWordsLine(note.words)]
  fs.appendFileSync(file, line)
  const lines = fs.readFileSync(file, 'utf8').split('\n').slice(0, -1)
  if (lines.length <= SENT_NOTES_TRIMMED_ONCE_PAST) return
  const kept = lines.slice(-SENT_NOTES_KEPT_PER_TAB)
  fs.writeFileSync(`${file}.new`, kept.map((l) => `${l}\n`).join(''))
  fs.renameSync(`${file}.new`, file)
}

export function forgetAssistMarkers(regDir: string, tabId: string): void {
  for (const file of [
    sentIdsFile(regDir, tabId),
    sentWordsFile(regDir, tabId),
    path.join(regDir, `${tabId}.typed`)
  ])
    fs.rmSync(file, { force: true })
}
