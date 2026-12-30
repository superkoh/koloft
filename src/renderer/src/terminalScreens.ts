import type { Terminal } from '@xterm/xterm'
import { MOUSE_AND_FOCUS_REPORTS_OFF } from '@shared/endedProgramModes'

interface Shown {
  term: Terminal
  sizedToPane: boolean
  programEnded?: true
}

const shown = new Map<string, Shown>()

export function wheelWouldTypeArrowKeysForAnEndedProgram(id: string, term: Terminal): boolean {
  return !!shown.get(id)?.programEnded && term.buffer.active.type === 'alternate'
}

const awaitingAScreen = new Map<string, ((term: Terminal) => void)[]>()
const ERASE_WHAT_THE_AGENT_LEFT_AFTER_IT = '\x1b[K'
const LONGEST_WAIT_FOR_OUTPUT_ALREADY_SENT_MS = 1000
const ATTRIBUTE_RESET_THAT_MARKS_WHAT_IS_WRITTEN = '\x1b[0m'
let answering = false

function screenOnceShown(id: string): Promise<Terminal> {
  const term = shown.get(id)?.term
  if (term) return Promise.resolve(term)
  return new Promise((resolve) => {
    const waiting = awaitingAScreen.get(id)
    if (waiting) waiting.push(resolve)
    else awaitingAScreen.set(id, [resolve])
  })
}

function screenLines(term: Terminal): string[] {
  const buffer = term.buffer.active
  const lines: string[] = []
  for (let y = buffer.baseY; y < buffer.baseY + term.rows; y++)
    lines.push(buffer.getLine(y)?.translateToString(true) ?? '')
  return lines
}

function unwrappedScreenLines(term: Terminal): string[] {
  const buffer = term.buffer.active
  const lines: string[] = []
  for (let y = buffer.baseY; y < buffer.baseY + term.rows; y++) {
    const goesOnBelow = !!buffer.getLine(y + 1)?.isWrapped
    const text = buffer.getLine(y)?.translateToString(!goesOnBelow) ?? ''
    if (buffer.getLine(y)?.isWrapped && lines.length) lines[lines.length - 1] += text
    else lines.push(text)
  }
  return lines
}

function answerScreenRequests(): void {
  if (answering) return
  answering = true
  window.api.terminal.onScreenRequest(({ requestId, tabId }) => {
    const s = shown.get(tabId)
    if (!s) return window.api.terminal.answerScreen({ requestId, lines: null, sizedToPane: false })
    let answered = false
    const answer = (): void => {
      if (answered) return
      answered = true
      window.api.terminal.answerScreen({
        requestId,
        lines: screenLines(s.term),
        unwrapped: unwrappedScreenLines(s.term),
        sizedToPane: s.sizedToPane
      })
    }
    // PLATFORM§21
    s.term.write(ATTRIBUTE_RESET_THAT_MARKS_WHAT_IS_WRITTEN, answer)
    setTimeout(answer, LONGEST_WAIT_FOR_OUTPUT_ALREADY_SENT_MS)
  })
}

export function registerScreen(id: string, term: Terminal): () => void {
  answerScreenRequests()
  shown.set(id, { term, sizedToPane: false })
  for (const resolve of awaitingAScreen.get(id) ?? []) resolve(term)
  awaitingAScreen.delete(id)
  return () => {
    if (shown.get(id)?.term === term) shown.delete(id)
  }
}

function lastWrittenLines(term: Terminal, count: number): string[] {
  const buffer = term.buffer.active
  const text = (y: number): string => buffer.getLine(y)?.translateToString(true) ?? ''
  let end = buffer.length
  while (end > 0 && !text(end - 1)) end--
  const lines: string[] = []
  for (let y = Math.max(0, end - count); y < end; y++) lines.push(text(y))
  return lines
}

// PLATFORM§21
export async function lastLinesOnceWritten(id: string, count: number): Promise<string[]> {
  const term = await screenOnceShown(id)
  return new Promise((resolve) =>
    term.write(ATTRIBUTE_RESET_THAT_MARKS_WHAT_IS_WRITTEN, () =>
      resolve(lastWrittenLines(term, count))
    )
  )
}

export function writeOnScreen(id: string, text: string): void {
  shown.get(id)?.term.write(text)
}

export const koloftScreenLine = (text: string): string =>
  `[Koloft] ${text}${ERASE_WHAT_THE_AGENT_LEFT_AFTER_IT}\r\n`

export function markProgramEnded(id: string): void {
  const s = shown.get(id)
  if (!s) return
  s.programEnded = true
  s.term.write(MOUSE_AND_FOCUS_REPORTS_OFF)
}

export function screenSizedToPane(id: string): void {
  const s = shown.get(id)
  if (s) s.sizedToPane = true
}
