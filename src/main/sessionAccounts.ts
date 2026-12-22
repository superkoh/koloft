import type { SessionInfo } from '@shared/types'
import { KeptBySession } from './keptBySession'

type Ran = Pick<SessionInfo, 'backendId' | 'sessionId' | 'account' | 'pickedAccount'>

export class SessionAccounts extends KeptBySession<string> {
  constructor(file: string) {
    super(file, (raw) => (typeof raw === 'string' ? raw : undefined))
  }

  note(sessions: Ran[]): void {
    this.keep(
      sessions.flatMap(({ backendId, sessionId, account, pickedAccount }) => {
        const value = pickedAccount ?? account
        return value ? [{ backendId, sessionId, value }] : []
      })
    )
  }
}
