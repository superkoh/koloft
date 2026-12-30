import fs from 'fs'
import path from 'path'
import { shq } from '@shared/shellQuote'
import { agentGuide } from '@shared/agentGuide'
import { BACKEND_LABEL } from '@shared/sessionBackend'
import type { BackendId } from '@shared/types'
import { ASSIST_ANSWERS_WITHIN_MS } from './assist'
import { GH_ROUGH_LOOK_FN } from './ghAskFirst'
import { GIT_TIMEOUT_MS } from './gitStatus'
import {
  KOLOFT_IS_RUNNING,
  KOLOFT_PID_FILE_ENV,
  koloftIsRunning,
  NEWID_FN,
  NO_REPLY_ENV,
  REFUSE_A_BACKGROUND_COPY
} from './openShimScript'
import { REMOTE_HOOK_DIR, REMOTE_LAST_LOOK_FILE } from './remote/paths'
import { AN_SSH_CALL_IS_STOPPED_AFTER_MS } from './remote/ssh'
import { TAB_PASS_ENV } from './tabPass'
import { A_NO_AND_THE_WORDS_AFTER_IT_GO_IN_WITHIN_MS } from '@plugins/sessions/main/dialog'
import {
  A_CLOSE_IS_ANSWERED_WITHIN_MS,
  AGENT_SHIM_WAITS_MS,
  COULD_NOT_REACH_KOLOFT,
  GH_VERB,
  SECRET_VERB
} from '@core/command'
import { CONNECTOR_WRITE_ASK_WAIT_MS } from '@core/connector'
import type { PluginManifest } from '@core/plugin'
import { PLUGINS } from '@plugins/list'
import { runtimePluginsWithTestConnector } from './connectors/testConnector'

export type WriteSudoShims = (shimDir: string) => void

const PASS_FIELD = `\\"pass\\":\\"$(jstr "$${TAB_PASS_ENV}")\\",`
const SHIM_POLL_MS = 50

const HEAD = `#!/usr/bin/env bash
: koloft agent shim
jstr() {
  local s=$1
  s=\${s//\\\\/'\\\\'}
  s=\${s//\\"/'\\"'}
  s=\${s//$'\\n'/'\\n'}
  s=\${s//$'\\r'/'\\r'}
  s=\${s//$'\\t'/'\\t'}
  printf '%s' "$s" | LC_ALL=C tr -d '\\001-\\037'
}
`

// PLATFORM§33
const REMOTE_AGENT_SHIM_WAITS_MS = 60_000
const THE_CLOSE_AND_ITS_ANSWER_TRAVEL_WITHIN_MS = 15_000
const REMOTE_POLL_WELL_UNDER_ONE_MIRROR_PULL_MS = 250

// CC§43 CODEX§46 AGY§41
export const OWNER_TYPES_A_SECRET_WITHIN_MS = 9 * 60_000
const SECRET_REPLY_OUTLIVES_THE_ASK_MS = 60_000
// CC§43 CODEX§46 AGY§41
const CONNECTOR_WAIT_REPLY_GRACE_MS = 60_000
const SAFE_SHIM_VERB = /^[a-z0-9-]+$/
// CC§43 CODEX§46 AGY§41
const PAGE_PICTURES_REACH_DISCORD_WITHIN_MS = 10 * 60_000
const GIT_LISTS_AND_ADDS_THE_WORKTREE_WITHIN_MS = 2 * GIT_TIMEOUT_MS
const TODO_ASKS_A_SILENT_MACHINE_FOR_ITS_REPO_THEN_ITS_FILES_WITHIN_MS =
  2 * AN_SSH_CALL_IS_STOPPED_AFTER_MS
const ASSIST_TITLES_AND_GIT_ADDS_THE_WORKTREE_WITHIN_MS =
  ASSIST_ANSWERS_WITHIN_MS + GIT_LISTS_AND_ADDS_THE_WORKTREE_WITHIN_MS

export function verbsWaitingForOwner(plugins: readonly PluginManifest[] = PLUGINS): string[] {
  const seen = new Set<string>()
  const verbs: string[] = []
  for (const plugin of plugins) {
    for (const command of plugin.commands ?? []) {
      if (command.waitsForOwner !== true) continue
      if (!SAFE_SHIM_VERB.test(command.verb)) {
        throw new Error(`Unsafe verb "${command.verb}" in waitsForOwner command.`)
      }
      if (!seen.has(command.verb)) {
        seen.add(command.verb)
        verbs.push(command.verb)
      }
    }
  }
  return verbs
}

function waitsForOwnerBranch(pollMs: number, verbs: readonly string[]): string {
  if (verbs.length === 0) return ''
  const limit = Math.ceil((CONNECTOR_WRITE_ASK_WAIT_MS + CONNECTOR_WAIT_REPLY_GRACE_MS) / pollMs)
  return `case "$1" in ${verbs.join('|')}) limit=${limit} ;; esac\n`
}

const everydayGhWaitsAsUsual = (limit: number): string =>
  `${GH_ROUGH_LOOK_FN}[ "$1" = ${GH_VERB} ] && ! ( shift; gh_may_need_a_yes "$@" ) && limit=${limit}\n`

