import { exec } from './exec.mjs'

export const STAMP_CONTEXT = 'local-verify'
export const STAMP_DESCRIPTION_MAX_CHARS = 140 // PLATFORM§32
const SHORT_SHA = 7

export function stampDescription({ batch, batches, base, checks, unit = 'all', e2e }) {
  const text = [
    `batch ${batch}/${batches} of ${base.slice(0, SHORT_SHA)}`,
    `checks ${checks}`,
    `unit ${unit}`,
    `e2e ${e2e}`
  ].join(' · ')
  const chars = [...text]
  if (chars.length <= STAMP_DESCRIPTION_MAX_CHARS) return text
  return `${chars.slice(0, STAMP_DESCRIPTION_MAX_CHARS - 1).join('')}…`
}

// ADR-0056
export async function stamp({ sha, verified, description, cwd, run = exec }) {
  if (!verified?.ok) throw new Error(`refusing to stamp ${sha}: its verification did not pass`)
  if (verified.head !== sha)
    throw new Error(
      `refusing to stamp ${sha}: the verification that passed was of ${verified.head}`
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
