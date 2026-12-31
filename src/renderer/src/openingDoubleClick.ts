const A_WINDOW_OVER_THE_APP = '.modal-backdrop, .bmodal-backdrop'

function windowsOnScreen(): Set<Element> {
  const inThePage = [...document.querySelectorAll(A_WINDOW_OVER_THE_APP)]
  return new Set(inThePage.filter((el) => el.checkVisibility()))
}

export function dropTheRestOfADoubleClickThatOpenedAWindow(): void {
  let openAtTheFirstPress = new Set<Element>()

  const onPress = (e: MouseEvent): void => {
    // PLATFORM§5
    if (e.detail < 2) {
      if (e.type === 'mousedown') openAtTheFirstPress = windowsOnScreen()
      return
    }
    const hit = (e.target as Element).closest(A_WINDOW_OVER_THE_APP)
    if (!hit || openAtTheFirstPress.has(hit)) return
    e.preventDefault()
    e.stopPropagation()
  }

  window.addEventListener('mousedown', onPress, true)
  window.addEventListener('click', onPress, true)
}
