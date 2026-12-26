import type { GitAccountView } from '@shared/types'
import { gitPlatformName } from '@shared/gitAccountOps'
import {
  expiredAccountCard,
  type ConnectorInboxHandle,
  type ConnectorInboxService
} from './connectors'
import { accountKey } from './gitAccountChecks'

const SOURCE = { id: 'git-accounts', name: 'Git accounts' }

function keyStart(a: GitAccountView): string {
  return `${accountKey(a.id, a.machine)}:`
}

function cardKey(a: GitAccountView): string {
  return `${keyStart(a)}${a.expiredAt}`
}

export class ExpiredGitAccountCards {
  private readonly cards: ConnectorInboxHandle
  private followedKeys: string | undefined

  constructor(inbox: ConnectorInboxService) {
    this.cards = inbox.register(SOURCE)
  }

  follow(accounts: GitAccountView[], machinesWithAWorkspace: string[]): void {
    const isHere = (a: GitAccountView): boolean =>
      !a.machine || machinesWithAWorkspace.includes(a.machine)
    const allExpired = accounts.filter((a) => a.status === 'expired')
    const expired = allExpired.filter(isHere)
    const keys = expired.map(cardKey)
    const joined = keys.join('\n')
    if (joined === this.followedKeys) return
    this.followedKeys = joined
    for (const { key } of this.cards.list({ state: 'needs-you' })) {
      if (keys.includes(key)) continue
      const kept = accounts.find((a) => key.startsWith(keyStart(a)))
      if (kept && !isHere(kept)) this.cards.remove(key)
      else this.cards.withdraw(key, kept ? 'Reconnected' : 'Account removed')
    }
    for (const a of expired)
      this.cards.post({
        ...expiredAccountCard(cardKey(a), gitPlatformName(a.platform), a.login, a.machine),
        where: { host: a.host }
      })
    if (expired.length === allExpired.length) this.cards.markSynced()
  }
}
