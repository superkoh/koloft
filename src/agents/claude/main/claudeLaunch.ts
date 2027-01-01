import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import type { CronEffort, LaunchPermission } from '@shared/types'
import { shq } from '@shared/shellQuote'
import { portOffset } from '@shared/worktreeName'
import { pictureFolderIn } from '@shared/pastedPictures'
import { aboveItsTools } from '../../../main/agentLift'
import { agentPromptFile } from './claudePlugin'
import type { RemoteTab } from '../../../main/host/host'
import {
  KEEPS_ENTER_FROM_A_MENU_OR_A_LAST_BACKSLASH,
  typedPieces,
  wordsToType
} from '@core/typeKeys'
import type { FirstMessage, Machine, TabProgram } from '../../../main/host/machine'
import { ownerTextOver, type LaunchIdentity } from '../../../main/launchPrompt'
import {
  BESIDE_FIRST_PROMPT_SUFFIX,
  HAS_THE_INTERRUPT_HOOK_FN,
  settingsFilesOnAMachine
} from './claudeHooks'
import { FOR_KOLOFTS_COPY, WITH_THE_INTERRUPT_HOOK } from '../shared/interruptHookSettings'
import { NOTE_THE_CONFIG_FOLDER_THIS_TAB_USES_SH } from '../shared/settingsFilesOfStoppedJobs'
import { noticeLine } from '../../../main/hookFiles'
import { standingFor, type StandingInstructions } from '../../../main/standingInstructions'
import { resolveSpawnCwd } from '../../../main/projectInfo'
import {
  ACCOUNT_ENV_HELD_IN_MEMORY,
  AGENT_PLUGIN_DIR,
  DOCS_PLUGIN_DIR,
  EXEC_ARGS_THROUGH_THE_STATUS_RELAY,
  MACHINE_PICTURES_DIR_TAIL
} from '../../../main/remote/launch'
import {
  mirrorHookDir,
  REMOTE_HOOK_DIR,
  remoteMachineDir,
  remoteTabPath
} from '../../../main/remote/paths'
import { workbenchBrowserForMcp } from '../../../main/remote/browserRelay'
import { mirrorProjectsRoot } from './claudeMirror'
import { worktreeNameAround } from '../../../main/resumePlan'
import { claudeArgv } from './claudeArgs'
import { isAJobThatMayEditFiles } from './jobMoves'
import { modelToResumeOn, type ModelToResumeOn } from './resumeModel'
import type { OwnCopyWanted } from '../../../main/remote/ownCopy'
import { alsoTell } from '@agents/kit/main/ownCopyOnAMachine'
import { agent } from '../agent'
import {
  CLAUDE_CHOSEN_IN_THE_TAB,
  HAND_THE_CHOICE_TO_THE_TAB,
  handTheSwitchesOfTheirShellToTheTab,
  NO_COPY_CHOSEN,
  takeTheChosenClaude
} from './claudeCopyOnAMachine'
import { KOLOFTS_CLAUDE_ENV } from './advisorOnFable'
import type { ClaudeForATab } from './claudeProgram'
import { CLAUDE_AUTH_ENV_VARS } from './claudeAuthEnv'
import { CLAUDE_IS_AT_LEAST_FN } from './claudeMinimum'
import {
  A_SAVED_KEY_GOES_OUT_TOO,
  CLAUDE_STILL_UPDATING_FN,
  KEEPS_A_SAVED_KEY_FROM_A_GATEWAY_SINCE,
  UPDATED_TO_KEEP_A_SAVED_KEY_FROM_THE_GATEWAY_FN
} from './savedKeyToGateway'
import {
  acceptClaudeTrust,
  claudeJsonPath,
  claudeTrustsFolder,
  markClaudeOnboarded
} from './claudeTrust'
import { MCP_ENTRIES_CLAUDE_LOADS_JS, TRUST_CWD_JS, TRUSTED_JS } from './claudeTrustJs'
import { playwrightServersIn } from './claudeCatalog'
import { parsed } from '../../../main/mcpServers'

