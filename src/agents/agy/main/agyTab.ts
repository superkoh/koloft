import { shq } from '@shared/shellQuote'
import { KEEPS_ENTER_FROM_A_MENU_OR_A_LAST_BACKSLASH, withoutControls } from '@core/typeKeys'
import { record } from '@core/unknownValue'
import { agent } from '../agent'
import { AGY_APP_DIR, AGY_LIST_JS, TOP_LEVEL_ROWS, TOP_LEVEL_ROWS_BEFORE_1_6_4 } from './agyStore'
import {
  AGY_ENV_THAT_SIGNS_IN_AS_ANOTHER_ACCOUNT,
  AGY_KEY_ENV,
  OWNERS_SKILLS,
  ownersSkillsFrom,
  SHARED_FILES,
  SHARED_FOLDERS,
  THEMES,
  SKILL_FILE,
  SKILLS_LIST,
  type OwnersSkills
} from './agyAccounts'
import { BEFORE_SHARED } from '../../kit/main/accountFolder'
import { AGY_COST_ENV, AGY_LOG_ENV, AGY_LOG_POINTER_SUFFIX, AGY_START_ENV } from './agyHooks'
import { NOTICE_ENV, remoteNoticeFile } from '../../../main/hookFiles'
import { type StandingInstructions } from '../../../main/standingInstructions'
import { CSRF_ENV, CSRF_ENV_TAKEN_SINCE, CSRF_FLAG, CSRF_HEADER, SERVICE, WAITING } from './agyApi'
import { AGY_LOGS_FOLDER } from '../shared/agyBrain'
import {
  AGY_CHOSEN_IN_THE_TAB,
  takeTheChoiceHandedOver,
  takeTheChosenAgy,
  VERSION_CHOSEN_IN_THE_TAB
} from './agyCopyOnAMachine'
import { AGY_VERSION_FILE } from './agyMinimum'
import type { OwnCopyWanted } from '../../../main/remote/ownCopy'
import { VERSION_AT_LEAST_AWK } from '../../../main/cliMinimums'
import { LOOK_AT_THE_SHELL_FILES } from '../../../main/remote/gitAccounts'
import { remoteAnswerCommand, remoteShCommand } from '../../../main/remote/install'
import type { FirstMessage, TabProgram } from '../../../main/host/machine'
import {
  EXEC_ARGS_THROUGH_THE_STATUS_RELAY,
  skillsFromMachineLine
} from '../../../main/remote/launch'
import {
  REMOTE_COMPILE_CACHE,
  REMOTE_HOOK_DIR,
  REMOTE_HOME,
  REMOTE_TABS_DIR,
  remoteMachineDir,
  STATUS_LINE_DIR
} from '../../../main/remote/paths'
import { STATUS_RELAY_FILE } from '../../../main/remote/statusRelay'

const AGY_STATUS_FRAMES_ENV = 'AGY_CLI_OSC7501'
export const AGY_KEY_FROM_KOLOFT = 'KOLOFT_AGY_KEY'
export const AGY_SIGN_IN_FROM_KOLOFT = 'KOLOFT_AGY_SIGN_IN'

// AGY§8 AGY§19
const onlyConversations = (conversations: string[]): string[] => [
  ...conversations.flatMap((conversation) => [
    `--include=/${conversation}/`,
    `--include=/${conversation}/*.md.metadata.json`,
    `--include=/${conversation}/*.md`,
    `--include=/${conversation}/.system_generated/`,
    `--include=/${conversation}/.system_generated/logs/`,
    `--include=/${conversation}/.system_generated/logs/transcript.jsonl`
  ]),
  '--exclude=*'
]
// PLATFORM§34
export const AGY_BRAIN_FLAGS = ['--inplace', '-m', '--delete', ...onlyConversations(['*'])]
// PLATFORM§34
export const agyBrainFlagsForConversations = (ids: string[]): string[] => [
  '--inplace',
  '-m',
  ...onlyConversations(ids)
]
export const AGY_REMOTE_GEMINI = '.gemini'
export const AGY_REMOTE_BRAIN = `${AGY_REMOTE_GEMINI}/${AGY_APP_DIR}/brain`

export const AGY_HOOK_FILE = 'agy-hook.sh'
export const AGY_TITLE_FILE = 'agy-title.sh'
export const AGY_STATUSLINE_FILE = `${STATUS_LINE_DIR}agy.sh`

