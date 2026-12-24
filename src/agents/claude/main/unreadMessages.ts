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

// CC§13
export function unreadMessages(lines: string[], itsClaudeTookOverAt: number): KoloftMessage[] {
  const waiting = new Map<string, KoloftMessage>()
  for (const line of lines) {
    const obj = parseRecord(line)
    if (!obj || obj.isSidechain === true) continue
    if (theTurnEndsHere(obj)) waiting.clear()
    if (obj.type !== 'queue-operation') {
      const taken = textTaken(obj)
      if (taken)
        for (const content of waiting.keys()) if (taken.includes(content)) waiting.delete(content)
      continue
    }
    const message = koloftMessageIn(obj.content ?? '')
    if (!message) continue
    const queuedBefore = Date.parse(obj.timestamp ?? '') < itsClaudeTookOverAt
    if (obj.operation === 'enqueue' && queuedBefore) waiting.set(message.content, message)
    else waiting.delete(message.content)
  }
  return [...waiting.values()]
}

// CC§2 CC§13
const RECORDS_THAT_TELL_WHAT_WAITS_SH = `cd "$HOME/.claude/projects" 2>/dev/null || exit 0
f=$(ls -t -- */"$1".jsonl 2>/dev/null | head -n 1)
[ -n "$f" ] || exit 0
LC_ALL=C awk '/"subtype":"turn_duration"/ && !/"isSidechain":true/ { n = 0; next }
/\\(Koloft message / { kept[++n] = $0 }
END { for (i = 1; i <= n; i++) print kept[i] }' "$f"`

export async function recordsOnMachine(
  machine: Pick<Machine, 'sh'>,
  sessionId: string
): Promise<string[]> {
  const read = await machine.sh(RECORDS_THAT_TELL_WHAT_WAITS_SH, [sessionId])
  if (read.code !== 0) throw new Error(problemOf(read))
  return read.stdout.toString('utf8').split('\n')
}

export async function recordsHere(sessionId: string): Promise<string[]> {
  const file = findTranscript(PROJECTS_ROOT, sessionId)
  const sinceTheLastTurnEnded = file
    ? await readFromTheEnd(file, (lines, wholeFile) => {
        const end = lines.findLastIndex(
          (line) => line.includes('"turn_duration"') && theTurnEndsHere(parseRecord(line))
        )
        return end >= 0 || wholeFile ? lines.slice(end + 1) : undefined
      })
    : undefined
  return sinceTheLastTurnEnded ?? []
}

export interface MessagesThatWaitedDeps {
  sessionIdOf(tabId: string): string | undefined
  whenItTakesMessages(tabId: string, sessionId: string): Promise<boolean>
  heldByOneClaudeSince(tabId: string, sessionId: string): Promise<number | null>
  records(tabId: string, sessionId: string): Promise<string[]>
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
        unread = unreadMessages(await d.records(tabId, sessionId), Infinity)
        throw new Error(TOOK_NO_MESSAGES)
      }
      const since = await d.heldByOneClaudeSince(tabId, sessionId)
      if (since === null) return
      unread = unreadMessages(await d.records(tabId, sessionId), since)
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
