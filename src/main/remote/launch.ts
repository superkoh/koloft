import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { shq } from '@shared/shellQuote'
import { MOUSE_AND_FOCUS_REPORTS_OFF } from '@shared/endedProgramModes'
import { AGENT_MANIFESTS } from '@core/agent/registry'
import {
  PYTHON3_HAS_PTY,
  REMOTE_ENV_LINES,
  TMUX_PASSES_THE_PANE_TITLE_ON,
  onATerminalEvenWhenSshGaveNone,
  remoteAnswerCommand,
  remoteShCommand,
  sourceOnceThenRemove,
  sourceTabPass,
  TAB_PASS_FILE_SUFFIX,
  tmuxHoldsATabPass
} from './install'
import {
  FILE_THAT_TELLS_THE_FIRST_IDLE_ENV,
  REMOTE_HOOK_DIR,
  remoteHeldByFile,
  remotePtsFile,
  remoteTabPath,
  REMOTE_TABS_DIR,
  SESSION_TAB_BIN_DIRS,
  tabPackagesBase
} from './paths'
import { passOf, TAB_ID_ENV, TAB_PASS_ENV } from '../tabPass'
import { OWNING_TAB_ENV } from '../owningTabEnv'
import { SSH_LINK_BROKE_EXIT } from './ssh'
import { RECONNECT_NOTICE } from './typedIntoADyingLine'
import { ARGS_ABOVE_THEIR_TOOLS_ON_THE_MACHINE } from '../agentLift'
import { KOLOFT_DOCS_SKILL, KOLOFT_SKILL, pluginSkillDir } from '../koloftSkills'
import {
  LEVEL_SHOWN_SUFFIX,
  saidFile,
  seedHandedOverOwnerWords,
  STATUS_LOG_SUFFIX
} from '../hookFiles'
import { LAUNCHED_WITH_SUFFIX, STANDING_SUFFIX, writeStandingFiles } from '../standingInstructions'
import { STATUS_RELAY_FILE } from './statusRelay'
import type { FirstMessage, TabContent, TabProgram } from '../host/machine'
import type { UpdateSwitches } from './gitAccounts'

export interface MachinePackage {
  dir: string
  name: string
}

export const AGENT_PLUGIN_DIR = 'agent-plugin/'
export const DOCS_PLUGIN_DIR = 'docs-plugin/'

export function skillsFromMachineLine(
  skillsDir: string,
  machineDir: string,
  skillsOn: { docs: boolean; koloft: boolean }
): string {
  const keep = (pluginDir: string, skill: string): string => {
    const from = `"${machineDir}/${pluginDir}${pluginSkillDir(skill)}"`
    const to = `"${skillsDir}/${skill}"`
    const next = `"${skillsDir}/${skill}.new-$$"`
    return `{ diff -r ${from} ${to} >/dev/null 2>&1 || { rm -rf ${next} && cp -R ${from} ${next} && rm -rf ${to} && mv ${next} ${to}; }; }`
  }
  const keepWhile = (on: boolean, pluginDir: string, skill: string): string =>
    on ? keep(pluginDir, skill) : `rm -rf "${skillsDir}/${skill}"`
  return [
    `mkdir -p "${skillsDir}"`,
    keepWhile(skillsOn.docs, DOCS_PLUGIN_DIR, KOLOFT_DOCS_SKILL),
    keepWhile(skillsOn.koloft, AGENT_PLUGIN_DIR, KOLOFT_SKILL)
  ].join('; ')
}

const IN_A_TOP_FOLDER_WHOSE_NAME_ENDS_IN_BIN = /^[^/]*bin\//

export function buildMachinePackage(
  base: string,
  files: Record<string, string | Buffer>
): MachinePackage {
  const h = crypto.createHash('sha256')
  for (const name of Object.keys(files).sort()) {
    h.update(name)
    h.update('\0')
    h.update(files[name])
    h.update('\0')
  }
  const name = `m-${h.digest('hex').slice(0, 16)}`
  const dir = path.join(base, name)
  if (!fs.existsSync(path.join(dir, '.complete'))) {
    fs.rmSync(dir, { recursive: true, force: true })
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(dir, rel)
      fs.mkdirSync(path.dirname(full), { recursive: true })
      const executable = rel.endsWith('.sh') || IN_A_TOP_FOLDER_WHOSE_NAME_ENDS_IN_BIN.test(rel)
      fs.writeFileSync(full, content, { mode: executable ? 0o755 : 0o644 })
    }
    fs.writeFileSync(path.join(dir, '.complete'), '')
  }
  return { dir, name }
}

const A_CHARACTER_NEEDING_NO_QUOTING = '[A-Za-z0-9._=-]'
const NEEDS_NO_QUOTING_RE = new RegExp(`^${A_CHARACTER_NEEDING_NO_QUOTING}+$`)

export function tmuxSessionName(sessionId: string): string {
  return `k-${sessionId}`
}

export function sessionIdOfTmux(name: string): string | null {
  return name.startsWith('k-') ? name.slice(2) : null
}

export interface TabSpec extends TabContent {
  tabId: string
  tmuxName: string
  machineName: string
}

