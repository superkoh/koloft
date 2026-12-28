import type { GuestElement } from './components/BrowserGuest'

export const guestElements = new Map<string, GuestElement>()

export function guestId(el: GuestElement | undefined): number {
  try {
    return el?.getWebContentsId() ?? 0
  } catch {
    return 0
  }
}

export function tabsWithAPopupOpen(): Set<string> {
  const openers = new Set([...guestElements.values()].map((el) => el.openerGuestId?.()))
  return new Set([...guestElements].flatMap(([id, el]) => (openers.has(guestId(el)) ? id : [])))
}
