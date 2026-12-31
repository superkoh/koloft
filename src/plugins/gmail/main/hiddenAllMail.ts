import type { MainIpc } from '@core/ipc'
import { CHANNELS } from '../shared/ipc'

type SayWhetherItIsHidden = (accountId: string, isHidden: boolean) => void

export function registerHiddenAllMail(ipc: MainIpc): SayWhetherItIsHidden {
  const hideIt = new Set<string>()
  ipc.handle(CHANNELS.allMailHidden, () => [...hideIt])
  return (accountId, isHidden) => {
    if (hideIt.has(accountId) === isHidden) return
    if (isHidden) hideIt.add(accountId)
    else hideIt.delete(accountId)
    ipc.push(CHANNELS.allMailHidden, [...hideIt])
  }
}
