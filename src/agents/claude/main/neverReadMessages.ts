import { PrivateRecordFile } from '@core/privateFile'
import type { ClaudeMessage } from './crossSessionMessage'

interface Send {
  sender?: string
  fromSocket: string
  at: number
  neverRead?: string
  stillToTell?: string
}

interface SendLog {
  since: number
  sends: Send[]
}

interface NeverReadMessagesDeps {
  file(): string
  openTabOf(sessionId: string): string | undefined
  canBeTold(sessionId: string): boolean
  tellFromKoloft(tabId: string, text: string): Promise<boolean>
  tellOwner(text: string): void
}

const SENDS_KEPT = 1000
// CC§13
const A_SEND_IS_NOTED_WITHIN_MS = 30_000
const CHARS_SHOWN_OF_A_MESSAGE = 300

const startOf = (said: string): string =>
  [...said.replace(/\s+/g, ' ')].slice(0, CHARS_SHOWN_OF_A_MESSAGE).join('')

// CC§13 ADR-0028
export class NeverReadMessages {
  private readonly file = new PrivateRecordFile<unknown>(() => this.d.file())
  private readonly beingTold = new Set<Send>()

  constructor(private readonly d: NeverReadMessagesDeps) {}

  private get log(): SendLog {
    const log = this.file.get() as Partial<SendLog>
    if (!log.since) {
      Object.assign(log, { since: Date.now(), sends: [] })
      this.file.save()
    }
    return log as SendLog
  }

  private keep(send: Send): void {
    const { log } = this
    log.sends.push(send)
    if (log.sends.length > SENDS_KEPT) {
      const oldest = log.sends.findIndex((s) => !s.stillToTell || !this.d.canBeTold(s.sender!))
      const [dropped] = log.sends.splice(oldest, 1)
      log.since = Math.max(log.since, dropped.at)
    }
    this.file.save()
  }

  noteSend(send: Required<Pick<Send, 'sender' | 'fromSocket' | 'at'>>): void {
    const noted = this.log.sends.some((s) => s.sender === send.sender && s.at === send.at)
    if (!noted && send.at >= this.log.since) this.keep(send)
  }

  found(receiverName: string, unread: ClaudeMessage[]): void {
    const nobodyTold = new Set<string>()
    const senders = new Set<string>()
    for (const { fromSocket, fromName, arrivedAt: at, said } of unread) {
      const near = this.log.sends.filter(
        (s) => s.fromSocket === fromSocket && Math.abs(s.at - at) < A_SEND_IS_NOTED_WITHIN_MS
      )
      const start = startOf(said)
      if (near.some((s) => s.neverRead === start && s.at === at)) continue
      const [only, another] = new Set(near.flatMap((s) => s.sender ?? []))
      const sender = !another && only && this.d.canBeTold(only) ? only : undefined
      if (!sender && at < this.log.since) continue
      if (sender) senders.add(sender)
      else nobodyTold.add(`"${fromName}"`)
      this.keep({
        fromSocket,
        at,
        neverRead: start,
        ...(sender && { sender, stillToTell: `- to "${receiverName}": ${start}` })
      })
    }
    for (const sender of senders) void this.tell(sender)
    const names = [...nobodyTold].join(', ')
    if (names)
      this.d.tellOwner(
        `"${receiverName}" was stopped before it read what ${names} sent it. Koloft could not tell ${names}, so if it still matters, have it sent again.`
      )
  }

  async tell(sender: string): Promise<void> {
    const untold = this.log.sends.filter(
      (s) => s.sender === sender && s.stillToTell && !this.beingTold.has(s)
    )
    const tabId = untold.length ? this.d.openTabOf(sender) : undefined
    if (!tabId) return
    for (const s of untold) this.beingTold.add(s)
    const told = await this.d.tellFromKoloft(
      tabId,
      `Messages you or a helper of yours sent with SendMessage were never read, because the session each went to was stopped first. Koloft did not hand them over. If one still matters and it has not been sent again since, send it again. They start:\n${untold.map((s) => s.stillToTell).join('\n')}`
    )
    for (const s of untold) {
      this.beingTold.delete(s)
      if (told) delete s.stillToTell
    }
    this.file.save()
  }
}
