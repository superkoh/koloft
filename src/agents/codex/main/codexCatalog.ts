import os from 'os'
import path from 'path'
import type { McpServer } from '@shared/types'
import type { ListedModel } from '@shared/sessionPicks'
import type { AgentCatalog, AgentOneShot } from '@core/agent/agentsMain'
import { withSystemFirst, type ModelAndEffort } from '@core/assistModels'
import { foldersUpToRepoTop, textOrNull, textsIn, type ConfigText } from '../../../main/mcpServers'
import { realpathSafe } from '../../../main/projectInfo'
import { folderTrustLevel } from './codexConfigTables.mjs'

// CODEX§15
const CODEX_ONE_SHOT = (launch: ModelAndEffort): string[] => [
  'exec',
  '--skip-git-repo-check',
  '--ephemeral',
  '--ignore-user-config',
  '--ignore-rules',
  '-s',
  'read-only',
  '-c',
  'approval_policy="never"',
  ...(launch.model ? ['-m', launch.model] : []),
  ...(launch.effort ? ['-c', `model_reasoning_effort="${launch.effort}"`] : []),
  '-C',
  os.tmpdir(),
  '-'
]

// CODEX§15
export const codexOneShot: AgentOneShot = {
  argv: (_job, launch) => CODEX_ONE_SHOT(launch),
  stdin: withSystemFirst,
  answerFrom: (stdout) => stdout,
  saysItHasNoSuchModel: /model is not supported/
}

const CODEX_TABLE = /^[ \t]*\[[ \t]*(?:"[^"\n]*"|[^\]\s"])+[ \t]*\]/gm
const CODEX_SERVER_TABLE = /^\s*\[\s*mcp_servers\.(?:"([^"]+)"|([A-Za-z0-9_-]+))\s*\]/
const TURNED_OFF = /^\s*enabled\s*=\s*false\b/m

function serverNames(configToml: string | null): string[] {
  const text = configToml ?? ''
  const starts = [...text.matchAll(CODEX_TABLE)].map((m) => m.index ?? 0)
  return starts.flatMap((start, i) => {
    const table = text.slice(start, starts[i + 1])
    const m = CODEX_SERVER_TABLE.exec(table)
    return m && !TURNED_OFF.test(table) ? [m[1] ?? m[2]] : []
  })
}

// CODEX§15
export function codexServers(configToml: string | null): McpServer[] {
  return [...new Set(serverNames(configToml))].map((name) => ({ name, backend: 'codex' as const }))
}

// CODEX§40
const PROJECT_CONFIG = '.codex/config.toml'

// CODEX§40
export function trustedLayers(configToml: string | null, upToRepoTop: string[]): string[] {
  const levelOf = (folder: string): string | undefined => folderTrustLevel(configToml ?? '', folder)
  const top = upToRepoTop[upToRepoTop.length - 1]
  return upToRepoTop.filter((folder) => (levelOf(folder) ?? levelOf(top)) === 'trusted')
}

// CODEX§40
export function codexProjectServers(
  configToml: string | null,
  projectFiles: ConfigText[]
): McpServer[] {
  const shared = new Set(serverNames(configToml))
  return projectFiles.flatMap(({ text, onlyIn }) =>
    [...new Set(serverNames(text))]
      .filter((name) => !shared.has(name))
      .map((name) => ({ name, backend: 'codex' as const, ...(onlyIn && { onlyIn }) }))
  )
}

export const codexCatalog = (
  sharedConfig: () => string,
  listedModels: () => Promise<ListedModel[] | undefined>,
  holdsGit: (folder: string) => Promise<boolean>
): AgentCatalog => ({
  // CODEX§15 CODEX§17
  moreSkillFoldersEveryAccountReadsOnThisMac: () => [
    path.join(path.dirname(sharedConfig()), 'skills')
  ],
  // CODEX§15 CODEX§40
  mcpServersOn: async (folders) => {
    const configToml = await textOrNull(sharedConfig())
    const walks = await Promise.all(
      folders.map(async (onlyIn) => ({
        onlyIn,
        folders: trustedLayers(configToml, await foldersUpToRepoTop(realpathSafe(onlyIn), holdsGit))
      }))
    )
    return [
      ...codexServers(configToml),
      ...codexProjectServers(configToml, await textsIn(walks, PROJECT_CONFIG))
    ]
  },
  listedModels,
  oneShot: codexOneShot
})
