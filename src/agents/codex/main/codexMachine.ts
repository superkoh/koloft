import crypto from 'crypto'
import { Duplex } from 'stream'
import type { ChildProcessWithoutNullStreams } from 'child_process'
import type { Socket } from 'net'
import WebSocket from 'ws'
import { shq } from '@shared/shellQuote'
import {
  INSTALL_GH,
  INSTALL_PKG,
  installNode,
  REMOTE_ENV_LINES,
  remoteAnswerCommand,
  remoteShCommand,
  sourceTabPass
} from '../../../main/remote/install'
import { KOLOFT_DOCS_SKILL, KOLOFT_SKILL } from '../../../main/koloftSkills'
import { assertSafeNames, skillsFromMachineLine } from '../../../main/remote/launch'
import {
  REMOTE_HOME,
  REMOTE_HOOK_DIR,
  remoteMachineDir,
  remoteTabPath,
  SESSION_TAB_BIN_DIRS,
  UTIL_BIN_DIR
} from '../../../main/remote/paths'
import {
  answerStreamOf,
  markEndedByKoloft,
  SSH_LINK_BROKE_EXIT,
  sshLinkBroke
} from '../../../main/remote/ssh'
import {
  asError,
  KOLOFT_INITIALIZE,
  MOST_APP_SERVER_REPLACEMENTS_PER_TAB,
  readFrame,
  type BeforeAThreadOpens,
  type CodexFrame,
  type CodexUpstream,
  type ReadFrame,
  type TurnOfAReplacedServer
} from './codexTransport'
import { FEATURES_OF_A_THREAD_KOLOFT_RESUMES_ITSELF } from './codexLaunchConfig'
import { MIN_CODEX_VERSION } from '../shared/codexMinimum'
import type { Permissions } from '../shared/permissions'
import { record } from '@core/unknownValue'
import { hookStateHeader, trustedHashLine } from './codexConfigTables.mjs'
import {
  CODEX_REPLY_LANGUAGE_ENV,
  CODEX_REPLY_LANGUAGE_SCRIPT,
  CODEX_SAID_ENV,
  CODEX_SENT_WORDS_ENV,
  CODEX_SHELL_WROTE_ENV,
  SHELL_WROTE_SUFFIX
} from './codexHooks'
import type { AgentMachinePackage } from '@core/agent/agentsMain'
import { agent } from '../agent'
import { utilTerminalGuard } from '../../../main/utilTerminalGuard'
import { CODEX_UTIL_TERMINAL_REFUSAL } from './codexShim'
import {
  handedOverOwnerWordsFiles,
  NOTICE_ENV,
  remoteNoticeFile,
  remoteSentWordsFile
} from '../../../main/hookFiles'
import {
  LAUNCHED_WITH_SUFFIX,
  STANDING_SUFFIX,
  standingFiles,
  type StandingInstructions
} from '../../../main/standingInstructions'
import { OWNING_TAB_ENV } from '../../../main/owningTabEnv'
import { KEEPER_FILE, KEEPER_JS } from './codexKeeper'
import { TAB_ID_ENV, TAB_PASS_ENV } from '../../../main/tabPass'
import { stopsWhatRestsWithoutKoloftAfterMs } from '../../../main/terminals/restsAfter'

export const ENSURE_CODEX_FILE = 'ensure-codex.sh'

const CODEX_CLI_DIR = '$HOME/.koloft/codex-cli'

const CODEX_FIRST_ON_PATH = `PATH="${CODEX_CLI_DIR}/bin:$PATH"; export PATH`

const CA_BUNDLES = [
  '/etc/ssl/certs/ca-certificates.crt',
  '/etc/pki/tls/certs/ca-bundle.crt',
  '/etc/ssl/cert.pem',
  '/etc/ssl/ca-bundle.pem'
]

// CODEX§16 ADR-0066
const ONE_TAB_AT_A_TIME_INSTALLS_AND_STARTS = `turn="$HOME/.koloft/codex-cli.turn"
another_tab_is_starting_as() {
  [ "$1" != $$ ] && case "$({ tr '\\0' ' ' <"/proc/$1/cmdline" || ps -p "$1" -o args=; } 2>/dev/null)" in
    */.koloft/tabs/*".sh start"*) true ;; *) false ;;
  esac
}
give_up_the_turn() { [ "$(readlink "$turn")" != $$ ] || rm -f "$turn"; }
trap give_up_the_turn EXIT
told= left_behind=0
until ln -s $$ "$turn" 2>/dev/null; do
  holder="$(readlink "$turn")"
  if another_tab_is_starting_as "$holder"; then
    [ -n "$told" ] || echo '[Koloft] another Codex tab is starting on this machine; this one goes next'
    told=1
  else
    left_behind=$((left_behind + 1))
    [ "$left_behind" -lt 20 ] || break
    if mv "$turn" "$turn.$$" 2>/dev/null; then
      moved="$(readlink "$turn.$$")"
      [ "$moved" = "$holder" ] || ln -s "$moved" "$turn" 2>/dev/null
      rm -f "$turn.$$"
      continue
    fi
  fi
  sleep 0.2
done`

const KNOWN_BAD_CODEX_ENV = 'KOLOFT_KNOWN_BAD_CODEX'

const VERSION_OF_THE_CODEX_THERE = `there=$(codex --version 2>/dev/null | sed -n 's/^codex-cli //p')`

const IS_NO_OLDER_THAN_KOLOFT_NEEDS = `awk -v there="$there" -v least=${MIN_CODEX_VERSION} 'BEGIN { split(there, t, "."); split(least, l, "."); for (i = 1; i <= 3; i++) if (t[i] + 0 != l[i] + 0) exit (t[i] + 0 < l[i] + 0) }'`

// ADR-0067 CODEX§16 CODEX§22
export const ENSURE_CODEX_SH = `#!/bin/sh
${REMOTE_ENV_LINES}
${CODEX_FIRST_ON_PATH}
want="$1"
${INSTALL_PKG}
ca_ok() {
  for f in ${CA_BUNDLES.join(' ')}; do [ -s "$f" ] && return 0; done
  return 1
}
codex_ok() { [ "$(codex --version 2>/dev/null)" = "codex-cli $want" ]; }
needed=
have bash || needed=bash
ca_ok || needed="\${needed:+$needed }ca-certificates"
have curl || have wget || have npm || codex_ok || needed="\${needed:+$needed }curl"
if [ -n "$needed" ]; then
  install_pkg "$needed" || install_failed=1
  ca_ok || {
    say "this machine has no CA certificates (the ca-certificates package), so Codex cannot reach OpenAI from here — it would only say \\"workspace routing discovery failed\\". Install ca-certificates there, then start the session again."
    exit 4
  }
  [ -z "$install_failed" ] || exit 4
fi
have rsync || { installs_with_no_question && install_pkg rsync; } || say "this machine has no rsync, so a koloft command Codex runs here gets no answer. Install rsync here to change that."
if ! have bwrap && [ "$(uname -s)" = Linux ] && installs_with_no_question; then
  install_pkg bubblewrap || :
fi
if [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)" = 1 ] && ! grep -rqs /usr/bin/bwrap /etc/apparmor.d; then
  say "this machine's AppArmor blocks the sandbox Codex runs commands in (kernel.apparmor_restrict_unprivileged_userns = 1 and no AppArmor profile for /usr/bin/bwrap), so each command Codex runs there fails with \\"bwrap: loopback\\". To fix it, load an AppArmor profile that allows userns for /usr/bin/bwrap on the machine (needs root), then start the session again."
fi
${INSTALL_GH}
without_node="Codex cannot be installed on this machine"
codex_ok && without_node="a Codex session here ends when Koloft quits"
${installNode('Codex', '$without_node')}
codex_ok && exit 0
run_the_one_there_or_stop() {
  ${VERSION_OF_THE_CODEX_THERE}
  ${IS_NO_OLDER_THAN_KOLOFT_NEEDS} || {
    say "$1"
    [ -z "$there" ] || say "Koloft needs Codex ${MIN_CODEX_VERSION} or newer, and this machine has $there"
    exit 4
  }
  say "Codex $want did not install on this machine, so this session runs the Codex $there it has"
  case " $${KNOWN_BAD_CODEX_ENV} " in
    *" $there "*) say "Codex $there has a known problem with Koloft, and a good version could not be installed yet. It may misbehave." ;;
  esac
  exit 0
}
have npm || run_the_one_there_or_stop "Codex is installed with npm, and this machine has none: install Node.js 20 or newer there, then start the session again"
say "installing Codex $want on this machine (once per Codex version)"
new="${CODEX_CLI_DIR}.new"
old="${CODEX_CLI_DIR}.old"
rm -rf "$new" "$old"
mkdir -p "$new"
npm install -g --prefix "$new" "@openai/codex@$want" </dev/null 2>"$new/npm.log"
cat "$new/npm.log" 2>/dev/null
if [ "$("$new/bin/codex" --version 2>/dev/null)" = "codex-cli $want" ]; then
  [ ! -e "${CODEX_CLI_DIR}" ] || mv "${CODEX_CLI_DIR}" "$old"
  mv "$new" "${CODEX_CLI_DIR}"
  rm -rf "$old"
  codex_ok && exit 0
fi
wrong_checksum=
grep -qe EINTEGRITY -e 'seems to be corrupted' "$new/npm.log" 2>/dev/null && wrong_checksum=1
rm -rf "$new"
if [ -n "$wrong_checksum" ]; then
  say "the download of Codex $want does not match its checksum, so it was deleted and nothing was started. Start the session again to download it once more"
  exit 4
fi
run_the_one_there_or_stop "Codex $want did not install; see the output above"
`

