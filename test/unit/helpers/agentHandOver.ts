import type { SessionBackends } from '../../../src/core/agent/sessionBackends'
import { agyBackend } from '../../../src/agents/agy/main/backend'
import type { AgySessions } from '../../../src/agents/agy/main/agySessions'
import { ClaudeBackend } from '../../../src/agents/claude/main/backend'
import { codexBackend } from '../../../src/agents/codex/main/backend'
import type { CodexSessions } from '../../../src/agents/codex/main/codexSessions'
import type { ResumeProbes } from '../../../src/main/resumePlan'

const NO_SESSION_IS_RESUMED = {} as ResumeProbes
const NO_SESSION_YET = { worktrees: {} }

const HANDS_OVER = {
  claude: ClaudeBackend.prototype,
  codex: codexBackend(
    NO_SESSION_YET as unknown as CodexSessions,
    NO_SESSION_IS_RESUMED,
    () => NO_SESSION_IS_RESUMED,
    async () => {},
    async () => undefined,
    () => false
  ),
  agy: agyBackend(
    NO_SESSION_YET as unknown as AgySessions,
    NO_SESSION_IS_RESUMED,
    () => NO_SESSION_IS_RESUMED,
    () => false
  )
}

export const everyAgentsHandOver: SessionBackends['handOverLaunch'] = (backend, handOver, task) =>
  HANDS_OVER[backend].handOverLaunch(handOver, task)
