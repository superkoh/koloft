import path from 'path'
import { nonEmptyString, record } from '@core/unknownValue'
import type { ProjectSetting } from '@core/projectSettings'
import { withItsProfileAsTheSandbox } from './codexLaunchConfig'
import type { Permissions } from '../shared/permissions'
import { CodexRefused } from './codexTransport'

export interface RulesFile {
  codexFolder: string
  name: string
  text: string
}

type Ask = (method: string, params: object) => Promise<unknown>

const NOT_THERE = /\bos error 2\b/

// CODEX§11
const SET_UNTRUSTED_BY_THE_PERSON = /^.* is marked as untrusted\b/

interface ProjectLayer {
  codexFolder: string
  config: Record<string, unknown>
  loads: boolean
}

// CODEX§11
export function projectLayers(configLayers: unknown, thePersonsOwn?: string): ProjectLayer[] {
  const layers = (Array.isArray(configLayers) ? configLayers : []).map(record)
  return layers.flatMap(({ name, config, disabledReason }) => {
    const { type, dotCodexFolder } = record(name)
    const codexFolder = nonEmptyString(dotCodexFolder)
    if (type !== 'project' || !codexFolder || codexFolder === thePersonsOwn) return []
    if (SET_UNTRUSTED_BY_THE_PERSON.test(String(disabledReason ?? ''))) return []
    return [{ codexFolder, config: record(config), loads: !disabledReason }]
  })
}

// CODEX§11
export async function readRulesFiles(ask: Ask, configLayers: unknown): Promise<RulesFile[]> {
  const ofEachLayer = await Promise.all(
    projectLayers(configLayers).map(async ({ codexFolder }) => {
      const folder = `${codexFolder}/rules`
      const listed = await ask('fs/readDirectory', { path: folder }).catch((error: unknown) => {
        if (error instanceof CodexRefused && NOT_THERE.test(error.message)) return undefined
        throw error
      })
      const { entries } = record(listed)
      const names = (Array.isArray(entries) ? entries : [])
        .map((entry) => String(record(entry).fileName))
        .filter((name) => name.endsWith('.rules'))
        .sort()
      return Promise.all(
        names.map(async (name) => {
          const { dataBase64 } = record(await ask('fs/readFile', { path: `${folder}/${name}` }))
          return {
            codexFolder,
            name,
            text: Buffer.from(String(dataBase64 ?? ''), 'base64').toString('utf8')
          }
        })
      )
    })
  )
  return ofEachLayer.flat()
}

const RULE_WORDS = /\s+|#[^\n]*|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|[A-Za-z_]+|[()[\],=]/y
const RULE_NAMES = ['pattern', 'decision', 'justification', 'match', 'not_match']
const DECISIONS_THAT_ONLY_LIMIT = ['forbidden', 'prompt']

function wordsOfRules(text: string): string[] | undefined {
  const words: string[] = []
  RULE_WORDS.lastIndex = 0
  while (RULE_WORDS.lastIndex < text.length) {
    const word = RULE_WORDS.exec(text)?.[0]
    if (!word) return undefined
    if (word.trim() && !word.startsWith('#')) words.push(word)
  }
  return words
}

// CODEX§11
export function onlyLimits(rules: string): boolean {
  const words = wordsOfRules(rules)
  if (!words) return false
  for (let at = 0; at < words.length;) {
    if (words[at] !== 'prefix_rule' || words[at + 1] !== '(') return false
    const end = words.indexOf(')', at)
    if (end < 0) return false
    const inside = words.slice(at + 2, end)
    if (
      inside.some((word) => word === '(' || (/^[A-Za-z_]/.test(word) && !RULE_NAMES.includes(word)))
    )
      return false
    const decisions = inside.flatMap((word, i) =>
      word === 'decision' && inside[i + 1] === '=' ? [inside[i + 2]?.slice(1, -1)] : []
    )
    if (decisions.length !== 1 || !DECISIONS_THAT_ONLY_LIMIT.includes(decisions[0])) return false
    at = end + 1
  }
  return true
}

const isTable = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

const tomlKey = (key: string): string => (/^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key))

function tomlValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(tomlValue).join(', ')}]`
  if (isTable(value))
    return `{ ${Object.entries(value)
      .map(([k, v]) => `${tomlKey(k)} = ${tomlValue(v)}`)
      .join(', ')} }`
  return JSON.stringify(value)
}

const CHARACTERS_THAT_HIDE_TEXT = /[\p{Cf}\p{Zl}\p{Zp}]|(?![\n\t])\p{Cc}/gu
const withNothingHidden = (text: string): string =>
  text.replace(
    CHARACTERS_THAT_HIDE_TEXT,
    (c) => `\\u${c.codePointAt(0)!.toString(16).padStart(4, '0')}`
  )

const tomlLine = (key: string, value: unknown): string => `${tomlKey(key)} = ${tomlValue(value)}`

const COMMANDS = 'Its own rules for commands that run without asking'
const PROGRAMS = 'Programs it starts, and their tools'
const FOLDERS = 'More folders it may write in'
const LIMITS = 'Fewer limits than your own settings'
const OTHERS = 'Other settings of its own'

// CODEX§11
const SETTINGS_THAT_LET_CODEX_DO_NOTHING_MORE = new Set([
  'model',
  'review_model',
  'model_context_window',
  'model_auto_compact_token_limit',
  'model_auto_compact_token_limit_scope',
  'model_post_turn_compact_threshold_percent',
  'model_reasoning_effort',
  'plan_mode_reasoning_effort',
  'model_reasoning_summary',
  'model_verbosity',
  'hide_agent_reasoning',
  'show_raw_agent_reasoning',
  'personality',
  'service_tier',
  'instructions',
  'developer_instructions',
  'model_instructions_file',
  'compact_prompt',
  'experimental_compact_prompt_file',
  'include_permissions_instructions',
  'include_apps_instructions',
  'include_collaboration_mode_instructions',
  'include_environment_context',
  'include_environment_context_time',
  'project_doc_max_bytes',
  'project_doc_fallback_filenames',
  'project_root_markers',
  'agents',
  'tui',
  'file_opener',
  'disable_paste_burst',
  'check_for_update_on_startup',
  'suppress_unstable_features_warning',
  'notice',
  'hooks'
])

// ADR-0065
const SETTLED_BY_KOLOFT = new Set(['approvals_reviewer'])

const LIMITS_STRICTEST_FIRST: Record<string, { order: unknown[]; whenUnset: string }> = {
  approval_policy: { order: ['untrusted', 'on-request', 'never'], whenUnset: 'on-request' },
  sandbox_mode: {
    order: ['read-only', 'workspace-write', 'danger-full-access'],
    whenUnset: 'workspace-write'
  }
}

function allowsMoreThan(account: Record<string, unknown>, key: string, value: unknown): boolean {
  const { order, whenUnset } = LIMITS_STRICTEST_FIRST[key]
  const mine = order.indexOf(account[key] ?? whenUnset)
  const theirs = order.indexOf(value)
  return theirs < 0 || theirs > mine
}

// ADR-0047
const LEAVES_THE_SANDBOX_AS_IT_IS = ([key, value]: [string, unknown]): boolean =>
  key === 'network_access' ||
  (key === 'writable_roots' && Array.isArray(value) && !value.length) ||
  (key.startsWith('exclude_') && value === true)

function settingsOfALayer(
  config: Record<string, unknown>,
  account: Record<string, unknown>
): Omit<ProjectSetting, 'from'>[] {
  const asked = Object.entries(withItsProfileAsTheSandbox(config)).filter(
    ([key]) => !SETTINGS_THAT_LET_CODEX_DO_NOTHING_MORE.has(key) && !SETTLED_BY_KOLOFT.has(key)
  )
  return asked.flatMap(([key, value]): Omit<ProjectSetting, 'from'>[] => {
    if (key in LIMITS_STRICTEST_FIRST) {
      const { default_permissions: profile } = config
      const text =
        config[key] === value ? tomlLine(key, value) : tomlLine('default_permissions', profile)
      return allowsMoreThan(account, key, value) ? [{ kind: LIMITS, text }] : []
    }
    if (key === 'default_permissions') return []
    if (key === 'sandbox_workspace_write')
      return Object.entries(record(value))
        .filter((entry) => !LEAVES_THE_SANDBOX_AS_IT_IS(entry))
        .map(([name, inner]) => ({ kind: FOLDERS, text: tomlLine(name, inner) }))
    if (!isTable(value)) return [{ kind: OTHERS, text: tomlLine(key, value) }]
    return Object.entries(value).map(([name, inner]) => ({
      kind: key === 'mcp_servers' ? PROGRAMS : OTHERS,
      text: isTable(inner)
        ? [
            `[${tomlKey(key)}.${tomlKey(name)}]`,
            ...Object.entries(inner).map(([k, v]) => tomlLine(k, v))
          ].join('\n')
        : `${tomlKey(key)}.${tomlLine(name, inner)}`
    }))
  })
}

const THE_PROJECTS_FOLDER = '<project>'

// CODEX§11 ADR-0068
export function settingsThatLetCodexDoMore(
  configLayers: unknown,
  rules: RulesFile[],
  account: Record<string, unknown>,
  thePersonsOwn?: string
): ProjectSetting[] {
  const layers = projectLayers(configLayers, thePersonsOwn)
  const farthest = layers.at(-1)
  if (!farthest) return []
  const project = path.posix.dirname(farthest.codexFolder)
  const withoutItsPlace = (text: string): string => text.replaceAll(project, THE_PROJECTS_FOLDER)
  const places = layers.flatMap(({ codexFolder, config }) => {
    const shownFolder = path.posix.relative(project, codexFolder)
    return [
      ...rules
        .filter((file) => file.codexFolder === codexFolder && !onlyLimits(file.text))
        .map((file) => ({
          kind: COMMANDS,
          from: withNothingHidden(`${shownFolder}/rules/${file.name}`),
          text: withNothingHidden(file.text.trim())
        })),
      ...settingsOfALayer(config, account).map((setting) => ({
        ...setting,
        from: `${shownFolder}/config.toml`,
        text: withNothingHidden(withoutItsPlace(setting.text))
      }))
    ]
  })
  return [COMMANDS, PROGRAMS, FOLDERS, LIMITS, OTHERS].flatMap((kind) =>
    places.filter((setting) => setting.kind === kind)
  )
}

export const OFF_WITHOUT_THE_PROJECT =
  "Codex takes a project's .codex folder whole or not at all. So until you answer, and after a no, the project's model and its own limits are off too, and Codex does not load its AGENTS.md: Koloft tells Codex to read that file first."

export const THE_PROJECT_IS_HELD_BACK = `This project's own Codex settings (its .codex folder) are off in this session, because the owner has not agreed to them in Koloft. Codex therefore did not load the project's AGENTS.md files. Before anything else, look for AGENTS.md in the project's root folder and in each folder from there down to your working folder; read every one you find and follow it as you would have if Codex had loaded it. If a tool or a command the project counts on is missing or asks first, that is why: say so to the owner, and do not work around it.`

