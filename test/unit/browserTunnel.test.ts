import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import { tempFolderGoneAfterTheTest } from './helpers/tempFolder'
import { spawn, spawnSync, type ChildProcess } from 'child_process'
import http from 'http'
import type { AddressInfo } from 'net'
import { WebSocket, WebSocketServer } from 'ws'
import {
  BrowserTunnels,
  addressFilesCmd,
  type BrowserTunnelDeps
} from '../../src/main/remote/browserTunnel'
import {
  MACHINE_PLAYWRIGHT_CLI,
  PLAYWRIGHT_CLI_JS_UNDER_ITS_FOLDER,
  PLAYWRIGHT_CLI_UNDER_KOLOFT_HOME,
  PLAYWRIGHT_CLI_VERSION
} from '../../src/main/remote/playwrightCli'
import { BROWSER_RELAY_FILE, BROWSER_RELAY_JS } from '../../src/main/remote/browserRelay'
import type { RunResult } from '../../src/main/remote/ssh'
import { dropPass, letSpeakFor } from '../../src/main/tabPass'

const HOST = 'devbox'
const PATH_A = 'a'.repeat(32)
const relay = (port: number, p: string): string => `ws://127.0.0.1:${port}/cdp/${p}`
const ok = (stdout = '', stderr = ''): RunResult => ({ code: 0, stdout, stderr })
const TIMED_OUT: RunResult = { code: null, stdout: '', stderr: '' }
const SSHD_REFUSES: RunResult = {
  code: 255,
  stdout: '',
  stderr:
    'mux_client_forward: forwarding request failed: remote port forwarding failed for listen port 0'
}

interface Machine {
  pid: string | null
  forwardAnswer?: RunResult
  nextPort: number
  live: { spec: string; port: number }[]
  ops: string[]
  outlivingKoloft: string[]
  writes: number
  relayPort: number
  secrets: Map<string, string>
  renewals: number
  onMachine: Set<string>
}

let dir: string
let m: Machine
let deps: BrowserTunnelDeps

function runOnMachine(cmd: string): RunResult {
  const home = path.join(dir, 'machine')
  fs.mkdirSync(home, { recursive: true })
  const r = spawnSync('/bin/sh', ['-c', cmd], {
    encoding: 'utf8',
    env: { HOME: home, PATH: '/usr/bin:/bin' }
  })
  return { code: r.status, stdout: r.stdout, stderr: r.stderr }
}

function filesOnMachine(): Record<string, string> {
  const tabs = path.join(dir, 'machine', '.koloft', 'tabs')
  if (!fs.existsSync(tabs)) return {}
  return Object.fromEntries(
    fs.readdirSync(tabs).map((f) => [f, fs.readFileSync(path.join(tabs, f), 'utf8')])
  )
}

const forwardsAsked = (): number => m.ops.filter((o) => o.startsWith('forward')).length

function newMaster(pid: string): void {
  m.pid = pid
  m.live = []
}

function endpointOf(tabId: string): string {
  if (!m.secrets.has(tabId)) m.secrets.set(tabId, `${tabId}-this-run`)
  return relay(m.relayPort, m.secrets.get(tabId) ?? '')
}

const tab = (tabId: string): { tabId: string; endpoint: string } => ({
  tabId,
  endpoint: endpointOf(tabId)
})

const onMachinePort = (port: number, tabId: string): string =>
  relay(port, m.secrets.get(tabId) ?? '')

function restartKoloft(relayPort: number): void {
  m.relayPort = relayPort
  m.secrets.clear()
  m.onMachine.clear()
}

