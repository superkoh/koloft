import type { JSX } from 'react'
import type { BackendId } from '@shared/types'
import { BACKEND_LABEL, BACKEND_PRODUCT } from '@shared/sessionBackend'
import { useStore } from '../store'

export function InstallChoice({ backend }: { backend: BackendId }): JSX.Element {
  const openSignInTab = useStore((s) => s.openSignInTab)
  const install = async (): Promise<void> => {
    const r = await window.api.sessions.installTool(backend)
    if (r) openSignInTab(r, `Install ${BACKEND_PRODUCT[backend]}`)
  }
  return (
    <button className="choice" onClick={() => void install()}>
      <span className="choice-t">{BACKEND_LABEL[backend]}</span>
      <span className="choice-d">Not on this Mac. Click to install.</span>
    </button>
  )
}
