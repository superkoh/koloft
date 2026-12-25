import { vi } from 'vitest'
import type { AgentCli } from '../../../src/agents/kit/main/ownCopy'

type CliRuntimeModule = typeof import('../../../src/main/cliRuntime')

export const mocks = { runtime: vi.fn() }

const bareLogin = (): NodeJS.ProcessEnv => ({ HOME: process.env.HOME, PATH: '/usr/bin:/bin' })

export const everyCliIsAStandIn = (
  real: CliRuntimeModule,
  login: () => NodeJS.ProcessEnv = bareLogin
): CliRuntimeModule => ({
  ...real,
  standInOf: () => 'a stand-in CLI turns the download off',
  resolveCliRuntime: async (spec) => ({
    binary: `/fixture/${spec.command}`,
    env: spec.environment(login()),
    version: '999.0.0',
    verified: true,
    isKoloftsCopy: false
  })
})

export const cliThatNeedsNoUpdate = (find: AgentCli['find']): AgentCli => ({
  product: 'Stand-in CLI',
  minVersion: '0.0.0',
  howToUpdate: 'Run "stand-in update"',
  updatingNow: 'Updating the stand-in…',
  find,
  updateIsDue: () => false,
  update: async () => false,
  runsAnotherThanWanted: () => false,
  isNewerThanTested: () => false,
  takenBack: () => false,
  noteUsed: async () => {},
  removeCopiesNobodyUses: async () => {}
})
