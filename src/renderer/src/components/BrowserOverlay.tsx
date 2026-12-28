import { useCallback, useEffect, useRef, useState, type JSX } from 'react'
import { createPortal } from 'react-dom'
import { IconBack, IconClose, IconLinkOut } from '../icons'
import { BrowserGuest, type GuestElement } from './BrowserGuest'
import { BrowserModal } from './BrowserModal'
import { useStore } from '../store'
import '../browserOverlay.css'

const GUEST_ID_RETRY_MS = 50

const closersOfOpenOverlays: (() => void)[] = []

export function closeTopOverlay(): boolean {
  const close = closersOfOpenOverlays.at(-1)
  close?.()
  return !!close
}

export function BrowserOverlay({
  url,
  title,
  onClose
}: {
  url: string
  title?: string
  onClose: () => void
}): JSX.Element {
  const el = useRef<GuestElement | null>(null)
  const guestId = useRef<number | null>(null)
  const attached = useRef(false)
  const [pageTitle, setPageTitle] = useState('')
  const [current, setCurrent] = useState(url)
  const dialog = useStore((s) => s.overlayDialog)
  const setOverlayDialog = useStore((s) => s.setOverlayDialog)

  useEffect(() => {
    closersOfOpenOverlays.push(onClose)
    return () => void closersOfOpenOverlays.splice(closersOfOpenOverlays.indexOf(onClose), 1)
  }, [onClose])

  useEffect(() => {
    setCurrent(url)
    if (attached.current) {
      try {
        void el.current?.loadURL(url).catch(() => {})
      } catch {}
    }
  }, [url])

  // PLATFORM§8
  const register = useCallback((): void => {
    let id: number | undefined
    try {
      id = el.current?.getWebContentsId()
    } catch {
      setTimeout(register, GUEST_ID_RETRY_MS)
      return
    }
    if (typeof id !== 'number') return
    guestId.current = id
    window.api.browser.setOverlayGuest(id, true)
  }, [])

  const onAttached = useCallback((): void => {
    attached.current = true
    register()
  }, [register])

  useEffect(() => {
    return () => {
      const id = guestId.current
      if (id !== null) window.api.browser.setOverlayGuest(id, false)
    }
  }, [])

  const back = useCallback((): void => el.current?.goBack(), [])
  const external = useCallback((): void => {
    window.api.browser.openExternal(current)
  }, [current])

  const dialogIsThisGuests = dialog && dialog.guestId === guestId.current

  // PLATFORM§24 ADR-0013
  return createPortal(
    <div className="wovl">
      <div className="wovl-head">
        <button className="mini" aria-label="Back" onClick={back}>
          <IconBack size={14} />
        </button>
        <b>{title ?? pageTitle ?? ''}</b>
        <button className="mini" aria-label="Open in system browser" onClick={external}>
          <IconLinkOut size={14} />
        </button>
        <button className="mini" aria-label="Close" onClick={onClose}>
          <IconClose size={14} />
        </button>
      </div>
      <BrowserGuest
        url={url}
        visible
        onElement={(node) => {
          el.current = node
        }}
        onAttached={onAttached}
        onLoading={() => {}}
        onNavigate={setCurrent}
        onTitle={setPageTitle}
        onFail={() => {}}
        onCrash={() => {}}
        onClose={onClose}
      />
      {dialogIsThisGuests && dialog && (
        <BrowserModal
          dialog={dialog}
          inOverlay
          onAnswer={(id, answer) => {
            if (dialog.kind === 'auth') window.api.browser.answerAuthChallenge(id, answer)
            else window.api.browser.answerJsDialog(id, answer)
            setOverlayDialog(null)
          }}
        />
      )}
    </div>,
    document.body
  )
}
