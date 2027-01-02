import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFile } from 'child_process'
import {
  isCronEffort,
  type AccountKind,
  type AccountView,
  type CronEffort,
  type ModelOnAccounts,
  type QuotaBucket,
  type SignInCommand
} from '@shared/types'
import { NO_SUCH_ACTION, type AgentAccounts } from '@core/agent/agentsMain'
import {
  AUTO_PROBE_MS,
  FAILED_READ_RETRY_MS,
  FIVE_HOUR_MINUTES,
  WEEK_MINUTES,
  launchLine,
  windowLabel
} from '@shared/accountUsage'
import {
  HomeAccountPicker,
  accountsWithItsModel,
  type QuotaThatCounts
} from '../../kit/main/homeAccountPicker'
import { setUpAccountFolder, shareFolderOrLeaveItAsItWas } from '../../kit/main/accountFolder'
import { agent } from '../agent'
import {
  addHomeKey,
  answerOfTerminalPick,
  terminalPickOf,
  type HomeAccountsDeps
} from '../../kit/main/homeAccounts'
import type { AgyHomePick, AgySessions } from './agySessions'
import { knownEfforts, type ListedModel } from '@shared/sessionPicks'
import { isRecord, record } from '@core/unknownValue'
import { oneShotsEnded, untilKoloftQuits } from '../../../main/oneShotsAtQuit'
import { readJson, writeWholeBeforeVisible } from '../../../main/jsonDrops'
import { agyTakesTheHookEntry } from './agyHooks'
import { AGY_APP_DIR } from './agyStore'
import { whyAReadFailed, type ReadFailure } from '@shared/usageWords'
import { runsPlaywrightMcp } from '../../../main/browserControlEnv'

const AGY_HOMES = 'agy-homes'

export function agyHomeOf(userData: string, name: string): string {
  return path.join(userData, AGY_HOMES, name)
}

// AGY§7
export const AGY_FILE_CREDENTIALS: Record<string, string> = { WSL_INTEROP: 'koloft' }

export const AGY_KEY_ENV = 'GEMINI_API_KEY'

// AGY§6
export const AGY_ENV_THAT_SIGNS_IN_AS_ANOTHER_ACCOUNT: readonly string[] = [
  AGY_KEY_ENV,
  'AGY_ADC_AUTH'
]

// AGY§6
export function withoutAnotherAccountsSignIn(given: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...given }
  for (const key of AGY_ENV_THAT_SIGNS_IN_AS_ANOTHER_ACCOUNT) delete env[key]
  return env
}

export function agyAccountEnv(apiKey?: string): Record<string, string> {
  return { ...AGY_FILE_CREDENTIALS, ...(apiKey ? { [AGY_KEY_ENV]: apiKey } : {}) }
}

export const THEMES = `${AGY_APP_DIR}/themes`

// AGY§4
export const SHARED_FOLDERS = [
  `${AGY_APP_DIR}/conversations`,
  `${AGY_APP_DIR}/brain`,
  `${AGY_APP_DIR}/annotations`,
  `${AGY_APP_DIR}/presence`,
  'config/projects',
  'config/rules',
  'config/plugins',
  'antigravity'
]

// AGY§30
const PLUGIN_SWITCHES = 'config/config.json'
const PLUGIN_SWITCHES_WHEN_LINKED = 'koloft-plugin-switches-when-linked.json'

// AGY§4
export const SHARED_FILES = [
  `${AGY_APP_DIR}/conversation_summaries.db`,
  'config/GEMINI.md',
  'config/AGENTS.md',
  PLUGIN_SWITCHES,
  'config/mcp_config.json',
  'GEMINI.md'
]

export const agySettingsFile = (dir: string): string => path.join(dir, AGY_APP_DIR, 'settings.json')
const hooksFile = (dir: string): string => path.join(dir, 'config', 'hooks.json')
export const agyTokenFile = (dir: string): string =>
  path.join(dir, AGY_APP_DIR, 'antigravity-oauth-token')
export const agyOnboardingFile = (dir: string): string =>
  path.join(dir, AGY_APP_DIR, 'cache', 'onboarding.json')

