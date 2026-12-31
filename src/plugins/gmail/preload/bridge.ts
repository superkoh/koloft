import type { PreloadIpc } from '@core/ipc'
import { CHANNELS } from '../shared/ipc'

export interface GmailBridge {
  gmail: {
    allMailHidden(): Promise<string[]>
    onAllMailHidden(cb: (accountIds: string[]) => void): () => void
  }
}

export const bridge = (ipc: PreloadIpc): GmailBridge => ({
  gmail: {
    allMailHidden: () => ipc.invoke(CHANNELS.allMailHidden),
    onAllMailHidden: (cb) => ipc.listen(CHANNELS.allMailHidden, cb)
  }
})
