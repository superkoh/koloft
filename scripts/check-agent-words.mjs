// ADR-0054
import fs from 'node:fs'
import path from 'node:path'
import * as prettier from 'prettier'
import {
  AGENT_LIST,
  LISTS_OF_AGENTS,
  agentFolderOf,
  byCodeUnit,
  importAgentList,
  sourceFilesUnder
} from './source-imports.mjs'
import { ALLOWED, MARKER_COMMENT, lineKey, readAllowed } from './agent-words-allowed.mjs'

const ROOT = process.cwd()
const CHECKED_FILE = /\.([cm]?[jt]sx?|css)$/
const ROUNDABOUT = [
  { label: 'Exclude<agent id type>', re: /\bExclude<\s*(?:AgentId|BackendId|SessionBackend)\b/ },
  {
    label: 'agent list[N]',
    re: /\b(?:AGENTS|AGENT_IDS|SESSION_BACKENDS)\s*(?:\[\s*\d+\s*\]|\.at\(\s*-?\d+\s*\))/
  }
]
const CANNOT_RUN = 2
const PRUNE = process.argv.includes('--prune')

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function cannotRun(why) {
  console.error(`check-agent-words: ${why}`)
  process.exit(CANNOT_RUN)
}

async function agentMatchers() {
  const { AGENTS } = await importAgentList(ROOT)
  return AGENTS.map(({ id, wordsThatNameMe: w }) => ({
    id,
    words: [
      ...w.anyCase.map((word) => ({ word, re: new RegExp(escape(word), 'i') })),
      ...w.wholeWord.map((word) => ({
        word,
        re: new RegExp(String.raw`(?<![\w-])${escape(word)}(?![\w-])`)
      })),
      ...w.quoted.map((word) => ({
        word: `'${word}'`,
        re: new RegExp(String.raw`(['"\x60])${escape(word)}\1`)
      }))
    ]
  }))
}

function hitsIn(file, text, agents, owner) {
  const foreign = agents.filter((a) => a.id !== owner).flatMap((a) => a.words)
  const hits = []
  text.split('\n').forEach((raw, i) => {
    const stripped = raw.replace(MARKER_COMMENT, '')
    const words = [
      ...foreign.filter((w) => w.re.test(stripped)).map((w) => w.word),
      ...ROUNDABOUT.filter((r) => r.re.test(stripped)).map((r) => r.label)
    ]
    if (words.length > 0) hits.push({ file, line: i + 1, key: lineKey(raw), words })
  })
  return hits
}

async function writeAllowed(allowed) {
  const file = path.join(ROOT, ALLOWED)
  const sorted = [...allowed].sort(
    (a, b) => byCodeUnit(a.file, b.file) || byCodeUnit(a.text, b.text)
  )
  const options = (await prettier.resolveConfig(file)) ?? {}
  fs.writeFileSync(
    file,
    await prettier.format(JSON.stringify(sorted), { ...options, filepath: file })
  )
}

function compare(allowed, files, agents) {
  const fresh = []
  const used = new Set()
  for (const file of files) {
    if (LISTS_OF_AGENTS.has(file)) continue
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8')
    for (const hit of hitsIn(file, text, agents, agentFolderOf(file))) {
      const allow = allowed.find((a) => !used.has(a) && a.file === file && a.text === hit.key)
      if (allow) used.add(allow)
      else fresh.push(hit)
    }
  }
  return { fresh, gone: allowed.filter((a) => !used.has(a)) }
}

const NEW_HELP = [
  'Code outside an agent’s own folder must not name an agent (ADR-0054).',
  'How to fix:',
  '- Put code that is about one agent in that agent’s folder, src/agents/<id>/.',
  '- Elsewhere, ask the agent list (src/core/agent/registry.ts) instead of naming one.',
  '- A changed line that already named an agent counts as new.',
  `- If it truly must stay where it is, add it to ${ALLOWED} as`,
  '  { file, text, namesAnAgent, reason }, text being the whole line, and say why in the PR body:',
  '  - namesAnAgent: false for a false hit, a word that means something else there; the reason',
  '    says what it means.',
  '  - namesAnAgent: true for a line that names an agent for a reason that outlives this check;',
  '    the reason cites the open issue it waits for or the ADR that keeps it. Such a line is also',
  '    let through by `npm run check:agent-removal` when deleting that agent breaks its typecheck,',
  '    so allow only a line you would keep with that agent gone.'
]
const GONE_HELP = [
  `These entries of ${ALLOWED} match no line any more. Run \`npm run check:agent-words -- --prune\``,
  'and commit the file, so they cannot come back.'
]

let agents
try {
  agents = await agentMatchers()
} catch (e) {
  cannotRun(`cannot load ${AGENT_LIST} (${e.message})`)
}
const files = sourceFilesUnder(ROOT, CHECKED_FILE)
const read = readAllowed(ROOT)
if (read.error) cannotRun(read.error)
let allowed = read.allowed
let result = compare(allowed, files, agents)

if (PRUNE && result.gone.length > 0) {
  allowed = allowed.filter((a) => !result.gone.includes(a))
  await writeAllowed(allowed)
  result = compare(allowed, files, agents)
}

const out = []
if (result.gone.length > 0)
  out.push(
    `check-agent-words: ${result.gone.length} lines allowed by name are gone.`,
    ...result.gone.map((a) => `  ${a.file}  ${a.text}`),
    ...GONE_HELP
  )
if (result.fresh.length > 0)
  out.push(
    `check-agent-words: ${result.fresh.length} lines name an agent.`,
    ...result.fresh.map((h) => `  ${h.file}:${h.line}  [${h.words.join(', ')}]  ${h.key}`),
    ...NEW_HELP
  )
if (out.length > 0) {
  console.error(out.join('\n'))
  process.exit(1)
}
const naming = allowed.filter((a) => a.namesAnAgent).length
console.log(
  `check-agent-words: no line outside an agent’s folder names an agent, but the ${allowed.length} ` +
    `allowed by name in ${ALLOWED} (${naming} name an agent, ${allowed.length - naming} are false hits).`
)
