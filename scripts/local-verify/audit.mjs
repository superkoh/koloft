import { isAlive } from '../worktree-deps-state.mjs'
import { exec, git } from './exec.mjs'
import { readLedger, LEDGER_KIND } from './ledger.mjs'
import { openBatches } from './batch.mjs'

// ADR-0056
export async function auditLedger({ base, since, cwd, github, run = exec }) {
  const ledger = await readLedger({ cwd, run })
  const unfinished = openBatches(ledger).filter((b) => !(b.pid > 0 && isAlive(b.pid)))
  const inLedger = new Set(ledger.filter((e) => e.kind === LEDGER_KIND.stamp).map((e) => e.sha))
  await git(run, cwd, ['fetch', '--quiet', 'origin', base])
  const pushed = (
    await git(run, cwd, [
      'log',
      '--first-parent',
      `--since=${since}`,
      '--format=%H',
      `origin/${base}`
    ])
  )
    .split('\n')
    .filter(Boolean)
  const merged = await github.mergedSince({ base, since })
  const looked = [...new Set([...merged.map((p) => p.headRefOid), ...pushed])]
  const unledgered = []
  for (const sha of looked) {
    if (inLedger.has(sha)) continue
    const s = await github.stampOn(sha)
    if (s)
      unledgered.push({
        sha,
        pr: merged.find((p) => p.headRefOid === sha)?.number ?? null,
        stamp: s
      })
  }
  const stampsSince = ledger.filter((e) => e.kind === LEDGER_KIND.stamp && e.at >= since)
  const noE2e = stampsSince.filter((e) => e.e2e?.reason !== undefined)
  const byPrRecord = stampsSince.filter((e) => e.verifiedByPrRecord)
  return { unledgered, unfinished, noE2e, byPrRecord, looked: looked.length }
}

export function formatAudit(
  { unledgered, unfinished, noE2e, byPrRecord, looked },
  { base, since }
) {
  const lines = [
    `local-verify ledger audit of ${base} since ${since} (${looked} commits looked at):`
  ]
  for (const u of unledgered)
    lines.push(
      `✗ ${u.sha}${u.pr ? ` (#${u.pr})` : ''} carries a local-verify stamp ("${u.stamp.description}", ${u.stamp.created_at}) the ledger never recorded`
    )
  for (const b of unfinished)
    lines.push(
      `✗ batch ${b.batch} started ${b.at} (PRs ${b.prs.map((n) => `#${n}`).join(' ')}) never finished`
    )
  for (const e of noE2e)
    lines.push(
      `· ${e.pr ? `#${e.pr}` : 'release'} ${e.sha} merged with no e2e run: ${e.e2e.reason}`
    )
  for (const e of byPrRecord)
    lines.push(
      `· #${e.pr} ${e.sha} merged on its PR's record of the checks and unit tests passing on ${e.verifiedByPrRecord}, not verified again`
    )
  if (unledgered.length === 0 && unfinished.length === 0)
    lines.push('✓ every stamp is in the ledger, and every batch finished')
  return lines.join('\n')
}
