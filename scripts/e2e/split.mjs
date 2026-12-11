import fs from 'node:fs'
import path from 'node:path'

const HELPERS_THAT_KEEP_A_FILE_ON_THIS_MAC = [
  { helper: path.join('helpers', 'docker.ts'), why: 'the Docker lab' },
  { helper: path.join('helpers', 'screenCompare.ts'), why: 'screen baselines' }
]
const READS_REAL_ACCOUNTS = /\bKOLOFT_SMOKE_|\bHAVE_REAL_/
const RELATIVE_IMPORT = /(?:from|import\()\s*['"](\.{1,2}\/[^'"]+)['"]/g
const IMPORT_SUFFIXES = ['', '.ts', '.tsx', '.js', '.mjs', '/index.ts']

export function realAccountsGiven(env) {
  return Object.entries(env).some(([k, v]) => k.startsWith('KOLOFT_SMOKE_') && v)
}

function resolveImport(from, spec) {
  const base = path.resolve(path.dirname(from), spec)
  return (
    IMPORT_SUFFIXES.map((s) => base + s).find((f) => fs.existsSync(f) && fs.statSync(f).isFile()) ??
    null
  )
}

export function importClosure(file) {
  const seen = new Set()
  const queue = [path.resolve(file)]
  while (queue.length > 0) {
    const next = queue.pop()
    if (seen.has(next)) continue
    seen.add(next)
    for (const m of fs.readFileSync(next, 'utf8').matchAll(RELATIVE_IMPORT)) {
      const found = resolveImport(next, m[1])
      if (found) queue.push(found)
    }
  }
  return seen
}

// ADR-0057
export function whyOnThisMac(testDir, file, { realAccounts }) {
  const full = path.join(testDir, file)
  const closure = importClosure(full)
  for (const { helper, why } of HELPERS_THAT_KEEP_A_FILE_ON_THIS_MAC)
    if (closure.has(path.join(testDir, helper))) return why
  if (realAccounts && READS_REAL_ACCOUNTS.test(fs.readFileSync(full, 'utf8')))
    return 'real accounts'
  return null
}

export function splitFiles(testDir, files, opts) {
  const here = []
  const vm = []
  for (const file of files) (whyOnThisMac(testDir, file, opts) ? here : vm).push(file)
  return { here, vm }
}

export function mergeReports(reports) {
  const present = reports.filter(Boolean)
  if (present.length === 0) return null
  const [first, ...rest] = present
  const merged = {
    ...first,
    suites: present.flatMap((r) => r.suites ?? []),
    errors: present.flatMap((r) => r.errors ?? [])
  }
  if (first.stats) {
    merged.stats = { ...first.stats }
    for (const r of rest)
      for (const key of ['expected', 'unexpected', 'flaky', 'skipped'])
        merged.stats[key] = (merged.stats[key] ?? 0) + (r.stats?.[key] ?? 0)
  }
  return merged
}
