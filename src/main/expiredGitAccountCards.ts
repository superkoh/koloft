import type { GitAccountView } from '@shared/types'
import { gitPlatformName } from '@shared/gitAccountOps'
import {
  expiredAccountCard,
  type ConnectorInboxHandle,
  type ConnectorInboxService
} from './connectors'

const SOURCE = { id: 'git-accounts', name: 'Git accounts' }

function cardKey(a: GitAccountView): string {
  return `${a.id}:${a.expiredAt}`
}

export class ExpiredGitAccountCards {
  private readonly cards: ConnectorInboxHandle
  private followedKeys: string | undefined

  constructor(inbox: ConnectorInboxService) {
    this.cards = inbox.register(SOURCE)
  }

  follow(accounts: GitAccountView[]): void {
    const onThisMac = accounts.filter((a) => !a.machine)
    const expired = onThisMac.filter((a) => a.status === 'expired')
    const keys = expired.map(cardKey)
    const joined = keys.join('\n')
    if (joined === this.followedKeys) return
    this.followedKeys = joined
    for (const { key } of this.cards.list({ state: 'needs-you' })) {
      if (keys.includes(key)) continue
      const kept = onThisMac.some((a) => key.startsWith(`${a.id}:`))
      this.cards.withdraw(key, kept ? 'Reconnected' : 'Account removed')
    }
    for (const a of expired)
      this.cards.post({
        ...expiredAccountCard(cardKey(a), gitPlatformName(a.platform), a.login),
        where: { host: a.host }
      })
    this.cards.markSynced()
  }
}
