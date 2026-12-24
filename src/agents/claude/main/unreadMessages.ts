import { errorText } from '@core/errorText'
import type { SentNote } from '@core/agent/sessionBackends'
import type { Machine } from '../../../main/host/machine'
import { problemOf } from '../../../main/remote/ssh'
import { parseRecord, type TranscriptRecord } from '../../../main/transcriptRecord'
import { isKoloftsOwnId } from '../../kit/main/messageIds'
import {
  asItIsOnceRead,
  claudeMessageIn,
  koloftMessageIn,
  messageLine,
  type ClaudeMessage,
  type KoloftMessage
} from './crossSessionMessage'
import type { WriteLine } from './messageSocket'
import { messageText } from './messageText'
import { findTranscript, PROJECTS_ROOT, readFromTheEnd } from './sessionTracker'

const textRead = (obj: TranscriptRecord): string =>
  (obj.type === 'user' && messageText(obj.message?.content)) || obj.attachment?.prompt || ''

const PROMPTS_THAT_NEVER_QUEUED = ['typed', 'suggestion_accepted']
const STARTS_A_NEW_CONVERSATION = /^\/(clear|new|reset)(?=\s|$)/
const TELLS_WHAT_WAITS =
  /"queue-operation"|\(Koloft message |<cross-session-message from=\\"uds:|"promptSource":"/

export type UnreadMessage = KoloftMessage | ClaudeMessage

interface WhatWaits {
  unread: UnreadMessage[]
  olderRecordsChangeNothing: boolean
}

// CC§13
export function whatWaits(lines: string[], itsClaudeTookOverAt: number): WhatWaits {
  const waiting = new Map<string, UnreadMessage>()
  let aNewConversationWaits = false
  let takesFromItsQueue = false
  let olderRecordsChangeNothing = false
  const read = (text: string): void => {
    const inOrder = [...waiting.keys()]
    const last = inOrder.findLastIndex((content) => text.includes(content))
    if (last < 0) return
    for (const content of inOrder.slice(0, last + 1)) waiting.delete(content)
    olderRecordsChangeNothing = true
  }
  for (const line of lines) {
    const obj = TELLS_WHAT_WAITS.test(line) ? parseRecord(line) : null
    if (!obj || obj.isSidechain === true) continue
    const { operation } = obj
    const content = asItIsOnceRead(obj.content ?? '')
    const at = Date.parse(obj.timestamp ?? '')
    const beforeItTookOver = at < itsClaudeTookOverAt
    const message = koloftMessageIn(content) ?? claudeMessageIn(content, at)
    if (obj.type !== 'queue-operation') {
      if (beforeItTookOver && obj.promptSource) takesFromItsQueue = false
      if (beforeItTookOver && PROMPTS_THAT_NEVER_QUEUED.includes(obj.promptSource ?? '')) {
        waiting.clear()
        aNewConversationWaits = false
        olderRecordsChangeNothing = true
      } else read(textRead(obj))
    } else if (operation === 'dequeue') {
      if (beforeItTookOver) takesFromItsQueue = true
    } else if (STARTS_A_NEW_CONVERSATION.test(content)) {
      if (beforeItTookOver) aNewConversationWaits = operation === 'enqueue'
    } else if (!message) {
      continue
    } else if (obj.reason === 'absorbed_mid_turn') {
      read(content)
    } else if (operation === 'enqueue' && beforeItTookOver) {
      if ('id' in message && waiting.has(content)) aNewConversationWaits = false
      waiting.set(content, message)
    } else waiting.delete(content)
  }
  const wentToANewConversation = takesFromItsQueue && aNewConversationWaits
  return {
    unread: wentToANewConversation ? [] : [...waiting.values()],
    olderRecordsChangeNothing: olderRecordsChangeNothing && !takesFromItsQueue
  }
}

const MOST_BYTES_READ_FROM_A_MACHINE = 4_000_000
const A_MACHINE_READS_A_TRANSCRIPT_WITHIN_MS = 60_000

// CC§13
const RECORDS_THAT_TELL_WHAT_WAITS_SH = `cd "$HOME/.claude/projects" 2>/dev/null || exit 0
f=$(ls -t -- */"$1".jsonl 2>/dev/null | head -n 1)
[ -n "$f" ] || exit 0
LC_ALL=C awk '/"type":"queue-operation"/ { print; next }
/"type":"(user|attachment)"/ && /\\(Koloft message |<cross-session-message from=\\\\"uds:/ { print; next }
/"type":"user"/ && !/"isSidechain":true/ && match($0, /"promptSource":"[a-z_]+"/) {
  source = substr($0, RSTART, RLENGTH)
  if (match($0, /"timestamp":"[^"]*"/)) print "{\\"type\\":\\"user\\"," source "," substr($0, RSTART, RLENGTH) "}"
}' "$f" | tail -c ${MOST_BYTES_READ_FROM_A_MACHINE}`

export async function unreadOnMachine(
  machine: Pick<Machine, 'sh'>,
  sessionId: string,
  itsClaudeTookOverAt: number
): Promise<UnreadMessage[]> {
  const read = await machine.sh(RECORDS_THAT_TELL_WHAT_WAITS_SH, [sessionId], {
    timeoutMs: A_MACHINE_READS_A_TRANSCRIPT_WITHIN_MS
  })
  if (read.code !== 0) throw new Error(problemOf(read))
  return whatWaits(read.stdout.toString('utf8').split('\n'), itsClaudeTookOverAt).unread
}

export async function unreadHere(
  sessionId: string,
  itsClaudeTookOverAt: number
): Promise<UnreadMessage[]> {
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
  wouldHold(tabId: string, mode: string): boolean
  heldByOneClaudeSince(tabId: string, sessionId: string): Promise<number | null>
  socketOf(tabId: string): Promise<WriteLine>
  unread(tabId: string, sessionId: string, itsClaudeTookOverAt: number): Promise<UnreadMessage[]>
  neverRead(tabId: string, sessionId: string, unread: ClaudeMessage[]): Promise<void>
  noteKoloftSent(tabId: string, note: SentNote): Promise<void>
  koloftReached(tabId: string): void
  handedOverAgain(tabId: string, message: string): void
  mayNotHaveArrived(tabId: string, message: string, why: string): void
  couldNotLook(tabId: string, why: string): void
}

interface HandingOver {
  done: Promise<void>
  stillToDo: number
  toTheClaudeThatTookOverAt?: number
}

const ITS_PERMISSIONS_CHANGED = 'it runs with other permissions now.'

// CC§13
export class MessagesThatWaited {
  private readonly byTab = new Map<string, HandingOver>()
  private readonly toldAsLost = new Set<string>()

  constructor(private readonly d: MessagesThatWaitedDeps) {}

  handOverIn(tabId: string, sessionId: string): void {
    const handing = this.byTab.get(tabId) ?? { done: Promise.resolve(), stillToDo: 0 }
    this.byTab.set(tabId, handing)
    handing.stillToDo++
    handing.done = handing.done
      .then(() => this.handOver(tabId, sessionId, handing))
      .finally(() => handing.stillToDo--)
  }

  isHandingOver(tabId: string): boolean {
    return !!this.byTab.get(tabId)?.stillToDo
  }

  async goFirst(tabId: string): Promise<void> {
    await this.byTab.get(tabId)?.done
  }

  forget(tabId: string): void {
    this.byTab.delete(tabId)
  }

  private async handOver(tabId: string, sessionId: string, handing: HandingOver): Promise<void> {
    const { d } = this
    const stillThere = (): boolean => d.sessionIdOf(tabId) === sessionId
    let unread: KoloftMessage[] | undefined
    try {
      if (!stillThere()) return
      const since = await d.heldByOneClaudeSince(tabId, sessionId)
      if (since === null || since === handing.toTheClaudeThatTookOverAt) return
      const waited = await d.unread(tabId, sessionId, since)
      unread = waited.flatMap((m) => ('id' in m && !this.toldAsLost.has(m.content) ? [m] : []))
      const sentByClaude = waited.flatMap((m) => ('id' in m ? [] : [m]))
      if (sentByClaude.length && stillThere()) await d.neverRead(tabId, sessionId, sentByClaude)
      if (!unread.length) return
      const write = await d.socketOf(tabId)
      handing.toTheClaudeThatTookOverAt = since
      for (let next = unread[0]; next; next = unread[0]) {
        // ADR-0028
        if (d.wouldHold(tabId, next.mode)) this.tellAsLost(tabId, next, ITS_PERMISSIONS_CHANGED)
        else {
          if (isKoloftsOwnId(next.id)) await d.noteKoloftSent(tabId, { id: next.id })
          if (!stillThere()) return
          d.koloftReached(tabId)
          await write(messageLine(next.content))
          d.koloftReached(tabId)
          d.handedOverAgain(tabId, next.said)
        }
        unread.shift()
      }
    } catch (error) {
      if (!stillThere()) return
      const why = errorText(error)
      if (!unread) d.couldNotLook(tabId, why)
      for (const message of unread ?? []) this.tellAsLost(tabId, message, why)
    }
  }

  private tellAsLost(tabId: string, message: KoloftMessage, why: string): void {
    this.toldAsLost.add(message.content)
    this.d.mayNotHaveArrived(tabId, message.said, why)
  }
}
