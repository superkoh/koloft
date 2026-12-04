const WHAT_A_FIELD_HEARS_WHEN_THE_CARET_MOVES = ['blur', 'focusout', 'focus', 'focusin'] as const
const A_FIELD_WORDS_ARE_TYPED_IN = 'textarea, input'

let composing = false
let owedOnceTheWordIsPicked = false
let handBackFrame = 0

const keepFromEveryListener = (e: Event): void => e.stopImmediatePropagation()

// PLATFORM§10
function handTheInputMethodBack(): void {
  handBackFrame = 0
  const field = document.activeElement
  if (!(field instanceof HTMLElement) || !field.matches(A_FIELD_WORDS_ARE_TYPED_IN)) return
  if (composing) {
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

export function handTheInputMethodBackWhenAPageFieldLosesTheCaret(): void {
  window.addEventListener(
    'compositionstart',
    () => {
      composing = true
    },
    true
  )
  window.addEventListener(
    'compositionend',
    () => {
      composing = false
      if (!owedOnceTheWordIsPicked) return
      owedOnceTheWordIsPicked = false
      setTimeout(handItBackNextFrame, 0)
    },
    true
  )
  window.api.browser.onTakeInputMethodBack(handItBackNextFrame)
}
