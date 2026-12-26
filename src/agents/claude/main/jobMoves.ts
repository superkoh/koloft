import { shq } from '@shared/shellQuote'

const SPECIAL = ']\\"\' ;&|<>()$`*?[{}'
const BARE_NAME = `[^${SPECIAL}#=-][^${SPECIAL}]*`
const SINGLE_QUOTED_NAME = "'[^\\\"'-][^\\\"']*'"
const DOUBLE_QUOTED_NAME = '\\\\"[^\\"$`-][^\\"$`]*\\\\"'
const NAME = `(${BARE_NAME}|${SINGLE_QUOTED_NAME}|${DOUBLE_QUOTED_NAME})`

// CC§14
const WANTS_ONLY_A_RULE =
  '"permission_suggestions":\\[\\{"type":"addRules","rules":\\[[^]]*\\],"behavior":"allow","destination":"[A-Za-z]+"\\}\\]'
const ONE_PLAIN_MV_INSIDE_THE_PROJECT = `"permission_mode":"acceptEdits",.*"tool_name":"Bash","tool_input":\\{([^{}]*,)?"command":"mv ${NAME} ${NAME}"(,[^{}]*)?\\},${WANTS_ONLY_A_RULE}`

const YES =
  '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}'

const yesToOnePlainMvElse = (command: string): string => `input="$(cat)"
printf %s "$input" | LC_ALL=C grep -qE ${shq(ONE_PLAIN_MV_INSIDE_THE_PROJECT)} && printf %s ${shq(YES)} && exit 0
exec ${command} <<ASKED
$input
ASKED`

interface AsksThroughAHook {
  hooks: { PermissionRequest: { hooks: { command: string }[] }[] }
}

export function withFileMoves(settings: Record<string, unknown>, mayMoveFiles = false) {
  if (!mayMoveFiles) return settings
  const { hooks } = settings as unknown as AsksThroughAHook
  const [asks] = hooks.PermissionRequest
  const [ask] = asks.hooks
  const answered = { ...ask, command: yesToOnePlainMvElse(ask.command) }
  return { ...settings, hooks: { ...hooks, PermissionRequest: [{ ...asks, hooks: [answered] }] } }
}
