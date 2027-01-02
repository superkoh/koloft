import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CI_CHECKS } from '../dev-checks.mjs'
import { exec, git, isAncestor } from './exec.mjs'
import { UNIT_RAN_IN_FULL, checksRanInFull } from './verify.mjs'

export const E2E_RECORD_MARK = 'local-verify-e2e'
export const NO_ROOM_IN_THE_VM_EXIT = 3
const TRUSTED_COMMENT_AUTHOR = 'OWNER'
const NO_PULL_REQUEST = /no pull requests found/ // PLATFORM§32
const MERGE_TREE_FOUND_CONFLICTS = 1
const E2E_DIR = 'test/e2e'
const CASE_MARK = '#'
const TITLE_SEPARATOR = ' › '
const CASE_ID_HEX_DIGITS = 12
const SPEC_ARGUMENT = /^(.+\.spec\.ts)(?::(\d+))?$/

const CASE_IDS_JOINED_BY = ','

export const specOfEntry = (entry) => entry.split(CASE_MARK)[0]
export const isCaseEntry = (entry) => entry.includes(CASE_MARK)
const idOf = (entry) => entry.slice(entry.indexOf(CASE_MARK) + CASE_MARK.length)
const inTestDir = (spec) => spec.slice(E2E_DIR.length + 1)
const caseEntry = (title) => {
  const file = title.split(TITLE_SEPARATOR)[0]
  const id = crypto.createHash('sha256').update(title).digest('hex').slice(0, CASE_ID_HEX_DIGITS)
  return `${E2E_DIR}/${file}${CASE_MARK}${id}`
}

function escapeForHtmlComment(json) {
  return json.replace(/</g, '\\u003c').replace(/>/g, '\\u003e')
}

function bySpec(entries) {
  const specs = new Map()
  for (const e of entries) {
    const spec = specOfEntry(e)
    if (!specs.has(spec)) specs.set(spec, { whole: false, ids: [] })
    if (isCaseEntry(e)) specs.get(spec).ids.push(idOf(e))
    else specs.get(spec).whole = true
  }
  return [...specs]
}

function entryLines(entries) {
  return bySpec(entries).map(([spec, { whole, ids }]) =>
    whole ? `- \`${spec}\`` : `- \`${spec}\`: ${ids.length} of its cases`
  )
}

function packEntries(entries) {
  return bySpec(entries).flatMap(([spec, { whole, ids }]) => [
    ...(whole ? [spec] : []),
    ...(ids.length > 0 ? [`${spec}${CASE_MARK}${ids.join(CASE_IDS_JOINED_BY)}`] : [])
  ])
}

function unpackEntries(packed) {
  return packed.flatMap((p) =>
    isCaseEntry(p)
      ? idOf(p)
          .split(CASE_IDS_JOINED_BY)
          .map((id) => `${specOfEntry(p)}${CASE_MARK}${id}`)
      : [p]
  )
}

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

export function e2eCommentBody({ head, specs, skipped = [], reason, verified = null }) {
  const record = {
    ...(specs ? { head, specs: packEntries(specs), skipped } : { head, reason }),
    ...(verified && { verified })
  }
  const lines = specs
    ? [
        `local-verify: these e2e specs passed on ${head}:`,
        ...entryLines(specs),
        ...(skipped.length > 0 ? ['', `Skipped, so not run:`, ...skipped.map((t) => `- ${t}`)] : [])
      ]
    : [`local-verify: no e2e run for ${head}. Reason: ${reason}`]
  if (verified)
    lines.push(
      '',
      `The CI checks (${verified.checks.join(', ')}) and every unit test passed on it too.`
    )
  return `${lines.join('\n')}\n\n<!-- ${E2E_RECORD_MARK} ${escapeForHtmlComment(JSON.stringify(record))} -->\n`
}

// ADR-0056
export function verifiedRecordOf(result, head) {
  return result.ok && result.head === head ? checksRanInFull() : null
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
    if (record.specs) record.specs = unpackEntries(record.specs)
    if (!latest || c.created_at >= latest.at) latest = { ...record, at: c.created_at }
  }
  return latest
}

