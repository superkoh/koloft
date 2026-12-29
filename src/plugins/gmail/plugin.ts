import { connectedFact } from '@core/connector/types'
import { PLUGIN_FORMAT_VERSION, type PluginManifest } from '@core/plugin'
import { textWhenConnected } from './prompts/text'

const ID = 'gmail'

export const plugin: PluginManifest = {
  formatVersion: PLUGIN_FORMAT_VERSION,
  id: ID,
  name: 'Gmail',
  does: 'Lets agents search and read your mail, and save attachments.',
  mandatory: false,
  needs: [],
  kind: 'connector',
  commands: [{ verb: 'gmail', waitsForOwner: true }],
  text: textWhenConnected(connectedFact(ID))
}
