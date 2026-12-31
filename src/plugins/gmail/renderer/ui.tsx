import { fill, type PluginUi } from '@core/ui'
import { INBOX_SETTINGS } from '@renderer/slots'
import { GmailInboxSettingsBlock } from './inboxSettings'

export const ui: PluginUi = { fills: [fill(INBOX_SETTINGS, GmailInboxSettingsBlock)] }