export const MACHINE_PICTURES_DIR_TAIL = '/.koloft/element-picks'
export const MACHINE_PICTURES_DIR = `$HOME${MACHINE_PICTURES_DIR_TAIL}`

// PLATFORM§35
const SETTINGS_ON_A_TMUX_ALREADY_RUNNING = `tmux -L koloft ${[
  ...TMUX_PASSES_THE_PANE_TITLE_ON,
  'allow-passthrough on'
]
  .map((option) => `set -gq ${option}`)
  .join(' \\; ')} 2>/dev/null; `

export const POSIX_SHELL_FOR_REMOTE_LAUNCH_LINE = '/bin/zsh'

export const ACCOUNT_ENV_HELD_IN_MEMORY = 'account_env'

export const TAB_TMUX_NAME_SH = `cat "$HOME/.koloft/tabs/$1.tmux" 2>/dev/null
exit 0`

// PLATFORM§35
export const EXEC_ARGS_THROUGH_THE_STATUS_RELAY = [
  ARGS_ABOVE_THEIR_TOOLS_ON_THE_MACHINE,
  `${PYTHON3_HAS_PTY} && exec python3 "$M/${STATUS_RELAY_FILE}" "$@"`,
  'exec "$@"'
]

const TAB_SCRIPT_DIR_RE = REMOTE_TABS_DIR.replace(/^\$HOME/, '').replace(
  /[\\^$.*+?()[\]{}|]/g,
  '\\$&'
)
const ENDING_READ = 'ending-read'
const ENDING_READ_GIVES_UP_CONNECTING_AFTER_S = 10
const AGENT_EXIT_255_PASSED_AS = SSH_LINK_BROKE_EXIT - 1
const EXIT_OF_A_SHELL_HUNG_UP_ON = 129
export const LEFT_WITH_NO_ENDING_ON_THE_MACHINE_EXIT = 93

const tabThatStartedTheSession = (name: string): string =>
  `tmux -L koloft list-panes -s -t "=${name}:" -F '#{pane_start_command}' 2>/dev/null | sed -n 's|.*${TAB_SCRIPT_DIR_RE}/\\(${A_CHARACTER_NEEDING_NO_QUOTING}*\\)\\.sh[\\\\"]* run.*|\\1|p' | head -n 1`

// ADR-0044
const sessionStartedUnder = (tabId: string): string =>
  `tmux -L koloft list-panes -a -F '#{session_name} #{pane_start_command}' 2>/dev/null | sed -n 's|^${tmuxSessionName('')}\\([^ ]*\\) .*${TAB_SCRIPT_DIR_RE}/${tabId}\\.sh[\\\\"]* run.*|\\1|p' | head -n 1`

export function sessionStartedUnderCmd(tabId: string): string {
  assertSafeNames(tabId)
  return remoteAnswerCommand(sessionStartedUnder(tabId))
}

const attachesToWhereItsAgentMoved = (agentStartedUnder: string, tmuxName: string): string =>
  `n=$(${sessionStartedUnder(agentStartedUnder)}); [ "$1" = start ] && [ -n "$n" ] && [ "${tmuxSessionName('$n')}" != '${tmuxName}' ] && { rm -f "$T.env"; printf %s ${agentStartedUnder} > "$T.started-by"; set -- attach "$2" "$3"; }\n`

const anotherTabsSession = (name: string, tab: string): string =>
  `{ s=$(${tabThatStartedTheSession(name)}); [ -n "$s" ] && [ "$s" != ${tab} ] && [ "$s" != "$b" ]; }`

const PROCESSES_RUNNING_ON_THE_MACHINE = `running=$(ps -A -o args= 2>/dev/null) || running=$(for p in /proc/[0-9]*/cmdline; do tr '\\000' ' ' < "$p"; echo; done 2>/dev/null)`

const TMUX_LINES_DROPPED = `running=$(printf '%s\\n' "$running" | LC_ALL=C sed '/^[^ ]*tmux /d')`

// PLATFORM§76 CC§5
const removeReportsOfDeadAgentsUnder = (tmuxName: string, sessionId: string): string =>
  `running=; grep -l -e "\\"tmux\\":\\"${tmuxName}\\"" -e "\\"event\\":\\"start\\",\\"sessionId\\":\\"${sessionId}\\"" -e "\\"sessionId\\":\\"${sessionId}\\",.*\\"tmux\\":\\"\\"" "${REMOTE_HOOK_DIR}"/*${STATUS_LOG_SUFFIX} 2>/dev/null | while IFS= read -r g; do [ -n "$running" ] || { ${PROCESSES_RUNNING_ON_THE_MACHINE}; [ -n "$running" ] || break; ${TMUX_LINES_DROPPED}; }; t=\${g##*/}; t=\${t%${STATUS_LOG_SUFFIX}}; case "$running" in *"/.koloft/tabs/$t.sh run"*) continue ;; esac; rm -f "$g" "${REMOTE_HOOK_DIR}/$t.json"; done`

const whatToEnsure = ({ ensureTool, ownCopy }: TabProgram, loginPath = ''): string =>
  ownCopy
    ? ` '${ensureTool ?? ''}' ${shq(ownCopy.version)} ${shq(ownCopy.takenBack.join(' '))} "$T" ${shq(loginPath)}`
    : ensureTool
      ? ` ${ensureTool}`
      : ''

