import { CI_CHECKS } from '../dev-checks.mjs'
import { exec, git } from './exec.mjs'
import { verify, formatVerify, UNIT_RAN_IN_FULL } from './verify.mjs'
import { stamp, stampDescription } from './stamp.mjs'
import { appendLedger, LEDGER_KIND } from './ledger.mjs'
import { LOCK_KIND, lockHolder } from './lock.mjs'

export const RELEASE_E2E_NOTE = 'none: release commit'

// ADR-0056
export async function stampRelease({
  sha,
  base,
  dir,
  lockFile,
  github,
  run = exec,
  verifyDir = (d) => verify(d, { run }),
  ensureDeps = async () => {},
  log = console.log,
  now = () => new Date()
}) {
  const holder = lockHolder(lockFile)
  if (holder?.kind !== LOCK_KIND.release)
    return {
      ok: false,
      why: holder
        ? `the merge lock is held by a ${holder.kind} (pid ${holder.pid}), not by --release-hold`
        : 'nobody holds the merge lock: start --release-hold first and wait for its "holding" line'
    }
  const stillHeld = () => lockHolder(lockFile)?.pid === holder.pid
  if (!(await github.hasCommit(sha)))
    return {
      ok: false,
      why: `GitHub has no commit ${sha}: push it to a branch first, then stamp it`
    }
  const g = (args) => git(run, dir, args)
  await g(['fetch', '--quiet', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`, sha])
  const tip = await g(['rev-parse', `refs/remotes/origin/${base}`])
  const full = await g(['rev-parse', `${sha}^{commit}`])
  const parents = (await g(['rev-list', '--parents', '-n', '1', full])).split(' ').slice(1)
  if (parents.length !== 1 || parents[0] !== tip)
    return {
      ok: false,
      why: `${full}'s parent is ${parents.join(' and ') || 'nothing'}, but ${base} is at ${tip}: the release commit must sit right on top of ${base}`
    }
  await g(['checkout', '--quiet', '--force', '--detach', full])
  await g(['clean', '-fdq'])
  await ensureDeps(dir)
  const result = await verifyDir(dir)
  log(formatVerify(result))
  if (!result.ok || result.head !== full)
    return { ok: false, why: `local-verify failed on ${full}; nothing stamped` }
  await g(['fetch', '--quiet', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`])
  const tipAfter = await g(['rev-parse', `refs/remotes/origin/${base}`])
  if (!stillHeld() || tipAfter !== tip)
    return {
      ok: false,
      why: `the release hold ended or ${base} moved (${tip} → ${tipAfter}) while ${full} was verified; nothing stamped`
    }
  await stamp({
    sha: full,
    verified: result,
    description: stampDescription({
      batch: 1,
      batches: 1,
      base: tip,
      checks: CI_CHECKS.length,
      e2e: RELEASE_E2E_NOTE
    }),
    cwd: dir,
    run
  })
  await appendLedger(
    {
      kind: LEDGER_KIND.stamp,
      batch: `release-${full.slice(0, 12)}`,
      pr: null,
      release: true,
      sha: full,
      base: tip,
      verified: full,
      checks: CI_CHECKS.map((c) => c.script),
      unit: UNIT_RAN_IN_FULL,
      e2e: { reason: 'release commit' }
    },
    { cwd: dir, run, now }
  )
  return { ok: true, sha: full }
}
