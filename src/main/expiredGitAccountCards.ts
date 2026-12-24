import type { GitAccountView } from '@shared/types'
import { gitPlatformName } from '@shared/gitAccountOps'
import type { ConnectorInboxHandle, ConnectorInboxService } from './connectors'

const SOURCE = { id: 'git-accounts', name: 'Git accounts' }

type ExpiredAccount = GitAccountView & { expiredAt: number }

function expiredOnThisMac(a: GitAccountView): a is ExpiredAccount {
  return !a.machine && a.status === 'expired' && a.expiredAt !== undefined
}

function cardKey(a: ExpiredAccount): string {
  return `${a.id}:${a.expiredAt}`
}

function accountIdIn(key: string): string {
  return key.slice(0, key.lastIndexOf(':'))
}

export class ExpiredGitAccountCards {
  private readonly cards: ConnectorInboxHandle
  private followed: string | undefined

  constructor(inbox: ConnectorInboxService) {
    this.cards = inbox.register(SOURCE)
  }

  follow(accounts: GitAccountView[]): void {
    const expired = accounts.filter(expiredOnThisMac)
    const keys = expired.map(cardKey)
    const now = keys.join('\n')
    if (now === this.followed) return
    this.followed = now
    for (const { key } of this.cards.list({ state: 'needs-you' })) {
      if (keys.includes(key)) continue
      const kept = accounts.some((a) => !a.machine && a.id === accountIdIn(key))
      this.cards.withdraw(key, kept ? 'Reconnected' : 'Account removed')
    }
    for (const a of expired) this.post(a)
    this.cards.markSynced()
  }

  private post(a: ExpiredAccount): void {
    this.cards.post({
      key: cardKey(a),
      level: 'high',
      title: `${gitPlatformName(a.platform)} account expired: ${a.login}`,
      where: { host: a.host },
      blocks: [
        {
          type: 'text',
          text: 'Reconnect this account in Settings ▸ Connectors to resume access.'
        }
      ],
      actions: [],
      links: [{ label: 'Open Connectors', to: { type: 'settings', pane: 'connectors' } }]
    })
  }
}
