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
  EVERY_AGENT,
  theSessionsOfTheApp,
  SENT_ONCE_THROUGH_ALL_FOUR_STEPS,
  useSignalWorld
} from './helpers/sessionsSignal'

useSignalWorld()

describe('a tab ends its turn while its background work still runs, so its status stays working', () => {
  it.each(EVERY_AGENT)(
    '%s: the session list is sent again within the throttle, and once',
    async (_name, agent) => {
      const app = await theSessionsOfTheApp()
      app.startsATurn(agent)
      app.hasBackgroundWorkRunning(agent)
      const seen = await app.during(() => app.endsItsTurn(agent))
      expect(app.statusOf(agent)).toBe('working')
      expect(app.runtime.turnOver(app.tabOf[agent])).toBe(true)
      expect(seen).toEqual(SENT_ONCE_THROUGH_ALL_FOUR_STEPS)
    }
  )
})

describe("every agent's signal goes through the same function", () => {
  it.each(EVERY_AGENT)(
    '%s: a turn that starts runs the four steps once, in this order: the books, the send of the session list, the workspace manager, the answerable sync',
    async (_name, agent) => {
      const app = await theSessionsOfTheApp()
      await app.during(() => app.startsATurn(agent))
      expect(app.statusOf(agent)).toBe('working')
      expect(app.stepsInOrder()).toEqual(['books', 'list', 'manager', 'answerable'])
    }
  )

  it.each(EVERY_AGENT)(
    '%s: a turn that ends, with its status changing to waiting, sends the session list once',
    async (_name, agent) => {
      const app = await theSessionsOfTheApp()
      app.startsATurn(agent)
      const seen = await app.during(() => app.endsItsTurn(agent))
      expect(app.statusOf(agent)).toBe('waiting')
      expect(seen).toEqual(SENT_ONCE_THROUGH_ALL_FOUR_STEPS)
    }
  )
})
