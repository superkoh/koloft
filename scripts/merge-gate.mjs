import { execFile } from 'node:child_process'
import { STAMP_CONTEXT } from './local-verify/stamp.mjs'

// ADR-0056 PLATFORM§32

const MAIN = 'main'
const GITHUB_ANSWER_MS = 5_000
const SHORT_SHA = 7
const CI_WORKFLOW = 'ci.yml'
const RUNS_TO_LOOK_AT = 10
const RUN_ENDINGS_THAT_SAY_NOTHING = new Set(['cancelled', 'skipped'])
const GITHUB_REPO_IN_URL = /github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/
const REPO_OF_PR_URL = /github\.com\/([^/]+\/[^/]+)\/pull\/\d+/

const gh = (args, cwd, deadline) => run('gh', args, cwd, deadline)

function run(tool, args, cwd, deadline) {
  return new Promise((resolve, reject) => {
    execFile(
      tool,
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
  const pr = JSON.parse(
    await gh(
      [
        'pr',
        'view',
        ...(selector ? [selector] : []),
        ...(repo ? ['--repo', repo] : []),
        '--json',
        'number,url,baseRefName,headRefOid'
      ],
      cwd,
      deadline
    )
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
  const origin = await run('git', ['remote', 'get-url', 'origin'], cwd, deadline).catch(() => '')
  const thisRepo = GITHUB_REPO_IN_URL.exec(origin.trim())?.[1]
  if (!thisRepo)
    return {
      stops: [],
      notes: [
        `Merge check skipped: the origin remote (${origin.trim() || 'none'}) is not a github.com address. GitHub's own rules still stop a merge that is not verified.`
      ]
    }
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
