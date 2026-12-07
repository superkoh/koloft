import fs from 'node:fs'
import path from 'node:path'
import { exec, git } from './local-verify/exec.mjs'
import { verify, formatVerify } from './local-verify/verify.mjs'
import { currentPr, postE2eRecord, readE2eRecord, e2eRecordHolds } from './local-verify/e2e.mjs'

// ADR-0056
const DEFAULT_BASE = 'main'

const USAGE = `Usage:
  node scripts/local-verify.mjs                     verify this checkout: the CI checks, then every unit test
  node scripts/local-verify.mjs --e2e <spec>...     build, run these e2e specs, and record them on this branch's PR
  node scripts/local-verify.mjs --no-e2e "<why>"    record on this branch's PR why no e2e spec needs to run
  node scripts/local-verify.mjs --e2e-status        say whether this branch's PR still has an e2e record that counts
Options: --base <branch> (default ${DEFAULT_BASE})`

function fail(message) {
  console.error(message)
  process.exit(1)
}

function parseArgs(argv) {
  const args = { base: DEFAULT_BASE, mode: 'verify', specs: [], reason: null }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--base') args.base = argv[++i]
    else if (a === '--e2e') args.mode = 'e2e'
    else if (a === '--no-e2e') {
      args.mode = 'no-e2e'
      args.reason = argv[++i]
    } else if (a === '--e2e-status') args.mode = 'e2e-status'
    else if (a === '--help' || a === '-h') args.mode = 'help'
    else if (args.mode === 'e2e' && !a.startsWith('-')) args.specs.push(a)
    else fail(`Unknown argument: ${a}\n${USAGE}`)
  }
  if (!args.base) fail(`--base needs a branch name.\n${USAGE}`)
  return args
}

async function prAtHead(root) {
  const pr = await currentPr({ cwd: root })
  if (!pr) fail('This branch has no pull request yet. Open the PR first, then record its e2e run.')
  const head = await git(exec, root, ['rev-parse', 'HEAD'])
  if (pr.headRefOid !== head)
    fail(
      `HEAD ${head} is not the head of PR #${pr.number} (${pr.headRefOid}). Push this branch first.`
    )
  return { pr, head }
}

async function isClean(root) {
  return (await git(exec, root, ['status', '--porcelain'])) === ''
}

async function runInherited(cmd, args, cwd) {
  const r = await exec(cmd, args, { cwd, inherit: true })
  return r.status === 0
}

async function recordE2e(root, given) {
  if (given.length === 0) fail(`--e2e needs at least one spec file.\n${USAGE}`)
  const specs = given.map((s) => path.relative(root, path.resolve(s)))
  const missing = specs.filter((s) => !fs.existsSync(path.join(root, s)))
  if (missing.length > 0) fail(`No such spec file: ${missing.join(', ')}`)
  if (!(await isClean(root)))
    fail(
      'This checkout has uncommitted changes. Commit and push them, so the record names what ran.'
    )
  const { pr, head } = await prAtHead(root)
  if (!(await runInherited('npm', ['run', 'build'], root)))
    fail('npm run build failed; nothing recorded.')
  if (!(await runInherited('npm', ['run', 'test:e2e', '--', ...specs], root)))
    fail('An e2e spec failed; nothing recorded.')
  const after = await git(exec, root, ['rev-parse', 'HEAD'])
  if (after !== head || !(await isClean(root)))
    fail('The checkout changed while the specs ran; nothing recorded. Run them again.')
  const url = await postE2eRecord({ pr: pr.number, head, specs, cwd: root })
  console.log(`Recorded ${specs.length} e2e spec(s) passing on ${head}: ${url}`)
}

async function recordNoE2e(root, reason) {
  if (!reason?.trim()) fail(`--no-e2e needs a reason.\n${USAGE}`)
  const { pr, head } = await prAtHead(root)
  const url = await postE2eRecord({ pr: pr.number, head, reason: reason.trim(), cwd: root })
  console.log(`Recorded why no e2e runs for ${head}: ${url}`)
}

async function e2eStatus(root, base) {
  const pr = await currentPr({ cwd: root })
  if (!pr) fail('This branch has no pull request yet.')
  await git(exec, root, ['fetch', '--quiet', 'origin', base, `pull/${pr.number}/head`])
  const record = await readE2eRecord({ pr: pr.number, cwd: root })
  const verdict = await e2eRecordHolds({
    record,
    head: pr.headRefOid,
    baseRef: `origin/${base}`,
    cwd: root
  })
  const what = record?.specs ? `specs ${record.specs.join(', ')}` : `no e2e: ${record?.reason}`
  if (verdict.holds)
    console.log(`PR #${pr.number}: the e2e record on ${record.head} counts (${what}).`)
  else console.log(`PR #${pr.number}: no e2e record counts: ${verdict.why}.`)
  process.exit(verdict.holds ? 0 : 1)
}

const args = parseArgs(process.argv.slice(2))
if (args.mode === 'help') {
  console.log(USAGE)
  process.exit(0)
}
const root = await git(exec, process.cwd(), ['rev-parse', '--show-toplevel'])
if (args.mode === 'verify') {
  const result = await verify(root)
  console.log(formatVerify(result))
  process.exit(result.ok ? 0 : 1)
}
if (args.mode === 'e2e') await recordE2e(root, args.specs)
if (args.mode === 'no-e2e') await recordNoE2e(root, args.reason)
if (args.mode === 'e2e-status') await e2eStatus(root, args.base)
