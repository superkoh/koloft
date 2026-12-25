import type { OwnPick, SessionInfo } from '@shared/types'
import { cleanOwnPick } from '@shared/sessionPicks'
import { KeptBySession } from './keptBySession'

type Picked = Pick<SessionInfo, 'backendId' | 'sessionId' | 'ownPick' | 'alive'>

export class SessionOwnPicks extends KeptBySession<OwnPick> {
  constructor(file: string) {
    super(file, cleanOwnPick)
  }

  note(sessions: Picked[]): void {
    const running = new Set(sessions.flatMap((s) => (s.alive ? [s.sessionId] : [])))
    this.keep(
      sessions.flatMap(({ backendId, sessionId, ownPick, alive }) =>
        ownPick && (alive || !running.has(sessionId))
          ? [{ backendId, sessionId, value: cleanOwnPick(ownPick) }]
          : []
      )
    )
  }
}
