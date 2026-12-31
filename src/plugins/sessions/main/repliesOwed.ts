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

const withLineEndsAlike = (text: string): string =>
  text
    .split('\n')
    .map((line) => `${line.trimEnd()}\n`)
    .join('')

export function takenBy<M extends { text?: string }>(
  turn: Pick<EndedTurn, 'said'>,
  messages: readonly M[]
): Set<M> {
  const taken = new Set<M>()
  const said = turn.said.map((line) => withLineEndsAlike(line.text))
  const longestFirst = [...messages].sort((a, b) => (b.text?.length ?? 0) - (a.text?.length ?? 0))
  for (const message of longestFirst) {
    const text = message.text && withLineEndsAlike(message.text)
    const line = text ? said.findIndex((words) => words.includes(text)) : -1
    if (!text || line < 0) continue
    said[line] = withLineEndsAlike(said[line].replace(text, '\n'))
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

  private add(tab: string, entry: OwedSessionEntry): OwedSessionEntry[] {
    const before = this.toSessions.get(tab) ?? []
    const isReplaced = (other: OwedSessionEntry): boolean =>
      other.owner !== entry.owner ||
      (other.asked === undefined && (entry.asked === undefined || !!other.stillBeingSent))
    const kept = before.filter((other) => !isReplaced(other))
    const theTurnRunningNowAnswersIt = entry.asked === undefined
    this.toSessions.set(tab, theTurnRunningNowAnswersIt ? [entry, ...kept] : [...kept, entry])
    return before.filter(isReplaced)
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
    this.add(tab, { ...owed, waiting: true })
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
    const entry: OwedSessionEntry | undefined = owed && {
      ...owed,
      waiting: true,
      stillBeingSent: true
    }
    const replaced = entry ? this.add(tab, entry) : []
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
    const newestAnswered = all.findLastIndex(
      (owed) => owed.asked === undefined || taken.includes(owed)
    )
    const answered = all.slice(0, newestAnswered + 1)
    const newest = answered.at(-1)
    const theNextTurnPays = !!newest && newest.asked === undefined && !reply && theNextBegan
    if (theNextTurnPays) return false
    const forALaterTurn = all.slice(answered.length)
    for (const owed of forALaterTurn) delete owed.suppressedBy
    this.keep(tab, forALaterTurn)
    if (!newest || !reply || answered.some((owed) => owed.suppressedBy?.size)) return false
    return payOwner(newest.owner)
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
