import { fileURLToPath } from 'node:url'
import { exec, git, isClean, stopExecChildren } from './local-verify/exec.mjs'
import { verify, formatVerify, whyNotReady, notReady } from './local-verify/verify.mjs'
import { nodeModulesMatchLock } from './worktree-deps-state.mjs'
import {
  currentPr,
  postE2eRecord,
  readE2eRecord,
  e2eRecordHolds,
  runE2eSpecs,
  recordCoversVerify,
  resolveE2eEntries,
  specOfEntry,
  verifiedRecordOf
} from './local-verify/e2e.mjs'
import { stopRunningScripts } from './dev-checks.mjs'
import {
  DEFAULT_AUDIT_HOURS,
  DEFAULT_BASE,
  DEFAULT_LABEL,
  DEFAULT_RELEASE_HOLD_MINUTES,
  MAX_RELEASE_HOLD_MINUTES,
  Stop,
  auditCommand,
  batchCommand,
  mergeCommand,
  relaunchFromCopy,
  releaseEndCommand,
  releaseHeldLock,
  releaseHoldCommand,
  releaseStampCommand,
  stop,
  stopCopies
} from './local-verify/commands.mjs'

const USAGE = `Usage:
  node scripts/local-verify.mjs                     verify this checkout: the CI checks, then every unit test
  node scripts/local-verify.mjs --e2e <spec>[:<line>]...
                                                    build, run these e2e specs, or the cases at those lines (as
                                                    node scripts/e2e-cases.mjs prints them), with the CI checks and
                                                    every unit test beside them, and record them on this branch's PR
  node scripts/local-verify.mjs --no-e2e "<why>"    record on this branch's PR why no e2e spec needs to run
  node scripts/local-verify.mjs --e2e-status [--base <branch>]
                                                    say whether this branch's PR still has an e2e record that counts,
                                                    judging merges against <branch> (default: the PR's base)
  node scripts/local-verify.mjs --merge <n>... [--e2e <spec>[:<line>]... | --no-e2e "<why>"]
                                                    hand these PRs to the merge queue and wait until each is merged or
                                                    sent back; with --e2e or --no-e2e, the e2e list (or the reason for
                                                    none) the batch takes for them in place of their PR record
  node scripts/local-verify.mjs --merge             merge what the queue holds now, as one batch
  node scripts/local-verify.mjs --audit [--since-hours <n>]
                                                    list stamps on <base> the ledger never recorded, and batches that
                                                    never finished, from the last <n> hours (default ${DEFAULT_AUDIT_HOURS})
  node scripts/local-verify.mjs --release-hold [--max-minutes <n>]
                                                    take the merge lock for a release and hold it until --release-end,
                                                    or <n> minutes at most (default ${DEFAULT_RELEASE_HOLD_MINUTES}, up to ${MAX_RELEASE_HOLD_MINUTES})
  node scripts/local-verify.mjs --release-stamp <sha>
                                                    while --release-hold holds the lock: verify a pushed commit whose
                                                    parent is <base>'s tip, stamp it, and write it to the ledger
  node scripts/local-verify.mjs --release-end       end --release-hold, giving the merge lock back
--merge, --audit and --release-stamp take --base <branch> (default ${DEFAULT_BASE});
--merge also takes --label <name>, the queue's label (default ${DEFAULT_LABEL}).`

const MERGER_MODES = new Set([
  'merge',
  'batch',
  'audit',
  'release-hold',
  'release-stamp',
  'release-end'
])
const TAKES_BASE = new Set(['e2e-status', 'merge', 'audit', 'release-stamp', 'batch'])
const RUNS_FROM_COPY = new Set(['merge'])
const SELF = fileURLToPath(import.meta.url)

function valueAfter(argv, i, flag) {
  const value = argv[i + 1]
  if (value === undefined) stop(`${flag} needs a value.\n${USAGE}`)
  return value
}

function wholeNumberAfter(argv, i, flag) {
  const value = Number(valueAfter(argv, i, flag))
  if (!Number.isInteger(value) || value <= 0)
    stop(`${flag} needs a whole number above 0.\n${USAGE}`)
  return value
}