const REMOTE_GEMINI = `$HOME/${AGY_REMOTE_GEMINI}`
const REMOTE_NODE = `${REMOTE_HOME}/node/bin/node`

// AGY§4
export function remoteAgyHome(account: string): string {
  return `"${REMOTE_HOME}/agy"/${shq(account)}`
}

const AGY_LOG_SUFFIX = '.agy.jsonl'

export function agyLogName(tabId: string): string {
  return `${tabId}${AGY_LOG_SUFFIX}`
}

export function tabThatWroteAgyLog(logName: string): string {
  return logName.endsWith(AGY_LOG_SUFFIX) ? logName.slice(0, -AGY_LOG_SUFFIX.length) : logName
}

export function agyCostName(tabId: string): string {
  return `${tabId}.agy-cost`
}

// AGY§11
export const AGY_KEEP_COST_SH = `f="${REMOTE_TABS_DIR}/$1"; cat > "$f.$$" && mv -f "$f.$$" "$f" || rm -f "$f.$$"`

export const AGY_DROP_COST_SH = `rm -f "${REMOTE_TABS_DIR}/$1"`

// AGY§11
export function agyLogPointer(conversationId: string): string {
  return `k-${conversationId}${AGY_LOG_POINTER_SUFFIX}`
}

export function runMachineScript(machineName: string, file: string): string {
  return `/bin/sh "${remoteMachineDir(machineName)}/${file}"`
}

export interface AgyMachineLaunch {
  tabId: string
  cwd: string
  resumeId?: string
  env: Record<string, string>
  updateSwitchesNow(): Promise<Record<string, string>>
  portOffset?: number
  standing?: StandingInstructions
  program: TabProgram
}

export interface AgyMachinePlan {
  attach: boolean
  tmuxName: string
  spawnCwd: string
  shell: string
  launchCommand(): string
  resized(id: string, cols: number, rows: number): void
}

export interface AgyTabSpec {
  tabId: string
  account: string
  banner?: string
  args: string[]
  firstMessage?: string
  apiToken: string
  settings: string
  hooks: string
  skillsList?: string
  onboarding?: string
  start?: string
  koloftSkill: boolean
  docsSkill: boolean
  ownCopy?: OwnCopyWanted
  tellThatTheirsIsNewer?: boolean
}

const START_OF_THIS_RUN = '"$T.start.$$.json"'

// AGY§31
export const AGY_SKILLS = `${AGY_APP_DIR}/skills`

export const FIRST_MESSAGE_TYPED_LINE = '{"koloftTyped":"first-message"}'

// AGY§15 AGY§31 ADR-0071
const typedOnceItIsIdle = (log: string, text: string): FirstMessage => ({
  pieces: [withoutControls(text) + KEEPS_ENTER_FROM_A_MENU_OR_A_LAST_BACKSLASH],
  asAPaste: true,
  thenKeys: ['Enter'],
  onceTrue: `grep -q '"agent_state" *: *"idle"' "${log}"`,
  onceTyped: `printf '%s\\n' ${shq(FIRST_MESSAGE_TYPED_LINE)} >> "${log}"`
})

