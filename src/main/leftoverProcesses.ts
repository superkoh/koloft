import type { LeftoverProcess } from '@shared/types'
import { makeExec, type Exec } from './taskProcs'
import type { ProcessTable } from './processTable'
import { ADOPTED_BY_LAUNCHD, orphansByLaunchd } from './leftovers'
import { AGENT_IDS, agentManifest } from '@core/agent/registry'
import { keyOfLocalSession } from '@shared/sessionBackend'

const SCAN_DEADLINE_MS = 5000
const defaultExec = makeExec(SCAN_DEADLINE_MS)

const idIn = (commandWithEnv: string, name: string): string | undefined =>
  commandWithEnv.match(new RegExp(`(?:^|\\s)${name}=([0-9a-f-]{36})(?=\\s|$)`, 'm'))?.[1]

function sessionsNamedIn(commandWithEnv: string): string[] {
  return AGENT_IDS.flatMap((agent) => {
    const id = idIn(commandWithEnv, agentManifest(agent).envNameOfItsSessionIdInCommandsItRuns)
    return id ? [keyOfLocalSession(agent, id)] : []
  })
}

// CC§9 CODEX§10 AGY§25 PLATFORM§3
export async function scanLeftovers(
  table: ProcessTable | null,
  run: Exec = defaultExec
): Promise<Record<string, LeftoverProcess[]>> {
  const commandOf = orphansByLaunchd(table)
  const out: Record<string, LeftoverProcess[]> = {}
  if (!commandOf.size) return out
  const withEnv = await run('ps', [
    'eww',
    '-o',
    'pid=,command=',
    '-p',
    [...commandOf.keys()].join(',')
  ])
  const envOf = new Map<number, string>()
  let current = 0
  for (const line of withEnv.split('\n')) {
    const m = line.match(/^\s*(\d+)\s/)
    if (m && commandOf.has(Number(m[1]))) current = Number(m[1])
    if (current) envOf.set(current, (envOf.get(current) ?? '') + ' ' + line)
  }
  for (const [pid, env] of envOf)
    for (const sid of sessionsNamedIn(env))
      (out[sid] ??= []).push({ pid, command: commandOf.get(pid) ?? '' })
  return out
}

export async function stopLeftover(
  sessionId: string,
  pid: number,
  run: Exec = defaultExec,
  kill: (pid: number) => void = (p) => process.kill(p, 'SIGTERM')
): Promise<boolean> {
  const m = (await run('ps', ['eww', '-o', 'ppid=,command=', '-p', String(pid)])).match(
    /^\s*(\d+)\s+([\s\S]*)$/
  )
  if (!m || Number(m[1]) !== ADOPTED_BY_LAUNCHD || !sessionsNamedIn(m[2]).includes(sessionId))
    return false
  try {
    kill(pid)
    return true
  } catch {
    return false
  }
}