// ADR-0039
export const REMOTE_CODEX_HOME = `${REMOTE_HOME}/codex-home`

export function codexMachineInstance(userData: string): string {
  return crypto.createHash('sha256').update(userData).digest('hex').slice(0, 12)
}

const serversDir = (instance: string): string => `${REMOTE_HOME}/cx/${instance}`
const STOPPED_FOR_GOOD_PREFIX = 'stopped-'
const A_START_STILL_ON_ITS_WAY_LASTS_AT_MOST_MIN = 60

export interface CodexTabSpec {
  tabId: string
  serverKey: string
  keeperRestMs: number
  instance: string
  machineName: string
  version: string
  knownBadVersions: readonly string[]
  cwd: string
  trust: string[]
  env: Record<string, string>
  config: readonly string[]
  hookTrust: { key: string; hash: string }[]
  ownerWords?: string
  sentWords?: string
  standing?: StandingInstructions
  foldersHeld?: string[]
  agentTools: boolean
  docsSkill: boolean
  loginPath: string
  browserControl: boolean
}

const BROWSER_RULES_FILE = '$H/rules/koloft-browser.rules'

// ADR-0055 CODEX§26
const PLAYWRIGHT_CLI_RUNS_OUTSIDE_THE_SANDBOX =
  'prefix_rule(pattern=["playwright-cli"], decision="allow")'

function browserRulesLine(on: boolean): string {
  return on
    ? `mkdir -p "$H/rules" && printf '%s\\n' ${shq(PLAYWRIGHT_CLI_RUNS_OUTSIDE_THE_SANDBOX)} > "${BROWSER_RULES_FILE}" || exit 3`
    : `rm -f "${BROWSER_RULES_FILE}"`
}

const SERVER_START_TRIES = 150
const START_AGAIN = 'again'
export const THE_SERVER_STILL_RUNS_EXIT = 7
// PLATFORM§99
const TRIES_UNTIL_THE_KEEPER_LEFT_THE_LOGIN = 30

// CODEX§16
const NO_LOGIN_SHELL = 'allow_login_shell=false'

// CODEX§16
const LOGIN_KEPT_IN_MEMORY_ONLY = 'cli_auth_credentials_store="ephemeral"'

// ADR-0039 CODEX§16
const REMOVE_THE_LOGIN_AN_OLDER_KOLOFT_LEFT = `rm -f "${REMOTE_CODEX_HOME}/auth.json"`

export const OWNERS_CODEX_HOME = '$HOME/.codex'

const AWK_WITHOUT_HEADER_COMMENT = `function without_header_comment(t) {
  gsub(/^[ \\t]+|[ \\t\\r]+$/, "", t)
  if (match(t, /^\\[("([^"\\\\]|\\\\.)*"|\\047[^\\047]*\\047|[A-Za-z0-9_. \\t-])*\\]/) && substr(t, RLENGTH + 1) ~ /^[ \\t]*#/) return substr(t, 1, RLENGTH)
  return t
}`

// CODEX§15 CODEX§16
const READ_THE_OWNERS_OWN_CODEX_FILES = `o="${OWNERS_CODEX_HOME}" k="${REMOTE_CODEX_HOME}"
for f in "$k/AGENTS.md" "$k/config.toml"; do [ -L "$f" ] && [ ! -e "$f" ] && rm -f "$f"; done
if [ -f "$o/AGENTS.md" ] || [ -f "$o/config.toml" ]; then mkdir -p "$k" && chmod 700 "$k"; fi
if [ -f "$o/AGENTS.md" ] && [ ! -e "$k/AGENTS.md" ] && [ ! -L "$k/AGENTS.md" ]; then ln -s "$o/AGENTS.md" "$k/AGENTS.md"; fi
if [ -f "$o/config.toml" ] && [ -w "$o/config.toml" ] && [ -w "$o" ] && [ ! -L "$k/config.toml" ]; then
  m="$k/config.toml.moving.$$"
  mv "$k/config.toml" "$m" 2>/dev/null
  if [ -L "$m" ]; then
    rm -f "$m"
  elif [ -f "$m" ]; then
    if awk '${AWK_WITHOUT_HEADER_COMMENT}
{ t = without_header_comment($0) }
FILENAME == ARGV[1] { have[t] = 1; next }
t ~ /^\\[/ { keep = t ~ /^\\[projects\\./ && !(t in have); if (keep) have[t] = 1 }
keep' "$o/config.toml" "$m" > "$m.projects" && { [ ! -s "$m.projects" ] || { echo; cat "$m.projects"; } >> "$o/config.toml"; }; then
      mv "$m" "$k/config.toml.before-shared"
    else
      mv "$m" "$k/config.toml"
    fi
    rm -f "$m.projects"
  fi
  [ -e "$k/config.toml" ] || ln -s "$o/config.toml" "$k/config.toml" 2>/dev/null
fi`

const FILES_NAMED_TO_ONE_LN = 500

