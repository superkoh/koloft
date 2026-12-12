export type Speaker = 'owner' | 'peer' | 'assistant'

export interface SaidLine {
  who: Speaker
  text: string
  at: number
}

export type TurnCutShort = 'failed' | 'interrupted'

export interface Turn {
  said: SaidLine[]
  reply: string
  at: number
  cutShort?: TurnCutShort
  error?: string
}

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

export class TurnLog {
  private turns: Turn[] = []
  private ended = new WeakSet<Turn>()

  add(line: SaidLine, joinsOpenTurn = false): void {
    const open = this.open()
    if (line.who === 'assistant') {
      const turn = open ?? this.start()
      turn.reply = turn.reply ? `${turn.reply}\n\n${line.text}` : line.text
      turn.at = line.at
      return
    }
    const turn = open && (joinsOpenTurn || !open.reply) ? open : this.start()
    turn.said.push(line)
    turn.at = line.at
  }

  open(): Turn | undefined {
    const last = this.turns[this.turns.length - 1]
    return last && !this.ended.has(last) ? last : undefined
  }

  end(turn: Turn): boolean {
    if (this.ended.has(turn)) return false
    this.ended.add(turn)
    return true
  }

  last(n: number): Turn[] {
    return this.turns.slice(-n)
  }

  private start(): Turn {
    const turn: Turn = { said: [], reply: '', at: 0 }
    this.turns.push(turn)
    if (this.turns.length > MAX_READ_TURNS) this.turns.shift()
    return turn
  }
}
