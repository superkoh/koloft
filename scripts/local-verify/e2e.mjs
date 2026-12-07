import { exec, git, gitSucceeds } from './exec.mjs'

export const E2E_RECORD_MARK = 'local-verify-e2e'
export const TRUSTED_COMMENT_AUTHOR = 'OWNER'
const NO_PULL_REQUEST = /no pull requests found/ // PLATFORM§32
const MERGE_TREE_FOUND_CONFLICTS = 1

function escapeForHtmlComment(json) {
  return json.replace(/</g, '\\u003c').replace(/>/g, '\\u003e')
}

export function e2eCommentBody({ head, specs, reason }) {
  const record = specs ? { head, specs } : { head, reason }
  const human = specs
    ? `local-verify: these e2e specs passed on ${head}:\n${specs.map((s) => `- \`${s}\``).join('\n')}`
    : `local-verify: no e2e run for ${head}. Reason: ${reason}`
  return `${human}\n\n<!-- ${E2E_RECORD_MARK} ${escapeForHtmlComment(JSON.stringify(record))} -->\n`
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

export function whyE2eRunFallsShort(stats) {
  if (!stats) return 'Playwright wrote no report'
  if (stats.unexpected > 0) return `${stats.unexpected} test(s) failed`
  if (stats.skipped > 0) return `${stats.skipped} test(s) were skipped, so they did not run`
  if (stats.expected + stats.flaky === 0) return 'no test ran'
  return null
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

export async function postE2eRecord({ pr, head, specs, reason, cwd, run = exec }) {
  const r = await run('gh', ['pr', 'comment', String(pr), '--body-file', '-'], {
    cwd,
    input: e2eCommentBody({ head, specs, reason })
  })
  if (r.status !== 0) throw new Error(`could not comment on #${pr}: ${r.stderr.trim()}`)
  return r.stdout.trim()
}

async function isCleanMergeOfBase(run, cwd, commit, baseRef) {
  const parents = (await git(run, cwd, ['rev-list', '--parents', '-n', '1', commit]))
    .split(' ')
    .slice(1)
  if (parents.length !== 2) return `${commit} is not a merge of ${baseRef}`
  const [ours, theirs] = parents
  if (!(await gitSucceeds(run, cwd, ['merge-base', '--is-ancestor', theirs, baseRef])))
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
  if (!(await gitSucceeds(run, cwd, ['merge-base', '--is-ancestor', record.head, head])))
    return { holds: false, why: `${record.head} is no longer in the history of ${head}` }
  const chain = (
    await git(run, cwd, ['rev-list', '--first-parent', `${record.head}..${head}`])
  ).split('\n')
  const oldest = chain[chain.length - 1]
  const oldestParent = await git(run, cwd, ['rev-parse', `${oldest}^1`])
  if (oldestParent !== record.head)
    return { holds: false, why: `${head} does not lead back to ${record.head} on its own line` }
  for (const commit of chain) {
    const why = await isCleanMergeOfBase(run, cwd, commit, baseRef)
    if (why) return { holds: false, why }
  }
  return { holds: true }
}
