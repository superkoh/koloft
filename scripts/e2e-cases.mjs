import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { changedLines, pickCases } from './e2e/cases.mjs'

const ROOT = path.resolve(import.meta.dirname, '..')
const E2E_DIR = 'test/e2e'
const SPEC = /\.spec\.ts$/
const DEFAULT_BASE = 'origin/main'

const USAGE = `Usage:
  node scripts/e2e-cases.mjs [--base <ref>]
      print the e2e cases (<spec>:<line>) this branch's edits to ${E2E_DIR}/*.spec.ts reach,
      against where it left <ref> (default ${DEFAULT_BASE}), uncommitted edits too
  node scripts/e2e-cases.mjs --uses <word> [--uses <word>]... [<spec>...]
      print the cases of these specs (default: every spec) whose code uses one of the words
Each picked line goes to stdout, ready for node scripts/local-verify.mjs --e2e; why, to stderr.
A change to code every case of a group runs picks one case of the group, as a sample.`

function fail(message) {
  console.error(message)
  process.exit(2)
}

function git(args) {
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 })
  if (r.status !== 0) fail(`git ${args.join(' ')} failed: ${r.stderr.trim()}`)
  return r.stdout
}

function parseArgs(argv) {
  const args = { base: DEFAULT_BASE, words: [], specs: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--help' || a === '-h') {
      console.log(USAGE)
      process.exit(0)
    } else if (a === '--base' || a === '--uses') {
      const value = argv[++i]
      if (value === undefined || value === '') fail(`${a} needs a value.\n${USAGE}`)
      if (a === '--base') args.base = value
      else args.words.push(value)
    } else if (!a.startsWith('-')) args.specs.push(path.relative(ROOT, path.resolve(a)))
    else fail(`Unknown argument: ${a}\n${USAGE}`)
  }
  if (args.specs.length > 0 && args.words.length === 0) fail(`Spec files go with --uses.\n${USAGE}`)
  return args
}

function report(spec, result) {
  for (const line of result.lines) console.log(`${spec}:${line}`)
  console.error(`${spec}: ${result.lines.length} of ${result.total} cases`)
  for (const line of result.lines) console.error(`  :${line}  ${result.why.get(line)}`)
  for (const s of result.samples)
    console.error(
      `  ${s.where} (${s.cases} cases): ${s.why}; every case there runs it, so :${s.sample} stands for them. Add one case for each kind of tab the change reaches.`
    )
}

function byEdits(base) {
  const from = git(['merge-base', 'HEAD', base]).trim()
  const diffArgs = ['--no-renames', '--no-ext-diff', '--no-color', '--diff-filter=d', from]
  const changed = changedLines(
    git(['diff', ...diffArgs, '--src-prefix=a/', '--dst-prefix=b/', '--', E2E_DIR])
  )
  const lines = (args) => git(args).split('\n').filter(Boolean)
  const files = [
    ...lines(['diff', '--name-only', ...diffArgs, '--', E2E_DIR]),
    ...lines(['ls-files', '--others', '--exclude-standard', '--', E2E_DIR])
  ]
  const others = []
  for (const file of files) {
    if (!SPEC.test(file)) {
      const shown = file.includes('-snapshots/') ? `${path.dirname(file)}/` : file
      if (!others.includes(shown)) others.push(shown)
      continue
    }
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8')
    const everyLine = { added: src.split('\n').map((_, i) => i + 1), removed: [] }
    report(file, pickCases(src, changed.get(file) ?? everyLine))
  }
  if (others.length > 0)
    console.error(
      `Changed beside the specs: ${others.join(', ')}. Pick the cases that use what changed (--uses), and one for each kind of tab it reaches.`
    )
}

function byWords(words, given) {
  const specs =
    given.length > 0
      ? given
      : fs
          .readdirSync(path.join(ROOT, E2E_DIR), { recursive: true })
          .filter((f) => SPEC.test(f))
          .sort()
          .map((f) => `${E2E_DIR}/${f}`)
  for (const spec of specs) {
    const result = pickCases(fs.readFileSync(path.join(ROOT, spec), 'utf8'), { words })
    if (result.lines.length > 0) report(spec, result)
  }
}

const args = parseArgs(process.argv.slice(2))
if (args.words.length > 0) byWords(args.words, args.specs)
else byEdits(args.base)
