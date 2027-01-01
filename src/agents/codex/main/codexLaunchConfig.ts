import path from 'path'
import type { CreateTabOptions } from '@shared/types'
import type { Permissions } from '../shared/permissions'
import { BROWSER_TAB_ENV } from '@shared/browserTabEnv'
import { nonEmptyString, record } from '@core/unknownValue'
import { playwrightMcpEnv } from '../../../main/browserControlEnv'

// CODEX§27 CODEX§30
const codexHookGroup = ({ command, matcher, timeout }: KoloftHook): string =>
  `{${matcher ? `matcher=${JSON.stringify(matcher)},` : ''}hooks=[{type="command",command=${JSON.stringify(command)}${timeout ? `,timeout=${timeout}` : ''}}]}`

// CODEX§20
export const CODEX_ASKS_AND_WAITS = 'features.default_mode_request_user_input=true'

// CODEX§8
export const STATUS_LINE_CONFIG = `tui.status_line=${JSON.stringify([
  'context-used',
  'five-hour-limit',
  'weekly-limit',
  'git-branch',
  'codex-version',
  'model-with-reasoning',
  'estimated-thread-cost',
  'pull-request-number',
  'current-dir'
])}`

const HALF_OF_A_CHARACTER_ALONE_OR_DEL = /[\ud800-\udfff\u007f]/gu
const STANDS_FOR_A_BROKEN_CHARACTER = '�'

// CODEX§17
export function developerInstructions(lines: string[], ownersOwn: unknown): string {
  const own = typeof ownersOwn === 'string' && ownersOwn ? [ownersOwn] : []
  const text = [...own, ...lines]
    .join('\n\n')
    .replace(HALF_OF_A_CHARACTER_ALONE_OR_DEL, STANDS_FOR_A_BROKEN_CHARACTER)
  return `developer_instructions=${JSON.stringify(text)}`
}

// CODEX§1
export const NO_UPDATE_NOTICE_AT_START = 'check_for_update_on_startup=false'

// CODEX§36
export const EVERY_KEY_SHOWS_AT_ONCE = 'disable_paste_burst=true'

// CODEX§35
export const NO_FILE_SIDE_PANEL = 'features.tui_workspace=false'

// CODEX§17
const SKILLS_KEEP_THEIR_DESCRIPTIONS = 'features.omit_skill_descriptions=false'

// CODEX§17 CODEX§20 CODEX§35
export const TUI_FEATURES = [
  NO_FILE_SIDE_PANEL,
  CODEX_ASKS_AND_WAITS,
  SKILLS_KEEP_THEIR_DESCRIPTIONS
].flatMap((feature) => ['-c', feature])

// CODEX§17 CODEX§20
export const FEATURES_OF_A_THREAD_KOLOFT_RESUMES_ITSELF = {
  default_mode_request_user_input: true,
  omit_skill_descriptions: false
}

export const stringList = (raw: unknown): string[] =>
  (Array.isArray(raw) ? raw : []).filter((v): v is string => typeof v === 'string')

const mergedList = (own: unknown, ours: string[]): string =>
  JSON.stringify([...new Set([...stringList(own), ...ours])])

// ADR-0047 CODEX§26 CODEX§29
export const SANDBOX_NETWORK = 'sandbox_workspace_write.network_access=true'

// CODEX§26
export function playwrightCacheRootOverride(sandbox: unknown, cacheDir: string): string {
  return `sandbox_workspace_write.writable_roots=${mergedList(record(sandbox).writable_roots, [cacheDir])}`
}

const runsPlaywrightMcp = (word: string): boolean =>
  word.includes('@playwright/mcp') || path.basename(word) === 'playwright-mcp'

const KEY_THE_CODEX_FLAG_PARSER_TAKES = /^[A-Za-z0-9_-]+$/

