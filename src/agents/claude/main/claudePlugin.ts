import type { SkillPackage } from '@core/agent/agentsMain'
import { agent } from '../agent'

export const AGENT_PROMPT_FILE = 'koloft-prompt.md'

// CC§13
export function claudePluginFiles(pkg: SkillPackage): Record<string, string> {
  const files: Record<string, string> = {
    '.claude-plugin/plugin.json': JSON.stringify({ name: pkg.name, description: pkg.description })
  }
  if (pkg.koloftPromptFor) files[AGENT_PROMPT_FILE] = `${pkg.koloftPromptFor(agent.id)}\n`
  return files
}