// AGY§3 CC§45
const handTheUpdateSwitchesToTheTab = (switches: UpdateSwitches): string =>
  Object.entries(switches)
    .map(([name, now]) => {
      const line = typeof now === 'object' ? `${name}=${shq(now.value)}` : `unset ${name}`
      const unlessThisStartHasIt = now === 'not-set' ? `[ -n "\${${name}+set}" ] || ` : ''
      return `${unlessThisStartHasIt}${ACCOUNT_ENV_HELD_IN_MEMORY}=${shq(`${line}\n`)}"$${ACCOUNT_ENV_HELD_IN_MEMORY}"\n`
    })
    .join('')

const PIECE_OF_THE_FIRST_MESSAGE = '.first-'
const READY_IS_LOOKED_FOR_EVERY_S = 0.2
// CC§18
const PIECES_THIS_FAR_APART_ARE_TYPING_S = 0.05
// CC§12
const A_KEY_AFTER_THE_TEXT_COMES_AFTER_S = 0.3

const fileOfPiece = (tabId: string, i: number): string =>
  `${tabId}${PIECE_OF_THE_FIRST_MESSAGE}${String(i).padStart(6, '0')}`

const everyPieceOf = (tabId: string): string =>
  `"${remoteTabPath(tabId)}${PIECE_OF_THE_FIRST_MESSAGE}"*`

// ADR-0071
function typesTheFirstMessage(tabId: string, first: FirstMessage): string {
  const pieces = everyPieceOf(tabId)
  const buffer = `first-${tabId}`
  const idle = `"${remoteTabPath(tabId)}.idle"`
  const paste = `paste-buffer -d -r${first.asAPaste ? ' -p' : ''} -b ${buffer} -t "$TMUX_PANE"`
  return `  ${FILE_THAT_TELLS_THE_FIRST_IDLE_ENV}=${idle}; rm -f ${idle}; export ${FILE_THAT_TELLS_THE_FIRST_IDLE_ENV}
  ( trap 'exit' HUP TERM; trap 'rm -f ${idle} ${pieces}' EXIT; while kill -0 $$; do
    { [ -e ${idle} ] || ${first.onceTrue}; } || { sleep ${READY_IS_LOOKED_FOR_EVERY_S}; continue; }
    for f in ${pieces}; do until tmux -L koloft load-buffer -b ${buffer} "$f" \\; ${paste}; do kill -0 $$ || exit; sleep ${READY_IS_LOOKED_FOR_EVERY_S}; done; rm -f "$f"; sleep ${PIECES_THIS_FAR_APART_ARE_TYPING_S}; done
    for k in ${first.thenKeys.join(' ')}; do sleep ${A_KEY_AFTER_THE_TEXT_COMES_AFTER_S}; tmux -L koloft send-keys -t "$TMUX_PANE" $k; done
    break
  done ) </dev/null >/dev/null 2>&1 &
`
}

