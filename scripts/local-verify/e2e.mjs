import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CI_CHECKS } from '../dev-checks.mjs'
import { exec, git, isAncestor } from './exec.mjs'
import { UNIT_RAN_IN_FULL } from './verify.mjs'

export const E2E_RECORD_MARK = 'local-verify-e2e'
const TRUSTED_COMMENT_AUTHOR = 'OWNER'
const NO_PULL_REQUEST = /no pull requests found/ // PLATFORM§32
const MERGE_TREE_FOUND_CONFLICTS = 1

function escapeForHtmlComment(json) {
  return json.replace(/</g, '\\u003c').replace(/>/g, '\\u003e')
}

export function e2eCommentBody({ head, specs, skipped = [], reason, verified = null }) {
  const record = {
    ...(specs ? { head, specs, skipped } : { head, reason }),
    ...(verified && { verified })
  }
  const human = [
    specs
      ? [
          `local-verify: these e2e specs passed on ${head}:`,
          ...specs.map((s) => `- \`${s}\``),
          ...(skipped.length > 0
            ? ['', `Skipped, so not run:`, ...skipped.map((t) => `- ${t}`)]
            : [])
        ].join('\n')
      : `local-verify: no e2e run for ${head}. Reason: ${reason}`,
    ...(verified
      ? ['', `The CI checks (${verified.checks.join(', ')}) and every unit test passed on it too.`]
      : [])
  ].join('\n')
  return `${human}\n\n<!-- ${E2E_RECORD_MARK} ${escapeForHtmlComment(JSON.stringify(record))} -->\n`
}

// ADR-0056
export function verifiedRecordOf(result, head) {
  return result.ok && result.head === head
    ? { checks: CI_CHECKS.map((c) => c.script), unit: UNIT_RAN_IN_FULL }
    : null
}

// ADR-0056
export function recordCoversVerify(record) {
  const checks = record?.verified?.checks
  return (
    record?.verified?.unit === UNIT_RAN_IN_FULL &&
    Array.isArray(checks) &&
    CI_CHECKS.every((c) => checks.includes(c.script))
  )
}

const RECORD_ON_LAST_LINE = new RegExp(`\\n<!-- ${E2E_RECORD_MARK} (\\{.*\\}) -->\\s*$`)

function isRecord(r) {
  if (typeof r?.head !== 'string') return false
  if (Array.isArray(r.specs))
    return r.specs.length > 0 && r.specs.every((s) => typeof s === 'string')
  return typeof r.reason === 'string'
}

export function latestE2eRecord(comments) {
  let latest = null
  for (const c of comments) {
    if (c.author_association !== TRUSTED_COMMENT_AUTHOR) continue
    const found = RECORD_ON_LAST_LINE.exec(c.body ?? '')
    if (!found) continue
    let record
    try {
      record = JSON.parse(found[1])
    } catch {
      continue
    }
    if (!isRecord(record)) continue
    if (!latest || c.created_at >= latest.at) latest = { ...record, at: c.created_at }
  }
  return latest
}

function testsIn(suite, titles = []) {
  const tests = []
  const here = suite.title ? [...titles, suite.title] : titles
  for (const spec of suite.specs ?? [])
    for (const t of spec.tests ?? [])
      tests.push({ title: [...here, spec.title].join(' › '), status: t.status })
  for (const inner of suite.suites ?? []) tests.push(...testsIn(inner, here))
  return tests
}

export function e2eRunOutcome(report, specs) {
  if (!report) return { why: 'Playwright wrote no report' }
  const byFile = new Map(specs.map((s) => [s, []]))
  for (const suite of report.suites ?? []) {
    const spec = specs.find((s) => s === suite.file || s.endsWith(`/${suite.file}`))
    if (spec) byFile.get(spec).push(...testsIn(suite))
  }
  const failed = [...byFile.values()].flat().filter((t) => t.status === 'unexpected')
  if (failed.length > 0) return { why: `${failed.length} test(s) failed` }
  const ranNothing = specs.filter(
    (s) => !byFile.get(s).some((t) => t.status === 'expected' || t.status === 'flaky')
  )
  if (ranNothing.length > 0) return { why: `no test ran in ${ranNothing.join(', ')}` }
  const skipped = [...byFile.values()]
    .flat()
    .filter((t) => t.status === 'skipped')
    .map((t) => t.title)
  return { why: null, skipped }
}