// CODEX§11
export function foldersToHold(folders: (string | undefined)[], except?: string): string[] {
  const held = new Set<string>()
  for (const folder of folders)
    for (let dir = folder; dir && dir !== path.posix.dirname(dir); dir = path.posix.dirname(dir))
      if (dir !== except) held.add(dir)
  return [...held]
}

const UNTRUSTED = 'untrusted'

export const couldNotReadTheProject = (why: string): string =>
  `Koloft could not read this project's Codex settings, so Codex runs without them. ${why}`

export const couldNotSetTheLimits = (why: string): string =>
  `This Codex conversation may still have the limits its project asked for, not your own. Type /permissions in it to set them. ${why}`

// CODEX§11 ADR-0068
export const heldOverride = (folders: string[]): string =>
  `projects={${folders.map((dir) => `${JSON.stringify(dir)}={trust_level="${UNTRUSTED}"}`).join(',')}}`

// CODEX§11 ADR-0068
export const heldInARequest = (folders: string[]): Record<string, unknown> =>
  Object.fromEntries(folders.map((dir) => [dir, { trust_level: UNTRUSTED }]))

const NAMES_A_SERVER = /^mcp_servers\.([\w-]+)\./

// CODEX§11 ADR-0068
export function serversThatOnlyTheProjectStarts(
  configOverrides: string[],
  withoutTheProject: Record<string, unknown> | undefined
): Record<string, unknown> {
  const names = configOverrides.flatMap((line) => NAMES_A_SERVER.exec(line)?.[1] ?? [])
  const stay = record(withoutTheProject?.mcp_servers)
  return Object.fromEntries(
    names.filter((name) => !stay[name]).map((name) => [name, { command: 'true', enabled: false }])
  )
}

const DEVELOPER_INSTRUCTIONS = 'developer_instructions='