// AGY§4 AGY§5 AGY§6
export function agyTab(s: AgyTabSpec): TabProgram {
  const own = `$A/${AGY_APP_DIR}`
  const log = `${REMOTE_HOOK_DIR}/${agyLogName(s.tabId)}`
  const link = (rel: string): string =>
    `[ "$(readlink "$A/${rel}")" = "$G/${rel}" ] || { rm -rf "$A/${rel}"; ln -s "$G/${rel}" "$A/${rel}"; }`
  const seed = (file: string, target: string): string =>
    `[ -f "$T.${file}" ] && { [ -f "${target}" ] || mv "$T.${file}" "${target}"; rm -f "$T.${file}"; }`
  const exported = [
    AGY_LOG_ENV,
    AGY_COST_ENV,
    NOTICE_ENV,
    AGY_STATUS_FRAMES_ENV,
    ...(s.start ? [AGY_START_ENV] : [])
  ]
  const run = [
    ...(s.start ? [`mv -f "$T.start.json" ${START_OF_THIS_RUN}`] : []),
    // PLATFORM§35
    ...(s.banner ? [`printf '%s\\n' ${shq(s.banner)}`] : []),
    `A=${remoteAgyHome(s.account)}; G="${REMOTE_GEMINI}"`,
    `mkdir -p "${own}/cache" "$A/config" "${REMOTE_HOOK_DIR}" && chmod 700 "${REMOTE_HOME}/agy"`,
    ...SHARED_FOLDERS.map((d) => `mkdir -p "$G/${d}"; ${link(d)}`),
    ...SHARED_FILES.map((f) => `mkdir -p "$(dirname "$G/${f}")"; ${link(f)}`),
    `t="$A/${THEMES}"; g="$G/${THEMES}"; mkdir -p "$g" 2>/dev/null`,
    `[ -d "$t" ] && [ ! -L "$t" ] && [ ! -e "$t${BEFORE_SHARED}" ] && [ "$(cd "$t" && pwd -P)" != "$(cd "$g" 2>/dev/null && pwd -P)" ] && ( for f in "$t"/*; do n="$g/\${f##*/}"; [ ! -e "$f" ] || [ -e "$n" ] || [ -L "$n" ] || cp -RL "$f" "$n" || { rm -rf "$n"; exit 1; }; done ) 2>/dev/null && mv "$t" "$t${BEFORE_SHARED}"`,
    `[ -e "$t" ] || [ -L "$t" ] || ln -s "$g" "$t"`,
    `mv -f "$T.settings.json" "${own}/settings.json" && mv -f "$T.hooks.json" "$A/config/hooks.json"`,
    // AGY§31
    s.skillsList ? `mv -f "$T.skills.json" "$A/${SKILLS_LIST}"` : `rm -f "$A/${SKILLS_LIST}"`,
    seed('onboarding.json', `${own}/cache/onboarding.json`),
    // PLATFORM§75
    `[ -n "$${AGY_SIGN_IN_FROM_KOLOFT}" ] && { [ -f "${own}/antigravity-oauth-token" ] || ( umask 077; printf '%s' "$${AGY_SIGN_IN_FROM_KOLOFT}" > "${own}/antigravity-oauth-token" ); }; unset ${AGY_SIGN_IN_FROM_KOLOFT}`,
    skillsFromMachineLine(`$A/${AGY_SKILLS}`, '$M', { docs: s.docsSkill, koloft: s.koloftSkill }),
    `[ -n "$${AGY_KEY_FROM_KOLOFT}" ] && { ${AGY_KEY_ENV}="$${AGY_KEY_FROM_KOLOFT}"; export ${AGY_KEY_ENV}; }; unset ${AGY_KEY_FROM_KOLOFT}`,
    `${AGY_LOG_ENV}="${log}"`,
    `${AGY_COST_ENV}="${REMOTE_TABS_DIR}/${agyCostName(s.tabId)}"; rm -f "$${AGY_COST_ENV}"`,
    `${NOTICE_ENV}="${remoteNoticeFile(s.tabId)}"`,
    // AGY§10 AGY§29
    `${AGY_STATUS_FRAMES_ENV}=off`,
    ...(s.start ? [`${AGY_START_ENV}=${START_OF_THIS_RUN}`] : []),
    `export ${exported.join(' ')}`,
    // AGY§16
    ...takeTheChoiceHandedOver(`$(cat "$M/${AGY_VERSION_FILE}" 2>/dev/null)`),
    `c=${shq(`${CSRF_FLAG}=${s.apiToken}`)}; awk -v a=${VERSION_CHOSEN_IN_THE_TAB} -v b=${CSRF_ENV_TAKEN_SINCE} ${shq(VERSION_AT_LEAST_AWK)} && { ${CSRF_ENV}=${shq(s.apiToken)}; export ${CSRF_ENV}; c=; }`,
    [
      `set -- ${AGY_CHOSEN_IN_THE_TAB}`,
      `--gemini_dir=${remoteAgyHome(s.account)}`,
      '${c:+"$c"}',
      ...s.args.map(shq)
    ].join(' '),
    // AGY§29
    ...EXEC_ARGS_THROUGH_THE_STATUS_RELAY
  ]
  const file = (name: string): string => `${s.tabId}.${name}`
  return {
    run: run.map((line) => `  ${line}\n`).join(''),
    firstMessage: s.firstMessage ? typedOnceItIsIdle(log, s.firstMessage) : undefined,
    ensureTool: agent.command,
    ownCopy: s.ownCopy,
    beforeTmux: s.ownCopy
      ? takeTheChosenAgy({
          tabId: s.tabId,
          themesIn: [`"${REMOTE_GEMINI}"`, remoteAgyHome(s.account)],
          log,
          tellThatTheirsIsNewer: !!s.tellThatTheirsIsNewer
        })
      : '',
    whenItEnds: s.start ? `rm -f ${START_OF_THIS_RUN}` : '',
    envThatWouldSignItInAsAnotherAccount: AGY_ENV_THAT_SIGNS_IN_AS_ANOTHER_ACCOUNT,
    files: {
      [file('settings.json')]: s.settings,
      [file('hooks.json')]: s.hooks,
      ...(s.skillsList ? { [file('skills.json')]: s.skillsList } : {}),
      ...(s.onboarding ? { [file('onboarding.json')]: s.onboarding } : {}),
      ...(s.start ? { [file('start.json')]: s.start } : {})
    }
  }
}

