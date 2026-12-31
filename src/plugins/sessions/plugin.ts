import { PLUGIN_FORMAT_VERSION, type PluginManifest } from '@core/plugin'
import {
  ATTENTION_CHANGED,
  DIALOG_CLOSED,
  MODEL_BUSY,
  QUESTION_ASKED,
  SESSION_BOUND,
  SESSION_STARTED,
  SESSION_STARTING,
  STATE_CHANGED,
  TAB_EXITED,
  TAB_FORGOTTEN,
  TAB_STOPPING,
  TAB_TORN_DOWN,
  TOOL_DONE,
  TURN_ENDED,
  TURN_OVER,
  TURN_STARTED
} from '@core/moment'
import { TEXT } from './prompts/text'
import { TEXT as SKILL_TEXT } from './skill/text'
import { ASSIST_JOBS } from './shared/assistJobs'
import { SESSIONS_HOOK_RULES } from './shared/hookRules'
import { CHANNELS } from './shared/ipc'

export const plugin: PluginManifest = {
  formatVersion: PLUGIN_FORMAT_VERSION,
  id: 'sessions',
  name: 'Sessions core',
  does: 'Sessions, messages between them, worktrees, handoffs, and how a session’s question reaches you.',
  mandatory: true,
  needs: ['inbox'],
  commands: [
    { verb: 'help' },
    { verb: 'session' },
    { verb: 'workspace' },
    { verb: 'instructions' },
    { verb: 'inbox' },
    { verb: 'connector-setup', waitsForOwner: true },
    { verb: 'gh-ask', waitsForOwner: true }
  ],
  text: [...TEXT, ...SKILL_TEXT],
  slotsEachAgentFills: [
    'session-helper-rules',
    'session-questions',
    'session-send-left-to-its-own-tool',
    'session-started-reached-by-its-own-tool'
  ],
  slotsAnyAgentAddsTo: [
    'koloft-help-session-new-examples',
    'koloft-help-own-message-tool',
    'koloft-help-send-but-own-message-tool',
    'koloft-help-new-conversation-also',
    'koloft-help-command-arguments-example',
    'koloft-help-git-at-the-main-checkout-refused-by'
  ],
  skills: [{ name: 'koloft', group: 'koloft' }],
  assistJobs: ASSIST_JOBS,
  hookMomentRules: SESSIONS_HOOK_RULES,
  channels: Object.values(CHANNELS),
  moments: {
    announces: [
      SESSION_STARTING.name,
      SESSION_STARTED.name,
      TAB_EXITED.name,
      TAB_TORN_DOWN.name,
      TAB_FORGOTTEN.name,
      TURN_STARTED.name,
      TURN_ENDED.name,
      MODEL_BUSY.name,
      QUESTION_ASKED.name,
      SESSION_BOUND.name,
      STATE_CHANGED.name,
      TOOL_DONE.name,
      TURN_OVER.name,
      ATTENTION_CHANGED.name,
      TAB_STOPPING.name,
      DIALOG_CLOSED.name
    ],
    listens: [
      TAB_EXITED.name,
      TURN_STARTED.name,
      TURN_ENDED.name,
      QUESTION_ASKED.name,
      SESSION_BOUND.name,
      STATE_CHANGED.name,
      TOOL_DONE.name,
      TURN_OVER.name,
      TAB_STOPPING.name,
      DIALOG_CLOSED.name
    ]
  }
}
