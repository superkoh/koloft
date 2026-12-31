import { connectedFact } from '@core/connector/types'
import { PLUGIN_FORMAT_VERSION, type PluginManifest } from '@core/plugin'
import { textWhenConnected } from './prompts/text'
import { CHANNELS } from './shared/ipc'

const ID = 'gmail'

export const plugin: PluginManifest = {
  formatVersion: PLUGIN_FORMAT_VERSION,
  id: ID,
  name: 'Gmail',
  does: 'Lets agents read your mail, and change or send mail after you allow it.',
  mandatory: false,
  needs: [],
  kind: 'connector',
  commands: [{ verb: 'gmail', waitsForOwner: true }],
  settings: { keys: ['gmailInbox'] },
  text: textWhenConnected(connectedFact(ID)),
  channels: Object.values(CHANNELS)
}
