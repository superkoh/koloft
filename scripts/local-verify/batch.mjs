import { CI_CHECKS } from '../dev-checks.mjs'
import { exec, git } from './exec.mjs'
import { verify, formatVerify } from './verify.mjs'
import { stamp, stampDescription } from './stamp.mjs'
import { appendLedger, readLedger, LEDGER_KIND } from './ledger.mjs'
import { e2eRecordHolds, runE2eSpecs } from './e2e.mjs'
import { OUTCOME, dropHanded, readHanded, recordResult, writeHanded } from './queue.mjs'

export const SKIP_CI = '[skip ci]'
const FAILURE_LINES_IN_A_COMMENT = 60
const HEARTBEAT_MS = 60_000

class Halt extends Error {
  constructor(cause) {
    super(cause.message)
    this.cause = cause
  }
}

export function openBatches(ledger) {
  const ended = new Set(ledger.filter((e) => e.kind === LEDGER_KIND.batchEnd).map((e) => e.batch))
  return ledger.filter((e) => e.kind === LEDGER_KIND.batchStart && !ended.has(e.batch))
}

export function pickE2eSpecs(prs) {
  const recordedBy = new Map()
  for (const p of prs)
    for (const s of new Set(p.e2e.specs)) recordedBy.set(s, (recordedBy.get(s) ?? 0) + 1)
  const specs = new Set([...recordedBy].filter(([, n]) => n >= 2).map(([s]) => s))
  for (const p of prs) if (p.e2e.mustRun) for (const s of p.e2e.specs) specs.add(s)
  return [...specs].sort()
}

function failureText(result) {
  const lines = result.steps
    .filter((s) => s.ran && !s.ok)
    .flatMap((s) => [`${s.name}:`, ...s.failure.split('\n').map((l) => `    ${l}`)])
  if (lines.length === 0) lines.push(...result.steps.filter((s) => !s.ok).map((s) => s.failure))
  const shown = lines.slice(0, FAILURE_LINES_IN_A_COMMENT)
  if (lines.length > shown.length) shown.push(`… ${lines.length - shown.length} more lines`)
  return shown.join('\n')
}

async function withHeartbeat(log, what, work) {
  const started = Date.now()
  const timer = setInterval(
    () => log(`  still ${what} (${Math.round((Date.now() - started) / 1000)} s)`),
    HEARTBEAT_MS
  )
  try {
    return await work()
  } finally {
    clearInterval(timer)
  }
}

