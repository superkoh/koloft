import { homeRoom, homeWalled, usableAccounts, type HomeRoom } from '@shared/accountUsage'
import type { AccountView, ModelOnAccounts, QuotaBucket, SignInFolderKind } from '@shared/types'
import {
  SCORE_PER_LIVE_SESSION,
  liveSessionsPerAccount,
  soonest,
  type LaunchedSession
} from '../../../main/accountPicker'
import { leximaxFinalists, weekUse } from '../../../main/usageProbe'
import { withSavedHomeUsage, type SavedHomeUsageOf } from '../../../main/savedHomeUsage'
import { keyTakesOver } from '../shared/usage'

function bindingWeek(room: HomeRoom, nowSec: number): { use: number; resetsAt: number } {
  return room.longWindows.reduce(
    (heaviest, w) => {
      const use = weekUse(w.used, w.resetsAt ?? 0, nowSec)
      return use > heaviest.use ? { use, resetsAt: w.resetsAt ?? 0 } : heaviest
    },
    { use: -1, resetsAt: 0 }
  )
}

export type QuotaThatCounts = (quota: QuotaBucket[]) => QuotaBucket[]

const everyBucket: QuotaThatCounts = (quota) => quota

type AccountsThatCount = (name: string) => boolean

const everyAccount: AccountsThatCount = () => true

export const accountsWithItsModel = (onAccounts: ModelOnAccounts | undefined): AccountsThatCount =>
  onAccounts ? (name) => Object.hasOwn(onAccounts, name) : everyAccount

export const modelOnTheAccount = (
  model: string | undefined,
  onAccounts: ModelOnAccounts | undefined,
  account: string
): string | undefined =>
  onAccounts && Object.hasOwn(onAccounts, account) ? onAccounts[account] : model

export class HomeAccountPicker {
  private turn = 0

  constructor(
    private kind: SignInFolderKind,
    private savedUsageOf: SavedHomeUsageOf = () => undefined,
    private setUpFolder: (name: string) => void = () => {}
  ) {}

  pick(
    accounts: AccountView[],
    resumedOn?: string,
    launched: LaunchedSession[] = [],
    quotaThatCounts: QuotaThatCounts = everyBucket,
    accountsThatCount: AccountsThatCount = everyAccount
  ): AccountView | undefined {
    const signedIn = usableAccounts(accounts, [this.kind])
    const counted = signedIn.filter((a) => accountsThatCount(a.name))
    const usable = withSavedHomeUsage(counted.length ? counted : signedIn, this.savedUsageOf).map(
      (a) => (a.quota ? { ...a, quota: quotaThatCounts(a.quota) } : a)
    )
    return this.firstWhoseFolderSetsUp(usable, resumedOn, launched)
  }

  private firstWhoseFolderSetsUp(
    usable: AccountView[],
    ...how: [resumedOn: string | undefined, launched: LaunchedSession[]]
  ): AccountView | undefined {
    const picked = this.pickByRoom(usable, ...how)
    if (!picked) return undefined
    try {
      this.setUpFolder(picked.name)
      return picked
    } catch (error) {
      const others = usable.filter((a) => a !== picked)
      const next = this.firstWhoseFolderSetsUp(others, ...how)
      if (!next || homeWalled(next, Math.floor(Date.now() / 1000))) throw error
      console.error(`[koloft] passed over the account ${picked.name}:`, error)
      return next
    }
  }

  private pickByRoom(
    usable: AccountView[],
    resumedOn: string | undefined,
    launched: LaunchedSession[]
  ): AccountView | undefined {
    if (usable.length === 0) return undefined
    const nowSec = Math.floor(Date.now() / 1000)
    const all = usable.map((a) => ({ a, room: homeRoom(a, nowSec) }))
    const subscriptions = all.filter(({ a }) => !a.apiKey)
    const keys = all.filter(({ a }) => a.apiKey)
    const rooms = keyTakesOver(usable, nowSec) ? keys : subscriptions
    const same = rooms.find(({ a }) => a.name === resumedOn)
    if (same && (!same.room || same.room.keepsResumedSession)) return same.a
    const live = liveSessionsPerAccount(launched, undefined)
    const open = rooms.flatMap(({ a, room }) => (room && !room.walled ? [{ a, room }] : []))
    const surelyOpen = open.filter(({ room }) => !room.mayStillBeRefused)
    const fresh = surelyOpen.filter(({ room }) => room.fiveHourStoppedUntil === undefined)
    const ranked = (fresh.length > 0 ? fresh : rooms.filter(({ room }) => !room)).map(
      ({ a, room }) => {
        const week = room ? bindingWeek(room, nowSec) : { use: 0, resetsAt: 0 }
        return {
          a,
          score: {
            s1:
              Math.max(0, week.use) +
              (live.get(a.name.toLowerCase()) ?? 0) * SCORE_PER_LIVE_SESSION,
            s2: 0,
            tiebreak: week.resetsAt > nowSec ? week.resetsAt : 0
          }
        }
      }
    )
    if (ranked.length > 0) {
      const finalists = leximaxFinalists(ranked)
      return finalists[finalists.length > 1 ? this.turn++ % finalists.length : 0].a
    }
    if (surelyOpen.length > 0)
      return soonest(surelyOpen, ({ room }) => room.fiveHourStoppedUntil ?? Infinity).a
    if (open.length > 0) return (open.find(({ a }) => a.name === resumedOn) ?? open[0]).a
    return soonest(rooms, ({ room }) => room?.backAt || Infinity).a
  }

  peek(
    accounts: AccountView[],
    quotaThatCounts?: QuotaThatCounts,
    accountsThatCount?: AccountsThatCount
  ): AccountView | undefined {
    const turn = this.turn
    const picked = this.pick(accounts, undefined, [], quotaThatCounts, accountsThatCount)
    this.turn = turn
    return picked
  }
}