function parseArgs(argv) {
  const args = {
    base: null,
    label: null,
    mode: 'verify',
    specs: [],
    reason: null,
    prs: [],
    hours: DEFAULT_AUDIT_HOURS,
    minutes: DEFAULT_RELEASE_HOLD_MINUTES,
    sha: null
  }
  let listing = null
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--base') args.base = valueAfter(argv, i++, a)
    else if (a === '--label') args.label = valueAfter(argv, i++, a)
    else if (a === '--since-hours') args.hours = wholeNumberAfter(argv, i++, a)
    else if (a === '--max-minutes') args.minutes = wholeNumberAfter(argv, i++, a)
    else if (a === '--merge') {
      args.mode = 'merge'
      listing = 'prs'
    } else if (a === '--e2e') {
      if (args.mode !== 'merge') args.mode = 'e2e'
      listing = 'specs'
      args.e2eGiven = true
    } else if (a === '--no-e2e') {
      if (args.mode !== 'merge') args.mode = 'no-e2e'
      args.reason = valueAfter(argv, i++, a)
      listing = null
    } else if (a === '--e2e-status') args.mode = 'e2e-status'
    else if (a === '--audit') args.mode = 'audit'
    else if (a === '--release-hold') args.mode = 'release-hold'
    else if (a === '--release-stamp') {
      args.mode = 'release-stamp'
      args.sha = valueAfter(argv, i++, a)
    } else if (a === '--release-end') args.mode = 'release-end'
    else if (a === '--batch') args.mode = 'batch'
    else if (a === '--help' || a === '-h') args.mode = 'help'
    else if (listing === 'prs' && /^\d+$/.test(a)) args.prs.push(Number(a))
    else if (listing === 'specs' && !a.startsWith('-')) args.specs.push(a)
    else stop(`Unknown argument: ${a}\n${USAGE}`)
  }
  if (args.base !== null && !TAKES_BASE.has(args.mode))
    stop(`--base goes only with --e2e-status, --merge, --audit and --release-stamp.\n${USAGE}`)
  if (args.label !== null && args.mode !== 'merge' && args.mode !== 'batch')
    stop(`--label goes only with --merge.\n${USAGE}`)
  if (argv.includes('--since-hours') && args.mode !== 'audit')
    stop(`--since-hours goes only with --audit.\n${USAGE}`)
  if (argv.includes('--max-minutes') && args.mode !== 'release-hold')
    stop(`--max-minutes goes only with --release-hold.\n${USAGE}`)
  if (args.minutes > MAX_RELEASE_HOLD_MINUTES)
    stop(`--max-minutes goes up to ${MAX_RELEASE_HOLD_MINUTES}.\n${USAGE}`)
  if (args.specs.length > 0 && args.reason !== null)
    stop(`Give --e2e or --no-e2e, not both.\n${USAGE}`)
  if (args.mode === 'merge' && args.e2eGiven && args.specs.length === 0)
    stop(`--e2e needs at least one spec file.\n${USAGE}`)
  if (args.mode === 'merge' && args.reason !== null && !args.reason.trim())
    stop(`--no-e2e needs a reason.\n${USAGE}`)
  return args
}

async function prAtHead(root) {
  const pr = await currentPr({ cwd: root })
  if (!pr) stop('This branch has no pull request yet. Open the PR first, then record its e2e run.')
  const head = await git(exec, root, ['rev-parse', 'HEAD'])
  if (pr.headRefOid !== head)
    stop(
      `HEAD ${head} is not the head of PR #${pr.number} (${pr.headRefOid}). Push this branch first, or wait a moment if you just did.`
    )
  return { pr, head }
}

// ADR-0056
async function recordE2e(root, given) {
  if (given.length === 0) stop(`--e2e needs at least one spec file.\n${USAGE}`)
  const resolved = await resolveE2eEntries(root, given)
  if (resolved.why) stop(resolved.why)
  const specs = resolved.entries
  const cannot = await whyNotReady(root)
  if (cannot) stop(`Cannot run e2e: ${cannot}.`)
  const { pr, head } = await prAtHead(root)
  const depsMatch = nodeModulesMatchLock(root)
  console.log(
    depsMatch
      ? 'Running the e2e specs, with the CI checks and every unit test beside them …'
      : 'node_modules does not match package-lock.json, so only the e2e specs run, and the merger verifies the rest (`npm ci`, then `npm run rebuild`, reinstalls it).'
  )
  const verifying = depsMatch
    ? verify(root).catch((error) => notReady(head, `could not run: ${error.message}`))
    : null
  const outcome = await runE2eSpecs(root, specs)
  if (outcome.why) stop(`The e2e run does not count: ${outcome.why}. Nothing recorded.`)
  const verified = await verifying
  const after = await git(exec, root, ['rev-parse', 'HEAD'])
  if (after !== head || !(await isClean(exec, root)))
    stop('The checkout changed while the specs ran; nothing recorded. Run them again.')
  const depsChanged = verified && !nodeModulesMatchLock(root)
  const url = await postE2eRecord({
    pr: pr.number,
    head,
    specs,
    skipped: outcome.skipped,
    verified: verified && !depsChanged ? verifiedRecordOf(verified, head) : null,
    cwd: root
  })
  const skippedNote =
    outcome.skipped.length > 0 ? `, ${outcome.skipped.length} test(s) skipped and listed` : ''
  const cases = specs.filter((s) => s !== specOfEntry(s)).length
  const what = `${specs.length - cases} whole e2e spec(s) and ${cases} picked case(s)`
  console.log(`Recorded ${what} passing on ${head}${skippedNote}: ${url}`)
  if (!verified) return
  if (depsChanged)
    console.log(
      'node_modules changed while the CI checks and unit tests ran, so the record leaves them out and the merger verifies them.'
    )
  else if (!verified.ok)
    console.log(
      `${formatVerify(verified)}\nThe CI checks or unit tests failed on it, so the merger will verify it again and send it back unless that is fixed.`
    )
  else
    console.log(
      `The CI checks and every unit test passed on it too: handed in alone while it holds ${pr.baseRefName}'s tip, it merges without verifying again.`
    )
}

