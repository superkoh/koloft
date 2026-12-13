import { useLayoutEffect } from 'react'

const MENU_W = 190
const MENU_ITEM_H = 31
export const MENU_PAD_H = 10

const OPEN_MENU_OR_ITS_TRIGGER = '[role="menu"], [aria-expanded="true"]'

export function useDismissOnOutside(open: boolean, dismiss: (none: null) => void): void {
  // PLATFORM§24 PLATFORM§25
  useLayoutEffect(() => {
    if (!open) return
    const close = (): void => dismiss(null)
    const onPress = (e: PointerEvent): void => {
      if (!(e.target as Element).closest(OPEN_MENU_OR_ITS_TRIGGER)) dismiss(null)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') dismiss(null)
    }
    window.addEventListener('pointerdown', onPress, true)
    window.addEventListener('blur', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', onPress, true)
      window.removeEventListener('blur', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [open, dismiss])
}

export function menuPosFor(el: HTMLElement, itemCount: number): { left: number; top: number } {
  const r = el.getBoundingClientRect()
  let left = r.right - 6
  if (left + MENU_W > window.innerWidth - 4) left = Math.max(4, r.left - MENU_W + 6)
  const estH = itemCount * MENU_ITEM_H + MENU_PAD_H
  const top = Math.min(r.top, Math.max(4, window.innerHeight - estH - 4))
  return { left, top }
}
