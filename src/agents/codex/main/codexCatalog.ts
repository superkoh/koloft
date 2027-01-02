import os from 'os'
import path from 'path'
import type { McpServer } from '@shared/types'
import type { ListedModel } from '@shared/sessionPicks'
import type { AgentCatalog, AgentOneShot } from '@core/agent/agentsMain'
import { withSystemFirst, type ModelAndEffort } from '@core/assistModels'
import { parsedLines } from '@agents/kit/main/usageLines'
import { textOrNull } from '../../../main/mcpServers'

const turnedOff = (features: string[]): string[] =>
  features.flatMap((feature) => ['--disable', feature])

// CODEX§15 CODEX§43 CODEX§48
const CODEX_ONE_SHOT = (launch: ModelAndEffort): string[] => [
  'exec',
  '--json',
  '--skip-git-repo-check',
  '--ephemeral',
  '--ignore-user-config',
  '--ignore-rules',
  '-s',
  'read-only',
  '-c',
  'approval_policy="never"',
  ...turnedOff(['apps', 'plugins']),
  ...(launch.model ? ['-m', launch.model] : []),
  ...(launch.effort ? ['-c', `model_reasoning_effort="${launch.effort}"`] : []),
  '-C',
  os.tmpdir(),
  '-'
]

// CODEX§48
const CODEX_WITH_NO_TOOLS = [
  ...turnedOff([
    'shell_tool',
    'code_mode_host',
    'view_image',
    'image_generation',
    'goals',
    'sleep_tool'
  ]),
  ...[
    'web_search="disabled"',
    'agents.enabled=false',
    'features.multi_agent_v2.disable_native_tools=true',
    'tools.experimental_request_user_input.enabled=false'
  ].flatMap((setting) => ['-c', setting])
]

// CODEX§43
const lastAgentMessage = (stdout: string): string | null =>
  parsedLines(stdout).findLast(
    (e) =>
      e?.type === 'item.completed' &&
      e.item?.type === 'agent_message' &&
      typeof e.item.text === 'string'
  )?.item.text ?? null

// CODEX§43 CODEX§45
export const WORDS_OF_A_MODEL_AT_CAPACITY = 'Selected model is at capacity'

// CODEX§15
export const codexOneShot: AgentOneShot = {
  argv: (_job, launch) => CODEX_ONE_SHOT(launch),
  stdin: withSystemFirst,
  answerFrom: lastAgentMessage,
  // CODEX§43
  stdoutSaysItsModelIsAtCapacity: new RegExp(
    `^\\{"type":"error","message":"[^\\n]*${WORDS_OF_A_MODEL_AT_CAPACITY}`,
    'm'
  ),
  argsThatTurnEveryToolOff: CODEX_WITH_NO_TOOLS
}

const CODEX_TABLE = /^[ \t]*\[[ \t]*(?:"[^"\n]*"|[^\]\s"])+[ \t]*\]/gm
const CODEX_SERVER_TABLE = /^\s*\[\s*mcp_servers\.(?:"([^"]+)"|([A-Za-z0-9_-]+))\s*\]/
const TURNED_OFF = /^\s*enabled\s*=\s*false\b/m

// CODEX§15
export function codexServers(configToml: string | null): McpServer[] {
  const text = configToml ?? ''
  const starts = [...text.matchAll(CODEX_TABLE)].map((m) => m.index ?? 0)
  const names = starts.flatMap((start, i) => {
    const table = text.slice(start, starts[i + 1])
    const m = CODEX_SERVER_TABLE.exec(table)
    return m && !TURNED_OFF.test(table) ? [m[1] ?? m[2]] : []
  })
  return [...new Set(names)].map((name) => ({ name, backend: 'codex' as const }))
}

export const codexCatalog = (
  sharedConfig: () => string,
  listedModelsOf: (account: string) => Promise<ListedModel[] | undefined>
): AgentCatalog => ({
  // CODEX§15 CODEX§17
  moreSkillFoldersEveryAccountReadsOnThisMac: () => [
    path.join(path.dirname(sharedConfig()), 'skills')
  ],
  // CODEX§16 CODEX§17
  moreSkillFoldersInTheHomeOfAMachine: () => ['.codex/skills'],
  // CODEX§15
  mcpServersOn: async () => codexServers(await textOrNull(sharedConfig())),
  listedModelsOf,
  oneShot: codexOneShot
})
