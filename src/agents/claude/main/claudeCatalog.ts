import os from 'os'
import path from 'path'
import type { McpServer } from '@shared/types'
import type { AgentCatalog, AgentOneShot } from '@core/agent/agentsMain'
import type { ModelAndEffort } from '@core/assistModels'
import { runsPlaywrightMcp } from '../../../main/browserControlEnv'
import {
  asRecord,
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

export interface FolderSwitches {
  folder: string
  texts: (string | null)[]
}

const switchesIn = (texts: (string | null)[]): Record<string, unknown> =>
  Object.assign({}, ...texts.map((text) => asRecord(parsed(text).enabledPlugins)))

const onIn = (switches: Record<string, unknown>): string[] =>
  Object.keys(switches).filter((id) => switches[id] === true)

// CC§35
export function claudePluginServers(
  userSettings: string | null,
  folders: FolderSwitches[],
  serversOf: ReadonlyMap<string, string[]>
): McpServer[] {
  const user = switchesIn([userSettings])
  const each = folders.map(({ folder, texts }) => ({
    folder,
    on: onIn(switchesIn([userSettings, ...texts]))
  }))
  const named = (id: string, onlyIn?: string): McpServer[] =>
    (serversOf.get(id) ?? []).map((server) => ({
      name: `plugin:${id.slice(0, id.lastIndexOf('@'))}:${server}`,
      backend: 'claude' as const,
      ...(onlyIn && { onlyIn })
    }))
  const everywhere = onIn(user).filter((id) => each.every(({ on }) => on.includes(id)))
  return [
    ...everywhere.flatMap((id) => named(id)),
    ...each.flatMap(({ folder, on }) =>
      on.filter((id) => !everywhere.includes(id)).flatMap((id) => named(id, folder))
    )
  ]
}

const serversIn = async (file: string): Promise<unknown> =>
  parsed(await textOrNull(file)).mcpServers

// CC§35
async function pluginServerNames(folder: string): Promise<string[]> {
  const declared = parsed(await textOrNull(path.join(folder, PLUGIN_MANIFEST))).mcpServers
  const lists = await Promise.all([
    serversIn(path.join(folder, PROJECT_MCP_FILE)),
    typeof declared === 'string' ? serversIn(path.resolve(folder, declared)) : declared
  ])
  return [...new Set(lists.flatMap((list) => turnedOn(list).map(([name]) => name)))]
}

// CC§35
async function pluginFolder(
  id: string,
  installed: Record<string, unknown>,
  marketplaces: Record<string, unknown>
): Promise<string | null> {
  const name = id.slice(0, id.lastIndexOf('@'))
  const market = asRecord(marketplaces[id.slice(id.lastIndexOf('@') + 1)])
  const where = market.installLocation
  if (asRecord(market.source).source === 'directory' && typeof where === 'string') {
    const listed = parsed(await textOrNull(path.join(where, MARKETPLACE_MANIFEST))).plugins
    const entry = (Array.isArray(listed) ? listed : []).map(asRecord).find((p) => p.name === name)
    if (typeof entry?.source === 'string') return path.resolve(where, entry.source)
  }
  const installs = installed[id]
  const installPath = asRecord(Array.isArray(installs) ? installs[0] : undefined).installPath
  return typeof installPath === 'string' ? installPath : null
}

// CC§35
async function ownersPluginServers(folders: readonly string[]): Promise<McpServer[]> {
  const claudeDir = path.join(os.homedir(), '.claude')
  const [userSettings, installed, marketplaces, switches] = await Promise.all([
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
  const ids = [
    ...new Set(switches.flatMap(({ texts }) => onIn(switchesIn([userSettings, ...texts]))))
  ]
  const serversOf = new Map(
    await Promise.all(
      ids.map(async (id): Promise<[string, string[]]> => {
        const folder = await pluginFolder(
          id,
          asRecord(parsed(installed).plugins),
          parsed(marketplaces)
        )
        return [id, folder ? await pluginServerNames(folder) : []]
      })
    )
  )
  return claudePluginServers(userSettings, switches, serversOf)
}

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
    const [claudeJson, projectFiles, pluginServers] = await Promise.all([
      textOrNull(claudeJsonPath()),
      textsIn(walks, PROJECT_MCP_FILE),
      ownersPluginServers(folders)
    ])
    const claudeFolders = folders.map((folder) => ({
      folder,
      projectKey: claudeProjectKey(folder)
    }))
    return [...claudeServers(claudeJson, projectFiles, claudeFolders), ...pluginServers]
  }
}
