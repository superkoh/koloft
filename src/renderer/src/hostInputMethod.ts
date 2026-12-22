import type { GuestElement } from './components/BrowserGuest'
import { guestId } from './components/WorkbenchWebGuests'
import { A_WEB_PAGE } from './popupPage'

const WHAT_A_FIELD_HEARS_WHEN_THE_CARET_MOVES = ['blur', 'focusout', 'focus', 'focusin'] as const
const A_FIELD_WORDS_ARE_TYPED_IN =
  'textarea, input:not([type]), input[type=text], input[type=search], input[type=url], input[type=tel], input[type=email], input[type=password]'

let fieldWithAWordOpen: EventTarget | null = null
let owedOnceTheWordIsPicked = false
let handBackFrame = 0
let handingBack = false

// PLATFORM§10
function handTheInputMethodBack(): void {
  handBackFrame = 0
  const field = document.activeElement
  if (!(field instanceof HTMLElement)) return
  if (field.matches(A_WEB_PAGE)) {
    window.api.browser.takeInputMethodBackInPage(guestId(field as GuestElement))
    return
  }
  if (!field.matches(A_FIELD_WORDS_ARE_TYPED_IN)) return
  if (field === fieldWithAWordOpen) {
    owedOnceTheWordIsPicked = true
    return
  }
  const stand = document.createElement('textarea')
  stand.style.cssText = 'position:fixed;left:-9999px'
  document.body.appendChild(stand)
  handingBack = true
  stand.focus({ preventScroll: true })
  field.focus({ preventScroll: true })
  handingBack = false
  stand.remove()
}

function handItBackNextFrame(): void {
  handBackFrame ||= requestAnimationFrame(handTheInputMethodBack)
}

// PLATFORM§10
export function watchTheHostInputMethod(): void {
  const keepAHandBackFromEveryListener = (e: Event): void => {
    if (handingBack) e.stopImmediatePropagation()
  }
  for (const type of WHAT_A_FIELD_HEARS_WHEN_THE_CARET_MOVES)
    window.addEventListener(type, keepAHandBackFromEveryListener, true)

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