export interface ClaudeLaunch {
  root: string
  cwd?: string
  fallbackCwd?: string
  resumeSessionId?: string
  agentStartedUnder?: string
  attachesTo?: string
  worktree?: string
  model?: string
  effort?: CronEffort
  permission?: LaunchPermission
  firstPrompt?: string
  besideFirstPrompt?: string
  ownerWords?: string
  name?: string
  role?: string
  ownerText?: string
  conductor?: boolean
  scheduled?: boolean
  quietTurnEnds?: boolean
  trustFolder?: boolean
  workspaceParts?: string[]
}

export interface MachineTab {
  tracking: RemoteTab
  cwd: string
  root: string
  hookMirror: string
  attachTo?: string
  pickKey?: string
  skipsPermissionChecks: boolean
}

export type ClaudeLaunchPlan =
  | { ok: false; code: 'invalid-args' }
  | {
      ok: true
      spawnCwd: string
      cwd: string
      shell?: string
      launchCommand: (tabId: string) => string
      resized?: (tabId: string, cols: number, rows: number) => void
      conductor: boolean
      extraEnv?: {
        KOLOFT_FIRST_PROMPT?: string
        KOLOFT_SESSION_NAME?: string
        KOLOFT_PICTURE_FOLDER?: string
        KOLOFT_PORT_OFFSET?: string
        KOLOFT_AGENT_PLUGIN?: string
        KOLOFT_AGENT_PROMPT?: string
        KOLOFT_OWNER_TEXT?: string
        KOLOFT_DOCS_PLUGIN?: string
      }
      envSetForThisTab?: Record<string, string>
      claude?: ClaudeForATab
      machine?: MachineTab
    }

export interface MachineAccount {
  env: Record<string, string>
  banner: string
}

export interface ClaudeHereDeps {
  claudeIn(folder: string): Promise<ClaudeForATab>
  writeConductorMarker(tabId: string, role: string): void
  handOverOwnerWords(tabId: string, words: string): void
  leaveBesideFirstPrompt(tabId: string, text: string): void
  writeStandingFiles(tabId: string, standing: StandingInstructions): void
  koloftPrompt(quietTurnEnds?: boolean): string
  agentPlugin(): string | undefined
  docsPlugin(): string | undefined
  assistOf(cwd: string, resumeKey?: string): LaunchIdentity | undefined
  pastedPicturesDir(): string
}

export interface ClaudeOnMachineDeps {
  realPath(machine: string, p: string): string
  settings(): { skipPermissions: boolean; browserControl: boolean }
  agentTools(): boolean
  koloftPrompt(quietTurnEnds?: boolean): string
  docsWritingOn(): boolean
  pickAccount(launchKey: string, resumeSessionId?: string): Promise<MachineAccount | undefined>
  noAccountMessage(): string
  ownCopy(): OwnCopyWanted | undefined
  hookSettings(
    tabId: string,
    machineDir: string,
    allowKoloft: boolean,
    playwrightServers: string[],
    mayMoveFiles: boolean
  ): Record<string, unknown>
}

type ClaudeLaunchOnItsModel = ClaudeLaunch & Pick<ModelToResumeOn, 'unlessTheCopyNamesIt'>

async function onTheNewestOfItsModel(
  spec: ClaudeLaunch,
  pickedSinceItsLastReply?: string,
  on: { machine?: Machine; koloftsCopy?: string } = {}
): Promise<ClaudeLaunchOnItsModel> {
  if (!spec.resumeSessionId || spec.model) return spec
  return {
    ...spec,
    ...(await modelToResumeOn(spec.resumeSessionId, on, pickedSinceItsLastReply))
  }
}

