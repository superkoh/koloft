import type { ConnectorDefinition } from '@core/connector'
import type { PluginStart } from '@core/pluginStart'
import { gmailConnector } from './connector'
import { GMAIL_SERVERS, type GmailServers } from './mailbox'

function serversToUse(): GmailServers {
  const standIns =
    process.env.KOLOFT_TEST_BACKGROUND === '1' && process.env.KOLOFT_TEST_GMAIL_SERVERS
  return standIns ? (JSON.parse(standIns) as GmailServers) : GMAIL_SERVERS
}

export const start: PluginStart<object, { connector: ConnectorDefinition }> = () => ({
  connector: gmailConnector(serversToUse())
})
