import type { AgentHeartbeat } from '@core/agent/agentsMain'

export function sessionNamesHeartbeat(line: string, listNames: string): AgentHeartbeat {
  return {
    shell: `echo "${line}$(${listNames} 2>/dev/null | LC_ALL=C sort | cksum)"`,
    shellAfterTheShellTabs: '',
    linesStartWith: [line]
  }
}

interface RelistWhenNamesChange {
  heartbeat: AgentHeartbeat
  settleMs: number
  relist(host: string, firstAnswer: boolean): Promise<boolean>
}

export function relistWhenSessionNamesChange(
  watch: RelistWhenNamesChange
): (host: string, said: readonly string[] | null) => void {
  const [line] = watch.heartbeat.linesStartWith
  const listedWith = new Map<string, string>()
  const settling = new Map<string, ReturnType<typeof setTimeout>>()
  return (host, said) => {
    const sum = said?.find((l) => l.startsWith(line))?.slice(line.length)
    if (sum === undefined || listedWith.get(host) === sum) return
    const firstAnswer = !listedWith.has(host)
    listedWith.set(host, sum)
    clearTimeout(settling.get(host))
    settling.set(
      host,
      setTimeout(() => {
        settling.delete(host)
        void watch
          .relist(host, firstAnswer)
          .catch(() => false)
          .then((listed) => {
            if (!listed && listedWith.get(host) === sum) listedWith.delete(host)
          })
      }, watch.settleMs)
    )
  }
}
