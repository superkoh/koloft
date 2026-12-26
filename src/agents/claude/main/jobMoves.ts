import { JSON_STRING_BODY } from '@agents/kit/main/hookScriptParts'
import { shq } from '@shared/shellQuote'

const SPECIAL = ']\\"\' ;&|<>()$`*?[{}'
const BARE_NAME = `[^${SPECIAL}#=-][^${SPECIAL}]*`
const SINGLE_QUOTED_NAME = "'[^\\\"'-][^\\\"']*'"
const DOUBLE_QUOTED_NAME = '\\\\"[^\\"$`-][^\\"$`]*\\\\"'
const NAME = `(${BARE_NAME}|${SINGLE_QUOTED_NAME}|${DOUBLE_QUOTED_NAME})`
const ONE_PLAIN_MV = `^mv ${NAME} ${NAME}$`
const WORDS = '([^]\\"\'`$()<>;&|#]|\'[^\\"\']*\'|\\\\"[^\\"$`]*\\\\")*'
const PART_THAT_ONLY_NAMES_MV = `^((${WORDS}[;&|])* *)(git|grep|rg|echo) ${WORDS}`
const MV_ANYWHERE = '(^|[^A-Za-z0-9_./-])mv([^A-Za-z0-9_./=-]|$)'

const permissionDecisionReason =
  'A scheduled job may move or rename without asking only with one plain "mv a b" on a line of its own.'
const ASK = { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason }

// CC§9 CC§15
const ASK_UNLESS_ONE_PLAIN_MV = `export LC_ALL=C; input="$(cat)"
line="$(printf %s "$input" | sed -n -E ${shq(`s/.*"command":"${JSON_STRING_BODY}".*/\\1/p`)})"
! printf %s "$input" | grep -qE '"permission_mode":"(default|plan)"' &&
  printf %s "$line" | grep -qE ${shq(ONE_PLAIN_MV)} && exit 0
printf %s "$line" | sed -E -e 's/\\\\n/;/g' -e 's/\\\\[rt]/ /g' -e :a -e ${shq(`s/${PART_THAT_ONLY_NAMES_MV}/\\1/`)} -e ta -e ${shq('s/[\\"\']//g')} |
  grep -qE ${shq(MV_ANYWHERE)}
[ $? = 1 ] && [ -n "$line" ] && exit 0
printf %s ${shq(JSON.stringify({ hookSpecificOutput: ASK }))}`

type SettingsOfATab = { permissions: { allow: string[] }; hooks: { PreToolUse: unknown[] } }

export function withFileMoves(settings: Record<string, unknown>, mayMoveFiles = false) {
  if (!mayMoveFiles) return settings
  const { permissions, hooks } = settings as SettingsOfATab
  const check = { type: 'command', command: ASK_UNLESS_ONE_PLAIN_MV, onFailure: 'block' }
  return {
    ...settings,
    permissions: { allow: [...permissions.allow, 'Bash(mv *)'] },
    hooks: { ...hooks, PreToolUse: [...hooks.PreToolUse, { matcher: 'Bash', hooks: [check] }] }
  }
}
