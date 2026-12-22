import { isAccountKind, type AccountKind, type SessionInfo } from '@shared/types'
import { nonEmptyString, record } from '@core/unknownValue'
import { KeptBySession } from './keptBySession'

type Ran = Pick<SessionInfo, 'backendId' | 'sessionId'> & Partial<SessionInfo>

export type RanOn = { name: string; kind?: AccountKind }

function ranOn(raw: unknown): RanOn | undefined {
  const { name, kind } = typeof raw === 'string' ? { name: raw, kind: undefined } : record(raw)
  const known = nonEmptyString(name)
  return known ? { name: known, ...(isAccountKind(kind) && { kind }) } : undefined
}

export class SessionAccounts extends KeptBySession<RanOn> {
  constructor(file: string) {
    super(file, ranOn)
  }

  note(sessions: Ran[]): void {
    this.keep(
      sessions.flatMap(({ backendId, sessionId, account, pickedAccount, pickedAccountKind }) => {
        const before = this.of(backendId, sessionId)
        const picked = pickedAccount && { name: pickedAccount, kind: pickedAccountKind }
        const value = ranOn(picked || (before?.name === account ? before : account))
        return value ? [{ backendId, sessionId, value }] : []
      })
    )
  }
}
