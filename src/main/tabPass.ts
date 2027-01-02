import crypto from 'crypto'

// ADR-0052 CC§35 CODEX§38 AGY§34 PLATFORM§74
export const TAB_PASS_ENV = 'KOLOFT_TAB_PASS'
export const TAB_ID_ENV = 'KOLOFT_TAB_ID'

const passes = new Map<string, string>()
const keylessTabs = new Set<string>()
const joinedBy = new Map<string, string>()
const joinedAt = new Map<string, number>()

export function passOf(tabId: string): string {
  let pass = passes.get(tabId)
  if (!pass) passes.set(tabId, (pass = crypto.randomBytes(32).toString('hex')))
  return pass
}

export function takeBackPass(tabId: string, pass: string): void {
  passes.set(tabId, pass)
}

export function dropPass(tabId: string): void {
  passes.delete(tabId)
  for (const [earlier, joined] of joinedBy)
    if (joined === tabId) {
      joinedBy.delete(earlier)
      joinedAt.delete(earlier)
      passes.delete(earlier)
    }
}

// ADR-0039 ADR-0052
export function letSpeakFor(earlierTabId: string, pass: string, tabId: string): void {
  if (passes.has(earlierTabId) && !joinedBy.has(earlierTabId)) return
  passes.set(earlierTabId, pass)
  joinedAt.set(earlierTabId, Date.now())
  joinedBy.set(earlierTabId, tabId)
}

export function letTheTabItRanUnderSpeakFor(env: string[], tabId: string): void {
  const value = (name: string): string =>
    env.find((l) => l.startsWith(`${name}=`))?.slice(name.length + 1) ?? ''
  const earlier = value(TAB_ID_ENV)
  const pass = value(TAB_PASS_ENV)
  if (earlier !== tabId && /^[\w-]+$/.test(earlier) && /^[0-9a-f]{64}$/.test(pass))
    letSpeakFor(earlier, pass, tabId)
}

export function tabSpeakingAs(tabId: string): string {
  return joinedBy.get(tabId) ?? tabId
}

export function msSpokenFor(earlierTabId: string): number {
  return Date.now() - (joinedAt.get(earlierTabId) ?? Date.now())
}

export function earlierTabIdsSpeakingFor(tabId: string): string[] {
  return [...joinedBy].filter(([, joined]) => joined === tabId).map(([earlier]) => earlier)
}

// ADR-0008 ADR-0062
export function browserControlPathOf(tabId: string): string {
  return crypto
    .createHmac('sha256', passOf(tabId))
    .update('browser control')
    .digest('hex')
    .slice(0, 32)
}

export function holdsPass(tabId: string, pass: unknown): boolean {
  const known = passes.get(tabId)
  if (!known || typeof pass !== 'string') return false
  const want = Buffer.from(known)
  const got = Buffer.from(pass)
  return got.length === want.length && crypto.timingSafeEqual(got, want)
}

export function markStartedBeforeTabPasses(tabId: string, started: boolean): void {
  if (started) keylessTabs.add(tabId)
  else keylessTabs.delete(tabId)
}

export function isStartedBeforeTabPasses(tabId: string): boolean {
  return keylessTabs.has(tabId)
}
