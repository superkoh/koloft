import { errorText } from '@core/errorText'
import type { SentNote } from '@core/agent/sessionBackends'
import type { Machine } from '../../../main/host/machine'
import { problemOf } from '../../../main/remote/ssh'
import { parseRecord, type TranscriptRecord } from '../../../main/transcriptRecord'
import {
  KOLOFTS_OWN_ID_PREFIX,
  koloftMessageIn,
  messageLine,
  type KoloftMessage
} from './crossSessionMessage'
import { messageText } from './messageText'
import { findTranscript, PROJECTS_ROOT, readFromTheEnd, theTurnEndsHere } from './sessionTracker'

const textTaken = (obj: TranscriptRecord): string =>
  (obj.type === 'user' && messageText(obj.message?.content)) || obj.attachment?.prompt || ''

const PROMPTS_THAT_NEVER_QUEUED = ['typed', 'suggestion_accepted']
const TAKES_WHAT_IS_QUEUED_BEHIND_IT_AWAY = /^\/(clear|new|reset)\b/
const TELLS_WHAT_WAITS = /"queue-operation"|\(Koloft message |"promptSource":"|"turn_duration"/

interface WhatWaits {
  unread: KoloftMessage[]
  olderRecordsChangeNothing: boolean
}

const A_CLEAR = 'a queued /clear'

// CC§13
export function whatWaits(lines: string[], itsClaudeTookOverAt: number): WhatWaits {
  const waiting = new Map<string, KoloftMessage | typeof A_CLEAR>()
  let olderRecordsChangeNothing = false
  const noneWaits = (): void => {
    waiting.clear()
    olderRecordsChangeNothing = true
  }
  const readInItsTurn = (text: string): void => {
    const inOrder = [...waiting.keys()]
    const last = inOrder.findLastIndex((content) => content !== A_CLEAR && text.includes(content))
    if (last < 0) return
    for (const content of inOrder.slice(0, last + 1)) waiting.delete(content)
    olderRecordsChangeNothing = true
  }
  for (const line of lines) {
    const obj = TELLS_WHAT_WAITS.test(line) ? parseRecord(line) : null
    if (!obj || obj.isSidechain === true) continue
    const beforeItTookOver = Date.parse(obj.timestamp ?? '') < itsClaudeTookOverAt
    if (obj.type === 'queue-operation') {
      const content = obj.content ?? ''
      const isAClear = TAKES_WHAT_IS_QUEUED_BEHIND_IT_AWAY.test(content)
      const message = isAClear ? A_CLEAR : koloftMessageIn(content)
      const key = isAClear ? A_CLEAR : content
      if (!message) continue
      const handedOverAgain = obj.operation === 'enqueue' && !isAClear && waiting.has(key)
      if (handedOverAgain) waiting.delete(A_CLEAR)
      if (obj.reason === 'absorbed_mid_turn') readInItsTurn(content)
      else if (obj.operation === 'enqueue' && beforeItTookOver) waiting.set(key, message)
      else waiting.delete(key)
    } else if (theTurnEndsHere(obj)) {
      const [next] = waiting.keys()
      if (next === A_CLEAR) noneWaits()
    } else if (PROMPTS_THAT_NEVER_QUEUED.includes(obj.promptSource ?? '')) {
      if (beforeItTookOver) noneWaits()
    } else readInItsTurn(textTaken(obj))
  }
  const unread = [...waiting.values()].filter((message) => message !== A_CLEAR)
  return { unread, olderRecordsChangeNothing }
}

const MOST_BYTES_READ_FROM_A_MACHINE = 4_000_000

// CC§13
const RECORDS_THAT_TELL_WHAT_WAITS_SH = `cd "$HOME/.claude/projects" 2>/dev/null || exit 0
f=$(ls -t -- */"$1".jsonl 2>/dev/null | head -n 1)
[ -n "$f" ] || exit 0
LC_ALL=C awk '/"type":"queue-operation"|\\(Koloft message |"subtype":"turn_duration"/ { print; next }
/"promptSource":"(${PROMPTS_THAT_NEVER_QUEUED.join('|')})"/ && match($0, /"timestamp":"[^"]*"/) {
  print "{\\"type\\":\\"user\\",\\"promptSource\\":\\"typed\\"," substr($0, RSTART, RLENGTH) "}"
}' "$f" | tail -c ${MOST_BYTES_READ_FROM_A_MACHINE}`

export async function unreadOnMachine(
  machine: Pick<Machine, 'sh'>,
  sessionId: string,
  itsClaudeTookOverAt: number
): Promise<KoloftMessage[]> {
  const read = await machine.sh(RECORDS_THAT_TELL_WHAT_WAITS_SH, [sessionId])
  if (read.code !== 0) throw new Error(problemOf(read))
  return whatWaits(read.stdout.toString('utf8').split('\n'), itsClaudeTookOverAt).unread
}

export async function unreadHere(
  sessionId: string,
  itsClaudeTookOverAt: number
): Promise<KoloftMessage[]> {
  const file = findTranscript(PROJECTS_ROOT, sessionId)
  const unread =
    file &&
    (await readFromTheEnd(file, (lines, wholeFile) => {
      const waits = whatWaits(lines, itsClaudeTookOverAt)
      return wholeFile || waits.olderRecordsChangeNothing ? waits.unread : undefined
    }))
  return unread || []
}

export interface MessagesThatWaitedDeps {
  sessionIdOf(tabId: string): string | undefined
  whenItTakesMessages(tabId: string, sessionId: string): Promise<boolean>
  heldByOneClaudeSince(tabId: string, sessionId: string): Promise<number | null>
  unread(tabId: string, sessionId: string, itsClaudeTookOverAt: number): Promise<KoloftMessage[]>
  noteKoloftSent(tabId: string, note: SentNote): Promise<void>
  sendLine(tabId: string, line: string): Promise<void>
  mayNotHaveArrived(tabId: string, message: string, why: string): void
  couldNotLook(tabId: string, why: string): void
}

// CC§13
export class MessagesThatWaited {
  private readonly resumed = new Map<string, { sessionId: string; handedOver?: Promise<void> }>()

  constructor(private readonly d: MessagesThatWaitedDeps) {}

  resumedIn(tabId: string, sessionId: string): void {
    if (this.resumed.get(tabId)?.sessionId !== sessionId) this.resumed.set(tabId, { sessionId })
  }

  forget(tabId: string): void {
    this.resumed.delete(tabId)
  }

  async goFirst(tabId: string): Promise<void> {
    const resumed = this.resumed.get(tabId)
    if (!resumed || this.d.sessionIdOf(tabId) !== resumed.sessionId) return
    await (resumed.handedOver ??= this.handOver(tabId, resumed.sessionId))
  }

  private async handOver(tabId: string, sessionId: string): Promise<void> {
    const { d } = this
    let unread: KoloftMessage[] = []
    let next = 0
    try {
      if (!(await d.whenItTakesMessages(tabId, sessionId))) {
        unread = await d.unread(tabId, sessionId, Infinity)
        throw new Error(TOOK_NO_MESSAGES)
      }
      const since = await d.heldByOneClaudeSince(tabId, sessionId)
      if (since === null) return
      unread = await d.unread(tabId, sessionId, since)
      for (; next < unread.length; next++) {
        const { id, content } = unread[next]!
        // ADR-0028
        if (id.startsWith(KOLOFTS_OWN_ID_PREFIX)) await d.noteKoloftSent(tabId, { id })
        await d.sendLine(tabId, messageLine(content))
      }
    } catch (error) {
      if (d.sessionIdOf(tabId) !== sessionId) return
      const why = errorText(error)
      if (!unread.length) return d.couldNotLook(tabId, why)
      for (const { said } of unread.slice(next)) d.mayNotHaveArrived(tabId, said, why)
    }
  }
}

const TOOK_NO_MESSAGES = 'it did not start taking messages in time.'
