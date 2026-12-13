import fs from 'fs'
import path from 'path'
import type { BackendId } from '../../../src/shared/types'

const A_LOCAL_FAILING_TURN_SHOWS_WORKING_MS = 3_000
const A_REMOTE_FAILING_TURN_OUTLASTS_A_ROW_PULL_MS = 12_000

export const FAILING_TURN: Record<BackendId, { line: string; reason: string; holdFile: string }> = {
  claude: {
    line: '/rate-limited',
    reason: 'API Error: Request rejected (429)',
    holdFile: 'fake-claude-busy-ms'
  },
  codex: {
    line: '/stream-drops',
    reason:
      'stream disconnected before completion: Transport error: network error: error decoding response body',
    holdFile: 'fake-codex-busy-ms'
  },
  agy: {
    line: '/speak-then-fail',
    reason: 'Error 500',
    holdFile: 'fake-agy-delay'
  }
}

export function holdTheFailingTurn(backend: BackendId, agentHome: string, remote: boolean): void {
  fs.writeFileSync(
    path.join(agentHome, FAILING_TURN[backend].holdFile),
    String(
      remote ? A_REMOTE_FAILING_TURN_OUTLASTS_A_ROW_PULL_MS : A_LOCAL_FAILING_TURN_SHOWS_WORKING_MS
    )
  )
}

export const literally = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
