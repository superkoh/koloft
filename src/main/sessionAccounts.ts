import type { AccountKind, SessionInfo } from '@shared/types'
import { KeptBySession } from './keptBySession'

type Ran = Pick<SessionInfo, 'backendId' | 'sessionId'> & Partial<SessionInfo>

export type RanOn = { name: string; kind?: AccountKind }

const savedRanOn = (raw: unknown): RanOn =>
  typeof raw === 'string' ? { name: raw } : (raw as RanOn)

export class SessionAccounts extends KeptBySession<RanOn> {
  constructor(file: string) {
    super(file, savedRanOn)
  }

  note(sessions: Ran[]): void {
    this.keep(
      sessions.flatMap(({ backendId, sessionId, account, pickedAccount, pickedAccountKind }) => {
        const name = pickedAccount ?? account
        return name ? [{ backendId, sessionId, value: { name, kind: pickedAccountKind } }] : []
      })
    )
  }
}
