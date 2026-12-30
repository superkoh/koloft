import { shq } from '@shared/shellQuote'
import { signedByTeam } from '@agents/kit/main/ownCopy'
import { COPY, NO_NETWORK, takeTheChosenCopy, TOLD } from '@agents/kit/main/ownCopyOnAMachine'
import { ACCOUNT_ENV_HELD_IN_MEMORY } from '../../../main/remote/launch'
import { ensureOwnCopyOnAMachine } from '../../../main/remote/ownCopy'
import { REMOTE_HOOK_DIR, remoteTabPath } from '../../../main/remote/paths'
import { agent } from '../agent'
import { AGY_KEY_ENV, THEMES } from './agyAccounts'
import { MIN_AGY_VERSION } from './agyMinimum'
import { AGY_RELEASES, GOOGLE_SIGNS_AS_TEAM, NEVER_UPDATES_ITSELF } from './agyRuntime'
import { AGY_APP_DIR } from './agyStore'

// AGY§44
const CHECKSUMS = 'https://api.github.com/repos/google-antigravity/antigravity-cli/releases/tags'

// AGY§43 AGY§44
const FETCH_AGY = `  kind_of_computer && [ -z "$musl" ] || { none_is_made_for_it_by ${agent.maker}; return 1; }
  case $system in darwin) file=agy_cli_mac_$processor.tar.gz ;; *) file=agy_cli_linux_$processor.tar.gz ;; esac
  fetch "${CHECKSUMS}/$2" "$1/release.json" || { why_not "${new URL(CHECKSUMS).host} did not give the checksum of the download"; return 1; }
  fetch "${AGY_RELEASES}/$2/$file" "$1/$file" || { why_not "the download from ${new URL(AGY_RELEASES).host} failed"; return 1; }
  sum=$(tr -d ' \\t\\r\\n' < "$1/release.json" | tr ',' '\\n' | sed -n '/"name":"'"$file"'"/,/"digest":/s/.*"digest":"sha256:\\([0-9a-f]\\{64\\}\\)".*/\\1/p')
  has_the_checksum "$1" "$file" "$sum" GitHub || return 1
  tar -xzf "$1/$file" -C "$1" && mv "$1/antigravity" "$1/${agent.command}" || { why_not "the download could not be unpacked"; return 1; }
  rm -f "$1/$file" "$1/release.json"
  chmod 755 "$1/${agent.command}"
  is_signed_by ${agent.maker} ${shq(`-R=${signedByTeam(GOOGLE_SIGNS_AS_TEAM)}`)} "$1/${agent.command}"`

export const agyCopyOnAMachine = (whenNoCopyRuns: string): { functions: string; install: string } =>
  ensureOwnCopyOnAMachine({
    command: agent.command,
    product: agent.productName,
    minVersion: MIN_AGY_VERSION,
    downloadIs: 'about 130 MB',
    fetchIntoFolder: FETCH_AGY,
    whenNoCopyRuns
  })

const AGY_PROGRAM_ENV = 'KOLOFT_AGY_PROGRAM'
const UPDATES_OFF = Object.entries(NEVER_UPDATES_ITSELF)
  .map(([name, value]) => `${name}=${value}`)
  .join(' ')

// AGY§44
const readsTheSettingsOf = (
  tabId: string,
  themesIn: string[]
): string => `  koloft_reads_the_settings() {
    look=$(mktemp -d) && mkdir -p "$look/${THEMES}" && cp "${remoteTabPath(tabId)}.settings.json" "$look/${AGY_APP_DIR}/settings.json" || return 1
    for themes in ${themesIn.map((home) => `${home}/${THEMES}`).join(' ')}; do cp -RL "$themes/." "$look/${THEMES}" 2>/dev/null; done
    koloft_limited env PATH=/nonexistent ${AGY_KEY_ENV}=none ${UPDATES_OFF} HTTPS_PROXY=${NO_NETWORK} https_proxy=${NO_NETWORK} "$${COPY}" --gemini_dir="$look" --log-file="$look/agy.log" models </dev/null >/dev/null 2>&1
    grep -q 'CLI settings initialized' "$look/agy.log" 2>/dev/null && ! grep -q 'failed to load cli settings' "$look/agy.log"
    reads=$?
    chmod -R u+w "$look" 2>/dev/null; rm -rf "$look"
    return $reads
  }`

export const takeTheChosenAgy = (s: {
  tabId: string
  themesIn: string[]
  log: string
  tellThatTheirsIsNewer: boolean
}): string => `${takeTheChosenCopy({
  product: agent.productName,
  tabId: s.tabId,
  tellThatTheirsIsNewer: s.tellThatTheirsIsNewer,
  beforeTheLook: readsTheSettingsOf(s.tabId, s.themesIn),
  cannotReadTheSettings: '! koloft_reads_the_settings'
})}[ -z "$${COPY}" ] || ${ACCOUNT_ENV_HELD_IN_MEMORY}="$${ACCOUNT_ENV_HELD_IN_MEMORY}
${AGY_PROGRAM_ENV}='$${COPY}'"
[ -z "$${TOLD}" ] || { mkdir -p "${REMOTE_HOOK_DIR}"; printf '{"koloft":"%s"}\\n' "$${TOLD}" >> "${s.log}"; }
`

export const AGY_CHOSEN_IN_THE_TAB = `"\${chosen:-${agent.command}}"`
export const VERSION_CHOSEN_IN_THE_TAB = '"$version"'

// AGY§43
export const takeTheChoiceHandedOver = (versionOfTheirs: string): string[] => [
  `chosen="$${AGY_PROGRAM_ENV}"; unset ${AGY_PROGRAM_ENV}`,
  `if [ -n "$chosen" ]; then version=\${chosen%/*}; version=\${version##*/}; export ${UPDATES_OFF}; else version="${versionOfTheirs}"; fi`
]

// AGY§11
export const toldOnTheMachine = (line: string): string | undefined =>
  /^\{"koloft":"([^"]+)"\}$/.exec(line)?.[1]
