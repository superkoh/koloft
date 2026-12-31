import fs from 'fs'
import type { TakesCareOfIt } from '@core/inboxLine'
import type { ThingRef } from '@core/sessionsOnThings'
import type { InboxLevel } from '@shared/inbox'
import { BackgroundFile } from '../backgroundFile'
import type { Job } from './lineJob'

const WAITING_THINGS_KEPT = 2_000
const DISMISSED_KEPT = 100
const ONLY_THE_OWNER_READS_IT = 0o600

export interface Handled {
  how: 'dismissed' | 'session' | 'gone' | 'taken-care-of' | 'settled'
  at: number
  othersAt: number
  sessionSeen?: true
  sessionOverAt?: number
}

export interface Ranking {
  score: number
  level: InboxLevel
  why: string
  skip: boolean
  job?: Job
  rankedFrom: string
  knewDismissedUntil?: number
}

export interface Dismissed {
  title: string
  why: string
  at: number
}

export interface ThingInLine extends ThingRef {
  source: string
  accounts: string[]
  at: number
  othersAt: number
  seenAt: number
  workspaces?: string[]
  takenCareOfBy?: TakesCareOfIt[]
  aSessionTookCare?: { overAt?: number }
  ranking?: Ranking
  inInbox?: true
  shownOthersAt?: number
  rang?: true
  staysQuietWhenFirstRanked?: true
  handled?: Handled
  gone?: string
  asksForAJob?: true
  ownerSpokeLast?: true
  neededTheOwnerFor?: string
}

export const keyInLine = (sourceId: string, thingId: string): string => `${sourceId}:${thingId}`

const mustBeRemembered = (thing: ThingInLine): boolean => !!thing.inInbox || !!thing.handled

export class LineFile {
  readonly things: Map<string, ThingInLine>
  readonly accountsSeenBefore: Set<string>
  private readonly dismissed: Map<string, Dismissed>
  readonly lastLookAt = new Map<string, number>()
  private readonly disk: BackgroundFile
  private saved = ''

  constructor(file: string) {
    this.disk = new BackgroundFile(() => file, ONLY_THE_OWNER_READS_IT)
    const read = readLine(file)
    this.things = new Map(Object.entries(read.things ?? {}))
    this.accountsSeenBefore = new Set(read.accountsSeenBefore)
    this.dismissed = new Map(Object.entries(read.dismissed ?? {}))
  }

  dismissedNewestFirst(): Dismissed[] {
    return [...this.dismissed.values()].sort((a, b) => b.at - a.at)
  }

  dismissedUntil(): number {
    return Math.max(0, ...[...this.dismissed.values()].map(({ at }) => at))
  }

  learnDismissed(key: string, card: Dismissed): boolean {
    if (this.dismissed.get(key)?.at === card.at) return false
    this.dismissed.set(key, card)
    const oldest = [...this.dismissed].sort(([, a], [, b]) => b.at - a.at).slice(DISMISSED_KEPT)
    for (const [old] of oldest) this.dismissed.delete(old)
    return this.dismissed.has(key)
  }

  save(): void {
    this.dropTheOldest()
    const text = JSON.stringify({
      accountsSeenBefore: [...this.accountsSeenBefore],
      dismissed: Object.fromEntries(this.dismissed),
      things: Object.fromEntries(this.things)
    })
    if (text === this.saved) return
    this.saved = text
    this.disk.write(text)
  }

  flush(): void {
    this.disk.flushSync()
  }

  private dropTheOldest(): void {
    const waiting = [...this.things].filter(([, thing]) => !mustBeRemembered(thing))
    if (waiting.length <= WAITING_THINGS_KEPT) return
    waiting.sort(([, a], [, b]) => b.at - a.at)
    for (const [key, thing] of waiting.slice(WAITING_THINGS_KEPT))
      if (this.noAccountHandsItOverAnyMore(thing)) this.things.delete(key)
  }

  private noAccountHandsItOverAnyMore({ source, accounts, seenAt }: ThingInLine): boolean {
    return accounts.every((id) => (this.lastLookAt.get(keyInLine(source, id)) ?? 0) > seenAt)
  }
}

function readLine(file: string): {
  things?: Record<string, ThingInLine>
  accountsSeenBefore?: string[]
  dismissed?: Record<string, Dismissed>
} {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) ?? {}
  } catch {
    return {}
  }
}
