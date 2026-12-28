import { execFile } from 'node:child_process'
import os from 'node:os'
import type { BackendId, ModelOnAccounts } from '@shared/types'
import { SESSION_BACKENDS } from '@shared/sessionBackend'
import { assistJobDefaults } from '@core/assistJobs'
import type { Assist, ModelAndEffort } from '@core/assistModels'
import type { ModelFound } from '@shared/modelCheck'
import { envMs } from '@core/agent/sessionRuntime'
import { agentManifest } from '@core/agent/registry'
import type { AgentOneShot, OneShotTarget } from '@core/agent/agentsMain'
import { oneShotsEnded, untilKoloftQuits } from './oneShotsAtQuit'

const ASSIST_TIMEOUT_MS = envMs('KOLOFT_ASSIST_TIMEOUT_MS', 15_000)
export const ASSIST_ANSWERS_WITHIN_MS = 2 * ASSIST_TIMEOUT_MS

export interface AssistDeps {
  enabled(backend: BackendId): boolean
  modelFor(backend: BackendId, table: ModelAndEffort): Promise<ModelFound | null>
  target(
    backend: BackendId,
    model: string | undefined,
    onAccounts: ModelOnAccounts
  ): Promise<OneShotTarget | null>
  oneShot(backend: BackendId): AgentOneShot | undefined
}

type OneRun = (signal: AbortSignal | undefined, timeoutMs: number) => Promise<string | null>

function runOnce(
  target: OneShotTarget,
  argv: string[],
  input: string,
  jobSignal: AbortSignal | undefined,
  timeoutMs: number,
  shot: AgentOneShot
): Promise<string | null> {
  if (oneShotsEnded()) return Promise.resolve(null)
  const signal = untilKoloftQuits(jobSignal)
  return new Promise((resolve) => {
    let soFar = ''
    let atCapacity = false
    const child = execFile(
      target.binary,
      argv,
      { env: target.env, cwd: os.tmpdir(), timeout: timeoutMs, signal },
      (err, stdout, stderr) => {
        if (err && !signal.aborted && !atCapacity) {
          console.error(
            '[koloft] Assist one-shot failed:',
            target.binary,
            err.code ?? err.signal,
            stderr.slice(-2000),
            stdout.slice(-2000)
          )
        }
        resolve(err || atCapacity ? null : stdout)
      }
    )
    child.stdout?.on('data', (chunk: string) => {
      soFar += chunk
      if (atCapacity || !shot.stdoutSaysItsModelIsAtCapacity.test(soFar)) return
      atCapacity = true
      console.warn('[koloft] Assist one-shot stopped, its model is at capacity:', target.binary)
      child.kill()
    })
    child.stdin?.on('error', () => {})
    child.stdin?.end(input)
  })
}

const STILL_RUNNING = Symbol('still running')

async function withASecondTryWhenLate(
  run: OneRun,
  signal: AbortSignal | undefined,
  limitMs: number
): Promise<string | null> {
  const both = new AbortController()
  const stopBoth = (): void => both.abort()
  signal?.addEventListener('abort', stopBoth, { once: true })
  let timer: NodeJS.Timeout | undefined
  try {
    const first = run(both.signal, limitMs)
    const late = new Promise<typeof STILL_RUNNING>((resolve) => {
      timer = setTimeout(() => resolve(STILL_RUNNING), ASSIST_TIMEOUT_MS)
    })
    const early = await Promise.race([first, late])
    if (early !== STILL_RUNNING) return early
    const answered = (out: Promise<string | null>): Promise<string> =>
      out.then((text) => text ?? Promise.reject(new Error('no answer')))
    return await Promise.any([
      answered(first),
      answered(run(both.signal, limitMs - ASSIST_TIMEOUT_MS))
    ]).catch(() => null)
  } finally {
    clearTimeout(timer)
    both.abort()
    signal?.removeEventListener('abort', stopBoth)
  }
}

const WORTH_ANOTHER_RUN_MS = 2_000

export function koloftAssist(deps: AssistDeps): Assist {
  return async (job) => {
    const ownLimitMs = job.eachAgentAnswersWithinMs
    const deadline = ownLimitMs ? Infinity : Date.now() + ASSIST_ANSWERS_WITHIN_MS
    for (const backend of SESSION_BACKENDS) {
      if (oneShotsEnded() || job.signal?.aborted) return null
      if (deadline - Date.now() < WORTH_ANOTHER_RUN_MS) return null
      if (!deps.enabled(backend)) continue
      const shot = deps.oneShot(backend)
      if (!shot) continue
      const runs = await deps.modelFor(backend, assistJobDefaults(job.row, backend))
      if (!runs) continue
      const target = await deps
        .target(backend, runs.pick.model, runs.onAccounts)
        .catch((err: unknown) => {
          console.error('[koloft] Assist could not make its one-shot target:', backend, err)
          return null
        })
      if (job.signal?.aborted) {
        target?.done()
        return null
      }
      if (!target) continue
      const theAccountHas: ModelAndEffort = {
        ...(target.model && { model: target.model }),
        ...(runs.pick.effort && { effort: runs.pick.effort })
      }
      const run: OneRun = (signal, timeoutMs) =>
        runOnce(
          target,
          [
            ...(target.args ?? []),
            ...shot.argv(job, theAccountHas),
            ...(job.noTools ? shot.argsThatTurnEveryToolOff : [])
          ],
          shot.stdin(job),
          signal,
          timeoutMs,
          shot
        )
      const leftMs = deadline - Date.now()
      if (leftMs < WORTH_ANOTHER_RUN_MS) {
        target.done()
        return null
      }
      const late =
        !ownLimitMs &&
        agentManifest(backend).flags.aOneShotRunSometimesAnswersLate &&
        leftMs >= ASSIST_TIMEOUT_MS + WORTH_ANOTHER_RUN_MS
      const out = await (
        late
          ? withASecondTryWhenLate(run, job.signal, leftMs)
          : run(job.signal, Math.min(ownLimitMs ?? ASSIST_TIMEOUT_MS, leftMs))
      ).finally(() => target.done())
      const answer = out === null ? null : shot.answerFrom(out)
      if (answer !== null) return answer
    }
    return null
  }
}
