import type { BackgroundItem } from '@shared/types'
import { checkYourWaitingCommands } from '../shared/nudgeWords'

export const ONLY_WAITING_CHECKED_EVERY_MS = 5_000

export interface WaitingTab {
  tabId: string
  background?: BackgroundItem[]
}

export interface OnlyWaitingDeps {
  tabs(): WaitingTab[]
  heldOnlyByItsBackground(tabId: string): boolean
  ownerHasUnsentWords(tabId: string): boolean
  aMessageIsOnItsWay(tabId: string): boolean
  wasToldToCheck(tabId: string, id: string): boolean
  toldToCheck(tabId: string, ids: readonly string[]): void
  tell(tabId: string, text: string): Promise<boolean>
  note(tabId: string, what: string): void
}

const onlyWaits = (item: BackgroundItem): boolean =>
  item.kind === 'command' && item.state === 'working' && item.quietMs !== undefined

export class OnlyWaiting {
  private telling = new Set<string>()

  constructor(private readonly d: OnlyWaitingDeps) {}

  check(): void {
    for (const { tabId, background } of this.d.tabs()) {
      if (this.telling.has(tabId)) continue
      const items = (background ?? []).filter(
        (item) => onlyWaits(item) && !this.d.wasToldToCheck(tabId, item.id)
      )
      if (!items.length || !this.d.heldOnlyByItsBackground(tabId)) continue
      if (this.d.ownerHasUnsentWords(tabId) || this.d.aMessageIsOnItsWay(tabId)) continue
      this.telling.add(tabId)
      const ids = items.map((item) => item.id)
      void this.d
        .tell(tabId, checkYourWaitingCommands(items))
        .catch(() => false)
        .then((told) => {
          this.telling.delete(tabId)
          if (told) this.d.toldToCheck(tabId, ids)
          this.d.note(tabId, `${told ? 'told' : 'could not tell'} to check ${ids.join(' ')}`)
        })
    }
  }
}