beforeEach(() => {
  dir = tempFolderGoneAfterTheTest('koloft-tunnel-')
  m = {
    pid: '100',
    nextPort: 40001,
    live: [],
    ops: [],
    outlivingKoloft: [],
    writes: 0,
    relayPort: 5000,
    secrets: new Map(),
    renewals: 0,
    onMachine: new Set()
  }
  deps = {
    master: async (_host, op) => {
      m.ops.push(`${op[1]} ${op[3] ?? ''}`.trim())
      if (op[1] === 'check')
        return m.pid
          ? ok('', `Master running (pid=${m.pid})`)
          : { code: 255, stdout: '', stderr: 'No such file' }
      if (op[1] === 'forward') {
        if (m.forwardAnswer === SSHD_REFUSES) return SSHD_REFUSES
        const port = m.nextPort++
        m.live.push({ spec: op[3], port })
        return m.forwardAnswer ?? ok(`${port}\n`)
      }
      m.live = m.live.filter((f) => f.spec !== op[3])
      return ok()
    },
    masterOutlivingKoloft: (_host, op) => m.outlivingKoloft.push(op.join(' ')),
    run: async (_host, cmd) => {
      m.writes++
      return runOnMachine(cmd)
    },
    forwardFile: (host) => path.join(dir, 'mac', host, 'browser-forward.json'),
    endpointOnMachine: (tabId) => {
      m.onMachine.add(tabId)
      return endpointOf(tabId)
    },
    renewEndpointOnMachine: (tabId) => {
      m.onMachine.add(tabId)
      m.secrets.set(tabId, `${tabId}-forward-${++m.renewals}`)
      return endpointOf(tabId)
    }
  }
})

