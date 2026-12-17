import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import { once } from 'events'
import WebSocket from 'ws'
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

let world: World
let sessions: CodexSessions
let tabsStarted: TabStarted[]
let machines: Map<string, SshHost>
let sshCalls: string
const savedPath = process.env.PATH

const sshWhoseSharedConnectionIsFullAndWhoseSecondOneAnswers = (): void => {
  const bin = path.join(world.home, 'bin')
  fs.mkdirSync(bin)
  fs.writeFileSync(
    path.join(bin, 'ssh'),
    [
      '#!/bin/sh',
      `printf '%s\\n' "$*" >> ${JSON.stringify(sshCalls)}`,
      'case "$*" in',
      '  *%C-spill*) exit 0;;',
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

beforeEach(() => {
  world = makeWorld()
  sshCalls = path.join(world.home, 'ssh-calls')
  machines = new Map()
  const pty = recordingPty(TAB)
  tabsStarted = pty.started
  sessions = codexSessionsIn(world, pty.pty, {
    ranOnTheMachine: [],
    run: () => ({ code: 0 }),
    realMachine: (name) => {
      if (!machines.has(name))
        machines.set(name, machineIn(world, name, { run: recordingSsh().run }))
      return machines.get(name)!
    }
  })
  sshWhoseSharedConnectionIsFullAndWhoseSecondOneAnswers()
})

afterEach(async () => {
  process.env.PATH = savedPath
  await sessions.stopAll()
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
    await vi.waitFor(() => expect(connectionsUsed()).toEqual(['%C']))
    await vi.waitFor(() => expect(nextBackgroundCommandUses(machine)).toBe('%C-spill'))
    await vi.waitFor(() => expect(connectionsUsed()).toEqual(['%C', '%C-spill']), {
      timeout: 5000
    })
    expect(nextBackgroundCommandUses(machine)).toBe('%C-spill')
    tui.terminate()
  })
})