// ADR-0039 CODEX§15 CODEX§16 CODEX§47
const SHARE_THE_SESSIONS_WITH_THE_OWNERS_OWN_CODEX = `also_in() {
  [ -z "$({ cd "$1" && find . -type d -exec sh -c 'to="$1"; shift
name_them_there() {
  [ $# = 0 ] || ln "$@" "$t/" 2>/dev/null
  for f; do [ "$f" -ef "$t/\${f##*/}" ] || return 1; done
}
give_up() { echo "$f"; exit; }
for d; do
  t="$to/$d" f="$d"
  [ ! "$d" -ef "$t" ] || give_up
  [ -d "$t" ] || mkdir "$t" 2>/dev/null || [ -d "$t" ] || give_up
  set --
  for f in "$d"/* "$d"/.[!.]*; do
    [ -f "$f" ] && [ ! -L "$f" ] || continue
    there="$t/\${f##*/}"
    if [ ! -e "$there" ]; then
      set -- "$@" "$f"
      [ $# -lt ${FILES_NAMED_TO_ONE_LN} ] || { name_them_there "$@" || give_up; set --; }
    elif [ ! "$f" -ef "$there" ] && [ "\${f%.lock}" = "$f" ] && [ ! "$there" -nt "$f" ]; then
      ln "$f" "$there.new.$$" && mv "$there" "$there.older.$$" && mv "$there.new.$$" "$there" || give_up
    fi
  done
  name_them_there "$@" || give_up
done' sh "$2" {} + || echo failed; } 2>&1)" ]
}
only_in() {
  { cd "$1" && find . ! -type d -exec sh -c 'to="$1"; shift
for f; do [ "$f" -ef "$to/$f" ] || [ "\${f%.lock}" != "$f" ] || echo "$f"; done' sh "$2" {} + || echo failed; } 2>&1
}
drop_what_is_also_in() {
  [ -n "$(only_in "$1" "$2")" ] || { rm -rf "$1"; return; }
  (cd "$1" && find . -type f -exec sh -c 'to="$1"; shift
for f; do [ ! "$f" -ef "$to/$f" ] || rm -f "$f"; done' sh "$2" {} +)
  mv "$1" "$own.older.$$" 2>/dev/null
}
every_file_can_go_to() {
  trial="$2/.koloft-join.$$"
  mkdir "$trial" 2>/dev/null && also_in "$1" "$trial"
  can=$?
  rm -rf "$trial"
  return $can
}
drop_trials_that_broke_off() {
  for trial in "$1"/.koloft-join.*; do
    [ ! -d "$trial" ] || kill -0 "\${trial##*.}" 2>/dev/null || rm -rf "$trial"
  done
}
can_write_all_of() {
  [ -z "$(find "$1/" -name '.koloft-join.*' -prune -o -type d -exec sh -c 'for d; do [ -w "$d" ] || echo "$d"; done' sh {} + 2>&1)" ]
}
is_shared() { [ -L "$own" ] || [ "$own" -ef "$shared" ]; }
share_sessions() {
  for n in thread-writer-locks sessions archived_sessions generated_images; do
    (umask 077; mkdir -p "$k" "$o/$n") 2>/dev/null || return 0
    drop_trials_that_broke_off "$o/$n"
    [ -L "$k/$n" ] || { can_write_all_of "$o/$n" && chmod 700 "$o/$n" 2>/dev/null; } || return 0
  done
  for n in thread-writer-locks sessions archived_sessions generated_images; do
    own="$k/$n" shared="$o/$n"
    for try in 1 2 3 4 5; do
      ! is_shared || break
      if [ -d "$own" ]; then
        every_file_can_go_to "$own" "$shared" && also_in "$own" "$shared" && mv "$own" "$own.moved.$$.$try" 2>/dev/null || return 0
      fi
      ln -sn "$shared" "$own" 2>/dev/null
      is_shared || rm -f "$own/$n"
    done
    is_shared || return 0
    for left in "$own".moved.*; do
      if [ -L "$left" ]; then
        rm -f "$left"
      elif [ -d "$left" ] && also_in "$left" "$shared"; then
        drop_what_is_also_in "$left" "$shared"
      fi
    done
  done
}
share_sessions`

// CODEX§16 CODEX§17
const LINK_THE_OWNERS_OWN_SKILLS = `also_in_agents() { [ -e "$HOME/.agents/skills/$1" ]; }
for f in "$H/skills"/*; do
  [ -L "$f" ] && { [ ! -e "$f" ] || also_in_agents "\${f##*/}"; } && rm -f "$f"
done
for f in "${OWNERS_CODEX_HOME}/skills"/*; do
  n="\${f##*/}"
  case "$n" in ${KOLOFT_SKILL} | ${KOLOFT_DOCS_SKILL}) continue ;; esac
  [ -d "$f" ] && ! also_in_agents "$n" && [ ! -e "$H/skills/$n" ] && ln -sn "$f" "$H/skills/$n" 2>/dev/null
done`

// CODEX§17
const LINK_THE_OWNERS_OWN_AGENT_ROLES = `owners_roles="${OWNERS_CODEX_HOME}/agents"
if [ ! "$H/agents" -ef "$owners_roles" ]; then
  find "$H/agents" -type l ! -exec test -e {} \\; -exec rm -f {} \\; 2>/dev/null
  (cd "$owners_roles" && find -L . -type f) 2>/dev/null | while IFS= read -r f; do
    own="$H/agents/\${f#./}"
    [ -e "$own" ] || { mkdir -p "\${own%/*}" && ln -s "$owners_roles/\${f#./}" "$own"; } 2>/dev/null
  done
fi`

const COPIED_FROM_THE_OWNER = 'owners-'

// CODEX§17
const COPY_THE_OWNERS_OWN_COMMAND_RULES = `codex_reads() { [ -f "$1" ] && [ ! -L "$1" ]; }
stop_without_the_rules_in() {
  echo "[Koloft] Codex was not started, as your command rules in $1 could not be copied and a command they forbid could run. Check that you may open it there (the line above says more), then start the session again."
  exit 3
}
owners_rules="${OWNERS_CODEX_HOME}/rules"
if [ ! "$H/rules" -ef "$owners_rules" ]; then
  for d in "${OWNERS_CODEX_HOME}" "$owners_rules"; do
    [ ! -d "$d" ] || (cd "$d" && ls) >/dev/null || stop_without_the_rules_in "$d"
  done
  for f in "$owners_rules"/*.rules "$owners_rules"/.[!.]*.rules; do
    codex_reads "$f" || continue
    own="$H/rules/${COPIED_FROM_THE_OWNER}\${f##*/}"
    mkdir -p "$H/rules" && cp "$f" "$own.$$" && mv -f "$own.$$" "$own" || stop_without_the_rules_in "$f"
  done
  for f in "$H/rules/${COPIED_FROM_THE_OWNER}"*.rules; do
    codex_reads "$owners_rules/\${f##*/${COPIED_FROM_THE_OWNER}}" || rm -f "$f"
  done
fi`

export const NO_CODEX_CONFIG_THERE = 'no config there'

// CODEX§16
export const CODEX_THERE_BEFORE_THE_OWNERS_CONFIG_IS_READ = `d=$(cd "$2" 2>/dev/null && pwd -P)
printf '%s\\n' "$d"
until [ -z "$d" ] || [ -f "$d/.codex/config.toml" ] || { [ "$d" != "$HOME" ] && [ -d "$d/.codex/rules" ]; }; do d="\${d%/*}"; done
printf '%s\\n' "$d"
[ -n "$d" ] || [ -f "${OWNERS_CODEX_HOME}/config.toml" ] || [ -f "${REMOTE_CODEX_HOME}/config.toml" ] || { echo '${NO_CODEX_CONFIG_THERE}'; exit 0; }
${REMOTE_ENV_LINES}
${CODEX_FIRST_ON_PATH}
command -v codex >/dev/null 2>&1 && exit 0
${ENSURE_CODEX_SH}`

// CODEX§16 PLATFORM§33
const pathOfALoginShell = (loginShell: string): string =>
  `login_path="" said="$(mktemp)" && {
KOLOFT_CODEX_PATH_FILE="$said" ${loginShell} 'printf %s "$PATH" > "$KOLOFT_CODEX_PATH_FILE"' </dev/null >/dev/null 2>&1
login_path="$(cat "$said")"
rm -f "$said"
}
[ -n "$login_path" ] && PATH="$PATH:$login_path"`

const BASH_LOGIN_PATH_WHEN_THE_USERS_SHELL_GAVE_NONE = pathOfALoginShell('bash -lc')

const FIND_CODEX_ON_THE_USERS_OWN_PATH_TOO = `${CODEX_FIRST_ON_PATH}
command -v codex >/dev/null 2>&1 || {
${pathOfALoginShell('"${SHELL:-/bin/sh}" -lic')}
}`

const REPLY_LANGUAGE_FILE = 'codex-reply-language.sh'
const REPLY_LANGUAGE_IN_BASH = 'codex-reply-language.bash'

// CODEX§27
export function replyLanguageFiles(script: string): Record<string, string> {
  return {
    [REPLY_LANGUAGE_FILE]: `exec bash "$(dirname "$0")/${REPLY_LANGUAGE_IN_BASH}" "$@"\n`,
    [REPLY_LANGUAGE_IN_BASH]: script
  }
}

export const codexMachinePackage: AgentMachinePackage = {
  filesForTheMachinePackage: () => ({
    [ENSURE_CODEX_FILE]: ENSURE_CODEX_SH,
    [KEEPER_FILE]: KEEPER_JS,
    ...replyLanguageFiles(CODEX_REPLY_LANGUAGE_SCRIPT),
    [`${UTIL_BIN_DIR}${agent.command}`]: utilTerminalGuard(
      agent.command,
      CODEX_UTIL_TERMINAL_REFUSAL
    )
  }),
  ensureOnTheMachine: null
}

