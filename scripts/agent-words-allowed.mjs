import fs from 'node:fs'
import path from 'node:path'

export const ALLOWED = 'scripts/agent-words-allowed.json'
export const MARKER = String.raw`(?:ADR-\d{4}|AGY§\d+|CC§\d+|CODEX§\d+|PLATFORM§\d+)`
export const MARKER_COMMENT = new RegExp(
  String.raw`\{?\s*\/\*\s*${MARKER}(?:\s+${MARKER})*\s*\*\/\s*\}?|\/\/\s*${MARKER}(?:\s+${MARKER})*\s*$`,
  'g'
)
const CITES_AN_ISSUE_OR_AN_ADR = /#\d+|ADR-\d{4}/

export const lineKey = (text) => text.replace(MARKER_COMMENT, '').trim().replace(/\s+/g, ' ')

function whatIsWrongWith(entry) {
  if (typeof entry?.file !== 'string' || typeof entry.text !== 'string')
    return 'it needs a "file" and the whole line as "text"'
  if (typeof entry.namesAnAgent !== 'boolean')
    return '"namesAnAgent" must be true (the line names an agent) or false (a false hit)'
  if (typeof entry.reason !== 'string' || entry.reason.trim() === '') return 'it needs a "reason"'
  if (entry.namesAnAgent && !CITES_AN_ISSUE_OR_AN_ADR.test(entry.reason))
    return 'a line that names an agent needs a reason that cites the issue it waits for or the ADR that keeps it'
  return undefined
}

export function readAllowed(root) {
  const file = path.join(root, ALLOWED)
  if (!fs.existsSync(file)) return { allowed: [] }
  let allowed
  try {
    allowed = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (e) {
    return { error: `cannot read ${ALLOWED} (${e.message}); fix the file, then run again.` }
  }
  if (!Array.isArray(allowed)) return { error: `${ALLOWED} must hold a list of entries.` }
  for (const entry of allowed) {
    const wrong = whatIsWrongWith(entry)
    if (wrong) return { error: `${ALLOWED}: ${JSON.stringify(entry)}: ${wrong}.` }
  }
  return { allowed }
}

export const namingEntriesOf = (allowed, file) =>
  allowed.filter((a) => a.namesAnAgent && a.file === file)
