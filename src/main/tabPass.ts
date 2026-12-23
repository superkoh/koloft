import crypto from 'crypto'

// ADR-0052 CC§35 CODEX§38 AGY§34 PLATFORM§74
export const TAB_PASS_ENV = 'KOLOFT_TAB_PASS'

// ADR-0039 ADR-0052
export const CURRENT_TAB_FILE_ENV = 'KOLOFT_TAB_FILE'

const passes = new Map<string, string>()
const keylessTabs = new Set<string>()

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
