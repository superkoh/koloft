import fs from 'fs'
import net from 'net'
import os from 'os'
import path from 'path'
import type { Duplex } from 'stream'
import type { Screens } from '../../../src/main/terminals/screens'
import { serveTerminals, type HostHooks } from '../../../src/main/terminals/serveTerminals'
import {
  TerminalHost,
  type RunningHost,
  type Terminal,
  type Terminals
} from '../../../src/main/terminals/terminalHost'
import type { TerminalEnd, TerminalToOpen } from '../../../src/main/terminals/wire'

function aHostInThisProcess(): RunningHost {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-terminals-'))
  const address = path.join(dir, 's')
  const server = net.createServer((koloft) => {
    server.close()
    fs.rmSync(dir, { recursive: true, force: true })
    serveTerminalsNobodyDraws(koloft)
  })
  server.listen(address)
  return { pid: undefined, link: net.connect(address) }
}

export function serveTerminalsNobodyDraws(koloft: Duplex, hooks: Partial<HostHooks> = {}): void {
  const nothingIsDrawn = { tell: () => {}, whenDrawn: () => {} } as unknown as Screens
  serveTerminals(koloft, () => nothingIsDrawn, {
    told: () => {},
    koloftLeft: () => {},
    stoppedAtRest: () => {},
    nothingLeft: () => {},
    ...hooks
  })
}

export const terminalsOfThisProcess = (): TerminalHost =>
  new TerminalHost(aHostInThisProcess, () => {})

export async function whileNobodyCatchesErrors(run: () => Promise<void>): Promise<string[]> {
  const caughtByTheTestRunner = process.listeners('uncaughtException')
  const uncaught: string[] = []
  process.removeAllListeners('uncaughtException')
  process.on('uncaughtException', (error) => uncaught.push(error.message))
  try {
    await run()
  } finally {
    process.removeAllListeners('uncaughtException')
    for (const caught of caughtByTheTestRunner) process.on('uncaughtException', caught)
  }
  return uncaught
}

export interface Heard {
  terminal: Terminal
  text: string
  programs: string[]
  end: TerminalEnd | undefined
}

export const toOpen = (
  file: string,
  args: string[],
  asked: Partial<TerminalToOpen> = {}
): TerminalToOpen => ({
  file,
  args,
  cwd: '/',
  env: { PATH: '/usr/bin:/bin', TERM: 'xterm-256color', LANG: 'en_US.UTF-8' },
  cols: 80,
  rows: 24,
  namesItsProgram: false,
  ...asked
})

export function openAndHear(
  terminals: Terminals,
  file: string,
  args: string[],
  asked: Partial<TerminalToOpen> = {}
): Heard {
  const terminal = terminals.open(toOpen(file, args, asked))
  const heard: Heard = { terminal, text: '', programs: [], end: undefined }
  terminal.onData((text) => (heard.text += text))
  terminal.onProgram((name) => heard.programs.push(name))
  terminal.onExit((end) => (heard.end = end))
  return heard
}

const WITHOUT_THE_CARRIAGE_RETURNS_MACOS_NOW_AND_THEN_DOUBLES = 'stty -opost'

export const numberedLines = (count: number): string =>
  `perl -CS -Mutf8 -e 'print "$_ 长行 é🙂\\n" for 1..${count}'`

export const saysNumberedLines = (terminals: Terminals, count: number): Heard =>
  openAndHear(terminals, '/bin/sh', [
    '-c',
    `${WITHOUT_THE_CARRIAGE_RETURNS_MACOS_NOW_AND_THEN_DOUBLES}; exec ${numberedLines(count)}`
  ])

// PLATFORM§29
export const saysAndStaysOpen = (words: string): string[] => [
  '-c',
  `echo '${words}'; exec sleep 600`
]

export const READY = 'ready\n'

export const saysNumberedLinesOnceEnterIsPressed = (count: number, then: string): string[] => [
  '-c',
  `${WITHOUT_THE_CARRIAGE_RETURNS_MACOS_NOW_AND_THEN_DOUBLES} -echo; echo ready; read -r enter; ${numberedLines(count)}; ${then}`
]

export const linesIn = (text: string): number => text.split('\n').length - 1

export function whereNumberedLinesGoWrong(text: string): string | undefined {
  const lines = text.split('\n').slice(0, -1)
  const wrong = lines.findIndex((line, i) => line !== `${i + 1} 长行 é🙂`)
  return wrong < 0 ? undefined : `line ${wrong + 1} reads ${JSON.stringify(lines[wrong])}`
}