async function recordNoE2e(root, reason) {
  if (!reason.trim()) stop(`--no-e2e needs a reason.\n${USAGE}`)
  const { pr, head } = await prAtHead(root)
  const url = await postE2eRecord({ pr: pr.number, head, reason: reason.trim(), cwd: root })
  console.log(`Recorded why no e2e runs for ${head}: ${url}`)
}

async function e2eStatus(root, givenBase) {
  const pr = await currentPr({ cwd: root })
  if (!pr) stop('This branch has no pull request yet.')
  const base = givenBase ?? pr.baseRefName
  await git(exec, root, ['fetch', '--quiet', 'origin', base, `pull/${pr.number}/head`])
  const record = await readE2eRecord({ pr: pr.number, cwd: root })
  const verdict = await e2eRecordHolds({
    record,
    head: pr.headRefOid,
    baseRef: `origin/${base}`,
    cwd: root
  })
  if (!verdict.holds) stop(`PR #${pr.number}: no e2e record counts: ${verdict.why}.`)
  const what = record.specs ? `specs ${record.specs.join(', ')}` : `no e2e: ${record.reason}`
  const checks = recordCoversVerify(record)
    ? ' It holds the CI checks and every unit test passing on that commit too.'
    : ''
  console.log(`PR #${pr.number}: the e2e record on ${record.head} counts (${what}).${checks}`)
}

async function main(argv) {
  const args = parseArgs(argv)
  if (args.mode === 'help') return console.log(USAGE)
  const root = await git(exec, process.cwd(), ['rev-parse', '--show-toplevel'])
  if (args.mode === 'verify') {
    const result = await verify(root)
    console.log(formatVerify(result))
    if (!result.ok) process.exitCode = 1
  }
  if (args.mode === 'e2e') await recordE2e(root, args.specs)
  if (args.mode === 'no-e2e') await recordNoE2e(root, args.reason)
  if (args.mode === 'e2e-status') await e2eStatus(root, args.base)
  if (!MERGER_MODES.has(args.mode)) return
  if (RUNS_FROM_COPY.has(args.mode)) {
    const status = await relaunchFromCopy({ root, argv, self: SELF })
    if (status !== null) {
      process.exitCode = status
      return
    }
  }
  const base = args.base ?? DEFAULT_BASE
  const label = args.label ?? DEFAULT_LABEL
  if (args.mode === 'merge')
    await mergeCommand({
      root,
      prs: args.prs,
      base,
      label,
      specs: args.specs,
      reason: args.reason,
      self: SELF
    })
  if (args.mode === 'batch') await batchCommand({ root, base, label })
  if (args.mode === 'audit') await auditCommand({ root, base, hours: args.hours })
  if (args.mode === 'release-hold') await releaseHoldCommand({ root, minutes: args.minutes })
  if (args.mode === 'release-stamp') await releaseStampCommand({ root, sha: args.sha, base })
  if (args.mode === 'release-end') await releaseEndCommand({ root })
}

function stopChildren() {
  stopCopies()
  stopRunningScripts()
  stopExecChildren()
  releaseHeldLock()
}

const argv = process.argv.slice(2)
const endedOnPurpose = argv.includes('--release-hold')

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
  process.on(signal, () => {
    stopChildren()
    if (endedOnPurpose && signal === 'SIGTERM') console.log('The release gave the merge lock back.')
    process.exit(endedOnPurpose && signal === 'SIGTERM' ? 0 : 1)
  })

try {
  await main(argv)
} catch (error) {
  stopChildren()
  console.error(error instanceof Stop ? error.message : error)
  process.exitCode = 1
}
