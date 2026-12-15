import fs from 'node:fs'
import path from 'node:path'
import { depsState, failureNote, worktreeOf } from './worktree-deps-state.mjs'
import { CI_CHECKS as CHECKS, runNpmScript } from './dev-checks.mjs'
import { refuseUnquotedGlobs } from './unquoted-globs.mjs'

const CHECK_TIMEOUT_MS = 100_000
const OUTPUT_TAIL_LINES = 30
const NODE_CANNOT_LOAD_A_PACKAGE = /ERR_MODULE_NOT_FOUND|^Error: Cannot find (module|package)/m
const GIT_OPTIONS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace'])
const GH_REPO_OPTIONS = new Set(['-R', '--repo'])
const MERGE_OPTIONS_WITH_VALUE = new Set([
  ...GH_REPO_OPTIONS,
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
const ONE_PLAIN_WORD = /^[\w./:#-]+$/
const RUNS_THE_NEXT_WORD = new Set(['command', 'env', 'exec'])
const REDIRECT = /^\d*[<>]|^\\$/
const BARE_REDIRECT = /^\d*[<>]+$/

function repoIn(words, i) {
  const word = words[i]
  if (GH_REPO_OPTIONS.has(word)) return words[i + 1]
  if (word.startsWith('--repo=')) return word.slice('--repo='.length)
  if (word.startsWith('-R') && word.length > 2) return word.slice(2)
  return undefined
}

function whatItDoes(words) {
  let i = 0
  let repo
  for (; /^\w+=/.test(words[i] ?? '') || RUNS_THE_NEXT_WORD.has(words[i]); i++)
    if (words[i].startsWith('GH_REPO=')) repo = words[i].slice('GH_REPO='.length)
  if (words[i] === 'koloft') i++
  const tool = path.basename(words[i++] ?? '')
  if (tool !== 'git' && tool !== 'gh') return {}
  const takesValue = tool === 'git' ? GIT_OPTIONS_WITH_VALUE : GH_REPO_OPTIONS
  for (; words[i]?.startsWith('-'); i += takesValue.has(words[i]) ? 2 : 1)
    if (tool === 'gh') repo = repoIn(words, i) ?? repo
  if (tool === 'git') return { push: words[i] === 'push' }
  if (words[i] !== 'pr') return {}
  if (words[i + 1] === 'create' || words[i + 1] === 'new') return { push: true }
  if (words[i + 1] !== 'merge' || words.some((w) => MERGES_NOTHING.has(w))) return {}
  let selector
  for (i += 2; i < words.length; i++) {
    if (REDIRECT.test(words[i])) {
      if (BARE_REDIRECT.test(words[i])) i++
      continue
    }
    if (!words[i].startsWith('-')) {
      selector ??= words[i]
      continue
    }
    repo = repoIn(words, i) ?? repo
    if (MERGE_OPTIONS_WITH_VALUE.has(words[i])) i++
  }
  return { merge: { selector, repo } }
}

function commandsIn(line) {
  const unquoted = line.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, (quoted) => {
    const inner = quoted.slice(1, -1)
    return ONE_PLAIN_WORD.test(inner) ? inner : 'Q'
  })
  return unquoted
    .replace(/\\\n/g, ' ')
    .split(/&&|\|\||[;|&()\n]/)
    .map((segment) => segment.trim().split(/\s+/))
}

let notes = []

// CC§19 CODEX§27

function pass(reason) {
  const said = [...notes, ...(reason ? [`Push checks skipped: ${reason}`] : [])].join('\n')
  if (said)
    console.log(
      JSON.stringify({
        systemMessage: said,
        hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: said }
      })
    )
  process.exit(0)
}

function stop(why, lines) {
  console.error(`Stopped before it reached GitHub, ${why}:\n\n${[...lines, ...notes].join('\n\n')}`)
  process.exit(2)
}
const UNTIL_INSTALLED = "until this worktree's node_modules is installed"

const input = JSON.parse(fs.readFileSync(0, 'utf8'))
const command = input.tool_input?.command ?? ''
refuseUnquotedGlobs(command)
const commands = commandsIn(command).map(whatItDoes)
const merges = commands.map((c) => c.merge).filter(Boolean)
const pushes = commands.some((c) => c.push)
if (!pushes && merges.length === 0) pass()

const worktree = worktreeOf(input.cwd ?? process.cwd())
const checkout = worktree.root
if (!checkout || !fs.existsSync(path.join(checkout, 'scripts', 'push-checks.mjs'))) pass()
if (merges.length > 0) {
  const { checkMerges } = await import('./merge-gate.mjs')
  const checked = await checkMerges(merges, checkout)
  notes = checked.notes
  if (checked.stops.length > 0) stop('because no local verification covers it', checked.stops)
}
if (!pushes) pass()
const deps = depsState(worktree)
if (deps === 'installing')
  stop(UNTIL_INSTALLED, [
    `It is still being installed (log: ${worktree.log}). Wait for it to finish, then try again.`
  ])
if (deps === 'failed') stop(UNTIL_INSTALLED, [failureNote(worktree)])
if (!fs.existsSync(path.join(checkout, 'node_modules')))
  pass('this checkout has no node_modules yet.')

function couldNotCheck({ script, findsProblemsWith }, r) {
  const cmd = `\`npm run ${script}\``
  if (r.error) return `${cmd} could not start (${r.error.message}).`
  if (r.signal) return `${cmd} did not finish in ${CHECK_TIMEOUT_MS / 1000} s.`
  if (NODE_CANNOT_LOAD_A_PACKAGE.test(r.output))
    return `${cmd} could not run: node_modules looks incomplete.`
  if (!findsProblemsWith.includes(r.status)) return `${cmd} broke (exit ${r.status}).`
  return null
}

const results = await Promise.all(
  CHECKS.map((c) => runNpmScript(c.script, checkout, CHECK_TIMEOUT_MS))
)
const failures = []
const skipped = []
for (const [i, r] of results.entries()) {
  if (r.status === 0) continue
  const check = CHECKS[i]
  const reason = couldNotCheck(check, r)
  if (reason) {
    skipped.push(reason)
    continue
  }
  const tail = r.output.trim().split('\n').slice(-OUTPUT_TAIL_LINES).join('\n')
  failures.push(`\`npm run ${check.script}\` failed: ${check.fix}.\n${tail}`)
}
if (failures.length > 0)
  stop(
    'because these checks fail, and the local verification before the merge runs them again (the files on disk were checked, uncommitted ones too)',
    [...failures, ...skipped]
  )
pass(skipped.join(' '))
