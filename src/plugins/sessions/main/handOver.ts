import type { BackendId } from '@shared/types'
import { errorText } from '@core/errorText'
import type { MessageToSend, ModeClass, SendOutcome } from '@core/agent/sessionBackends'
import { cannotHoldRefusal, spelledApart, textItCannotHold } from './messageText'

const PROMPT_SETTLES_AFTER_BIND_MS = 1000
const RECIPIENT_GETS_READY_WITHIN_MS = 10 * 60_000
// AGY§8
const FIRST_PROMPT_BINDS_WITHIN_MS = 10_000

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const asItsAgentTakesIt = (backend: BackendId | undefined, said: string): string => {
  const cannotHold = backend && textItCannotHold(backend, said)
  return cannotHold ? said.replaceAll(cannotHold, spelledApart(cannotHold)) : said
}

export interface Recipient {
  key: string
  name: string
  liveTab(): string | undefined
  open(): Promise<string>
  ownerIsWhere?(): string
}

export interface HandingMarks {
  handing(tab: string, said: string): void
  notHanded(tab: string, said: string): void
  handed?(tab: string): void
}

export interface Words extends Partial<HandingMarks> {
  clientId: string
  text(): Promise<string>
  typeAsCommand?(tab: string, command: string): Promise<void>
  koloftWroteIt?: boolean
  settle(failed?: string): void
}

export interface HandOverDeps {
  backendOf(tab: string): BackendId | undefined
  boundKey(tab: string): string | undefined
  alive(tab: string): boolean
  typable(tab: string): boolean
  ready(tab: string, ready: () => boolean, ms: number): Promise<boolean>
  type(tab: string, keys: string[]): Promise<boolean>
  send(backend: BackendId, tab: string, m: MessageToSend): Promise<SendOutcome>
  modeOf(tab: string): ModeClass
  opensAsOnlyKoloftSends(text: string): boolean
}

interface Queued {
  to: Recipient
  words: Words
}

export class HandOver {
  private queues = new Map<string, Queued[]>()
  private told = 0

  constructor(private d: HandOverDeps) {}

  tell(to: Recipient, text: string, marks?: HandingMarks): Promise<boolean> {
    return new Promise((resolve) =>
      this.hand(to, {
        clientId: `koloft-notice-${++this.told}`,
        text: async () => text,
        koloftWroteIt: true,
        ...marks,
        settle: (failed) => resolve(!failed)
      })
    )
  }

  hand(to: Recipient, words: Words): void {
    const waiting = this.queues.get(to.key)
    if (waiting) return void waiting.push({ to, words })
    const items = [{ to, words }]
    this.queues.set(to.key, items)
    void this.pump(to.key, items)
  }

  delivering(key: string): boolean {
    return this.queues.has(key)
  }

  private async pump(key: string, items: Queued[]): Promise<void> {
    try {
      while (items.length) {
        const { to, words } = items[0]
        const failed = await this.deliver(to, words)
          .then(() => undefined)
          .catch(errorText)
        items.shift()
        words.settle(failed)
      }
    } finally {
      this.queues.delete(key)
    }
  }

  private async deliver(to: Recipient, words: Words): Promise<void> {
    const tab = await this.readyTab(to)
    const first = !this.d.boundKey(tab)
    const wrote = await words.text()
    const backend = this.d.backendOf(tab)
    const said = words.koloftWroteIt ? asItsAgentTakesIt(backend, wrote) : wrote
    const text = words.koloftWroteIt && to.ownerIsWhere ? `${said} ${to.ownerIsWhere()}` : said
    words.handing?.(tab, said)
    try {
      await this.handTo(tab, backend, words, text)
    } catch (error) {
      words.notHanded?.(tab, said)
      throw error
    }
    words.handed?.(tab)
    // AGY§8
    if (first) await this.d.ready(tab, () => !!this.d.boundKey(tab), FIRST_PROMPT_BINDS_WITHIN_MS)
  }

  private async handTo(
    tab: string,
    backend: BackendId | undefined,
    words: Words,
    text: string
  ): Promise<void> {
    if (words.typeAsCommand) return words.typeAsCommand(tab, text)
    const cannotHold = backend && textItCannotHold(backend, text)
    if (cannotHold) throw new Error(`Koloft cannot hand it over: ${cannotHoldRefusal(cannotHold)}`)
    const outcome = backend
      ? await this.d.send(backend, tab, {
          text,
          handedOverAs: words.clientId,
          senderPermission: this.d.modeOf(tab),
          // ADR-0028
          koloftWroteTheOpening: this.d.opensAsOnlyKoloftSends(text)
        })
      : 'only-its-terminal-takes-it'
    if (outcome === 'taken') return
    await this.d.type(tab, [text, '\r'])
  }

  private async readyTab(to: Recipient): Promise<string> {
    const already = to.liveTab()
    const tab = await to.open()
    if (!(await this.d.ready(tab, () => this.d.typable(tab), RECIPIENT_GETS_READY_WITHIN_MS)))
      throw new Error(
        this.d.alive(tab)
          ? `${to.name} did not get ready in time.`
          : `${to.name} closed before it was ready.`
      )
    if (tab !== already) await sleep(PROMPT_SETTLES_AFTER_BIND_MS)
    return tab
  }
}
