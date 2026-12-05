import fs from 'fs'
import path from 'path'
import type { AgentCatalog, AgentOneShot, OneShotTarget } from '@core/agent/agentsMain'
import type { McpServer } from '@shared/types'
import type { ListedModel } from '@shared/sessionPicks'
import { readAgyModels } from './agyAccounts'
import { withSystemFirst, type ModelAndEffort } from '@core/assistModels'
import {
  asRecord,
  foldersUpToRoot,
  jsonServers,
  parsed,
  textOrNull,
  textsIn,
  turnedOn
} from '../../../main/mcpServers'

// AGY§20 AGY§21
const AGY_ONE_SHOT = (task: string, launch: ModelAndEffort): string[] => [
  '-p',
  task,
  '--output-format',
  'json',
  ...(launch.model ? ['--model', launch.model] : []),
  ...(launch.effort ? ['--effort', launch.effort] : [])
]

// AGY§20
function agyResponse(out: string): string | null {
  try {
    const result = JSON.parse(out) as { status?: unknown; response?: unknown }
    return result.status === 'SUCCESS' && typeof result.response === 'string'
      ? result.response
      : null
  } catch {
    return null
  }
}

export const agyOneShot: AgentOneShot = {
  argv: (job, launch) => AGY_ONE_SHOT(withSystemFirst(job), launch),
  stdin: () => '',
  answerFrom: agyResponse,
  // AGY§21
  saysItHasNoSuchModel: /invalid model selection/
}

// AGY§30
export const AGY_PROJECT_MCP_FILE = '.agents/mcp_config.json'

// AGY§30
const AGY_PROJECT_PLUGIN_FOLDERS_FIRST_WINS = [
  '.agent/plugins',
  '.agents/plugins',
  '_agents/plugins'
]

// AGY§30
const AGY_OWN_PLUGIN_FOLDER = 'config/plugins'

// AGY§30
const AGY_OWN_PLUGIN_SWITCHES = 'config/config.json'

export interface AgyPlugin {
  folder: string
  manifest: string | null
  mcpConfig: string | null
}

// AGY§30
const agyPluginName = (folder: string): string => folder.replace(/[^A-Za-z0-9_-]/gu, '_')

const isPlugin = (p: AgyPlugin): boolean => p.manifest !== null

// AGY§30
export function workspacePluginsNotShadowed(own: AgyPlugin[], workspace: AgyPlugin[]): AgyPlugin[] {
  const taken = new Set(own.filter(isPlugin).map((p) => agyPluginName(p.folder)))
  return workspace.filter((p) => {
    if (!isPlugin(p) || taken.has(agyPluginName(p.folder))) return false
    taken.add(agyPluginName(p.folder))
    return true
  })
}

// AGY§30
export function agyPluginServers(
  plugins: AgyPlugin[],
  switches: string | null,
  onlyIn?: string
): McpServer[] {
  const switchOf = asRecord(parsed(switches).plugins)
  return plugins
    .filter((p) => isPlugin(p) && asRecord(switchOf[p.folder]).enabled !== false)
    .flatMap((p) =>
      turnedOn(parsed(p.mcpConfig).mcpServers).map(([server]): McpServer => ({
        name: `${agyPluginName(p.folder)}_${server}`,
        backend: 'agy',
        ...(onlyIn && { onlyIn })
      }))
    )
}

// AGY§30
async function pluginsIn(folder: string): Promise<AgyPlugin[]> {
  const entries = await fs.promises
    .readdir(folder, { withFileTypes: true })
    .catch((): fs.Dirent[] => [])
  const names = entries
    .filter((e) => !e.isSymbolicLink())
    .map((e) => e.name)
    .sort()
  return Promise.all(
    names.map(async (name) => {
      const [manifest, mcpConfig] = await Promise.all([
        textOrNull(path.join(folder, name, 'plugin.json')),
        textOrNull(path.join(folder, name, 'mcp_config.json'))
      ])
      return { folder: name, manifest, mcpConfig }
    })
  )
}

// AGY§30
export async function foldersUpToRepoTop(
  folder: string,
  holdsGit: (folder: string) => Promise<boolean>
): Promise<string[]> {
  const up = foldersUpToRoot(folder)
  const top = (await Promise.all(up.map(holdsGit))).indexOf(true)
  return top < 0 ? [folder] : up.slice(0, top + 1)
}

export const agyCatalog = (
  ownersGemini: () => string,
  holdsGit: (folder: string) => Promise<boolean>,
  oneShotTarget: () => Promise<OneShotTarget | null>
): AgentCatalog => ({
  // AGY§21
  listedModels: async (): Promise<ListedModel[] | undefined> => {
    const target = await oneShotTarget()
    if (!target) return undefined
    return readAgyModels(target.binary, target.env, target.args ?? []).finally(() => target.done())
  },
  oneShot: agyOneShot,
  // AGY§4 AGY§31
  moreSkillFoldersEveryAccountReadsOnThisMac: () => [],
  // AGY§30
  mcpServersOn: async (folders) => {
    const walks = await Promise.all(
      folders.map(async (onlyIn) => ({
        onlyIn,
        folders: await foldersUpToRepoTop(onlyIn, holdsGit)
      }))
    )
    const gemini = ownersGemini()
    const [own, projectFiles, ownPlugins, switches, projectPlugins] = await Promise.all([
      textOrNull(path.join(gemini, 'config', 'mcp_config.json')),
      textsIn(walks, AGY_PROJECT_MCP_FILE),
      pluginsIn(path.join(gemini, AGY_OWN_PLUGIN_FOLDER)),
      textOrNull(path.join(gemini, AGY_OWN_PLUGIN_SWITCHES)),
      Promise.all(
        folders.map(async (onlyIn) => ({
          onlyIn,
          plugins: (
            await Promise.all(
              AGY_PROJECT_PLUGIN_FOLDERS_FIRST_WINS.map((plugins) =>
                pluginsIn(path.join(onlyIn, plugins))
              )
            )
          ).flat()
        }))
      )
    ])
    return [
      ...jsonServers('agy', [{ text: own }, ...projectFiles]),
      ...agyPluginServers(ownPlugins, switches),
      ...projectPlugins.flatMap(({ onlyIn, plugins }) =>
        agyPluginServers(workspacePluginsNotShadowed(ownPlugins, plugins), null, onlyIn)
      )
    ]
  }
})