describe("the browser tunnel to a machine: one ssh -R per master, each Claude Code tab's address in a file there", () => {
  it('forwards the relay once and writes each tab its own address on the machine port', async () => {
    const t = new BrowserTunnels(deps)
    await t.sync(HOST, [tab('tab1'), tab('tab2')])
    await t.sync(HOST, [tab('tab1'), tab('tab2')])
    expect(m.live).toEqual([{ spec: '0:127.0.0.1:5000', port: 40001 }])
    expect(forwardsAsked()).toBe(1)
    expect(filesOnMachine()).toEqual({
      'tab1.cdp': onMachinePort(40001, 'tab1'),
      'tab2.cdp': onMachinePort(40001, 'tab2')
    })
    expect(m.writes).toBe(1)
  })

  it('a new master (the link came back) gets a new forward and every open tab a new secret, so an address read off the dropped port opens nothing; a tab closed meanwhile loses its file', async () => {
    const t = new BrowserTunnels(deps)
    await t.sync(HOST, [tab('tab1'), tab('tab2')])
    const beforeTheDrop = filesOnMachine()['tab1.cdp']
    m.pid = null
    await t.sync(HOST, [tab('tab1')])
    newMaster('200')
    await t.sync(HOST, [tab('tab1')])
    expect(m.live).toEqual([{ spec: '0:127.0.0.1:5000', port: 40002 }])
    expect(filesOnMachine()).toEqual({ 'tab1.cdp': onMachinePort(40002, 'tab1') })
    expect(new URL(onMachinePort(40002, 'tab1')).pathname).not.toBe(new URL(beforeTheDrop).pathname)
  })

  // ADR-0039
  it('a Codex tab that joined a server an earlier tab started there has its address written under that earlier tab id too, which the commands that server runs name, and both go once the tab ends', async () => {
    const t = new BrowserTunnels(deps)
    letSpeakFor('cx-earlier', 'the-servers-pass', 'cx-joined')
    try {
      await t.sync(HOST, [tab('tab1'), tab('cx-joined')])
      expect(filesOnMachine()).toEqual({
        'tab1.cdp': onMachinePort(40001, 'tab1'),
        'cx-joined.cdp': onMachinePort(40001, 'cx-joined'),
        'cx-earlier.cdp': onMachinePort(40001, 'cx-joined')
      })
      await t.sync(HOST, [tab('tab1')])
      expect(filesOnMachine()).toEqual({ 'tab1.cdp': onMachinePort(40001, 'tab1') })
    } finally {
      dropPass('cx-joined')
    }
  })

  it('a Claude Code tab opened while the forward is already up is handed its address as a tab on the machine too, so the Mac-file fence covers it', async () => {
    const t = new BrowserTunnels(deps)
    await t.sync(HOST, [tab('tab1')])
    await t.sync(HOST, [tab('tab1'), tab('tab2')])
    expect(forwardsAsked()).toBe(1)
    expect([...m.onMachine].sort()).toEqual(['tab1', 'tab2'])
    expect(filesOnMachine()['tab2.cdp']).toBe(onMachinePort(40001, 'tab2'))
  })

  it('a Koloft restart that finds its last forward still on the master and keeps it hands every tab its address as a tab on the machine', async () => {
    await new BrowserTunnels(deps).sync(HOST, [tab('tab1')])
    restartKoloft(5000)
    await new BrowserTunnels(deps).sync(HOST, [tab('tab1')])
    expect(forwardsAsked()).toBe(1)
    expect([...m.onMachine]).toEqual(['tab1'])
    expect(filesOnMachine()['tab1.cdp']).toBe(onMachinePort(40001, 'tab1'))
  })

  it('a Koloft restart on the same master cancels the old forward with the spec exactly as asked, then forwards the new relay', async () => {
    await new BrowserTunnels(deps).sync(HOST, [tab('tab1')])
    restartKoloft(6000)
    await new BrowserTunnels(deps).sync(HOST, [tab('tab1')])
    expect(m.live).toEqual([{ spec: '0:127.0.0.1:6000', port: 40002 }])
    expect(filesOnMachine()).toEqual({ 'tab1.cdp': onMachinePort(40002, 'tab1') })
  })

  it('a Koloft restart with no Claude Code tab left on the machine still cancels the forward the last run left on its master, then asks nothing more', async () => {
    await new BrowserTunnels(deps).sync(HOST, [tab('tab1')])
    const afterRestart = new BrowserTunnels(deps)
    await afterRestart.sync(HOST, [])
    expect(m.live).toEqual([])
    const asked = m.ops.length
    await afterRestart.sync(HOST, [])
    await new BrowserTunnels(deps).sync(HOST, [])
    expect(m.ops).toHaveLength(asked)
  })

  it('quitting Koloft cancels the forward with a command that outlives Koloft', async () => {
    const t = new BrowserTunnels(deps)
    await t.sync(HOST, [tab('tab1')])
    t.cancelOnQuit()
    expect(m.outlivingKoloft).toEqual(['-O cancel -R 0:127.0.0.1:5000'])
  })

  it('browser control switched off cancels the forward and removes the files; a closed tab loses its file', async () => {
    const t = new BrowserTunnels(deps)
    await t.sync(HOST, [tab('tab1'), tab('tab2')])
    await t.sync(HOST, [tab('tab1')])
    expect(Object.keys(filesOnMachine())).toEqual(['tab1.cdp'])
    await t.sync(HOST, [{ tabId: 'tab1', endpoint: '' }])
    expect(m.live).toEqual([])
    expect(filesOnMachine()).toEqual({})
    const asked = m.ops.length
    await t.sync(HOST, [{ tabId: 'tab1', endpoint: '' }])
    expect(m.ops).toHaveLength(asked)
  })

  it('a machine whose sshd refuses forwarding is asked once per master, and its tabs get no file', async () => {
    m.forwardAnswer = SSHD_REFUSES
    const t = new BrowserTunnels(deps)
    await t.sync(HOST, [tab('tab1')])
    await t.sync(HOST, [tab('tab1')])
    expect(forwardsAsked()).toBe(1)
    expect(filesOnMachine()).toEqual({})
  })

  it('a forward that timed out is asked for again, and one it may have left on the master is cancelled first', async () => {
    m.forwardAnswer = TIMED_OUT
    const t = new BrowserTunnels(deps)
    await t.sync(HOST, [tab('tab1')])
    m.forwardAnswer = undefined
    await t.sync(HOST, [tab('tab1')])
    expect(m.live).toEqual([{ spec: '0:127.0.0.1:5000', port: 40002 }])
    expect(filesOnMachine()).toEqual({ 'tab1.cdp': onMachinePort(40002, 'tab1') })
  })

  it('a machine with no Claude Code tab is never asked anything', async () => {
    await new BrowserTunnels(deps).sync(HOST, [])
    expect(m.ops).toEqual([])
    expect(m.writes).toBe(0)
  })

  it('the address file is written so no other account on the machine can read it', () => {
    expect(runOnMachine(addressFilesCmd([['tab1', relay(1, PATH_A)]])).code).toBe(0)
    const mode = fs.statSync(path.join(dir, 'machine', '.koloft', 'tabs', 'tab1.cdp')).mode & 0o777
    expect(mode).toBe(0o600)
  })
})

