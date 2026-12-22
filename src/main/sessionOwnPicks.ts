import type { OwnPick, SessionInfo } from '@shared/types'
import { cleanOwnPick } from '@shared/sessionPicks'
import { KeptBySession } from './keptBySession'

type Picked = Pick<SessionInfo, 'backendId' | 'sessionId' | 'ownPick'>

export class SessionOwnPicks extends KeptBySession<OwnPick> {
  constructor(file: string) {
    super(file, cleanOwnPick)
  }

  note(sessions: Picked[]): void {
    this.keep(
      sessions.flatMap(({ backendId, sessionId, ownPick }) =>
        ownPick ? [{ backendId, sessionId, value: cleanOwnPick(ownPick) }] : []
      )
    )
  }
}
