export const AWAY_AFTER_MS = 5 * 60_000
// PLATFORM§60
const INPUT_IS_THE_MACS_WITHIN_SECONDS = 1
const HANDS_RECHECKED_AFTER_MS = 1000

const STAYED = { cameBack: false }

const HANDS_ON = new Set(['mouseDown', 'mouseMove', 'mouseWheel', 'rawKeyDown', 'keyDown'])

export function isHandsOn(inputType: string): boolean {
  return HANDS_ON.has(inputType)
}

export interface PresenceDeps {
  now(): number
  macIdleSeconds(): number
}

// PLATFORM§60
export class Presence {
  private lastHands: number
  private lastAsked = -Infinity
  private locked = false

  constructor(private readonly d: PresenceDeps) {
    this.lastHands = d.now()
  }

  macLastUsed(): void {
    this.lastHands = this.d.now() - this.d.macIdleSeconds() * 1000
  }

  handsOn(): { cameBack: boolean } {
    const now = this.d.now()
    if (now - this.lastAsked < HANDS_RECHECKED_AFTER_MS) return STAYED
    this.lastAsked = now
    if (this.d.macIdleSeconds() > INPUT_IS_THE_MACS_WITHIN_SECONDS) return STAYED
    const cameBack = this.away()
    this.lastHands = now
    this.locked = false
    return { cameBack }
  }

  screenLocked(): void {
    this.locked = true
  }

  lastHandsAt(): number {
    return this.lastHands
  }

  away(): boolean {
    return this.locked || this.d.now() - this.lastHands >= AWAY_AFTER_MS
  }
}

export type OwnerWhere = 'at-the-mac' | 'away'

export interface OwnerPresenceDeps extends PresenceDeps {
  awayForTests?(): boolean | undefined
}

export class OwnerPresence {
  private readonly hands: Presence

  constructor(private readonly d: OwnerPresenceDeps) {
    this.hands = new Presence(d)
  }

  away(): boolean {
    return this.d.awayForTests?.() ?? this.hands.away()
  }

  where(): OwnerWhere {
    return this.away() ? 'away' : 'at-the-mac'
  }

  lastHandsAt(): number {
    return this.hands.lastHandsAt()
  }

  macLastUsed(): void {
    this.hands.macLastUsed()
  }

  handsOn(): { cameBack: boolean } {
    return this.hands.handsOn()
  }

  screenLocked(): void {
    this.hands.screenLocked()
  }
}
