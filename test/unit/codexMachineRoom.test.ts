import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChildProcess } from 'child_process'
import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import { once } from 'events'
import WebSocket, { WebSocketServer } from 'ws'
import { app } from 'electron'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-codex-room-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

afterAll(() => fs.rmSync(app.getPath('userData'), { recursive: true, force: true }))

vi.mock('../../src/main/cliRuntime', () => ({
  resolveCliRuntime: async (spec: {
    command: string
    environment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv
  }) => ({
    binary: `/fixture/${spec.command}`,
    env: spec.environment({ HOME: process.env.HOME, PATH: '/usr/bin:/bin' }),
    version: '999.0.0',
    verified: true
  })
}))

vi.mock('../../src/agents/codex/main/codexTransport', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/agents/codex/main/codexTransport')>()
  const codexOnThisMac = {
    request: async (
      method: string,
      params: { cwds?: string[] }
    ): Promise<{ data: unknown[]; nextCursor?: null }> =>
      method === 'hooks/list'
        ? { data: (params.cwds ?? []).map((cwd) => ({ cwd, hooks: [], warnings: [], errors: [] })) }
        : { data: [], nextCursor: null },
    close: async (): Promise<void> => {}
  }
  return {
    ...real,
    CodexRpc: function (options: ConstructorParameters<typeof real.CodexRpc>[0]) {
      return options.binary === 'ssh' ? new real.CodexRpc(options) : codexOnThisMac
    }
  }
})

import type { CodexSessions } from '../../src/agents/codex/main/codexSessions'
import type { SshHost } from '../../src/main/host/sshHost'
import {
  codexSessionsIn,
  machineIn,
  makeWorld,
  recordingPty,
  recordingSsh,
  type TabStarted,
  type World
} from './helpers/agentTabs'

const WORKSPACE_ON_THE_MACHINE = '/home/me/api'
const TAB = 'codex-on-a-full-machine'
const SSH_MASTER_FULL =
  'mux_client_request_session: session request failed: Session open refused by peer'
const ANSWERS_AND_ENDS = 'exit 0'
// PLATFORM§33
const LINK_BREAKS_ON_ITS_OWN_WHILE_ITS_OUTPUT_STAYS_OPEN_A_MOMENT = '/bin/sleep 0.5 & exit 255'
// PLATFORM§33
const LINK_THAT_EXITS_AS_A_BROKEN_LINK_WHEN_STOPPED = [
  'echo koloft-answer-starts-here',
  "trap 'exit 255' TERM",
  'while :; do /bin/sleep 0.05; done'
].join('; ')
const LINK_THAT_SENDS_A_FRAME_CODEX_NEVER_SENDS_AND_STAYS_UP = [
  'echo koloft-answer-starts-here',
  "trap 'exit 255' TERM",
  "echo '[]'",
  'while :; do /bin/sleep 0.05; done'
].join('; ')
const linkThatStaysConnectingUntilItBreaks = (breakNow: string): string =>
  [
    'echo koloft-answer-starts-here',
    "trap 'exit 255' TERM",
    `while [ ! -f ${JSON.stringify(breakNow)} ]; do /bin/sleep 0.05; done`,
    'exit 255'
  ].join('; ')

interface SshLine {
  onSpill: boolean
  closed: Promise<unknown>
}

let world: World
let sessions: CodexSessions
let tabsStarted: TabStarted[]
let machines: Map<string, SshHost>
let sshLines: SshLine[]
let sshCalls: string
let cleanups: (() => void)[]
const savedPath = process.env.PATH

const sshWhoseSharedConnectionIsFull = (secondConnection: string): void => {
  const bin = path.join(world.home, 'bin')
  fs.mkdirSync(bin, { recursive: true })
  fs.writeFileSync(
    path.join(bin, 'ssh'),
    [
      '#!/bin/sh',
      `printf '%s\\n' "$*" >> ${JSON.stringify(sshCalls)}`,
      'case "$*" in',
      `  *%C-spill*) ${secondConnection};;`,
      `  *) echo "${SSH_MASTER_FULL}" >&2; echo "Permission denied (password)." >&2; exit 255;;`,
      'esac',
      ''
    ].join('\n'),
    { mode: 0o755 }
  )
  process.env.PATH = `${bin}:/usr/bin:/bin`
}

const connectionsUsed = (): string[] =>
  fs.existsSync(sshCalls)
    ? fs
        .readFileSync(sshCalls, 'utf8')
        .trim()
        .split('\n')
        .map((l) => /ControlPath=\S+\/(%C\S*)/.exec(l)?.[1] ?? '')
    : []

const nextBackgroundCommandUses = (machine: string): string =>
  /ControlPath=\S+\/(%C\S*)/.exec(machines.get(machine)!.sshArgs(true).join(' '))?.[1] ?? ''

