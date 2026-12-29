import type { BackgroundItem } from '@shared/types'
import { KeptBySession } from '../../../main/keptBySession'
import { agent } from '../agent'

export type ItemAtRest = Pick<BackgroundItem, 'id' | 'kind'>

export class WorkAtRest extends KeptBySession<ItemAtRest[]> {
  constructor(file: string) {
    super(file, (raw) => (Array.isArray(raw) ? raw : undefined))
  }

  note(sessions: { sessionId: string; atRest: ItemAtRest[] }[]): void {
    this.keep(
      sessions.map(({ sessionId, atRest }) => ({
        backendId: agent.id,
        sessionId,
        value: atRest.length ? atRest : undefined
      }))
    )
  }
}
