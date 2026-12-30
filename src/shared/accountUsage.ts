import type {
  AccountKind,
  AccountMeta,
  AccountView,
  BackendId,
  UsageSnapshot,
  WindowLimits
} from './types'
import { ACCOUNT_KINDS, SIGN_IN_FOLDER_KINDS, takesAnEndpoint } from './types'
import { BACKEND_LABEL } from './sessionBackend'
import { accountKindFacts, agentManifest, ofEachAgent } from '@core/agent/registry'
import { ageLabel } from './freshnessOps'

export const ACCOUNT_KINDS_OF: Record<BackendId, AccountKind[]> = ofEachAgent((id) =>
  agentManifest(id).accountKinds.map((kind) => kind.id as AccountKind)
)

const KINDS_WITH_A_BROWSER_SIGN_IN: AccountKind[] = ACCOUNT_KINDS.filter(
  (kind) => accountKindFacts(kind).signsInThroughABrowser
)

const KINDS_WITH_AN_ALLOWANCE_THAT_RESETS: AccountKind[] = ACCOUNT_KINDS.filter(
  (kind) => accountKindFacts(kind).canHaveAnAllowanceThatFillsAndResets
)

export function endpointAccountThatSetsAModel(
  picked: Pick<AccountMeta, 'name' | 'kind'> | undefined,
  accounts: readonly AccountMeta[]
): string | undefined {
  const name = picked?.name.toLowerCase()
  return picked &&
    takesAnEndpoint(picked.kind) &&
    accounts.some((a) => a.kind === picked.kind && a.name.toLowerCase() === name && a.model)
    ? picked.name
    : undefined
}

export function usableAccounts<A extends Pick<AccountMeta, 'kind' | 'enabled' | 'status'>>(
  accounts: readonly A[],
  kinds: readonly AccountKind[]
): A[] {
  return accounts.filter((a) => kinds.includes(a.kind) && a.enabled && a.status === 'ok')
}

export function hasAnAccountOf(
  accounts: readonly Pick<AccountMeta, 'kind'>[] | null,
  backend: BackendId
): boolean {
  return !!accounts?.some((a) => ACCOUNT_KINDS_OF[backend].includes(a.kind))
}

// ADR-0030
export function hasUsableAccount(accounts: readonly AccountMeta[], backend: BackendId): boolean {
  return usableAccounts(accounts, ACCOUNT_KINDS_OF[backend]).length > 0
}

export function needsSignInAgain(a: Pick<AccountMeta, 'kind' | 'status'>): boolean {
  return (
    KINDS_WITH_A_BROWSER_SIGN_IN.includes(a.kind) &&
    (a.status === 'expired' || a.status === 'unverified')
  )
}

export function accountToSignInAgain(
  accounts: readonly AccountMeta[],
  backend: BackendId
): string | undefined {
  return accounts.find(
    (a) => ACCOUNT_KINDS_OF[backend].includes(a.kind) && a.enabled && needsSignInAgain(a)
  )?.name
}

export const ACCOUNTS_PANE = 'Settings ▸ Accounts'

// ADR-0030
export function noUsableAccountLead(accounts: readonly AccountMeta[], backend: BackendId): string {
  if (hasUsableAccount(accounts, backend)) return ''
  const again = accountToSignInAgain(accounts, backend)
  if (again) return `"${again}" is not signed in — sign in again in `
  const label = BACKEND_LABEL[backend]
  return hasAnAccountOf(accounts, backend)
    ? `No ${label} account can be used — check `
    : `No ${label} account yet — add one in `
}

export const SHIM_FOUND_NO_ACCOUNT_EXIT = 78

export const NO_USABLE_ACCOUNT = ofEachAgent(
  (b) =>
    `No ${BACKEND_LABEL[b]} account in Koloft can be used. Add one, or fix the one you have, in Settings ▸ Accounts.`
)

export function noAccountLine(accounts: readonly AccountMeta[], backend: BackendId): string {
  const lead = noUsableAccountLead(accounts, backend)
  return lead && `${lead}${ACCOUNTS_PANE}.`
}

export function noAccountMessage(accounts: readonly AccountMeta[], backend: BackendId): string {
  return noAccountLine(accounts, backend) || NO_USABLE_ACCOUNT[backend]
}

export const STALE_MS = 15 * 60_000
export const CAP = 0.92
export const GRACE = 1_800

export function hardLimited(u: UsageSnapshot, nowSec: number): boolean {
  return (
    (u.s5 === 'rejected' && u.r5 - nowSec >= GRACE) ||
    (u.s7 === 'rejected' && u.r7 - nowSec >= GRACE)
  )
}

export const FIVE_HOUR_STOP = 0.9
export const FIVE_HOUR_MINUTES = 5 * 60
export const WEEK_MINUTES = 7 * 24 * 60

export function windowStopped(used: number, resetsAt: number, nowSec: number): boolean {
  return !resetElapsed(resetsAt, nowSec) && used >= FIVE_HOUR_STOP
}

