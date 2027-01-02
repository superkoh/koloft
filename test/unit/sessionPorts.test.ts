import { afterEach, describe, expect, it, vi } from 'vitest'
import { execFile, spawn, type ChildProcess } from 'child_process'
import { randomUUID } from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { promisify } from 'util'
import {
  parseSessionPorts,
  scanPortsHere,
  scanPortsOnMachine,
  SESSION_PORTS_SH
} from '../../src/main/sessionPorts'
import { BROWSER_RELAY_FILE, BROWSER_RELAY_JS } from '../../src/main/remote/browserRelay'
import { envOutsideATab } from './helpers/envOutsideATab'

const run = promisify(execFile)

const SERVER = `require('http').createServer((q, s) => s.end('ok')).listen(0, '127.0.0.1', function () { console.log(this.address().port) })`

const started: ChildProcess[] = []
const fakeBins: string[] = []

afterEach(() => {
  vi.unstubAllEnvs()
  for (const child of started.splice(0)) process.kill(-(child.pid as number), 'SIGKILL')
  for (const bin of fakeBins.splice(0)) fs.rmSync(bin, { recursive: true, force: true })
})

const portPrintedBy = (server: ChildProcess): Promise<number> =>
  new Promise((resolve) =>
    server.stdout?.once('data', (b: Buffer) => resolve(Number(String(b).trim())))
  )

async function serve(tag: string): Promise<{ shellPid: number; port: number }> {
  const shell = spawn(
    '/bin/sh',
    ['-c', `KOLOFT_TAB_ID=${tag} "${process.execPath}" -e "$0"; :`, SERVER],
    {
      env: envOutsideATab(),
      detached: true,
      stdio: ['ignore', 'pipe', 'ignore']
    }
  )
  started.push(shell)
  return { shellPid: shell.pid as number, port: await portPrintedBy(shell) }
}

async function serveAs(commandInPrintfEscapes: string, tab: string): Promise<number> {
  const server = spawn(
    '/bin/bash',
    [
      '-c',
      'exec -a "$(printf "$0")" "$1" -e "$2"',
      commandInPrintfEscapes,
      process.execPath,
      SERVER
    ],
    {
      env: { ...envOutsideATab(), KOLOFT_TAB_ID: tab },
      detached: true,
      stdio: ['ignore', 'pipe', 'ignore']
    }
  )
  started.push(server)
  return portPrintedBy(server)
}

function sshIntoThisMac(): string {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-ssh-'))
  fakeBins.push(bin)
  fs.writeFileSync(
    path.join(bin, 'ssh'),
    `#!/bin/sh\nprintf 'Welcome to the box\\n\\033]0;box\\007'\nshift $(($# - 1))\nexec /bin/sh -c "$1"\n`,
    { mode: 0o755 }
  )
  vi.stubEnv('PATH', `${bin}:${process.env.PATH}`)
  return bin
}

function appStartedWithLang(lang: string | undefined): void {
  vi.stubEnv('LC_ALL', undefined)
  vi.stubEnv('LC_CTYPE', undefined)
  vi.stubEnv('LANG', lang)
}

const portsAndNames = (scan: string): [number, string][] | undefined =>
  parseSessionPorts(scan)?.map((p) => [p.port, p.process])

const portsOf = async (tags: string[]): Promise<number[] | undefined> =>
  parseSessionPorts(await scanPortsHere(tags))?.map((p) => p.port)