export function tabScript(spec: TabSpec): string {
  const program = spec.program
  const { agentStartedUnder } = spec
  const pastedUnquoted = [
    spec.tabId,
    spec.tmuxName,
    spec.machineName,
    program.ensureTool,
    agentStartedUnder
  ]
  assertSafeNames(...pastedUnquoted.filter((name) => name !== undefined))
  const T = remoteTabPath(spec.tabId)
  const H = `$HOME/.koloft/hook-sessions/${spec.tabId}`
  // PLATFORM§35
  const attachTo = `"$(cat "${T}.tmux" 2>/dev/null || echo '${spec.tmuxName}')"`
  // ADR-0044 PLATFORM§35
  const theNameOfThisTabsSession = `b=$(cat "${T}.started-by" 2>/dev/null); n=""; [ -n "$b" ] && for c in "$(cat "${REMOTE_TABS_DIR}/$b.tmux" 2>/dev/null)" "$(cat "${T}.tmux" 2>/dev/null)" '${spec.tmuxName}'; do [ -n "$c" ] || continue; f=$(${tabThatStartedTheSession('$c')}); [ -n "$f" ] && { [ "$f" = ${spec.tabId} ] || [ "$f" = "$b" ]; } && { n="$c"; break; }; done; [ -n "$n" ] || { n=${attachTo}; [ -n "$b" ] && ${anotherTabsSession('$n', spec.tabId)} && n=""; }`
  // PLATFORM§33 CC§3 AGY§25
  const loginPathToo = spec.loginPath ? `  PATH="$PATH":${shq(spec.loginPath)}\n` : ''
  // ADR-0063
  const standingFilesOfThisTab = spec.standing
    ? `mkdir -p "${REMOTE_HOOK_DIR}" && mv -f "${T}${LAUNCHED_WITH_SUFFIX}" "${T}${STANDING_SUFFIX}" "${REMOTE_HOOK_DIR}/"\n`
    : ''
  // ADR-0063 ADR-0044
  const renewsTheStandingFileOfTheTabThatStarted = spec.standing
    ? `h="${REMOTE_HOOK_DIR}/$(cat "${T}.started-by" 2>/dev/null)"; [ -f "$h${LAUNCHED_WITH_SUFFIX}" ] && mv -f "${T}${STANDING_SUFFIX}" "$h${STANDING_SUFFIX}"; rm -f "${T}${LAUNCHED_WITH_SUFFIX}" "${T}${STANDING_SUFFIX}"; `
    : ''
  // PLATFORM§35 PLATFORM§75 PLATFORM§78 ADR-0044
  return `#!/bin/sh
M="$HOME/.koloft/${spec.machineName}"
T="${T}"
${REMOTE_ENV_LINES}
if [ "$1" = run ]; then
  KOLOFT_TMUX_FOLLOW=1; export KOLOFT_TMUX_FOLLOW
${loginPathToo}  KOLOFT_TAB_ID=${spec.tabId}; PATH="${SESSION_TAB_BIN_DIRS}:$PATH"; export KOLOFT_TAB_ID PATH
  unset ${[...program.envThatWouldSignItInAsAnotherAccount, TAB_PASS_ENV].join(' ')}
  ${sourceOnceThenRemove(`${T}.env`)}
  ${sourceTabPass(spec.tabId)}
  ${tabPassIntoTmux(T, spec.tmuxName, spec.tabId)}
${spec.portOffset ? `  KOLOFT_PORT_OFFSET=${spec.portOffset}; export KOLOFT_PORT_OFFSET\n` : ''}${program.firstMessage ? typesTheFirstMessage(spec.tabId, program.firstMessage) : ''}  trap : INT QUIT
${program.whenItEnds ? `  trap ${shq(`${program.whenItEnds}; exit ${EXIT_OF_A_SHELL_HUNG_UP_ON}`)} HUP\n` : ''}  (
${program.run}  )
  c=$?
${program.whenItEnds ? `  ${program.whenItEnds}\n` : ''}  [ $c = 0 ] || tmux -L koloft capture-pane -p -t "$TMUX_PANE" > "${T}.screen" 2>/dev/null
  echo $c > "${T}.exit"
  exit
fi
[ "$1" = ${ENDING_READ} ] && { E="${T}"; [ -s "${T}.exit" ] || { [ -s "${T}.started-by" ] && E="${REMOTE_TABS_DIR}/$(cat "${T}.started-by")"; }; [ -s "$E.exit" ] && rm -f "$E.exit" "$E.screen"; exit 0; }
trap 'rm -f "${T}${TAB_PASS_FILE_SUFFIX}"' EXIT
${sourceTabPass(spec.tabId)}
${onATerminalEvenWhenSshGaveNone('$2', '$3', spec.tabId, `sh '${T}.sh' $1`)}
E="${T}"
endsUnderTheTabThatStarted() {
  s=$(${tabThatStartedTheSession('$1')})
  [ -n "$s" ] && printf %s "$s" > "${T}.started-by"
  [ -n "$s" ] && printf %s ${spec.tabId} > "${remoteHeldByFile('$s')}"
  [ -s "${T}.started-by" ] && E="${REMOTE_TABS_DIR}/$(cat "${T}.started-by")"
}
exited() {
  c=$?; [ -s "${T}.exit" ] && E="${T}"
  if [ -s "$E.exit" ]; then c=$(cat "$E.exit"); elif [ "$c" = 0 ]; then c=${LEFT_WITH_NO_ENDING_ON_THE_MACHINE_EXIT}; fi
  [ "$c" = ${SSH_LINK_BROKE_EXIT} ] && c=${AGENT_EXIT_255_PASSED_AS}
  [ -f "$E.screen" ] && awk 'NF { if (seen) for (; n; n--) print ""; seen = 1; n = 0; print; next } { n++ }' "$E.screen"
  rm -f "${T}.env"; exit $c
}
${agentStartedUnder ? attachesToWhereItsAgentMoved(agentStartedUnder, spec.tmuxName) : ''}[ "$1" = attach ] && { ${theNameOfThisTabsSession}; [ -n "$n" ] || { E="${REMOTE_TABS_DIR}/$b"; false; exited; }; endsUnderTheTabThatStarted "$n"; ${renewsTheStandingFileOfTheTabThatStarted}${removeReportsOfDeadAgentsUnder('$n', '${n#k-}')}; ${passIntoATmuxThatHoldsOne(T, '$n', spec.tabId)}; unset ${TAB_PASS_ENV}; ${SETTINGS_ON_A_TMUX_ALREADY_RUNNING}tmux -L koloft -u attach -d -t "$n"; exited; }
printf %s ${spec.tabId} > "${T}.started-by"
unset ${ACCOUNT_ENV_HELD_IN_MEMORY}; ${ACCOUNT_ENV_HELD_IN_MEMORY}=$(cat "${T}.env" 2>/dev/null); rm -f "${T}.env"
${program.firstMessage ? `trap 'rm -f ${everyPieceOf(spec.tabId)}' EXIT\n` : ''}sh "$M/ensure.sh"${whatToEnsure(program, spec.loginPath)} || exit $?
cd ${shq(spec.cwd)}${spec.fallbackCwd ? ` || cd ${shq(spec.fallbackCwd)}` : ''} || exit 3
rm -f "${H}.json" "${H}${STATUS_LOG_SUFFIX}" "${H}${LEVEL_SHOWN_SUFFIX}" "${T}.exit" "${T}.screen" "${T}.tmux" "${remoteHeldByFile(spec.tabId)}"
${removeReportsOfDeadAgentsUnder(spec.tmuxName, sessionIdOfTmux(spec.tmuxName) ?? spec.tmuxName)}
${standingFilesOfThisTab}${program.beforeTmux}${handTheUpdateSwitchesToTheTab(spec.updateSwitches ?? {})}${passIntoATmuxThatHoldsOne(T, spec.tmuxName, spec.tabId)}
[ -n "$${TAB_PASS_ENV}" ] && ( umask 077; printf '${TAB_PASS_ENV}=%s\\n' "$${TAB_PASS_ENV}" > "${T}${TAB_PASS_FILE_SUFFIX}" ); unset ${TAB_PASS_ENV}
[ -n "$${ACCOUNT_ENV_HELD_IN_MEMORY}" ] && ( umask 077; printf '%s\\n' "$${ACCOUNT_ENV_HELD_IN_MEMORY}" > "${T}.env" ); unset ${ACCOUNT_ENV_HELD_IN_MEMORY}
endsUnderTheTabThatStarted '${spec.tmuxName}'
${SETTINGS_ON_A_TMUX_ALREADY_RUNNING}s=$(stty size 2>/dev/null); case "$s" in '0 '*|*' 0') s= ;; esac; i=$(tmux -L koloft -u -f "$M/tmux.conf" new-session -d -P -F '#{session_id}' \${s:+-x \${s#* } -y \${s% *}} -s '${spec.tmuxName}' 'sh "${T}.sh" run')${program.firstMessage ? ' && trap - EXIT' : ''} || { rm -f "${T}.env" "${T}${TAB_PASS_FILE_SUFFIX}"; tmux -L koloft has-session -t '=${spec.tmuxName}' 2>/dev/null || exited; i='=${spec.tmuxName}'; }
tmux -L koloft -u attach -d -t "$i"
exited
`
}

