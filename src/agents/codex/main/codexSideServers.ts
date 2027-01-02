import type { CodexRpc } from './codexTransport'

export const SIDE_SERVER_IDLE_MS = 60_000

interface SideServer {
  rpc: CodexRpc
  asking: number
  answered?: true
  idle?: ReturnType<typeof setTimeout>
}

// CODEX§15
export class CodexSideServers<Key = string | undefined> {
  private open = new Map<Key, SideServer>()

  constructor(private start: (key: Key) => CodexRpc) {}

  get anyOpen(): boolean {
    return this.open.size > 0
  }

  isOpen(key: Key): boolean {
    const side = this.open.get(key)
    return !!side?.answered && !side.rpc.isClosed
  }

  async ask<T>(key: Key, use: (rpc: CodexRpc) => Promise<T>, start = this.start): Promise<T> {
    let side = this.open.get(key)
    if (!side || side.rpc.isClosed) {
      side = { rpc: start(key), asking: 0 }
      this.open.set(key, side)
    }
    clearTimeout(side.idle)
    side.asking++
    try {
      const answer = await use(side.rpc)
      side.answered = true
      return answer
    } finally {
      side.asking--
      if (!side.asking && this.open.get(key) === side)
        side.idle = setTimeout(() => void this.forget(key), SIDE_SERVER_IDLE_MS)
    }
  }

  async forget(key: Key): Promise<void> {
    const side = this.open.get(key)
    if (!side) return
    this.open.delete(key)
    clearTimeout(side.idle)
    await side.rpc.close().catch(() => {})
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.open.keys()].map((key) => this.forget(key)))
  }
}
