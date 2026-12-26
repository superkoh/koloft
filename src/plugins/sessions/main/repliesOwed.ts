export interface OwedToSession {
  owner: string
  asked?: string
}

interface OwedSessionEntry extends OwedToSession {
  waiting: boolean
  stillBeingSent?: boolean
  suppressedBy?: Set<object>
}

interface EndedTurn {
  reply: string
  said: readonly { text: string }[]
}

export function takenBy<M extends { text?: string }>(
  turn: Pick<EndedTurn, 'said'>,
  messages: readonly M[]
): Set<M> {
  const taken = new Set<M>()
  const said = turn.said.map((line) => line.text)
  const longestFirst = [...messages].sort((a, b) => (b.text?.length ?? 0) - (a.text?.length ?? 0))
  for (const message of longestFirst) {
    const { text } = message
    const line = text ? said.findIndex((words) => words.includes(text)) : -1
    if (!text || line < 0) continue
    said[line] = said[line].replace(text, () => '')
    taken.add(message)
  }
  return taken
}

export class RepliesOwed {
  private toSessions = new Map<string, OwedSessionEntry[]>()

  private newest(tab: string): OwedSessionEntry | undefined {
    return this.toSessions.get(tab)?.at(-1)
  }

  private keep(tab: string, owed: OwedSessionEntry[]): void {
    if (owed.length) this.toSessions.set(tab, owed)
    else this.toSessions.delete(tab)
  }

  owesItsReply(tab: string): boolean {
    const owed = this.newest(tab)
    return !!owed && !owed.suppressedBy?.size
  }

  owesSession(tab: string, sessionId: string): boolean {
    const owed = this.newest(tab)
    return !!owed && !owed.suppressedBy?.size && owed.owner === sessionId
  }

  waitsOnSession(tab: string, sessionId: string): boolean {
    const owed = this.newest(tab)
    return !!owed && !owed.suppressedBy?.size && owed.waiting && owed.owner === sessionId
  }

  oweSession(tab: string, owed: OwedToSession): void {
    this.toSessions.set(tab, [{ ...owed, waiting: true }])
  }

  suppressSession(tab: string, matches: (owner: string) => boolean): object | undefined {
    const oldest = this.toSessions.get(tab)?.find((owed) => matches(owed.owner))
    if (!oldest) return undefined
    const token = {}
    ;(oldest.suppressedBy ??= new Set()).add(token)
    return token
  }

  unsuppressSession(token: object): void {
    for (const owed of [...this.toSessions.values()].flat()) {
      if (!owed.suppressedBy?.delete(token)) continue
      if (owed.suppressedBy.size === 0) delete owed.suppressedBy
      return
    }
  }

  async owing<T>(
    tab: string,
    owed: OwedToSession | undefined,
    act: () => Promise<T>,
    failed: (result: T) => boolean = () => false
  ): Promise<T> {
    const before = this.toSessions.get(tab) ?? []
    const entry: OwedSessionEntry | undefined = owed && {
      ...owed,
      waiting: true,
      stillBeingSent: true
    }
    const isAnsweredToo = (other: OwedSessionEntry): boolean =>
      owed?.asked !== undefined &&
      other.owner === owed.owner &&
      (other.asked !== undefined || !other.stillBeingSent)
    const replaced = before.filter((other) => !isAnsweredToo(other))
    if (entry) this.toSessions.set(tab, [...before.filter(isAnsweredToo), entry])
    const takeBack = (): void => {
      const now = this.toSessions.get(tab)
      if (!entry || !now?.includes(entry)) return
      const left = [...replaced, ...now.filter((other) => other !== entry)]
      for (const other of left) other.waiting &&= entry.waiting
      this.keep(tab, left)
    }
    try {
      const result = await act()
      if (failed(result)) takeBack()
      return result
    } catch (error) {
      takeBack()
      throw error
    } finally {
      delete entry?.stillBeingSent
    }
  }

  turnStopped(tab: string): void {
    for (const owed of this.toSessions.get(tab) ?? [])
      if (owed.asked === undefined) owed.waiting = false
  }

  stopWaiting(tab: string): void {
    for (const owed of this.toSessions.get(tab) ?? []) owed.waiting = false
  }

  turnEnded(
    tab: string,
    turn: EndedTurn,
    payOwner: (owner: string) => boolean,
    theNextBegan = false
  ): boolean {
    const reply = turn.reply.trim()
    const all = this.toSessions.get(tab) ?? []
    const messages = all.map((owed) => ({ owed, text: owed.asked }))
    const taken = [...takenBy(turn, messages)].map((message) => message.owed)
    const newestAnswered = all.findLast((owed) => owed.asked === undefined || taken.includes(owed))
    if (!newestAnswered) return false
    const theNextTurnPays = newestAnswered.asked === undefined && !reply && theNextBegan
    if (theNextTurnPays) return false
    const answered = all.slice(0, all.indexOf(newestAnswered) + 1)
    this.keep(tab, all.slice(answered.length))
    if (answered.some((owed) => owed.suppressedBy?.size)) return false
    return !!reply && payOwner(newestAnswered.owner)
  }

  forget(tab: string): void {
    this.toSessions.delete(tab)
  }

  moved(oldTab: string, newTab: string): void {
    const debt = this.toSessions.get(oldTab)
    if (debt === undefined) return
    this.toSessions.delete(oldTab)
    this.toSessions.set(newTab, debt)
  }
}
