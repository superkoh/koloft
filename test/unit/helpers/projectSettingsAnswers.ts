import type { CodexSessionDeps } from '../../../src/agents/codex/main/codexSessions'

export const THE_OWNER_AGREED_TO_EVERY_PROJECT: Pick<
  CodexSessionDeps,
  'projectSettings' | 'standingTextOf'
> = {
  projectSettings: { agreedTo: () => 'yes', ask: () => {} },
  standingTextOf: async () => undefined
}