function linkTo(own: string, owners: string): void {
  const there = fs.lstatSync(own, { throwIfNoEntry: false })
  if (there?.isSymbolicLink() && fs.readlinkSync(own) === owners) return
  if (there) fs.rmSync(own, { recursive: true, force: true })
  fs.mkdirSync(path.dirname(own), { recursive: true, mode: 0o700 })
  fs.symlinkSync(owners, own)
}

const isSwitchedOff = (plugins: unknown, name: string): boolean =>
  record(record(plugins)[name]).enabled === false

// AGY§30
function takePluginSwitchesMadeInATab(own: string, whenLinked: string, owners: string): void {
  if (!fs.lstatSync(own, { throwIfNoEntry: false })?.isFile() || !fs.existsSync(whenLinked)) return
  const now = record(readJson(own).plugins)
  const before = readJson(whenLinked).plugins
  const there = !!fs.lstatSync(owners, { throwIfNoEntry: false })
  const config: unknown = there ? JSON.parse(fs.readFileSync(owners, 'utf8')) : {}
  if (!isRecord(config) || !isRecord(config.plugins ?? {}))
    throw new Error(`no plugin switches can be read in ${owners}`)
  const plugins = { ...record(config.plugins) }
  const switched = Object.keys(now).filter((name) => {
    const off = isSwitchedOff(now, name)
    return off !== isSwitchedOff(before, name) && off !== isSwitchedOff(plugins, name)
  })
  if (!switched.length) return
  for (const name of switched)
    plugins[name] = { ...record(plugins[name]), enabled: !isSwitchedOff(now, name) }
  writeAgyJson(there ? fs.realpathSync(owners) : owners, { ...config, plugins })
}

// AGY§30
function sharePluginSwitchesOfEveryAccount(homes: string, ownersGemini: string): void {
  const owners = path.join(ownersGemini, PLUGIN_SWITCHES)
  const files = fs
    .readdirSync(homes)
    .map((name) => path.join(homes, name))
    .filter((home) => fs.existsSync(path.join(home, 'config')))
    .map((home) => ({
      own: path.join(home, PLUGIN_SWITCHES),
      whenLinked: path.join(home, PLUGIN_SWITCHES_WHEN_LINKED)
    }))
  try {
    for (const { own, whenLinked } of files) takePluginSwitchesMadeInATab(own, whenLinked, owners)
    for (const { own, whenLinked } of files) {
      linkTo(own, owners)
      writeAgyJson(whenLinked, { plugins: readJson(owners).plugins })
    }
  } catch (err) {
    console.error('[koloft] could not share the plugin switches made in tabs:', err)
  }
}

// AGY§4
export function prepareAgyHome(home: string, ownersGemini: string): void {
  setUpAccountFolder(agent.name, home, () => linkAgyHome(home, ownersGemini))
}

function linkAgyHome(home: string, ownersGemini: string): void {
  for (const dir of [AGY_APP_DIR, 'config'])
    fs.mkdirSync(path.join(home, dir), { recursive: true, mode: 0o700 })
  for (const folder of SHARED_FOLDERS) {
    const owners = path.join(ownersGemini, folder)
    fs.mkdirSync(owners, { recursive: true, mode: 0o700 })
    linkTo(path.join(home, folder), owners)
  }
  sharePluginSwitchesOfEveryAccount(path.dirname(home), ownersGemini)
  for (const file of SHARED_FILES) linkTo(path.join(home, file), path.join(ownersGemini, file))
  shareFolderOrLeaveItAsItWas(path.join(home, THEMES), path.join(ownersGemini, THEMES))
}

// AGY§5 AGY§6
export function agySignedIn(home: string, apiKey: boolean): boolean {
  const onboarded = readJson(agyOnboardingFile(home))
  const done =
    onboarded.onboardingComplete === true || onboarded.consumerOnboardingComplete === true
  return done && (apiKey || fs.existsSync(agyTokenFile(home)))
}

const sortedDeep = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sortedDeep)
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((k) => [k, sortedDeep((value as Record<string, unknown>)[k])])
        )
      : value

export function agyJsonText(value: Record<string, unknown>): string {
  return `${JSON.stringify(sortedDeep(value), null, 2)}\n`
}

// AGY§4
function writeAgyJson(file: string, value: Record<string, unknown>): void {
  const text = agyJsonText(value)
  try {
    if (fs.readFileSync(file, 'utf8') === text) return
  } catch {}
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  writeWholeBeforeVisible(file, text)
  fs.chmodSync(file, 0o600)
}

