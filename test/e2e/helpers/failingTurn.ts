import fs from 'fs'
import path from 'path'
import type { BackendId } from '../../../src/shared/types'

const A_LOCAL_FAILING_TURN_SHOWS_WORKING_MS = 3_000
const A_REMOTE_FAILING_TURN_OUTLASTS_A_ROW_PULL_MS = 12_000
const AGY_SPEAK_THEN_FAIL_WAITS_ITS_DELAY_TIMES = 2

export const FAILING_TURN: Record<
  BackendId,
  { line: string; reason: string; holdFile: string; holdWaitedTimes: number }
> = {
  claude: {
    line: '/rate-limited',
    reason: 'API Error: Request rejected (429)',
    holdFile: 'fake-claude-busy-ms',
    holdWaitedTimes: 1
  },
  codex: {
    line: '/stream-drops',
    reason:
      'stream disconnected before completion: Transport error: network error: error decoding response body',
    holdFile: 'fake-codex-busy-ms',
    holdWaitedTimes: 1
  },
  agy: {
    line: '/speak-then-fail',
    reason: 'Error 500',
    holdFile: 'fake-agy-delay',
    holdWaitedTimes: AGY_SPEAK_THEN_FAIL_WAITS_ITS_DELAY_TIMES
  }
}

export function holdTheFailingTurn(backend: BackendId, agentHome: string, remote: boolean): void {
  const { holdFile, holdWaitedTimes } = FAILING_TURN[backend]
  const held = remote
    ? A_REMOTE_FAILING_TURN_OUTLASTS_A_ROW_PULL_MS
    : A_LOCAL_FAILING_TURN_SHOWS_WORKING_MS
  fs.writeFileSync(path.join(agentHome, holdFile), String(held / holdWaitedTimes))
}

export const literally = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
