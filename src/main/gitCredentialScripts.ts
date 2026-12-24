import { shq } from '@shared/shellQuote'
import { GH_ASK_EXIT_NOT_ALLOWED, GH_ASK_VERB } from '@core/command'
import { GH_ROUGH_LOOK_FN } from './ghRoughLook'
import { NEWID_FN } from './openShimScript'

export const GIT_AUTH_WAITS_MS = 10_000
export const GH_TOKEN_VARIABLES = [
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'GH_ENTERPRISE_TOKEN',
  'GITHUB_ENTERPRISE_TOKEN'
]
const GIT_AUTH_POLL_MS = 50

function requestFns(requestDir: string): string {
  return `dir=${shq(requestDir)}
${NEWID_FN}
unreachable() {
  echo "koloft: could not reach Koloft for git credentials." >&2
  exit 1
}
send() {
  id="$(newid)"
  [ -n "$id" ] || id="$$-$(date +%s)"
  part="$dir/git-$id.part"
  if ! { printf '{"kind":"%s","account":"%s","protocol":"%s","host":"%s"}\\n' "$1" "$2" "$proto" "$host" > "$part"; } 2>/dev/null || ! mv "$part" "$dir/git-$id.json" 2>/dev/null; then
    rm -f "$part" 2>/dev/null
    unreachable
  fi
}
ask() {
  send "$1" "$2"
  res="$dir/gitres-$id.json"
  deadline=$(( $(date +%s) + ${GIT_AUTH_WAITS_MS / 1000} ))
  while [ ! -f "$res" ] && [ "$(date +%s)" -lt "$deadline" ]; do sleep ${GIT_AUTH_POLL_MS / 1000}; done
  if [ ! -f "$res" ]; then
    rm -f "$dir/git-$id.json" 2>/dev/null
    unreachable
  fi
  reply="$(cat "$res" 2>/dev/null)"
  rm -f "$res" 2>/dev/null
}`
}

function replyField(key: string): string {
  return `"$(printf '%s' "$reply" | LC_ALL=C sed -n 's/.*"${key}":"\\([^"]*\\)".*/\\1/p')"`
}

// PLATFORM§46
export function gitCredentialHelperScript(requestDir: string): string {
  return `#!/bin/sh
: koloft git credential helper
proto=""
host=""
while IFS= read -r line; do
  case "$line" in
    protocol=*) proto="\${line#protocol=}" ;;
    host=*) host="\${line#host=}" ;;
  esac
done
case "$proto$host" in *[\\"\\\\]*) proto="" host="" ;; esac
${requestFns(requestDir)}
case "$2" in
  get)
    ask credential "$1"
    user=${replyField('username')}
    pw=${replyField('password')}
    [ -n "$pw" ] || exit 0
    printf 'username=%s\\npassword=%s\\n' "$user" "$pw"
    ;;
  erase) send rejected "$1" ;;
esac
exit 0
`
}

// ADR-0032
const GH_AUTH_SUBCOMMANDS = ['login', 'logout', 'switch', 'refresh', 'setup-git', 'token', 'status']

// ADR-0029
function inFolderRunKoloftGh(koloftGhFolder: string): string {
  return `folder="$(cd ${shq(koloftGhFolder)} 2>/dev/null && pwd -P)"
if [ -n "$folder" ] && [ -x "$self/koloft" ]; then
  case "$(pwd -P)/" in "$folder"/*) exec "$self/koloft" gh "$@" ;; esac
fi
`
}

// PLATFORM§49
export function ghWrapperScript(requestDir: string, koloftGhFolder: string): string {
  return ghWrapper(
    `proto=""
host=""
${requestFns(requestDir)}
ask gh-token "$acct"
tok=${replyField('token')}`,
    inFolderRunKoloftGh(koloftGhFolder)
  )
}

export const MACHINE_TOKEN_FROM_HELPER =
  'tok="$(sh "$(git config --get koloft.helper 2>/dev/null)" "$acct" get </dev/null 2>/dev/null | sed -n "s/^password=//p")"'

export const GH_TOKEN_EXPORTS = `unset ${GH_TOKEN_VARIABLES.join(' ')}
if [ "$plat" = ghes ]; then
  export GH_ENTERPRISE_TOKEN="$tok" GH_HOST="$(git config --get koloft.host 2>/dev/null)"
else
  export GH_TOKEN="$tok" GH_HOST=github.com
fi`

export const GH_NOT_ASKED_SO_NOT_RUN =
  'koloft: this needs a yes from the owner and Koloft could not be asked, so gh did not run. Do not retry on your own, and do not bypass this using another shell command.'

