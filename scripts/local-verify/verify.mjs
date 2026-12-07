import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CI_CHECKS, runNpmScript } from '../dev-checks.mjs'

export const UNIT_SCRIPT = 'test:unit'
const CHECK_TIMEOUT_MS = 10 * 60_000
const UNIT_TIMEOUT_MS = 30 * 60_000
const OUTPUT_TAIL_LINES = 40
const NOT_RUN_AFTER_A_FAILED_CHECK = 'not run: a check failed'

function tail(text) {
  return (text ?? '').trim().split('\n').slice(-OUTPUT_TAIL_LINES).join('\n')
}

function whyFailed(r, timeoutMs) {
  if (r.error) return `could not start (${r.error.message})`
  if (r.signal) return `did not finish in ${timeoutMs / 1000} s`
  return `exit ${r.status}\n${tail(r.output)}`
}

function failedUnitTests(reportFile, dir) {
  let report
  try {
    report = JSON.parse(fs.readFileSync(reportFile, 'utf8'))
  } catch {
    return null
  }
  const lines = []
  for (const file of report.testResults ?? []) {
    const name = path.relative(dir, file.name)
    const failed = (file.assertionResults ?? []).filter((a) => a.status === 'failed')
    for (const a of failed) lines.push(`${name} › ${a.fullName}`)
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

export async function verify(dir, { runScript = runNpmScript, now = Date.now } = {}) {
  const started = now()
  if (!fs.existsSync(path.join(dir, 'node_modules')))
    return {
      ok: false,
      ms: 0,
      steps: [{ name: 'node_modules', ran: true, ok: false, ms: 0, failure: `${dir} has none` }]
    }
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
  return { ok: steps.every((s) => s.ok), ms: now() - started, steps }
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
