import type { AgentMachinePackage } from '@core/agent/agentsMain'
import { agent } from '../agent'
import { utilTerminalGuard } from '../../../main/utilTerminalGuard'
import { SESSION_BIN_DIR, STATUS_LINE_DIR, UTIL_BIN_DIR } from '../../../main/remote/paths'
import { remoteWrapperScript } from '../../../main/statusline'
import { HOOK_SCRIPT } from './claudeHooks'
import { MACHINE_CLAUDE } from './advisorOnFable'
import { CLAUDE_UTIL_TERMINAL_REFUSAL } from './claudeShim'
import { ENSURE_CLAUDE_MINIMUM_FN } from './claudeMinimum'
import { CLAUDE_STILL_UPDATING_FN } from './savedKeyToGateway'
import { claudeCopyOnAMachine } from './claudeCopyOnAMachine'

export const CLAUDE_HOOK_FILE = 'hook.sh'
export const CLAUDE_STATUS_LINE_FILE = `${STATUS_LINE_DIR}run.sh`

const CLAUDE_INSTALLER_URL = 'https://claude.ai/install.sh'

const copy =
  claudeCopyOnAMachine(`  while ! have ${agent.command} && claude_still_updating; do sleep 1; done
  have ${agent.command} || official_install ${agent.command} ${CLAUDE_INSTALLER_URL}
  ensure_claude_minimum ${agent.command} || exit 4`)

export const claudeMachinePackage: AgentMachinePackage = {
  filesForTheMachinePackage: () => ({
    [CLAUDE_HOOK_FILE]: HOOK_SCRIPT,
    [`${UTIL_BIN_DIR}${agent.command}`]: utilTerminalGuard(
      agent.command,
      CLAUDE_UTIL_TERMINAL_REFUSAL
    ),
    [`${SESSION_BIN_DIR}${agent.command}`]: MACHINE_CLAUDE,
    [CLAUDE_STATUS_LINE_FILE]: remoteWrapperScript()
  }),
  ensureOnTheMachine: {
    word: undefined,
    command: agent.command,
    functions: `${CLAUDE_STILL_UPDATING_FN}
${ENSURE_CLAUDE_MINIMUM_FN}
${copy.functions}`,
    install: copy.install,
    whichNodeWillDo: ''
  }
}