async function portsWithFakes(
  fakes: Record<string, string>,
  tags: string,
  tmuxName: string
): Promise<number[] | null> {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-bin-'))
  fakeBins.push(bin)
  for (const [name, body] of Object.entries(fakes))
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}`, { mode: 0o755 })
  const r = await run('/bin/sh', ['-c', SESSION_PORTS_SH, 'ports', tags, tmuxName], {
    env: { ...envOutsideATab(), PATH: `${bin}:${process.env.PATH}` }
  }).catch((e: { stdout: string }) => e)
  const found = parseSessionPorts(r.stdout)
  return found && found.map((p) => p.port)
}

describe('a session tab’s listening ports', () => {
  it('lists the servers of processes carrying the tab’s id or one of its terminals’ ids, and no other tab’s', async () => {
    const tab = `pty-t${randomUUID().slice(0, 8)}-1`
    const terminal = `pty-t${randomUUID().slice(0, 8)}-2`
    const own = await serve(tab)
    const ofTerminal = await serve(terminal)
    const otherTab = await serve(`pty-t${randomUUID().slice(0, 8)}-3`)
    const ports = await portsOf([tab, terminal])
    expect(ports).toEqual([own.port, ofTerminal.port].sort((a, b) => a - b))
    expect(ports).not.toContain(otherTab.port)
  })

  it('lists, for a tab reattached to a tmux session after a restart, the servers started under the id the session first ran with, in the pane or gone from it', async () => {
    const firstId = `pty-t${randomUUID().slice(0, 8)}-1`
    const reattached = `pty-t${randomUUID().slice(0, 8)}-1`
    const tmuxName = `k-${randomUUID()}`
    const inPane = await serve(firstId)
    const leftThePane = await serve(firstId)
    const tmux = `[ "$3 $6" = "list-panes =${tmuxName}:" ] && echo ${inPane.shellPid} && exit 0\nexit 1\n`
    expect(await portsWithFakes({ tmux }, reattached, '')).toEqual([])
    expect(await portsWithFakes({ tmux }, reattached, tmuxName)).toEqual(
      [inPane.port, leftThePane.port].sort((a, b) => a - b)
    )
  })

  it('lists, on a machine whose shell prints a greeting and a title escape as it starts, each server under its own program, as on a machine that prints nothing', async () => {
    const controlDir = sshIntoThisMac()
    const tab = `pty-t${randomUUID().slice(0, 8)}-1`
    const server = spawn(process.execPath, ['-e', SERVER], {
      env: { ...envOutsideATab(), KOLOFT_TAB_ID: tab },
      detached: true,
      stdio: ['ignore', 'pipe', 'ignore']
    })
    started.push(server)
    const port = await portPrintedBy(server)
    expect(portsAndNames(await scanPortsOnMachine('box', [tab], '', controlDir))).toEqual([
      [port, path.basename(process.execPath)]
    ])
  })

  it('lists every server under its name, é and 中 too, while a program with bytes that are no letters in its command line runs, in an app opened from Finder or a terminal and over SSH', async () => {
    const controlDir = sshIntoThisMac()
    const tab = `pty-t${randomUUID().slice(0, 8)}-1`
    const servers = [
      [await serveAs('/bin/café中', tab), 'café中'],
      [await serveAs('\\300-\\337/odd-bytes', tab), 'odd-bytes']
    ].sort(([a], [b]) => Number(a) - Number(b))
    appStartedWithLang('en_US.UTF-8')
    const fromATerminal = portsAndNames(await scanPortsHere([tab]))
    appStartedWithLang(undefined)
    const fromFinder = portsAndNames(await scanPortsHere([tab]))
    const overSsh = portsAndNames(await scanPortsOnMachine('box', [tab], '', controlDir))
    expect({ fromATerminal, fromFinder, overSsh }).toEqual({
      fromATerminal: servers,
      fromFinder: servers,
      overSsh: servers
    })
  })

  // ADR-0064
  it('leaves out the port of the program Koloft runs beside a remote Claude Code for its Playwright MCP, and still lists the session’s own server', async () => {
    const tab = `pty-t${randomUUID().slice(0, 8)}-1`
    const own = await serve(tab)
    const machinePackage = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-relay-'))
    fakeBins.push(machinePackage)
    const script = path.join(machinePackage, BROWSER_RELAY_FILE)
    fs.writeFileSync(script, BROWSER_RELAY_JS)
    const relay = spawn(process.execPath, [script, path.join(machinePackage, 'tab.cdp')], {
      env: { ...envOutsideATab(), KOLOFT_TAB_ID: tab },
      detached: true,
      stdio: ['ignore', 'pipe', 'ignore']
    })
    started.push(relay)
    await new Promise((resolve) => relay.stdout?.once('data', resolve))
    expect(await portsOf([tab])).toEqual([own.port])
  })

  it('lists nothing for a tab no process carries', async () => {
    expect(await portsOf([`pty-none-${randomUUID()}`])).toEqual([])
  })

  it('reads a scan whose process table could not be read as unknown, not as no ports', async () => {
    const tab = `pty-t${randomUUID().slice(0, 8)}-1`
    await serve(tab)
    expect(await portsWithFakes({ ps: 'exit 1\n' }, tab, '')).toBeNull()
  })

  it('reads a scan that did not finish as unknown, not as no ports', () => {
    expect(parseSessionPorts('')).toBeNull()
    expect(parseSessionPorts('P 200 python3 -m http.server 8000\np200\n')).toBeNull()
  })

  it('leaves out the agent program’s own ports and lists a port held on two addresses once, also when a command line holds a pasted line separator', () => {
    const scan = [
      'P 100 /Users/me/.local/bin/agy --gemini_dir=/x --prompt one\u2029two',
      'P 200 /usr/bin/python3 -m http.server 8000 --directory one\u2028two',
      'P 300 /Users/me/Library/Application Support/Koloft/codex-cli/9.5.3/packages/standalone/current/bin/codex app-server --listen x',
      'p100',
      'n127.0.0.1:58781',
      'p300',
      'n127.0.0.1:58782',
      'p200',
      'n*:8000',
      'n[::]:8000',
      'scanned'
    ].join('\n')
    expect(parseSessionPorts(scan)).toEqual([{ port: 8000, pid: 200, process: 'python3' }])
  })
})
