import fs from 'fs'
import path from 'path'
import type { E2EEnv } from './env'

const ROLLOUT_THREAD_ID = /-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/

export function codexRolloutText(env: E2EEnv, sessionId: string): string {
  const root = path.join(env.home, '.codex', 'sessions')
  const rollout = fs
    .readdirSync(root, { recursive: true, encoding: 'utf8' })
    .find((f) => sessionId.endsWith(ROLLOUT_THREAD_ID.exec(f)?.[1] ?? '-'))
  return rollout ? fs.readFileSync(path.join(root, rollout), 'utf8') : ''
}

interface TurnContext {
  approval_policy?: unknown
  approvals_reviewer?: unknown
  sandbox_policy?: { type?: unknown }
}

const lastTurnIn = (rollout: string): TurnContext | undefined =>
  rollout
    .split('\n')
    .filter((line) => line.includes('"turn_context"'))
    .map((line) => JSON.parse(line) as { payload: TurnContext })
    .at(-1)?.payload

// CODEX§11
export function lastTurnPermissionsIn(rollout: string): Record<string, unknown> {
  const turn = lastTurnIn(rollout)
  return { approval: turn?.approval_policy, sandbox: turn?.sandbox_policy?.type }
}

// CODEX§11
export const whoApprovedInTheLastTurnIn = (rollout: string): unknown =>
  lastTurnIn(rollout)?.approvals_reviewer

// CODEX§11
export const everyApproverIn = (rollout: string): string[] => [
  ...new Set([...rollout.matchAll(/"approvals_reviewer":"(\w+)"/g)].map(([, who]) => who))
]

export function lastCodexTurnPermissions(env: E2EEnv, sessionId: string): Record<string, unknown> {
  return lastTurnPermissionsIn(codexRolloutText(env, sessionId))
}
