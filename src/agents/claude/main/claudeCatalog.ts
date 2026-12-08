import os from 'os'
import path from 'path'
import type { McpServer } from '@shared/types'
import type { AgentCatalog, AgentOneShot } from '@core/agent/agentsMain'
import type { ModelAndEffort } from '@core/assistModels'
import { runsPlaywrightMcp } from '../../../main/browserControlEnv'
import {
  asRecord,
  byReach,
  foldersUpToRoot,
  jsonServers,
  listed,
  parsed,
  textOrNull,
  textsIn,
  turnedOn,
  type ConfigText
} from '../../../main/mcpServers'
import { realpathSafe } from '../../../main/projectInfo'
import { claudeJsonPath, claudeProjectKey } from './claudeTrust'

// CC§22
export const PROJECT_MCP_FILE = '.mcp.json'

export interface ClaudeFolder {
  folder: string
  projectKey: string
}

// CC§22
export function claudeServers(
  claudeJson: string | null,
  projectFiles: ConfigText[],
  folders: ClaudeFolder[]
): McpServer[] {
  const doc = parsed(claudeJson)
  const projects = asRecord(doc.projects)
  return [
    ...listed('claude', doc.mcpServers),
    ...folders.flatMap(({ folder, projectKey }) =>
      listed('claude', asRecord(projects[projectKey]).mcpServers, folder)
    ),
    ...jsonServers('claude', projectFiles)
  ]
}

// ADR-0048 CC§22 CC§24
export function claudePlaywrightServers(
  claudeJson: string | null,
  projectFilesFarthestFirst: (string | null)[],
  projectKey: string
): string[] {
  const doc = parsed(claudeJson)
  const loaded = Object.assign(
    {},
    asRecord(doc.mcpServers),
    ...projectFilesFarthestFirst.map((text) => asRecord(parsed(text).mcpServers)),
    asRecord(asRecord(asRecord(doc.projects)[projectKey]).mcpServers)
  )
  return turnedOn(loaded)
    .filter(([, entry]) => runsPlaywrightMcp(entry.command, entry.args))
    .map(([name]) => name)
}

// ADR-0048 CC§22 CC§24
export async function ownersClaudePlaywrightMcp(cwd: string): Promise<string[]> {
  const [claudeJson, ...projectFiles] = await Promise.all([
    textOrNull(claudeJsonPath()),
    ...foldersUpToRoot(realpathSafe(cwd))
      .reverse()
      .map((folder) => textOrNull(path.join(folder, PROJECT_MCP_FILE)))
  ])
  return claudePlaywrightServers(claudeJson, projectFiles, claudeProjectKey(cwd))
}

// CC§35
const PLUGIN_SWITCH_FILES_LATER_WINS = ['.claude/settings.json', '.claude/settings.local.json']

// CC§35
const PLUGIN_MANIFEST = '.claude-plugin/plugin.json'

// CC§35
const MARKETPLACE_MANIFEST = '.claude-plugin/marketplace.json'

export interface PluginSwitches {
  folder: string
  texts: (string | null)[]
  entriesReachingIt: unknown[]
}

export type PluginServerEntries = ReadonlyMap<string, [string, unknown][]>

const PLUGIN_ID = /^(.+)@([^@]+)$/

const switchesIn = (texts: (string | null)[]): Record<string, unknown> =>
  Object.assign({}, ...texts.map((text) => asRecord(parsed(text).enabledPlugins)))

const onIn = (switches: Record<string, unknown>): string[] =>
  Object.keys(switches).filter((id) => switches[id] === true && PLUGIN_ID.test(id))

const pluginName = (id: string): string => PLUGIN_ID.exec(id)?.[1] ?? id

// CC§35
function whatItRuns(entry: unknown): string {
  const e = asRecord(entry)
  return JSON.stringify(
    typeof e.url === 'string'
      ? [e.url]
      : [e.command, Array.isArray(e.args) ? e.args : [], Object.entries(asRecord(e.env)).sort()]
  )
}

// CC§35
function pluginServerNamesOn(
  ids: string[],
  serversOf: PluginServerEntries,
  entriesReachingIt: unknown[]
): string[] {
  const loaded = new Set(entriesReachingIt.map(whatItRuns))
  return ids.flatMap((id) =>
    (serversOf.get(id) ?? []).flatMap(([server, entry]) => {
      const same = whatItRuns(entry)
      if (loaded.has(same)) return []
      loaded.add(same)
      return [`plugin:${pluginName(id)}:${server}`]
    })
  )
}

// CC§35
export function claudePluginServers(
  userSettings: string | null,
  userWideEntries: unknown[],
  folders: PluginSwitches[],
  serversOf: PluginServerEntries
): McpServer[] {
  return byReach(
    'claude',
    pluginServerNamesOn(onIn(switchesIn([userSettings])), serversOf, userWideEntries),
    folders.map(({ folder, texts, entriesReachingIt }) => ({
      onlyIn: folder,
      on: pluginServerNamesOn(onIn(switchesIn([userSettings, ...texts])), serversOf, [
        ...userWideEntries,
        ...entriesReachingIt
      ])
    }))
  )
}

// CC§35
const PLUGIN_ROOT_VARIABLE = '${CLAUDE_PLUGIN_ROOT}'

// CC§35
const serverMap = (doc: Record<string, unknown>): Record<string, unknown> =>
  'mcpServers' in doc ? asRecord(doc.mcpServers) : doc

const fileServers = async (file: string): Promise<Record<string, unknown>> =>
  serverMap(parsed(await textOrNull(file)))

