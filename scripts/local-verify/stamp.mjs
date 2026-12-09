import { exec, git } from './exec.mjs'

export const STAMP_CONTEXT = 'local-verify'
export const STAMP_DESCRIPTION_MAX_CHARS = 140 // PLATFORM§32
const SHORT_SHA = 7

export function stampDescription({ batch, batches, base, checks, e2e, fromPrRecord = false }) {
  const text = [
    `batch ${batch}/${batches} of ${base.slice(0, SHORT_SHA)}`,
    `checks ${checks}`,
    fromPrRecord ? 'unit all, both by the PR record' : 'unit all',
    `e2e ${e2e}`
  ].join(' · ')
  const chars = [...text]
  if (chars.length <= STAMP_DESCRIPTION_MAX_CHARS) return text
  return `${chars.slice(0, STAMP_DESCRIPTION_MAX_CHARS - 1).join('')}…`
}

async function holdsVerifiedContent(run, cwd, sha, verified, batchBase) {
  if (sha === verified.head) return true
  if (!batchBase) return false
  const tree = await git(run, cwd, ['rev-parse', `${sha}^{tree}`])
  const verifiedTrees = await git(run, cwd, [
    'log',
    '--first-parent',
    '--format=%T',
    `${batchBase}..${verified.head}`
  ])
  return verifiedTrees.split('\n').includes(tree)
}

// ADR-0056
export async function stamp({ sha, verified, batchBase, description, cwd, run = exec }) {
  if (!verified?.ok) throw new Error(`refusing to stamp ${sha}: its verification did not pass`)
  if (!(await holdsVerifiedContent(run, cwd, sha, verified, batchBase)))
    throw new Error(
      `refusing to stamp ${sha}: its files are not those of ${verified.head}, nor of a step of the batch from ${batchBase} to it`
    )
  const r = await run(
    'gh',
    [
      'api',
      '-X',
      'POST',
      `repos/{owner}/{repo}/statuses/${sha}`,
      '-f',
      'state=success',
      '-f',
      `context=${STAMP_CONTEXT}`,
      '-f',
      `description=${description}`
    ],
    { cwd }
  )
  if (r.status !== 0) throw new Error(`could not stamp ${sha}: ${r.stderr.trim()}`)
}
