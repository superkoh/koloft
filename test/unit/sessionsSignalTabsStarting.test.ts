import { describe, it, expect, vi } from 'vitest'
import { EMIT_THROTTLE_MS } from '../../src/agents/kit/main/storedSessions'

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
  CHANGES_WHILE_A_TAB_STARTS,
  A_SEND_IS_OVER_AFTER_MS,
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
    '%s: the four steps run once, and with its rows as they were nothing rescans',
    async (_name, agent) => {
      const app = await theSessionsOfTheApp()
      const seen = await app.during(() => app.changesWithNoTurnEdge(agent))
      expect(seen).toEqual(SENT_ONCE_THROUGH_ALL_FOUR_STEPS)
    }
  )

  it.each(STORED)(
    '%s: a tab of the other agent that is still starting in a pinned workspace makes it rescan nothing',
    async (_name, agent, other) => {
      const app = await theSessionsOfTheApp()
      await app.sessionsOf[other].launch({ kind: other, cwd: world.repo })
      const seen = await app.during(() => app.changesWithNoTurnEdge(agent))
      expect(seen).toEqual(SENT_ONCE_THROUGH_ALL_FOUR_STEPS)
    }
  )

  it.each(STORED)(
    '%s: a tab of its own that is still starting in a pinned workspace makes each of its changes rescan nothing, and that tab binding rescans once',
    async (_name, agent) => {
      const app = await theSessionsOfTheApp()
      const { id } = await app.sessionsOf[agent].launch({ kind: agent, cwd: world.repo })
      await app.quiet()
      expect(app.rowOf(world.repo, id)?.pending).toBe(true)
      const changes = await app.during(async () => {
        for (let i = 0; i < CHANGES_WHILE_A_TAB_STARTS; i++) {
          app.changesWithNoTurnEdge(agent)
          await new Promise((resolve) =>
            setTimeout(resolve, EMIT_THROTTLE_MS + A_SEND_IS_OVER_AFTER_MS)
          )
        }
      })
      expect(changes.list).toBe(CHANGES_WHILE_A_TAB_STARTS)
      expect(changes.rescan).toBeUndefined()
      const binding = await app.during(() => app.binds(agent, id, SECOND_SESSION, world.repo))
      expect(binding.rescan).toBe(1)
      expect(app.rowOf(world.repo, id)).toBeUndefined()
      expect(app.rowOf(world.repo, keyOf[agent](SECOND_SESSION))?.running).toBe(true)
    }
  )
})