const SET_CONFIG_TABLE_LINE = `set_table_line() (
  umask 077
  koloft_config="$H/config.toml"
  [ -L "$koloft_config" ] && koloft_config=$(realpath "$koloft_config" 2>/dev/null || readlink -f "$koloft_config" 2>/dev/null || readlink "$koloft_config")
  koloft_tmp="$koloft_config.koloft.$$"
  touch "$koloft_config" && h="$1" l="$2" k="$3" awk '${AWK_WITHOUT_HEADER_COMMENT}
NR == 1 && /\\r$/ { e = "\\r" }
{ t = without_header_comment($0) }
t ~ /^\\[/ { s = 0; d = 0 }
d { next }
t == ENVIRON["h"] && f { d = 1; next }
t == ENVIRON["h"] && ENVIRON["k"] == "" { f = 1; print; next }
t == ENVIRON["h"] { sub(/\\r$/, ""); print $0 e; print ENVIRON["l"] e; s = 1; f = 1; next }
s && t ~ ENVIRON["k"] { next }
{ print }
END { if (!f) printf "%s\\n%s\\n%s\\n", e, ENVIRON["h"] e, ENVIRON["l"] e }' "$koloft_config" > "$koloft_tmp" && { cmp -s "$koloft_tmp" "$koloft_config" || mv "$koloft_tmp" "$koloft_config"; }
  rm -f "$koloft_tmp"
)
`

const TRUSTED_FOLDER_LINE = 'trust_level = "trusted"'

// CODEX§11 CODEX§27 ADR-0026
export function trustLines(folders: string[], hooks: { key: string; hash: string }[]): string {
  const folderLines = folders.map(
    (dir) =>
      `if d=$(cd ${shq(dir)} 2>/dev/null && pwd -P); then set_table_line "[projects.\\"$(printf '%s' "$d" | sed 's/[\\\\"]/\\\\&/g')\\"]" ${shq(TRUSTED_FOLDER_LINE)} '^trust_level[ \\t]*='; fi\n`
  )
  const hookLines = hooks.map(
    ({ key, hash }) =>
      `set_table_line ${shq(hookStateHeader(key))} ${shq(trustedHashLine(hash))} '^trusted_hash[ \\t]*='\n`
  )
  const lines = [...folderLines, ...hookLines]
  return lines.length ? SET_CONFIG_TABLE_LINE + lines.join('') : ''
}

// ADR-0031
export function ownerWordsLines(ownerWords: string): string {
  return Object.entries(handedOverOwnerWordsFiles(ownerWords))
    .map(([suffix, text]) => `printf '%s' ${shq(text)} > "$S.said${suffix}"\n`)
    .join('')
}

// ADR-0028
const sentWordsLines = (tabId: string, sentWords: string): string =>
  `mkdir -p "${REMOTE_HOOK_DIR}"\nprintf '%s' ${shq(sentWords)} >> "${remoteSentWordsFile(tabId)}"\n`

// ADR-0063
const standingLines = (tabId: string, standing: StandingInstructions): string =>
  `mkdir -p "${REMOTE_HOOK_DIR}"\n${Object.entries(standingFiles(standing))
    .map(([suffix, text]) => `printf '%s' ${shq(text)} > "${REMOTE_HOOK_DIR}/${tabId}${suffix}"\n`)
    .join('')}`

// ADR-0063 ADR-0039
const renewStandingFilesOfTheTabThatStartedTheServer = (
  standing: StandingInstructions,
  suffixes: string[]
): string =>
  `h="${REMOTE_HOOK_DIR}/$(cat "$S.started-by" 2>/dev/null)"\nif [ -f "$h${LAUNCHED_WITH_SUFFIX}" ]; then\n${suffixes
    .map(
      (suffix) =>
        `printf '%s' ${shq(standingFiles(standing)[suffix])} > "$h${suffix}.$$" && mv -f "$h${suffix}.$$" "$h${suffix}"\n`
    )
    .join('')}fi\n`

// ADR-0063
export function renewStandingScript(
  instance: string,
  serverKey: string,
  standing: StandingInstructions
): string {
  assertSafeNames(instance, serverKey)
  return `S="${serversDir(instance)}/${serverKey}"\n${renewStandingFilesOfTheTabThatStartedTheServer(standing, [LAUNCHED_WITH_SUFFIX, STANDING_SUFFIX])}`
}

// ADR-0039 CODEX§16 CODEX§17
export function codexTabScript(s: CodexTabSpec): string {
  assertSafeNames(s.tabId, s.serverKey, s.instance, s.machineName, ...Object.keys(s.env))
  const exports = Object.entries(s.env)
    .map(([k, v]) => `  ${k}=${shq(v)}; export ${k}\n`)
    .join('')
  const config = [
    ...[...s.config, NO_LOGIN_SHELL, LOGIN_KEPT_IN_MEMORY_ONLY].map((c) => `-c ${shq(c)}`),
    ...(s.agentTools
      ? [`-c "sandbox_workspace_write.writable_roots=[\\"${REMOTE_HOOK_DIR}\\"]"`]
      : [])
  ].join(' ')
  const serve = `codex app-server --listen "unix://$S.sock" ${config}`
  const ownerWords = s.ownerWords
    ? `if [ ! -e "$S.said" ]; then\n${ownerWordsLines(s.ownerWords)}fi\n`
    : ''
  const skill = `${skillsFromMachineLine('$H/skills', '$M', { docs: s.docsSkill, koloft: s.agentTools })}\n`
  // CODEX§16 PLATFORM§33
  const loginPathToo = s.loginPath
    ? `PATH="$PATH":${shq(s.loginPath)}`
    : BASH_LOGIN_PATH_WHEN_THE_USERS_SHELL_GAVE_NONE
  return `#!/bin/sh
M="${remoteMachineDir(s.machineName)}"
${REMOTE_ENV_LINES}
${sourceTabPass(s.tabId)}
S="${serversDir(s.instance)}/${s.serverKey}"
stop_here_if_its_server_runs() {
[ -S "$S.sock" ] && kill -0 "$(cat "$S.pid" 2>/dev/null)" 2>/dev/null || return 0
${s.standing ? renewStandingFilesOfTheTabThatStartedTheServer(s.standing, [STANDING_SUFFIX]) : ''}[ "$2" = ${START_AGAIN} ] && exit ${THE_SERVER_STILL_RUNS_EXIT}
exit 0
}
stop_here_if_its_server_runs "$@"
${ONE_TAB_AT_A_TIME_INSTALLS_AND_STARTS}
stop_here_if_its_server_runs "$@"
${KNOWN_BAD_CODEX_ENV}=${shq(s.knownBadVersions.join(' '))} sh "$M/${ENSURE_CODEX_FILE}" ${shq(s.version)} || exit $?
${CODEX_FIRST_ON_PATH}
H="${REMOTE_CODEX_HOME}"
mkdir -p "$H" "${serversDir(s.instance)}" && chmod 700 "$H" "${serversDir(s.instance)}" || exit 3
${REMOVE_THE_LOGIN_AN_OLDER_KOLOFT_LEFT}
${READ_THE_OWNERS_OWN_CODEX_FILES}
${SHARE_THE_SESSIONS_WITH_THE_OWNERS_OWN_CODEX}
${browserRulesLine(s.browserControl)}
${skill}${LINK_THE_OWNERS_OWN_SKILLS}
${LINK_THE_OWNERS_OWN_AGENT_ROLES}
${COPY_THE_OWNERS_OWN_COMMAND_RULES}
cd ${shq(s.cwd)} || exit 3
${trustLines(s.trust, s.hookTrust)}if [ "$2" = ${START_AGAIN} ]; then
  rm -f "$S.sock" "$S.pid" "$S.log" "$S.keeper" "$S.thread" "$S.started-by"
else
  rm -f "$S".* "${REMOTE_HOOK_DIR}/${s.serverKey}${SHELL_WROTE_SUFFIX}"
${s.sentWords ? sentWordsLines(s.tabId, s.sentWords) : ''}fi
${s.foldersHeld ? `printf '%s\\n' ${s.foldersHeld.map(shq).join(' ')} > "$S.held"\n` : ''}${ownerWords}${s.standing ? standingLines(s.tabId, s.standing) : ''}${loginPathToo}
stopped_for_good() { [ -e "${serversDir(s.instance)}/${STOPPED_FOR_GOOD_PREFIX}${s.serverKey}" ]; }
stopped_for_good && exit 6
trap '' HUP
(
${exports}  CODEX_HOME="$H"; PATH="${SESSION_TAB_BIN_DIRS}:$PATH"; export CODEX_HOME PATH
  ${CODEX_REPLY_LANGUAGE_ENV}="$M/${REPLY_LANGUAGE_FILE}"; ${CODEX_SAID_ENV}="$S.said"; ${NOTICE_ENV}="${remoteNoticeFile(s.tabId)}"
  ${CODEX_SHELL_WROTE_ENV}="${REMOTE_HOOK_DIR}/${s.serverKey}${SHELL_WROTE_SUFFIX}"; ${CODEX_SENT_WORDS_ENV}="${remoteSentWordsFile(s.tabId)}"
  export ${CODEX_REPLY_LANGUAGE_ENV} ${CODEX_SAID_ENV} ${NOTICE_ENV} ${CODEX_SHELL_WROTE_ENV} ${CODEX_SENT_WORDS_ENV}
  ${OWNING_TAB_ENV}=${s.tabId}; export ${OWNING_TAB_ENV}
  command -v setsid >/dev/null 2>&1 && exec setsid nohup ${serve}
  exec nohup ${serve}
) </dev/null >"$S.log" 2>&1 &
echo $! > "$S.pid"
if stopped_for_good; then kill -s KILL $! 2>/dev/null; rm -f "$S".*; exit 6; fi
trap - HUP
printf %s ${s.tabId} > "$S.started-by"
i=0
while [ ! -e "$S.sock" ]; do
  i=$((i + 1))
  if [ "$i" -gt ${SERVER_START_TRIES} ] || ! kill -0 "$(cat "$S.pid")" 2>/dev/null; then
    echo '[Koloft] Codex did not start on this machine:'; tail -n 20 "$S.log"; exit 5
  fi
  sleep 0.1
done
give_up_the_turn
keeper() { node "$M/${KEEPER_FILE}" "$S" ${s.keeperRestMs}; }
command -v setsid >/dev/null 2>&1 && keeper() { setsid node "$M/${KEEPER_FILE}" "$S" ${s.keeperRestMs}; }
command -v node >/dev/null 2>&1 && (trap '' HUP; keeper </dev/null >/dev/null 2>&1 &)
i=0
while command -v node >/dev/null 2>&1 && [ ! -s "$S.keeper" ] && [ "$i" -lt ${TRIES_UNTIL_THE_KEEPER_LEFT_THE_LOGIN} ]; do i=$((i + 1)); sleep 0.1; done
exit 0
`
}

