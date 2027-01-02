export type Speaker = 'owner' | 'peer' | 'assistant'

export interface SaidLine {
  who: Speaker
  text: string
  at: number
}

export interface AskedQuestion {
  question: string
  options: { label: string; description?: string }[]
  answer?: string
}

export interface AskedLine {
  who: 'question'
  questions: AskedQuestion[]
  at: number
}

export type TurnLine = SaidLine | AskedLine

export type TurnCutShort = 'failed' | 'interrupted'

export interface Turn {
  said: SaidLine[]
  reply: string
  at: number
  cutShort?: TurnCutShort
  error?: string
  usedATool?: true
}

export interface TurnInOrder extends Pick<Turn, 'cutShort' | 'error'> {
  lines: TurnLine[]
}

export const pickWithNote = (pick: string, note: string | undefined): string =>
  note ? `${pick} (note: ${note})` : pick

const MAX_TURN_ERROR_CHARS = 400

export function turnErrorLine(text: string | undefined): string {
  const line = (text ?? '').replace(/\s+/g, ' ').trim()
  return line.length > MAX_TURN_ERROR_CHARS ? `${line.slice(0, MAX_TURN_ERROR_CHARS)}…` : line
}

export function priorReplyBeforeError(reply: string, reason: string): string {
  const trimmed = reply.trim()
  if (!trimmed || !reason) return trimmed
  if (turnErrorLine(trimmed) === reason) return ''
  const parts = trimmed.split('\n\n')
  for (let i = parts.length - 1; i > 0; i--) {
    if (turnErrorLine(parts.slice(i).join('\n\n')) === reason)
      return parts.slice(0, i).join('\n\n').trim()
  }
  return trimmed
}

export function formatFailedTurnReply(
  turn: Pick<Turn, 'reply' | 'error'>,
  label = 'Turn failed'
): string {
  const reason = turnErrorLine(turn.error)
  const line = reason ? `${label}: ${reason}` : `${label}.`
  const prior = priorReplyBeforeError(turn.reply, reason)
  return prior ? `${prior}\n\n${line}` : line
}

export const MAX_READ_TURNS = 20

export const saidNothing = (turn: Turn): boolean =>
  !turn.said.length && !turn.reply && !turn.cutShort

export class ReplyTails {
  private states = new WeakMap<Turn, { afterTool: string; lastNonEmpty: string }>()

  spoke(turn: Turn, text: string): void {
    if (!text.trim()) return
    const state = this.states.get(turn) ?? { afterTool: '', lastNonEmpty: '' }
    state.afterTool = state.afterTool ? `${state.afterTool}\n\n${text}` : text
    state.lastNonEmpty = state.afterTool
    this.states.set(turn, state)
  }

  toolUsed(turn: Turn): void {
    const state = this.states.get(turn)
    if (state) state.afterTool = ''
  }

  copy(from: Turn, to: Turn): void {
    const state = this.states.get(from)
    if (state) this.states.set(to, { ...state })
  }

  lastReply(turn: Turn): string {
    const state = this.states.get(turn)
    return state ? state.afterTool || state.lastNonEmpty : ''
  }
}

export class TurnLog {
  private turns: Turn[] = []
  private ended = new WeakSet<Turn>()
  private promptIds = new WeakMap<Turn, string>()
  private silentTurnsDroppedAfter = new WeakMap<Turn, number>()
  private tails = new ReplyTails()
  private lines = new WeakMap<Turn, TurnLine[]>()
  private questions = new Map<string, AskedLine>()
  private askedBetweenTurns: AskedLine[] = []
  private toolUsedBeforeItsTurnOpened = false

  add(line: SaidLine, joinsOpenTurn = false, recordTail = true, alreadyOver?: Turn): void {
    const open = this.open()
    if (line.who === 'assistant') {
      const turn = open ?? this.start()
      turn.reply = turn.reply ? `${turn.reply}\n\n${line.text}` : line.text
      if (recordTail) this.tails.spoke(turn, line.text)
      turn.at = line.at
      this.linesOf(turn).push(line)
      return
    }
    const awaitsItsReply = open && open !== alreadyOver && !open.reply && !saidNothing(open)
    const turn = open && (joinsOpenTurn || awaitsItsReply) ? open : this.start()
    turn.said.push(line)
    turn.at = line.at
    this.linesOf(turn).push(line)
  }

