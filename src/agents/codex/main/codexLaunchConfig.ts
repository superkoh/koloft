import path from 'path'
import type { CreateTabOptions } from '@shared/types'
import type { Permissions } from '../shared/permissions'
import { BROWSER_TAB_ENV } from '@shared/browserTabEnv'
import { record } from '@core/unknownValue'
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

const stringList = (raw: unknown): string[] =>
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

// CODEX§11 CODEX§16
export function flagsWithNoPermissionPicked(
  { approval_policy, sandbox_mode }: Record<string, unknown>,
  trustedThere: boolean
): string[] {
  const approval = approval_policy ?? ((trustedThere || !!sandbox_mode) && 'on-request')
  const sandbox = sandbox_mode ?? (trustedThere && 'workspace-write')
  return [
    ...(typeof approval === 'string' ? ['-a', approval] : []),
    ...(typeof sandbox === 'string' ? ['-s', sandbox] : [])
  ]
}

// CODEX§11
export function permissionConfig(p: Permissions | undefined): string[] {
  return p
    ? [`approval_policy=${JSON.stringify(p.approval)}`, `sandbox_mode=${JSON.stringify(p.sandbox)}`]
    : []
}

// CODEX§11
export function thePersonApprovesUnlessTheOwnerPicked(ownersReviewer: unknown): string[] {
  return ownersReviewer ? [] : ['approvals_reviewer="user"']
}

// CODEX§14
export function launchChoiceArgs(opts: CreateTabOptions): string[] {
  return [
    ...(opts.model ? ['-m', opts.model] : []),
    ...(opts.effort ? ['-c', `model_reasoning_effort=${JSON.stringify(opts.effort)}`] : [])
  ]
}