function testsIn(suite, titles = [], lines = []) {
  const tests = []
  const here = suite.title ? [...titles, suite.title] : titles
  const at = [...lines, suite.line]
  for (const spec of suite.specs ?? []) {
    const title = [...here, spec.title].join(TITLE_SEPARATOR)
    const entry = caseEntry(title)
    for (const t of spec.tests ?? [])
      tests.push({ title, entry, status: t.status, lines: [...at, spec.line] })
  }
  for (const inner of suite.suites ?? []) tests.push(...testsIn(inner, here, at))
  return tests
}

const DISK_IS_FULL =
  /^(?:[\w.]+: )*(?:ENOSPC: no space left on device|Command failed:[^]*No space left on device)/

function saysTheDiskIsFull(report) {
  const errorsIn = (suite) => [
    ...(suite.specs ?? []).flatMap((spec) =>
      (spec.tests ?? [])
        .filter((t) => t.status === 'unexpected')
        .flatMap((t) => (t.results ?? []).flatMap((r) => r.errors ?? []))
    ),
    ...(suite.suites ?? []).flatMap(errorsIn)
  ]
  return [...(report?.errors ?? []), ...(report?.suites ?? []).flatMap(errorsIn)].some((e) =>
    DISK_IS_FULL.test(e.message ?? '')
  )
}

const covers = (entry, test) =>
  isCaseEntry(entry) ? test.entry === entry : specOfEntry(test.entry) === entry

export function e2eRunOutcome(report, specs, mustRun = specs) {
  if (!report) return { why: 'Playwright wrote no report' }
  const tests = (report.suites ?? []).flatMap((suite) => testsIn(suite))
  const ran = tests.filter((t) => specs.some((s) => covers(s, t)))
  const failed = ran.filter((t) => t.status === 'unexpected')
  if (failed.length > 0) return { why: `${failed.length} test(s) failed` }
  const settles = (s, t) =>
    t.status === 'expected' ||
    t.status === 'flaky' ||
    (t.status === 'skipped' && !mustRun.includes(s))
  const ranNothing = specs.filter((s) => !ran.some((t) => covers(s, t) && settles(s, t)))
  const named = (s) => (isCaseEntry(s) ? (ran.find((t) => covers(s, t))?.title ?? s) : s)
  if (ranNothing.length > 0) return { why: `no test ran in ${ranNothing.map(named).join(', ')}` }
  const skipped = [...new Set(ran.filter((t) => t.status === 'skipped').map((t) => t.title))]
  return { why: null, skipped }
}

async function listCases(dir, args, run) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'local-verify-list-'))
  const reportFile = path.join(folder, 'list.json')
  try {
    const r = await run('npm', ['run', 'test:e2e', '--', '--list', '--reporter=json', ...args], {
      cwd: dir,
      env: { PLAYWRIGHT_JSON_OUTPUT_NAME: reportFile }
    })
    const report = readJsonFile(reportFile)
    if (r.status !== 0 || !report)
      return { why: `listing the e2e cases failed (exit ${r.status}): ${r.stderr?.trim() ?? ''}` }
    return { cases: (report.suites ?? []).flatMap((suite) => testsIn(suite)) }
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }
}

export async function resolveE2eEntries(root, given, { run = exec } = {}) {
  const parsed = []
  for (const g of given) {
    const m = SPEC_ARGUMENT.exec(g)
    const spec = m ? path.relative(root, path.resolve(m[1])) : g
    if (!m || !spec.startsWith(`${E2E_DIR}/`) || !fs.existsSync(path.join(root, spec)))
      return { why: `No such spec file: ${g}` }
    parsed.push({ spec, line: m[2] ? Number(m[2]) : null })
  }
  const atLines = parsed.filter((p) => p.line !== null)
  const listed =
    atLines.length > 0
      ? await listCases(root, [...new Set(atLines.map((p) => p.spec))], run)
      : { cases: [] }
  if (listed.why) return listed
  const entries = []
  const misses = []
  for (const p of parsed) {
    if (p.line === null) {
      entries.push(p.spec)
      continue
    }
    const inSpec = listed.cases.filter((c) => specOfEntry(c.entry) === p.spec)
    const found = inSpec.filter((c) => c.lines.includes(p.line))
    if (found.length === 0) misses.push(noCaseStartsAt(p, inSpec))
    for (const c of found) entries.push(c.entry)
  }
  if (misses.length > 0) return { why: misses.join('\n') }
  return { entries: [...new Set(entries)] }
}

