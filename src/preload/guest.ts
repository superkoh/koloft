import { contextBridge, ipcRenderer } from 'electron'
import type { BrowserDialogAnswer } from '@shared/types'
import { endOfSelection, selectedWords, type SelectingPage } from './selectedWords'

// PLATFORM§12
const ask = (kind: string, message: string, defaultValue: string): BrowserDialogAnswer =>
  ipcRenderer.sendSync('browser:js-dialog', { kind, message, defaultValue })

// PLATFORM§11
const undecided = (name: string): boolean =>
  ipcRenderer.sendSync('browser:permission-undecided', name) === true

interface GuestClick {
  isTrusted: boolean
  target: {
    closest?(selector: string): { href?: string; getAttribute(name: string): string | null } | null
  } | null
  preventDefault(): void
  button?: number
  metaKey?: boolean
  ctrlKey?: boolean
}

const guest = globalThis as unknown as {
  addEventListener(type: 'click' | 'auxclick', fn: (e: GuestClick) => void, capture: boolean): void
  open(url: string, target: string, features: string): void
  location: { protocol: string }
}

// PLATFORM§12
guest.addEventListener(
  'click',
  (e) => {
    if (!e.isTrusted || guest.location.protocol === 'file:') return
    const href = e.target?.closest?.('a[href]')?.href ?? ''
    if (!href.toLowerCase().startsWith('file:')) return
    e.preventDefault()
    ipcRenderer.send('browser:link-blocked', href)
  },
  true
)

// PLATFORM§12
const backgroundOpen = (e: GuestClick): void => {
  if (!e.isTrusted) return
  const middle = e.button === 1
  const commandClickNotCtrl = e.button === 0 && e.metaKey === true
  if (!middle && !commandClickNotCtrl) return
  const link = e.target?.closest?.('a[href]')
  const href = link?.href ?? ''
  if (!href) return
  const written = link?.getAttribute('href') ?? ''
  const madeInsideThePage = written.startsWith('blob:')
  if (madeInsideThePage && link?.getAttribute('download') !== null) return
  e.preventDefault()
  if (madeInsideThePage) guest.open(written, '_blank', 'noopener')
  else ipcRenderer.send('browser:open-background', href)
}

guest.addEventListener('click', backgroundOpen, true)
guest.addEventListener('auxclick', backgroundOpen, true)

interface PageField {
  isContentEditable?: boolean
  tagName?: string
  type?: string
  value?: string
  defaultValue?: string
  checked?: boolean
  defaultChecked?: boolean
  options?: Iterable<{ defaultSelected: boolean }>
  selectedIndex?: number
  multiple?: boolean
  readOnly?: boolean
  disabled?: boolean
  shadowRoot?: { activeElement: PageField | null } | null
  contentDocument?: object | null
  contentWindow?: PageWindow | null
  blur(): void
  focus(options: { preventScroll: boolean }): void
}

interface PageEvent {
  isTrusted: boolean
  target: PageField | null
  currentTarget: PageWindow
  composedPath(): PageField[]
  stopImmediatePropagation(): void
}

interface PageListens {
  addEventListener(type: string, fn: (e: PageEvent) => void, capture: boolean): void
}

interface PageWindow extends PageListens {
  document: PageListens & {
    activeElement: PageField | null
    hasFocus(): boolean
    querySelectorAll(selector: string): Iterable<PageField>
  }
  performance: { getEntriesByType(type: string): { type?: string }[] }
  setTimeout(fn: () => void, ms: number): unknown
}

const page = globalThis as unknown as PageWindow

// PLATFORM§8
const windowsWithAnEdit = new Set<PageWindow>()
const tellWhetherAnEditIsLeft = (): void =>
  ipcRenderer.send('browser:page-edited', windowsWithAnEdit.size > 0)
