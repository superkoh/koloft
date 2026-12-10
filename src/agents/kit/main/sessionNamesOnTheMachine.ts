import type { AgentHeartbeat } from '@core/agent/agentsMain'

const SHELL_THAT_ASKS_NOTHING = ':'

export function sessionNamesHeartbeat(line: string, listNames: string): AgentHeartbeat {
  return {
    shell: `echo "${line}$(${listNames} 2>/dev/null | LC_ALL=C sort | cksum)"`,
    shellAfterTheShellTabs: SHELL_THAT_ASKS_NOTHING,
    linesStartWith: [line]
  }
}

export interface RelistWhenNamesChange {
  heartbeat: AgentHeartbeat
  settleMs: number
  relistsOnItsFirstAnswer: boolean
  relist(host: string): void
}

export function relistWhenSessionNamesChange(
  watch: RelistWhenNamesChange
): (host: string, said: readonly string[] | null) => void {
  const [line] = watch.heartbeat.linesStartWith
  const seen = new Map<string, string>()
  return (host, said) => {
    const sum = said?.find((l) => l.startsWith(line))?.slice(line.length)
    if (sum === undefined) return
    const was = seen.get(host)
    seen.set(host, sum)
    if (was === sum || (was === undefined && !watch.relistsOnItsFirstAnswer)) return
    setTimeout(() => watch.relist(host), watch.settleMs)
  }
}
