import { shq } from '@shared/shellQuote'
import type { ClaudeLaunch } from './claudeLaunch'

export const isAJobThatMayEditFiles = ({ scheduled, permission }: ClaudeLaunch): boolean =>
  !!scheduled && permission === 'acceptEdits'

// CC§14
const ASKS_FOR_A_MOVE = 'approve Bash: mv '
// CC§14
export const A_HOOK_ANSWERS_A_MOVE_WITHIN_MS = 1_000

type DialogShown = (tabId: string, onScreen: boolean, words?: string) => void

export function aMomentLaterForAMove(
  show: DialogShown,
  itsHookMayAnswer: (tabId: string) => boolean
): DialogShown {
  const soon = new Map<string, NodeJS.Timeout>()
  return (tabId, onScreen, words) => {
    clearTimeout(soon.get(tabId))
    soon.delete(tabId)
    if (onScreen && words?.startsWith(ASKS_FOR_A_MOVE) && itsHookMayAnswer(tabId))
      soon.set(
        tabId,
        setTimeout(() => show(tabId, true), A_HOOK_ANSWERS_A_MOVE_WITHIN_MS)
      )
    else show(tabId, onScreen)
  }
}

const SPECIAL = ']\\"\' ;&|<>()$`*?[{}'
const BARE_NAME = `[^${SPECIAL}#=~-][^${SPECIAL}]*`
const SINGLE_QUOTED_NAME = "'[^\\\"'-][^\\\"']*'"
const DOUBLE_QUOTED_NAME = '\\\\"[^\\"$`-][^\\"$`]*\\\\"'
const NAME = `(${BARE_NAME}|${SINGLE_QUOTED_NAME}|${DOUBLE_QUOTED_NAME})`

// CC§14
const WANTS_ONLY_A_RULE =
  '"permission_suggestions":\\[\\{"type":"addRules","rules":\\[[^]]*\\],"behavior":"allow","destination":"[A-Za-z]+"\\}\\]'
const HARMLESS_FIELD = '("description":"([^"\\\\]|\\\\.)*"|"timeout":[0-9]+)'
const ONE_PLAIN_MV_INSIDE_THE_PROJECT = `"permission_mode":"acceptEdits",.*"tool_name":"Bash","tool_input":\\{(${HARMLESS_FIELD},)*"command":"mv ${NAME} ${NAME}"(,${HARMLESS_FIELD})*\\},${WANTS_ONLY_A_RULE}\\}$`

const YES =
  '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}'

// CC§14
export const yesToOnePlainMvElse = (command: string): string => `input="$(cat)"
printf %s "$input" | LC_ALL=C grep -qE ${shq(ONE_PLAIN_MV_INSIDE_THE_PROJECT)} && printf %s ${shq(YES)} && exit 0
exec ${command} <<ASKED
$input
ASKED`
