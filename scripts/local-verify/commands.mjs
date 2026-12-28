import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { exec, git, isClean } from './exec.mjs'
import { githubVia } from './github.mjs'
import { makeBatch } from './batch.mjs'
import { isCaseEntry, resolveE2eEntries } from './e2e.mjs'
import { batchCheckout, currentScriptCopy, ensureDeps, refreshScriptCopy } from './home.mjs'
import { LOCK_KIND, localVerifyFolder, lockHolder, tryLock, unlock } from './lock.mjs'
import { OUTCOME, outcomeOf, writeHanded } from './queue.mjs'
import { stampRelease } from './release.mjs'
import { auditLedger, formatAudit } from './audit.mjs'

export const DEFAULT_BASE = 'main'
export const DEFAULT_LABEL = 'merge-queue'
export const DEFAULT_RELEASE_HOLD_MINUTES = 120
export const MAX_RELEASE_HOLD_MINUTES = 24 * 60
export const DEFAULT_AUDIT_HOURS = 36
export const FROM_COPY_ENV = 'LOCAL_VERIFY_FROM_COPY'
const POLL_MS = 15_000
const PROGRESS_MS = 60_000
const RELEASE_END_WAIT_MS = 10_000

export class Stop extends Error {}

export function stop(message) {
  throw new Stop(message)
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

let heldLock = null

export function releaseHeldLock() {
  if (heldLock) unlock(heldLock)
  heldLock = null
}

function sameFile(a, b) {
  try {
    return fs.realpathSync(a) === fs.realpathSync(b)
  } catch {
    return false
  }
}

const copies = new Set()

export function stopCopies() {
  for (const child of copies) child.kill('SIGTERM')
}

function runCopy(copy, argv, cwd) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [copy, ...argv], {
      cwd,
      stdio: 'inherit',
      env: { ...process.env, [FROM_COPY_ENV]: '1' }
    })
    copies.add(child)
    const settle = (status) => {
      copies.delete(child)
      resolve(status ?? 1)
    }
    child.on('error', () => settle(1))
    child.on('close', settle)
  })
}

// ADR-0056
export async function relaunchFromCopy({ root, argv, self }) {
  if (process.env[FROM_COPY_ENV]) return null
  const copy = currentScriptCopy(await localVerifyFolder({ cwd: root }))
  if (!copy || sameFile(copy, self)) return null
  return runCopy(copy, argv, process.cwd())
}

async function places(root) {
  const folder = await localVerifyFolder({ cwd: root })
  return { folder, lockFile: path.join(folder, 'merge.lock') }
}

function since(ms) {
  return `${Math.round((Date.now() - ms) / 60_000)} min`
}

function holderLine(holder) {
  if (!holder) return 'the merge lock is free'
  return `${holder.kind === LOCK_KIND.release ? 'a release' : 'a merger'} (pid ${holder.pid}) has held the merge lock for ${since(Date.parse(holder.since))}`
}

async function remoteHead(root, p) {
  const listed = await git(exec, root, ['ls-remote', 'origin', `refs/heads/${p.headRefName}`])
  const head = listed.split(/\s/)[0]
  if (!head) stop(`#${p.number}'s branch ${p.headRefName} is not on origin.`)
  return head
}

async function handIn({ root, prs, base, label, specs, reason, linesReadAt, github, folder }) {
  const checked = []
  for (const n of prs) {
    const p = await github.pr(n)
    if (p.state !== 'OPEN') stop(`#${n} is ${p.state.toLowerCase()}, so it cannot be merged.`)
    if (p.baseRefName !== base)
      stop(`#${n} goes into ${p.baseRefName}, not ${base}. Pass --base ${p.baseRefName}.`)
    if (p.isCrossRepository)
      stop(`#${n} comes from a fork, whose branch the merger cannot push to.`)
    const head = linesReadAt ? await remoteHead(root, p) : null
    if (linesReadAt && head !== linesReadAt)
      stop(
        `--e2e <spec>:<line> reads the lines in this checkout, whose HEAD ${linesReadAt} is not #${n}'s pushed head. Hand it in from #${n}'s own checkout at that head, or give whole spec files.`
      )
    checked.push({ ...p, head })
  }
  await github.ensureLabel(label)
  for (const p of checked) {
    if (specs.length > 0 || reason !== null) {
      const head = p.head ?? (await remoteHead(root, p))
      const pr = p.number
      writeHanded(folder, specs.length > 0 ? { pr, head, specs } : { pr, head, reason })
    }
    await github.addLabel(p.number, label)
    console.log(`#${p.number} handed in to ${label} (${base}).`)
  }
}

async function runOneBatch({ root, folder, base, label, self }) {
  const copy = await refreshScriptCopy({ folder, base, cwd: root })
  if (!sameFile(copy, self))
    return (await runCopy(copy, ['--batch', '--base', base, '--label', label], root)) === 0
  return batchHere({ root, folder, base, label })
}

export async function batchHere({ root, folder, base, label }) {
  const dir = await batchCheckout({ folder, base, cwd: root })
  const runBatch = makeBatch({
    dir,
    base,
    label,
    folder,
    github: githubVia({ cwd: dir }),
    ensureDeps: (d) => ensureDeps(d)
  })
  const result = await runBatch({ id: `${new Date().toISOString()}-${process.pid}` })
  return result.ok
}

