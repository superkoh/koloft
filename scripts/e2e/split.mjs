import fs from 'node:fs'
import path from 'node:path'

const HELPERS_ONLY_THIS_MAC_CAN_SERVE = [
  path.join('helpers', 'docker.ts'),
  path.join('helpers', 'screenCompare.ts')
]
const READS_REAL_ACCOUNTS = /\bKOLOFT_SMOKE_|\bHAVE_REAL_/
const RELATIVE_IMPORT = /(?:from|import|import\(|require\()\s*['"](\.{1,2}\/[^'"]+)['"]/g
const IMPORT_SUFFIXES = ['', '.ts', '.tsx', '.js', '.mjs', '/index.ts']
const RUNNER_SWITCH = /process\.env\.(KOLOFT_[A-Z0-9_]+)|['"](KOLOFT_[A-Z0-9_]+)['"]/g
const FOLDERS_THE_APP_RUNS_NOT_THE_RUNNER = new Set(['fixtures'])

export function realAccountsGiven(env) {
  return Object.entries(env).some(([k, v]) => k.startsWith('KOLOFT_SMOKE_') && v)
}

function resolveImport(from, spec) {
  const base = path.resolve(path.dirname(from), spec.replace(/\.js$/, ''))
  return (
    IMPORT_SUFFIXES.map((s) => base + s).find((f) => fs.existsSync(f) && fs.statSync(f).isFile()) ??
    null
  )
}

function importsIn(testDir, file, cache) {
  if (!cache.has(file))
    cache.set(
      file,
      [...fs.readFileSync(file, 'utf8').matchAll(RELATIVE_IMPORT)]
        .map((m) => resolveImport(file, m[1]))
        .filter((f) => f && f.startsWith(testDir + path.sep))
    )
  return cache.get(file)
}

function reaches(testDir, file, targets, cache) {
  const seen = new Set()
  const queue = [file]
  while (queue.length > 0) {
    const next = queue.pop()
    if (targets.has(next)) return true
    if (seen.has(next)) continue
    seen.add(next)
    queue.push(...importsIn(testDir, next, cache))
  }
  return false
}

// ADR-0057
export function splitFiles(testDir, files, realAccounts) {
  const targets = new Set(HELPERS_ONLY_THIS_MAC_CAN_SERVE.map((h) => path.join(testDir, h)))
  const cache = new Map()
  const here = []
  const vm = []
  for (const file of files) {
    const full = path.join(testDir, file)
    const stays =
      reaches(testDir, full, targets, cache) ||
      (realAccounts && READS_REAL_ACCOUNTS.test(fs.readFileSync(full, 'utf8')))
    ;(stays ? here : vm).push(file)
  }
  return { here, vm }
}

export function runnerSwitches(testDir) {
  const names = new Set()
  for (const entry of fs.readdirSync(testDir, { recursive: true })) {
    const top = entry.split(path.sep)[0]
    if (FOLDERS_THE_APP_RUNS_NOT_THE_RUNNER.has(top) || !/\.(ts|tsx|js|mjs)$/.test(entry)) continue
    for (const m of fs.readFileSync(path.join(testDir, entry), 'utf8').matchAll(RUNNER_SWITCH)) {
      const name = m[1] ?? m[2]
      if (!name.startsWith('KOLOFT_SMOKE_')) names.add(name)
    }
  }
  return names
}

export function mergeReports(reports) {
  const present = reports.filter(Boolean)
  if (present.length === 0) return null
  const merged = {
    ...present[0],
    suites: present.flatMap((r) => r.suites ?? []),
    errors: present.flatMap((r) => r.errors ?? [])
  }
  const stats = present.map((r) => r.stats).filter(Boolean)
  if (stats.length > 0) {
    const start = Math.min(...stats.map((s) => Date.parse(s.startTime)))
    const end = Math.max(...stats.map((s) => Date.parse(s.startTime) + s.duration))
    merged.stats = { startTime: new Date(start).toISOString(), duration: end - start }
    for (const key of ['expected', 'unexpected', 'flaky', 'skipped'])
      merged.stats[key] = stats.reduce((n, s) => n + (s[key] ?? 0), 0)
  }
  return merged
}