  asked(id: string, line: AskedLine, alreadyOver?: Turn): void {
    if (!line.questions.length) return
    const open = this.open()
    if (open && open !== alreadyOver) this.linesOf(open).push(line)
    else this.askedBetweenTurns.push(line)
    this.questions.set(id, line)
  }

  answered(
    id: string,
    answerOf: (q: AskedQuestion, i: number, all: AskedQuestion[]) => string | undefined
  ): void {
    this.questions.get(id)?.questions.forEach((q, i, all) => (q.answer = answerOf(q, i, all)))
    this.questions.delete(id)
  }

  promptWithNoLine(at: number): void {
    if (!this.open()) this.start().at = at
  }

  toolUsed(): void {
    const open = this.open()
    this.toolUsedBeforeItsTurnOpened = !open
    if (!open) return
    open.usedATool = true
    this.tails.toolUsed(open)
  }

  lastReply(turn: Turn): string {
    return this.tails.lastReply(turn)
  }

  open(): Turn | undefined {
    const last = this.turns[this.turns.length - 1]
    return last && !this.ended.has(last) ? last : undefined
  }

  holdsOneTurn(): boolean {
    return this.turns.length === 1
  }

  holdsUnended(turn: Turn | undefined): turn is Turn {
    return !!turn && this.turns.includes(turn) && !this.ended.has(turn)
  }

  tookPrompt(turn: Turn, promptId: string): void {
    this.promptIds.set(turn, promptId)
  }

  unendedThatTook(promptId: string): Turn | undefined {
    return this.turns.find((turn) => this.promptIds.get(turn) === promptId && !this.ended.has(turn))
  }

  end(turn: Turn): boolean {
    if (this.ended.has(turn)) return false
    this.ended.add(turn)
    return true
  }

  reopen(turn: Turn): boolean {
    if (turn !== this.turns[this.turns.length - 1]) return false
    return this.ended.delete(turn)
  }

  last(n: number): Turn[] {
    return this.turns.filter((turn) => !saidNothing(turn)).slice(-n)
  }

  inOrder(n: number): TurnInOrder[] {
    const inOrder: TurnInOrder[] = this.turns
      .filter((turn) => this.linesOf(turn).length || !saidNothing(turn))
      .map((turn) => ({
        cutShort: turn.cutShort,
        error: turn.error,
        lines: [...this.linesOf(turn)]
      }))
    if (this.askedBetweenTurns.length) inOrder.push({ lines: [...this.askedBetweenTurns] })
    return inOrder.slice(-n)
  }

  withTurnsAfterIt(turnsAfterIt: number): Turn | undefined {
    let left = turnsAfterIt
    for (let i = this.turns.length - 1; i >= 0; i--) {
      const turn = this.turns[i]
      left -= this.silentTurnsDroppedAfter.get(turn) ?? 0
      if (left < 0) return undefined
      if (left === 0) return turn
      left--
    }
    return undefined
  }

  private linesOf(turn: Turn): TurnLine[] {
    const lines = this.lines.get(turn) ?? []
    this.lines.set(turn, lines)
    return lines
  }

  private start(): Turn {
    const turn: Turn = { said: [], reply: '', at: 0 }
    if (this.toolUsedBeforeItsTurnOpened) turn.usedATool = true
    this.toolUsedBeforeItsTurnOpened = false
    const latest = this.turns[this.turns.length - 1]
    const askedBefore: TurnLine[] = this.askedBetweenTurns.splice(0)
    if (latest && saidNothing(latest)) {
      this.turns.pop()
      askedBefore.unshift(...this.linesOf(latest))
      const before = this.turns[this.turns.length - 1]
      if (before)
        this.silentTurnsDroppedAfter.set(
          before,
          (this.silentTurnsDroppedAfter.get(before) ?? 0) + 1
        )
    }
    this.lines.set(turn, askedBefore)
    this.turns.push(turn)
    if (this.turns.length > MAX_READ_TURNS) this.turns.shift()
    return turn
  }
}