export interface CodexLaunchLineSpec {
  host: string
  sshOptions: string[]
  tabFilesPushed: string
  tabId: string
  tui: string[]
}

// PLATFORM§33
// ADR-0039 ADR-0052
// PLATFORM§101
export function startTheTabServerAgainCmd(tabId: string): string {
  assertSafeNames(tabId)
  return remoteShCommand(
    `IFS= read -r p; ${TAB_PASS_ENV}="$p"; export ${TAB_PASS_ENV}; o="$(mktemp)"; sh "${remoteTabPath('$1')}.sh" start ${START_AGAIN} </dev/null >"$o" 2>&1; c=$?; [ "$c" = 0 ] || cat "$o"; rm -f "$o"; exit "$c"`,
    [tabId]
  )
}

export function codexLaunchLine(s: CodexLaunchLineSpec): string {
  const start = `ssh -tt ${s.sshOptions.join(' ')} ${shq(s.host)} "sh \\"\\$HOME/.koloft/tabs/${s.tabId}.sh\\" start"`
  return (
    `${s.tabFilesPushed}${start}; c=$?; [ "$c" = 0 ] || { echo "[Koloft] Codex did not start on the machine (exit $c) — see above"; exit "$c"; }; ` +
    `clear; exec ${s.tui.map(shq).join(' ')}`
  )
}

// CODEX§16
const KEPT_BY_ITS_KEEPER = `case "$(ps -p "$(cat "$D/$k.keeper" 2>/dev/null)" -o args= 2>/dev/null)" in *"/${KEEPER_FILE} $D/$k "*) true ;; *) false ;; esac`

const ITS_OWN_SERVER = `[ "$(ps -o uid= -p "$p" 2>/dev/null | tr -d ' ')" = "$(id -u)" ] && case "$(ps -o args= -p "$p" 2>/dev/null)" in *"app-server --listen unix://$D/$k.sock"*) true ;; *) false ;; esac`

const STOP_SERVER_FN = `tree_of() {
  ps -eo pid=,ppid= | awk -v r="$1" '{ p[$1] = $2 } END { s[r] = 1; do { c = 0; for (x in p) if (!(x in s) && (p[x] in s)) { s[x] = 1; c = 1 } } while (c); for (x in s) print x }'
}
any_alive() {
  for x in $all; do
    case "$(ps -o stat= -p "$x" 2>/dev/null | tr -d ' ')" in ''|Z*) ;; *) return 0 ;; esac
  done
  return 1
}
signal_and_wait() {
  kill -s "$1" $all 2>/dev/null
  n=0
  while [ "$n" -lt "$2" ] && any_alive; do sleep 0.2; n=$((n+1)); done
}
stop_one() {
  p="$D/$1.pid"
  if [ -f "$p" ]; then
    pid=$(cat "$p")
    case "$(ps -p "$pid" -o args= 2>/dev/null)" in
      *app-server*|*/.koloft/tabs/*".sh start"*)
        all=$(tree_of "$pid")
        signal_and_wait TERM 6
        signal_and_wait KILL 10 ;;
    esac
  fi
  k="$1"; ${KEPT_BY_ITS_KEEPER} && kill "$(cat "$D/$k.keeper")" 2>/dev/null
  rm -f "$D/$1".*
}`

// ADR-0039
export function noteThreadBesideTheServerCmd(
  instance: string,
  serverKey: string,
  threadId: string
): string {
  assertSafeNames(instance, serverKey)
  return remoteShCommand(
    `f="${serversDir(instance)}/$1.thread"; [ -S "${serversDir(instance)}/$1.sock" ] || exit 0; grep -qxF "$2" "$f" 2>/dev/null || printf '%s\\n' "$2" >> "$f"`,
    [serverKey, threadId]
  )
}

export function stopCodexServerNobodyKeepsCmd(instance: string, tabId: string): string {
  assertSafeNames(instance, tabId)
  return remoteShCommand(
    `D="${serversDir(instance)}"
${STOP_SERVER_FN}
k="$1"; ${KEPT_BY_ITS_KEEPER} || stop_one "$1"
exit 0`,
    [tabId]
  )
}

export function stopCodexServerCmd(instance: string, ...serverKeys: string[]): string {
  assertSafeNames(instance, ...serverKeys)
  return remoteShCommand(
    `trap '' HUP PIPE\nD="${serversDir(instance)}"\n${STOP_SERVER_FN}\nmkdir -p "$D"\nfor each; do (: > "$D/${STOPPED_FOR_GOOD_PREFIX}$each") 2>/dev/null; stop_one "$each" & done\nwait\nexit 0`,
    serverKeys
  )
}

export function sweepCodexServersCmd(instance: string): string {
  assertSafeNames(instance)
  return remoteAnswerCommand(
    `D="${serversDir(instance)}"\n${STOP_SERVER_FN}\n` +
      `for p in "$D"/*.pid; do [ -f "$p" ] || continue; k="$(basename "$p" .pid)"; if ${KEPT_BY_ITS_KEEPER}; then echo "$k"; else stop_one "$k"; fi; done\n` +
      `find "$D" -name '${STOPPED_FOR_GOOD_PREFIX}*' -mmin +${A_START_STILL_ON_ITS_WAY_LASTS_AT_MOST_MIN} -delete 2>/dev/null\nexit 0`
  )
}

