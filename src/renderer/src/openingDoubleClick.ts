const A_QUESTION_OR_FORM = '.modal-backdrop, .bmodal-backdrop, .bperm'

function questionsAndFormsOnScreen(): Set<Element> {
  const inThePage = [...document.querySelectorAll(A_QUESTION_OR_FORM)]
  return new Set(inThePage.filter((el) => el.checkVisibility({ visibilityProperty: true })))
}

export function dropTheRestOfADoubleClickThatOpenedAWindow(): void {
  let openAtTheFirstPress = new Set<Element>()

  const onPress = (e: MouseEvent): void => {
    // PLATFORM§5
    if (e.detail < 2) {
      if (e.type === 'mousedown') openAtTheFirstPress = questionsAndFormsOnScreen()
      return
    }
    const hit = (e.target as Element).closest(A_QUESTION_OR_FORM)
    if (!hit || openAtTheFirstPress.has(hit)) return
    e.preventDefault()
    e.stopPropagation()
  }

  window.addEventListener('mousedown', onPress, true)
  window.addEventListener('click', onPress, true)
}