export function writeTabPackage(dir: string, spec: TabSpec): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  for (const [name, text] of Object.entries(spec.program.files))
    fs.writeFileSync(path.join(dir, name), text, { mode: 0o600 })
  for (const [i, piece] of (spec.program.firstMessage?.pieces ?? []).entries())
    fs.writeFileSync(path.join(dir, fileOfPiece(spec.tabId, i)), piece, { mode: 0o600 })
  fs.writeFileSync(path.join(dir, `${spec.tabId}.sh`), tabScript(spec), { mode: 0o700 })
  if (spec.standing) writeStandingFiles(dir, spec.tabId, spec.standing)
  if (spec.ownerWords) seedHandedOverOwnerWords(saidFile(dir, spec.tabId), spec.ownerWords)
  if (spec.env) {
    const lines = Object.entries(spec.env).map(([k, v]) => `${k}=${shq(v)}`)
    fs.writeFileSync(path.join(dir, `${spec.tabId}.env`), lines.join('\n') + '\n', { mode: 0o600 })
  }
  writeTabPassFile(dir, spec.tabId)
}

export function removeTabPackagesNoTabNeeds(
  userData: string,
  aTabStillNeeds: (name: string) => boolean
): void {
  const base = tabPackagesBase(userData)
  let names: string[]
  try {
    names = fs.readdirSync(base)
  } catch {
    return
  }
  for (const tabId of names) {
    if (aTabStillNeeds(tabId)) continue
    try {
      fs.rmSync(path.join(base, tabId), { recursive: true, force: true })
    } catch (err) {
      console.error('[koloft] could not remove the files of a remote tab that has ended:', err)
    }
  }
}

export function writeTabPassFile(dir: string, tabId: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.writeFileSync(
    path.join(dir, `${tabId}${TAB_PASS_FILE_SUFFIX}`),
    `${TAB_PASS_ENV}=${passOf(tabId)}\n`,
    { mode: 0o600 }
  )
}

// ADR-0052
const tabPassIntoTmux = (T: string, target: string, tabId: string): string =>
  `[ -n "$${TAB_PASS_ENV}" ] && ( umask 077; printf 'set-environment -t %s KOLOFT_TAB_ID %s\\nset-environment -t %s ${TAB_PASS_ENV} %s\\n' "${target}" ${tabId} "${target}" "$${TAB_PASS_ENV}" > "${T}.keys" ) && tmux -L koloft source-file "${T}.keys"; rm -f "${T}.keys"`

export const A_CLIENT_IS_ATTACHED = 'a-client-is-attached'
const RAN_UNDER_ENV = 'KOLOFT_TAB_RAN_UNDER'

const heldByTmux = (target: string, name: string): string =>
  `tmux -L koloft show-environment -t "${target}" ${name} 2>/dev/null`

const tabItRunsUnder = (target: string): string =>
  `[ -n "$(tmux -L koloft list-clients -t "${target}" 2>/dev/null)" ] && echo ${A_CLIENT_IS_ATTACHED}; ${heldByTmux(target, TAB_ID_ENV)}; ${heldByTmux(target, TAB_PASS_ENV)}`

