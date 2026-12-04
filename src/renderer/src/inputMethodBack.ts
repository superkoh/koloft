let handingTheKeysBack = false

export const keysAreBeingHandedBack = (): boolean => handingTheKeysBack

let spareField: HTMLTextAreaElement | null = null

function spare(): HTMLTextAreaElement {
  if (!spareField) {
    spareField = document.createElement('textarea')
    spareField.tabIndex = -1
    spareField.setAttribute('aria-hidden', 'true')
    spareField.style.cssText =
      'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;pointer-events:none'
  }
  return spareField
}

// PLATFORM§10
export function takeTheInputMethodBack(): void {
  const terminal = document.activeElement
  if (!(terminal instanceof HTMLTextAreaElement) || !terminal.closest('.xterm')) return
  const stand = spare()
  document.body.appendChild(stand)
  handingTheKeysBack = true
  try {
    stand.focus({ preventScroll: true })
    terminal.focus({ preventScroll: true })
  } finally {
    handingTheKeysBack = false
    stand.remove()
  }
}