const FIELDS_THE_DIALOG_READS = 'query=*|name=*|private=*|visibility=*'

const ASK_WITHOUT_SENDING_VALUES_FN = `gh_ask() {
  [ "$1" = api ] && api=1 || api=""
  n=$# hide=""
  while [ "$n" -gt 0 ]; do
    a="$1" front="" value="$1"
    shift
    n=$((n - 1))
    if [ -n "$hide" ]; then hide=""
    else
      case "$api$a" in
        1-[Ff]|1--field|1--raw-field|-b|-ub|--body) hide=1; set -- "$@" "$a"; continue ;;
        1--field=*|1--raw-field=*|--body=*) front="\${a%%=*}=" value="\${a#*=}" ;;
        1-[Ff]*|-b*) value="\${a#-?}"; front="\${a%"$value"}" ;;
        -ub*) front="-ub" value="\${a#-ub}" ;;
        *) set -- "$@" "$a"; continue ;;
      esac
    fi
    if [ -z "$api" ]; then value=""
    else
      case "$value" in ${FIELDS_THE_DIALOG_READS}) ;; *) value="\${value%%=*}=" ;; esac
    fi
    case "$front" in -b|-ub) front="$front=" ;; esac
    set -- "$@" "$front$value"
  done
  [ -n "$GH_REPO" ] && set -- --repo "$GH_REPO" "$@"
  "$self/koloft" ${GH_ASK_VERB} "$@" </dev/null
}
`

const ASK_THE_OWNER_FIRST = `if [ -n "$KOLOFT_TAB_ID" ] && [ "$KOLOFT_UTIL" != 1 ] && [ -x "$self/koloft" ] \\
  && [ "$KOLOFT_GH_HANDED_OFF_PID" != "$$" ] && gh_may_need_a_yes "$@"; then
  gh_ask "$@"
  case $? in
    0) ;;
    ${GH_ASK_EXIT_NOT_ALLOWED}) exit 1 ;;
    *) echo "${GH_NOT_ASKED_SO_NOT_RUN}" >&2; exit 1 ;;
  esac
fi
`

// PLATFORM§49 ADR-0036
export function machineGhWrapperScript(): string {
  return ghWrapper(MACHINE_TOKEN_FROM_HELPER)
}

function ghWrapper(fetchToken: string, beforeAll = ''): string {
  return `#!/bin/sh
: koloft gh wrapper
self="$(cd "$(dirname "$0")" >/dev/null 2>&1 && pwd)"
${GH_ROUGH_LOOK_FN}${ASK_WITHOUT_SENDING_VALUES_FN}${beforeAll}real=""
IFS=:
set -f
for d in $PATH; do
  [ "$d" = "$self" ] && continue
  [ -f "$d/gh" ] && [ -x "$d/gh" ] || continue
  head -n 2 "$d/gh" 2>/dev/null | grep -q "koloft gh wrapper" && continue
  real="$d/gh"
  break
done
set +f
unset IFS
if [ -z "$real" ]; then
  echo "gh: not found" >&2
  exit 127
fi
if [ "$KOLOFT_GH_HANDED_OFF_PID" = "$$" ] && [ "$KOLOFT_GH_HANDED_OFF_TO" = "$real" ]; then
  echo "koloft: the gh wrapper came back to itself through $real; that gh runs this one again, so take it off PATH or let it run the real gh." >&2
  exit 1
fi
${ASK_THE_OWNER_FIRST}export KOLOFT_GH_HANDED_OFF_PID="$$" KOLOFT_GH_HANDED_OFF_TO="$real"
acct="$(git config --get koloft.account 2>/dev/null)"
plat="$(git config --get koloft.platform 2>/dev/null)"
case "$plat" in
  github|ghes) [ -n "$acct" ] || exec "$real" "$@" ;;
  *) exec "$real" "$@" ;;
esac
case "$1 $2" in
  ${GH_AUTH_SUBCOMMANDS.map((s) => `"auth ${s}"`).join('|')})
    echo "koloft: this repository uses the Koloft git account $acct; manage it in Koloft Settings ▸ Accounts ▸ Git accounts." >&2
    exit 1
    ;;
esac
${fetchToken}
if [ -z "$tok" ]; then
  echo "koloft: Koloft did not hand over the token for $acct; sign in again in Settings ▸ Accounts." >&2
  exit 1
fi
${GH_TOKEN_EXPORTS}
exec "$real" "$@"
`
}