const isInTmux = (target: string, tabId: string): string =>
  `[ "$(${heldByTmux(target, TAB_ID_ENV)})" = "${TAB_ID_ENV}=${tabId}" ]`

const keepTheTabItRanUnder = (T: string, target: string): string =>
  `u=$({ ${tabItRunsUnder(target)}; } | tr '\\n' ' '); ( umask 077; printf 'set-environment -t %s ${RAN_UNDER_ENV} "%s"\\n' "${target}" "$u" > "${T}.keys" ) && tmux -L koloft source-file "${T}.keys"; unset u`

// ADR-0052
const passIntoATmuxThatHoldsOne = (T: string, target: string, tabId: string): string =>
  `if [ -n "$${TAB_PASS_ENV}" ] && ${tmuxHoldsATabPass(target)}; then ${keepTheTabItRanUnder(T, target)}; ${tabPassIntoTmux(T, target, tabId)}; fi`

export function tabItRunsUnderCmd(tmuxName: string): string {
  assertSafeNames(tmuxName)
  return remoteShCommand(tabItRunsUnder('$1'), [tmuxName])
}

export function tabItRanUnderCmd(tmuxName: string, tabId: string): string {
  assertSafeNames(tmuxName, tabId)
  return remoteShCommand(
    `${isInTmux('$1', '$2')} || exit 1; ${heldByTmux('$1', RAN_UNDER_ENV)} | sed 's/^[^=]*=//' | tr ' ' '\\n'`,
    [tmuxName, tabId]
  )
}

export interface LaunchLineSpec {
  host: string
  sshOptions: string[]
  machine: MachinePackage
  tabDir: string
  tabId: string
  mode: 'start' | 'attach'
}

const MOUSE_FOCUS_PASTE_AND_ALT_SCREEN_OFF = `${MOUSE_AND_FOCUS_REPORTS_OFF}\x1b[?2004l\x1b[?25h\x1b[?1049l`
const TURN_OFF_MOUSE_FOCUS_PASTE_AND_ALT_SCREEN = `printf '${MOUSE_FOCUS_PASTE_AND_ALT_SCREEN_OFF.replaceAll('\x1b', '\\033')}'`

export function assertSafeNames(...names: string[]): void {
  if (!names.every((n) => NEEDS_NO_QUOTING_RE.test(n))) throw new Error('unsafe tab/session name')
}

interface MachineTarget {
  host: string
  sshOptions: string[]
  machine: MachinePackage
  tabId: string
}

// PLATFORM§3 PLATFORM§37
function pushMachine(s: MachineTarget): string {
  const m = s.machine.name
  const tmp = `m.tmp.${s.tabId}`
  return (
    `COPYFILE_DISABLE=1 tar czf - --no-xattrs -C ${shq(s.machine.dir)} . | ssh ${s.sshOptions.join(' ')} ${shq(s.host)} ` +
    `'umask 077; mkdir -p "$HOME/.koloft" && cd "$HOME/.koloft" && rm -rf ${tmp} && mkdir ${tmp} ` +
    `&& tar xzf - -C ${tmp} && sh -c "test -d ${m} || mv ${tmp} ${m}; rm -rf ${tmp}"'`
  )
}

const COULD_NOT_CONNECT = `echo '[Koloft] could not connect or push files — see the error above'`

const TAB_IN = 'koloft-tab-in'
const PASS_FILES_OF_FAILED_LAUNCHES_GO_AFTER_MIN = 1

const SECRET_FILES_NO_TAB_READS_AFTER_MIN = 60
const FILES_OF_A_TAB_NO_PROCESS_NAMES_GO_AFTER_MIN = 7 * 24 * 60
const TMUX_LIST_ANSWERS_WITHIN_S = 5

const readLaterByAnAgent = AGENT_MANIFESTS.flatMap((m) => m.tabFilesItsLaterProcessesRead)
const NO_FILE = '""'
const oneReadLaterByAnAgent =
  readLaterByAnAgent.map((suffix) => `"$tab${suffix}"`).join('|') || NO_FILE
const sayTabFilesJobsStartFromOrFail = AGENT_MANIFESTS.map(
  (m) => `( ${m.shellSayingTabFilesItsJobsStartFromOrFailing}\n)`
).join(' && ')

