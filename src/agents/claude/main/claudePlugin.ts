import type { SkillPackage } from '@core/agent/agentsMain'
import { AGENT_PROMPT_FILE } from '../../../main/agentPromptFile'
import { agent } from '../agent'

// CC§13
export function claudePluginFiles(pkg: SkillPackage): Record<string, string> {
  const files: Record<string, string> = {
    '.claude-plugin/plugin.json': JSON.stringify({ name: pkg.name, description: pkg.description })
  }
  if (pkg.koloftPromptFor) files[AGENT_PROMPT_FILE] = `${pkg.koloftPromptFor(agent.id)}\n`
  return files
}
