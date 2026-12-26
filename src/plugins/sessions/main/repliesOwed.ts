export interface OwedToSession {
  owner: string
  asked?: string
  askedMaybeDuringATurn?: { text: string; at: number }
}

interface OwedSessionEntry extends OwedToSession {
  waiting: boolean
  notAnsweredBefore?: OwedSessionEntry
  suppressedBy?: Set<object>
}

interface EndedTurn {
  reply: string
  said: readonly { text: string; at: number }[]
}

function newestFirst(newest: OwedSessionEntry | undefined): OwedSessionEntry[] {
  const all: OwedSessionEntry[] = []
  for (let owed = newest; owed; owed = owed.notAnsweredBefore) all.push(owed)
  return all
}

const took = (turn: EndedTurn, words: string): boolean =>
  turn.said.some((line) => line.text.includes(words))

function aLaterTurnAnswers(owed: OwedToSession, turn: EndedTurn, theNextBegan: boolean): boolean {
  const { asked, askedMaybeDuringATurn: message } = owed
  if (asked !== undefined) return !took(turn, asked)
  if (message && !took(turn, message.text)) {
    const [itsPrompt] = turn.said
    const beganBeforeTheMessage = itsPrompt ? itsPrompt.at < message.at : theNextBegan
    if (beganBeforeTheMessage) return true
  }
  return theNextBegan && !turn.reply.trim()
}

export class RepliesOwed {
  private toSessions = new Map<string, OwedSessionEntry>()

  owesItsReply(tab: string): boolean {
    const owed = this.toSessions.get(tab)
    return !!owed && !owed.suppressedBy?.size
  }

  owesSession(tab: string, sessionId: string): boolean {
    const owed = this.toSessions.get(tab)
    return !!owed && !owed.suppressedBy?.size && owed.owner === sessionId
  }

  waitsOnSession(tab: string, sessionId: string): boolean {
    const owed = this.toSessions.get(tab)
    return !!owed && !owed.suppressedBy?.size && owed.waiting && owed.owner === sessionId
  }

  oweSession(tab: string, owed: OwedToSession): void {
    this.toSessions.set(tab, { ...owed, waiting: true })
  }

  forgetSession(tab: string): void {
    this.toSessions.delete(tab)
  }

  suppressSession(tab: string, matches: (owner: string) => boolean): object | undefined {
    const owed = newestFirst(this.toSessions.get(tab)).findLast(({ owner }) => matches(owner))
    if (!owed) return undefined
    const token = {}
    ;(owed.suppressedBy ??= new Set()).add(token)
    return token
  }

  unsuppressSession(token: object): void {
    for (const owed of [...this.toSessions.values()].flatMap(newestFirst)) {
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
    const before = this.toSessions.get(tab)
    const entry: OwedSessionEntry | undefined = owed && {
      ...owed,
      waiting: true,
      ...(owed.askedMaybeDuringATurn && { notAnsweredBefore: before })
    }
    if (entry) this.toSessions.set(tab, entry)
    const takeBack = (): void => {
      if (!entry || this.toSessions.get(tab) !== entry) return
      const left = entry.askedMaybeDuringATurn ? entry.notAnsweredBefore : before
      if (left) this.toSessions.set(tab, { ...left, waiting: left.waiting && entry.waiting })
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

  turnEnded(
    tab: string,
    turn: EndedTurn,
    payOwner: (owner: string) => boolean,
    theNextBegan = false
  ): boolean {
    const reply = turn.reply.trim()
    const all = newestFirst(this.toSessions.get(tab))
    const newestAnswered = all.findIndex((owed) => !aLaterTurnAnswers(owed, turn, theNextBegan))
    if (newestAnswered < 0) return false
    const answered = all.slice(newestAnswered)
    if (newestAnswered > 0) delete all[newestAnswered - 1].notAnsweredBefore
    else this.toSessions.delete(tab)
    if (answered.some((owed) => owed.suppressedBy?.size)) return false
    return !!reply && payOwner(answered[0].owner)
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
