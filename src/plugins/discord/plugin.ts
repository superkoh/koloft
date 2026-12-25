import { PLUGIN_FORMAT_VERSION, type PluginManifest } from '@core/plugin'
import {
  ATTENTION_CHANGED,
  DIALOG_CLOSED,
  FILE_OPENED,
  MODEL_BUSY,
  SESSION_BOUND,
  SESSION_STARTED,
  STATE_CHANGED,
  TAB_EXITED,
  TOOL_DONE,
  TURN_ENDED,
  TURN_STARTED
} from '@core/moment'
import { TEXT } from './prompts/text'
import { TEXT as SKILL_TEXT } from './skill/text'
import { CHANNELS } from './shared/ipc'
import { DISCORD_HOOK_RULES } from './shared/hookRules'

export const DISCORD_BIND = 'discord-bind'
export const DISCORD_PAGE = 'discord'

export const plugin: PluginManifest = {
  formatVersion: PLUGIN_FORMAT_VERSION,
  id: 'discord',
  name: 'Discord',
  does: 'Talk to {{butler-name}} from your phone: the bot, rooms, copies on the phone, slash commands.',
  mandatory: false,
  needs: ['sessions', 'butler'],
  offUntilSetUp: 'discord',
  settings: { page: { label: 'Discord', words: ['机器人'] }, keys: ['discord'] },
  commands: [{ verb: 'discord' }],
  text: [...TEXT, ...SKILL_TEXT],
  slotsEachAgentFills: ['discord-setup-question-tool-note'],
  ui: [
    { place: 'dialog', id: DISCORD_BIND },
    { place: 'settings-page', id: DISCORD_PAGE }
  ],
  channels: Object.values(CHANNELS),
  hookMomentRules: DISCORD_HOOK_RULES,
  moments: {
    listens: [
      FILE_OPENED.name,
      SESSION_STARTED.name,
      TAB_EXITED.name,
      TURN_ENDED.name,
      TURN_STARTED.name,
      MODEL_BUSY.name,
      SESSION_BOUND.name,
      STATE_CHANGED.name,
      TOOL_DONE.name,
      DIALOG_CLOSED.name,
      ATTENTION_CHANGED.name
    ]
  }
}
