import type { CodexTransportOptions } from '../../../src/agents/codex/main/codexTransport'

export type CodexWire = Pick<
  CodexTransportOptions,
  'onFrame' | 'observes' | 'holdBack' | 'takeHeldFrames'
>

export type AskId = string | number

export interface CodexFrame {
  id?: AskId
  method?: string
  params?: Record<string, unknown>
  result?: unknown
}

const QUESTION = 'item/tool/requestUserInput'
const FORM = 'mcpServer/elicitation/request'
const NO_BOX = ['• Working', '', '› Ask Codex to do anything', '', '  gpt-6.2-sol default · ~/work']

// CODEX§49
function footerOf(method: string | undefined): string {
  if (method === QUESTION) return '  tab to add notes | enter to submit answer | esc to interrupt'
  if (method === FORM) return '  enter to submit | esc to cancel'
  return '  Press enter to confirm or esc to cancel'
}

const opensABox = ({ method, params }: CodexFrame): boolean =>
  !!method?.endsWith('/requestApproval') ||
  method === QUESTION ||
  (method === FORM && params?.mode === 'form')

// CODEX§49
export class CodexScreen {
  readonly got: CodexFrame[] = []
  readonly typedInTheMessageBox: string[] = []
  private boxes: CodexFrame[] = []
  private dead = new Set<AskId>()

  constructor(
    private wire: CodexWire,
    private keepsTheBoxOf: (threadId: unknown) => boolean = () => false
  ) {}

  asksGot(): AskId[] {
    return this.got.flatMap((frame) => (frame.method && frame.id !== undefined ? [frame.id] : []))
  }

  boxUp(): CodexFrame | undefined {
    return this.boxes[0]
  }

  lines(): string[] {
    const box = this.boxUp()
    return box
      ? ['• Working', '', '› 1. Yes, proceed (y)', '  2. No (esc)', '', footerOf(box.method)]
      : NO_BOX
  }

  fromServer(...together: CodexFrame[]): void {
    for (const frame of together) this.fromServerOrHeld(frame)
    this.takeHeld()
  }

  private fromServerOrHeld(frame: CodexFrame): void {
    const head = frame.method === undefined ? { replyTo: frame.id } : { method: frame.method }
    const raw = Buffer.from(JSON.stringify(frame))
    if (this.wire.observes?.('server', head) ?? true)
      this.wire.onFrame('server', JSON.parse(raw.toString()))
    const read = { raw, head, parse: () => JSON.parse(raw.toString()) }
    if (!this.wire.holdBack?.(read, raw)) this.take(raw)
  }

  fromScreen(frame: CodexFrame): void {
    const head = frame.method === undefined ? { replyTo: frame.id } : { method: frame.method }
    if (this.wire.observes?.('client', head) ?? true) this.wire.onFrame('client', { ...frame })
    if (frame.method === undefined) this.close(frame.id)
    this.takeHeld()
  }

  heldFramesAreLetGo(): void {
    this.takeHeld()
  }

  press(key: string, answer: (ask: CodexFrame) => void): void {
    const box = this.boxUp()
    if (!box) return void this.typedInTheMessageBox.push(key)
    this.boxes.shift()
    if (this.dead.delete(box.id!)) return
    if (key === '\x1b' && box.method !== QUESTION) this.boxes = []
    answer(box)
  }

  private takeHeld(): void {
    this.wire.takeHeldFrames?.().forEach((raw) => this.take(raw))
  }

  private take(raw: Buffer): void {
    const frame = JSON.parse(raw.toString()) as CodexFrame
    this.got.push(frame)
    if (frame.method === 'serverRequest/resolved') this.resolved(frame.params?.requestId as AskId)
    else if (opensABox(frame)) this.boxes.splice(this.boxes.length ? 1 : 0, 0, frame)
  }

  private resolved(id: AskId): void {
    const box = this.boxUp()
    if (box?.id === id && this.keepsTheBoxOf(box.params?.threadId)) this.dead.add(id)
    else this.close(id)
  }

  private close(id: AskId | undefined): void {
    this.boxes = this.boxes.filter((box) => box.id !== id)
  }
}