function noCaseStartsAt({ spec, line }, casesInSpec) {
  const starts = [...new Set(casesInSpec.flatMap((c) => c.lines))].filter((l) => l > 0)
  const before = Math.max(...starts.filter((l) => l < line))
  const after = Math.min(...starts.filter((l) => l > line))
  const nearest = [before, after].filter(Number.isFinite).map((l) => `${spec}:${l}`)
  return `No e2e case or group starts at ${spec}:${line}: give the line where a test or describe call starts${nearest.length > 0 ? ` (nearest: ${nearest.join(', ')})` : ''}, or ${spec} alone to run all of it.`
}

async function testListLines(dir, specs, run) {
  const whole = specs.filter((s) => !isCaseEntry(s))
  const picked = specs.filter(isCaseEntry)
  const files = [...new Set(picked.map(specOfEntry))].filter((f) =>
    fs.existsSync(path.join(dir, f))
  )
  const listed = files.length > 0 ? await listCases(dir, files, run) : { cases: [] }
  if (listed.why) return listed
  const titleOf = new Map(listed.cases.map((c) => [c.entry, c.title]))
  const found = picked.filter((s) => titleOf.has(s))
  return {
    lines: [...whole.map(inTestDir), ...found.map((s) => titleOf.get(s))],
    kept: [...whole, ...found],
    gone: picked.filter((s) => !titleOf.has(s))
  }
}

export async function runE2eSpecs(dir, specs, { run = exec, own = specs, mustRun = specs } = {}) {
  if ((await run('npm', ['run', 'build'], { cwd: dir, inherit: true })).status !== 0)
    return { why: 'npm run build failed' }
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'local-verify-e2e-'))
  const reportFile = path.join(folder, 'report.json')
  const testList = path.join(folder, 'tests.txt')
  try {
    const list = await testListLines(dir, specs, run)
    if (list.why) return list
    const gone = list.gone.map((s) => `${s} (no case here has this id, so it did not run)`)
    if (own.length > 0 && own.every((s) => list.gone.includes(s)))
      return { why: `no case here has any of the recorded ids: ${own.join(', ')}` }
    if (list.kept.length === 0) return { why: null, skipped: gone }
    fs.writeFileSync(testList, `${[...new Set(list.lines)].join('\n')}\n`)
    const playwrightArgs = ['--reporter=list,json', '--test-list', testList]
    const r = await run('npm', ['run', 'test:e2e', '--', ...playwrightArgs], {
      cwd: dir,
      inherit: true,
      env: { PLAYWRIGHT_JSON_OUTPUT_NAME: reportFile }
    })
    if (r.status === NO_ROOM_IN_THE_VM_EXIT)
      return {
        why: "the test VM's disk is too full for the e2e run to start",
        diskFull: true,
        ranNoTest: true
      }
    const report = readJsonFile(reportFile)
    const outcome = e2eRunOutcome(report, list.kept, mustRun)
    if (r.status !== 0 && saysTheDiskIsFull(report))
      return { why: `the disk the e2e tests run on is full (${outcome.why})`, diskFull: true }
    if (r.status !== 0 && !outcome.why) return { why: `npm run test:e2e exited ${r.status}` }
    return outcome.why ? outcome : { ...outcome, skipped: [...outcome.skipped, ...gone] }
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
    JSON.stringify(counted.specs?.toSorted()) !== JSON.stringify(specs?.toSorted()) ||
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
