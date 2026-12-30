import type { ConnectorDefinition } from '@core/connector'
import type { PluginStart } from '@core/pluginStart'
import { plugin } from '../plugin'
import { CHANNELS } from '../shared/ipc'
import type { GmailInboxSettings } from '../shared/settings'
import { gmailConnector } from './connector'
import { gmailFeed } from './inbox/feed'
import { GMAIL_SERVERS, type GmailServers } from './mailbox'

const LOOK_WITHIN_MS = 5 * 60_000

export interface GmailStartDeps {
  inboxSettings(): GmailInboxSettings
}

function serversToUse(): GmailServers {
  const standIns =
    process.env.KOLOFT_TEST_BACKGROUND === '1' && process.env.KOLOFT_TEST_GMAIL_SERVERS
  return standIns ? (JSON.parse(standIns) as GmailServers) : GMAIL_SERVERS
}

export const start: PluginStart<GmailStartDeps, { connector: ConnectorDefinition }> = (
  { ipc },
  { inboxSettings }
) => {
  const servers = serversToUse()
  const hideAllMail = new Set<string>()
  ipc.handle(CHANNELS.allMailHidden, () => [...hideAllMail])
  return {
    connector: {
      ...gmailConnector(servers),
      inboxFeed: gmailFeed({
        servers,
        settings: inboxSettings,
        allMailIsHidden: (accountId, isHidden) => {
          if (hideAllMail.has(accountId) === isHidden) return
          if (isHidden) hideAllMail.add(accountId)
          else hideAllMail.delete(accountId)
          ipc.push(CHANNELS.allMailHidden, [...hideAllMail])
        }
      }),
      inboxRules: {
        isTurnedOn: (accountId) => inboxSettings().accounts.some(({ id }) => id === accountId),
        settingKeys: plugin.settings?.keys ?? [],
        lookWithinMs: LOOK_WITHIN_MS
      }
    }
  }
}
