import type { Page } from '@playwright/test'
import type { BackendId } from '../../../src/shared/types'
import { expect } from './app'
import { agySessionCalls, installAgentFor, installCodex, type E2EEnv } from './env'
import { codexCalls, startCodex } from './codex'
import { startAgyInWsAAndEndItsFirstTurn } from './localAgents'
import { newSessionInWith, readCalls, startSessionIn, wsRows } from './p1'
import {
  OTHER_AGENTS_ON_THE_MACHINE,
  REMOTE_WS_NAME,
  installCodexOnFakeRemote,
  machineAgyCalls
} from './remote'

export const A_REMOTE_ROW_STATE_ARRIVES_MS = 60_000

const remoteAgy = OTHER_AGENTS_ON_THE_MACHINE.find((a) => a.label === 'Antigravity')!

export interface SessionKind {
  name: string
  backend: BackendId
  remote: boolean
  ws: string
  install: (env: E2EEnv) => void
  start: (page: Page, env: E2EEnv) => Promise<void>
  launches: (env: E2EEnv) => { pid: number; cwd: string; argv: string[] }[]
}

export const EVERY_KIND_OF_TAB: SessionKind[] = [
  {
    name: 'local Claude Code',
    backend: 'claude',
    remote: false,
    ws: 'ws-a',
    install: () => {},
    start: async (page) => {
      await startSessionIn(page, 'ws-a')
      await expect(wsRows(page, 'ws-a').first()).toHaveClass(/st-waiting/, { timeout: 30_000 })
    },
    launches: readCalls
  },
  {
    name: 'local Codex',
    backend: 'codex',
    remote: false,
    ws: 'ws-a',
    install: (env) => installCodex(env),
    start: async (page, env) => {
      await startCodex(page, env)
    },
    launches: codexCalls
  },
  {
    name: 'local Antigravity',
    backend: 'agy',
    remote: false,
    ws: 'ws-a',
    install: (env) => installAgentFor(env, 'Antigravity', env.workspaces.a),
    start: async (page) => {
      await startAgyInWsAAndEndItsFirstTurn(page)
    },
    launches: agySessionCalls
  },
  {
    name: 'remote Claude Code',
    backend: 'claude',
    remote: true,
    ws: REMOTE_WS_NAME,
    install: () => {},
    start: async (page) => {
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      await expect(wsRows(page, REMOTE_WS_NAME).first()).toHaveClass(/st-waiting|st-idle/, {
        timeout: A_REMOTE_ROW_STATE_ARRIVES_MS
      })
    },
    launches: readCalls
  },
  {
    name: 'remote Codex',
    backend: 'codex',
    remote: true,
    ws: REMOTE_WS_NAME,
    install: installCodexOnFakeRemote,
    start: async (page) => {
      await newSessionInWith(page, REMOTE_WS_NAME, 'Codex')
      await expect(wsRows(page, REMOTE_WS_NAME).first()).toHaveClass(/st-waiting/, {
        timeout: A_REMOTE_ROW_STATE_ARRIVES_MS
      })
    },
    launches: codexCalls
  },
  {
    name: 'remote Antigravity',
    backend: 'agy',
    remote: true,
    ws: REMOTE_WS_NAME,
    install: remoteAgy.install,
    start: async (page) => {
      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      await remoteAgy.bound!(page)
    },
    launches: machineAgyCalls
  }
]

export async function aliveSessions(page: Page) {
  return (await page.evaluate(() => window.api.sessions.list())).filter((s) => s.alive)
}
