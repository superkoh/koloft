import { TRIES_AGAIN_AFTER_MINUTES } from '../../../main/remote/install'

// CC§7
const KEEPS_A_SAVED_KEY_FROM_A_GATEWAY_SINCE = '2.1.353'

const UPDATE_HOLDS_THE_START_AT_MOST_S = 15

const UPDATE_IS_OVER_AFTER_MINUTES = 5

const THE_UPDATE = '"$HOME/.koloft/claude-update-for-a-gateway"'

export const TOLD_AT_START_ENV = 'KOLOFT_TOLD_AT_START'

// CC§7
export const A_SAVED_KEY_GOES_OUT_TOO = JSON.stringify({
  systemMessage: `This Claude Code is older than ${KEEPS_A_SAVED_KEY_FROM_A_GATEWAY_SINCE}, so it also sends this gateway the Anthropic key saved by /login, if there is one. To stop that, run \`claude auth logout\` on this machine (it signs your own Claude Code out too), then restart this session.`
})

// CC§16
export const CLAUDE_STILL_UPDATING_FN = `claude_still_updating() {
  [ -e ${THE_UPDATE} ] && [ -n "$(find ${THE_UPDATE} -mmin -${UPDATE_IS_OVER_AFTER_MINUTES})" ] && kupdate="$(cat ${THE_UPDATE})" &&
    { [ -z "$kupdate" ] || kill -0 "$kupdate" 2>/dev/null; }
}`

// CC§7 CC§16
export const UPDATED_TO_KEEP_A_SAVED_KEY_FROM_THE_GATEWAY_FN = `updated_to_keep_a_saved_key_from_the_gateway() {
  claude_is_at_least "$1" ${KEEPS_A_SAVED_KEY_FROM_A_GATEWAY_SINCE} && { [ -n "$kmin_v" ] || ! claude_still_updating; } && return 0
  mkdir -p "$HOME/.koloft"
  find ${THE_UPDATE} -mmin +${TRIES_AGAIN_AFTER_MINUTES} -delete 2>/dev/null
  if ( set -C; echo $$ > ${THE_UPDATE} ) 2>/dev/null; then
    set -m
    { "$1" update; echo done > ${THE_UPDATE}; } </dev/null >/dev/null 2>&1 &
    echo $! > ${THE_UPDATE}
    set +m
  fi
  claude_still_updating &&
    printf '[Koloft] Claude Code %s also sends this gateway any Anthropic key saved by /login. Updating it first...\\n' "$kmin_v" >&2
  kwaited=0
  while claude_still_updating && { [ "$kwaited" -lt ${UPDATE_HOLDS_THE_START_AT_MOST_S} ] || ! "$1" --version >/dev/null 2>&1; }; do
    sleep 1
    kwaited=$((kwaited + 1))
  done
  claude_is_at_least "$1" ${KEEPS_A_SAVED_KEY_FROM_A_GATEWAY_SINCE} && [ -n "$kmin_v" ]
}`
