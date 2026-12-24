export const QUIT_ANSWER_GRACE_MS = 5000

export type QuitDecision = 'allow' | 'ask' | 'wait' | 'nobody-answered'

let approved = false
let askedAt: number | null = null
let pendingAction: (() => void) | null = null
let pendingDecline: (() => void) | null = null
let ownersAnswer: boolean | undefined

// PLATFORM§5
export function quitDecision(now: number): QuitDecision {
  if (approved) return 'allow'
  if (askedAt === null) {
    askedAt = now
    return 'ask'
  }
  return now - askedAt >= QUIT_ANSWER_GRACE_MS ? 'nobody-answered' : 'wait'
}

export function approve(sessionsRunOnWithoutKoloft: boolean | undefined): void {
  approved = true
  ownersAnswer = sessionsRunOnWithoutKoloft
}

export function sessionsRunOnAfterThisQuit(): boolean {
  return ownersAnswer === true
}

export function ownerChoseToStopAll(): boolean {
  return ownersAnswer === false
}

export function quitsForAnUpdate(): boolean {
  return pendingAction !== null
}

let askRenderer: () => boolean = () => false

export function setQuitAsk(fn: () => boolean): void {
  askRenderer = fn
}

export function withApproval(
  action: () => void,
  now: number,
  onDecline?: () => void
): 'ran' | 'waiting' {
  if (approved) {
    action()
    return 'ran'
  }
  pendingAction = action
  pendingDecline = onDecline ?? null
  if (!askRenderer()) {
    pendingAction = null
    pendingDecline = null
    approve(true)
    action()
    return 'ran'
  }
  askedAt = now
  return 'waiting'
}

export function approveAndRun(
  fallback: () => void,
  sessionsRunOnWithoutKoloft: boolean | undefined
): void {
  approve(quitsForAnUpdate() || sessionsRunOnWithoutKoloft)
  const run = pendingAction ?? fallback
  pendingAction = null
  pendingDecline = null
  run()
}

export function declineQuit(): void {
  const unwind = pendingDecline
  pendingAction = null
  pendingDecline = null
  reset()
  unwind?.()
}

export function reset(): void {
  approved = false
  askedAt = null
  ownersAnswer = undefined
}
