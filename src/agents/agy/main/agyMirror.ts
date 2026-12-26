import path from 'path'
import type { MirrorFolder } from '@core/agent/mirrorFolders'
import { remoteBase } from '../../../main/remote/paths'
import { sessionNamesHeartbeat } from '@agents/kit/main/sessionNamesOnTheMachine'
import { AGY_APP_DIR } from './agyStore'
import {
  AGY_BRAIN_FLAGS,
  agyBrainFlagsForConversations,
  AGY_REMOTE_BRAIN,
  AGY_REMOTE_GEMINI
} from './agyTab'

const GEMINI_MIRROR = 'agy-gemini'

const CONVERSATIONS_ON_THE_MACHINE = `${AGY_REMOTE_GEMINI}/${AGY_APP_DIR}/conversations`

// AGY§8
const CONVERSATION_DB_FLAGS = ['--delete', '--include=*.db', '--exclude=*']

// AGY§8
export const agyConversationNamesHeartbeat = sessionNamesHeartbeat(
  'agy conversations ',
  `find "$HOME/${CONVERSATIONS_ON_THE_MACHINE}" -maxdepth 1 -name '*.db'`
)

export function mirrorAgyGemini(userData: string, host: string): string {
  return path.join(remoteBase(userData, host), GEMINI_MIRROR)
}

export function agyFoldersToMirror(landing: string): MirrorFolder[] {
  const geminiDir = path.join(landing, GEMINI_MIRROR)
  return [
    {
      from: AGY_REMOTE_BRAIN,
      to: path.join(geminiDir, AGY_APP_DIR, 'brain'),
      flags: AGY_BRAIN_FLAGS,
      flagsForSessions: agyBrainFlagsForConversations,
      holds: 'records'
    },
    {
      from: CONVERSATIONS_ON_THE_MACHINE,
      to: path.join(geminiDir, AGY_APP_DIR, 'conversations'),
      flags: CONVERSATION_DB_FLAGS,
      holds: 'usage'
    }
  ]
}
