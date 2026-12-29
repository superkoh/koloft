import { shq } from '@shared/shellQuote'
import { signedByTeam, thatTheirsIsNewer } from '@agents/kit/main/ownCopy'
import {
  ensureOwnCopyOnAMachine,
  OWN_COPY_SUFFIX,
  type OwnCopyWanted
} from '../../../main/remote/ownCopy'
import { ACCOUNT_ENV_HELD_IN_MEMORY } from '../../../main/remote/launch'
import { remoteTabPath } from '../../../main/remote/paths'
import { agent } from '../agent'
import { KOLOFTS_CLAUDE_ENV } from './advisorOnFable'
import { MIN_CLAUDE_VERSION } from './claudeMinimum'
import { theirsRunsAsTheCopyCannotReadAllSettings } from './claudeProgram'
import { ANTHROPIC_SIGNS_AS_TEAM, CLAUDE_RELEASES } from './claudeRuntime'
import { TOLD_AT_START_ENV } from './savedKeyToGateway'

const DOWNLOAD_HOST = new URL(CLAUDE_RELEASES).host

// CC§10 CC§45
const FETCH_CLAUDE = `  case "$(uname -s) $(uname -m)" in
    'Linux x86_64'|'Linux amd64') build=linux-x64 ;;
    'Linux aarch64'|'Linux arm64') build=linux-arm64 ;;
    'Darwin arm64') build=darwin-arm64 ;;
    'Darwin x86_64') build=darwin-x64 ;;
    *) why_not "${agent.maker} makes none for its kind of computer ($(uname -s) $(uname -m))"; return 1 ;;
  esac
  case $build in linux-*)
    if [ -f /lib/libc.musl-x86_64.so.1 ] || [ -f /lib/libc.musl-aarch64.so.1 ] || ldd /bin/ls 2>&1 | grep -q musl; then build=$build-musl; fi ;;
  esac
  file=claude manifest=manifest.json
  have zstd && file=claude.zst manifest=manifest.zst.json
  { fetch "${CLAUDE_RELEASES}/$2/$manifest" "$1/$manifest" && fetch "${CLAUDE_RELEASES}/$2/$build/$file" "$1/$file"; } ||
    { why_not "the download from ${DOWNLOAD_HOST} failed"; return 1; }
  sum=$(tr -d ' \\t\\r\\n' < "$1/$manifest" | sed -n 's/.*"'"$build"'":{[^{}]*"checksum":"\\([0-9a-f]\\{64\\}\\)".*/\\1/p')
  printf '%s  %s\\n' "$sum" "$file" > "$1/sum.txt"
  matches_its_sum "$1" || { why_not "the download does not match the checksum ${agent.maker} gives for it"; return 1; }
  [ "$file" = claude ] || zstd -d -q -f -o "$1/claude" "$1/$file" || { why_not "the download could not be unpacked"; return 1; }
  rm -f "$1/claude.zst" "$1/$manifest" "$1/sum.txt"
  chmod 755 "$1/claude"
  case $build in darwin-*)
    /usr/bin/codesign --verify --strict ${shq(`-R=${signedByTeam(ANTHROPIC_SIGNS_AS_TEAM)}`)} "$1/claude" 2>/dev/null ||
      { another_try_ends_the_same "the download is not signed by ${agent.maker}"; return 1; } ;;
  esac`

export const claudeCopyOnAMachine = (
  whenNoCopyRuns: string
): { functions: string; install: string } =>
  ensureOwnCopyOnAMachine({
    command: agent.command,
    product: agent.productName,
    minVersion: MIN_CLAUDE_VERSION,
    fetchIntoFolder: FETCH_CLAUDE,
    whenNoCopyRuns
  })

const DOCTOR_ANSWERS_WITHIN_S = 8
const NO_NETWORK = 'http://127.0.0.1:9'

const COPY = 'koloft_copy'
const TOLD = 'koloft_told'
const UPDATES = 'koloft_updates'
export const CLAUDE_CHOSEN_IN_THE_TAB = `"\${${COPY}:-${agent.command}}"`
export const NO_COPY_CHOSEN = `[ -z "$${COPY}" ]`

export const alsoTell = (words: string): string => `${TOLD}="$${TOLD}\${${TOLD}:+ }"${words}`

const COPY_CHOSEN_VERSION = '$koloft_ours'
const THEIRS = '$koloft_theirs'

// ADR-0066 CC§44 CC§45
export function takeTheChosenCopy(
  tabId: string,
  wanted: OwnCopyWanted | undefined,
  tellThatTheirsIsNewer: boolean,
  loginPath: string | undefined
): string {
  if (!wanted) return ''
  const chosen = `"${remoteTabPath(tabId)}${OWN_COPY_SUFFIX}"`
  const { words, markOnceTold } = thatTheirsIsNewer(
    agent.productName,
    COPY_CHOSEN_VERSION,
    THEIRS,
    '$koloft_folder'
  )
  const cannotRead = theirsRunsAsTheCopyCannotReadAllSettings(
    agent.productName,
    THEIRS,
    COPY_CHOSEN_VERSION
  )
  return `${loginPath ? `PATH="$PATH":${shq(loginPath)}\n` : ''}{ read -r ${COPY}; read -r koloft_theirs; read -r ${TOLD}; } < ${chosen}; rm -f ${chosen}
if [ -n "$${COPY}" ]; then
  koloft_folder=\${${COPY}%/*}; koloft_ours=\${koloft_folder##*/}
  koloft_limited() {
    if command -v timeout >/dev/null 2>&1; then timeout ${DOCTOR_ANSWERS_WITHIN_S} "$@"
    else perl -e 'alarm shift; exec @ARGV' ${DOCTOR_ANSWERS_WITHIN_S} "$@"; fi
  }
  koloft_doctor=$(koloft_limited env PATH=/nonexistent DISABLE_TELEMETRY=1 HTTPS_PROXY=${NO_NETWORK} https_proxy=${NO_NETWORK} "$${COPY}" doctor </dev/null 2>/dev/null)
  ${UPDATES}=$(printf '%s\\n' "$koloft_doctor" | sed -n 's/^Auto-updates: \\([a-z]*\\).*/\\1/p')
  if [ -n "$koloft_theirs" ]; then
    if [ -z "$${UPDATES}" ] || printf '%s\\n' "$koloft_doctor" | grep -qx 'Invalid settings'; then
      ${COPY}=
      ${alsoTell(`"${cannotRead}"`)}
${tellThatTheirsIsNewer ? `    elif mkdir "${markOnceTold}" 2>/dev/null; then\n      ${alsoTell(`"${words}"`)}\n` : ''}    fi
  fi
fi
`
}

// CC§44
export const HAND_THE_CHOICE_TO_THE_TAB = `if [ -n "$${COPY}" ]; then
  ${ACCOUNT_ENV_HELD_IN_MEMORY}="$${ACCOUNT_ENV_HELD_IN_MEMORY}
${KOLOFTS_CLAUDE_ENV}='$${COPY}'"
  [ "$${UPDATES}" != enabled ] || ${ACCOUNT_ENV_HELD_IN_MEMORY}="$${ACCOUNT_ENV_HELD_IN_MEMORY}
FORCE_AUTOUPDATE_PLUGINS=1"
fi
[ -z "$${TOLD}" ] || ${ACCOUNT_ENV_HELD_IN_MEMORY}="$${ACCOUNT_ENV_HELD_IN_MEMORY}
${TOLD_AT_START_ENV}='{\\"systemMessage\\":\\"$${TOLD}\\"}'"
`