describe("the playwright-cli on the machine reads its tab's address each time it runs", () => {
  const ME = process.getuid?.() ?? 0
  const madeReadOnly: string[] = []
  afterEach(() => {
    for (const folder of madeReadOnly.splice(0)) fs.chmodSync(folder, 0o755)
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const cliJs = (home: string): string =>
    path.join(home, '.koloft', PLAYWRIGHT_CLI_UNDER_KOLOFT_HOME, PLAYWRIGHT_CLI_JS_UNDER_ITS_FOLDER)
  const NPM = (exitCode: number): string => `#!/bin/sh
printf '%s\\n' "$*" >> "$HOME/npm.log"
prev=""; for a in "$@"; do [ "$prev" = --prefix ] && p="$a"; prev="$a"; done
mkdir -p "$p/lib"
[ ${exitCode} = 0 ] || exit ${exitCode}
mkdir -p "$p/lib/node_modules/@playwright/cli" && : > "$p/lib/node_modules/@playwright/cli/playwright-cli.js"
`
  const procNetTcp = (listeners: { port: number; uid: number }[]): string =>
    [
      '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
      ...listeners.map(
        (l, i) =>
          `   ${i}: 0100007F:${l.port.toString(16).toUpperCase().padStart(4, '0')} 00000000:0000 0A 00000000:00000000 00:00000000 00000000  ${l.uid}        0 ${1000 + i} 1 0000000000000000 100 0 0 10 0`
      )
    ].join('\n') + '\n'

  function machine(
    opts: {
      installed?: boolean
      npmExit?: number
      address?: string
      listeners?: { port: number; uid: number }[]
      readOnly?: string[]
      xdgCacheHome?: string
      mcpAddressOfItsClaude?: string
    } = {}
  ): {
    home: string
    run: (...args: string[]) => { status: number | null; env: string; stderr: string }
    npmCalls: () => string[]
  } {
    const home = path.join(dir, 'home')
    const bin = path.join(dir, 'bin')
    fs.mkdirSync(path.join(home, '.koloft', 'tabs'), { recursive: true })
    if (opts.installed) {
      fs.mkdirSync(path.dirname(cliJs(home)), { recursive: true })
      fs.writeFileSync(cliJs(home), '')
    }
    if (opts.address) fs.writeFileSync(path.join(home, '.koloft', 'tabs', 'tab1.cdp'), opts.address)
    fs.mkdirSync(bin, { recursive: true })
    fs.writeFileSync(path.join(bin, 'node'), `#!/bin/sh\necho "$*" >&2\nenv\n`, { mode: 0o755 })
    if (opts.npmExit !== undefined)
      fs.writeFileSync(path.join(bin, 'npm'), NPM(opts.npmExit), { mode: 0o755 })
    const tcp = path.join(dir, 'tcp')
    if (opts.listeners) fs.writeFileSync(tcp, procNetTcp(opts.listeners))
    const script = path.join(dir, 'playwright-cli')
    fs.writeFileSync(script, MACHINE_PLAYWRIGHT_CLI, { mode: 0o755 })
    fs.writeFileSync(path.join(bin, 'uname'), `#!/bin/sh\necho Linux\n`, { mode: 0o755 })
    for (const sub of opts.readOnly ?? []) {
      fs.mkdirSync(path.join(home, sub), { recursive: true })
      fs.chmodSync(path.join(home, sub), 0o555)
      madeReadOnly.push(path.join(home, sub))
    }
    return {
      home,
      run: (...args) => {
        const r = spawnSync('/bin/sh', [script, ...(args.length ? args : ['snapshot'])], {
          encoding: 'utf8',
          env: {
            ...(opts.xdgCacheHome && { XDG_CACHE_HOME: opts.xdgCacheHome }),
            HOME: home,
            PATH: `${bin}:/usr/bin:/bin`,
            KOLOFT_TAB_ID: 'tab1',
            ...(opts.mcpAddressOfItsClaude && {
              PLAYWRIGHT_MCP_CDP_ENDPOINT: opts.mcpAddressOfItsClaude
            }),
            ...(opts.listeners && { KOLOFT_TEST_PROC_NET_TCP: tcp })
          }
        })
        return { status: r.status, env: r.stdout, stderr: r.stderr }
      },
      npmCalls: () => {
        const log = path.join(home, 'npm.log')
        return fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []
      }
    }
  }

  it('drives the Workbench browser at the address Koloft last wrote, in a cli session of its own tab', () => {
    const r = machine({ installed: true, address: relay(40001, PATH_A) }).run()
    expect(r.env).toContain(`PLAYWRIGHT_MCP_CDP_ENDPOINT=${relay(40001, PATH_A)}`)
    expect(r.env).toContain('PLAYWRIGHT_CLI_SESSION=koloft-tab1')
    expect(r.env).toContain('PLAYWRIGHT_MCP_ALLOW_UNRESTRICTED_FILE_ACCESS=1')
    expect(r.stderr).toContain('playwright-cli.js snapshot')
  })

  it('on Linux, uses the address only while its port is held by this account, as the ssh forward is, and not once another account took the freed port', () => {
    const held = machine({
      installed: true,
      address: relay(40001, PATH_A),
      listeners: [{ port: 40001, uid: ME }]
    }).run()
    expect(held.env).toContain(`PLAYWRIGHT_MCP_CDP_ENDPOINT=${relay(40001, PATH_A)}`)
    const taken = machine({
      installed: true,
      address: relay(40001, PATH_A),
      listeners: [{ port: 40001, uid: ME + 1 }]
    }).run()
    expect(taken.env).not.toContain('PLAYWRIGHT_MCP_CDP_ENDPOINT')
    expect(taken.stderr).toContain('not held by Koloft')
  })

  it('writes its page snapshots and logs into a folder of its tab under ~/.koloft, not the project, behind a folder no other account on the machine can enter', () => {
    const mc = machine({ installed: true, address: relay(40001, PATH_A) })
    const r = mc.run()
    const outputs = path.join(mc.home, '.koloft', 'playwright-output')
    expect(r.env).toContain(`PLAYWRIGHT_MCP_OUTPUT_DIR=${path.join(outputs, 'tab1')}\n`)
    expect(fs.statSync(outputs).mode & 0o777).toBe(0o700)
  })

  it('removes the files a day old or more from the output folder of a tab whose script is gone from the machine, then that folder once empty, and leaves a tab that still has its script alone', () => {
    const mc = machine({ installed: true })
    const outputs = path.join(mc.home, '.koloft', 'playwright-output')
    const closedOld = path.join(outputs, 'closed-tab', 'traces', 'trace-old.zip')
    const closedAgainOld = path.join(outputs, 'closed-again', 'page-old.yml')
    const closedAgainFresh = path.join(outputs, 'closed-again', 'page-new.yml')
    const openOld = path.join(outputs, 'open-tab', 'console-old.log')
    fs.writeFileSync(path.join(mc.home, '.koloft', 'tabs', 'open-tab.sh'), '')
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 3600 * 1000)
    for (const f of [closedOld, closedAgainOld, closedAgainFresh, openOld]) {
      fs.mkdirSync(path.dirname(f), { recursive: true })
      fs.writeFileSync(f, '')
      if (f !== closedAgainFresh) fs.utimesSync(f, twoDaysAgo, twoDaysAgo)
    }
    mc.run()
    expect(fs.existsSync(path.join(outputs, 'closed-tab'))).toBe(false)
    expect(fs.readdirSync(path.dirname(closedAgainOld))).toEqual(['page-new.yml'])
    expect(fs.existsSync(openOld)).toBe(true)
  })

  it('with no address says why, and still runs', () => {
    const r = machine({ installed: true }).run()
    expect(r.env).not.toContain('PLAYWRIGHT_MCP_CDP_ENDPOINT')
    expect(r.stderr).toContain('no way to the Workbench browser')
    expect(r.stderr).toContain('playwright-cli.js snapshot')
  })

  // ADR-0064
  it('run by a Claude Code that was handed an address for its Playwright MCP, never goes to that one: it uses the address in its tab’s file, and none when there is no file', () => {
    const mcpAddressOfItsClaude = 'ws://127.0.0.1:40009/?key'
    const withFile = machine({
      installed: true,
      mcpAddressOfItsClaude,
      address: relay(40001, PATH_A)
    }).run()
    expect(withFile.env).toContain(`PLAYWRIGHT_MCP_CDP_ENDPOINT=${relay(40001, PATH_A)}\n`)
    fs.rmSync(path.join(dir, 'home'), { recursive: true })
    const withNone = machine({ installed: true, mcpAddressOfItsClaude }).run()
    expect(withNone.env).not.toContain('PLAYWRIGHT_MCP_CDP_ENDPOINT')
    expect(withNone.stderr).toContain('no way to the Workbench browser')
  })

  it('fetches the version this Koloft ships with npm on first use, into a folder of its own, and never again', () => {
    const mc = machine({ npmExit: 0 })
    expect(mc.run().status).toBe(0)
    expect(mc.run().status).toBe(0)
    expect(fs.existsSync(cliJs(mc.home))).toBe(true)
    expect(mc.npmCalls()).toHaveLength(1)
    expect(mc.npmCalls()[0]).toContain(`@playwright/cli@${PLAYWRIGHT_CLI_VERSION}`)
  })

  it('a fetch that fails says so, and leaves no half-made folder behind', () => {
    const mc = machine({ npmExit: 1 })
    const r = mc.run()
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('playwright-cli could not be installed')
    expect(fs.readdirSync(path.join(mc.home, '.koloft'))).toEqual(['tabs'])
  })

  const CACHES = '.cache'
  const CANNOT_START = 'playwright-cli did not run: this command cannot write'
  const ON_ITS_OWN =
    'Run playwright-cli open as a command of its own, with nothing else in the same command.'

  it('an open from a command that cannot write the cli cache folder, as in a sandbox, stops before the cli runs, so a browser already open stays open, and says to run open on its own', () => {
    const r = machine({ installed: true, readOnly: [CACHES] }).run('open', 'https://example.com')
    expect(r.status).toBe(1)
    expect(r.stderr).toContain(`${CANNOT_START} ${path.join(dir, 'home', CACHES, 'ms-playwright')}`)
    expect(r.stderr).toContain(ON_ITS_OWN)
    expect(r.stderr).not.toContain('playwright-cli.js')
  })

  it('an attach, or an open after an option that takes its value as the next word, is stopped the same way, as both start a browser', () => {
    const attach = machine({ installed: true, readOnly: [CACHES] }).run('attach', 'ws://x')
    expect(attach.status).toBe(1)
    expect(attach.stderr).toContain(CANNOT_START)
    const open = machine({ installed: true, readOnly: [CACHES] }).run('-s', 'koloft-tab1', 'open')
    expect(open.status).toBe(1)
    expect(open.stderr).toContain(CANNOT_START)
  })

  it('an open or attach that is only a value of another command, or asked for its help, runs, since only the first word names what the cli does', () => {
    for (const args of [
      ['fill', 'e3', 'open'],
      ['type', 'attach'],
      ['open', '--help']
    ]) {
      const r = machine({ installed: true, readOnly: [CACHES] }).run(...args)
      expect(r.stderr).toContain(`playwright-cli.js ${args.join(' ')}`)
    }
  })

  it('an open with XDG_CACHE_HOME pointed at a folder this command can write is still stopped where the Koloft folder cannot be written, as in a sandbox, where its browser would die with the command', () => {
    const r = machine({
      installed: true,
      readOnly: ['.koloft'],
      xdgCacheHome: path.join(dir, 'writable-cache')
    }).run('open', 'https://example.com')
    expect(r.status).toBe(1)
    expect(r.stderr).toContain(`${CANNOT_START} ${path.join(dir, 'home', '.koloft')}`)
  })

  it('an open with XDG_CACHE_HOME pointed elsewhere runs where the home cache folder cannot be written, as the cli uses only the XDG one', () => {
    const r = machine({
      installed: true,
      readOnly: [CACHES],
      xdgCacheHome: path.join(dir, 'writable-cache')
    }).run('open', 'https://example.com')
    expect(r.stderr).toContain('playwright-cli.js open https://example.com')
  })

  it('the first open on a machine, with no cli cache folder yet, runs', () => {
    const r = machine({ installed: true }).run('-s=koloft-tab1', 'open', 'https://example.com')
    expect(r.stderr).not.toContain(CANNOT_START)
    expect(r.stderr).toContain('playwright-cli.js -s=koloft-tab1 open https://example.com')
  })

  it('a command other than open runs even where the cli cache folder cannot be written, since it only talks to a browser already open', () => {
    const r = machine({ installed: true, readOnly: [CACHES] }).run('snapshot')
    expect(r.stderr).toContain('playwright-cli.js snapshot')
  })

  it('a first use from a command that cannot write the Koloft folder says so and how to run it, not that npm failed, and fetches nothing', () => {
    const mc = machine({ npmExit: 0, readOnly: ['.koloft'] })
    const r = mc.run('open', 'https://example.com')
    expect(r.status).toBe(1)
    expect(r.stderr).toContain(`${CANNOT_START} ${path.join(dir, 'home', '.koloft')}`)
    expect(r.stderr).toContain(ON_ITS_OWN)
    expect(r.stderr).not.toContain('could not be installed')
    expect(mc.npmCalls()).toEqual([])
  })
})

// PLATFORM§17 PLATFORM§33 ADR-0064
describe('the address a remote Claude Code hands its Playwright MCP, which stays the same while the tab’s own changes', () => {
  const A_DROPPED_LINE_IS_SEEN_WITHIN = { timeout: 10_000, interval: 50 }
  const THE_RELAY_LOOKED_AT_THE_FILE_AGAIN_MS = 2500
  const processes: ChildProcess[] = []
  const browsers: http.Server[] = []
  const sockets: WebSocket[] = []
  afterEach(() => {
    for (const s of sockets.splice(0)) s.terminate()
    for (const p of processes.splice(0)) p.kill('SIGKILL')
    for (const b of browsers.splice(0)) {
      b.closeAllConnections()
      b.close()
    }
  })

  interface Browser {
    address: string
    connections: () => number
  }

  async function browser(name: string): Promise<Browser> {
    let connections = 0
    const server = http.createServer((_, res) => res.writeHead(400).end())
    server.on('connection', () => connections++)
    new WebSocketServer({ server, path: `/cdp/${name}` }).on('connection', (ws) =>
      ws.on('message', (m) => ws.send(`${name} heard ${String(m)}`))
    )
    browsers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    return {
      address: relay((server.address() as AddressInfo).port, name),
      connections: () => connections
    }
  }

  const theTabsAddressIs = (address: string): void =>
    expect(runOnMachine(addressFilesCmd([['tab1', address]])).code).toBe(0)

  async function addressForTheMcp(): Promise<string> {
    const script = path.join(dir, BROWSER_RELAY_FILE)
    fs.writeFileSync(script, BROWSER_RELAY_JS)
    const tabs = path.join(dir, 'machine', '.koloft', 'tabs')
    const p = spawn(process.execPath, [script, tabs, 'tab1'], {
      stdio: ['ignore', 'pipe', 'ignore']
    })
    processes.push(p)
    return new Promise((resolve) => p.stdout!.once('data', (b) => resolve(String(b).trim())))
  }

  const connected = (address: string): Promise<WebSocket> =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(address)
      sockets.push(ws)
      ws.once('open', () => resolve(ws)).once('error', reject)
    })

  const says = (ws: WebSocket, text: string): Promise<string> =>
    new Promise((resolve) => {
      ws.once('message', (m) => resolve(String(m)))
      ws.send(text)
    })

  const refusal = (address: string): Promise<{ status?: number; why: string }> =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(address)
      ws.on('error', reject)
      ws.on('open', () => reject(new Error(`${address} let a connection in`)))
      ws.on('unexpected-response', (_, res) => {
        let why = ''
        res.on('data', (d) => (why += String(d)))
        res.on('end', () => resolve({ status: res.statusCode, why }))
      })
    })

  it('carries a connection to the browser the tab’s file names now; one without the key, as another account on the machine would make, is refused and never reaches the browser', async () => {
    const workbench = await browser('one')
    theTabsAddressIs(workbench.address)
    const address = await addressForTheMcp()
    const { host, search } = new URL(address)
    for (const wrong of [
      `ws://${host}/`,
      `ws://${host}/?${'0'.repeat(32)}`,
      `ws://${host}/cdp/one`
    ])
      expect((await refusal(wrong)).status).toBe(403)
    expect((await fetch(`http://${host}/json/version${search}`)).status).toBe(403)
    expect(workbench.connections()).toBe(0)
    expect(await says(await connected(address), 'hello')).toBe('one heard hello')
  })

  it('once the tab’s file names a new port and secret, as after ssh came back, drops a connection the old port still holds open without answering, and the next one at the same address reaches the new browser', async () => {
    theTabsAddressIs((await browser('one')).address)
    const address = await addressForTheMcp()
    const open = await connected(address)
    expect(await says(open, 'hello')).toBe('one heard hello')
    theTabsAddressIs((await browser('two')).address)
    await expect.poll(() => open.readyState, A_DROPPED_LINE_IS_SEEN_WITHIN).toBe(WebSocket.CLOSED)
    expect(await says(await connected(address), 'again')).toBe('two heard again')
  }, 20_000)

  const NO_WAY_YET = { status: 503, why: expect.stringContaining('browser control is off') }

  it('once browser control is switched off and the tab’s file goes, drops an open connection and refuses the next one with the reason', async () => {
    theTabsAddressIs((await browser('one')).address)
    const address = await addressForTheMcp()
    const open = await connected(address)
    theTabsAddressIs('')
    await expect.poll(() => open.readyState, A_DROPPED_LINE_IS_SEEN_WITHIN).toBe(WebSocket.CLOSED)
    expect(await refusal(address)).toEqual(NO_WAY_YET)
  }, 20_000)

  it('before the tab’s address is there a connection is refused with the reason, and one made the moment it is there stays open, so the call that made it does not fail halfway', async () => {
    const workbench = await browser('one')
    const address = await addressForTheMcp()
    expect(await refusal(address)).toEqual(NO_WAY_YET)
    theTabsAddressIs(workbench.address)
    const open = await connected(address)
    await new Promise((resolve) => setTimeout(resolve, THE_RELAY_LOOKED_AT_THE_FILE_AGAIN_MS))
    expect(open.readyState).toBe(WebSocket.OPEN)
    expect(await says(open, 'hello')).toBe('one heard hello')
  }, 20_000)
})