export async function launchClaudeHere(
  d: ClaudeHereDeps,
  asked: ClaudeLaunch,
  modelPickedSinceItsLastReply?: string
): Promise<ClaudeLaunchPlan> {
  const cwd = resolveSpawnCwd(asked.cwd ?? asked.root)
  const claude = await d.claudeIn(cwd)
  const koloftsCopy = claude.koloftsCopy?.binary
  const program = process.env.KOLOFT_CLAUDE_CMD || 'claude'
  const envSetForThisTab = {
    // CC§12
    CLAUDE_CODE_FORCE_SYNC_OUTPUT: '1',
    CLAUDE_CODE_DECSTBM: '1',
    ...(koloftsCopy && { KOLOFT_CLAUDE_PROGRAM: koloftsCopy })
  }
  if (asked.attachesTo) {
    const attach = `exec ${aboveItsTools([program, 'attach', shq(asked.attachesTo)]).join(' ')}`
    return {
      ok: true,
      spawnCwd: cwd,
      cwd,
      conductor: false,
      launchCommand: () => attach,
      envSetForThisTab
    }
  }
  const spec = await onTheNewestOfItsModel(asked, modelPickedSinceItsLastReply, { koloftsCopy })
  const args = claudeArgv(program, {
    resumeSessionId: spec.resumeSessionId,
    worktree: spec.worktree,
    model: spec.model,
    effort: spec.effort,
    permission: spec.permission
  })
  if (!args.ok) return args
  try {
    markClaudeOnboarded(claudeJsonPath())
  } catch (err) {
    console.error('[koloft] could not mark Claude onboarding done', err)
  }
  if (spec.trustFolder) trustFolder(spec.cwd ?? spec.root)
  // CC§18 ADR-0026
  const pictures = spec.resumeSessionId
    ? undefined
    : pictureFolderIn(spec.firstPrompt ?? '', (folder) => folder === d.pastedPicturesDir())
  if (pictures) trustFolder(pictures)
  const launchCommand = `exec ${aboveItsTools(args.argv).join(' ')}`
  const worktree = spec.worktree ?? worktreeNameAround(cwd)
  // ADR-0029
  const assist = d.assistOf(cwd, spec.resumeSessionId)
  const conductor = !!spec.conductor || !!assist
  const role = spec.role ?? assist?.role
  // CC§23
  const ownerText = ownerTextOver(
    spec.ownerText ?? assist?.ownerText,
    conductor,
    spec.workspaceParts
  )
  const agentPlugin = d.agentPlugin()
  const standing = standingFor({
    koloftPrompt: !!agentPlugin && d.koloftPrompt(spec.quietTurnEnds),
    ownerText: spec.ownerText,
    conductor,
    workspaceParts: spec.workspaceParts,
    resumes: spec.resumeSessionId
  })
  const prompt =
    agentPlugin && !conductor
      ? path.join(agentPlugin, agentPromptFile(spec.quietTurnEnds))
      : undefined
  return {
    ok: true,
    spawnCwd: cwd,
    cwd,
    claude:
      conductor || spec.scheduled || spec.ownerWords
        ? { ...claude, toldToThePersonOnce: undefined, mayMoveFiles: isAJobThatMayEditFiles(spec) }
        : claude,
    conductor,
    launchCommand: (tabId) => {
      if (role) d.writeConductorMarker(tabId, role)
      if (spec.ownerWords) d.handOverOwnerWords(tabId, spec.ownerWords)
      if (spec.besideFirstPrompt) d.leaveBesideFirstPrompt(tabId, spec.besideFirstPrompt)
      if (standing) d.writeStandingFiles(tabId, standing)
      return launchCommand
    },
    extraEnv: {
      // CC§9
      ...(spec.firstPrompt !== undefined || spec.name
        ? {
            KOLOFT_FIRST_PROMPT: spec.firstPrompt ?? '',
            KOLOFT_SESSION_NAME: spec.name ?? '',
            KOLOFT_PICTURE_FOLDER: pictures
          }
        : {}),
      ...(worktree ? { KOLOFT_PORT_OFFSET: String(portOffset(worktree)) } : {}),
      KOLOFT_DOCS_PLUGIN: d.docsPlugin(),
      // CC§13
      ...(ownerText ? { KOLOFT_OWNER_TEXT: ownerText } : {}),
      ...(agentPlugin
        ? {
            KOLOFT_AGENT_PLUGIN: agentPlugin,
            KOLOFT_AGENT_PROMPT: prompt
          }
        : {})
    },
    envSetForThisTab
  }
}

// ADR-0026
function trustFolder(dir: string): void {
  if (!fs.existsSync(dir)) return
  try {
    acceptClaudeTrust(claudeJsonPath(), dir)
  } catch (err) {
    console.error('[koloft] could not record Claude trust for', dir, err)
  }
}

export const claudeTrustsFolderHere = (dir: string): boolean =>
  claudeTrustsFolder(claudeJsonPath(), dir)

const NOT_TRUSTED = 1

const WITH_NODE_IN_REAL_DIR = `cd "$1" 2>/dev/null || exit ${NOT_TRUSTED}
command -v node >/dev/null 2>&1 || exit ${NOT_TRUSTED}
node -e "$2" "$HOME/.claude.json" "$(pwd -P)"`