export function fiveHourStopped(u: UsageSnapshot, nowSec: number): boolean {
  return windowStopped(u.u5, u.r5, nowSec)
}

const RESUME_KEEPS_ACCOUNT_UP_TO = 0.95

export function resetElapsed(r: number, nowSec: number): boolean {
  return r > 0 && r <= nowSec
}

function windowKeepsResumedSession(used: number, resetsAt: number, nowSec: number): boolean {
  return resetElapsed(resetsAt, nowSec) || used <= RESUME_KEEPS_ACCOUNT_UP_TO
}

export function keepsResumedSession(u: UsageSnapshot, nowSec: number): boolean {
  return (
    !hardLimited(u, nowSec) &&
    windowKeepsResumedSession(u.u5, u.r5, nowSec) &&
    windowKeepsResumedSession(u.u7, u.r7, nowSec)
  )
}

export type WindowTone = 'ok' | 'soon' | 'due' | 'hard'

// CC§7
export function windowTone(s: string, r: number, nowSec: number): WindowTone {
  if (s !== 'rejected') return 'ok'
  if (r === 0) return 'hard'
  if (r <= nowSec) return 'due'
  return r - nowSec < GRACE ? 'soon' : 'hard'
}

export function accountWalled(u: UsageSnapshot, nowSec: number): boolean {
  return windowTone(u.s5, u.r5, nowSec) === 'hard' || windowTone(u.s7, u.r7, nowSec) === 'hard'
}

export type MeterLevel = '' | 'warn' | 'bad'

export function meterLevel(v: number): MeterLevel {
  return v >= 0.9 ? 'bad' : v >= 0.7 ? 'warn' : ''
}

interface UsedWindow {
  used: number
  resetsAt?: number
  minutes?: number
}

export function heaviestOf(windows: UsedWindow[]): number {
  return Math.max(0, ...windows.map((w) => w.used))
}

export function emptyOncePastReset(a: AccountView, nowMs: number): AccountView {
  const past = (resetsAt = 0): boolean => resetElapsed(resetsAt, Math.floor(nowMs / 1000))
  const emptied = <W extends UsedWindow>(windows: W[]): W[] =>
    windows.map((w) => (past(w.resetsAt) ? { ...w, used: 0 } : w))
  const { usage, limits, quota } = a
  const windows = emptied(limits?.windows ?? [])
  const reachedAWindowThatReset = heaviestOf(limits?.windows ?? []) >= 1 && heaviestOf(windows) < 1
  return {
    ...a,
    usage: usage && {
      ...usage,
      ...(past(usage.r5) && { u5: 0 }),
      ...(past(usage.r7) && { u7: 0 }),
      ...(past(usage.roi) && { uoi: 0, soi: '' })
    },
    limits: limits && {
      ...limits,
      windows,
      reached: limits.reached && !reachedAWindowThatReset
    },
    quota: quota && emptied(quota)
  }
}

// CODEX§15
export function limitsFull(limits: WindowLimits): boolean {
  return limits.reached === true || heaviestOf(limits.windows) >= 1
}

export type HomeUsage = Pick<AccountView, 'limits' | 'quota' | 'quotaAt' | 'probeError'>

const UNKNOWN_END = 0

function limitEndsAt(windows: UsedWindow[]): number {
  const ends = windows.filter((w) => w.used >= 1).map((w) => w.resetsAt ?? 0)
  return ends.length > 0 && ends.every((end) => end > 0) ? Math.max(...ends) : UNKNOWN_END
}

// CODEX§15
function blockedUntil(a: HomeUsage, windows: UsedWindow[]): number {
  const end = limitEndsAt(windows)
  if (end !== UNKNOWN_END) return end
  if (!a.probeError) return Infinity
  const readAtMs = a.limits?.at ?? a.quotaAt ?? 0
  const full = windows.filter((w) => w.used >= 1)
  return Math.max((readAtMs + STALE_MS) / 1000, ...full.map((w) => w.resetsAt ?? 0))
}

export interface HomeRoom {
  keepsResumedSession: boolean
  walled: boolean
  mayStillBeRefused: boolean
  backAt: number
  longWindows: UsedWindow[]
  fiveHourStoppedUntil?: number
}

// AGY§23
export function homeRoom(a: HomeUsage, nowSec: number): HomeRoom | undefined {
  if (!a.limits && !a.quota?.length) return undefined
  const windows: UsedWindow[] = a.limits?.windows ?? a.quota ?? []
  const full = a.limits ? limitsFull(a.limits) : heaviestOf(windows) >= 1
  const walled = full && nowSec < blockedUntil(a, windows)
  const mayStillBeRefused = full && !walled && limitEndsAt(windows) === UNKNOWN_END
  const stopped = windows.filter(
    (w) => w.minutes === FIVE_HOUR_MINUTES && windowStopped(w.used, w.resetsAt ?? 0, nowSec)
  )
  return {
    keepsResumedSession:
      !walled &&
      !mayStillBeRefused &&
      windows.every((w) => windowKeepsResumedSession(w.used, w.resetsAt ?? 0, nowSec)),
    walled,
    mayStillBeRefused,
    backAt: limitEndsAt(windows),
    longWindows: windows.filter((w) => w.minutes !== FIVE_HOUR_MINUTES),
    ...(stopped.length > 0 && {
      fiveHourStoppedUntil: Math.max(...stopped.map((w) => w.resetsAt || Infinity))
    })
  }
}