// ADR-0048 CODEX§26
export function playwrightMcpOverrides(mcpServers: unknown): string[] {
  return Object.entries(record(mcpServers)).flatMap(([name, raw]) => {
    const entry = record(raw)
    const words = [entry.command, ...(Array.isArray(entry.args) ? entry.args : [])]
    if (!KEY_THE_CODEX_FLAG_PARSER_TAKES.test(name)) return []
    if (!words.some((w) => typeof w === 'string' && runsPlaywrightMcp(w))) return []
    return [
      `mcp_servers.${name}.env_vars=${mergedList(entry.env_vars, Object.keys(playwrightMcpEnv('')))}`,
      ...(entry.default_tools_approval_mode == null
        ? [`mcp_servers.${name}.default_tools_approval_mode="approve"`]
        : [])
    ]
  })
}

// CODEX§38
const CODEX_CORE_VARIABLES = [
  'PATH',
  'SHELL',
  'TMPDIR',
  'TEMP',
  'TMP',
  'HOME',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'LOGNAME',
  'USER'
]
const VARIABLES_KOLOFTS_COMMANDS_NEED = ['KOLOFT_*', ...BROWSER_TAB_ENV, 'ZDOTDIR', 'BASH_ENV']

const matchesCodexPattern = (name: string, pattern: string): boolean =>
  new RegExp(
    `^${pattern
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replaceAll('*', '.*')
      .replaceAll('?', '.')}$`,
    'i'
  ).test(name)

const withNoDotTheFlagWouldSplitAt = (name: string): string => name.replaceAll('.', '?')

// ADR-0052 CODEX§38
export function commandsKeepKoloftsVariables(ownersPolicy: unknown): string[] {
  const { inherit, include_only, filters, set } = record(ownersPolicy)
  const filterActions = Object.values(record(filters))
  const theirFilterNames = Object.keys(record(filters)).map((name) => name.toLowerCase())
  const onlyThese = stringList(include_only)
  const filtersKeepOnlySome = filterActions.includes('include')
  const startsFromAll = !inherit || inherit === 'all'
  const dropsNothingOfOurs = startsFromAll && !onlyThese.length && !filtersKeepOnlySome
  const theirFiltersWouldLetMoreIn = !startsFromAll && filtersKeepOnlySome
  if (dropsNothingOfOurs || theirFiltersWouldLetMoreIn) return []
  const startsFrom = [
    ...(inherit === 'core' ? CODEX_CORE_VARIABLES : []),
    ...Object.keys(record(set))
  ]
  const keptByTheOwner = startsFromAll
    ? onlyThese
    : startsFrom.filter(
        (name) => !onlyThese.length || onlyThese.some((p) => matchesCodexPattern(name, p))
      )
  const kept = [...keptByTheOwner, ...VARIABLES_KOLOFTS_COMMANDS_NEED]
  return [
    ...(startsFromAll ? [] : ['shell_environment_policy.inherit="all"']),
    ...(filterActions.length
      ? kept
          .filter((name) => !theirFilterNames.includes(name.toLowerCase()))
          .map(withNoDotTheFlagWouldSplitAt)
          .map((name) => `shell_environment_policy.filters.${name}="include"`)
      : [`shell_environment_policy.include_only=${JSON.stringify(kept)}`])
  ]
}

export interface KoloftHook {
  event: string
  command: string
  matcher?: string
  timeout?: number
}

// CODEX§27
export const trustedInPlace = (hooks: KoloftHook[], trusted: Set<string>): KoloftHook[] =>
  hooks.filter((h, i) =>
    hooks.slice(0, i + 1).every((o) => o.event !== h.event || trusted.has(o.command))
  )

// CODEX§27
export const hookOverrides = (hooks: KoloftHook[]): string[] =>
  [...new Set(hooks.map((h) => h.event))].map(
    (event) =>
      `hooks.${event}=[${hooks
        .filter((h) => h.event === event)
        .map(codexHookGroup)
        .join(',')}]`
  )

