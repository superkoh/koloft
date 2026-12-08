import fs from 'fs'
import os from 'os'
import path from 'path'
import type { McpServer } from '@shared/types'
import type { ListedModel } from '@shared/sessionPicks'
import type { AgentCatalog, AgentOneShot } from '@core/agent/agentsMain'
import { withSystemFirst, type ModelAndEffort } from '@core/assistModels'
import { repoKeyOf } from '../../../main/gitRepoKey'
import { byReach, foldersUpToRepoTop, textOrNull } from '../../../main/mcpServers'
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
const ENABLED = /^\s*enabled\s*=\s*(true|false)\b/m

function serverSwitches(configToml: string | null): [string, boolean | undefined][] {
  const text = configToml ?? ''
  const starts = [...text.matchAll(CODEX_TABLE)].map((m) => m.index ?? 0)
  return starts.flatMap((start, i): [string, boolean | undefined][] => {
    const table = text.slice(start, starts[i + 1])
    const m = CODEX_SERVER_TABLE.exec(table)
    const enabled = ENABLED.exec(table)?.[1]
    return m ? [[m[1] ?? m[2], enabled === undefined ? undefined : enabled === 'true']] : []
  })
}

// CODEX§15 CODEX§40
function turnedOnAcross(layersFarthestFirst: (string | null)[]): string[] {
  const on = new Map<string, boolean>()
  for (const layer of layersFarthestFirst)
    for (const [name, enabled] of serverSwitches(layer))
      on.set(name, enabled ?? on.get(name) ?? true)
  return [...on].filter(([, isOn]) => isOn).map(([name]) => name)
}

export interface CodexLayers {
  onlyIn: string
  nearestFirst: (string | null)[]
}

// CODEX§15 CODEX§40
export function codexServers(configToml: string | null, folders: CodexLayers[] = []): McpServer[] {
  return byReach(
    'codex',
    turnedOnAcross([configToml]),
    folders.map(({ onlyIn, nearestFirst }) => ({
      onlyIn,
      on: turnedOnAcross([configToml, ...[...nearestFirst].reverse()])
    }))
  )
}

// CODEX§40
const PROJECT_CONFIG = '.codex/config.toml'

// CODEX§40
export function trustedLayers(
  configToml: string | null,
  upToRepoTop: string[],
  mainCheckout: string | null
): string[] {
  const levelOf = (folder: string | null): string | undefined =>
    folder === null ? undefined : folderTrustLevel(configToml ?? '', folder)
  const top = upToRepoTop[upToRepoTop.length - 1]
  return upToRepoTop.filter(
    (folder) => (levelOf(folder) ?? levelOf(top) ?? levelOf(mainCheckout)) === 'trusted'
  )
}

const realPath = (p: string): Promise<string> => fs.promises.realpath(p).catch(() => p)

// CODEX§40
async function mainCheckoutOf(top: string): Promise<string | null> {
  const commonGitDir = await repoKeyOf(top)
  return commonGitDir && path.basename(commonGitDir) === '.git' ? path.dirname(commonGitDir) : null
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
    const layers = await Promise.all(
      folders.map(async (onlyIn) => {
        const upToTop = await foldersUpToRepoTop(await realPath(onlyIn), holdsGit)
        const top = upToTop[upToTop.length - 1]
        const mainCheckout =
          folderTrustLevel(configToml ?? '', top) === undefined ? await mainCheckoutOf(top) : null
        const nearestFirst = await Promise.all(
          trustedLayers(configToml, upToTop, mainCheckout).map((folder) =>
            textOrNull(path.join(folder, PROJECT_CONFIG))
          )
        )
        return { onlyIn, nearestFirst }
      })
    )
    return codexServers(configToml, layers)
  },
  listedModels,
  oneShot: codexOneShot
})