// CC§9
export async function claudeTrustsFolderOnMachine(machine: Machine, dir: string): Promise<boolean> {
  const r = await machine.sh(WITH_NODE_IN_REAL_DIR, [machine.bare(dir), TRUSTED_JS])
  return r.code !== NOT_TRUSTED
}

const A_LAUNCH_WAITS_FOR_THE_MCP_ENTRIES_MS = 5000

// ADR-0048 CC§22 CC§24
export async function ownersPlaywrightMcpOnMachine(
  machine: Machine,
  dir: string
): Promise<string[]> {
  const said = await machine.runScript(
    WITH_NODE_IN_REAL_DIR,
    [dir, MCP_ENTRIES_CLAUDE_LOADS_JS],
    A_LAUNCH_WAITS_FOR_THE_MCP_ENTRIES_MS
  )
  const { weakestFirst } = parsed(said)
  return Array.isArray(weakestFirst) ? playwrightServersIn(weakestFirst) : []
}

function machinePermission(
  spec: ClaudeLaunch,
  skipPermissions: boolean
): ClaudeLaunch['permission'] {
  if (spec.permission && spec.permission !== 'default') return spec.permission
  return skipPermissions ? 'bypass' : undefined
}

const picturesHandedTo = (spec: ClaudeLaunch): string | undefined =>
  !spec.resumeSessionId && spec.firstPrompt
    ? pictureFolderIn(spec.firstPrompt, (folder) => folder.endsWith(MACHINE_PICTURES_DIR_TAIL))
    : undefined

// CC§9
export function machineClaudeArgs(
  spec: ClaudeLaunch,
  sessionId: string,
  skipPermissions: boolean
): { ok: true; args: string[]; pictures?: string } | { ok: false; code: 'invalid-args' } {
  const argv = claudeArgv('claude', {
    resumeSessionId: spec.resumeSessionId,
    sessionId: spec.resumeSessionId ? undefined : sessionId,
    worktree: spec.worktree,
    model: spec.model,
    effort: spec.effort,
    permission: machinePermission(spec, skipPermissions)
  })
  if (!argv.ok) return argv
  const fresh = !spec.resumeSessionId
  const pictures = picturesHandedTo(spec)
  return {
    ok: true,
    pictures,
    args: [
      ...argv.argv.slice(1),
      ...(fresh && spec.name ? ['--name', spec.name] : []),
      // CC§18
      ...(pictures ? ['--add-dir', pictures] : [])
    ]
  }
}

export interface ClaudeTab {
  settings: Record<string, unknown>
  ownCopy?: OwnCopyWanted
  tellThatTheirsIsNewer?: boolean
  unlessTheCopyNamesIt?: ModelToResumeOn['unlessTheCopyNamesIt']
  accountLine?: string
  onAGateway?: boolean
  agentPlugin?: boolean
  docsPlugin?: boolean
  quietTurnEnds?: boolean
  ownerText?: string
  claudeArgs: string[]
  trustFolder?: boolean
  pictureFolder?: string
  workbenchBrowser?: boolean
}

interface ClaudeTabPlace {
  tabId: string
  firstPrompt?: string
  tmuxName: string
  cwd: string
  ownerWords?: string
  besideFirstPrompt?: string
  attaches?: boolean
  loginPath?: string
  updateSwitches: Record<string, string>
}

const OWNER_TEXT_SUFFIX = '.owner.md'
const OWNER_TEXT_VAR = 'koloft_owner_text'

// CC§18
const A_KEY_OF_ITS_OWN_WHEN_IT_COMES_FIRST = /^[!?]/
const STARTS_AS_A_COMMAND = /^\s*\//
const SHUTS_THE_MENU_OF_COMMANDS_ITS_NAME_ONLY_BEGINS = 'Escape'

const typedAsPlainWords = (firstPrompt: string): string[] =>
  typedPieces(
    wordsToType(firstPrompt).replace(A_KEY_OF_ITS_OWN_WHEN_IT_COMES_FIRST, ' $&') +
      KEEPS_ENTER_FROM_A_MENU_OR_A_LAST_BACKSLASH
  )