export interface KoloftSettings {
  trust: string[]
  titleCommand: string
  statusLine?: string
  apiKey: boolean
  allowKoloft: boolean
  playwrightServers: string[]
  workbenchBrowser: boolean
  foldersToReadWithoutAsking: string[]
}

const KOLOFT_KEYS = ['title', 'statusLine', 'modelProvider'] as const

// AGY§26
const AGY_KOLOFT_ALLOW_RULE = 'command(koloft)'
// AGY§26
const RULES_NOT_THE_USERS = 'koloftPermissionsNotTheUsers'
// AGY§43
const COPIED_FROM_THE_USERS = 'koloftCopiedFromTheUsers'

const strings = (list: unknown): string[] =>
  Array.isArray(list) ? list.filter((s): s is string => typeof s === 'string') : []

// ADR-0048 AGY§26
const allowEveryToolOf = (server: string): string => `mcp(${server}/*)`
// AGY§26
const readAnythingIn = (folder: string): string => `read_file(${folder})`
const namesServer = (rule: string, server: string): boolean =>
  rule === `mcp(${server})` || rule.startsWith(`mcp(${server}/`)

// AGY§30
export function ownersPlaywrightMcp(ownersGemini: string): string[] {
  const servers = record(readJson(path.join(ownersGemini, 'config', 'mcp_config.json')).mcpServers)
  return Object.keys(servers).filter((name) => {
    const entry = record(servers[name])
    return entry.disabled !== true && runsPlaywrightMcp(entry.command, entry.args)
  })
}

// AGY§31
export const OWNERS_SKILLS = 'config/skills'
export const SKILLS_LIST = 'config/skills.json'
export const SKILL_FILE = 'SKILL.md'

export interface OwnersSkills {
  folder: string
  elsewhere: string[]
}

export interface RealSkill {
  folder: string
  file: string
}

const inside = (parent: string, p: string): boolean => p.startsWith(`${parent}/`)

// AGY§26 AGY§31
export function ownersSkillsFrom(folder: string, skills: RealSkill[]): OwnersSkills {
  const elsewhere = skills.flatMap((skill) =>
    !inside(folder, skill.folder)
      ? [skill.folder]
      : skill.file && !inside(skill.folder, skill.file) && !inside(folder, skill.file)
        ? [skill.file]
        : []
  )
  return { folder, elsewhere: [...new Set(elsewhere)] }
}

// AGY§26 AGY§31
export function ownersSkillsHere(ownersGemini: string): OwnersSkills | undefined {
  try {
    const folder = fs.realpathSync(path.join(ownersGemini, OWNERS_SKILLS))
    const skills = fs
      .readdirSync(folder)
      .filter((name) => !name.startsWith('.'))
      .flatMap((name) => {
        try {
          return [
            {
              folder: fs.realpathSync(path.join(folder, name)),
              file: fs.realpathSync(path.join(folder, name, SKILL_FILE))
            }
          ]
        } catch {
          return []
        }
      })
    return ownersSkillsFrom(folder, skills)
  } catch {
    return undefined
  }
}

// AGY§26 AGY§31
export const readableOwnersSkills = (owners: OwnersSkills | undefined): string[] =>
  owners ? [owners.folder, ...owners.elsewhere] : []

// AGY§31
export const skillsListNaming = (folder: string): Record<string, unknown> => ({
  entries: [{ path: folder }]
})

// AGY§31
export function writeSkillsList(home: string, owners: OwnersSkills | undefined): void {
  const file = path.join(home, SKILLS_LIST)
  if (owners) writeAgyJson(file, skillsListNaming(owners.folder))
  else fs.rmSync(file, { force: true })
}

// AGY§8
const SHOWS_SCRIPTED_RUNS = 'showHeadlessSessions'

// AGY§4 AGY§8
export function hidesScriptedRuns(
  owners: Record<string, unknown>,
  accounts: Record<string, unknown>[]
): boolean {
  if (SHOWS_SCRIPTED_RUNS in owners) return owners[SHOWS_SCRIPTED_RUNS] === false
  return accounts.some(
    (own) =>
      own[SHOWS_SCRIPTED_RUNS] === false &&
      !strings(own[COPIED_FROM_THE_USERS]).includes(SHOWS_SCRIPTED_RUNS)
  )
}