const somethingWasEdited = (e: PageEvent): void => {
  if (!e.isTrusted || windowsWithAnEdit.has(e.currentTarget)) return
  windowsWithAnEdit.add(e.currentTarget)
  tellWhetherAnEditIsLeft()
}
const itsPageIsGone = (e: PageEvent): void => {
  if (e.isTrusted && windowsWithAnEdit.delete(e.currentTarget)) tellWhetherAnEditIsLeft()
}
const differsFromWhatThePageSet = (field: PageField): boolean => {
  if (field.options) {
    const given = [...field.options].findIndex((option) => option.defaultSelected)
    return field.selectedIndex !== (given < 0 && !field.multiple ? 0 : given)
  }
  if (field.type === 'checkbox' || field.type === 'radio')
    return field.checked !== field.defaultChecked
  return field.value !== field.defaultValue
}
const editsCameBackWithTheBackButton = (e: PageEvent): void => {
  const { document, performance } = e.currentTarget
  if (performance.getEntriesByType('navigation')[0]?.type !== 'back_forward') return
  if ([...document.querySelectorAll('input, textarea, select')].some(differsFromWhatThePageSet))
    somethingWasEdited(e)
}
const EVENTS_OF_AN_EDIT = ['input', 'beforeinput', 'paste', 'drop']
const listenForEdits = (win: PageWindow): void => {
  for (const edit of EVENTS_OF_AN_EDIT) win.addEventListener(edit, somethingWasEdited, true)
  win.addEventListener('pageshow', editsCameBackWithTheBackButton, true)
  win.addEventListener('pagehide', itsPageIsGone, true)
  win.document.addEventListener('load', listenInTheFrameThatLoaded, true)
}
const listenInFrame = (frame: PageField | null): void => {
  const ofThisSite = !!frame?.contentDocument
  if (ofThisSite && frame.contentWindow) listenForEdits(frame.contentWindow)
}
const listenInTheFrameThatLoaded = (e: PageEvent): void => listenInFrame(e.target)
listenForEdits(page)
page.addEventListener('blur', () => listenInFrame(caretHolder()), true)

const INPUT_TYPES_NO_WORD_IS_TYPED_IN = [
  'number',
  'date',
  'time',
  'datetime-local',
  'month',
  'week'
]
const TYPED_INPUT_TYPES = new Set([
  'text',
  'search',
  'url',
  'tel',
  'email',
  'password',
  ...INPUT_TYPES_NO_WORD_IS_TYPED_IN
])

const inputType = (el: PageField): string => (el.type || 'text').toLowerCase()

const isATextField = (el: PageField | null): boolean => {
  if (!el) return false
  if (el.isContentEditable || el.tagName === 'TEXTAREA') return true
  return el.tagName === 'INPUT' && TYPED_INPUT_TYPES.has(inputType(el))
}

const takesTyping = (el: PageField | null): boolean =>
  isATextField(el) && !el?.disabled && !el?.readOnly

const wordsAreTypedIn = (el: PageField): boolean =>
  takesTyping(el) && !INPUT_TYPES_NO_WORD_IS_TYPED_IN.includes(inputType(el))

const caretHolder = (): PageField | null => {
  let el = page.document.activeElement
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement
  return el
}

let fieldWithAWordOpen: PageField | null = null
let owedOnceTheWordIsPicked = false
let handingBack = false

// PLATFORM§10
const handTheInputMethodBack = (): void => {
  const field = caretHolder()
  if (!field || !page.document.hasFocus() || !wordsAreTypedIn(field)) return
  if (field === fieldWithAWordOpen) {
    owedOnceTheWordIsPicked = true
    return
  }
  handingBack = true
  field.blur()
  field.focus({ preventScroll: true })
  handingBack = false
}
for (const whatAFieldHearsWhenTheCaretMoves of ['blur', 'focusout', 'focus', 'focusin'])
  page.addEventListener(
    whatAFieldHearsWhenTheCaretMoves,
    (e) => {
      if (handingBack) e.stopImmediatePropagation()
    },
    true
  )
const tellMainTheUsersWordIsOpen = (open: boolean): void =>
  ipcRenderer.send('browser:user-composing', open)
