import type { Page } from '@playwright/test'
import type { BackendId } from '../../../src/shared/types'
import { SESSION_BACKENDS } from '../../../src/shared/sessionBackend'
import { installAgy, installCodex, trustInAgy, type E2EEnv } from './env'
import { startLocalSession } from './codex'
import {
  agyConversationOnceFirstTurnEnded,
  centerTerm,
  newSessionInWith,
  runIn,
  wsRows
} from './p1'
import { agyReady } from './remote'

const PRINTS_SH_EXIT_THOUGH_THE_TYPED_LINE_DOES_NOT_READ_SO = 'echo "sh exit"=$?'

export type LocalAgent = {
  id: BackendId
  install: (env: E2EEnv) => void
  start: (page: Page, env: E2EEnv) => Promise<string>
  typed?: (command: string) => string
}

const tabOfWsA = async (page: Page): Promise<string> =>
  (await wsRows(page, 'ws-a').getAttribute('data-tab-id'))!

export async function startAgyInWsAAndEndItsFirstTurn(page: Page): Promise<string> {
  await newSessionInWith(page, 'ws-a', 'Antigravity')
  await agyReady(page)
  await runIn(page, centerTerm(page), 'warm up')
  return (await agyConversationOnceFirstTurnEnded(page, await tabOfWsA(page))).tabId
}

const startedThroughTheMenu =
  (backend: 'claude' | 'codex') =>
  async (page: Page, env: E2EEnv): Promise<string> => {
    await startLocalSession(page, env, backend)
    return tabOfWsA(page)
  }

const EACH_AGENT: Record<BackendId, Omit<LocalAgent, 'id'>> = {
  claude: { install: () => {}, start: startedThroughTheMenu('claude') },
  codex: { install: (env) => installCodex(env), start: startedThroughTheMenu('codex') },
  agy: {
    install: (env) => {
      installAgy(env)
      trustInAgy(env, env.workspaces.a)
    },
    start: startAgyInWsAAndEndItsFirstTurn,
    typed: (command) => `/bash ${command}; ${PRINTS_SH_EXIT_THOUGH_THE_TYPED_LINE_DOES_NOT_READ_SO}`
  }
}

export const LOCAL_AGENTS_RUNNING_A_SHELL_LINE: LocalAgent[] = SESSION_BACKENDS.map((id) => ({
  id,
  ...EACH_AGENT[id]
}))
