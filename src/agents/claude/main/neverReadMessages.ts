import { PrivateRecordFile } from '@core/privateFile'
import type { ClaudeMessage } from './crossSessionMessage'

interface Send {
  sender?: string
  fromSocket: string
  at: number
  neverRead?: true
  stillToTell?: string
}

interface NeverReadMessagesDeps {
  file(): string
  openTabOf(sessionId: string): string | undefined
  mayOpenAgain(sessionId: string): boolean
  tellFromKoloft(tabId: string, text: string): Promise<boolean>
  tellOwner(text: string): void
}

const SENDS_KEPT = 1000
// CC§13
const A_SEND_IS_NOTED_WITHIN_MS = 30_000
const CHARS_SHOWN_OF_A_MESSAGE = 300

// CC§13 ADR-0028
export class NeverReadMessages {
  private readonly file = new PrivateRecordFile<Send[]>(() => this.d.file())

  constructor(private readonly d: NeverReadMessagesDeps) {}

  private get sends(): Send[] {
    return this.file.get().sends ?? []
  }

  private keep(...sends: Send[]): void {
    this.file.get().sends = [...this.sends, ...sends].slice(-SENDS_KEPT)
    this.file.save()
  }

  noteSend(send: Required<Pick<Send, 'sender' | 'fromSocket' | 'at'>>): void {
    const noted = this.sends.some((s) => s.sender === send.sender && s.at === send.at)
    if (!noted) this.keep(send)
  }

  found(receiverName: string, unread: ClaudeMessage[]): void {
    const nobodyTold = new Set<string>()
    const senders = new Set<string>()
    for (const { fromSocket, fromName, arrivedAt: at, said } of unread) {
      const oldest = this.sends[0]?.at ?? Infinity
      const near = this.sends.filter(
        (s) => s.fromSocket === fromSocket && Math.abs(s.at - at) < A_SEND_IS_NOTED_WITHIN_MS
      )
      if (near.some((s) => s.neverRead && s.at === at)) continue
      const [only, another] = new Set(near.flatMap((s) => s.sender ?? []))
      const sender = !another && only && this.canBeTold(only) ? only : undefined
      if (!sender && at < oldest) continue
      const start = said.replace(/\s+/g, ' ').slice(0, CHARS_SHOWN_OF_A_MESSAGE)
      if (sender) senders.add(sender)
      else nobodyTold.add(`"${fromName}"`)
      this.keep({
        fromSocket,
        at,
        neverRead: true,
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

  private canBeTold(sender: string): boolean {
    return !!this.d.openTabOf(sender) || this.d.mayOpenAgain(sender)
  }

  async tell(sender: string): Promise<void> {
    const untold = this.sends.filter((s) => s.sender === sender && s.stillToTell)
    const tabId = untold.length ? this.d.openTabOf(sender) : undefined
    if (!tabId) return
    const starts = untold.map((s) => s.stillToTell)
    for (const s of untold) delete s.stillToTell
    const told = await this.d.tellFromKoloft(
      tabId,
      `Messages you or a helper of yours sent with SendMessage were never read, because the session each went to was stopped first. Koloft did not hand them over. If one still matters and it has not been sent again since, send it again. They start:\n${starts.join('\n')}`
    )
    if (!told) untold.forEach((s, i) => (s.stillToTell = starts[i]))
    this.file.save()
  }
}
