import { AN_ASK_IS_READY_FOR_KEYS_WITHIN_MS, type AskServices } from '@core/agent/ask'
import { sleep } from '@core/sleep'
import { promptBox, type PromptBox } from '../shared/inputBox'

// CC§14
const PUTS_A_DRAFT_ASIDE_OR_BRINGS_IT_BACK = '\x13'
const THE_BOX_IS_LOOKED_AT_EVERY_MS = 100
// CC§14
const A_DIALOG_TAKES_KEYS_AFTER_THE_BOX_IS_GONE_MS = 300
const A_KEY_OF_THE_OWNER_SHOWS_ON_SCREEN_WITHIN_MS = 1_500
const THE_BOX_IS_BACK_AND_EMPTY_WITHIN_MS = 10_000

export interface DraftsAsideDeps {
  screen(tabId: string): Promise<string[] | undefined>
  couldNotBringTheDraftBack(tabId: string): void
}

type WhyItTakesNoKeys = 'unsent-words-in-the-way' | 'cannot-read-it' | 'no-ask'

const ownerIsQuiet = (s: AskServices): boolean =>
  !s.ownerTouchedSince(Date.now() - A_KEY_OF_THE_OWNER_SHOWS_ON_SCREEN_WITHIN_MS)

export class DraftsAside {
  private aside = new Map<string, AskServices>()
  private bringsBackUntil = new Map<string, number>()

  constructor(private d: DraftsAsideDeps) {}

  private async box(tab: string): Promise<PromptBox | 'none' | 'cannot-read-it'> {
    const lines = await this.d.screen(tab)
    return lines ? (promptBox(lines) ?? 'none') : 'cannot-read-it'
  }

  // CC§14
  async whyTheDialogTakesNoKeys(
    tab: string,
    s: AskServices,
    stillWanted: () => boolean
  ): Promise<WhyItTakesNoKeys | undefined> {
    let putAside = false
    let why: WhyItTakesNoKeys = 'cannot-read-it'
    let wasDrawn = false
    let wasGone = false
    const giveUpAt = Date.now() + AN_ASK_IS_READY_FOR_KEYS_WITHIN_MS
    while (stillWanted() && Date.now() < giveUpAt) {
      const box = await this.box(tab)
      if (box === 'none') {
        if (wasGone) return undefined
        wasGone = true
        if (wasDrawn) await sleep(A_DIALOG_TAKES_KEYS_AFTER_THE_BOX_IS_GONE_MS)
        continue
      }
      wasDrawn = true
      wasGone = false
      if (box === 'cannot-read-it') why = box
      else {
        why = box.holdsText || putAside ? 'unsent-words-in-the-way' : 'no-ask'
        if (box.itsDraftCanBePutAside && box.holdsText && !putAside && ownerIsQuiet(s)) {
          putAside = await s.type([PUTS_A_DRAFT_ASIDE_OR_BRINGS_IT_BACK], stillWanted)
          if (putAside) this.aside.set(tab, s)
        }
      }
      await sleep(THE_BOX_IS_LOOKED_AT_EVERY_MS)
    }
    return why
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
      if (!isBack) this.d.couldNotBringTheDraftBack(tab)
    } finally {
      this.bringsBackUntil.delete(tab)
    }
  }

  // CC§14
  private async isBack(tab: string, s: AskServices): Promise<boolean> {
    let pressed = false
    let nothingIsAsideAnyMore = false
    while (this.aside.has(tab) && Date.now() < this.bringsBackUntil.get(tab)!) {
      const box = await this.box(tab)
      if (box === 'none') pressed = false
      else if (box !== 'cannot-read-it') {
        nothingIsAsideAnyMore = !box.aDraftIsPutAside && (pressed || !box.aMenuMayCoverThatNote)
        if (box.holdsText && nothingIsAsideAnyMore) return true
        if (!box.holdsText && !pressed)
          pressed = await s.type([PUTS_A_DRAFT_ASIDE_OR_BRINGS_IT_BACK], () => ownerIsQuiet(s))
      }
      await sleep(THE_BOX_IS_LOOKED_AT_EVERY_MS)
    }
    return nothingIsAsideAnyMore
  }

  forget(tab: string): void {
    this.aside.delete(tab)
  }
}
