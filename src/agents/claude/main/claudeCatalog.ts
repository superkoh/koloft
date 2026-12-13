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
import { agent } from '../agent'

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

const FALLBACK_WHEN_BUSY = agent.modelEveryAccountTakes

const BUSY_MODEL_FALLS_BACK_IN_THE_SAME_RUN = /(?!)/

// CC§9 CC§41
const CLAUDE_ONE_SHOT = (system: string, launch: ModelAndEffort): string[] => [
  '-p',
  ...(launch.model ? ['--model', launch.model] : []),
  ...(launch.effort ? ['--effort', launch.effort] : []),
  ...(launch.model === FALLBACK_WHEN_BUSY ? [] : ['--fallback-model', FALLBACK_WHEN_BUSY]),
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
  saysItHasNoSuchModel: /issue with the selected model/,
  // CC§41
  stdoutSaysItsModelIsAtCapacity: BUSY_MODEL_FALLS_BACK_IN_THE_SAME_RUN
}

export const claudeCatalog: AgentCatalog = {
  moreSkillFoldersEveryAccountReadsOnThisMac: () => [],
  // CC§31
  listedModels: async () => undefined,
  oneShot: claudeOneShot,
  // CC§22
  mcpServersOn: async (folders) => {
    const walks = folders.map((onlyIn) => ({ onlyIn, folders: foldersUpToRoot(onlyIn) }))
    const [claudeJson, projectFiles] = await Promise.all([
      textOrNull(claudeJsonPath()),
      textsIn(walks, PROJECT_MCP_FILE)
    ])
    const claudeFolders = folders.map((folder) => ({
      folder,
      projectKey: claudeProjectKey(folder)
    }))
    return claudeServers(claudeJson, projectFiles, claudeFolders)
  }
}