export const HELD_FOLDER = 'held='

// ADR-0039 ADR-0069 CODEX§47 PLATFORM§100
export function serverOfThreadCmd(instance: string, threadId: string): string {
  assertSafeNames(instance)
  return remoteAnswerCommand(
    `D="${serversDir(instance)}"\nfor t in "$D"/*.thread; do [ -f "$t" ] || continue; k="$(basename "$t" .thread)"; grep -qxF "$1" "$t" && [ -S "$D/$k.sock" ] && ${KEPT_BY_ITS_KEEPER} && { echo "$k"; sed 's/^/${HELD_FOLDER}/' "$D/$k.held" 2>/dev/null; p="$(cat "$D/$k.pid" 2>/dev/null)"; ${ITS_OWN_SERVER} || exit 0; { [ -r "/proc/$p/environ" ] && tr '\\0' '\\n' < "/proc/$p/environ" || ps -E -ww -o command= -p "$p" 2>/dev/null | tr ' ' '\\n'; } | grep -E '^(${TAB_ID_ENV}|${TAB_PASS_ENV})='; exit 0; }; done\nexit 0`,
    [threadId]
  )
}

// CODEX§16
const EXITS_0_WHEN_A_CODEX_HOME_IS_THERE = `[ -d "${REMOTE_CODEX_HOME}" ] && exit 0
[ -d "${OWNERS_CODEX_HOME}/sessions" ] || exit 1
${FIND_CODEX_ON_THE_USERS_OWN_PATH_TOO}
${VERSION_OF_THE_CODEX_THERE}
[ -n "$there" ] && ${IS_NO_OLDER_THAN_KOLOFT_NEEDS}`

export const HAS_CODEX_HOME_CMD = remoteShCommand(EXITS_0_WHEN_A_CODEX_HOME_IS_THERE)

// CODEX§11
export function realDirAndConfigCmd(dir: string): string {
  return remoteAnswerCommand(
    `cd "$1" 2>/dev/null && pwd -P || exit 1\ncat "${REMOTE_CODEX_HOME}/config.toml" 2>/dev/null\nexit 0`,
    [dir]
  )
}

const SIDE_SERVER = 'side'

const SIDE_APP_SERVER = 'codex app-server --stdio -c check_for_update_on_startup=false'

// ADR-0039 CODEX§16
export function machineAppServerCmd(instance: string, first = ''): string {
  assertSafeNames(instance)
  return remoteAnswerCommand(
    `${first}D="${serversDir(instance)}"\n${STOP_SERVER_FN}\n` +
      `mkdir -p "$D" && chmod 700 "$D" || exit 3\n${REMOVE_THE_LOGIN_AN_OLDER_KOLOFT_LEFT}\n${READ_THE_OWNERS_OWN_CODEX_FILES}\n${SHARE_THE_SESSIONS_WITH_THE_OWNERS_OWN_CODEX}\n` +
      `stop_one ${SIDE_SERVER}\necho $$ > "$D/${SIDE_SERVER}.pid"\n` +
      `${FIND_CODEX_ON_THE_USERS_OWN_PATH_TOO}\nCODEX_HOME="${REMOTE_CODEX_HOME}"; export CODEX_HOME\nexec ${SIDE_APP_SERVER}`
  )
}

export const NO_CODEX_HOME_EXIT = 44

// CODEX§16
export function appServerWhereACodexHomeIsCmd(instance: string): string {
  return machineAppServerCmd(
    instance,
    `( ${EXITS_0_WHEN_A_CODEX_HOME_IS_THERE} ) </dev/null >/dev/null || exit ${NO_CODEX_HOME_EXIT}\n`
  )
}

// CODEX§16 CODEX§47
export const READS_WITHOUT_HOLDING_CMD = remoteAnswerCommand(`h="$(mktemp -d)" || exit 3
trap 'rm -rf "$h"' EXIT
trap 'exit 1' HUP INT TERM
for n in sessions archived_sessions config.toml; do ln -s "${REMOTE_CODEX_HOME}/$n" "$h/$n"; done
${FIND_CODEX_ON_THE_USERS_OWN_PATH_TOO}
CODEX_HOME="$h" ${SIDE_APP_SERVER}`)

// ADR-0039 CODEX§16
export function proxyCmd(instance: string, tabId: string): string {
  assertSafeNames(instance, tabId)
  return remoteAnswerCommand(
    `${CODEX_FIRST_ON_PATH}\nexec codex app-server proxy --sock "${serversDir(instance)}/${tabId}.sock"`
  )
}

export type LoginParams = Record<string, unknown> & { accessToken?: string }

export interface MachineLogin {
  params(): Promise<LoginParams | undefined>
  refreshed(stale: string | undefined): Promise<LoginParams>
}

export type ServerStartedAgain = 'started' | 'still-runs' | { failed: string } | 'machine-unreached'

export type NewThreadsRunWith = Partial<Permissions> & { approver?: string }

export interface MachineUpstreamOptions {
  connect(): ChildProcessWithoutNullStreams
  login: MachineLogin
  macCwd: string
  machineCwd(): string
  threadOnScreen(): string | undefined
  newThreadsRunWith: NewThreadsRunWith
  beforeAThreadOpens: BeforeAThreadOpens
  rejoined(): void
  stopServer(): Promise<void>
  startServerAgain(): Promise<ServerStartedAgain>
  maxFrameBytes: number
  report(error: Error): void
}

const OWN_ID_PREFIX = 'koloft-m-'
const RECONNECT_FIRST_MS = 1000
const RECONNECT_LONGEST_MS = 30_000
const LOGIN_ANSWERS_WITHIN_MS = 20_000
const OWN_REQUEST_ANSWERS_WITHIN_MS = 15_000
const A_NEW_SERVER_OPENS_A_LONG_THREAD_WITHIN_MS = 120_000
const STDERR_KEPT_BYTES = 2000
// CODEX§34
const A_DEAD_SERVER_SHOWS_WITHIN_MS = 10_000
const AN_ENDED_LINE_EXITS_WITHIN_MS = 2000

const noLongerRunning = (said: string): Error => {
  const why = said.trim().split('\n').at(-1)?.trim()
  return new Error(`Codex on the machine is no longer running${why ? `: ${why}` : ''}`)
}

const isInitialized = (line: string | Buffer): boolean =>
  line.includes('"initialized"') && record(JSON.parse(line.toString())).method === 'initialized'

const withParams = (
  raw: string | Buffer,
  method: string,
  changed: (params: Record<string, unknown>) => Record<string, unknown>
): string | Buffer => {
  if (!raw.includes(`"${method}"`)) return raw
  const frame = record(JSON.parse(raw.toString()))
  if (frame.method !== method) return raw
  const params = record(frame.params)
  return JSON.stringify({ ...frame, params: { ...params, ...changed(params) } })
}

const PROMPT_METHODS: unknown[] = ['turn/start', 'turn/steer']

interface TypedPrompt {
  id: unknown
  threadId: unknown
  clientId: string
  line: string | Buffer
}

const typedPrompt = (line: string | Buffer): TypedPrompt | undefined => {
  if (!line.includes('"clientUserMessageId"')) return undefined
  const frame = record(JSON.parse(line.toString()))
  const params = record(frame.params)
  return PROMPT_METHODS.includes(frame.method) && typeof params.clientUserMessageId === 'string'
    ? { id: frame.id, threadId: params.threadId, clientId: params.clientUserMessageId, line }
    : undefined
}

const idOfAResume = (line: string | Buffer): unknown => {
  if (!line.includes('"thread/resume"')) return undefined
  const frame = record(JSON.parse(line.toString()))
  return frame.method === 'thread/resume' ? frame.id : undefined
}

const NO_TURN_YET = /^no rollout found for thread id /

// CODEX§16
const refusedForNoTurnYet = (resumed: CodexFrame | undefined): boolean => {
  const refused = record(resumed?.error)
  return refused.code === -32600 && NO_TURN_YET.test(String(refused.message))
}