// CC§35
async function pluginServerEntries(folder: string): Promise<[string, unknown][]> {
  const declared = parsed(await textOrNull(path.join(folder, PLUGIN_MANIFEST))).mcpServers
  const maps = await Promise.all([
    fileServers(path.join(folder, PROJECT_MCP_FILE)),
    ...(Array.isArray(declared) ? declared : [declared]).map((piece) =>
      typeof piece === 'string' ? fileServers(path.resolve(folder, piece)) : asRecord(piece)
    )
  ])
  const inFolder = JSON.stringify(folder).slice(1, -1)
  return Object.entries(Object.assign({}, ...maps)).map(([name, entry]) => [
    name,
    JSON.parse(JSON.stringify(entry ?? null).replaceAll(PLUGIN_ROOT_VARIABLE, inFolder))
  ])
}

// CC§35
async function pluginFolder(
  id: string,
  installed: Record<string, unknown>,
  marketplaces: Record<string, unknown>
): Promise<string | null> {
  const market = asRecord(marketplaces[PLUGIN_ID.exec(id)?.[2] ?? ''])
  const where = market.installLocation
  if (asRecord(market.source).source === 'directory' && typeof where === 'string') {
    const doc = parsed(await textOrNull(path.join(where, MARKETPLACE_MANIFEST)))
    const root = asRecord(doc.metadata).pluginRoot
    const source = (Array.isArray(doc.plugins) ? doc.plugins : [])
      .map(asRecord)
      .find((p) => p.name === pluginName(id))?.source
    if (typeof source === 'string')
      return path.resolve(
        where,
        typeof root === 'string' && !source.startsWith('./') ? root : '.',
        source
      )
  }
  const installs = installed[id]
  const installPath = asRecord(Array.isArray(installs) ? installs[0] : undefined).installPath
  return typeof installPath === 'string' ? installPath : null
}

interface OwnersPlugins {
  userSettings: string | null
  switches: { folder: string; texts: (string | null)[] }[]
  serversOf: PluginServerEntries
}

// CC§35
async function ownersPlugins(folders: readonly string[]): Promise<OwnersPlugins> {
  const claudeDir = path.join(os.homedir(), '.claude')
  const [userSettings, installedText, marketplacesText, switches] = await Promise.all([
    textOrNull(path.join(claudeDir, 'settings.json')),
    textOrNull(path.join(claudeDir, 'plugins', 'installed_plugins.json')),
    textOrNull(path.join(claudeDir, 'plugins', 'known_marketplaces.json')),
    Promise.all(
      folders.map(async (folder) => ({
        folder,
        texts: await Promise.all(
          PLUGIN_SWITCH_FILES_LATER_WINS.map((file) => textOrNull(path.join(folder, file)))
        )
      }))
    )
  ])
  const installed = asRecord(parsed(installedText).plugins)
  const marketplaces = parsed(marketplacesText)
  const ids = [
    ...new Set([
      ...onIn(switchesIn([userSettings])),
      ...switches.flatMap(({ texts }) => onIn(switchesIn([userSettings, ...texts])))
    ])
  ]
  const serversOf = new Map(
    await Promise.all(
      ids.map(async (id): Promise<[string, [string, unknown][]]> => {
        const folder = await pluginFolder(id, installed, marketplaces)
        return [id, folder ? await pluginServerEntries(folder) : []]
      })
    )
  )
  return { userSettings, switches, serversOf }
}

const entriesOf = (raw: unknown): unknown[] => turnedOn(raw).map(([, entry]) => entry)

// CC§9
const CLAUDE_ONE_SHOT = (system: string, launch: ModelAndEffort): string[] => [
  '-p',
  ...(launch.model ? ['--model', launch.model] : []),
  ...(launch.effort ? ['--effort', launch.effort] : []),
  '--no-session-persistence',
  '--setting-sources',
  '',
  '--strict-mcp-config',
  '--mcp-config',
  '{"mcpServers":{}}',
  '--system-prompt',
  system,
  '--tools',
  ''
]

export const claudeOneShot: AgentOneShot = {
  argv: (job, launch) => CLAUDE_ONE_SHOT(job.system, launch),
  stdin: (job) => job.prompt,
  answerFrom: (stdout) => stdout,
  // CC§9
  saysItHasNoSuchModel: /issue with the selected model/
}

export const claudeCatalog: AgentCatalog = {
  moreSkillFoldersEveryAccountReadsOnThisMac: () => [],
  // CC§31
  listedModels: async () => undefined,
  oneShot: claudeOneShot,
  // CC§22 CC§35
  mcpServersOn: async (folders) => {
    const walks = folders.map((onlyIn) => ({ onlyIn, folders: foldersUpToRoot(onlyIn) }))
    const [claudeJson, projectFiles, plugins] = await Promise.all([
      textOrNull(claudeJsonPath()),
      textsIn(walks, PROJECT_MCP_FILE),
      ownersPlugins(folders)
    ])
    const claudeFolders = folders.map((folder) => ({
      folder,
      projectKey: claudeProjectKey(folder)
    }))
    const doc = parsed(claudeJson)
    const projects = asRecord(doc.projects)
    const pluginFolders = plugins.switches.map(({ folder, texts }, i) => ({
      folder,
      texts,
      entriesReachingIt: entriesOf(asRecord(projects[claudeFolders[i].projectKey]).mcpServers)
    }))
    return [
      ...claudeServers(claudeJson, projectFiles, claudeFolders),
      ...claudePluginServers(
        plugins.userSettings,
        entriesOf(doc.mcpServers),
        pluginFolders,
        plugins.serversOf
      )
    ]
  }
}