export function toldThatTheProjectIsHeldBack(configOverrides: string[]): string {
  const said = configOverrides.find((line) => line.startsWith(DEVELOPER_INSTRUCTIONS))
  const words = said ? String(JSON.parse(said.slice(DEVELOPER_INSTRUCTIONS.length))) : ''
  return words.includes(THE_PROJECT_IS_HELD_BACK)
    ? words
    : [words, THE_PROJECT_IS_HELD_BACK].filter(Boolean).join('\n\n')
}

const SANDBOX_POLICY = {
  'read-only': 'readOnly',
  'workspace-write': 'workspaceWrite',
  'danger-full-access': 'dangerFullAccess'
} as const

// CODEX§11
export function sandboxPolicyOf(
  mode: keyof typeof SANDBOX_POLICY,
  config: Record<string, unknown>
): Record<string, unknown> {
  const type = SANDBOX_POLICY[mode]
  if (type !== 'workspaceWrite') return { type }
  const own = record(config.sandbox_workspace_write)
  return {
    type,
    writableRoots: Array.isArray(own.writable_roots) ? own.writable_roots : [],
    networkAccess: true,
    excludeTmpdirEnvVar: own.exclude_tmpdir_env_var === true,
    excludeSlashTmp: own.exclude_slash_tmp === true
  }
}

export interface LimitsOfAThread {
  approvalPolicy?: unknown
  sandbox?: unknown
}

// CODEX§11
export function noLongerAsksAboutEachCommand(
  { approvalPolicy }: LimitsOfAThread,
  config: Record<string, unknown>
): Record<string, unknown> | undefined {
  if (approvalPolicy !== UNTRUSTED || config.approval_policy === UNTRUSTED) return undefined
  return { approvalPolicy: config.approval_policy ?? 'on-request' }
}

// CODEX§11
export function limitsTheProjectGave(
  { approvalPolicy, sandbox }: LimitsOfAThread,
  asked: Record<string, unknown>,
  now: Partial<Permissions>,
  config: Record<string, unknown>
): Record<string, unknown> | undefined {
  const approval = now.approval ?? 'on-request'
  const mode = now.sandbox ?? 'workspace-write'
  const gaveNever =
    approvalPolicy === 'never' && asked.approval_policy === 'never' && approval !== 'never'
  const gaveFullAccess =
    record(sandbox).type === SANDBOX_POLICY['danger-full-access'] &&
    asked.sandbox_mode === 'danger-full-access' &&
    mode !== 'danger-full-access'
  if (!gaveNever && !gaveFullAccess) return undefined
  return {
    ...(gaveNever && { approvalPolicy: approval }),
    ...(gaveFullAccess && { sandboxPolicy: sandboxPolicyOf(mode, config) })
  }
}

// CODEX§11 ADR-0068
export function limitsOfANewThread(
  named: Record<string, unknown>,
  asked: Record<string, unknown>,
  now: Partial<Permissions>
): Record<string, unknown> {
  if (named.ephemeral === true) return {}
  const { approvalPolicy, sandbox, permissions } = named
  const careful = approvalPolicy === UNTRUSTED
  const approvalIsTheProjects = approvalPolicy != null && approvalPolicy === asked.approval_policy
  const sandboxIsTheProjects =
    (sandbox != null && sandbox === asked.sandbox_mode) ||
    (permissions != null && permissions === asked.default_permissions)
  const nobodyPickedTheSandbox = (sandbox == null && permissions == null) || careful
  return {
    ...((approvalPolicy == null || careful) && now.approval && { approvalPolicy: now.approval }),
    ...(approvalIsTheProjects && !careful && { approvalPolicy: now.approval ?? null }),
    ...(((nobodyPickedTheSandbox && now.sandbox) || sandboxIsTheProjects) && {
      sandbox: now.sandbox ?? null,
      permissions: null
    })
  }
}

function merged(under: unknown, over: unknown): unknown {
  if (!isTable(under) || !isTable(over)) return over
  const both = { ...under }
  for (const [key, value] of Object.entries(over))
    both[key] = key in under ? merged(under[key], value) : value
  return both
}

// CODEX§11
export function configWithoutTheProject(configLayers: unknown): Record<string, unknown> {
  const highestFirst = (Array.isArray(configLayers) ? configLayers : []).map(record)
  return record(
    highestFirst
      .filter(({ name }) => record(name).type !== 'project')
      .reduceRight<unknown>((under, { config }) => merged(under, record(config)), {})
  )
}
