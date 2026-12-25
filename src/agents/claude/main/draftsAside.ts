import type { AskServices } from '@core/agent/ask'
import { sleep } from '@core/sleep'
import { promptBox, type PromptBox } from '../shared/inputBox'

// CC§14
const PUTS_A_DRAFT_ASIDE_OR_BRINGS_IT_BACK = '\x13'
const THE_BOX_IS_LOOKED_AT_EVERY_MS = 100
// CC§14
const THE_BOX_IS_GONE_WITHIN_MS = 6_000
// CC§14
const A_DIALOG_TAKES_KEYS_AFTER_THE_BOX_IS_GONE_MS = 300
const A_KEY_OF_THE_OWNER_SHOWS_ON_SCREEN_WITHIN_MS = 1_500
const THE_BOX_IS_BACK_AND_EMPTY_WITHIN_MS = 10_000

export interface DraftsAsideDeps {
  screen(tabId: string): Promise<string[] | undefined>
  couldNotBringBack(tabId: string): void
}

export class DraftsAside {
  private aside = new Map<string, AskServices>()
  private bringsBackUntil = new Map<string, number>()

  constructor(private d: DraftsAsideDeps) {}

  private async box(tab: string): Promise<PromptBox | undefined> {
    const lines = await this.d.screen(tab)
    return lines && promptBox(lines)
  }

  // CC§14
  async letsTheDialogTakeKeys(
    tab: string,
    s: AskServices,
    stillWanted: () => boolean
  ): Promise<boolean> {
    let putAside = false
    let wordsInTheWay = false
    let waited = false
    const giveUpAt = Date.now() + THE_BOX_IS_GONE_WITHIN_MS
    while (stillWanted() && Date.now() < giveUpAt) {
      const box = await this.box(tab)
      if (!box) {
        if (waited) await sleep(A_DIALOG_TAKES_KEYS_AFTER_THE_BOX_IS_GONE_MS)
        return true
      }
      waited = true
      wordsInTheWay = box.holdsText
      if (box.itsDraftCanBePutAside && box.holdsText && !putAside) {
        putAside = await s.type([PUTS_A_DRAFT_ASIDE_OR_BRINGS_IT_BACK], stillWanted)
        if (putAside) this.aside.set(tab, s)
      }
      await sleep(THE_BOX_IS_LOOKED_AT_EVERY_MS)
    }
    return !stillWanted() || !(wordsInTheWay || putAside)
  }

  // CC§14
  async bringBack(tab: string): Promise<void> {
    const s = this.aside.get(tab)
    if (!s) return
    const alreadyTrying = this.bringsBackUntil.has(tab)
    this.bringsBackUntil.set(tab, Date.now() + THE_BOX_IS_BACK_AND_EMPTY_WITHIN_MS)
    if (alreadyTrying) return
    try {
      const isBack = await this.isBack(tab, s)
      const anotherDialogHidesTheBox = !isBack && s.status() === 'approval'
      if (!this.aside.has(tab) || anotherDialogHidesTheBox) return
      this.aside.delete(tab)
      if (!isBack) this.d.couldNotBringBack(tab)
    } finally {
      this.bringsBackUntil.delete(tab)
    }
  }

  // CC§14
  private async isBack(tab: string, s: AskServices): Promise<boolean> {
    let pressed = false
    let box: PromptBox | undefined
    while (this.aside.has(tab) && Date.now() < this.bringsBackUntil.get(tab)!) {
      const quietSince = Date.now() - A_KEY_OF_THE_OWNER_SHOWS_ON_SCREEN_WITHIN_MS
      const ownerIsQuiet = (): boolean => !s.ownerTouchedSince(quietSince)
      box = await this.box(tab)
      if (box?.holdsText && !box.aDraftIsPutAside) return true
      if (!box) pressed = false
      else if (!box.holdsText && !pressed)
        pressed = await s.type([PUTS_A_DRAFT_ASIDE_OR_BRINGS_IT_BACK], ownerIsQuiet)
      await sleep(THE_BOX_IS_LOOKED_AT_EVERY_MS)
    }
    const nothingIsAsideAnyMore = !!box && !box.aDraftIsPutAside
    return nothingIsAsideAnyMore
  }

  forget(tab: string): void {
    this.aside.delete(tab)
  }
}