// CC§9 ADR-0071
const typedOnceItsBoxIsThere = (tabId: string, firstPrompt: string): FirstMessage => ({
  pieces: typedAsPlainWords(firstPrompt),
  asAPaste: false,
  thenKeys: [
    ...(STARTS_AS_A_COMMAND.test(firstPrompt)
      ? [SHUTS_THE_MENU_OF_COMMANDS_ITS_NAME_ONLY_BEGINS]
      : []),
    'Enter'
  ],
  onceTrue: `[ -s "${REMOTE_HOOK_DIR}/${tabId}.json" ]`
})

// CC§5
export const claudeTabProgram = (tab: ClaudeTabPlace, c: ClaudeTab): TabProgram => ({
  run: claudeRun(tab.tabId, c),
  firstMessage: tab.firstPrompt ? typedOnceItsBoxIsThere(tab.tabId, tab.firstPrompt) : undefined,
  ownCopy: c.ownCopy,
  beforeTmux: `${takeTheChosenClaude(tab.tabId, c.ownCopy, !!c.tellThatTheirsIsNewer, tab.loginPath, tab.updateSwitches)}${c.trustFolder ? trustOnTheMachine(tab.cwd) : ''}${c.pictureFolder ? trustOnTheMachine(c.pictureFolder) : ''}${c.onAGateway ? KEEP_A_SAVED_KEY_FROM_THE_GATEWAY : ''}${claudeFirstRun(tab)}${handTheSwitchesOfTheirShellToTheTab(tab.updateSwitches)}${c.ownCopy || c.onAGateway ? HAND_THE_CHOICE_TO_THE_TAB : ''}`,
  whenItEnds: '',
  envThatWouldSignItInAsAnotherAccount: CLAUDE_AUTH_ENV_VARS,
  files: {
    [`${tab.tabId}.tmux`]: tab.tmuxName,
    ...(!tab.attaches && {
      ...settingsFilesOnAMachine(tab.tabId, c.settings, !!c.ownCopy),
      ...(c.ownerText && { [`${tab.tabId}${OWNER_TEXT_SUFFIX}`]: c.ownerText }),
      ...(tab.besideFirstPrompt && {
        [`${tab.tabId}${BESIDE_FIRST_PROMPT_SUFFIX}`]: noticeLine(tab.besideFirstPrompt)
      })
    })
  }
})

// CC§1 CC§12 CC§13 PLATFORM§35
function claudeRun(tabId: string, c: ClaudeTab): string {
  const T = remoteTabPath(tabId)
  const ownerFile = `"${T}${OWNER_TEXT_SUFFIX}"`
  const prompt = `"$M/${AGENT_PLUGIN_DIR}${agentPromptFile(c.quietTurnEnds)}"`
  // CC§5
  const told = [
    ...(c.agentPlugin ? [`$(cat ${prompt})`] : []),
    ...(c.ownerText ? [`$${OWNER_TEXT_VAR}`] : [])
  ].join('\n\n')
  return `${c.accountLine ? `  printf '%s\\n' ${shq(c.accountLine)}\n` : ''}${c.ownerText ? `  ${OWNER_TEXT_VAR}=$(cat ${ownerFile}); rm -f ${ownerFile}\n` : ''}${c.workbenchBrowser ? workbenchBrowserForMcp(tabId) : ''}  ${HAS_THE_INTERRUPT_HOOK_FN}
  ${NOTE_THE_CONFIG_FOLDER_THIS_TAB_USES_SH}
  settings="${T}"; [ -z "$${KOLOFTS_CLAUDE_ENV}" ] || settings="${T}${FOR_KOLOFTS_COPY}"
  if has_the_interrupt_hook claude; then settings="$settings${WITH_THE_INTERRUPT_HOOK}"; else settings="$settings.json"; fi
  set -- claude --settings "$settings"${c.docsPlugin ? ` --plugin-dir "$M/${DOCS_PLUGIN_DIR}"` : ''}${c.agentPlugin ? ` --plugin-dir "$M/${AGENT_PLUGIN_DIR}"` : ''}${told && ` --append-system-prompt "${told}"`} ${c.claudeArgs.map(shq).join(' ')}
${c.unlessTheCopyNamesIt ? onTheModelItMeantWhenTheCopyDoesNotNameIt(c.unlessTheCopyNamesIt) : ''}  ${EXEC_ARGS_THROUGH_THE_STATUS_RELAY.join('\n  ')}\n`
}