// CODEX§16
const clientIdsTheThreadHolds = (resumed: CodexFrame | undefined): Set<unknown> | undefined => {
  if (refusedForNoTurnYet(resumed)) return new Set()
  const turns = record(record(resumed?.result).thread).turns
  if (!Array.isArray(turns)) return undefined
  return new Set(
    turns.flatMap((turn) => {
      const items = record(turn).items
      return Array.isArray(items) ? items.map((item) => record(item).clientId) : []
    })
  )
}

// ADR-0039 CODEX§16
export class MachineCodexUpstream implements CodexUpstream {
  readonly ready = Promise.resolve()
  readonly limit: number
  private ws?: WebSocket
  private child?: ChildProcessWithoutNullStreams
  private queue: (string | Buffer)[] | null = []
  private queuedBytes = 0
  private connecting = false
  private tuiJoined = false
  private mayStartTheServerAgain: 'not before it opened' | 'yes' | 'already tried' =
    'not before it opened'
  private signedIn = false
  private stopping?: Promise<void>
  private runningTurns = new Map<string, { turnId?: unknown; endMayHaveBeenMissed: boolean }>()
  private toldOnceTheNewServerIsReached?: TurnOfAReplacedServer
  private onANewServer = false
  private startedAgainAt: number[] = []
  private resumesNotAnswered = new Set<unknown>()
  private sentToken?: string
  private nextOwn = 0
  private own = new Map<string, (frame: CodexFrame | undefined) => void>()
  private promptsNotAnswered = new Map<unknown, TypedPrompt>()
  private resumeOnceItsFirstTurnStarts?: string
  private loginCompleted?: () => void
  private retryMs = RECONNECT_FIRST_MS

  constructor(
    private o: MachineUpstreamOptions,
    private frame: (read: ReadFrame) => void,
    private failure: (error: Error) => void,
    private serverReplaced: (itsTurn: TurnOfAReplacedServer) => void
  ) {
    this.limit = o.maxFrameBytes
  }

  write(raw: string | Buffer): void {
    if (this.stopping) throw new Error('Codex connection is closed')
    const line = this.withPermissionsANewThreadLeavesOut(this.withMachineCwd(raw))
    if (this.queue) {
      this.queuedBytes += Buffer.byteLength(line)
      if (this.queuedBytes > this.limit * 2)
        throw new Error('Codex input queue exceeds the size limit')
      this.queue.push(line)
      this.connect()
      return
    }
    this.sendSigningInAfterInitialized(line)
  }

  private sendSigningInAfterInitialized(line: string | Buffer): boolean {
    const prompt = typedPrompt(line)
    this.send(line)
    if (prompt) this.promptsNotAnswered.set(prompt.id, prompt)
    const resume = idOfAResume(line)
    if (resume !== undefined) this.resumesNotAnswered.add(resume)
    if (this.signedIn || !isInitialized(line)) return false
    this.tuiJoined = true
    this.onANewServer = false
    this.queue ??= []
    void this.signIn().then(() => {
      if (!this.stopping && this.ws) this.release()
    })
    return true
  }

  // CODEX§34
  newScreen(): void {
    this.tuiJoined = false
    this.queue = []
    this.queuedBytes = 0
    this.promptsNotAnswered.clear()
    this.resumesNotAnswered.clear()
    this.endsMayBeMissedFromNowOn()
    this.ws?.terminate()
  }

  stop(): Promise<void> {
    this.stopping ??= (async () => {
      for (const answer of this.own.values()) answer(undefined)
      this.own.clear()
      if (this.child) markEndedByKoloft(this.child)
      this.ws?.terminate()
      this.child?.kill('SIGTERM')
      await this.o.stopServer().catch((error) => this.o.report(asError(error)))
    })()
    return this.stopping
  }

  // CODEX§16
  private withMachineCwd(raw: string | Buffer): string | Buffer {
    return withParams(raw, 'command/exec', ({ cwd }) =>
      cwd === this.o.macCwd ? { cwd: this.o.machineCwd() } : {}
    )
  }

  // ADR-0065 CODEX§11
  private withPermissionsANewThreadLeavesOut(raw: string | Buffer): string | Buffer {
    const { approval, sandbox, approver } = this.o.newThreadsRunWith
    return withParams(raw, 'thread/start', (named) =>
      named.ephemeral === true
        ? {}
        : {
            ...(approval && named.approvalPolicy == null && { approvalPolicy: approval }),
            ...(approver && named.approvalsReviewer == null && { approvalsReviewer: approver }),
            ...(sandbox && named.sandbox == null && named.permissions == null && { sandbox })
          }
    )
  }

  private send(line: string | Buffer): void {
    const ws = this.ws
    if (!ws || ws.readyState !== WebSocket.OPEN) throw new Error('Codex connection is closed')
    if (ws.bufferedAmount > this.limit * 2)
      throw new Error('Codex input queue exceeds the size limit')
    ws.send(line, { binary: false })
  }

  private release(): void {
    const queued = this.queue ?? []
    this.queue = null
    this.queuedBytes = 0
    for (let i = 0; i < queued.length; i++) {
      if (this.ws?.readyState !== WebSocket.OPEN) {
        this.queue = queued.slice(i)
        return
      }
      if (this.sendSigningInAfterInitialized(queued[i])) {
        this.queue = queued.slice(i + 1)
        return
      }
    }
  }

  private async signIn(): Promise<void> {
    const params = await this.o.login.params().catch((error) => {
      this.o.report(asError(error))
      return undefined
    })
    if (params) {
      this.sentToken = params.accessToken
      const completed = new Promise<void>((resolve) => {
        this.loginCompleted = resolve
        setTimeout(resolve, LOGIN_ANSWERS_WITHIN_MS).unref?.()
      })
      void this.ownRequest('account/login/start', params)
      await completed
      this.loginCompleted = undefined
    }
    this.signedIn = true
  }

