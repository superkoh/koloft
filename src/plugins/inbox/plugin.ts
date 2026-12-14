import { PLUGIN_FORMAT_VERSION, type PluginManifest } from '@core/plugin'
import { SESSION_BOUND } from '@core/moment'
import { CHANNELS } from './shared/ipc'

export const INBOX_ROW = 'inbox-row'
export const INBOX_PAGE = 'inbox-page'

export const plugin: PluginManifest = {
  formatVersion: PLUGIN_FORMAT_VERSION,
  id: 'inbox',
  name: 'Inbox',
  does: 'The cards page for things outside your sessions that need you.',
  mandatory: true,
  needs: [],
  channels: Object.values(CHANNELS),
  moments: {
    listens: [SESSION_BOUND.name]
  },
  ui: [
    { place: 'sidebar-head', id: INBOX_ROW },
    { place: 'centre-page', id: INBOX_PAGE }
  ]
}
