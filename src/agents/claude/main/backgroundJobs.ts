import { execFile } from 'child_process'
import type { Machine } from '../../../main/host/machine'
import { ownCopyOfAnyVersionOnPath } from '../../../main/remote/ownCopy'
import { agent } from '../agent'

const STOPS_WITHIN_MS = 15_000

export const COULD_NOT_STOP_IT = 'Koloft could not stop this session.'

// CC§5
export const stopJobHere = (
  claude: string,
  jobId: string,
  env: NodeJS.ProcessEnv
): Promise<boolean> =>
  new Promise((resolve) => {
    execFile(claude, ['stop', jobId], { env, timeout: STOPS_WITHIN_MS }, (error) => resolve(!error))
  })

export async function stopJobOnMachine(machine: Machine, jobId: string): Promise<boolean> {
  const stopped = await machine
    .sh(
      `[ -n "$1" ] && PATH="$PATH:$1"; ${ownCopyOfAnyVersionOnPath(agent.command)}; claude stop "$2"`,
      [await machine.loginPath(), jobId],
      { timeoutMs: STOPS_WITHIN_MS }
    )
    .catch(() => undefined)
  return stopped?.code === 0
}
