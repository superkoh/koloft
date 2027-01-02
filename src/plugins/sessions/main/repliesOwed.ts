export interface OwedToSession {
  owner: string
  asked?: string
}

interface OwedSessionEntry extends OwedToSession {
  waiting: boolean
  stillBeingSent?: boolean
  itsWordsFollow?: boolean
  cameFromItsOldTab?: boolean
  suppressedBy?: Set<object>
}

interface EndedTurn {
  reply: string
  said: readonly { text: string }[]
}

export const withItsLineEnd = (text: string): string => `${text}\n`

export function takenBy<M extends { text?: string }>(
  turn: Pick<EndedTurn, 'said'>,
  messages: readonly M[]
): Set<M> {
  const taken = new Set<M>()
  const said = turn.said.map((line) => withItsLineEnd(line.text))
  const length = ({ text }: M): number => text?.trimEnd().length ?? 0
  const longestFirst = [...messages].sort((a, b) => length(b) - length(a))
  for (const message of longestFirst) {
    const { text } = message
    const line = text ? said.findIndex((words) => words.includes(text)) : -1
    if (!text || line < 0) continue
    said[line] = said[line].replace(text, () => '')
    taken.add(message)
  }
  return taken
}

function payEach([first, ...others]: string[], payOwner: (owner: string) => boolean): boolean {
  if (first === undefined) return false
  let paid = false
  try {
    paid = payOwner(first)
  } finally {
    paid = payEach(others, payOwner) || paid
  }
  return paid
}

export class RepliesOwed {
  private toSessions = new Map<string, OwedSessionEntry[]>()

  constructor(private receiverOf = (owner: string): string => owner) {}

  private notYetReported(tab: string): OwedSessionEntry[] {
    return (this.toSessions.get(tab) ?? []).filter((owed) => !owed.suppressedBy?.size)
  }

  private keep(tab: string, owed: OwedSessionEntry[]): void {
    if (owed.length) this.toSessions.set(tab, owed)
    else this.toSessions.delete(tab)
  }

  private drop(entry: OwedSessionEntry): void {
    const without = (all: OwedSessionEntry[]): OwedSessionEntry[] => all.filter((o) => o !== entry)
    for (const [tab, all] of this.toSessions) this.keep(tab, without(all))
  }

  private add(tab: string, entry: OwedSessionEntry): OwedSessionEntry[] {
    const before = this.toSessions.get(tab) ?? []
    const isReplaced = (other: OwedSessionEntry): boolean =>
      this.receiverOf(other.owner) === this.receiverOf(entry.owner) &&
      other.asked === undefined &&
      (entry.asked === undefined || !!other.stillBeingSent)
    const kept = before.filter((other) => !isReplaced(other))
    const theTurnRunningNowAnswersIt = entry.asked === undefined
    this.toSessions.set(tab, theTurnRunningNowAnswersIt ? [entry, ...kept] : [...kept, entry])
    return before.filter(isReplaced)
  }

  owesItsReply(tab: string): boolean {
    return this.notYetReported(tab).length > 0
  }

  owesSession(tab: string, matches: (owner: string) => boolean): boolean {
    return this.notYetReported(tab).some((owed) => matches(owed.owner))
  }

  waitsOnSession(tab: string, sessionId: string): boolean {
    return this.notYetReported(tab).some((owed) => owed.waiting && owed.owner === sessionId)
  }

  oweSession(tab: string, owed: OwedToSession): void {
    this.add(tab, { ...owed, waiting: true })
  }

  oweSessionAgain(tab: string, owed: OwedToSession): void {
    const before = this.toSessions
      .get(tab)
      ?.find((o) => o.cameFromItsOldTab && o.asked?.trim() === owed.asked?.trim())
    if (!before) return this.oweSession(tab, owed)
    Object.assign(before, { waiting: true, cameFromItsOldTab: false, suppressedBy: undefined })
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
    act: (failedLater: () => void, itsWordsFollow: () => void) => Promise<T>,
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
      const result = await act(
        () => entry && this.drop(entry),
        () => entry && (entry.itsWordsFollow = true)
      )
      if (failed(result)) takeBack()
      return result
    } catch (error) {
      takeBack()
      throw error
    } finally {
      delete entry?.stillBeingSent
      delete entry?.itsWordsFollow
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
    const theNextTurnPays = (owed: OwedSessionEntry): boolean =>
      owed.asked === undefined && !reply && theNextBegan
    const answered = all.slice(0, newestAnswered + 1)
    if (answered.length && answered.every(theNextTurnPays)) return false
    const forALaterTurn = all.slice(answered.length)
    for (const owed of forALaterTurn) delete owed.suppressedBy
    this.keep(tab, [...answered.filter(theNextTurnPays), ...forALaterTurn])
    if (!reply) return false
    const owners = new Map(
      answered
        .filter((owed) => !owed.itsWordsFollow)
        .filter((owed) => owed.asked === undefined || taken.includes(owed))
        .map((owed) => [this.receiverOf(owed.owner), owed.owner])
    )
    for (const owed of answered)
      if (owed.suppressedBy?.size) owners.delete(this.receiverOf(owed.owner))
    const paid = payEach([...owners.values()], payOwner)
    return paid || answered.some((owed) => owed.itsWordsFollow)
  }

  forget(tab: string): void {
    this.toSessions.delete(tab)
  }

  moved(oldTab: string, newTab: string): void {
    const debt = this.toSessions.get(oldTab)
    if (debt === undefined) return
    this.toSessions.delete(oldTab)
    for (const owed of debt) owed.cameFromItsOldTab = true
    this.toSessions.set(newTab, debt)
  }
}