const askTheWindowToHandItBack = (): void => ipcRenderer.send('browser:input-method-back-needed')
const aWordIsOpen = (e: PageEvent): void => {
  if (!e.isTrusted) return
  fieldWithAWordOpen = e.composedPath()[0] ?? null
  tellMainTheUsersWordIsOpen(true)
}
page.addEventListener('compositionstart', aWordIsOpen, true)
page.addEventListener('compositionupdate', aWordIsOpen, true)
const theUsersWordWasOpenUntilNow = (): boolean => {
  if (!fieldWithAWordOpen) return false
  fieldWithAWordOpen = null
  tellMainTheUsersWordIsOpen(false)
  return true
}
page.addEventListener(
  'compositionend',
  () => {
    if (!theUsersWordWasOpenUntilNow() || !owedOnceTheWordIsPicked) return
    owedOnceTheWordIsPicked = false
    askTheWindowToHandItBack()
  },
  true
)
ipcRenderer.on('browser:take-input-method-back', handTheInputMethodBack)

// PLATFORM§10
page.addEventListener(
  'focusout',
  (e) => {
    if (!isATextField(e.composedPath()[0] ?? null)) return
    page.setTimeout(() => {
      if (!page.document.hasFocus() || !takesTyping(caretHolder())) askTheWindowToHandItBack()
    }, 0)
  },
  true
)
page.addEventListener(
  'pagehide',
  () => {
    theUsersWordWasOpenUntilNow()
    if (takesTyping(caretHolder())) askTheWindowToHandItBack()
  },
  true
)

const selecting = globalThis as unknown as SelectingPage & {
  top: unknown
  requestAnimationFrame(fn: () => void): unknown
}
let endTold = ''
let endAsked = false
const tellWhereTheSelectionEnds = (end: ReturnType<typeof endOfSelection>): void => {
  const now = JSON.stringify(end)
  if (now === endTold) return
  endTold = now
  ipcRenderer.send('browser:selection-end', end)
}
const theSelectionMayHaveMoved = (): void => {
  if (endAsked) return
  endAsked = true
  selecting.requestAnimationFrame(() => {
    endAsked = false
    tellWhereTheSelectionEnds(endOfSelection(selecting))
  })
}
// PLATFORM§108
const isAFrameInAPage = selecting.top !== globalThis
if (!isAFrameInAPage) tellWhereTheSelectionEnds(null)
if (!isAFrameInAPage && !/^https?:$/.test(guest.location.protocol)) {
  ipcRenderer.on('browser:read-selected-words', () =>
    ipcRenderer.send('browser:selected-words-read', selectedWords(selecting))
  )
  for (const moved of ['selectionchange', 'scroll', 'resize', 'pageshow'])
    page.addEventListener(moved, theSelectionMayHaveMoved, true)
  page.addEventListener('pagehide', () => tellWhereTheSelectionEnds(null), true)
}

