import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CI_CHECKS, runNpmScript } from '../dev-checks.mjs'
import { depsState, failureNote, worktreeOf } from '../worktree-deps-state.mjs'
import { exec, git, isClean } from './exec.mjs'

export const UNIT_SCRIPT = 'test:unit'
export const UNIT_RAN_IN_FULL = 'all'
const CHECK_TIMEOUT_MS = 10 * 60_000
const UNIT_TIMEOUT_MS = 30 * 60_000
const OUTPUT_TAIL_LINES = 40
const FAILED_TESTS_SHOWN_WITH_THEIR_ERROR = 3
const ERROR_LINES_PER_TEST = 3
const ERROR_LINE_CHARS = 300
const NOT_RUN_AFTER_A_FAILED_CHECK = 'not run: a check failed'

function tail(text) {
  return (text ?? '').trim().split('\n').slice(-OUTPUT_TAIL_LINES).join('\n')
}

function whyFailed(r, timeoutMs) {
  if (r.error) return `could not start (${r.error.message})`
  if (r.signal) return `did not finish in ${timeoutMs / 1000} s`
  return `exit ${r.status}\n${tail(r.output)}`
}

function withoutLocalFolders(line, dir) {
  return line
    .replaceAll(`${dir}${path.sep}`, `.${path.sep}`)
    .replaceAll(os.homedir(), '~')
    .replaceAll(fs.realpathSync(os.tmpdir()), '$TMPDIR')
    .replaceAll(os.tmpdir(), '$TMPDIR')
}

function errorLines(message, dir) {
  const all = (message ?? '').split('\n')
  const stackStarts = all.findIndex((l) => /^\s+at /.test(l))
  return all
    .slice(0, stackStarts === -1 ? all.length : stackStarts)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, ERROR_LINES_PER_TEST)
    .map((l) => withoutLocalFolders(l, dir))
    .map((l) => `  ${l.length > ERROR_LINE_CHARS ? `${l.slice(0, ERROR_LINE_CHARS)}…` : l}`)
}

function failedUnitTests(reportFile, dir) {
  let report
  try {
    report = JSON.parse(fs.readFileSync(reportFile, 'utf8'))
  } catch {
    return null
  }
  const lines = []
  let withTheirError = 0
  for (const file of report.testResults ?? []) {
    const name = path.relative(dir, file.name)
    const failed = (file.assertionResults ?? []).filter((a) => a.status === 'failed')
    for (const a of failed) {
      lines.push(`${name} › ${a.fullName}`)
      const error = errorLines(a.failureMessages?.[0], dir)
      if (error.length > 0 && withTheirError++ < FAILED_TESTS_SHOWN_WITH_THEIR_ERROR)
        lines.push(...error)
    }
    if (failed.length === 0 && file.status === 'failed')
      lines.push(`${name}: ${(file.message ?? '').trim().split('\n')[0]}`)
  }
  return lines.length > 0 ? lines.join('\n') : null
}

async function timed(name, now, work) {
  const started = now()
  const outcome = await work()
  return { name, ran: true, ms: now() - started, ...outcome }
}

export async function whyNotReady(dir, { run = exec } = {}) {
  if (!(await isClean(run, dir)))
    return `${dir} has uncommitted changes, so no commit holds what would be tested`
  const worktree = worktreeOf(dir)
  const deps = depsState(worktree)
  if (deps === 'installing') return `${dir} is still installing its node_modules`
  if (deps === 'failed') return failureNote(worktree)
  if (!fs.existsSync(path.join(dir, 'node_modules'))) return `${dir} has no node_modules`
  return null
}

export function checksRanInFull() {
  return { checks: CI_CHECKS.map((c) => c.script), unit: UNIT_RAN_IN_FULL }
}

export function notReady(head, failure) {
  return {
    ok: false,
    head,
    ms: 0,
    steps: [{ name: 'checkout', ran: true, ok: false, ms: 0, failure }]
  }
}

export async function verify(dir, { runScript = runNpmScript, run = exec, now = Date.now } = {}) {
  const started = now()
  const head = await git(run, dir, ['rev-parse', 'HEAD'])
  const why = await whyNotReady(dir, { run })
  if (why) return notReady(head, why)
  const steps = await runSteps(dir, runScript, now)
  if ((await git(run, dir, ['rev-parse', 'HEAD'])) !== head || (await whyNotReady(dir, { run })))
    return notReady(head, `${dir} changed while it was being verified`)
  return { ok: steps.every((s) => s.ok), head, ms: now() - started, steps }
}

async function runSteps(dir, runScript, now) {
  const checks = await Promise.all(
    CI_CHECKS.map((c) =>
      timed(c.script, now, async () => {
        const r = await runScript(c.script, dir, CHECK_TIMEOUT_MS)
        return r.status === 0
          ? { ok: true }
          : { ok: false, failure: whyFailed(r, CHECK_TIMEOUT_MS) }
      })
    )
  )
  const steps = [...checks]
  if (checks.every((s) => s.ok)) {
    const reportFile = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), 'local-verify-unit-')),
      'report.json'
    )
    steps.push(
      await timed(UNIT_SCRIPT, now, async () => {
        const r = await runScript(UNIT_SCRIPT, dir, UNIT_TIMEOUT_MS, [
          '--',
          '--reporter=default',
          '--reporter=json',
          `--outputFile=${reportFile}`
        ])
        if (r.status === 0) return { ok: true }
        return {
          ok: false,
          failure: failedUnitTests(reportFile, dir) ?? whyFailed(r, UNIT_TIMEOUT_MS)
        }
      })
    )
    fs.rmSync(path.dirname(reportFile), { recursive: true, force: true })
  } else {
    steps.push({
      name: UNIT_SCRIPT,
      ran: false,
      ok: false,
      ms: 0,
      failure: NOT_RUN_AFTER_A_FAILED_CHECK
    })
  }
  return steps
}

function seconds(ms) {
  return `${(ms / 1000).toFixed(1)} s`
}

export function formatVerify(result) {
  const lines = result.steps.map((s) => {
    const mark = !s.ran ? '-' : s.ok ? '✓' : '✗'
    const head = `${mark} ${s.name}${s.ran ? `  ${seconds(s.ms)}` : ''}`
    if (s.ok) return head
    return `${head}\n${s.failure
      .split('\n')
      .map((l) => `    ${l}`)
      .join('\n')}`
  })
  lines.push(`local-verify: ${result.ok ? 'passed' : 'failed'} in ${seconds(result.ms)}`)
  return lines.join('\n')
}
