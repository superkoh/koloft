import { CI_CHECKS } from '../dev-checks.mjs'
import { exec, git } from './exec.mjs'
import { verify, formatVerify, checksRanInFull, UNIT_RAN_IN_FULL } from './verify.mjs'
import { stamp, stampDescription } from './stamp.mjs'
import { appendLedger, readLedger, LEDGER_KIND } from './ledger.mjs'
import { e2eRecordHolds, recordCoversVerify, runE2eSpecs, specOfEntry } from './e2e.mjs'
import { isAlive } from '../worktree-deps-state.mjs'
import { OUTCOME, dropHanded, readHanded, recordResult, writeHanded } from './queue.mjs'

export const SKIP_CI = '[skip ci]'
const FAILURE_LINES_IN_A_COMMENT = 60
const HEARTBEAT_MS = 60_000
const LIVE_BATCH_POLL_MS = 5_000
const FILES_THAT_WRITE_THE_RECORD = [
  'scripts/local-verify.mjs',
  'scripts/local-verify/',
  'scripts/dev-checks.mjs',
  'scripts/worktree-deps-state.mjs'
]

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
    for (const s of new Set(p.e2e.specs.map(specOfEntry)))
      recordedBy.set(s, (recordedBy.get(s) ?? 0) + 1)
  const specs = new Set()
  for (const p of prs)
    for (const s of p.e2e.specs)
      if (p.e2e.mustRun || recordedBy.get(specOfEntry(s)) >= 2) specs.add(s)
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
  runE2e = (d, specs, own, mustRun) => runE2eSpecs(d, specs, { run, own, mustRun }),
  ensureDeps = async () => {},
  log = console.log,
  now = () => new Date(),
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
}) {
  const baseRef = `refs/remotes/origin/${base}`
  const ledger = (entry) => appendLedger(entry, { cwd: dir, run, now })
  const g = (args) => git(run, dir, args)
  let batchId = null
  let ciNote = null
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
    recordResult(
      folder,
      { pr: p.number, outcome, why, ...(ciNote && { note: ciNote }), batch: batchId },
      now()
    )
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
          why.replaceAll('```', "'''"),
          '```',
          '',
          `Fix it, then hand it in again with \`node scripts/local-verify.mjs --merge ${p.number}\`.`
        ].join('\n')
      )
    } catch (error) {
      log(`  (could not tell #${p.number} on GitHub: ${error.message})`)
    }
  }

  async function checkBase(why) {
    const head = await fetchBase()
    await checkOut(head)
    const result = await verifyHere(`verifying ${base} ${why}`)
    log(formatVerify(result))
    if (!result.ok) log(`!!! ${base} at ${head} FAILS local-verify ${why}.`)
    return { head, ok: result.ok }
  }

  async function recoverOpenBatches() {
    const rows = await readLedger({ cwd: dir, run })
    const open = openBatches(rows)
    let baseVerified = null
    for (const o of open) {
      while (o.pid !== process.pid && isAlive(o.pid)) {
        log(`A batch from pid ${o.pid} (${o.batch}) is still running; waiting for it to end …`)
        await wait(LIVE_BATCH_POLL_MS)
      }
      log(
        `A batch started at ${o.at} (${o.batch}) never finished. Verifying ${base} as it stands now, before anything else:`
      )
      baseVerified = await checkBase('after the unfinished batch')
      await ledger({
        kind: LEDGER_KIND.batchEnd,
        batch: o.batch,
        outcome: 'interrupted',
        found: batchId,
        baseVerified
      })
    }
    const last = rows.filter((e) => e.baseVerified).at(-1)
    if (open.length === 0 && last?.baseVerified.ok === false) {
      log(`${base} failed local-verify at ${last.baseVerified.head} last time; verifying it again:`)
      baseVerified = await checkBase('since it failed last time')
    }
    return baseVerified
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
    if (verdict.holds)
      return {
        specs: record.specs ?? [],
        mustRun: false,
        reason: record.reason,
        verifiedAt: recordCoversVerify(record) ? record.head : null
      }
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

  async function sameTree(a, b) {
    const [treeA, treeB] = await Promise.all([
      g(['rev-parse', `${a}^{tree}`]),
      g(['rev-parse', `${b}^{tree}`])
    ])
    return treeA === treeB
  }

  // ADR-0056
  async function landAloneOnItsRecord(p, baseHead) {
    const recorded = p.e2e.verifiedAt
    if (!recorded) return false
    const steps = await stitch([p], baseHead)
    if (steps.length === 0) return true
    const [{ tip }] = steps
    const verifierUntouched = await run(
      'git',
      ['diff', '--quiet', baseHead, tip, '--', ...FILES_THAT_WRITE_THE_RECORD],
      { cwd: dir }
    )
    if (verifierUntouched.status !== 0 || !(await sameTree(tip, recorded))) return false
    log(
      `#${p.number}: its PR records the CI checks and every unit test passing on ${recorded}, which holds the very files of ${base} with it merged in; merging without verifying again.`
    )
    const verified = { ok: true, head: tip, ms: 0, steps: [], byRecord: recorded }
    await land(steps, baseHead, verified, [])
    return true
  }

  async function verifyBatch(steps, inherited) {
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
    const own = pickE2eSpecs(steps)
    const mustRun = steps.filter((s) => s.e2e.mustRun).flatMap((s) => s.e2e.specs)
    const specs = [...new Set([...own, ...inherited])].sort()
    if (result.ok && specs.length > 0) {
      log(`Running e2e: ${specs.join(' ')}`)
      const e2e = await withHeartbeat(log, 'running e2e', () => runE2e(dir, specs, own, mustRun))
      for (const s of e2e.skipped ?? []) log(`  skipped: ${s}`)
      result = {
        ...result,
        ok: !e2e.why,
        diskFull: e2e.diskFull,
        e2eRanNoTest: e2e.ranNoTest,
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
        if (handed?.head === s.head) writeHanded(folder, { ...handed, pr: s.number, head: commit })
        await stamp({
          sha: commit,
          verified,
          batchBase: baseHead,
          description: stampDescription({
            batch: i + 1,
            batches: steps.length,
            base: baseHead,
            checks: CI_CHECKS.length,
            unit: verified.byRecord ? 'all, both by the PR record' : UNIT_RAN_IN_FULL,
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
          ...(verified.byRecord && { verifiedByPrRecord: verified.byRecord }),
          ...checksRanInFull(),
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
        if (!(await sameTree(expected, s.tip)))
          throw new Error(
            `${base} at ${expected} does not hold the files verified for it (${s.tip}); something else reached ${base} meanwhile`
          )
      } catch (error) {
        throw new Halt(new Error(`#${s.number}: ${error.message}`))
      }
    }
    const tip = await fetchBase()
    if (!(await sameTree(tip, steps.at(-1).tip)))
      throw new Halt(
        new Error(
          `${base} at ${tip} does not hold the files that were verified (${steps.at(-1).tip}); expected ${base} to be ${expected}`
        )
      )
    return expected
  }

  async function attempt(prs, baseHead, inherited = []) {
    const steps = await stitch(prs, baseHead)
    if (steps.length === 0) return baseHead
    const { result, specs } = await verifyBatch(steps, inherited)
    if (result.ok) return land(steps, baseHead, result, specs)
    if (steps.length === 1) {
      const [p] = steps
      if (result.diskFull) {
        log(`#${p.number} stays queued: ${failureText(result)}`)
        settle(p, OUTCOME.stopped, failureText(result))
      } else
        await reject(
          p,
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
    const toRunInBothHalves = result.e2eRanNoTest ? inherited : specs
    const after = await attempt(steps.slice(0, half), baseHead, toRunInBothHalves)
    return attempt(steps.slice(half), after, toRunInBothHalves)
  }

  async function haltReport(error, prs) {
    log(`!!! The batch stopped half way: ${error.message}`)
    let baseVerified
    try {
      baseVerified = await checkBase('after the stop')
    } catch (e) {
      log(`!!! Could not verify ${base} after the stop: ${e.message}`)
      baseVerified = { head: null, ok: false }
    }
    const merged = prs.filter((p) => resolved.get(p.number) === OUTCOME.merged).map((p) => p.number)
    const left = prs.filter((p) => !resolved.has(p.number))
    for (const p of left) settle(p, OUTCOME.left, error.message)
    log(
      `Merged: ${merged.map((n) => `#${n}`).join(' ') || 'none'}. Not merged, still queued: ${left.map((p) => `#${p.number}`).join(' ') || 'none'}.`
    )
    return { merged, left: left.map((p) => p.number), baseVerified }
  }

  return async function runBatch({ id }) {
    batchId = id
    ciNote = null
    const checked = await recoverOpenBatches()
    const noteBase = (outcome) =>
      checked && ledger({ kind: LEDGER_KIND.batchEnd, batch: id, outcome, baseVerified: checked })
    const queued = await github.queued({ label, base })
    if (queued.length === 0) {
      log(`Nothing is queued with ${label} for ${base}.`)
      await noteBase('nothing queued')
      return { ok: checked?.ok !== false, merged: [] }
    }
    if (checked?.ok === false) {
      const why = `${base} at ${checked.head} fails local-verify; fix ${base} first.`
      log(`!!! ${why}`)
      for (const p of queued) settle(p, OUTCOME.stopped, why)
      await noteBase('stopped')
      return { ok: false, why }
    }
    // ADR-0056
    const ci = await github.lastFinishedCi(base).catch((error) => {
      log(`! Could not check the last CI run on ${base}: ${error.message}`)
      return null
    })
    if (ci?.conclusion && ci.conclusion !== 'success')
      ciNote = `The last finished CI run on ${base} did not pass (${ci.conclusion}): ${ci.url}. Tell the owner.`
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
      if (!(ready.length === 1 && (await landAloneOnItsRecord(ready[0], baseHead))))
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
    await ledger({
      kind: LEDGER_KIND.batchEnd,
      batch: id,
      outcome,
      merged,
      rejected,
      ...(checked && { baseVerified: checked }),
      ...halted
    })
    if (ciNote) log(`! ${ciNote}`)
    return { ok: outcome === 'done', merged, rejected, halted, ...(ciNote && { ciNote }) }
  }
}