// PLATFORM§75 PLATFORM§76 PLATFORM§35
const SWEEP_FILES_NO_RUNNING_TAB_READS = remoteShCommand(
  `cd "${REMOTE_TABS_DIR}" 2>/dev/null || exit 0
set -- *.sh
tab_files=
for f in pty-*-*.*; do [ -f "$f" ] && tab_files="$tab_files $f"; done
tabs_with_hook_files=
for g in "${REMOTE_HOOK_DIR}"/pty-*-*.*; do
  [ -f "$g" ] || continue
  tab=\${g##*/}; tab=\${tab%%.*}
  [ "$tab" = "$seen" ] && continue
  seen=$tab
  tabs_with_hook_files="$tabs_with_hook_files $tab"
done
${PROCESSES_RUNNING_ON_THE_MACHINE}
[ -n "$running" ] || exit 0
koloft_tmux=$(printf '%s\\n' "$running" | LC_ALL=C sed -n '/^[^ ]*tmux -L koloft /p')
${TMUX_LINES_DROPPED}
for f in *.env *.auth.json; do
  [ -f "$f" ] && [ -n "$(find "$f" -mmin +${SECRET_FILES_NO_TAB_READS_AFTER_MIN} 2>/dev/null)" ] || continue
  case "$f" in *.env) tab=\${f%.env} ;; *) tab=\${f%.auth.json} ;; esac
  case "$running" in *"/.koloft/tabs/$tab.sh"*) continue ;; esac
  rm -f "$f"
done
fresh=$(find . -maxdepth 1 -type f -mmin -${FILES_OF_A_TAB_NO_PROCESS_NAMES_GO_AFTER_MIN} 2>/dev/null) || exit 0
fresh="$fresh
$(find "${REMOTE_HOOK_DIR}" -maxdepth 1 -type f -mmin -${FILES_OF_A_TAB_NO_PROCESS_NAMES_GO_AFTER_MIN} 2>/dev/null)"
for f in "$@"; do
  [ -f "$f" ] || continue
  tab=\${f%.sh}
  case "$running$fresh" in *"/$tab."*) continue ;; esac
  s=$(cat "$tab.started-by" 2>/dev/null)
  [ -n "$s" ] && case "$running" in *"/$s."*) continue ;; esac
  for g in "$tab".*; do case "$g" in ${oneReadLaterByAnAgent}) ;; *) rm -f "$g" ;; esac; done
  rm -f "${REMOTE_HOOK_DIR}/$tab".*
done
for tab in $tabs_with_hook_files; do
  [ -f "$tab.sh" ] && continue
  case "$running$fresh" in *"/$tab."*) continue ;; esac
  rm -f "${REMOTE_HOOK_DIR}/$tab".*
done
files_jobs_start_from() { ${sayTabFilesJobsStartFromOrFail}; }
tabs_in_use=
gone=
for f in $tab_files; do
  [ -f "$f" ] || continue
  tab=\${f%%.*}
  case "$f" in ${oneReadLaterByAnAgent}) ;; *) continue ;; esac
  [ -f "$tab.sh" ] && continue
  if [ -z "$tabs_in_use" ]; then
    kept_for_jobs=$(files_jobs_start_from) || break
    tabs_in_use="/
$(printf '%s\\n' "$running$fresh" | LC_ALL=C tr / '\\n' | LC_ALL=C sed -n 's/^\\(pty-[^.]*[.]\\).*/\\1/p')"
  fi
  case "
$kept_for_jobs
$tabs_in_use
" in *"
$f
"*|*"
$tab.
"*) ;; *) gone="$gone $f" ;; esac
done
[ -z "$gone" ] || rm -f $gone
asked=
for g in "${REMOTE_HOOK_DIR}"/${tmuxSessionName('')}*; do
  [ -f "$g" ] && [ -n "$(find "$g" -mmin +${FILES_OF_A_TAB_NO_PROCESS_NAMES_GO_AFTER_MIN} 2>/dev/null)" ] || continue
  if [ -z "$asked" ]; then
    asked=1
    command -v timeout >/dev/null || exit 0
    live=$(timeout ${TMUX_LIST_ANSWERS_WITHIN_S} tmux -L koloft ls -F '#S' 2>&1) || case "$live" in *"no server running on"*|*"error connecting to"*"(No such file or directory)"*) [ -z "$koloft_tmux" ] || exit 0; live= ;; *) exit 0 ;; esac
  fi
  n=\${g##*/}; n=\${n%%.*}
  case "
$live
" in *"
$n
"*) ;; *) rm -f "$g" ;; esac
done
exit 0`
)

// PLATFORM§3
function pushTabDirBesideMachine(s: MachineTarget & { tabDir: string }): string {
  const onTheMachine =
    `umask 077; find "$HOME/.koloft/tabs" -name \\*${TAB_PASS_FILE_SUFFIX} -mmin +${PASS_FILES_OF_FAILED_LAUNCHES_GO_AFTER_MIN} -delete 2>/dev/null; ` +
    `${SWEEP_FILES_NO_RUNNING_TAB_READS}; ` +
    `test -d "$HOME/.koloft/${s.machine.name}" && mkdir -p "$HOME/.koloft/tabs" ` +
    `&& tar xmf - -C "$HOME/.koloft/tabs" && echo ${TAB_IN}`
  return `COPYFILE_DISABLE=1 tar cf - --no-xattrs -C ${shq(s.tabDir)} . | ssh ${s.sshOptions.join(' ')} ${shq(s.host)} ${shq(onTheMachine)}`
}

export function tabPushed(s: MachineTarget & { tabDir: string }): string {
  const pushTab = pushTabDirBesideMachine(s)
  return (
    `h=$(${pushTab}); case "$h" in *${TAB_IN}*) ;; *) ${pushMachine(s)} && ${pushTab} >/dev/null ;; esac ` +
    `|| { ${COULD_NOT_CONNECT}; rm -rf ${shq(s.tabDir)}; exit 4; }; rm -rf ${shq(s.tabDir)}; `
  )
}

