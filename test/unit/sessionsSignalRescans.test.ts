import { describe, it, expect, vi } from 'vitest'
import fs from 'fs'
import path from 'path'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-sessions-signal-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

vi.mock('../../src/main/cliRuntime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/main/cliRuntime')>()),
  standInOf: () => 'a stand-in CLI turns the download off',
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
  const { CodexRpcThatListsNoHooks } = await import('./helpers/codexRpcStub')
  const { codexWires } = await import('./helpers/codexWires')
  return {
    ...real,
    createCodexTransport: async (
      options: (typeof codexWires)[number] & {
        upstream?: (frame: () => void, failure: () => void) => { stop(): Promise<void> }
      }
    ) => {
      codexWires.push(options)
      const upstream = options.upstream?.(
        () => {},
        () => {}
      )
      return {
        url: 'unix:///test/rpc.sock',
        relayDir: '/test',
        kept: () => undefined,
        stop: async () => {
          await upstream?.stop()
        },
        request: async () => ({})
      }
    },
    CodexRpc: CodexRpcThatListsNoHooks
  }
})

import {
  FIRST_SESSION,
  SECOND_SESSION,
  SAVED_SESSION,
  STORED,
  keyOf,
  world,
  theSessionsOfTheApp,
  SENT_ONCE_THROUGH_ALL_FOUR_STEPS,
  useSignalWorld
} from './helpers/sessionsSignal'

useSignalWorld()

describe('a change of a Codex or Antigravity session that is no edge of a turn', () => {
  it.each(STORED)(
    '%s: after the folder of a session of the other agent was deleted, it rescans nothing; that row shows its folder as gone with the next rescan',
    async (_name, agent, other) => {
      const app = await theSessionsOfTheApp()
      const folder = path.join(world.repo, 'sub')
      fs.mkdirSync(folder)
      const key = keyOf[other](SAVED_SESSION)
      app.sessionsOf[other].store.upsertMember({
        id: SAVED_SESSION,
        key,
        workspacePath: world.repo,
        cwd: folder,
        title: 'Saved',
        createdAt: 1,
        updatedAt: Date.now()
      })
      await app.aRescanAskedForByAnythingElse()
      expect(app.rowOf(world.repo, key)?.invalidCwd).toBe(false)
      fs.rmSync(folder, { recursive: true })
      const seen = await app.during(() => app.changesWithNoTurnEdge(agent))
      expect(seen).toEqual(SENT_ONCE_THROUGH_ALL_FOUR_STEPS)
      expect(app.rowOf(world.repo, key)?.invalidCwd).toBe(false)
      await app.aRescanAskedForByAnythingElse()
      expect(app.rowOf(world.repo, key)?.invalidCwd).toBe(true)
    }
  )

  it.each(STORED)(
    '%s: after a Claude Code session moved to another folder, it stamps the rows again once, with no rescan',
    async (_name, agent) => {
      const app = await theSessionsOfTheApp()
      app.claudeSessionMoves(path.join(world.repo, 'moved'))
      const seen = await app.during(() => app.changesWithNoTurnEdge(agent))
      expect(seen).toEqual({ ...SENT_ONCE_THROUGH_ALL_FOUR_STEPS, rows: 1 })
    }
  )
})

describe('a title that changes', () => {
  it.each(STORED)(
    '%s: in a pinned workspace it rescans, and the row shows the new title',
    async (_name, agent) => {
      const app = await theSessionsOfTheApp()
      const seen = await app.during(() =>
        app.sessionsOf[agent].observe(app.tabOf[agent], { type: 'title', title: 'Renamed' })
      )
      expect(seen.rescan).toBe(1)
      expect(app.rowOf(world.repo, keyOf[agent](FIRST_SESSION))?.title).toBe('Renamed')
    }
  )

  it.each(STORED)(
    "%s: in the butler's folder, which is listed but not pinned, it rescans once and the row shows the new title",
    async (_name, agent) => {
      const app = await theSessionsOfTheApp()
      const tab = await app.aBoundTab(agent, SECOND_SESSION, app.butlers)
      const key = keyOf[agent](SECOND_SESSION)
      await app.quiet()
      expect(app.rowOf(app.butlers, key)?.running).toBe(true)
      const seen = await app.during(() =>
        app.sessionsOf[agent].observe(tab, { type: 'title', title: 'Renamed' })
      )
      expect(seen.rescan).toBe(1)
      expect(app.rowOf(app.butlers, key)?.title).toBe('Renamed')
    }
  )
})
