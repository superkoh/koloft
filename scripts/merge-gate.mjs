import { execFile } from 'node:child_process'
import { STAMP_CONTEXT } from './local-verify/stamp.mjs'

// ADR-0056 PLATFORM§32

const MAIN = 'main'
const GITHUB_ANSWER_MS = 5_000
const SHORT_SHA = 7
const CI_WORKFLOW = 'ci.yml'
const RUNS_TO_LOOK_AT = 10
const RUN_ENDINGS_THAT_SAY_NOTHING = new Set(['cancelled', 'skipped'])
const GH_REPO_OPTIONS = new Set(['-R', '--repo'])
const MERGE_OPTIONS_WITH_VALUE = new Set([
  '-R',
  '--repo',
  '-b',
  '--body',
  '-F',
  '--body-file',
  '-t',
  '--subject',
  '-A',
  '--author-email',
  '--match-head-commit'
])
const MERGES_NOTHING = new Set(['--help', '-h', '--disable-auto'])
const GITHUB_REPO_IN_URL = /github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/
const REPO_OF_PR_URL = /github\.com\/([^/]+\/[^/]+)\/pull\/\d+/

function repoIn(words, i) {
  const word = words[i]
  if (GH_REPO_OPTIONS.has(word)) return words[i + 1]
  if (word.startsWith('--repo=')) return word.slice('--repo='.length)
  if (word.startsWith('-R') && word.length > 2) return word.slice(2)
  return undefined
}

export function mergeTarget(words) {
  let i = 0
  let repo
  for (; /^\w+=/.test(words[i] ?? ''); i++)
    if (words[i].startsWith('GH_REPO=')) repo = words[i].slice('GH_REPO='.length)
  if (words[i] === 'koloft') i++
  if (words[i++] !== 'gh') return null
  while (words[i]?.startsWith('-')) {
    repo = repoIn(words, i) ?? repo
    i += GH_REPO_OPTIONS.has(words[i]) ? 2 : 1
  }
  if (words[i] !== 'pr' || words[i + 1] !== 'merge') return null
  if (words.some((w) => MERGES_NOTHING.has(w))) return null
  let selector
  for (i += 2; i < words.length; i++) {
    const word = words[i]
    if (!word.startsWith('-')) {
      selector ??= word
      continue
    }
    repo = repoIn(words, i) ?? repo
    if (MERGE_OPTIONS_WITH_VALUE.has(word)) i++
  }
  return { selector, repo }
}

function gh(args, cwd, deadline) {
  return new Promise((resolve, reject) => {
    execFile(
      'gh',
      args,
      { cwd, timeout: Math.max(deadline - Date.now(), 1), encoding: 'utf8' },
      (error, stdout, stderr) => {
        if (error)
          reject(new Error(error.killed ? 'no answer in time' : stderr.trim() || error.message))
        else resolve(stdout)
      }
    )
  })
}

function git(args, cwd) {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, encoding: 'utf8' }, (error, stdout) =>
      resolve(error ? '' : stdout.trim())
    )
  })
}

async function lastFinishedMainRun(repo, cwd, deadline) {
  const runs = JSON.parse(
    await gh(
      [
        'run',
        'list',
        '--repo',
        repo,
        '--workflow',
        CI_WORKFLOW,
        '--branch',
        MAIN,
        '--limit',
        String(RUNS_TO_LOOK_AT),
        '--json',
        'status,conclusion,url'
      ],
      cwd,
      deadline
    )
  )
  return runs.find(
    (r) => r.status === 'completed' && !RUN_ENDINGS_THAT_SAY_NOTHING.has(r.conclusion)
  )
}

async function checkOne({ selector, repo }, thisRepo, cwd, deadline) {
  const viewArgs = [
    'pr',
    'view',
    ...(selector ? [selector] : []),
    ...(repo ? ['--repo', repo] : [])
  ]
  const pr = JSON.parse(
    await gh([...viewArgs, '--json', 'number,url,baseRefName,headRefOid'], cwd, deadline)
  )
  const prRepo = REPO_OF_PR_URL.exec(pr.url)?.[1]
  if (pr.baseRefName !== MAIN || prRepo?.toLowerCase() !== thisRepo.toLowerCase()) return {}
  const sha = pr.headRefOid
  const [behind, stamp, mainRun] = await Promise.all([
    gh(['api', `repos/${prRepo}/compare/${MAIN}...${sha}`, '--jq', '.behind_by'], cwd, deadline),
    gh(
      [
        'api',
        `repos/${prRepo}/commits/${sha}/status`,
        '--jq',
        `[.statuses[] | select(.context == "${STAMP_CONTEXT}")][0].state`
      ],
      cwd,
      deadline
    ),
    lastFinishedMainRun(prRepo, cwd, deadline).catch(() => undefined)
  ])
  const n = pr.number
  const missing = []
  if (stamp.trim() !== 'success')
    missing.push(`its head commit ${sha.slice(0, SHORT_SHA)} has no passing ${STAMP_CONTEXT} stamp`)
  const behindBy = Number(behind.trim())
  if (behindBy > 0)
    missing.push(
      `it is ${behindBy} commit${behindBy === 1 ? '' : 's'} behind ${MAIN}, so a stamp made before no longer counts`
    )
  if (missing.length > 0)
    return {
      stop: `#${n} cannot merge yet: ${missing.join(', and ')}. Hand it in with \`node scripts/local-verify.mjs --merge ${n}\`: it verifies the PR on the latest ${MAIN} and merges it. Never write the ${STAMP_CONTEXT} stamp by hand.`
    }
  if (mainRun?.conclusion && mainRun.conclusion !== 'success')
    return {
      note: `The last finished CI run on ${MAIN} did not pass (${mainRun.conclusion}): ${mainRun.url}. Tell the owner.`
    }
  return {}
}

export async function checkMerges(targets, cwd) {
  const deadline = Date.now() + GITHUB_ANSWER_MS
  const thisRepo = GITHUB_REPO_IN_URL.exec(await git(['remote', 'get-url', 'origin'], cwd))?.[1]
  if (!thisRepo) return { stops: [], notes: [] }
  const results = await Promise.all(
    targets.map((t) =>
      checkOne(t, thisRepo, cwd, deadline).catch((e) => ({
        note: `Merge check skipped: GitHub could not be asked about ${t.selector ?? 'this branch'}'s pull request (${e.message.split('\n')[0]}). GitHub's own rules still stop a merge that is not verified.`
      }))
    )
  )
  return {
    stops: results.map((r) => r.stop).filter(Boolean),
    notes: results.map((r) => r.note).filter(Boolean)
  }
}
