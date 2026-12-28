import type { MessagePort } from 'worker_threads'
import { Terminal } from '@xterm/headless'
import { SerializeAddon } from '@xterm/addon-serialize'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { TerminalModes } from '../terminalModes'

// PLATFORM§21
const SCROLLBACK_LINES = 1000
const LONGEST_UNFINISHED_SEQUENCE_KEPT = 4096
const UNFINISHED_SEQUENCE =
  /\x1b(?:\[[\d;:?>=<!"'$ ]*|\][^\x07\x1b]*\x1b?|P[^\x1b]*\x1b?|[()*+#% ])?$/

export type ToScreens =
  | { open: { cols: number; rows: number } }
  | { text: string }
  | { size: { cols: number; rows: number } }
  | { snapshot: number }
  | { close: true }

type ForAScreen = Exclude<ToScreens, { open: unknown }>

export type FromScreens = { drawn: number } | { answer: string } | { snapshot: number; as: string }

interface Screen {
  term: Terminal
  serializer: SerializeAddon
  modes: TerminalModes
  tail: string
  textsNotDrawnYet: number
  waiting: ForAScreen[]
}

function newScreen(size: { cols: number; rows: number }, answer: (text: string) => void): Screen {
  const term = new Terminal({ ...size, scrollback: SCROLLBACK_LINES, allowProposedApi: true })
  const serializer = new SerializeAddon()
  term.loadAddon(serializer)
  // CC§12
  term.loadAddon(new Unicode11Addon())
  term.unicode.activeVersion = '11'
  // CC§12
  term.parser.registerCsiHandler({ prefix: '>', final: 'q' }, () => true)
  term.onData(answer)
  return {
    term,
    serializer,
    modes: new TerminalModes(),
    tail: '',
    textsNotDrawnYet: 0,
    waiting: []
  }
}

const KEEP_THE_CURSOR = '\x1b7'
const CURSOR_AS_KEPT = '\x1b8'

// PLATFORM§95
function asOutput({ serializer, modes, tail }: Screen): string {
  const unfinished = UNFINISHED_SEQUENCE.exec(tail)?.[0] ?? ''
  const range = { scrollback: SCROLLBACK_LINES }
  const text = serializer.serialize({ ...range, excludeModes: true })
  const itsModes = serializer.serialize(range).slice(text.length)
  return text + KEEP_THE_CURSOR + itsModes + modes.replay() + CURSOR_AS_KEPT + unfinished
}

export function drawScreens(host: MessagePort): void {
  const screens = new Map<number, Screen>()
  const tell = (id: number, message: FromScreens): void => host.postMessage([id, message])
  process.on('uncaughtException', (error) => console.error(error))

  const take = (id: number, screen: Screen, message: ForAScreen): void => {
    const { term } = screen
    if ('text' in message) {
      const { text } = message
      screen.textsNotDrawnYet++
      term.write(text, () => {
        screen.modes.read(text)
        screen.tail = (screen.tail + text).slice(-LONGEST_UNFINISHED_SEQUENCE_KEPT)
        tell(id, { drawn: text.length })
        // PLATFORM§95
        if (--screen.textsNotDrawnYet === 0) queueMicrotask(() => takeWaiting(id, screen))
      })
    } else if ('size' in message) term.resize(message.size.cols, message.size.rows)
    else if ('snapshot' in message) tell(id, { snapshot: message.snapshot, as: asOutput(screen) })
    else {
      screens.delete(id)
      term.dispose()
    }
  }

  // PLATFORM§95
  const takeWaiting = (id: number, screen: Screen): void => {
    const { waiting } = screen
    while (waiting.length && ('text' in waiting[0] || !screen.textsNotDrawnYet))
      take(id, screen, waiting.shift()!)
  }

  host.on('message', ([id, message]: [number, ToScreens]) => {
    if ('open' in message) {
      screens.set(
        id,
        newScreen(message.open, (text) => tell(id, { answer: text }))
      )
      return
    }
    const screen = screens.get(id)
    if (!screen) return
    screen.waiting.push(message)
    takeWaiting(id, screen)
  })
}
