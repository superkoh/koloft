import type { BackgroundItem } from '@shared/types'
import { checkYourLongOpenCommands, checkYourWaitingCommands } from '../shared/nudgeWords'

export const ONLY_WAITING_CHECKED_EVERY_MS = 5_000
export const TOLD_AGAIN_AFTER_A_FAILED_TELL_MS = 10 * 60_000
export const TRIES_BEFORE_IT_GIVES_UP = 2

export interface WaitingTab {
  tabId: string
  background?: BackgroundItem[]
}

export interface OnlyWaitingDeps {
  now(): number
  tabs(): WaitingTab[]
  heldOnlyByItsBackground(tabId: string): boolean
  turnOverAndNotAsking(tabId: string): boolean
  ownerHasUnsentWords(tabId: string): boolean
  aMessageIsOnItsWay(tabId: string): boolean
  wasToldToCheck(tabId: string, id: string): boolean
  toldToCheck(tabId: string, ids: readonly string[]): void
  tell(tabId: string, text: string): Promise<boolean>
  note(tabId: string, what: string): void
}

const quietLong = (item: BackgroundItem): item is BackgroundItem & { quietMs: number } =>
  item.kind === 'command' && item.state === 'working' && item.quietMs !== undefined

const openLong = (item: BackgroundItem): item is BackgroundItem & { ageMs: number } =>
  item.kind === 'command' && item.state !== 'waiting' && item.ageMs !== undefined

const minutesOf = (ms: number[]): number => Math.min(...ms) / 60_000

interface Due {
  items: BackgroundItem[]
  words: string
  mayTell(tabId: string): boolean
}

function dueOf(items: BackgroundItem[], d: OnlyWaitingDeps): Due | undefined {
  const quiet = items.filter(quietLong)
  if (quiet.length)
    return {
      items: quiet,
      words: checkYourWaitingCommands(quiet, minutesOf(quiet.map((item) => item.quietMs))),
      mayTell: d.heldOnlyByItsBackground
    }
  const open = items.filter(openLong)
  if (open.length)
    return {
      items: open,
      words: checkYourLongOpenCommands(open, minutesOf(open.map((item) => item.ageMs))),
      mayTell: d.turnOverAndNotAsking
    }
  return undefined
}

export class OnlyWaiting {
  private telling = new Set<string>()
  private failed = new Map<string, { at: number; times: number }>()

  constructor(private readonly d: OnlyWaitingDeps) {}

  check(): void {
    for (const { tabId, background } of this.d.tabs()) {
      if (this.telling.has(tabId)) continue
      const failed = this.failed.get(tabId)
      if (
        failed &&
        (failed.times >= TRIES_BEFORE_IT_GIVES_UP ||
          this.d.now() - failed.at < TOLD_AGAIN_AFTER_A_FAILED_TELL_MS)
      )
        continue
      const due = dueOf(
        (background ?? []).filter((item) => !this.d.wasToldToCheck(tabId, item.id)),
        this.d
      )
      if (!due || !due.mayTell(tabId)) continue
      if (this.d.ownerHasUnsentWords(tabId) || this.d.aMessageIsOnItsWay(tabId)) continue
      this.telling.add(tabId)
      const ids = due.items.map((item) => item.id)
      void this.d
        .tell(tabId, due.words)
        .catch(() => false)
        .then((told) => {
          this.telling.delete(tabId)
          if (told) this.failed.delete(tabId)
          else this.failed.set(tabId, { at: this.d.now(), times: (failed?.times ?? 0) + 1 })
          if (told) this.d.toldToCheck(tabId, ids)
          this.d.note(tabId, `${told ? 'told' : 'could not tell'} to check ${ids.join(' ')}`)
        })
    }
  }

  forget(tabId: string): void {
    this.failed.delete(tabId)
  }
}
