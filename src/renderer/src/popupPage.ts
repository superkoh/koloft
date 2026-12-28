import type { PopupShown, PopupState } from '@shared/types'
import type { GuestElement } from './components/BrowserGuest'

export const A_WEB_PAGE = 'webview, .bguest'

const KEYS_CHECK_MS = 50
const OCCLUSION_CHECK_MS = 100
const WAITS_FOR_THE_PICTURE_MS = 300
const BLANK_PICTURE = 'linear-gradient(#fff, #fff)'

type OcclusionEntry = IntersectionObserverEntry & { isVisible: boolean }

export interface PopupStandIn {
  show(onScreen: boolean): void
  stop(): void
}

// PLATFORM§8
export function standInForPopup(el: GuestElement, popup: number): PopupStandIn {
  const call = (what: string, ...args: unknown[]): Promise<unknown> =>
    window.api.browser.callPopup(popup, what, ...args)
  let state: PopupState = { url: '', loading: false, canBack: false, canForward: false, opener: 0 }
  let onScreen = false
  let covered = false
  let keysCheck: ReturnType<typeof setInterval> | undefined

  Object.assign(el, {
    getWebContentsId: () => popup,
    openerGuestId: () => state.opener,
    getURL: () => state.url,
    isLoading: () => state.loading,
    canGoBack: () => state.canBack,
    canGoForward: () => state.canForward,
    focus: () => {
      takeTheCaret()
      void call('focus')
    },
    ...Object.fromEntries(
      [
        'loadURL',
        'reload',
        'stop',
        'goBack',
        'goForward',
        'setZoomFactor',
        'findInPage',
        'stopFindInPage',
        'executeJavaScript'
      ].map((what) => [what, (...args: unknown[]) => call(what, ...args)])
    )
  })

  const takeTheCaret = (): void => HTMLElement.prototype.focus.call(el, { preventScroll: true })
  const stopKeysCheck = (): void => {
    clearInterval(keysCheck)
    keysCheck = undefined
  }
  // PLATFORM§10
  const popupHasTheKeys = (): void => {
    takeTheCaret()
    el.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    keysCheck ??= setInterval(() => {
      if (document.activeElement === el) return
      stopKeysCheck()
      void call('giveKoloftTheKeys')
    }, KEYS_CHECK_MS)
  }

  const place = (): void => {
    const { x, y, width, height } = el.getBoundingClientRect()
    const shown: PopupShown = !onScreen
      ? 'off-screen'
      : el.style.backgroundImage
        ? 'under-something'
        : 'in-its-tab'
    void call('place', { x, y, width, height }, shown)
  }
  const standStill = (picture: string): void => {
    if (!covered || !onScreen) return
    el.style.backgroundImage = picture
    place()
  }
  const cover = async (): Promise<void> => {
    const late = setTimeout(() => standStill(BLANK_PICTURE), WAITS_FOR_THE_PICTURE_MS)
    const picture = await call('picture')
    clearTimeout(late)
    standStill(picture ? `url(${picture})` : BLANK_PICTURE)
  }
  const occlusion = new IntersectionObserver(
    (entries) => {
      const nowCovered = !(entries[entries.length - 1] as OcclusionEntry).isVisible
      if (nowCovered === covered) return
      covered = nowCovered
      if (covered) void cover()
      else uncover()
    },
    { threshold: [0, 1], trackVisibility: true, delay: OCCLUSION_CHECK_MS } as object
  )
  const uncover = (): void => {
    el.style.backgroundImage = ''
    place()
  }
  const box = new ResizeObserver(place)
  const placeOnScreen = (): void => {
    if (onScreen) place()
  }

  const offEvents = window.api.browser.onPopupEvent((e) => {
    if (e.guestId !== popup) return
    if (e.state) state = e.state
    if (e.type === 'popup-focus') popupHasTheKeys()
    else if (e.type === 'popup-blur') stopKeysCheck()
    else el.dispatchEvent(Object.assign(new Event(e.type), e.detail))
  })

  const partsThatPushItAround = el.closest('.wb-col')?.parentElement?.children ?? []
  for (const part of [el, ...partsThatPushItAround]) box.observe(part)
  window.addEventListener('resize', placeOnScreen)
  void call('report')

  return {
    show: (next) => {
      onScreen = next
      covered = false
      occlusion.disconnect()
      uncover()
      if (onScreen) occlusion.observe(el)
    },
    stop: () => {
      stopKeysCheck()
      offEvents()
      occlusion.disconnect()
      box.disconnect()
      window.removeEventListener('resize', placeOnScreen)
    }
  }
}