// AGY§4 AGY§8
export function hidesScriptedRunsHere(
  userData: string,
  accountNames: string[],
  ownersGemini: string
): boolean {
  return hidesScriptedRuns(
    readJson(agySettingsFile(ownersGemini)),
    accountNames.map((name) => readJson(agySettingsFile(agyHomeOf(userData, name))))
  )
}

// AGY§27
const NO_FLICKERING_RENDERING = { altScreenMode: 'always' }

// AGY§4 AGY§5 AGY§11
export function mergeAgySettings(home: string, ownersGemini: string, k: KoloftSettings): void {
  writeAgyJson(
    agySettingsFile(home),
    mergedAgySettings(readJson(agySettingsFile(home)), readJson(agySettingsFile(ownersGemini)), k)
  )
}

// AGY§4 AGY§5 AGY§11 AGY§26 AGY§27 ADR-0048
export function mergedAgySettings(
  own: Record<string, unknown>,
  owners: Record<string, unknown>,
  k: KoloftSettings
): Record<string, unknown> {
  const copiedBefore = strings(own[COPIED_FROM_THE_USERS])
  const setInThisAccount = Object.fromEntries(
    Object.entries(own).filter(([key]) => !copiedBefore.includes(key))
  )
  const merged: Record<string, unknown> = {
    ...NO_FLICKERING_RENDERING,
    ...setInThisAccount,
    ...owners,
    [COPIED_FROM_THE_USERS]: Object.keys(owners)
  }
  for (const key of KOLOFT_KEYS) delete merged[key]
  merged.trustedWorkspaces = [
    ...new Set([
      ...strings(own.trustedWorkspaces),
      ...strings(owners.trustedWorkspaces),
      ...k.trust
    ])
  ]
  merged.title = { type: 'command', command: k.titleCommand }
  if (k.statusLine)
    merged.statusLine = { type: 'command', command: k.statusLine, stack_with_default: true }
  else if (owners.statusLine) merged.statusLine = owners.statusLine
  if (k.apiKey) merged.modelProvider = 'gemini'
  const ownLists = record(own.permissions)
  const ownersLists = record(owners.permissions)
  const permissions = { ...record(merged.permissions) }
  const listNames = [
    ...new Set(['allow', ...Object.keys(ownLists), ...Object.keys(ownersLists)])
  ].filter(
    (name) => name === 'allow' || Array.isArray(ownLists[name]) || Array.isArray(ownersLists[name])
  )
  const notTheUsers = record(own[RULES_NOT_THE_USERS])
  const everyRuleOfOurs = [
    AGY_KOLOFT_ALLOW_RULE,
    ...k.playwrightServers.map(allowEveryToolOf),
    ...k.foldersToReadWithoutAsking.map(readAnythingIn)
  ]
  const notTheUsersBefore = (name: string): string[] =>
    RULES_NOT_THE_USERS in own
      ? strings(notTheUsers[name])
      : 'permissions' in owners
        ? strings(ownLists[name])
        : name === 'allow'
          ? everyRuleOfOurs
          : []
  const usersOwn: Record<string, unknown[]> = Object.fromEntries(
    listNames.map((name) => [
      name,
      strings(ownLists[name]).filter((r) => !notTheUsersBefore(name).includes(r))
    ])
  )
  const rulesNamingAServer = [
    ...Object.values(ownersLists).flatMap(strings),
    ...listNames.filter((name) => name !== 'allow').flatMap((name) => strings(usersOwn[name]))
  ]
  const ours = [
    ...(k.allowKoloft ? [AGY_KOLOFT_ALLOW_RULE] : []),
    ...(k.workbenchBrowser ? k.playwrightServers : [])
      .filter((s) => !rulesNamingAServer.some((r) => namesServer(r, s)))
      .map(allowEveryToolOf),
    ...k.foldersToReadWithoutAsking.map(readAnythingIn)
  ]
  const notTheUsersNow: Record<string, unknown[]> = {}
  for (const name of listNames) {
    const list = [
      ...new Set([
        ...(Array.isArray(ownersLists[name]) ? ownersLists[name] : []),
        ...usersOwn[name],
        ...(name === 'allow' ? ours : [])
      ])
    ]
    if (list.length) permissions[name] = list
    else delete permissions[name]
    const koloftsPart = list.filter((r) => !usersOwn[name].includes(r))
    if (koloftsPart.length) notTheUsersNow[name] = koloftsPart
  }
  if (Object.keys(permissions).length) merged.permissions = permissions
  else delete merged.permissions
  merged[RULES_NOT_THE_USERS] = notTheUsersNow
  return merged
}