export async function runE2eSpecs(dir, specs, { run = exec } = {}) {
  if ((await run('npm', ['run', 'build'], { cwd: dir, inherit: true })).status !== 0)
    return { why: 'npm run build failed' }
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'local-verify-e2e-'))
  const reportFile = path.join(folder, 'report.json')
  try {
    const r = await run('npm', ['run', 'test:e2e', '--', '--reporter=list,json', ...specs], {
      cwd: dir,
      inherit: true,
      env: { PLAYWRIGHT_JSON_OUTPUT_NAME: reportFile }
    })
    let report = null
    try {
      report = JSON.parse(fs.readFileSync(reportFile, 'utf8'))
    } catch {}
    const outcome = e2eRunOutcome(report, specs)
    if (r.status !== 0 && !outcome.why) return { why: `npm run test:e2e exited ${r.status}` }
    return outcome
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }
}

export async function currentPr({ cwd, run = exec }) {
  const r = await run('gh', ['pr', 'view', '--json', 'number,headRefOid,baseRefName,url'], { cwd })
  if (r.status === 0) return JSON.parse(r.stdout)
  if (NO_PULL_REQUEST.test(r.stderr)) return null
  throw new Error(`gh pr view failed (exit ${r.status}): ${r.stderr.trim()}`)
}

export async function readE2eRecord({ pr, cwd, run = exec }) {
  const r = await run(
    'gh',
    [
      'api',
      `repos/{owner}/{repo}/issues/${pr}/comments`,
      '--paginate',
      '--jq',
      '.[] | {body, author_association, created_at}'
    ],
    { cwd }
  )
  if (r.status !== 0) throw new Error(`could not read the comments of #${pr}: ${r.stderr.trim()}`)
  const comments = r.stdout
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l))
  return latestE2eRecord(comments)
}

export async function postE2eRecord({
  pr,
  head,
  specs,
  skipped,
  reason,
  verified,
  cwd,
  run = exec
}) {
  const r = await run('gh', ['pr', 'comment', String(pr), '--body-file', '-'], {
    cwd,
    input: e2eCommentBody({ head, specs, skipped, reason, verified })
  })
  if (r.status !== 0) throw new Error(`could not comment on #${pr}: ${r.stderr.trim()}`)
  const url = r.stdout.trim()
  const counted = await readE2eRecord({ pr, cwd, run })
  if (
    counted?.head !== head ||
    JSON.stringify(counted.specs) !== JSON.stringify(specs) ||
    JSON.stringify(counted.verified ?? null) !== JSON.stringify(verified ?? null)
  )
    throw new Error(
      `posted ${url}, but it is not the record that counts: only comments by the repo's ${TRUSTED_COMMENT_AUTHOR} count, so post it signed in to gh as the owner`
    )
  return url
}

async function isCleanMergeOfBase(run, cwd, commit, parents, baseRef) {
  if (parents.length !== 2) return `${commit} is not a merge of ${baseRef}`
  const [ours, theirs] = parents
  if (!(await isAncestor(run, cwd, theirs, baseRef)))
    return `${commit} merges something other than ${baseRef}`
  const remerge = await run('git', ['merge-tree', '--write-tree', ours, theirs], { cwd })
  if (remerge.status === MERGE_TREE_FOUND_CONFLICTS)
    return `${commit} merged ${baseRef} with conflicts resolved by hand`
  if (remerge.status !== 0)
    throw new Error(`git merge-tree --write-tree failed: ${remerge.stderr.trim()}`)
  const remergedTree = remerge.stdout.split('\n')[0].trim()
  const tree = await git(run, cwd, ['rev-parse', `${commit}^{tree}`])
  if (remergedTree !== tree) return `${commit} differs from merging ${baseRef} again`
  return null
}

// ADR-0056
export async function e2eRecordHolds({ record, head, baseRef, cwd, run = exec }) {
  if (!record) return { holds: false, why: 'no e2e record' }
  if (record.head === head) return { holds: true }
  if (!(await isAncestor(run, cwd, record.head, head)))
    return { holds: false, why: `${record.head} is no longer in the history of ${head}` }
  const chain = (
    await git(run, cwd, ['rev-list', '--first-parent', '--parents', `${record.head}..${head}`])
  )
    .split('\n')
    .map((line) => line.split(' '))
  const [, oldestParent] = chain[chain.length - 1]
  if (oldestParent !== record.head)
    return { holds: false, why: `${head} does not lead back to ${record.head} on its own line` }
  for (const [commit, ...parents] of chain) {
    const why = await isCleanMergeOfBase(run, cwd, commit, parents, baseRef)
    if (why) return { holds: false, why }
  }
  return { holds: true }
}