const CONFIG_SPLIT = '\u0001'
const ACCOUNT_SPLIT = '\u0002'
const SKILL_SPLIT = '\u0003'

// AGY§4 AGY§5 AGY§31
export function readAgyConfigCmd(account: string): string {
  const f = (p: string): string => `cat "${p}" 2>/dev/null; printf '${CONFIG_SPLIT}'`
  return remoteAnswerCommand(
    [
      `A=${remoteAgyHome(account)}`,
      f(`${REMOTE_GEMINI}/${AGY_APP_DIR}/settings.json`),
      f(`${REMOTE_GEMINI}/config/hooks.json`),
      f(`$A/${AGY_APP_DIR}/settings.json`),
      `for s in "${REMOTE_HOME}/agy"/*/${AGY_APP_DIR}/settings.json; do cat "$s" 2>/dev/null; printf '${ACCOUNT_SPLIT}'; done`,
      `printf '${CONFIG_SPLIT}%s${CONFIG_SPLIT}' "$HOME"`,
      `(\n${LOOK_AT_THE_SHELL_FILES}\n)`,
      `printf '${CONFIG_SPLIT}'`,
      `d="${REMOTE_GEMINI}/${OWNERS_SKILLS}"`,
      `if [ -d "$d" ]; then (cd -P "$d" && pwd -P); printf '${CONFIG_SPLIT}'; for f in "$d"/*/${SKILL_FILE}; do if [ -f "$f" ]; then printf '%s${SKILL_SPLIT}%s\\n' "$(cd -P "\${f%/*}" && pwd -P)" "$(realpath "$f" 2>/dev/null || readlink -f "$f" 2>/dev/null)"; fi; done; fi`
    ].join('\n')
  )
}

export interface RemoteAgyConfig {
  ownersSettings: Record<string, unknown>
  ownersHooks: Record<string, unknown>
  ownSettings: Record<string, unknown>
  accountsSettings: Record<string, unknown>[]
  home: string
  shellFiles: string | undefined
  ownersSkills: OwnersSkills | undefined
}

export function parseAgyConfig(stdout: string): RemoteAgyConfig {
  const parsed = (text = ''): Record<string, unknown> => {
    try {
      return record(JSON.parse(text))
    } catch {
      return {}
    }
  }
  const [
    ownersSettings,
    ownersHooks,
    ownSettings,
    accounts = '',
    home = '',
    shellFiles,
    skillsFolder = '',
    skillFiles = ''
  ] = stdout.split(CONFIG_SPLIT)
  const lines = (text: string): string[] => text.split('\n').filter(Boolean)
  const [folder] = lines(skillsFolder)
  return {
    ownersSettings: parsed(ownersSettings),
    ownersHooks: parsed(ownersHooks),
    ownSettings: parsed(ownSettings),
    accountsSettings: accounts.split(ACCOUNT_SPLIT).filter(Boolean).map(parsed),
    home,
    shellFiles,
    ownersSkills: folder
      ? ownersSkillsFrom(
          folder,
          lines(skillFiles).map((line) => {
            const [skillFolder, file = ''] = line.split(SKILL_SPLIT)
            return { folder: skillFolder, file }
          })
        )
      : undefined
  }
}