// CC§44 CC§45
const onTheModelItMeantWhenTheCopyDoesNotNameIt = (meant: { id: string; model: string }): string =>
  `  [ -z "$${KOLOFTS_CLAUDE_ENV}" ] || grep -qF ${shq(meant.id)} "$${KOLOFTS_CLAUDE_ENV}" || set -- "$@" --model ${shq(meant.model)}\n`

// CC§9 CC§18 ADR-0026
const trustOnTheMachine = (folder: string): string =>
  `( cd ${shq(folder)} 2>/dev/null && node -e ${shq(TRUST_CWD_JS)} "$HOME/.claude.json" "$(pwd -P)" ) >/dev/null 2>&1\n`

// CC§7
const KEEP_A_SAVED_KEY_FROM_THE_GATEWAY = `${CLAUDE_IS_AT_LEAST_FN}
${CLAUDE_STILL_UPDATING_FN}
${UPDATED_TO_KEEP_A_SAVED_KEY_FROM_THE_GATEWAY_FN}
if ${NO_COPY_CHOSEN}; then updated_to_keep_a_saved_key_from_the_gateway claude
else claude_is_at_least ${CLAUDE_CHOSEN_IN_THE_TAB} ${KEEPS_A_SAVED_KEY_FROM_A_GATEWAY_SINCE}; fi || ${alsoTell(shq(A_SAVED_KEY_GOES_OUT_TOO))}
`

// CC§7
function claudeFirstRun(tab: ClaudeTabPlace): string {
  const T = remoteTabPath(tab.tabId)
  const forItsHooks = [
    ...(tab.ownerWords ? [`"${T}".said*`] : []),
    ...(tab.besideFirstPrompt ? [`"${T}${BESIDE_FIRST_PROMPT_SUFFIX}"`] : [])
  ].join(' ')
  return `${forItsHooks ? `mkdir -p "${REMOTE_HOOK_DIR}" && mv -f ${forItsHooks} "${REMOTE_HOOK_DIR}/"\n` : ''}# CC§10
CJ="$HOME/.claude.json"
if [ -n "$${ACCOUNT_ENV_HELD_IN_MEMORY}" ]; then
  if [ ! -f "$CJ" ]; then printf '{"hasCompletedOnboarding":true}\\n' > "$CJ"
  elif ! grep -q hasCompletedOnboarding "$CJ" && [ "$(head -n1 "$CJ")" = "{" ]; then
    sed -i.koloft-bak '1s/^{/{"hasCompletedOnboarding":true,/' "$CJ" && rm -f "$CJ.koloft-bak"
  fi
  # CC§10
  if ! grep -q cachedGrowthBookFeatures "$CJ"; then
    echo '[Koloft] first run on this machine: fetching Claude settings (a few seconds)'
    ( unset ${CLAUDE_AUTH_ENV_VARS.join(' ')}; set -a; eval "$${ACCOUNT_ENV_HELD_IN_MEMORY}"; set +a
      if command -v timeout >/dev/null 2>&1; then timeout 60 ${CLAUDE_CHOSEN_IN_THE_TAB} -p ok --max-turns 1; else ${CLAUDE_CHOSEN_IN_THE_TAB} -p ok --max-turns 1; fi ) >/dev/null 2>&1
  fi
fi
`
}