export function makeBatch({
  dir,
  base,
  label,
  folder,
  github,
  run = exec,
  verifyDir = (d) => verify(d, { run }),
  runE2e = (d, specs) => runE2eSpecs(d, specs, { run }),
  ensureDeps = async () => {},
  log = console.log,
  now = () => new Date()
}) {
  const baseRef = `refs/remotes/origin/${base}`
  const ledger = (entry) => appendLedger(entry, { cwd: dir, run, now })
  const g = (args) => git(run, dir, args)
  let batchId = null
  const resolved = new Map()

  async function fetchBase() {
    await g(['fetch', '--quiet', 'origin', `+refs/heads/${base}:${baseRef}`])
    return g(['rev-parse', baseRef])
  }

  async function checkOut(commit) {
    await g(['checkout', '--quiet', '--force', '--detach', commit])
    await g(['clean', '-fdq'])
  }

  async function verifyHere(what) {
    return withHeartbeat(log, what, async () => {
      await ensureDeps(dir)
      return verifyDir(dir)
    })
  }

  function settle(p, outcome, why = null) {
    resolved.set(p.number, outcome)
    recordResult(folder, { pr: p.number, outcome, why, batch: batchId }, now())
    if (outcome === OUTCOME.merged || outcome === OUTCOME.rejected) dropHanded(folder, p.number)
  }

  async function reject(p, why) {
    log(`✗ #${p.number} goes back: ${why.split('\n')[0]}`)
    settle(p, OUTCOME.rejected, why)
    try {
      await github.removeLabel(p.number, label)
      await github.comment(
        p.number,
        [
          `local-verify did not merge this PR and took it out of the \`${label}\` queue:`,
          '',
          '```',
          why,
          '```',
          '',
          `Fix it, then hand it in again with \`node scripts/local-verify.mjs --merge ${p.number}\`.`
        ].join('\n')
      )
    } catch (error) {
      log(`  (could not tell #${p.number} on GitHub: ${error.message})`)
    }
  }

  async function recoverOpenBatches() {
    let broken = null
    for (const open of openBatches(await readLedger({ cwd: dir, run }))) {
      log(
        `A batch started at ${open.at} (${open.batch}) never finished. Verifying ${base} as it stands now, before anything else:`
      )
      const head = await fetchBase()
      await checkOut(head)
      const result = await verifyHere(`verifying ${base} after the unfinished batch`)
      log(formatVerify(result))
      if (!result.ok) {
        log(`!!! ${base} at ${head} FAILS local-verify after an unfinished batch.`)
        broken = `${base} at ${head} fails local-verify after a batch that never finished; fix ${base} first.`
      }
      await ledger({
        kind: LEDGER_KIND.batchEnd,
        batch: open.batch,
        outcome: 'interrupted',
        found: batchId,
        baseVerified: { head, ok: result.ok }
      })
    }
    return broken
  }

  async function fetchPrs(prs) {
    const fetched = []
    for (const p of prs) {
      const ref = `refs/local-verify/pr/${p.number}`
      const r = await run(
        'git',
        ['fetch', '--quiet', 'origin', `+refs/heads/${p.headRefName}:${ref}`],
        { cwd: dir }
      )
      if (r.status === 0) fetched.push({ ...p, head: await g(['rev-parse', ref]) })
      else await reject(p, `Its branch ${p.headRefName} could not be fetched: ${r.stderr.trim()}`)
    }
    return fetched
  }

  async function e2eOf(p) {
    const handed = readHanded(folder, p.number)
    if (handed?.head === p.head)
      return handed.specs
        ? { specs: handed.specs, mustRun: true, handed: true }
        : { specs: [], mustRun: false, reason: handed.reason }
    const record = await github.e2eRecord(p.number)
    let verdict
    try {
      verdict = await e2eRecordHolds({ record, head: p.head, baseRef, cwd: dir, run })
    } catch (error) {
      verdict = { holds: false, why: error.message }
    }
    if (verdict.holds) return { specs: record.specs ?? [], mustRun: false, reason: record.reason }
    if (record?.specs) return { specs: record.specs, mustRun: true }
    return {
      reject: `No e2e record counts for its head ${p.head} (${verdict.why}). Hand it in again with --merge ${p.number} --e2e <spec…>, or --no-e2e "<why>".`
    }
  }

  async function stitch(prs, baseHead) {
    await checkOut(baseHead)
    const steps = []
    for (const p of prs) {
      const r = await run(
        'git',
        ['merge', '--no-ff', '--no-edit', '-m', `local-verify: #${p.number}`, p.head],
        {
          cwd: dir
        }
      )
      if (r.status === 0) {
        steps.push({ ...p, tip: await g(['rev-parse', 'HEAD']) })
        continue
      }
      await run('git', ['merge', '--abort'], { cwd: dir })
      await reject(
        p,
        `It does not merge cleanly onto ${base} with the PRs ahead of it in this batch (${steps.map((s) => `#${s.number}`).join(', ') || 'none'}). Bring ${base} into the branch and resolve the conflict.`
      )
    }
    return steps
  }

  async function verifyBatch(steps) {
    const names = steps.map((s) => `#${s.number}`).join(' ')
    log(`Verifying ${names} on ${base} …`)
    let result = await verifyHere(`verifying ${names}`)
    if (result.ok && result.head !== steps.at(-1).tip)
      result = {
        ...result,
        ok: false,
        steps: [
          ...result.steps,
          {
            name: 'checkout',
            ran: true,
            ok: false,
            failure: `verified ${result.head}, not the batch ${steps.at(-1).tip}`
          }
        ]
      }
    const specs = pickE2eSpecs(steps)
    if (result.ok && specs.length > 0) {
      log(`Running e2e: ${specs.join(' ')}`)
      const e2e = await withHeartbeat(log, 'running e2e', () => runE2e(dir, specs))
      result = {
        ...result,
        ok: !e2e.why,
        steps: [...result.steps, { name: 'e2e', ran: true, ok: !e2e.why, failure: e2e.why }]
      }
    }
    log(formatVerify(result))
    return { result, specs }
  }

  // ADR-0056
  async function land(steps, baseHead, verified, specs) {
    let expected = baseHead
    for (const [i, s] of steps.entries()) {
      try {
        const commit = await g([
          'commit-tree',
          `${s.tip}^{tree}`,
          '-p',
          s.head,
          '-p',
          expected,
          '-m',
          `Merge ${base} into #${s.number} for local-verify ${SKIP_CI}`
        ])
        await g(['push', '--quiet', 'origin', `${commit}:refs/heads/${s.headRefName}`])
        const handed = readHanded(folder, s.number)
        if (handed) writeHanded(folder, { ...handed, pr: s.number, head: commit })
        await stamp({
          sha: commit,
          verified,
          batchBase: baseHead,
          description: stampDescription({
            batch: i + 1,
            batches: steps.length,
            base: baseHead,
            checks: CI_CHECKS.length,
            e2e: specs.length > 0 ? `${specs.length} specs` : 'none'
          }),
          cwd: dir,
          run
        })
        await ledger({
          kind: LEDGER_KIND.stamp,
          batch: batchId,
          pr: s.number,
          sha: commit,
          base: expected,
          verified: verified.head,
          checks: CI_CHECKS.map((c) => c.script),
          unit: 'all',
          e2e:
            s.e2e.reason !== undefined
              ? { reason: s.e2e.reason }
              : { specs: s.e2e.specs, ranInBatch: specs }
        })
        expected = await github.merge(s.number, commit)
        settle(s, OUTCOME.merged)
        log(`✓ #${s.number} merged as ${expected}`)
        await github.removeLabel(s.number, label).catch(() => {})
        await g(['fetch', '--quiet', 'origin', expected])
      } catch (error) {
        throw new Halt(new Error(`#${s.number}: ${error.message}`))
      }
    }
    const tip = await fetchBase()
    const [tipTree, verifiedTree] = await Promise.all([
      g(['rev-parse', `${tip}^{tree}`]),
      g(['rev-parse', `${steps.at(-1).tip}^{tree}`])
    ])
    if (tipTree !== verifiedTree)
      throw new Halt(
        new Error(
          `${base} at ${tip} does not hold the files that were verified (${steps.at(-1).tip}); expected ${base} to be ${expected}`
        )
      )
    return expected
  }

  async function attempt(prs, baseHead) {
    const steps = await stitch(prs, baseHead)
    if (steps.length === 0) return baseHead
    const { result, specs } = await verifyBatch(steps)
    if (result.ok) return land(steps, baseHead, result, specs)
    if (steps.length === 1) {
      await reject(
        steps[0],
        `local-verify failed on it, merged onto ${base} ${baseHead}:\n${failureText(result)}`
      )
      return baseHead
    }
    const half = Math.ceil(steps.length / 2)
    log(
      `The batch failed; splitting it: ${steps
        .slice(0, half)
        .map((s) => `#${s.number}`)
        .join(' ')} first.`
    )
    const after = await attempt(steps.slice(0, half), baseHead)
    return attempt(steps.slice(half), after)
  }

  async function haltReport(error, prs) {
    log(`!!! The batch stopped half way: ${error.message}`)
    const head = await fetchBase()
    await checkOut(head)
    const result = await verifyHere(`verifying ${base} after the stop`)
    log(formatVerify(result))
    const merged = prs.filter((p) => resolved.get(p.number) === OUTCOME.merged).map((p) => p.number)
    const left = prs.filter((p) => !resolved.has(p.number))
    for (const p of left) settle(p, OUTCOME.left, error.message)
    log(
      `Merged: ${merged.map((n) => `#${n}`).join(' ') || 'none'}. Not merged, still queued: ${left.map((p) => `#${p.number}`).join(' ') || 'none'}.`
    )
    if (!result.ok) log(`!!! ${base} at ${head} FAILS local-verify.`)
    return { merged, left: left.map((p) => p.number), baseVerified: { head, ok: result.ok } }
  }

  return async function runBatch({ id }) {
    batchId = id
    const broken = await recoverOpenBatches()
    const queued = await github.queued({ label, base })
    if (queued.length === 0) {
      log(`Nothing is queued with ${label} for ${base}.`)
      return { ok: !broken, merged: [] }
    }
    const ci = broken ? null : await github.lastFinishedCi(base)
    if (broken || ci?.conclusion === 'failure') {
      const why =
        broken ?? `The last finished CI run on ${base} failed (${ci.url}); fix ${base} first.`
      log(`!!! ${why}`)
      for (const p of queued) settle(p, OUTCOME.stopped, why)
      return { ok: false, why }
    }
    const baseHead = await fetchBase()
    await ledger({
      kind: LEDGER_KIND.batchStart,
      batch: id,
      pid: process.pid,
      base: baseHead,
      prs: queued.map((p) => p.number)
    })
    log(`Batch ${id}: ${queued.map((p) => `#${p.number}`).join(' ')} onto ${base} ${baseHead}`)
    const ready = []
    let outcome = 'done'
    let halted = null
    try {
      for (const p of queued.filter((q) => q.isCrossRepository))
        await reject(p, 'It comes from a fork, whose branch the merger cannot push to.')
      for (const p of await fetchPrs(queued.filter((q) => !q.isCrossRepository))) {
        const e2e = await e2eOf(p)
        if (e2e.reject) await reject(p, e2e.reject)
        else ready.push({ ...p, e2e })
      }
      await attempt(ready, baseHead)
    } catch (error) {
      if (error instanceof Halt) {
        outcome = 'halted'
        halted = await haltReport(error.cause, ready)
      } else {
        outcome = 'crashed'
        log(`!!! The batch broke off before merging anything more: ${error.stack ?? error}`)
        for (const p of queued.filter((q) => !resolved.has(q.number)))
          settle(p, OUTCOME.stopped, `the merger broke off: ${error.message}`)
        halted = { error: error.message }
      }
    }
    const merged = queued
      .filter((p) => resolved.get(p.number) === OUTCOME.merged)
      .map((p) => p.number)
    const rejected = queued
      .filter((p) => resolved.get(p.number) === OUTCOME.rejected)
      .map((p) => p.number)
    await ledger({ kind: LEDGER_KIND.batchEnd, batch: id, outcome, merged, rejected, ...halted })
    return { ok: outcome === 'done', merged, rejected, halted }
  }
}