export function homeWalled(a: HomeUsage, nowSec: number): boolean {
  return !!homeRoom(a, nowSec)?.walled
}

export function measuredAt(a: AccountView): number | undefined {
  return a.usage?.at ?? a.limits?.at
}

export function oldestAt(views: AccountView[]): number | null {
  let oldest: number | null = null
  for (const a of views) {
    const at = measuredAt(a)
    if (at !== undefined && (oldest === null || at < oldest)) oldest = at
  }
  return oldest
}

export type LaunchUsageProbe = 'everyAccount' | 'signInFoldersOnly' | null

const KINDS_WITH_AN_ALLOWANCE_OUTSIDE_A_SIGN_IN_FOLDER: AccountKind[] =
  KINDS_WITH_AN_ALLOWANCE_THAT_RESETS.filter((kind) => !SIGN_IN_FOLDER_KINDS.includes(kind))

export function launchUsageProbe(
  accounts: readonly Pick<AccountMeta, 'kind' | 'enabled'>[]
): LaunchUsageProbe {
  const enabled = accounts.filter((a) => a.enabled)
  if (enabled.some((a) => KINDS_WITH_AN_ALLOWANCE_OUTSIDE_A_SIGN_IN_FOLDER.includes(a.kind)))
    return 'everyAccount'
  return enabled.some((a) => SIGN_IN_FOLDER_KINDS.includes(a.kind)) ? 'signInFoldersOnly' : null
}

export const AUTO_PROBE_MS = 5 * 60_000
export const FAILED_READ_RETRY_MS = 30_000

export function autoProbeDue(
  views: AccountView[],
  lastAttempt: number | null,
  nowMs: number
): boolean {
  if (lastAttempt !== null && nowMs >= lastAttempt && nowMs - lastAttempt <= AUTO_PROBE_MS)
    return false
  const rows = usableAccounts(views, KINDS_WITH_AN_ALLOWANCE_THAT_RESETS)
  if (rows.length === 0) return false
  let oldest = Infinity
  for (const a of rows) {
    if (a.apiKey && !a.probeError) continue
    const at = measuredAt(a) ?? a.quotaAt
    if (at === undefined || a.probeError) return true
    if (at < oldest) oldest = at
  }
  return nowMs - oldest > AUTO_PROBE_MS
}

export type SublineKind = 'none' | 'time' | 'back' | 'due' | 'walled' | 'spent'
export interface Subline {
  kind: SublineKind
  epoch: number
  tone: 'faint' | 'amber' | 'red'
}

export function popoverX(centerX: number, width: number, viewportW: number, margin = 8): number {
  return Math.max(margin, Math.min(centerX - width / 2, viewportW - margin - width))
}

// CODEX§15
export function windowLabel(minutes: number): string {
  if (minutes % (24 * 60) === 0) return `${minutes / (24 * 60)}d`
  if (minutes % 60 === 0) return `${minutes / 60}h`
  return `${minutes}m`
}

export interface UsedPart {
  label: string
  used: number
}

export const ACCOUNT_LINE_STARTS = 'koloft: →'

export function accountLine(
  name: string,
  parts: UsedPart[],
  read?: { at: number; nowMs: number }
): string {
  return [
    `${ACCOUNT_LINE_STARTS} ${name}`,
    ...parts.map((p) => `${p.label} ${Math.round(p.used * 100)}%`),
    ...(read && parts.length > 0 && read.nowMs - read.at > STALE_MS
      ? [ageLabel(read.at, read.nowMs)]
      : [])
  ].join(' · ')
}

export const METERED_NOTE = 'Metered — used only when every subscription is rate-limited'

export function meteredTag(name: string): string {
  return `${name} (API key, metered)`
}

export function launchLine(a: AccountView, nowMs: number): string {
  if (a.apiKey) return `${ACCOUNT_LINE_STARTS} ${meteredTag(a.name)}`
  if (a.limits)
    return accountLine(
      a.name,
      a.limits.windows.map((w) => ({ label: windowLabel(w.minutes), used: w.used })),
      { at: a.limits.at, nowMs }
    )
  return accountLine(
    a.name,
    (a.quota ?? []).map((q) => ({ label: q.label.replaceAll(' · ', ' '), used: q.used })),
    a.quotaAt === undefined ? undefined : { at: a.quotaAt, nowMs }
  )
}
