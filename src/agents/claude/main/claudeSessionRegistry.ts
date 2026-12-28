import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFile } from 'child_process'
import { setTimeout as sleep } from 'timers/promises'
import { tmuxSessionName } from '../../../main/remote/launch'
import { psEnvironment } from '../../../main/processTable'

export const REGISTRY_DIR = path.join(os.homedir(), '.claude', 'sessions')
const REGISTRY_IS_READ_AGAIN_AFTER_MS = 500
// CC§11 PLATFORM§3
export function processStartUtc(pid: number): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      'ps',
      ['-o', 'lstart=', '-p', String(pid)],
      { env: psEnvironment(), timeout: 3000 },
      (err, stdout) => resolve(err ? null : stdout.trim() || null)
    )
  })
}

export const sameStart = (a: string, b: string): boolean =>
  a.trim().replace(/\s+/g, ' ') === b.trim().replace(/\s+/g, ' ')

interface RegistryEntry {
  pid: number
  procStart: string
  kind?: string
  jobId?: string
  name?: string
  messagingSocketPath?: string
  status?: string
  startedAt?: unknown
  sessionSince?: unknown
}

// CC§11
function readRegistry(dir: string): Map<string, RegistryEntry[]> {
  const bySession = new Map<string, RegistryEntry[]>()
  let names: string[]
  try {
    names = fs.readdirSync(dir)
  } catch {
    return bySession
  }
  for (const name of names) {
    if (!/^\d+\.json$/.test(name)) continue
    let entry: {
      pid?: unknown
      sessionId?: unknown
      procStart?: unknown
      kind?: unknown
      jobId?: unknown
      name?: unknown
      messagingSocketPath?: unknown
      status?: unknown
      startedAt?: unknown
      sessionSince?: unknown
    }
    try {
      entry = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))
    } catch {
      continue
    }
    if (typeof entry.sessionId !== 'string') continue
    if (typeof entry.pid !== 'number' || typeof entry.procStart !== 'string') continue
    const entries = bySession.get(entry.sessionId) ?? []
    entries.push({
      pid: entry.pid,
      procStart: entry.procStart,
      kind: typeof entry.kind === 'string' ? entry.kind : undefined,
      jobId: typeof entry.jobId === 'string' ? entry.jobId : undefined,
      name: typeof entry.name === 'string' && entry.name ? entry.name : undefined,
      messagingSocketPath:
        typeof entry.messagingSocketPath === 'string' && entry.messagingSocketPath
          ? entry.messagingSocketPath
          : undefined,
      status: typeof entry.status === 'string' ? entry.status : undefined,
      startedAt: entry.startedAt,
      sessionSince: entry.sessionSince
    })
    bySession.set(entry.sessionId, entries)
  }
  return bySession
}

// CC§11
async function isLive(entry: RegistryEntry, startOf: typeof processStartUtc): Promise<boolean> {
  const started = await startOf(entry.pid)
  return !!started && sameStart(started, entry.procStart)
}

async function liveEntry(
  entries: RegistryEntry[] | undefined,
  startOf: typeof processStartUtc
): Promise<RegistryEntry | null> {
  for (const entry of entries ?? []) if (await isLive(entry, startOf)) return entry
  return null
}

function liveEntryOf(
  sessionId: string,
  dir: string,
  startOf: typeof processStartUtc
): Promise<RegistryEntry | null> {
  return liveEntry(readRegistry(dir).get(sessionId), startOf)
}

export async function runningClaudePid(
  sessionId: string,
  dir = REGISTRY_DIR,
  startOf = processStartUtc
): Promise<number | null> {
  return (await liveEntryOf(sessionId, dir, startOf))?.pid ?? null
}

// CC§11
export const OLD_CLAUDE_GOES_WITHIN_MS = 10_000
const OLD_CLAUDE_READ_AGAIN_AFTER_MS = 50

export function claudePidsHolding(sessionId: string, dir = REGISTRY_DIR): Set<number> {
  return new Set((readRegistry(dir).get(sessionId) ?? []).map((entry) => entry.pid))
}

const isABackgroundCopy = (entry: { kind?: unknown }): boolean => entry.kind === 'bg'

// CC§5
export async function backgroundJobHolding(
  sessionId: string,
  dir = REGISTRY_DIR,
  startOf = processStartUtc
): Promise<string | undefined> {
  const entries = (readRegistry(dir).get(sessionId) ?? []).filter(isABackgroundCopy)
  return (await liveEntry(entries, startOf))?.jobId
}