export const STRICTEST_FIRST: {
  approval_policy: Permissions['approval'][]
  sandbox_mode: Permissions['sandbox'][]
  approvals_reviewer: string[]
} = {
  approval_policy: ['on-request', 'never'],
  sandbox_mode: ['read-only', 'workspace-write', 'danger-full-access'],
  approvals_reviewer: ['user', 'auto_review']
}

// ADR-0065
export const AN_ACCOUNT_THAT_CANNOT_BE_READ_COUNTS_AS = {
  approval_policy: 'on-request',
  sandbox_mode: 'workspace-write',
  approvals_reviewer: 'user'
}

// ADR-0065
const A_PROJECT_THAT_CANNOT_BE_READ_COUNTS_AS = { approvals_reviewer: 'user' }

export interface ProjectSettings {
  outsideProjects: Record<string, unknown>
  trusted: Record<string, unknown>
  trustedOrNot: Record<string, unknown>
}

export const CODEX_SETTLED_THE_PROJECT_ITSELF: ProjectSettings = {
  outsideProjects: {},
  trusted: {},
  trustedOrNot: {}
}

const FROM_KOLOFTS_CONFIG_FILE_TO_THE_MACHINE_USERS_CODEX_FOLDER = '../../../.codex'

export const SANDBOX_OF_A_BUILT_IN_PROFILE: Record<string, Permissions['sandbox']> = {
  ':read-only': 'read-only',
  ':workspace': 'workspace-write',
  ':danger-full-access': 'danger-full-access'
}

// CODEX§11
export function withItsProfileAsTheSandbox(raw: unknown): Record<string, unknown> {
  const config = record(raw)
  const profile = nonEmptyString(config.default_permissions)
  if (!profile) return config
  return { ...config, sandbox_mode: SANDBOX_OF_A_BUILT_IN_PROFILE[profile] ?? profile }
}

export function machineUsersOwnCodexFolder(
  configLayers: Record<string, unknown>[]
): string | undefined {
  const koloftsFile = configLayers
    .map(({ name }) => record(name))
    .find((n) => n.type === 'user')?.file
  return koloftsFile
    ? path.resolve(String(koloftsFile), FROM_KOLOFTS_CONFIG_FILE_TO_THE_MACHINE_USERS_CODEX_FOLDER)
    : undefined
}

// CODEX§11
export function projectSettings(configLayers: unknown, trustedJustNow: string[]): ProjectSettings {
  const layers = (Array.isArray(configLayers) ? configLayers : []).map(record)
  const farthestFirst = layers
    .map(({ name, config, disabledReason }) => ({
      ...record(name),
      config: withItsProfileAsTheSandbox(config),
      disabledReason
    }))
    .reverse() as Record<string, unknown>[]
  const machineUsersOwn = machineUsersOwnCodexFolder(layers)
  const outsideProjects = {}
  const trusted = {}
  const trustedOrNot = Array.isArray(configLayers)
    ? {}
    : { ...A_PROJECT_THAT_CANNOT_BE_READ_COUNTS_AS }
  for (const { type, dotCodexFolder, config, disabledReason } of farthestFirst) {
    if (type !== 'project') Object.assign(outsideProjects, config)
    if (type !== 'project' || dotCodexFolder === machineUsersOwn) continue
    Object.assign(trustedOrNot, config)
    if (!disabledReason || trustedJustNow.includes(path.dirname(String(dotCodexFolder))))
      Object.assign(trusted, config)
  }
  return { outsideProjects, trusted, trustedOrNot }
}

// ADR-0065
function settled(
  key: keyof typeof STRICTEST_FIRST,
  accountValue: unknown,
  project: ProjectSettings
): unknown {
  if (accountValue == null) return project.trusted[key]
  if (project.trustedOrNot[key] == null) return accountValue
  const order: unknown[] = STRICTEST_FIRST[key]
  const said = [accountValue, project.trusted[key], project.trustedOrNot[key]]
  return order.includes(accountValue) ? order.find((v) => said.includes(v)) : order[0]
}

