import { ClaudeProgram } from '../../../src/agents/claude/main/claudeProgram'
import { NO_VERSION_LIST } from './noVersionList'

export const claudeProgramWithNoVersionList = (userData: string): ClaudeProgram =>
  new ClaudeProgram({ userData, list: NO_VERSION_LIST, say: () => {} })