// CC§5
export async function runningClaudePidBesides(
  sessionId: string,
  leaving: Set<number>,
  until: number,
  dir = REGISTRY_DIR,
  startOf = processStartUtc
): Promise<number | null> {
  for (;;) {
    const entries = (readRegistry(dir).get(sessionId) ?? []).filter(
      (entry) => !isABackgroundCopy(entry)
    )
    const left = until - Date.now()
    const old = left > 0 ? entries.filter((entry) => leaving.has(entry.pid)) : []
    const other = await liveEntry(
      entries.filter((entry) => !old.includes(entry)),
      startOf
    )
    if (other || !(await liveEntry(old, startOf))) return other?.pid ?? null
    await sleep(Math.min(OLD_CLAUDE_READ_AGAIN_AFTER_MS, left))
  }
}

export async function messagingSocketOf(
  sessionId: string,
  dir = REGISTRY_DIR,
  startOf = processStartUtc
): Promise<string | null> {
  return (await liveEntryOf(sessionId, dir, startOf))?.messagingSocketPath ?? null
}

// CC§11
function theOnlyOneTookOverAt(
  live: { startedAt?: unknown; sessionSince?: unknown }[]
): number | null {
  const [only, another] = live
  if (!only || another) return null
  const at = only.sessionSince ?? only.startedAt
  return typeof at === 'number' ? at : null
}

export async function heldByOneClaudeSince(
  sessionId: string,
  dir = REGISTRY_DIR,
  startOf = processStartUtc
): Promise<number | null> {
  const live: RegistryEntry[] = []
  for (const entry of readRegistry(dir).get(sessionId) ?? [])
    if (await isLive(entry, startOf)) live.push(entry)
  return theOnlyOneTookOverAt(live)
}

// CC§11
function panelFromStatus(status: string | undefined): boolean | undefined {
  return status === undefined ? undefined : status === 'waiting'
}

export async function claudeShowsAPanel(
  sessionId: string,
  dir = REGISTRY_DIR,
  startOf = processStartUtc
): Promise<boolean | undefined> {
  return panelFromStatus((await liveEntryOf(sessionId, dir, startOf))?.status)
}

export interface ClaudePanelPlaces {
  remoteHostOf(tabId: string): string | undefined
  liveRegistryOn(host: string): Promise<string>
}

export async function claudeShowsAPanelInTab(
  tabId: string,
  sessionId: string,
  d: ClaudePanelPlaces
): Promise<boolean | undefined> {
  if (!sessionId) return undefined
  const host = d.remoteHostOf(tabId)
  if (!host) return claudeShowsAPanel(sessionId)
  const registry = await d.liveRegistryOn(host).catch(() => undefined)
  return registry === undefined ? undefined : claudeShowsAPanelOnMachine(registry, sessionId)
}

async function readWithin<T>(
  ms: number,
  everyMs: number,
  read: () => Promise<T | null>
): Promise<T | null> {
  const deadline = Date.now() + ms
  for (;;) {
    const found = await read()
    const left = deadline - Date.now()
    if (found || left <= 0) return found
    await sleep(Math.min(everyMs, left))
  }
}

// PLATFORM§28
export function whenMessagingSocket(
  sessionId: string,
  ms: number,
  dir = REGISTRY_DIR,
  startOf = processStartUtc
): Promise<string | null> {
  return readWithin(ms, REGISTRY_IS_READ_AGAIN_AFTER_MS, () =>
    messagingSocketOf(sessionId, dir, startOf)
  )
}

// CC§11 PLATFORM§3
const eachLiveClaudeOnAMachine = (ofThoseWith: string, print: string): string =>
  `for f in "$HOME"/.claude/sessions/*.json; do p=\${f##*/}; p=\${p%.json}; kill -0 "$p" 2>/dev/null || continue; ${ofThoseWith}if [ -r "/proc/$p/stat" ]; then read -r s < "/proc/$p/stat" || continue; s=\${s##*) }; set -- $s; [ $# -ge 20 ] || continue; shift 19; t=$1; else t=$(LC_ALL=C TZ=UTC ps -o lstart= -p "$p" 2>/dev/null); fi; [ -n "$t" ] || continue; ${print}; done; :`
export const LIVE_CLAUDES_WITH_THEIR_START_ON_A_MACHINE_SH = eachLiveClaudeOnAMachine(
  '',
  `cat "$f" 2>/dev/null; printf '\\0%s\\0' "$t"`
)

