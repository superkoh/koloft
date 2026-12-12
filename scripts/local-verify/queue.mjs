import fs from 'node:fs'
import path from 'node:path'

export const OUTCOME = {
  merged: 'merged',
  rejected: 'rejected',
  stopped: 'stopped',
  left: 'left',
  closed: 'closed',
  unlabelled: 'unlabelled'
}
const FINAL = new Set([
  OUTCOME.merged,
  OUTCOME.rejected,
  OUTCOME.stopped,
  OUTCOME.left,
  OUTCOME.closed,
  OUTCOME.unlabelled
])

function handedFile(folder, pr) {
  return path.join(folder, 'handed', `${pr}.json`)
}

export function writeHanded(folder, { pr, head, specs, reason }) {
  const file = handedFile(folder, pr)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(specs ? { head, specs } : { head, reason }))
}

export function readHanded(folder, pr) {
  try {
    return JSON.parse(fs.readFileSync(handedFile(folder, pr), 'utf8'))
  } catch {
    return null
  }
}

export function dropHanded(folder, pr) {
  fs.rmSync(handedFile(folder, pr), { force: true })
}

function resultsFile(folder) {
  return path.join(folder, 'results.jsonl')
}

export function recordResult(
  folder,
  { pr, outcome, why = null, note = null, batch = null },
  now = new Date()
) {
  fs.mkdirSync(folder, { recursive: true })
  fs.appendFileSync(
    resultsFile(folder),
    `${JSON.stringify({ at: now.toISOString(), pr, outcome, why, ...(note && { note }), batch })}\n`
  )
}

export function latestResult(folder, pr, since) {
  let text
  try {
    text = fs.readFileSync(resultsFile(folder), 'utf8')
  } catch {
    return null
  }
  let latest = null
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    let r
    try {
      r = JSON.parse(line)
    } catch {
      continue
    }
    if (r.pr === pr && r.at >= since) latest = r
  }
  return latest
}

export async function outcomeOf({ pr, label, since, folder, github }) {
  const p = await github.pr(pr)
  const result = latestResult(folder, pr, since)
  if (p.state === 'MERGED')
    return result?.outcome === OUTCOME.merged ? result : { outcome: OUTCOME.merged }
  if (p.state === 'CLOSED') return { outcome: OUTCOME.closed, why: 'the PR was closed' }
  if (result && FINAL.has(result.outcome)) return result
  if (!p.labels.some((l) => l.name === label))
    return {
      outcome: OUTCOME.unlabelled,
      why: `someone took the ${label} label off without a result here`
    }
  return null
}