const AGY_USAGE_TIMEOUT_MS = 20_000

// AGY§20 AGY§23
export function readAgyQuota(
  binary: string,
  env: NodeJS.ProcessEnv,
  home: string
): Promise<QuotaBucket[] | undefined> {
  if (oneShotsEnded()) return Promise.resolve(undefined)
  return new Promise((resolve) => {
    execFile(
      binary,
      [`--gemini_dir=${home}`, '-p', '/usage', '--output-format', 'json'],
      { env, cwd: os.homedir(), timeout: AGY_USAGE_TIMEOUT_MS, signal: untilKoloftQuits() },
      (error, stdout) => resolve(error ? undefined : agyQuotaFrom(stdout))
    ).stdin?.end()
  })
}

// AGY§21
export function agyListedModels(stdout: string): ListedModel[] {
  const efforts = new Map<string, CronEffort[]>()
  for (const line of stdout.split('\n')) {
    const id = line.split('\t')[0].trim()
    const cut = id.lastIndexOf('-')
    const effort = id.slice(cut + 1)
    if (cut < 1 || !isCronEffort(effort)) continue
    const base = id.slice(0, cut)
    efforts.set(base, [...(efforts.get(base) ?? []), effort])
  }
  return [...efforts].map(([id, taken]) => ({ id, efforts: knownEfforts(taken) }))
}

// AGY§20 AGY§21
export function readAgyModels(
  binary: string,
  env: NodeJS.ProcessEnv,
  signedInArgs: string[]
): Promise<ListedModel[] | undefined> {
  if (oneShotsEnded()) return Promise.resolve(undefined)
  return new Promise((resolve) => {
    execFile(
      binary,
      [...signedInArgs, 'models'],
      { env, cwd: os.homedir(), timeout: AGY_USAGE_TIMEOUT_MS, signal: untilKoloftQuits() },
      (error, stdout) => resolve(error ? undefined : agyListedModels(stdout))
    ).stdin?.end()
  })
}

// AGY§23
const WINDOW_MINUTES: Record<string, number> = { weekly: WEEK_MINUTES, '5h': FIVE_HOUR_MINUTES }

// AGY§20 AGY§23
export function agyQuotaFrom(stdout: string): QuotaBucket[] | undefined {
  let groups: unknown
  try {
    groups = record(record(record(JSON.parse(stdout)).command).data).groups
  } catch {
    return undefined
  }
  if (!Array.isArray(groups)) return undefined
  return groups.flatMap((g) => {
    const group = record(g)
    const buckets = Array.isArray(group.buckets) ? group.buckets : []
    return buckets.flatMap((b) => {
      const bucket = record(b)
      const left =
        typeof bucket.remaining_fraction === 'number'
          ? bucket.remaining_fraction
          : bucket.remaining_amount === 0
            ? 0
            : undefined
      if (left === undefined) return []
      const reset =
        typeof bucket.reset_time === 'string'
          ? Math.floor(Date.parse(bucket.reset_time) / 1000)
          : NaN
      const minutes =
        typeof bucket.window === 'string' && Object.hasOwn(WINDOW_MINUTES, bucket.window)
          ? WINDOW_MINUTES[bucket.window]
          : undefined
      const label = [group.name, minutes ? windowLabel(minutes) : bucket.name]
        .filter((n) => typeof n === 'string' && n)
        .join(' · ')
      return [
        {
          ...(typeof bucket.id === 'string' && bucket.id ? { id: bucket.id } : {}),
          label: label || 'Quota',
          used: Math.max(0, Math.min(1, 1 - left)),
          ...(Number.isFinite(reset) ? { resetsAt: reset } : {}),
          ...(minutes ? { minutes } : {})
        }
      ]
    })
  })
}