  private ownRequest(
    method: string,
    params: unknown,
    withinMs = OWN_REQUEST_ANSWERS_WITHIN_MS
  ): Promise<CodexFrame | undefined> {
    const id = `${OWN_ID_PREFIX}${++this.nextOwn}`
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.own.delete(id)
        resolve(undefined)
      }, withinMs)
      this.own.set(id, (frame) => {
        clearTimeout(timer)
        resolve(frame)
      })
      try {
        this.send(JSON.stringify({ id, method, params }))
      } catch {
        this.own.get(id)?.(undefined)
        this.own.delete(id)
      }
    })
  }

  private async rejoin(): Promise<void> {
    const ws = this.ws
    await this.ownRequest('initialize', KOLOFT_INITIALIZE)
    this.send(JSON.stringify({ method: 'initialized' }))
    await this.signIn()
    // CODEX§21
    const threadId = this.o.threadOnScreen()
    const resume = { threadId, config: { features: FEATURES_OF_A_THREAD_KOLOFT_RESUMES_ITSELF } }
    const resumed = threadId
      ? await this.ownRequest(
          'thread/resume',
          this.onANewServer ? await this.o.beforeAThreadOpens('thread/resume', resume) : resume,
          this.onANewServer ? A_NEW_SERVER_OPENS_A_LONG_THREAD_WITHIN_MS : undefined
        )
      : undefined
    if (this.stopping) return
    if (this.ws !== ws) throw new Error('the line ended before the thread was open again')
    if (this.onANewServer && threadId && !resumed?.result) return this.failure(noLongerRunning(''))
    this.onANewServer = false
    this.resumeOnceItsFirstTurnStarts = refusedForNoTurnYet(resumed) ? threadId : undefined
    this.sendAgainPromptsThatNeverArrived(threadId, resumed)
    this.release()
    this.o.rejoined()
  }

  // CODEX§16
  private sendAgainPromptsThatNeverArrived(
    threadId: string | undefined,
    resumed: CodexFrame | undefined
  ): void {
    if (!this.promptsNotAnswered.size) return
    const arrived = clientIdsTheThreadHolds(resumed)
    for (const [id, prompt] of this.promptsNotAnswered) {
      if (!arrived || prompt.threadId !== threadId || arrived.has(prompt.clientId))
        this.promptsNotAnswered.delete(id)
      else if (this.ws?.readyState === WebSocket.OPEN) this.send(prompt.line)
    }
  }

  // CODEX§16
  private answered(replyTo: unknown, read: ReadFrame): void {
    const prompt = this.promptsNotAnswered.get(replyTo)
    this.promptsNotAnswered.delete(replyTo)
    const threadId = this.resumeOnceItsFirstTurnStarts
    if (!prompt || prompt.threadId !== threadId || read.parse().result === undefined) return
    this.resumeOnceItsFirstTurnStarts = undefined
    void this.ownRequest('thread/resume', { threadId })
  }

  private received(raw: Buffer): void {
    try {
      const read = readFrame(raw)
      if (!read) return
      const { method, replyTo } = read.head
      if (typeof replyTo === 'string' && replyTo.startsWith(OWN_ID_PREFIX)) {
        const answer = this.own.get(replyTo)
        this.own.delete(replyTo)
        this.noteOpened(read.parse())
        if (typeof answer === 'function') answer(read.parse())
        return
      }
      if (replyTo !== undefined) this.answered(replyTo, read)
      // CODEX§47
      if (this.resumesNotAnswered.delete(replyTo)) this.noteOpened(read.parse())
      // CODEX§34
      if (method === 'turn/started' || method === 'turn/completed') {
        const { threadId, turn } = record(read.parse().params)
        this.noteTurn(method === 'turn/started', threadId, record(turn).id)
      }
      // CODEX§16
      if (method === 'account/chatgptAuthTokens/refresh' && read.parse().id !== undefined) {
        void this.answerRefresh(read.parse().id)
        return
      }
      if (method === 'account/login/completed') this.loginCompleted?.()
      this.frame(read)
    } catch (error) {
      this.failure(asError(error))
    }
  }

  private async answerRefresh(id: unknown): Promise<void> {
    try {
      const tokens = await this.o.login.refreshed(this.sentToken)
      this.sentToken = tokens.accessToken
      this.send(JSON.stringify({ id, result: tokens }))
    } catch (error) {
      this.o.report(asError(error))
      try {
        this.send(JSON.stringify({ id, error: { code: -32603, message: asError(error).message } }))
      } catch {}
    }
  }

  private noteTurn(started: boolean, threadId: unknown, turnId?: unknown): void {
    if (typeof threadId !== 'string') return
    const last = this.runningTurns.get(threadId)
    if (started) this.runningTurns.set(threadId, { turnId, endMayHaveBeenMissed: false })
    else if (!turnId || !last?.turnId || last.turnId === turnId) this.runningTurns.delete(threadId)
  }

  private noteOpened(answer: CodexFrame): void {
    const { id, status } = record(record(answer.result).thread)
    this.noteTurn(record(status).type === 'active', id)
  }

  private endsMayBeMissedFromNowOn(): void {
    for (const turn of this.runningTurns.values()) turn.endMayHaveBeenMissed = true
  }

  private turnOfTheDeadServer(): TurnOfAReplacedServer {
    const turn = this.runningTurns.get(this.o.threadOnScreen() ?? '')
    if (!turn) return 'none'
    return turn.endMayHaveBeenMissed ? 'may have ended' : 'cut off'
  }

  private reachedTheNewServer(itsTurn: TurnOfAReplacedServer): void {
    this.toldOnceTheNewServerIsReached = undefined
    this.onANewServer = true
    this.runningTurns.clear()
    this.serverReplaced(itsTurn)
  }

  // ADR-0039 CODEX§34
  private serverDied(refusal: string): void {
    const aKeeperEndsOnlyServersStartedBefore = Date.now() - stopsWhatRestsWithoutKoloftAfterMs()
    this.startedAgainAt = this.startedAgainAt.filter(
      (at) => at > aKeeperEndsOnlyServersStartedBefore
    )
    if (
      this.mayStartTheServerAgain !== 'yes' ||
      this.startedAgainAt.length >= MOST_APP_SERVER_REPLACEMENTS_PER_TAB
    )
      return this.failure(noLongerRunning(refusal))
    this.mayStartTheServerAgain = 'already tried'
    this.connecting = true
    const itsTurn = this.toldOnceTheNewServerIsReached ?? this.turnOfTheDeadServer()
    void this.o.startServerAgain().then(
      (started) => {
        this.connecting = false
        if (this.stopping) return
        if (started === 'machine-unreached') {
          this.mayStartTheServerAgain = 'yes'
          this.toldOnceTheNewServerIsReached = itsTurn
          return this.connectAfterAWhile()
        }
        if (started === 'still-runs') {
          if (this.retryMs < RECONNECT_LONGEST_MS) this.mayStartTheServerAgain = 'yes'
          return this.connectAfterAWhile()
        }
        if (started !== 'started') return this.failure(noLongerRunning(started.failed))
        this.reachedTheNewServer(itsTurn)
        this.startedAgainAt.push(Date.now())
        this.connect()
      },
      (error) => {
        this.connecting = false
        this.failure(asError(error))
      }
    )
  }

  private connectAfterAWhile(): void {
    const wait = this.retryMs
    this.retryMs = Math.min(this.retryMs * 2, RECONNECT_LONGEST_MS)
    setTimeout(() => this.connect(), wait).unref?.()
  }

  private connect(): void {
    if (this.connecting || this.ws || this.stopping) return
    this.connecting = true
    let child: ChildProcessWithoutNullStreams
    try {
      child = this.o.connect()
    } catch (error) {
      this.connecting = false
      this.failure(asError(error))
      return
    }
    this.child = child
    let stderr = ''
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-STDERR_KEPT_BYTES)
    })
    const duplex = Duplex.from({
      readable: answerStreamOf(child.spawnargs.join(' '), child.stdout),
      writable: child.stdin
    })
    const ws = new WebSocket('ws://localhost/', {
      createConnection: () => duplex as unknown as Socket,
      maxPayload: this.limit
    })
    let opened = false
    let lost = false
    let pings: ReturnType<typeof setInterval> | undefined
    ws.on('open', () => {
      opened = true
      // CODEX§34
      pings = setInterval(() => ws.ping(), A_DEAD_SERVER_SHOWS_WITHIN_MS)
      pings.unref?.()
      this.ws = ws
      if (this.mayStartTheServerAgain === 'not before it opened')
        this.mayStartTheServerAgain = 'yes'
      this.connecting = false
      this.retryMs = RECONNECT_FIRST_MS
      if (this.toldOnceTheNewServerIsReached)
        this.reachedTheNewServer(this.toldOnceTheNewServerIsReached)
      const join = this.tuiJoined ? this.rejoin() : Promise.resolve().then(() => this.release())
      void join.then(
        () => {
          this.mayStartTheServerAgain = 'yes'
        },
        (error) => {
          if (this.ws === ws) this.failure(asError(error))
        }
      )
    })
    ws.on('message', (data) => this.received(data as Buffer))
    ws.on('error', () => {})
    const gone = (code: number | null): void => {
      if (lost) return
      lost = true
      clearInterval(pings)
      ws.terminate()
      markEndedByKoloft(child)
      child.kill('SIGTERM')
      if (this.ws === ws) this.ws = undefined
      this.connecting = false
      this.signedIn = false
      this.queue ??= []
      for (const answer of this.own.values()) answer(undefined)
      this.own.clear()
      if (this.stopping) return
      if (opened && sshLinkBroke({ code })) this.endsMayBeMissedFromNowOn()
      if (!opened && !sshLinkBroke({ code })) return this.serverDied(stderr)
      this.connectAfterAWhile()
    }
    ws.on('close', () => {
      if (lost || child.exitCode !== null) return gone(child.exitCode)
      if (this.ws === ws) this.ws = undefined
      this.queue ??= []
      this.connecting = true
      setTimeout(() => gone(child.exitCode), AN_ENDED_LINE_EXITS_WITHIN_MS).unref?.()
    })
    child.on('exit', (code) => gone(code))
    child.on('error', (error) => {
      this.o.report(error)
      gone(null)
    })
  }
}