// AGY§8
const AGY_TITLE_READ_JS = `import fs from 'fs'
import { DatabaseSync } from 'node:sqlite'
const [db, ann, id] = process.argv.slice(1)
let title = ''
if (fs.existsSync(db)) {
  let sqlite
  try {
    sqlite = new DatabaseSync(db, { readOnly: true })
    const row = sqlite.prepare('select title from conversation_summaries where conversation_id = ?').get(id)
    if (typeof row?.title === 'string') title = row.title
  } catch {} finally {
    sqlite?.close()
  }
}
if (title) {
  process.stdout.write(JSON.stringify({ title }))
} else {
  let pbtxt = ''
  try { pbtxt = fs.readFileSync(ann, 'utf8') } catch {}
  process.stdout.write(JSON.stringify(pbtxt ? { pbtxt } : {}))
}
`

// AGY§8
export function agyTitleCmd(conversationId: string): string {
  return remoteAnswerCommand(
    `[ -x "${REMOTE_NODE}" ] || exit 0
exec "${REMOTE_NODE}" --no-warnings --experimental-sqlite --input-type=module -e ${shq(AGY_TITLE_READ_JS)} "${REMOTE_GEMINI}/${AGY_APP_DIR}/conversation_summaries.db" "${REMOTE_GEMINI}/${AGY_APP_DIR}/annotations/$1.pbtxt" "$1"`,
    [conversationId]
  )
}

// AGY§8
export function listAgyCmd(accountNames: string[]): string {
  return remoteAnswerCommand(
    `[ -x "${REMOTE_NODE}" ] || { echo "Koloft's Node is not on this machine yet." >&2; exit 1; }
exec "${REMOTE_NODE}" --no-warnings --experimental-sqlite --input-type=module -e ${shq(AGY_LIST_JS)} "${REMOTE_GEMINI}/${AGY_APP_DIR}" "${REMOTE_HOME}/agy" "$@"`,
    [TOP_LEVEL_ROWS, TOP_LEVEL_ROWS_BEFORE_1_6_4, ...accountNames]
  )
}

// AGY§9 AGY§24
export function agyHeldCmd(conversationId: string): string {
  return remoteShCommand(
    `l="${REMOTE_GEMINI}/${AGY_APP_DIR}/presence/$1.lock"
[ -f "$l" ] && command -v flock >/dev/null 2>&1 || exit 0
flock -n "$l" true || exit 1`,
    [conversationId]
  )
}

export const AGY_HELD_ELSEWHERE_EXIT = 1

const AGY_SEND = 'send'
const AGY_RENAME = 'rename'
const AGY_CANCEL_STEP = 'cancel-step'
const AGY_LIST_TASKS = 'tasks'
const AGY_READ_ASK = 'read-ask'
const AGY_REPLY = 'reply'
export type AgyApiAction =
  | typeof AGY_SEND
  | typeof AGY_RENAME
  | typeof AGY_CANCEL_STEP
  | typeof AGY_LIST_TASKS
  | typeof AGY_READ_ASK
  | typeof AGY_REPLY
  | 'carry-on'

const LOCALHOST_CALL_TIMEOUT_MS = 3_000
const NO_SEND_STARTS_AFTER_MS = 15_000
export const AGY_SEND_SSH_OUTLASTS_THE_SCRIPT_MS = 30_000

