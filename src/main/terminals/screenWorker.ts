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

export type FromScreens = { drawn: number } | { answer: string } | { snapshot: number; as: string }

interface Screen {
  term: Terminal
  serializer: SerializeAddon
  modes: TerminalModes
  tail: string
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
  return { term, serializer, modes: new TerminalModes(), tail: '' }
}

const KEEP_THE_CURSOR = '\x1b7'
const CURSOR_AS_KEPT = '\x1b8'

// PLATFORM§94
function asOutput({ serializer, modes, tail }: Screen): string {
  const unfinished = UNFINISHED_SEQUENCE.exec(tail)?.[0] ?? ''
  const drawn = serializer.serialize({ scrollback: SCROLLBACK_LINES })
  return drawn + KEEP_THE_CURSOR + modes.replay() + CURSOR_AS_KEPT + unfinished
}

export function drawScreens(host: MessagePort): void {
  const screens = new Map<number, Screen>()
  const tell = (id: number, message: FromScreens): void => host.postMessage([id, message])
  process.on('uncaughtException', (error) => console.error(error))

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
    if ('text' in message) {
      const { text } = message
      screen.term.write(text, () => {
        screen.modes.read(text)
        screen.tail = (screen.tail + text).slice(-LONGEST_UNFINISHED_SEQUENCE_KEPT)
        tell(id, { drawn: text.length })
      })
    } else if ('size' in message) {
      const { cols, rows } = message.size
      screen.term.write('', () => screen.term.resize(cols, rows))
    } else if ('snapshot' in message) {
      screen.term.write('', () => tell(id, { snapshot: message.snapshot, as: asOutput(screen) }))
    } else {
      screens.delete(id)
      screen.term.write('', () => screen.term.dispose())
    }
  })
}