const theLineOnTheSecondConnection = async (): Promise<SshLine> => {
  await vi.waitFor(() => expect(sshLines.some((l) => l.onSpill)).toBe(true), { timeout: 5000 })
  return sshLines.find((l) => l.onSpill)!
}

const askUntilALineRidesTheSecondConnection = (machine: string): Promise<SshLine> => {
  let asking: Promise<void> | undefined
  const ask = (): void => {
    asking ??= sessions
      .refreshMachineHistory(machine, true)
      .catch(() => {})
      .finally(() => (asking = undefined))
  }
  ask()
  return vi
    .waitFor(
      () => {
        ask()
        expect(sshLines.some((l) => l.onSpill)).toBe(true)
      },
      { timeout: 5000 }
    )
    .then(() => sshLines.find((l) => l.onSpill)!)
}

const appServerOnTheMachine = async (): Promise<{ sock: string; got: unknown[] }> => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kcr-'))
  const sock = path.join(dir, 's.sock')
  const got: unknown[] = []
  const server = http.createServer()
  const wss = new WebSocketServer({ server })
  wss.on('connection', (ws) => ws.on('message', (data) => got.push(JSON.parse(String(data)))))
  await new Promise<void>((resolve) => server.listen(sock, resolve))
  cleanups.push(() => {
    wss.close()
    server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return { sock, got }
}

const linkTo = (sock: string): string => {
  const script = path.join(world.home, 'link.cjs')
  fs.writeFileSync(
    script,
    [
      "process.on('SIGTERM', () => process.exit(255))",
      `const s = require('net').connect(${JSON.stringify(sock)})`,
      'process.stdin.pipe(s)',
      's.pipe(process.stdout)',
      "s.on('close', () => process.exit(0))",
      ''
    ].join('\n')
  )
  return `echo koloft-answer-starts-here; exec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)}`
}

const openTabAndSayHello = async (machine: string): Promise<WebSocket> => {
  await sessions.launch({
    kind: 'codex',
    cwd: `ssh://${machine}${WORKSPACE_ON_THE_MACHINE}`,
    tabId: TAB
  })
  const socket = /unix:\/\/(\S+rpc\.sock)/.exec(tabsStarted[0].argv!.join(' '))![1]
  const tui = new WebSocket(`ws+unix://${socket}:/`)
  tui.on('error', () => {})
  await once(tui, 'open')
  tui.send(JSON.stringify({ id: 1, method: 'initialize', params: {} }))
  return tui
}

beforeEach(() => {
  world = makeWorld()
  sshCalls = path.join(world.home, 'ssh-calls')
  machines = new Map()
  sshLines = []
  cleanups = []
  const pty = recordingPty(TAB)
  tabsStarted = pty.started
  sessions = codexSessionsIn(world, pty.pty, {
    ranOnTheMachine: [],
    run: () => ({ code: 0 }),
    realMachine: (name) => {
      if (!machines.has(name)) {
        const machine = machineIn(world, name, { run: recordingSsh().run })
        const noteRoom = machine.noteRoomWhenItEnds.bind(machine)
        machine.noteRoomWhenItEnds = (ssh: ChildProcess) => {
          noteRoom(ssh)
          sshLines.push({
            onSpill: ssh.spawnargs.some((a) => a.endsWith('/%C-spill')),
            closed: once(ssh, 'close')
          })
        }
        machines.set(name, machine)
      }
      return machines.get(name)!
    }
  })
  sshWhoseSharedConnectionIsFull(ANSWERS_AND_ENDS)
})

afterEach(async () => {
  process.env.PATH = savedPath
  await sessions.stopAll()
  for (const cleanup of cleanups) cleanup()
  await world.gone()
})

// PLATFORM§33 CODEX§16
describe("when the shared connection to a machine has no room for Codex's own ssh there", () => {
  it('the line Koloft asks the machine about its Codex sessions on, once refused, moves the machine to a connection of its own, which the next question then uses', async () => {
    const machine = 'codex-side-line-box'
    await sessions.refreshMachineHistory(machine, true).catch(() => {})
    expect(connectionsUsed()[0]).toBe('%C')
    await vi.waitFor(() => expect(nextBackgroundCommandUses(machine)).toBe('%C-spill'))
    const asked = connectionsUsed().length
    await sessions.refreshMachineHistory(machine, true).catch(() => {})
    expect(connectionsUsed()[asked]).toBe('%C-spill')
    expect(nextBackgroundCommandUses(machine)).toBe('%C-spill')
  })

  it("a remote Codex tab's line to its app-server, once refused, moves the machine to a connection of its own, which the tab's next try then uses", async () => {
    const machine = 'codex-tab-line-box'
    const tui = await openTabAndSayHello(machine)
    await vi.waitFor(() => expect(connectionsUsed()).toEqual(['%C']))
    await vi.waitFor(() => expect(nextBackgroundCommandUses(machine)).toBe('%C-spill'))
    await vi.waitFor(() => expect(connectionsUsed()).toEqual(['%C', '%C-spill']), {
      timeout: 5000
    })
    expect(nextBackgroundCommandUses(machine)).toBe('%C-spill')
    tui.terminate()
  })

  describe('once the machine is on a connection of its own', () => {
    it('the line Koloft asks about Codex sessions on, breaking there on its own, moves the machine back to the shared connection', async () => {
      sshWhoseSharedConnectionIsFull(LINK_BREAKS_ON_ITS_OWN_WHILE_ITS_OUTPUT_STAYS_OPEN_A_MOMENT)
      const machine = 'codex-side-line-breaks-box'
      await (
        await askUntilALineRidesTheSecondConnection(machine)
      ).closed
      expect(nextBackgroundCommandUses(machine)).toBe('%C')
    })

    it("a remote Codex tab's line, breaking there on its own, moves the machine back to the shared connection", async () => {
      sshWhoseSharedConnectionIsFull(LINK_BREAKS_ON_ITS_OWN_WHILE_ITS_OUTPUT_STAYS_OPEN_A_MOMENT)
      const machine = 'codex-tab-line-breaks-box'
      const tui = await openTabAndSayHello(machine)
      await (
        await theLineOnTheSecondConnection()
      ).closed
      expect(nextBackgroundCommandUses(machine)).toBe('%C')
      tui.terminate()
    })

    it('the line Koloft asks about Codex sessions on, stopped by Koloft as it quits, leaves the machine there, though its ssh then exits as a broken link does', async () => {
      sshWhoseSharedConnectionIsFull(LINK_THAT_EXITS_AS_A_BROKEN_LINK_WHEN_STOPPED)
      const machine = 'codex-side-line-stopped-box'
      const line = await askUntilALineRidesTheSecondConnection(machine)
      await sessions.stopAll()
      await line.closed
      expect(nextBackgroundCommandUses(machine)).toBe('%C-spill')
    })

    it("a remote Codex tab's line, stopped by Koloft as the tab ends, leaves the machine there, though its ssh then exits as a broken link does", async () => {
      sshWhoseSharedConnectionIsFull(LINK_THAT_EXITS_AS_A_BROKEN_LINK_WHEN_STOPPED)
      const machine = 'codex-tab-line-stopped-box'
      const tui = await openTabAndSayHello(machine)
      const line = await theLineOnTheSecondConnection()
      await sessions.stopAll()
      await line.closed
      expect(nextBackgroundCommandUses(machine)).toBe('%C-spill')
      tui.terminate()
    })

    // CODEX§34
    it("a remote Codex tab's line that Koloft drops because the Codex screen left leaves the machine there, though its ssh then exits as a broken link does", async () => {
      const appServer = await appServerOnTheMachine()
      sshWhoseSharedConnectionIsFull(linkTo(appServer.sock))
      const machine = 'codex-tab-screen-left-box'
      const tui = await openTabAndSayHello(machine)
      const line = await theLineOnTheSecondConnection()
      await vi.waitFor(() => expect(appServer.got).toHaveLength(1), { timeout: 5000 })
      tui.terminate()
      await line.closed
      expect(nextBackgroundCommandUses(machine)).toBe('%C-spill')
    })

    // CODEX§34
    it("a remote Codex tab's line still connecting when the Codex screen leaves stays the tab's line, and breaking later on its own moves the machine back", async () => {
      const breakNow = path.join(world.home, 'link-breaks-now')
      sshWhoseSharedConnectionIsFull(linkThatStaysConnectingUntilItBreaks(breakNow))
      const machine = 'codex-tab-screen-left-early-box'
      const said = vi.spyOn(console, 'error')
      const tui = await openTabAndSayHello(machine)
      const line = await theLineOnTheSecondConnection()
      tui.terminate()
      await vi.waitFor(() =>
        expect(said.mock.calls.some(([text]) => /Codex screen left/.test(String(text)))).toBe(true)
      )
      said.mockRestore()
      fs.writeFileSync(breakNow, '')
      await line.closed
      expect(nextBackgroundCommandUses(machine)).toBe('%C')
    })

    it('the line Koloft asks about Codex sessions on, dropped by Koloft for a frame Codex never sends while its ssh is still up, leaves the machine there', async () => {
      sshWhoseSharedConnectionIsFull(LINK_THAT_SENDS_A_FRAME_CODEX_NEVER_SENDS_AND_STAYS_UP)
      const machine = 'codex-side-line-bad-frame-box'
      await (
        await askUntilALineRidesTheSecondConnection(machine)
      ).closed
      expect(nextBackgroundCommandUses(machine)).toBe('%C-spill')
    })
  })
})