const NO_ANSWER = 'echo "koloft: Koloft did not answer." >&2'
const OUT_OF_TOUCH_ONCE_NOT_SEEN_FOR_MIN = 3
const NO_ANSWER_AND_WHEN_KOLOFT_WAS_LAST_HERE = `looked=""
  read -r looked 2>/dev/null < "${REMOTE_LAST_LOOK_FILE}"
  ago=$(( ($(date +%s) - \${looked:-0}) / 60 ))
  if [ -n "$looked" ] && [ "$ago" -ge ${OUT_OF_TOUCH_ONCE_NOT_SEEN_FOR_MIN} ]; then
    echo "koloft: Koloft did not answer. It last reached this machine $ago minutes ago: the computer it runs on is asleep or offline, or Koloft is closed. Ask again once it is back." >&2
  else
    ${NO_ANSWER}
  fi`

const stopsOnceKoloftLeaves = (
  pidFile: string
): string => `koloft_now() { now=""; read -r now 2>/dev/null < ${pidFile}; }
koloft_now
asked="$now"
same_koloft() {
  koloft_now
  [ "$now" = "$asked" ] && return
  sleep ${SHIM_POLL_MS / 1000}
  [ -f "$res" ] && return 1
  echo "koloft: Koloft quit before it answered. Ask again once it is open." >&2
  exit 1
}
`

const body = (
  waitsMs: number,
  pollMs = SHIM_POLL_MS,
  afterWrite = '',
  waitVerbs: readonly string[] = [],
  koloftPidFile = '',
  noAnswer = NO_ANSWER
): string => `
${koloftPidFile && stopsOnceKoloftLeaves(koloftPidFile)}${NEWID_FN}
id="$(newid)"
[ -n "$id" ] || id="$$-$(date +%s)"
args=""
for a in "$@"; do args="$args\${args:+,}\\"$(jstr "$a")\\""; done
part="$dir/req-$id.part"
req="$dir/req-$id.json"
res="$dir/res-$id.json"
trap 'rm -f "$req" "$part" 2>/dev/null' EXIT
trap 'exit 143' TERM HUP INT
if ! printf '{%s"argv":[%s],"cwd":"%s","pid":%s}\\n' "$tabfield" "$args" "$(jstr "$PWD")" "$$" 2>/dev/null > "$part" || ! mv "$part" "$req" 2>/dev/null; then
  rm -f "$part" 2>/dev/null
  echo "$unwritable" >&2
  exit 1
fi
${afterWrite}waits=0
limit=${waitsMs / pollMs}
{ [ "$1" = ${SECRET_VERB} ] || { [ "$1" = page ] && [ "$2" = tap ]; } || { [ "$1" = instructions ] && { [ "$2" = add ] || [ "$2" = set ]; }; }; } && limit=${(OWNER_TYPES_A_SECRET_WITHIN_MS + SECRET_REPLY_OUTLIVES_THE_ASK_MS) / pollMs}
[ "$1" = discord ] && [ "$2" = shot ] && limit=${PAGE_PICTURES_REACH_DISCORD_WITHIN_MS / pollMs}
[ "$1" = session ] && [ "$2" = answer ] && limit=${(waitsMs + A_NO_AND_THE_WORDS_AFTER_IT_GO_IN_WITHIN_MS) / pollMs}
[ "$1" = session ] && [ "$2" = close ] && limit=${(A_CLOSE_IS_ANSWERED_WITHIN_MS + THE_CLOSE_AND_ITS_ANSWER_TRAVEL_WITHIN_MS) / pollMs}
[ "$1" = session ] && [ "$2" = new ] && limit=${Math.ceil(ASSIST_TITLES_AND_GIT_ADDS_THE_WORKTREE_WITHIN_MS / pollMs)}
[ "$1" = todo ] && limit=${(waitsMs + TODO_ASKS_A_SILENT_MACHINE_FOR_ITS_REPO_THEN_ITS_FILES_WITHIN_MS) / pollMs}
${waitsForOwnerBranch(pollMs, waitVerbs)}${waitVerbs.includes(GH_VERB) ? everydayGhWaitsAsUsual(waitsMs / pollMs) : ''}while [ ! -f "$res" ] && [ "$waits" -lt "$limit" ]${koloftPidFile && ' && same_koloft'}; do sleep ${pollMs / 1000}; waits=$((waits+1)); done
if [ ! -f "$res" ]; then
  rm -f "$req" 2>/dev/null
  ${noAnswer}
  exit 1
fi
reply="$(cat "$res" 2>/dev/null)"
rm -f "$res" 2>/dev/null
code="$(printf '%s' "$reply" | LC_ALL=C sed -n 's/^{"exit":\\([0-9]*\\),.*/\\1/p')"
code="\${code:-1}"
text="$(printf '%s' "$reply" | LC_ALL=C sed -e 's/^{"exit":[0-9]*,"text":"//' -e 's/"}$//' -e 's/\\\\"/"/g')"
if [ -n "$text" ]; then
  if [ "$code" = 0 ]; then printf '%b\\n' "$text"; else printf '%b\\n' "$text" >&2; fi
fi
exit "$code"
`