export async function batchCommand({ root, base, label }) {
  const { folder, lockFile } = await places(root)
  const holder = lockHolder(lockFile)
  if (holder?.pid !== process.ppid && holder?.pid !== process.pid)
    stop('--batch runs only under the merge lock: use --merge.')
  if (!(await batchHere({ root, folder, base, label }))) process.exitCode = 1
}

function report(prs, outcomes) {
  let failed = false
  const notes = new Set()
  for (const [i, o] of outcomes.entries()) {
    if (o.outcome === OUTCOME.merged) console.log(`✓ #${prs[i]} merged.`)
    else {
      failed = true
      const queued = o.outcome === OUTCOME.left || o.outcome === OUTCOME.stopped
      console.log(
        `✗ #${prs[i]} not merged (${o.outcome}${queued ? ', still queued for the next batch' : ''}):\n${o.why}`
      )
    }
    if (o.note) notes.add(o.note)
  }
  for (const note of notes) console.log(`! ${note}`)
  if (failed) process.exitCode = 1
}

export async function mergeCommand({ root, prs, base, label, specs, reason, self }) {
  if ((specs.length > 0 || reason) && prs.length === 0)
    stop('--e2e and --no-e2e with --merge go with the PR numbers they are for.')
  const { folder, lockFile } = await places(root)
  const github = githubVia({ cwd: root })
  const handedAt = new Date().toISOString()
  const resolved = specs.length > 0 ? await resolveE2eEntries(root, specs) : { entries: [] }
  if (resolved.why) stop(resolved.why)
  const given = resolved.entries
  const byLine = given.some(isCaseEntry)
  const linesReadAt = byLine ? await git(exec, root, ['rev-parse', 'HEAD']) : null
  if (byLine && !(await isClean(exec, root)))
    stop('--e2e <spec>:<line> reads the lines in this checkout, which has uncommitted changes.')
  if (prs.length > 0)
    await handIn({ root, prs, base, label, specs: given, reason, linesReadAt, github, folder })
  let said = 0
  let waiting = prs
  for (;;) {
    if (prs.length > 0) {
      const outcomes = await Promise.all(
        prs.map((pr) => outcomeOf({ pr, label, since: handedAt, folder, github }))
      )
      if (outcomes.every(Boolean)) return report(prs, outcomes)
      waiting = prs.filter((_, i) => !outcomes[i])
    }
    if (tryLock(lockFile, { kind: LOCK_KIND.batch })) {
      heldLock = lockFile
      let ok
      try {
        ok = await runOneBatch({ root, folder, base, label, self })
      } finally {
        releaseHeldLock()
      }
      if (prs.length === 0) {
        if (!ok) process.exitCode = 1
        return
      }
    }
    if (Date.now() - said >= PROGRESS_MS) {
      said = Date.now()
      const mine = prs.length > 0 ? `#${waiting.join(' #')} waiting` : 'waiting to merge the queue'
      console.log(
        `… ${mine} since ${since(Date.parse(handedAt))} ago: ${holderLine(lockHolder(lockFile))}`
      )
    }
    await pause(POLL_MS)
  }
}

export async function releaseHoldCommand({ root, minutes }) {
  const { lockFile } = await places(root)
  let said = 0
  let until
  for (;;) {
    until = new Date(Date.now() + minutes * 60_000).toISOString()
    if (tryLock(lockFile, { kind: LOCK_KIND.release, until })) break
    if (Date.now() - said >= PROGRESS_MS) {
      said = Date.now()
      console.log(`… waiting for the merge lock: ${holderLine(lockHolder(lockFile))}`)
    }
    await pause(POLL_MS)
  }
  heldLock = lockFile
  console.log(
    `holding the merge lock for a release: pid ${process.pid}, until ${until}. End it with --release-end.`
  )
  await pause(minutes * 60_000)
  releaseHeldLock()
  console.error(`Gave the merge lock back: the release held it for the whole ${minutes} minutes.`)
  process.exitCode = 1
}

export async function releaseStampCommand({ root, sha, base }) {
  const { folder, lockFile } = await places(root)
  const dir = await batchCheckout({ folder, base, cwd: root })
  const r = await stampRelease({
    sha,
    base,
    dir,
    lockFile,
    github: githubVia({ cwd: dir }),
    ensureDeps: (d) => ensureDeps(d)
  })
  if (!r.ok) stop(`Not stamped: ${r.why}.`)
  console.log(`Stamped ${r.sha} with local-verify. Push it to ${base} now, then run --release-end.`)
}

export async function releaseEndCommand({ root }) {
  const { lockFile } = await places(root)
  const holder = lockHolder(lockFile)
  if (holder?.kind !== LOCK_KIND.release)
    return console.log(`No release holds the merge lock, so nothing to end: ${holderLine(holder)}.`)
  process.kill(holder.pid, 'SIGTERM')
  const deadline = Date.now() + RELEASE_END_WAIT_MS
  while (lockHolder(lockFile) && Date.now() < deadline) await pause(200)
  if (lockHolder(lockFile))
    stop(`The release holder (pid ${holder.pid}) did not let go of the lock.`)
  console.log('The release gave the merge lock back.')
}

export async function auditCommand({ root, base, hours }) {
  const sinceIso = new Date(Date.now() - hours * 3_600_000).toISOString()
  const result = await auditLedger({
    base,
    since: sinceIso,
    cwd: root,
    github: githubVia({ cwd: root })
  })
  console.log(formatAudit(result, { base, since: sinceIso }))
  if (result.unledgered.length > 0 || result.unfinished.length > 0) process.exitCode = 1
}
