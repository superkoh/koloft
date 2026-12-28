import type { BackgroundItem } from '@shared/types'
import { KeptBySession } from '../../../main/keptBySession'
import { agent } from '../agent'
import type { ClaudeSessionInfo } from './claudeSessionInfo'

export type ItemAtRest = Pick<BackgroundItem, 'id' | 'kind'>

export class WorkAtRest extends KeptBySession<ItemAtRest[]> {
  constructor(file: string) {
    super(file, (raw) => (Array.isArray(raw) ? raw : undefined))
  }

  note(sessions: Pick<ClaudeSessionInfo, 'sessionId' | 'alive' | 'background'>[]): void {
    this.keep(
      sessions.flatMap(({ sessionId, alive, background = [] }) => {
        if (!alive) return []
        const atRest = background.flatMap(({ id, kind }) =>
          kind === 'server' || kind === 'waiter' ? [{ id, kind }] : []
        )
        return [{ backendId: agent.id, sessionId, value: atRest.length ? atRest : undefined }]
      })
    )
  }
}