export function buildSharedFolderAgentShim(
  plugins: readonly PluginManifest[] = runtimePluginsWithTestConnector(PLUGINS)
): string {
  return `${HEAD}
${REFUSE_A_BACKGROUND_COPY}
if [ -z "$KOLOFT_AGENT_DIR" ] || [ -z "$KOLOFT_TAB_ID" ]; then
  echo "koloft: this works only in a Koloft session with agent tools turned on (Koloft Settings)." >&2
  exit 1
fi
if ! ${KOLOFT_IS_RUNNING}; then
  echo "koloft: Koloft is not running." >&2
  exit 1
fi
dir="$KOLOFT_AGENT_DIR"
tabfield="\\"tabId\\":\\"$(jstr "$KOLOFT_TAB_ID")\\",${PASS_FIELD}"
unwritable="${COULD_NOT_REACH_KOLOFT}"
${body(AGENT_SHIM_WAITS_MS, SHIM_POLL_MS, '', verbsWaitingForOwner(plugins), `"$${KOLOFT_PID_FILE_ENV}"`)}`
}

export const SHARED_FOLDER_AGENT_SHIM = buildSharedFolderAgentShim()

// ADR-0052
export function buildRemoteAgentShim(
  plugins: readonly PluginManifest[] = runtimePluginsWithTestConnector(PLUGINS)
): string {
  return `${HEAD}
${REFUSE_A_BACKGROUND_COPY}
if [ -z "$KOLOFT_TAB_ID" ]; then
  echo "koloft: this works only in a Koloft session." >&2
  exit 1
fi
dir="${REMOTE_HOOK_DIR}"
mkdir -p "$dir" 2>/dev/null
tm=""
if [ -n "$TMUX" ]; then
  panes="$(tmux list-panes -a -F '#{pane_pid} #{session_name}' 2>/dev/null)"
  p=$$
  while [ -z "$tm" ] && [ "\${p:-0}" -gt 1 ]; do
    tm="$(printf '%s\\n' "$panes" | awk -v p="$p" '$1 == p { print $2; exit }')"
    p="$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')"
  done
  [ -n "$tm" ] && for v in KOLOFT_TAB_ID ${TAB_PASS_ENV}; do
    kv="$(tmux show-environment -t "$tm" "$v" 2>/dev/null)"
    case "$kv" in "$v="*) export "$kv" ;; esac
  done
fi
tabfield="\\"tabId\\":\\"$(jstr "$KOLOFT_TAB_ID")\\",\\"tmux\\":\\"$(jstr "$tm")\\",${PASS_FIELD}"
[ -n "$${NO_REPLY_ENV}" ] && tabfield="$tabfield\\"reply\\":false,"
unwritable="${COULD_NOT_REACH_KOLOFT}"
${body(
  REMOTE_AGENT_SHIM_WAITS_MS,
  REMOTE_POLL_WELL_UNDER_ONE_MIRROR_PULL_MS,
  `[ -n "$${NO_REPLY_ENV}" ] && { trap - EXIT; exit 0; }\n`,
  verbsWaitingForOwner(plugins),
  '',
  NO_ANSWER_AND_WHEN_KOLOFT_WAS_LAST_HERE
)}`
}

export const REMOTE_AGENT_SHIM = buildRemoteAgentShim()

// CODEX§12 CODEX§17 AGY§25
export function folderAgentShim(
  backend: BackendId,
  requestDir: string,
  guide: string,
  cannotWriteTheRequest: string,
  koloftPidFile: string | undefined,
  plugins: readonly PluginManifest[] = runtimePluginsWithTestConnector(PLUGINS)
): string {
  return `${HEAD}
case "\${1:-help}" in help|--help) cat ${shq(guide)}; exit 0 ;; esac
dir=${shq(requestDir)}
if [ ! -d "$dir" ]; then
  echo "koloft: this ${BACKEND_LABEL[backend]} session is no longer linked to Koloft." >&2
  exit 1
fi
if ! ${koloftIsRunning(koloftPidFile)}; then
  echo "koloft: Koloft is not running." >&2
  exit 1
fi
tabfield="${PASS_FIELD}"
unwritable="${cannotWriteTheRequest}"
${body(AGENT_SHIM_WAITS_MS, SHIM_POLL_MS, '', verbsWaitingForOwner(plugins), koloftPidFile && shq(koloftPidFile))}`
}

export function writeAgentShim(
  shimDir: string,
  requestDir: string,
  backend: BackendId,
  cannotWriteTheRequest: string,
  writeSudoShims: WriteSudoShims,
  koloftPidFile?: string,
  plugins: readonly PluginManifest[] = runtimePluginsWithTestConnector(PLUGINS)
): void {
  const guide = path.join(shimDir, 'koloft-guide.txt')
  fs.writeFileSync(guide, agentGuide() + '\n')
  fs.writeFileSync(
    path.join(shimDir, 'koloft'),
    folderAgentShim(backend, requestDir, guide, cannotWriteTheRequest, koloftPidFile, plugins),
    { mode: 0o755 }
  )
  writeSudoShims(shimDir)
}
