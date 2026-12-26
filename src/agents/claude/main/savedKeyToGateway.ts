// CC§7
const KEEPS_A_SAVED_KEY_FROM_A_GATEWAY_SINCE = '2.1.353'

const UPDATE_HOLDS_THE_START_AT_MOST_S = 45

export const TOLD_AT_START_ENV = 'KOLOFT_TOLD_AT_START'

// CC§44
export const TELL_AT_START = `[ -z "$${TOLD_AT_START_ENV}" ] || printf %s "$${TOLD_AT_START_ENV}"`

// CC§7
export const A_SAVED_KEY_GOES_OUT_TOO = JSON.stringify({
  systemMessage: `This Claude Code is older than ${KEEPS_A_SAVED_KEY_FROM_A_GATEWAY_SINCE}, so it also sends this gateway the Anthropic key saved by /login, if there is one. To stop that, run \`claude auth logout\` on this machine (it signs your own Claude Code out too), then restart this session.`
})

// CC§7 CC§16
export const UPDATED_TO_KEEP_A_SAVED_KEY_FROM_THE_GATEWAY_FN = `updated_to_keep_a_saved_key_from_the_gateway() {
  claude_meets_minimum "$1" ${KEEPS_A_SAVED_KEY_FROM_A_GATEWAY_SINCE} && return 0
  printf '[Koloft] Claude Code %s also sends this gateway any Anthropic key saved by /login. Updating it first...\\n' "$kmin_v" >&2
  "$1" update </dev/null >/dev/null 2>&1 &
  kupdate=$!
  kwaited=0
  while kill -0 "$kupdate" 2>/dev/null && [ "$kwaited" -lt ${UPDATE_HOLDS_THE_START_AT_MOST_S} ]; do
    sleep 1
    kwaited=$((kwaited + 1))
  done
  claude_meets_minimum "$1" ${KEEPS_A_SAVED_KEY_FROM_A_GATEWAY_SINCE}
}`