contextBridge.executeInMainWorld({
  func: (
    ask: (kind: string, message: string, defaultValue: string) => BrowserDialogAnswer,
    undecided: (name: string) => boolean
  ) => {
    // PLATFORM§14
    const nativeSource = new WeakMap<object, string>()
    const asNative = <T extends (...args: never[]) => unknown>(fn: T): T => {
      nativeSource.set(fn, `function ${fn.name}() { [native code] }`)
      return fn
    }
    const realToString = Function.prototype.toString
    Function.prototype.toString = asNative(
      {
        toString(this: unknown): string {
          return nativeSource.get(this as object) ?? realToString.call(this)
        }
      }.toString
    )

    type Brand = { brand: string; version: string }
    const withChrome = (list: Brand[] | undefined): Brand[] | undefined => {
      if (!list || list.some((b) => b.brand === 'Google Chrome')) return list
      const chromium = list.find((b) => b.brand === 'Chromium')
      return chromium ? [...list, { brand: 'Google Chrome', version: chromium.version }] : list
    }
    const uad = (globalThis.navigator as unknown as { userAgentData?: object }).userAgentData
    try {
      // PLATFORM§14
      const proto = uad ? (Object.getPrototypeOf(uad) as Record<string, unknown>) : undefined
      if (proto) {
        const brandsDesc = Object.getOwnPropertyDescriptor(proto, 'brands')
        const realBrands = brandsDesc?.get
        if (realBrands) {
          const holder = {
            get brands() {
              return withChrome(realBrands.call(this) as Brand[])
            }
          }
          Object.defineProperty(proto, 'brands', {
            ...brandsDesc,
            get: asNative(Object.getOwnPropertyDescriptor(holder, 'brands')!.get!)
          })
        }
        const hev = proto.getHighEntropyValues as
          ((h: string[]) => Promise<Record<string, unknown>>) | undefined
        if (hev) {
          proto.getHighEntropyValues = asNative(
            {
              async getHighEntropyValues(hints: string[]): Promise<Record<string, unknown>> {
                const r = await hev.call(this, hints)
                if (Array.isArray(r.brands)) r.brands = withChrome(r.brands as Brand[])
                if (Array.isArray(r.fullVersionList))
                  r.fullVersionList = withChrome(r.fullVersionList as Brand[])
                return r
              }
            }.getHighEntropyValues
          )
        }
      }
    } catch {}

    const w = globalThis as unknown as { chrome?: Record<string, unknown> }
    const chrome = w.chrome ?? (w.chrome = {})
    if (typeof chrome.loadTimes !== 'function') {
      chrome.loadTimes = asNative(function () {
        return {
          requestTime: 0,
          startLoadTime: 0,
          commitLoadTime: 0,
          finishDocumentLoadTime: 0,
          finishLoadTime: 0,
          firstPaintTime: 0,
          firstPaintAfterLoadTime: 0,
          navigationType: 'Other',
          wasFetchedViaSpdy: false,
          wasNpnNegotiated: false,
          npnNegotiatedProtocol: 'unknown',
          wasAlternateProtocolAvailable: false,
          connectionInfo: 'unknown'
        }
      })
    }
    if (typeof chrome.csi !== 'function') {
      chrome.csi = asNative(function () {
        return { startE: 0, onloadT: 0, pageT: 0, tran: 15 }
      })
    }
    if (!chrome.app) {
      chrome.app = {
        isInstalled: false,
        InstallState: {
          DISABLED: 'disabled',
          INSTALLED: 'installed',
          NOT_INSTALLED: 'not_installed'
        },
        RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' }
      }
    }

    const statusProto = (globalThis as unknown as { PermissionStatus?: { prototype: object } })
      .PermissionStatus?.prototype
    const stateDesc = statusProto && Object.getOwnPropertyDescriptor(statusProto, 'state')
    const realState = stateDesc?.get
    if (statusProto && realState) {
      const holder = {
        get state() {
          const state = realState.call(this) as string
          return state === 'denied' && undecided(String((this as { name?: unknown }).name))
            ? 'prompt'
            : state
        }
      }
      // PLATFORM§11
      Object.defineProperty(statusProto, 'state', {
        ...stateDesc,
        get: asNative(Object.getOwnPropertyDescriptor(holder, 'state')!.get!)
      })
    }

    // PLATFORM§12
    const dialogs = {
      alert(...args: unknown[]): void {
        ask('alert', String(args[0] ?? ''), '')
      },
      confirm(...args: unknown[]): boolean {
        return ask('confirm', String(args[0] ?? ''), '').ok === true
      },
      prompt(...args: unknown[]): string | null {
        const answer = ask('prompt', String(args[0] ?? ''), String(args[1] ?? ''))
        return answer.ok ? (answer.value ?? '') : null
      }
    }
    const page = globalThis as unknown as Record<string, unknown>
    page.alert = asNative(dialogs.alert)
    page.confirm = asNative(dialogs.confirm)
    page.prompt = asNative(dialogs.prompt)
  },
  args: [ask, undecided]
})