// PLATFORM§33 PLATFORM§77
export function launchLine(s: LaunchLineSpec): string {
  const opts = s.sshOptions.join(' ')
  const host = shq(s.host)
  const run = `ssh -tt ${opts} ${host} "sh \\"\\$HOME/.koloft/tabs/${s.tabId}.sh\\" $a $COLUMNS $LINES"`
  const endingRead = `nohup ssh -n -o BatchMode=yes -o ConnectTimeout=${ENDING_READ_GIVES_UP_CONNECTING_AFTER_S} ${opts} ${host} "sh \\"\\$HOME/.koloft/tabs/${s.tabId}.sh\\" ${ENDING_READ}" >/dev/null 2>&1`
  return (
    `${tabPushed(s)}a=${s.mode}; while :; do ${run}; c=$?; [ "$c" = ${SSH_LINK_BROKE_EXIT} ] || { ` +
    `[ "$c" = 0 ] || [ "$c" = ${LEFT_WITH_NO_ENDING_ON_THE_MACHINE_EXIT} ] || echo "[Koloft] the session on the machine stopped with exit code $c — see above"; ( ${endingRead} & ); exit "$c"; }; ` +
    `a=attach; ${TURN_OFF_MOUSE_FOCUS_PASTE_AND_ALT_SCREEN}; clear; ` +
    `echo '${RECONNECT_NOTICE}'; sleep 2; done`
  )
}

export interface UtilShellLineSpec {
  host: string
  sshOptions: string[]
  machine: MachinePackage
  tabId: string
  dir: string
  tabDir: string
}

const NO_MACHINE_PACKAGE_EXIT = 97

// PLATFORM§33
export function utilShellLine(s: UtilShellLineSpec): string {
  const m = `"$HOME/.koloft/${s.machine.name}"`
  const untilOwningTab = `test -d ${m} || exit ${NO_MACHINE_PACKAGE_EXIT}; env ${OWNING_TAB_ENV}=`
  const afterOwningTab = ` sh ${m}/util.sh ${shq(s.dir)} ${s.tabId}`
  const ssh = `${s.sshOptions.join(' ')} ${shq(s.host)}`
  const shell = `ssh -t ${ssh} ${shq(untilOwningTab)}"$${OWNING_TAB_ENV}"${shq(afterOwningTab)}" $COLUMNS $LINES"`
  const shellItselfExited97 = `ssh -n ${ssh} ${shq(`test -d ${m}`)} && exit ${NO_MACHINE_PACKAGE_EXIT}`
  return (
    `${tabPushed(s)}clear; ${shell}; c=$?; [ "$c" = ${NO_MACHINE_PACKAGE_EXIT} ] || exit "$c"; ${shellItselfExited97}; ` +
    `${pushMachine(s)} || { ${COULD_NOT_CONNECT}; exit 4; }; clear; ${shell}; exit`
  )
}

// PLATFORM§38
export function resizeStandInCmd(tabId: string, cols: number, rows: number): string {
  return remoteShCommand(
    `f="${remotePtsFile('$1')}"\n[ -s "$f" ] && stty -F "$(cat "$f")" cols "$2" rows "$3"`,
    [tabId, String(cols), String(rows)]
  )
}

export const LEFT_TO_ANOTHER_TAB = 'left-to-another-tab '

// ADR-0044
export function killSessionCmd(
  tmuxName: string,
  nameIfARenameLandedFirst?: string,
  tabWhoseNameFileToTryLast?: string
): string {
  const names = nameIfARenameLandedFirst ? [tmuxName, nameIfARenameLandedFirst] : [tmuxName]
  assertSafeNames(...names)
  const kill = (name: string): string =>
    `tmux -L koloft kill-session -t ${name} 2>/dev/null && { printf %s ${name}; exit 0; }`
  const tries = tabWhoseNameFileToTryLast
    ? [
        `b="$(cat "${remoteTabPath('$1')}.started-by" 2>/dev/null)"`,
        ...names.map(
          (name) =>
            `if ${anotherTabsSession(name, '"$1"')}; then printf '${LEFT_TO_ANOTHER_TAB}%s\\n' ${name}; else ${kill(name)}; fi`
        ),
        `for f in "${REMOTE_TABS_DIR}/$b" "${remoteTabPath('$1')}"; do`,
        `n="$(cat "$f.tmux" 2>/dev/null)"`,
        `case "$n" in k-?*) ;; *) continue ;; esac`,
        `${anotherTabsSession('$n', '"$1"')} && continue`,
        `tmux -L koloft kill-session -t "$n" 2>/dev/null && { printf %s "$n"; exit 0; }`,
        'done'
      ]
    : names.map(kill)
  return remoteAnswerCommand(
    [...tries, 'exit 1'].join('\n'),
    tabWhoseNameFileToTryLast ? [tabWhoseNameFileToTryLast] : []
  )
}

export function renameSessionCmd(tabId: string, from: string, to: string): string {
  assertSafeNames(tabId, from, to)
  return remoteShCommand(
    `tmux -L koloft rename-session -t ${from} ${to} && printf %s ${to} > "${remoteTabPath(tabId)}.tmux"`
  )
}
