import fs from 'node:fs'
import path from 'node:path'
import { depsState, failureNote, worktreeOf } from './worktree-deps-state.mjs'
import { CI_CHECKS as CHECKS, runNpmScript } from './dev-checks.mjs'
import { checkMerges, mergeTarget } from './merge-gate.mjs'

const CHECK_TIMEOUT_MS = 100_000
const OUTPUT_TAIL_LINES = 30
const NODE_CANNOT_LOAD_A_PACKAGE = /ERR_MODULE_NOT_FOUND|^Error: Cannot find (module|package)/m
const GIT_OPTIONS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace'])
const GH_OPTIONS_WITH_VALUE = new Set(['-R', '--repo'])
const ONE_PLAIN_WORD = /^[\w./:#-]+$/

function startsPushOrPr(words) {
  let i = 0
  while (/^\w+=/.test(words[i] ?? '')) i++
  if (words[i] === 'koloft') i++
  const tool = words[i++]
  if (tool !== 'git' && tool !== 'gh') return false
  const takesValue = tool === 'git' ? GIT_OPTIONS_WITH_VALUE : GH_OPTIONS_WITH_VALUE
  while (words[i]?.startsWith('-')) i += takesValue.has(words[i]) ? 2 : 1
  if (tool === 'git') return words[i] === 'push'
  return words[i] === 'pr' && (words[i + 1] === 'create' || words[i + 1] === 'new')
}

function commandsIn(line) {
  const unquoted = line.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, (quoted) => {
    const inner = quoted.slice(1, -1)
    return ONE_PLAIN_WORD.test(inner) ? inner : 'Q'
  })
  return unquoted.split(/&&|\|\||[;|&()\n]/).map((segment) => segment.trim().split(/\s+/))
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
const commands = commandsIn(input.tool_input?.command ?? '')
const merges = commands.map(mergeTarget).filter(Boolean)
const pushes = commands.some(startsPushOrPr)
if (!pushes && merges.length === 0) pass()

const worktree = worktreeOf(input.cwd ?? process.cwd())
const checkout = worktree.root
if (!checkout || !fs.existsSync(path.join(checkout, 'scripts', 'push-checks.mjs'))) pass()
if (merges.length > 0) {
  const checked = await checkMerges(merges, checkout)
  if (checked.stops.length > 0) stop('because no local verification covers it', checked.stops)
  notes = checked.notes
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
