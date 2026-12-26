import { shq } from '@shared/shellQuote'

const BARE_NAME = '[^]\\"\' ;&|<>()$`*?[{}#=-][^]\\"\' ;&|<>()$`*?[{}]*'
const SINGLE_QUOTED_NAME = "'[^\\\"'-][^\\\"']*'"
const DOUBLE_QUOTED_NAME = '\\\\"[^\\"$`-][^\\"$`]*\\\\"'
const NAME = `(${BARE_NAME}|${SINGLE_QUOTED_NAME}|${DOUBLE_QUOTED_NAME})`
const ONE_PLAIN_MV = `^mv ${NAME} ${NAME}$`
const MV_ANYWHERE = '(^|[^A-Za-z0-9_./-])mv([^A-Za-z0-9_./=-]|$)'

const ASK = JSON.stringify({
  hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    permissionDecision: 'ask',
    permissionDecisionReason:
      'A scheduled job may move or rename without asking only with one plain "mv a b" on a line of its own.'
  }
})

// CC§9 CC§15
const ASK_UNLESS_ONE_PLAIN_MV = `line="$(LC_ALL=C tr -d '\\n' | LC_ALL=C sed -n -E ${shq('s/.*"command":"(([^"\\\\]|\\\\.)*)".*/\\1/p')})"
printf %s "$line" | LC_ALL=C grep -qE ${shq(ONE_PLAIN_MV)} && exit 0
printf %s "$line" | LC_ALL=C sed -E -e 's/\\\\[nrt]/ /g' -e ${shq('s/[\\"\']//g')} | LC_ALL=C grep -qE ${shq(MV_ANYWHERE)}
[ $? = 1 ] && [ -n "$line" ] && exit 0
printf %s ${shq(ASK)}`

export function withFileMoves(settings: Record<string, unknown>, mayMoveFiles = false) {
  if (!mayMoveFiles) return settings
  const { permissions, hooks } = settings as {
    permissions: { allow: string[] }
    hooks: { PreToolUse: unknown[] }
  }
  const check = { type: 'command', command: ASK_UNLESS_ONE_PLAIN_MV, onFailure: 'block' }
  return {
    ...settings,
    permissions: { allow: [...permissions.allow, 'Bash(mv *)'] },
    hooks: { ...hooks, PreToolUse: [...hooks.PreToolUse, { matcher: 'Bash', hooks: [check] }] }
  }
}
