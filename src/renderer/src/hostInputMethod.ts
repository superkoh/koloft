import { A_FIELD_WORDS_ARE_TYPED_IN } from './dialogOpen'

const WHAT_A_FIELD_HEARS_WHEN_THE_CARET_MOVES = ['blur', 'focusout', 'focus', 'focusin'] as const

let fieldWithAWordOpen: EventTarget | null = null
let owedOnceTheWordIsPicked = false
let handBackFrame = 0

const keepFromEveryListener = (e: Event): void => e.stopImmediatePropagation()

// PLATFORM§10
function handTheInputMethodBack(): void {
  handBackFrame = 0
  const field = document.activeElement
  if (!(field instanceof HTMLElement) || !field.matches(A_FIELD_WORDS_ARE_TYPED_IN)) return
  if (field === fieldWithAWordOpen) {
    owedOnceTheWordIsPicked = true
    return
  }
  const stand = document.createElement('textarea')
  stand.style.cssText = 'position:fixed;left:-9999px'
  document.body.appendChild(stand)
  for (const type of WHAT_A_FIELD_HEARS_WHEN_THE_CARET_MOVES)
    window.addEventListener(type, keepFromEveryListener, true)
  stand.focus({ preventScroll: true })
  field.focus({ preventScroll: true })
  for (const type of WHAT_A_FIELD_HEARS_WHEN_THE_CARET_MOVES)
    window.removeEventListener(type, keepFromEveryListener, true)
  stand.remove()
}

function handItBackNextFrame(): void {
  handBackFrame ||= requestAnimationFrame(handTheInputMethodBack)
}

// PLATFORM§10
export function watchTheHostInputMethod(): void {
  const aWordIsOpen = (e: Event): void => {
    fieldWithAWordOpen = e.target
    window.api.browser.reportComposing(true)
  }
  const theWordIsPicked = (): void => {
    fieldWithAWordOpen = null
    window.api.browser.reportComposing(false)
    if (!owedOnceTheWordIsPicked) return
    owedOnceTheWordIsPicked = false
    setTimeout(handItBackNextFrame, 0)
  }
  document.addEventListener('compositionstart', aWordIsOpen, true)
  document.addEventListener('compositionupdate', aWordIsOpen, true)
  document.addEventListener('compositionend', theWordIsPicked, true)
  window.api.browser.onTakeInputMethodBack(handItBackNextFrame)
}