export const BACKGROUND_COPY_LINE = 'bgcopy '
// CC§5
export const BACKGROUND_COPIES_ON_A_MACHINE_SH = `(${eachLiveClaudeOnAMachine(
  `grep -q '"kind":"bg"' "$f" 2>/dev/null || continue; j=$(sed -n 's/.*"jobId":"\\([0-9A-Za-z-]*\\)".*/\\1/p' "$f"); j="$HOME/.claude/jobs/$j/state.json"; [ -f "$j" ] || continue; `,
  `printf '${BACKGROUND_COPY_LINE}%s\\t%s\\t%s\\n' "$t" "$(tr -d '\\n' < "$f")" "$(tr -d '\\n' < "$j")"`
)})`

const inKoloftsTmuxForTheSession = (pane: unknown, sessionId: string): boolean =>
  typeof pane === 'string' && pane.startsWith(`${tmuxSessionName(sessionId)}:`)

interface EntryOnMachine {
  sessionId?: unknown
  procStart?: unknown
  kind?: unknown
  jobId?: unknown
  tmux?: unknown
  messagingSocketPath?: unknown
  status?: unknown
  startedAt?: unknown
  sessionSince?: unknown
}

// CC§11
function liveEntriesOnMachine(listing: string, sessionId: string): EntryOnMachine[] {
  const parts = listing.split('\0')
  const live: EntryOnMachine[] = []
  for (let i = 0; i + 1 < parts.length; i += 2) {
    let entry: EntryOnMachine
    try {
      entry = JSON.parse(parts[i])
    } catch {
      continue
    }
    if (entry.sessionId !== sessionId || typeof entry.procStart !== 'string') continue
    if (sameStart(parts[i + 1], entry.procStart)) live.push(entry)
  }
  return live
}

// CC§5
function tabEntriesOnMachine(listing: string, sessionId: string): EntryOnMachine[] {
  return liveEntriesOnMachine(listing, sessionId).filter((entry) => !isABackgroundCopy(entry))
}

// CC§5
function entriesATabMayShowOnMachine(listing: string, sessionId: string): EntryOnMachine[] {
  const inWindows = tabEntriesOnMachine(listing, sessionId)
  return inWindows.length ? inWindows : liveEntriesOnMachine(listing, sessionId)
}

// CC§5
export function backgroundJobOnMachine(listing: string, sessionId: string): string | undefined {
  const jobId = liveEntriesOnMachine(listing, sessionId).find(isABackgroundCopy)?.jobId
  return typeof jobId === 'string' ? jobId : undefined
}

// CC§5 CC§11
export function heldOnMachineOutsideKoloft(listing: string, sessionId: string): boolean {
  return tabEntriesOnMachine(listing, sessionId).some(
    (entry) => !inKoloftsTmuxForTheSession(entry.tmux, sessionId)
  )
}

export function tabSocketOnMachine(listing: string, sessionId: string): string | null {
  for (const { messagingSocketPath } of entriesATabMayShowOnMachine(listing, sessionId))
    if (typeof messagingSocketPath === 'string' && messagingSocketPath) return messagingSocketPath
  return null
}

// CC§11
export function claudeShowsAPanelOnMachine(
  listing: string,
  sessionId: string
): boolean | undefined {
  return panelFromStatus(
    entriesATabMayShowOnMachine(listing, sessionId)
      .map((entry) => entry.status)
      .find((status): status is string => typeof status === 'string')
  )
}

export function onceOneClaudeHoldsIt(
  ms: number,
  since: () => Promise<number | null>
): Promise<number | null> {
  return readWithin(ms, REGISTRY_IS_READ_AGAIN_AFTER_MS, since)
}

export function heldByOneClaudeOnMachineSince(listing: string, sessionId: string): number | null {
  return theOnlyOneTookOverAt(liveEntriesOnMachine(listing, sessionId))
}

export const REGISTRY_ON_A_MACHINE_IS_READ_AGAIN_AFTER_MS = 1000

export function whenMessagingSocketOnMachine(
  sessionId: string,
  ms: number,
  readListing: () => Promise<string>
): Promise<string | null> {
  return readWithin(ms, REGISTRY_ON_A_MACHINE_IS_READ_AGAIN_AFTER_MS, async () =>
    tabSocketOnMachine(await readListing(), sessionId)
  )
}

export function claudePeerNames(
  dir = REGISTRY_DIR,
  startOf = processStartUtc
): (sessionId: string) => Promise<string | null> {
  const registry = readRegistry(dir)
  return async (sessionId) => (await liveEntry(registry.get(sessionId), startOf))?.name ?? null
}
