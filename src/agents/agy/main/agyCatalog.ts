import fs from 'fs'
import path from 'path'
import type { AgentCatalog, AgentOneShot, OneShotTarget } from '@core/agent/agentsMain'
import type { McpServer, ModelOnAccounts } from '@shared/types'
import type { ListedModel } from '@shared/sessionPicks'
import { readAgyModels } from './agyAccounts'
import { WORDS_NOT_PROBED, withSystemFirst, type ModelAndEffort } from '@core/assistModels'
import { isUnderAnyRoot } from '@core/isUnderAnyRoot'
import {
  asRecord,
  foldersUpToRoot,
  jsonServers,
  listed,
  parsed,
  textOrNull,
  textsIn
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
  saysItHasNoSuchModel: /invalid model selection/,
  stdoutSaysItsModelIsAtCapacity: WORDS_NOT_PROBED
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
  mcpConfig: string | null
}

// AGY§30
const agyPluginName = (folder: string): string => folder.replace(/[^A-Za-z0-9_-]/gu, '_')

// AGY§30
export function workspacePluginsNotShadowed(own: AgyPlugin[], workspace: AgyPlugin[]): AgyPlugin[] {
  const taken = new Set(own.map((p) => agyPluginName(p.folder)))
  return workspace.filter((p) => {
    const name = agyPluginName(p.folder)
    if (taken.has(name)) return false
    taken.add(name)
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
    .filter((p) => asRecord(switchOf[p.folder]).enabled !== false)
    .flatMap((p) =>
      listed('agy', parsed(p.mcpConfig).mcpServers, onlyIn).map((s) => ({
        ...s,
        name: `${agyPluginName(p.folder)}_${s.name}`
      }))
    )
}

const realPath = (p: string): Promise<string> => fs.promises.realpath(p).catch(() => p)

// AGY§30
async function pluginsIn(folder: string, onlyUnder?: string): Promise<AgyPlugin[]> {
  const names = (await fs.promises.readdir(folder).catch((): string[] => [])).sort()
  const found = await Promise.all(
    names.map(async (name) => {
      const dir = path.join(folder, name)
      const [manifest, mcpConfig, real] = await Promise.all([
        textOrNull(path.join(dir, 'plugin.json')),
        textOrNull(path.join(dir, 'mcp_config.json')),
        onlyUnder ? realPath(dir) : dir
      ])
      const loads = manifest !== null && (!onlyUnder || isUnderAnyRoot(real, [onlyUnder]))
      return loads ? [{ folder: name, mcpConfig }] : []
    })
  )
  return found.flat()
}

// AGY§30
async function workspacePlugins(workspace: string): Promise<AgyPlugin[]> {
  const root = await realPath(workspace)
  const each = await Promise.all(
    AGY_PROJECT_PLUGIN_FOLDERS_FIRST_WINS.map((plugins) =>
      pluginsIn(path.join(workspace, plugins), root)
    )
  )
  return each.flat()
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

// AGY§21
async function modelsListedTo(target: OneShotTarget | null): Promise<ListedModel[] | undefined> {
  if (!target) return undefined
  return readAgyModels(target.binary, target.env, target.args ?? []).finally(() => target.done())
}

export const agyCatalog = (
  ownersGemini: () => string,
  holdsGit: (folder: string) => Promise<boolean>,
  oneShotTarget: (
    model: string | undefined,
    onAccounts: ModelOnAccounts
  ) => Promise<OneShotTarget | null>,
  oneShotTargetOn: (account: string) => Promise<OneShotTarget | null>
): AgentCatalog => ({
  // AGY§21
  listedModels: async () => modelsListedTo(await oneShotTarget(undefined, {})),
  // AGY§21
  listedModelsOf: async (account) => modelsListedTo(await oneShotTargetOn(account)),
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
        folders.map(async (onlyIn) => ({ onlyIn, plugins: await workspacePlugins(onlyIn) }))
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