// AGY§23
const GEMINI_BUCKET_IDS_START = 'gemini-'
// AGY§23
const OTHER_MAKERS_BUCKET_IDS_START = '3p-'

// AGY§21 AGY§23
function drawsOnOtherMakersQuota(model: string | undefined): boolean {
  return !!model && model.includes('-') && !model.toLowerCase().startsWith('gemini')
}

// AGY§21 AGY§23
export function quotaAModelDrawsOn(model: string | undefined): QuotaThatCounts {
  const otherGroup = drawsOnOtherMakersQuota(model)
    ? GEMINI_BUCKET_IDS_START
    : OTHER_MAKERS_BUCKET_IDS_START
  return (quota) => quota.filter((b) => !b.id?.startsWith(otherGroup))
}

// AGY§6
export function agyApiKeyRoute(home: string): boolean {
  return readJson(agySettingsFile(home)).modelProvider === 'gemini'
}

// AGY§6
export const agyKeyOnDisk = (userData: string, name: string): boolean =>
  agyApiKeyRoute(agyHomeOf(userData, name))

// AGY§6
export function setAgyApiKeyRoute(home: string, on: boolean): void {
  if (on === agyApiKeyRoute(home)) return
  const own = readJson(agySettingsFile(home))
  if (on) own.modelProvider = 'gemini'
  else delete own.modelProvider
  writeAgyJson(agySettingsFile(home), own)
}

export function ownersTitleCommand(ownersGemini: string): string | undefined {
  return titleCommandIn(readJson(agySettingsFile(ownersGemini)))
}

export function titleCommandIn(settings: Record<string, unknown>): string | undefined {
  const command = record(settings.title).command
  return typeof command === 'string' && command ? command : undefined
}

export const KOLOFT_HOOK_ENTRY = 'koloft'

// AGY§12
export function mergeAgyHooks(
  home: string,
  ownersGemini: string,
  koloft: Record<string, unknown>
): void {
  writeAgyJson(hooksFile(home), mergedAgyHooks(readJson(hooksFile(ownersGemini)), koloft))
}

// AGY§12
export function mergedAgyHooks(
  owners: Record<string, unknown>,
  koloft: Record<string, unknown>
): Record<string, unknown> {
  const ownersAsWritten = record(sortedDeep(owners))
  const agyTakes = Object.entries(ownersAsWritten).filter(([, e]) => agyTakesTheHookEntry(e))
  return { ...Object.fromEntries(agyTakes), [KOLOFT_HOOK_ENTRY]: koloft }
}

// AGY§42
export const AGENT_WITH_NO_TOOLS = 'koloft-no-tools'

// AGY§42
const AGENT_WITH_NO_TOOLS_FILE = `---
name: ${AGENT_WITH_NO_TOOLS}
description: Answers from the message alone
excludeDefaultComponents: true
tools: []
---
# Answer
Answer from the message alone.
`

// AGY§42
function writeTheAgentWithNoTools(dir: string): void {
  const folder = path.join(dir, 'config', 'agents', AGENT_WITH_NO_TOOLS)
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(folder, 'agent.md'), AGENT_WITH_NO_TOOLS_FILE)
}

// AGY§6 AGY§8 AGY§20
export function oneShotAgyHome(
  home: string,
  tmpRoot: string,
  apiKey: boolean
): { dir: string; done(): void } {
  fs.mkdirSync(tmpRoot, { recursive: true, mode: 0o700 })
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'agy-'))
  const token = agyTokenFile(home)
  const copy = agyTokenFile(dir)
  let before: string | undefined
  try {
    fs.mkdirSync(path.dirname(copy), { recursive: true, mode: 0o700 })
    if (!apiKey && fs.existsSync(token)) {
      before = fs.readFileSync(token, 'utf8')
      fs.writeFileSync(copy, before, { mode: 0o600 })
    }
    if (apiKey) writeAgyJson(agySettingsFile(dir), { modelProvider: 'gemini' })
    writeTheAgentWithNoTools(dir)
  } catch (err) {
    endAgyOneShots(dir)
    throw err
  }
  return {
    dir,
    done: () => {
      try {
        const after = before !== undefined ? fs.readFileSync(copy, 'utf8') : undefined
        if (after && after !== before) {
          writeWholeBeforeVisible(token, after)
          fs.chmodSync(token, 0o600)
        }
      } catch {}
      fs.rm(dir, { recursive: true, force: true }, () => {})
    }
  }
}

