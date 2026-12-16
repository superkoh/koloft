import { execFile } from 'node:child_process'
import os from 'node:os'
import type { AssistRowId, BackendId, ModelOnAccounts } from '@shared/types'
import { assistBackendsFor, assistLaunchOn, type AssistLaunch } from '@shared/assistPicks'
import { EVERY_ACCOUNT_TAKES, type Assist, type ModelAndEffort } from '@core/assistModels'
import { takenEffort } from '@shared/cronModels'
import type { ModelFound } from '@shared/modelCheck'
import { envMs } from '@core/agent/sessionRuntime'
import { agentManifest } from '@core/agent/registry'
import type { AgentOneShot, OneShotTarget } from '@core/agent/agentsMain'
import { oneShotsEnded, untilKoloftQuits } from './oneShotsAtQuit'

const ASSIST_TIMEOUT_MS = envMs('KOLOFT_ASSIST_TIMEOUT_MS', 15_000)
export const ASSIST_ANSWERS_WITHIN_MS = 2 * ASSIST_TIMEOUT_MS

export interface AssistDeps {
  picks(): Parameters<typeof assistBackendsFor>[1]
  enabled(backend: BackendId): boolean
  modelFor(row: AssistRowId, backend: BackendId, launch: AssistLaunch): Promise<ModelFound | null>
  target(
    backend: BackendId,
    model: string | undefined,
    onAccounts: ModelOnAccounts
  ): Promise<OneShotTarget | null>
  oneShot(backend: BackendId): AgentOneShot | undefined
}

type OneRun = (signal: AbortSignal | undefined, timeoutMs: number) => Promise<string | null>

interface WhatItSaid {
  modelRefused: boolean
  modelAtCapacity: boolean
}

function runOnce(
  target: OneShotTarget,
  argv: string[],
  input: string,
  jobSignal: AbortSignal | undefined,
  timeoutMs: number,
  shot: AgentOneShot,
  said: WhatItSaid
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
            stderr.slice(-2000)
          )
        }
        if (err && !err.killed && typeof err.code === 'number')
          said.modelRefused ||= shot.saysItHasNoSuchModel.test(stdout + stderr)
        resolve(err || atCapacity ? null : stdout)
      }
    )
    child.stdout?.on('data', (chunk: string) => {
      soFar += chunk
      if (atCapacity || !shot.stdoutSaysItsModelIsAtCapacity.test(soFar)) return
      atCapacity = said.modelAtCapacity = true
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
  signal: AbortSignal | undefined
): Promise<string | null> {
  const both = new AbortController()
  const stopBoth = (): void => both.abort()
  signal?.addEventListener('abort', stopBoth, { once: true })
  let timer: NodeJS.Timeout | undefined
  try {
    const first = run(both.signal, ASSIST_ANSWERS_WITHIN_MS)
    const late = new Promise<typeof STILL_RUNNING>((resolve) => {
      timer = setTimeout(() => resolve(STILL_RUNNING), ASSIST_TIMEOUT_MS)
    })
    const early = await Promise.race([first, late])
    if (early !== STILL_RUNNING) return early
    const answered = (out: Promise<string | null>): Promise<string> =>
      out.then((text) => text ?? Promise.reject(new Error('no answer')))
    return await Promise.any([
      answered(first),
      answered(run(both.signal, ASSIST_TIMEOUT_MS))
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
    const picks = deps.picks()
    for (const backend of assistBackendsFor(job.row, picks)) {
      if (!deps.enabled(backend)) continue
      const shot = deps.oneShot(backend)
      if (!shot) continue
      if (oneShotsEnded()) return null
      const launch = assistLaunchOn(job.row, backend, picks)
      const askedForTheModelAt = Date.now()
      const runs = await deps.modelFor(job.row, backend, launch)
      if (!runs) return null
      const modelWaitMs = Date.now() - askedForTheModelAt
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
      const late = agentManifest(backend).flags.aOneShotRunSometimesAnswersLate
      const limitMs = late ? ASSIST_ANSWERS_WITHIN_MS : ASSIST_TIMEOUT_MS
      const started = Date.now() - modelWaitMs
      const spentMs = (): number => Date.now() - started
      const safe = EVERY_ACCOUNT_TAKES[backend]
      const said: WhatItSaid = { modelRefused: false, modelAtCapacity: false }
      const runWith =
        (with_: ModelAndEffort): OneRun =>
        (signal, timeoutMs) =>
          runOnce(
            target,
            [...(target.args ?? []), ...shot.argv(job, with_)],
            shot.stdin(job),
            signal,
            timeoutMs,
            shot,
            said
          )
      const theAccountHas: ModelAndEffort = {
        ...(target.model && { model: target.model }),
        ...(runs.pick.effort && { effort: runs.pick.effort })
      }
      const answered = async (): Promise<string | null> => {
        const first = await (late
          ? withASecondTryWhenLate(runWith(theAccountHas), job.signal)
          : runWith(theAccountHas)(job.signal, Math.max(1, ASSIST_TIMEOUT_MS - spentMs())))
        const leftMs = limitMs - spentMs()
        const tableModelRefused =
          said.modelRefused && launch.modelFromTheTable && launch.model !== safe.model
        const anotherModelMayBeFree = said.modelAtCapacity && theAccountHas.model !== safe.model
        const rerun = first === null && (tableModelRefused || anotherModelMayBeFree)
        if (!rerun || leftMs < WORTH_ANOTHER_RUN_MS || job.signal?.aborted) return first
        const effort = launch.effortFromTheTable
          ? safe.effort
          : takenEffort(backend, safe.model, launch.effort)
        return runWith({ ...safe, ...(effort && { effort }) })(job.signal, leftMs)
      }
      const out = await answered().finally(() => target.done())
      return out === null ? null : shot.answerFrom(out)
    }
    return null
  }
}