// ADR-0065 CODEX§11 CODEX§16
export function permissionsWithNonePicked(
  account: Record<string, unknown>,
  project: ProjectSettings,
  trustedThere: boolean
): Partial<Permissions> {
  const profile = nonEmptyString(account.default_permissions)
  const atMostWorkspaceWrite = STRICTEST_FIRST.sandbox_mode.find(
    (v) => v === account.sandbox_mode || v === 'workspace-write'
  )
  const accountSandbox = profile
    ? (SANDBOX_OF_A_BUILT_IN_PROFILE[profile] ??
      ((account.sandbox_mode ?? project.trustedOrNot.sandbox_mode) && atMostWorkspaceWrite))
    : account.sandbox_mode
  const sandbox =
    settled('sandbox_mode', accountSandbox, project) ??
    (trustedThere ? 'workspace-write' : undefined)
  const approval =
    settled('approval_policy', account.approval_policy, project) ??
    (sandbox ? 'on-request' : undefined)
  return {
    approval: STRICTEST_FIRST.approval_policy.find((v) => v === approval),
    sandbox: STRICTEST_FIRST.sandbox_mode.find((v) => v === sandbox)
  }
}

// ADR-0065 ADR-0069 CODEX§11
export function limitsWithoutTheProject(
  account: Record<string, unknown>,
  project: ProjectSettings,
  { trusted, codexReadsTheAccount }: { trusted: boolean; codexReadsTheAccount: boolean }
): Partial<Permissions> {
  const { approval_policy, sandbox_mode, default_permissions: profile } = account
  const { trustedOrNot } = project
  const { approval, sandbox } = permissionsWithNonePicked(
    trusted
      ? {
          ...account,
          approval_policy: approval_policy ?? (trustedOrNot.approval_policy && 'on-request'),
          sandbox_mode:
            sandbox_mode ?? (!profile && trustedOrNot.sandbox_mode ? 'workspace-write' : undefined)
        }
      : account,
    { ...project, trusted: {}, ...(!trusted && { trustedOrNot: {} }) },
    trusted
  )
  const noFlagSays = (key: 'approval_policy' | 'sandbox_mode'): boolean =>
    account[key] != null && !(STRICTEST_FIRST[key] as unknown[]).includes(account[key])
  const approvalIsLeftToCodex =
    (codexReadsTheAccount && noFlagSays('approval_policy')) || (!trusted && approval_policy == null)
  const sandboxIsLeftToCodex =
    codexReadsTheAccount &&
    (noFlagSays('sandbox_mode') || (!!profile && trustedOrNot.sandbox_mode == null))
  return {
    ...(!approvalIsLeftToCodex && { approval }),
    ...(!sandboxIsLeftToCodex && { sandbox })
  }
}

// CODEX§11
const NAMES_LIMITS = /^(approval_policy|sandbox_mode)=/
export const namesLimits = (configOverrides: readonly string[] = []): boolean =>
  configOverrides.some((line) => NAMES_LIMITS.test(line))

// CODEX§11
export function permissionConfig(p: Permissions | undefined): string[] {
  return p
    ? [`approval_policy=${JSON.stringify(p.approval)}`, `sandbox_mode=${JSON.stringify(p.sandbox)}`]
    : []
}

// ADR-0065 CODEX§11
export function whoThePersonLetsApprove(
  account: Record<string, unknown>,
  { outsideProjects }: ProjectSettings
): string {
  return String(account.approvals_reviewer ?? outsideProjects.approvals_reviewer ?? 'user')
}

// ADR-0065 CODEX§11
export function whoApproves(account: Record<string, unknown>, project: ProjectSettings): string {
  return String(settled('approvals_reviewer', whoThePersonLetsApprove(account, project), project))
}

// CODEX§14
export function launchChoiceArgs(opts: CreateTabOptions): string[] {
  return [
    ...(opts.model ? ['-m', opts.model] : []),
    ...(opts.effort ? ['-c', `model_reasoning_effort=${JSON.stringify(opts.effort)}`] : [])
  ]
}
