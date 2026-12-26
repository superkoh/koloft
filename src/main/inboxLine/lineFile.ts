import fs from 'fs'
import type { ThingRef } from '@core/inboxLine'
import type { InboxLevel } from '@shared/inbox'
import { BackgroundFile } from '../backgroundFile'

const THINGS_KEPT = 2_000
const ONLY_THE_OWNER_READS_IT = 0o600

export interface Handled {
  how: 'dismissed' | 'session' | 'gone'
  at: number
  othersAt: number
  sessionOverAt?: number
}

export interface Ranking {
  score: number
  level: InboxLevel
  why: string
  skip: boolean
  rankedFrom: string
}

export interface ThingInLine extends ThingRef {
  source: string
  accounts: string[]
  at: number
  othersAt: number
  seenAt: number
  workspaces?: string[]
  ranking?: Ranking
  inInbox?: true
  shownOthersAt?: number
  rang?: true
  staysQuietWhenFirstRanked?: true
  handled?: Handled
  gone?: string
}

export const keyInLine = (sourceId: string, thingId: string): string => `${sourceId}:${thingId}`

export const mustBeRemembered = (thing: ThingInLine): boolean =>
  !!thing.inInbox || (!!thing.handled && thing.handled.how !== 'gone')

export class LineFile {
  readonly things: Map<string, ThingInLine>
  readonly accountsSeenBefore: Set<string>
  private readonly disk: BackgroundFile
  private saved = ''

  constructor(file: string) {
    this.disk = new BackgroundFile(() => file, ONLY_THE_OWNER_READS_IT)
    const read = readLine(file)
    this.things = new Map(Object.entries(read.things ?? {}))
    this.accountsSeenBefore = new Set(read.accountsSeenBefore)
  }

  save(): void {
    this.dropTheOldest()
    const text = JSON.stringify({
      accountsSeenBefore: [...this.accountsSeenBefore],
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
    const extra = this.things.size - THINGS_KEPT
    if (extra <= 0) return
    for (const [key] of [...this.things]
      .filter(([, thing]) => !mustBeRemembered(thing))
      .sort(([, a], [, b]) => a.at - b.at)
      .slice(0, extra))
      this.things.delete(key)
  }
}

function readLine(file: string): {
  things?: Record<string, ThingInLine>
  accountsSeenBefore?: string[]
} {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) ?? {}
  } catch {
    return {}
  }
}
