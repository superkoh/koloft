const A_WINDOW_OVER_THE_APP = '.modal-backdrop, .bmodal-backdrop'

export function dropTheRestOfADoubleClickThatOpenedAWindow(): void {
  let openAtTheFirstPress = new Set<Element>()

  const onPress = (e: MouseEvent): void => {
    if (e.detail < 2) {
      if (e.type === 'mousedown')
        openAtTheFirstPress = new Set(document.querySelectorAll(A_WINDOW_OVER_THE_APP))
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
