import { shq } from '@shared/shellQuote'
import { signedByTeam } from '@agents/kit/main/ownCopy'
import { COPY, NO_NETWORK, takeTheChosenCopy, TOLD } from '@agents/kit/main/ownCopyOnAMachine'
import { ensureOwnCopyOnAMachine, type OwnCopyWanted } from '../../../main/remote/ownCopy'
import { ACCOUNT_ENV_HELD_IN_MEMORY } from '../../../main/remote/launch'
import { agent } from '../agent'
import { KOLOFTS_CLAUDE_ENV } from './advisorOnFable'
import { MIN_CLAUDE_VERSION } from './claudeMinimum'
import { ANTHROPIC_SIGNS_AS_TEAM, CLAUDE_RELEASES } from './claudeRuntime'
import { TOLD_AT_START_ENV } from './savedKeyToGateway'

const DOWNLOAD_HOST = new URL(CLAUDE_RELEASES).host

// CC§10 CC§45
const FETCH_CLAUDE = `  kind_of_computer || { none_is_made_for_it_by ${agent.maker}; return 1; }
  build=$system-$processor\${musl:+-musl}
  file=claude manifest=manifest.json
  have zstd && file=claude.zst manifest=manifest.zst.json
  { fetch "${CLAUDE_RELEASES}/$2/$manifest" "$1/$manifest" && fetch "${CLAUDE_RELEASES}/$2/$build/$file" "$1/$file"; } ||
    { why_not "the download from ${DOWNLOAD_HOST} failed"; return 1; }
  sum=$(tr -d ' \\t\\r\\n' < "$1/$manifest" | sed -n 's/.*"'"$build"'":{[^{}]*"checksum":"\\([0-9a-f]\\{64\\}\\)".*/\\1/p')
  has_the_checksum "$1" "$file" "$sum" ${agent.maker} || return 1
  [ "$file" = claude ] || zstd -d -q -f -o "$1/claude" "$1/$file" || { why_not "the download could not be unpacked"; return 1; }
  rm -f "$1/claude.zst" "$1/$manifest"
  chmod 755 "$1/claude"
  is_signed_by ${agent.maker} ${shq(`-R=${signedByTeam(ANTHROPIC_SIGNS_AS_TEAM)}`)} "$1/claude"`

export const claudeCopyOnAMachine = (
  whenNoCopyRuns: string
): { functions: string; install: string } =>
  ensureOwnCopyOnAMachine({
    command: agent.command,
    product: agent.productName,
    minVersion: MIN_CLAUDE_VERSION,
    downloadIs: 'up to 350 MB',
    fetchIntoFolder: FETCH_CLAUDE,
    whenNoCopyRuns
  })

const UPDATES = 'koloft_updates'
export const CLAUDE_CHOSEN_IN_THE_TAB = `"\${${COPY}:-${agent.command}}"`
export const NO_COPY_CHOSEN = `[ -z "$${COPY}" ]`

// CC§44 CC§45
export function takeTheChosenClaude(
  tabId: string,
  wanted: OwnCopyWanted | undefined,
  tellThatTheirsIsNewer: boolean,
  loginPath: string | undefined,
  updateSwitches: Record<string, string>
): string {
  if (!wanted) return ''
  const theirsMayBeOnTheLoginPath = loginPath ? `PATH="$PATH":${shq(loginPath)}\n` : ''
  const switchedInTheirShell = Object.entries(updateSwitches)
    .map(([name, value]) => `${shq(`${name}=${value}`)} `)
    .join('')
  return (
    theirsMayBeOnTheLoginPath +
    takeTheChosenCopy({
      product: agent.productName,
      tabId,
      tellThatTheirsIsNewer,
      beforeTheLook: `  koloft_doctor=$(koloft_limited env PATH=/nonexistent DISABLE_TELEMETRY=1 HTTPS_PROXY=${NO_NETWORK} https_proxy=${NO_NETWORK} ${switchedInTheirShell}"$${COPY}" doctor </dev/null 2>/dev/null)
  ${UPDATES}=$(printf '%s\\n' "$koloft_doctor" | sed -n 's/^Auto-updates: \\([a-z]*\\).*/\\1/p')`,
      cannotReadTheSettings: `[ -z "$${UPDATES}" ] || printf '%s\\n' "$koloft_doctor" | grep -qx 'Invalid settings'`
    })
  )
}

// CC§44
export function handTheSwitchesOfTheirShellToTheTab(switches: Record<string, string>): string {
  const lines = Object.entries(switches).map(([name, value]) => `\n${name}=${shq(value)}`)
  return lines.length
    ? `${ACCOUNT_ENV_HELD_IN_MEMORY}="$${ACCOUNT_ENV_HELD_IN_MEMORY}"${shq(lines.join(''))}\n`
    : ''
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
