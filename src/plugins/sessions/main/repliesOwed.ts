export interface OwedToSession {
  owner: string
  asked?: string
}

interface OwedSessionEntry extends OwedToSession {
  waiting: boolean
}

export type ReplyListener = (reply: string) => void

interface EndedTurn {
  reply: string
  said: readonly { text: string }[]
}

export class RepliesOwed {
  private toSessions = new Map<string, OwedSessionEntry>()
  private toListeners = new Map<string, ReplyListener>()

  owesItsReply(tab: string): boolean {
    return this.toSessions.has(tab) || this.toListeners.has(tab)
  }

  owesSession(tab: string, sessionId: string): boolean {
    return this.toSessions.get(tab)?.owner === sessionId
  }

  waitsOnSession(tab: string, sessionId: string): boolean {
    const owed = this.toSessions.get(tab)
    return !!owed && owed.waiting && owed.owner === sessionId
  }

  oweSession(tab: string, owed: OwedToSession): void {
    this.toSessions.set(tab, { ...owed, waiting: true })
  }

  forgetSession(tab: string): void {
    this.toSessions.delete(tab)
  }

  takeSession(tab: string, matches: (owner: string) => boolean): OwedSessionEntry | undefined {
    const owed = this.toSessions.get(tab)
    if (!owed || !matches(owed.owner)) return undefined
    this.toSessions.delete(tab)
    return owed
  }

  restoreSession(tab: string, owed: OwedSessionEntry | undefined): void {
    if (owed && !this.toSessions.has(tab)) this.toSessions.set(tab, owed)
  }

  oweListener(tab: string, listener: ReplyListener): void {
    this.toListeners.set(tab, listener)
  }

  async owing<T>(
    tab: string,
    owed: OwedToSession | undefined,
    act: () => Promise<T>,
    failed: (result: T) => boolean = () => false
  ): Promise<T> {
    const before = this.toSessions.get(tab)
    const entry: OwedSessionEntry | undefined = owed ? { ...owed, waiting: true } : undefined
    if (entry) this.toSessions.set(tab, entry)
    const takeBack = (): void => {
      if (!entry || this.toSessions.get(tab) !== entry) return
      if (before) this.toSessions.set(tab, { ...before, waiting: before.waiting && entry.waiting })
      else this.toSessions.delete(tab)
    }
    try {
      const result = await act()
      if (failed(result)) takeBack()
      return result
    } catch (error) {
      takeBack()
      throw error
    }
  }

  turnStopped(tab: string): void {
    const owed = this.toSessions.get(tab)
    if (owed && owed.asked === undefined) owed.waiting = false
  }

  stopWaiting(tab: string): void {
    const owed = this.toSessions.get(tab)
    if (owed) owed.waiting = false
  }

  turnEnded(tab: string, turn: EndedTurn, payOwner: (owner: string) => boolean): boolean {
    const reply = turn.reply.trim()
    const listener = this.toListeners.get(tab)
    if (listener && reply) {
      this.toListeners.delete(tab)
      listener(reply)
      return true
    }
    const owed = this.toSessions.get(tab)
    if (!owed) return false
    const { owner, asked } = owed
    if (asked !== undefined && !turn.said.some((l) => l.text.includes(asked))) return false
    this.toSessions.delete(tab)
    return !!reply && payOwner(owner)
  }

  forget(tab: string): void {
    this.toSessions.delete(tab)
    this.toListeners.delete(tab)
  }

  moved(oldTab: string, newTab: string): void {
    carryOver(this.toSessions, oldTab, newTab)
    carryOver(this.toListeners, oldTab, newTab)
  }
}

function carryOver<V>(debts: Map<string, V>, oldTab: string, newTab: string): void {
  const debt = debts.get(oldTab)
  if (debt === undefined) return
  debts.delete(oldTab)
  debts.set(newTab, debt)
}
