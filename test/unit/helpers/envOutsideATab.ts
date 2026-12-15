import { misleadsWhatStartsInsideAnAgentsSession } from '../../../src/core/agent/registry'
import { BROWSER_TAB_ENV } from '../../../src/shared/browserTabEnv'

const BROWSER_OF_THE_TAB: readonly string[] = BROWSER_TAB_ENV

const OF_THE_TAB_THE_TESTS_RUN_IN = (key: string): boolean =>
  key.startsWith('KOLOFT_') ||
  key.startsWith('TMUX') ||
  key === 'ANT_ACCOUNT' ||
  key === 'TERM_SESSION_ID' ||
  BROWSER_OF_THE_TAB.includes(key) ||
  misleadsWhatStartsInsideAnAgentsSession(key)

export function envOutsideATab(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env))
    if (!OF_THE_TAB_THE_TESTS_RUN_IN(key)) env[key] = value
  return env
}
