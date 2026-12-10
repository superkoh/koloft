import type { Page } from '@playwright/test'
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
  id: 'claude' | 'codex' | 'agy'
  install: (env: E2EEnv) => void
  start: (page: Page, env: E2EEnv) => Promise<string>
  typed?: (command: string) => string
}

const startedThroughTheMenu =
  (backend: 'claude' | 'codex') =>
  async (page: Page, env: E2EEnv): Promise<string> => {
    await startLocalSession(page, env, backend)
    return (await wsRows(page, 'ws-a').getAttribute('data-tab-id'))!
  }

export const LOCAL_AGENTS_RUNNING_A_SHELL_LINE: LocalAgent[] = [
  { id: 'claude', install: () => {}, start: startedThroughTheMenu('claude') },
  { id: 'codex', install: (env) => installCodex(env), start: startedThroughTheMenu('codex') },
  {
    id: 'agy',
    install: (env) => {
      installAgy(env)
      trustInAgy(env, env.workspaces.a)
    },
    start: async (page) => {
      await newSessionInWith(page, 'ws-a', 'Antigravity')
      await agyReady(page)
      await runIn(page, centerTerm(page), 'warm up')
      return (await agyConversationOnceFirstTurnEnded(page)).tabId
    },
    typed: (command) => `/bash ${command}; ${PRINTS_SH_EXIT_THOUGH_THE_TYPED_LINE_DOES_NOT_READ_SO}`
  }
]
