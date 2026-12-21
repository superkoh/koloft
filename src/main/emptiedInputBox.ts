export const THE_BOX_SHOWS_A_KEY_WITHIN_MS = 500

export class EmptiedInputBox {
  private seenEmptyAt = new Map<string, number>()
  private looks = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(private draftOnScreen: (tabId: string) => Promise<string | undefined>) {}

  seenAt(tabId: string): number {
    return this.seenEmptyAt.get(tabId) ?? 0
  }

  lookSoon(tabId: string): void {
    clearTimeout(this.looks.get(tabId))
    const keyAt = Date.now()
    const look = setTimeout(async () => {
      const draft = await this.draftOnScreen(tabId).catch(() => undefined)
      if (this.looks.get(tabId) !== look) return
      this.looks.delete(tabId)
      if (draft === '') this.seenEmptyAt.set(tabId, keyAt)
    }, THE_BOX_SHOWS_A_KEY_WITHIN_MS)
    this.looks.set(tabId, look)
  }

  forget(tabId: string): void {
    clearTimeout(this.looks.get(tabId))
    this.looks.delete(tabId)
    this.seenEmptyAt.delete(tabId)
  }
}