// AGY§6
export function endAgyOneShots(tmpRoot: string): void {
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  } catch (err) {
    console.error('[koloft] could not remove the Antigravity one-shot folders:', err)
  }
}

export function trustsIn(dir: string, ...settings: Record<string, unknown>[]): boolean {
  return settings.some(
    (s) => Array.isArray(s.trustedWorkspaces) && s.trustedWorkspaces.includes(dir)
  )
}

export function agyTrustsFolder(home: string, dir: string): boolean {
  return trustsIn(dir, readJson(agySettingsFile(home)))
}

// ADR-0026 AGY§5
export function anyAccountHomeTrusts(home: string, dir: string): boolean {
  const homes = path.dirname(home)
  return fs.readdirSync(homes).some((name) => agyTrustsFolder(path.join(homes, name), dir))
}

export interface AgyHomeAccountsDeps extends HomeAccountsDeps {
  keychainRead(kind: AccountKind, name: string): Promise<string | null>
  keychainWrite(kind: AccountKind, name: string, secret: string): Promise<boolean>
  ownersGemini(): string
  agySessions(): AgySessions | null
}

export function agyHomeAccounts(deps: AgyHomeAccountsDeps) {
  const {
    app,
    accountViews,
    allLimitedNotice,
    findAccount,
    foldHomeSignIn,
    keychainRead,
    keychainWrite,
    listAccounts,
    ownersGemini,
    pushHomeAccount,
    savedHomeUsageOf,
    usageViews,
    viewKey
  } = deps
  const agyPicker = new HomeAccountPicker('agy-home', savedHomeUsageOf, agyHomeFor)
  const agyProbedAt = new Map<string, number>()

  // AGY§4
  function agyHomeFor(name: string): string {
    const home = agyHomeOf(app.getPath('userData'), name)
    prepareAgyHome(home, ownersGemini())
    return home
  }

  async function agyApiKeyOf(name: string): Promise<string | undefined> {
    return (await keychainRead('agy-home', name)) ?? undefined
  }

  // ADR-0030
  function pickAgyHome(
    resumeSessionId?: string,
    onlyAsking?: boolean,
    model?: string,
    onAccounts?: ModelOnAccounts
  ): AgyHomePick | undefined {
    const agySessions = deps.agySessions()
    const sessionAccounts = deps.sessionAccounts()
    const views = accountViews()
    const counts = quotaAModelDrawsOn(model)
    const withIt = accountsWithItsModel(onAccounts)
    const picked = onlyAsking
      ? agyPicker.peek(views, counts, withIt)
      : agyPicker.pick(
          views,
          sessionAccounts?.of('agy', resumeSessionId)?.name,
          agySessions?.launchedSessions(),
          counts,
          withIt
        )
    const stale = (a: AccountView): boolean =>
      Date.now() - (agyProbedAt.get(a.name) ?? 0) >
      (a.probeError ? FAILED_READ_RETRY_MS : AUTO_PROBE_MS)
    const due = views.filter((a) => a.kind === 'agy-home' && a.enabled && stale(a))
    if (!onlyAsking && due.length > 0) void probeAgyAccounts(new Set(due.map((a) => a.name)))
    return (
      picked && {
        account: picked.name,
        home: agyHomeFor(picked.name),
        banner: launchLine(picked, Date.now()),
        notice: allLimitedNotice(picked, 'agy', views)
      }
    )
  }

  // AGY§5 AGY§6
  async function probeAgyAccount(name: string): Promise<void> {
    const acct = findAccount(name, 'agy-home')
    if (!acct) return
    agyProbedAt.set(name, Date.now())
    const key = viewKey(name, 'agy-home')
    try {
      const home = agyHomeFor(name)
      const apiKey = await agyApiKeyOf(name)
      const signedIn = agySignedIn(home, !!apiKey)
      foldHomeSignIn(name, 'agy-home', signedIn)
      if (apiKey) usageViews.set(key, { apiKey: true })
      else if (signedIn) {
        const quota = await agyUsage(home)
        if (!Array.isArray(quota)) agyProbedAt.set(name, Date.now())
        usageViews.set(
          key,
          Array.isArray(quota)
            ? { quota, quotaAt: Date.now() }
            : { ...usageViews.get(key), ...quota }
        )
      } else usageViews.set(key, agyApiKeyRoute(home) ? { apiKey: true } : {})
    } catch (err) {
      console.error(`[koloft] could not probe the Antigravity account ${name}:`, err)
      agyProbedAt.set(name, Date.now())
      usageViews.set(key, { ...usageViews.get(key), ...whyAReadFailed(), probeError: 'unknown' })
    }
    pushHomeAccount(name, 'agy-home')
  }

  async function agyBinary(): Promise<string | undefined> {
    const agySessions = deps.agySessions()
    return ((await agySessions?.availability())?.available && agySessions?.cliBinary) || undefined
  }

  async function agyUsage(home: string): Promise<QuotaBucket[] | ReadFailure> {
    const agySessions = deps.agySessions()
    const availability = await agySessions?.availability()
    const binary = availability?.available && agySessions?.cliBinary
    if (!binary) return whyAReadFailed(availability)
    return (
      (await readAgyQuota(binary, { ...agySessions?.defaultEnv, ...agyAccountEnv() }, home)) ??
      whyAReadFailed()
    )
  }

  let agyProbeRound: Promise<void> | null = null

  function probeAgyAccounts(only?: Set<string>): Promise<void> {
    agyProbeRound ??= Promise.all(
      listAccounts()
        .filter((a) => a.kind === 'agy-home' && a.enabled && (!only || only.has(a.name)))
        .map((a) =>
          probeAgyAccount(a.name).catch((err) =>
            console.error(`[koloft] could not probe the Antigravity account ${a.name}:`, err)
          )
        )
    ).then(() => {
      agyProbeRound = null
    })
    return agyProbeRound
  }

  // AGY§6
  async function storeHomeKey(name: string, key: string): Promise<void> {
    if (!(await keychainWrite('agy-home', name, key))) throw new Error('Keychain write failed.')
    setAgyApiKeyRoute(agyHomeFor(name), true)
  }

  // AGY§5 AGY§7
  async function homeLogin(name: string): Promise<SignInCommand> {
    const binary = await agyBinary()
    const home = agyHomeFor(name)
    const apiKey = await agyApiKeyOf(name)
    setAgyApiKeyRoute(home, !!apiKey)
    return {
      binary,
      env: { ...agyAccountEnv(), ...deps.agySessions()?.envOfKoloftsCopy },
      ...(apiKey && { key: { env: AGY_KEY_ENV, value: apiKey } }),
      envThatWouldSignItInAsAnotherAccount: AGY_ENV_THAT_SIGNS_IN_AS_ANOTHER_ACCOUNT,
      args: [`--gemini_dir=${home}`]
    }
  }

  return {
    agyPicker,
    agyHomeFor,
    agyApiKeyOf,
    pickAgyHome,
    agyBinary,
    probeAgyAccounts,
    accounts: {
      signIn: (_kind, name, again) =>
        deps.signInInATab('agy-home', name, again, {
          homeLogin,
          probeHomeAccount: probeAgyAccount
        }),
      cancelSignIn: () => {},
      act: async () => NO_SUCH_ACTION,
      pickForThisStart: () =>
        answerOfTerminalPick(
          'agy',
          () => {
            const picked = terminalPickOf(pickAgyHome())
            return picked && (agyApiKeyRoute(picked.home) ? { ...picked, kind: 'apikey' } : picked)
          },
          (picked) =>
            picked.kind === 'apikey' ? agyApiKeyOf(picked.account) : Promise.resolve(undefined)
        ),
      takeWhyAStartFoundNoAccount: () => undefined,
      probeAll: probeAgyAccounts,
      addSecret: (_kind, name, secret) =>
        addHomeKey(
          'agy-home',
          name,
          secret,
          { storeHomeKey, probeHomeAccount: probeAgyAccount },
          deps
        ),
      forget: () => {},
      folderSaysItRunsOnAKey: (_kind, name) => agyKeyOnDisk(app.getPath('userData'), name)
    } satisfies AgentAccounts
  }
}