// AGY§16 AGY§29
const AGY_API_JS = `import fs from 'fs'
import { execFileSync } from 'child_process'
const started = Date.now()
const [tmuxName, cascadeId, action] = process.argv.slice(1)
const text = fs.readFileSync(0, 'utf8')
const out = (cmd, args) => {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  } catch {
    return ''
  }
}
const pane = out('tmux', ['-L', 'koloft', 'list-panes', '-s', '-t', '=' + tmuxName + ':', '-F', '#{pane_pid}']).trim().split('\\n')[0]
const procs = out('ps', ['-A', '-ww', '-o', 'pid=,ppid=,args=']).split('\\n').flatMap((line) => {
  const m = /^\\s*(\\d+)\\s+(\\d+)\\s+(.*)$/.exec(line)
  return m ? [{ pid: m[1], ppid: m[2], args: m[3] }] : []
})
const tree = new Set([pane])
for (let size = 0; size !== tree.size; ) {
  size = tree.size
  for (const p of procs) if (tree.has(p.ppid)) tree.add(p.pid)
}
const isTheRelay = (args) => args.includes('/${STATUS_RELAY_FILE} ')
let argsThenEnvByPid
const fromEnv = (p) => {
  try {
    const env = fs.readFileSync('/proc/' + p.pid + '/environ', 'utf8').split('\\0')
    return env.find((e) => e.startsWith('${CSRF_ENV}='))?.slice(${CSRF_ENV.length + 1})
  } catch {
    argsThenEnvByPid ??= new Map(
      out('ps', ['e', '-A', '-ww', '-o', 'pid=,args=']).split('\\n').flatMap((line) => {
        const m = /^\\s*(\\d+)\\s(.*)$/.exec(line)
        return m ? [[m[1], m[2]]] : []
      })
    )
    return [...(argsThenEnvByPid.get(p.pid) ?? '').matchAll(/ ${CSRF_ENV}=(\\S+)/g)].pop()?.[1]
  }
}
const tokenOf = (p) => fromEnv(p) ?? /${CSRF_FLAG}=(\\S+)/.exec(p.args)?.[1]
const holders = procs
  .filter((p) => tree.has(p.pid) && !isTheRelay(p.args))
  .map((p) => ({ ...p, token: tokenOf(p) }))
  .filter((p) => p.token)
const fail = async (why) => {
  await new Promise((done) => process.stderr.write(why + '\\n', done))
  process.exit(1)
}
const agy = holders.find((p) => !holders.some((h) => h.pid === p.ppid))
if (!agy) await fail('no agy with an API token runs in tmux session ' + tmuxName)
const token = agy.token
function ports() {
  const listed = out('lsof', ['-nP', '-a', '-p', agy.pid, '-iTCP', '-sTCP:LISTEN', '-Fn'])
    .split('\\n')
    .flatMap((l) => (l.startsWith('n') ? [Number(/:(\\d+)$/.exec(l)?.[1])] : []))
  if (listed.length) return listed
  const inodes = new Set()
  try {
    for (const fd of fs.readdirSync('/proc/' + agy.pid + '/fd')) {
      try {
        const m = /^socket:\\[(\\d+)\\]$/.exec(fs.readlinkSync('/proc/' + agy.pid + '/fd/' + fd))
        if (m) inodes.add(m[1])
      } catch {}
    }
  } catch {}
  return ['/proc/net/tcp', '/proc/net/tcp6'].flatMap((f) => {
    let table = ''
    try {
      table = fs.readFileSync(f, 'utf8')
    } catch {}
    return table.split('\\n').flatMap((l) => {
      const c = l.trim().split(/\\s+/)
      return c.length > 9 && c[3] === '0A' && inodes.has(c[9]) ? [parseInt(c[1].split(':')[1], 16)] : []
    })
  })
}
const post = async (port, method, body) => {
  const r = await fetch('http://127.0.0.1:' + port + '${SERVICE}' + method, {
    method: 'POST',
    headers: { 'content-type': 'application/json', '${CSRF_HEADER}': token },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(${LOCALHOST_CALL_TIMEOUT_MS})
  })
  const t = await r.text()
  if (r.status !== 200) throw new Error(method + ' ' + r.status + ': ' + t.slice(0, 200))
  return t ? JSON.parse(t) : {}
}
const why = (e) => e.message + (e.cause?.message ? ' (' + e.cause.message + ')' : '')
const refused = []
const onlyWhatWaited = (s) => {
  const waits = s.status === '${WAITING}'
  const { internalMetadata, toolCall } = s.metadata ?? {}
  if (!waits && !internalMetadata?.statusTransitions?.some((m) => m.updatedStatus === '${WAITING}')) return {}
  const mcp = waits && s.requestedInteraction?.permission?.resource?.action === 'mcp'
  return {
    status: s.status,
    ...(waits && { requestedInteraction: s.requestedInteraction }),
    metadata: { internalMetadata, ...(mcp && { toolCall }) }
  }
}
const readAsk = async (port) => {
  for (const id of [cascadeId, ...JSON.parse(text)]) {
    const read = await post(port, 'GetCascadeTrajectory', { cascadeId: id }).catch((e) => {
      if (id === cascadeId) throw e
    })
    const { trajectoryId, steps = [] } = read?.trajectory ?? {}
    if (steps.some((s) => s.status === '${WAITING}'))
      return { now: Date.now(), conversationId: id, trajectory: { trajectoryId, steps: steps.map(onlyWhatWaited) } }
  }
  return {}
}
const oneCall = {
  '${AGY_RENAME}': (port) =>
    post(port, 'UpdateConversationAnnotations', { cascadeId, annotations: { title: text }, mergeAnnotations: true }),
  '${AGY_CANCEL_STEP}': (port) => post(port, 'CancelCascadeSteps', { cascadeId, stepIndices: [Number(text)] }),
  '${AGY_LIST_TASKS}': (port) => post(port, 'ListBackgroundTasks', { cascadeId }),
  '${AGY_READ_ASK}': readAsk,
  '${AGY_REPLY}': (port) => post(port, 'HandleCascadeUserInteraction', JSON.parse(text))
}[action]
const again = () => new Promise((done) => setTimeout(done, 100, Date.now() - started < ${NO_SEND_STARTS_AFTER_MS}))
const anEscLeftUnread = ({ status, trajectory }) => {
  const dir = process.env.HOME + '/${AGY_REMOTE_BRAIN}/' + cascadeId + '/${AGY_LOGS_FOLDER}/messages/'
  const why = trajectory.executorMetadatas?.at(-1)?.terminationReason
  const senderOf = (id) => JSON.parse(fs.readFileSync(dir + id + '.json', 'utf8')).sender
  const stopped = status === 'CASCADE_RUN_STATUS_IDLE' && why === 'EXECUTOR_TERMINATION_REASON_USER_CANCELED'
  return stopped && fs.readdirSync(dir + 'undelivered').some((id) => senderOf(id) === 'user')
}
for (const port of new Set(ports().filter((p) => Number.isInteger(p) && p > 0))) {
  if (oneCall) {
    let reply
    try {
      await post(port, 'GetStatus', {})
      reply = await oneCall(port)
    } catch (e) {
      refused.push('port ' + port + ': ' + why(e))
      continue
    }
    await new Promise((done) => process.stdout.write(JSON.stringify(reply), done))
    process.exit(0)
  }
  let read
  try {
    await post(port, 'GetStatus', {})
    do read = await post(port, 'GetCascadeTrajectory', { cascadeId })
    while (action === 'carry-on' && read.status === 'CASCADE_RUN_STATUS_CANCELING' && (await again()))
  } catch (e) {
    refused.push('port ' + port + ': ' + why(e))
    continue
  }
  const cascadeConfig = (read.trajectory?.steps ?? []).map((s) => s?.userInput?.userConfig).filter(Boolean).pop()
  if (!cascadeConfig) await fail('its conversation holds no settings to send with')
  if (Date.now() - started > ${NO_SEND_STARTS_AFTER_MS})
    await fail('finding its API took over ${NO_SEND_STARTS_AFTER_MS} ms, too late to send')
  const carryOn = action === 'carry-on'
  if (carryOn && !anEscLeftUnread(read)) process.exit(0)
  const said = carryOn ? { items: [], continueExecution: true } : { items: [{ text }] }
  await post(port, 'SendUserCascadeMessage', { cascadeId, ...said, cascadeConfig }).then(
    () => process.exit(0),
    (e) => (e.name === 'TimeoutError' ? process.exit(0) : fail(why(e)))
  )
}
await fail('no port of agy ' + agy.pid + ' took it' + (refused.length ? ': ' + refused.join('; ') : ', as it listens on none'))
`

// AGY§16 AGY§29
export function agyApiCmd(tmuxName: string, conversationId: string, action: AgyApiAction): string {
  return remoteShCommand(
    `exec "${REMOTE_NODE}" --input-type=module -e ${shq(AGY_API_JS)} "$1" "$2" "$3"`,
    [tmuxName, conversationId, action]
  )
}

// AGY§11 AGY§29
export function agyStatuslineScript(): string {
  return `#!/bin/sh
D="$(cd "$(dirname "$0")" && pwd)"
node="${REMOTE_NODE}"
[ -x "$node" ] || exit 0
# PLATFORM§36
export NODE_COMPILE_CACHE="${REMOTE_COMPILE_CACHE}"
[ -d "$(pwd -P 2>/dev/null)" ] || cd / 2>/dev/null
[ -n "$COLUMNS" ] && export CCSTATUSLINE_WIDTH="$COLUMNS"
exec "$node" "$D/agy.cjs" "$D/ccstatusline.js" "$D/theme.json"
`
}