export async function launchClaudeOnMachine(
  machine: Machine,
  d: ClaudeOnMachineDeps,
  userData: string,
  asked: ClaudeLaunch,
  modelPickedSinceItsLastReply?: string
): Promise<ClaudeLaunchPlan> {
  await machine.ready()
  const updateSwitchesNow = await machine.reachAndAskForUpdateSwitches(
    agent.envNamesThatSwitchItsUpdates
  )
  const { attachesTo } = asked
  const spec: ClaudeLaunchOnItsModel = attachesTo
    ? asked
    : await onTheNewestOfItsModel(asked, modelPickedSinceItsLastReply, { machine })
  const settings = d.settings()
  const agentTools = !attachesTo && d.agentTools()
  const sid = spec.resumeSessionId ?? crypto.randomUUID()
  const args = attachesTo
    ? { ok: true as const, args: ['attach', attachesTo], pictures: undefined }
    : machineClaudeArgs(spec, sid, settings.skipPermissions)
  if (!args.ok) return args
  const opened = await machine.tmux.open({ session: sid })
  const startsTmux = opened.mode === 'start'
  const starts = startsTmux && !attachesTo
  // CC§2
  const root = d.realPath(machine.name, machine.bare(spec.root))
  const cwd = spec.cwd ? machine.bare(spec.cwd) : root
  const wsRoot = spec.fallbackCwd ? d.realPath(machine.name, machine.bare(spec.fallbackCwd)) : root
  const worktree = spec.worktree ?? worktreeNameAround(cwd)
  const machineDir = remoteMachineDir(opened.packageName)
  const pickKey = starts ? `launch-${sid}` : undefined
  const workbenchBrowser = starts && settings.browserControl
  const [account, playwrightServers] = await Promise.all([
    pickKey ? d.pickAccount(pickKey, spec.resumeSessionId) : undefined,
    workbenchBrowser ? ownersPlaywrightMcpOnMachine(machine, cwd) : []
  ])
  // ADR-0030
  if (pickKey && !account) throw new Error(d.noAccountMessage())
  const loginPath = startsTmux ? await opened.loginPath : ''
  const updateSwitches = startsTmux ? await updateSwitchesNow() : {}
  // CC§9
  const model = spec.model && account?.env.ANTHROPIC_MODEL ? args.args.indexOf('--model') : -1
  const claudeArgs = args.args.filter((_, i) => model < 0 || (i !== model && i !== model + 1))
  return {
    ok: true,
    spawnCwd: opened.spawnCwd,
    cwd: spec.root,
    conductor: !!spec.conductor,
    shell: opened.shell,
    launchCommand: (tabId) =>
      opened.launchCommand(tabId, {
        cwd,
        fallbackCwd: wsRoot !== cwd ? wsRoot : undefined,
        env: account?.env,
        portOffset: worktree ? portOffset(worktree) : undefined,
        ownerWords: spec.ownerWords,
        standing: standingFor({
          koloftPrompt: agentTools && d.koloftPrompt(spec.quietTurnEnds),
          ownerText: spec.ownerText,
          conductor: !!spec.conductor,
          workspaceParts: spec.workspaceParts,
          resumes: spec.resumeSessionId
        }),
        loginPath,
        agentStartedUnder: spec.agentStartedUnder,
        program: claudeTabProgram(
          {
            tabId,
            firstPrompt: starts && !spec.resumeSessionId ? spec.firstPrompt : undefined,
            tmuxName: opened.tmuxName,
            cwd,
            ownerWords: spec.ownerWords,
            besideFirstPrompt: spec.besideFirstPrompt,
            attaches: !startsTmux,
            loginPath,
            updateSwitches
          },
          {
            settings: d.hookSettings(
              tabId,
              machineDir,
              agentTools,
              playwrightServers,
              isAJobThatMayEditFiles(spec)
            ),
            ownCopy: startsTmux ? d.ownCopy() : undefined,
            tellThatTheirsIsNewer:
              !attachesTo && !spec.conductor && !spec.scheduled && !spec.ownerWords,
            unlessTheCopyNamesIt: account?.env.ANTHROPIC_MODEL
              ? undefined
              : spec.unlessTheCopyNamesIt,
            accountLine: account?.banner,
            onAGateway: !!account?.env.ANTHROPIC_BASE_URL,
            agentPlugin: agentTools,
            docsPlugin: !attachesTo && d.docsWritingOn(),
            quietTurnEnds: spec.quietTurnEnds,
            ownerText: attachesTo
              ? undefined
              : ownerTextOver(spec.ownerText, !!spec.conductor, spec.workspaceParts),
            claudeArgs,
            trustFolder: spec.trustFolder,
            pictureFolder: args.pictures,
            workbenchBrowser
          }
        )
      }),
    resized: opened.resized,
    machine: {
      tracking: {
        host: machine.name,
        projectsRoot: mirrorProjectsRoot(userData, machine.name),
        tmuxName: opened.tmuxName
      },
      cwd,
      root,
      hookMirror: mirrorHookDir(userData, machine.name),
      attachTo: starts ? undefined : sid,
      pickKey,
      skipsPermissionChecks:
        !attachesTo && machinePermission(spec, settings.skipPermissions) === 'bypass'
    }
  }
}
