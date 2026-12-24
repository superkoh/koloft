import { describe, it, expect, vi } from 'vitest'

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
  SECOND_SESSION,
  STORED,
  keyOf,
  theSessionsOfTheApp,
  useSignalWorld
} from './helpers/sessionsSignal'

useSignalWorld()

describe('a session kept in the sidebar whose tab is closed and opened again', () => {
  it.each(STORED)(
    "%s: in the butler's folder each rescans once, so its row stops saying it runs after the close and says so again after the reopening",
    async (_name, agent) => {
      const app = await theSessionsOfTheApp()
      const tab = await app.aBoundTab(agent, SECOND_SESSION, app.butlers)
      const key = keyOf[agent](SECOND_SESSION)
      await app.quiet()
      expect(app.rowOf(app.butlers, key)?.running).toBe(true)

      const closing = await app.during(() => app.sessionsOf[agent].stop(tab))
      expect(closing.rescan).toBe(1)
      expect(app.rowOf(app.butlers, key)?.running).toBe(false)

      const reopening = await app.during(() =>
        app.sessionsOf[agent].resume({ sessionId: key, cwd: app.butlers })
      )
      expect(reopening.rescan).toBe(1)
      expect(app.rowOf(app.butlers, key)?.running).toBe(true)
    }
  )

  it.each(STORED)('%s: in a folder that is not pinned each rescans once', async (_name, agent) => {
    const app = await theSessionsOfTheApp()
    const tab = await app.aBoundTab(agent, SECOND_SESSION, app.notPinned)
    const key = keyOf[agent](SECOND_SESSION)
    const closing = await app.during(() => app.sessionsOf[agent].stop(tab))
    expect(closing.rescan).toBe(1)
    const reopening = await app.during(() =>
      app.sessionsOf[agent].resume({ sessionId: key, cwd: app.notPinned })
    )
    expect(reopening.rescan).toBe(1)
  })
})
