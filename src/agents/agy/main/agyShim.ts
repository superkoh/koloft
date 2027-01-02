import type { AgentTools } from '@core/agent/agentsMain'
import { agent } from '../agent'
import {
  utilTerminalAccountPick,
  utilTerminalRefusesInteractive,
  type ToolTerminalAccount
} from '@agents/kit/main/toolTerminalShim'
import { utilTerminalGuard } from '../../../main/utilTerminalGuard'
import { AGY_ENV_THAT_SIGNS_IN_AS_ANOTHER_ACCOUNT, AGY_KEY_ENV, agyAccountEnv } from './agyAccounts'

// AGY§1
const AGY_FLAGS_FOLLOWED_BY_A_VALUE = [
  '--add-dir',
  '--agent',
  '--conversation',
  '-r',
  '--resume',
  '--effort',
  '--hub-port',
  '-i',
  '--prompt-interactive',
  '--input-format',
  '--json-schema',
  '--log-file',
  '--mode',
  '--model',
  '--output-format',
  '--print-timeout',
  '--project',
  '--settings'
].join('|')

// AGY§1
const AGY_SUBCOMMANDS_WITHOUT_A_TUI = [
  'acp',
  'agent',
  'agents',
  'changelog',
  'conversations',
  'help',
  'install',
  'login',
  'logout',
  'mcp',
  'mic-serve',
  'models',
  'plugin',
  'plugins',
  'remote-control',
  'server',
  'update',
  'usage'
].join('|')

const exportsOf = (env: Record<string, string>): string =>
  `export ${Object.entries(env)
    .map(([k, v]) => `${k}="${v}"`)
    .join(' ')}`

const AGY_PRINT_OR_ACP = `valflag=0
  for a in "$@"; do
    if [ "$valflag" = "1" ]; then valflag=0; continue; fi
    case "$a" in
      -p|--print|--prompt) pick=1; break ;;
      ${AGY_FLAGS_FOLLOWED_BY_A_VALUE}) valflag=1 ;;
      acp) pick=1 ;;
      --login) pick=0 ;;
      ${AGY_SUBCOMMANDS_WITHOUT_A_TUI}) break ;;
    esac
  done`

export const AGY_UTIL_TERMINAL_REFUSAL = utilTerminalRefusesInteractive(
  'Antigravity',
  AGY_FLAGS_FOLLOWED_BY_A_VALUE,
  AGY_SUBCOMMANDS_WITHOUT_A_TUI,
  'agy -p · --help · login · mcp',
  '-h|--help|--version|-p|--print|--prompt'
)

// AGY§6 AGY§7
const AGY_UTIL_TERMINAL_ACCOUNT: ToolTerminalAccount = {
  reachesTheModel: AGY_PRINT_OR_ACP,
  useIt: `unset ${AGY_ENV_THAT_SIGNS_IN_AS_ANOTHER_ACCOUNT.join(' ')}
    ${exportsOf(agyAccountEnv())}
    if [ "$(pick_field kind)" = "apikey" ]; then
      [ -n "$ptok" ] ||
        refuse "Koloft could not open the key of $pacct. Try again, or add it again in Settings ▸ Accounts."
      export ${AGY_KEY_ENV}="$ptok"
      ptok=""
    fi
    set -- "--gemini_dir=$phome" "$@"`
}

export const agyTools: AgentTools = {
  shimScript: () =>
    utilTerminalGuard(
      agent.command,
      AGY_UTIL_TERMINAL_REFUSAL,
      utilTerminalAccountPick('agy', AGY_UTIL_TERMINAL_ACCOUNT)
    ),
  filesBesideTheSkills: () => ({})
}
