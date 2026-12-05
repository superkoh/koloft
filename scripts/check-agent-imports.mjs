// ADR-0054
import path from 'node:path'
import {
  AGENTS_DIR,
  ENTRY_EACH_LIST_OF_AGENTS_IMPORTS,
  EVERY_NAME,
  LISTS_OF_AGENTS,
  MANIFEST_TYPES,
  importedPath,
  importedSpecifierOf,
  keyOf,
  nameOf,
  parseSource,
  sourceFilesUnder,
  walk,
  withoutCasts
} from './source-imports.mjs'
import {
  factsComparedWithFixedText,
  flagsByKindOfTab,
  flagsThatAreNotYesOrNo
} from './agent-facts.mjs'
import { ALLOWED, namingEntriesOf, readAllowed } from './agent-words-allowed.mjs'

const ROOT = process.cwd()
const SOURCE_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/
const ENDINGS_TRIED = ['', '.ts', '.tsx', '/index.ts', '/index.tsx']
const KIT = 'kit'
const LIST_NAMES = [...LISTS_OF_AGENTS].map((f) => path.basename(f)).join(', ')
const LIST_ENTRIES = Object.entries(ENTRY_EACH_LIST_OF_AGENTS_IMPORTS)
  .map(([list, entry]) => `${path.basename(list)} its ${entry}`)
  .join(', ')
const WHAT_KOLOFT_HANDS_EACH_AGENT = 'src/main/agentServices.ts'
const CANNOT_RUN = 2
const RULES = {
  'plugin-into-agent':
    'Nothing under src/plugins imports an agent’s folder. A plugin calls the interface in ' +
    'src/core/agent.',
  'plugin-into-list':
    `Nothing under src/plugins imports a list of agents (${LIST_NAMES}). A plugin reads ` +
    'agents through src/core/agent/registry.ts.',
  'list-past-entry':
    `A list of agents imports only each agent’s entry: ${LIST_ENTRIES}. Nothing else of an ` +
    'agent is handed out through a list.',
  'common-into-agent':
    'Outside src/agents nothing imports an agent’s folder; only the lists in src/agents do ' +
    `(${LIST_NAMES}). Read agents through src/core/agent/registry.ts.`,
  'outside-into-kit':
    'src/agents/kit holds parts that agents share. Common code and plugins never import it.',
  'agent-into-plugin':
    'An agent’s folder (kit too) never imports a plugin. It uses what Koloft hands it.',
  'agent-into-list': `An agent’s folder (kit too) never imports a list of agents (${LIST_NAMES}).`,
  'agent-into-agent':
    'An agent’s folder never imports another agent’s folder, and kit imports no agent’s. ' +
    'What several agents share goes in src/agents/kit or src/core.',
  'agent-into-window': 'An agent’s folder (kit too) never imports src/renderer or src/preload.',
  'outside-main-into-main':
    'In an agent’s folder (and in kit) only main/ imports main-process code (src/main, or the ' +
    'main/ of an agent or of kit). Its agent.ts, shared/, renderer/ and anything else there ' +
    'never do: the window loads them too.',
  'manifest-loads-list':
    'A manifest (agent.ts) never loads, at run time, a file that loads the list of agents: ' +
    'the list imports the manifest, so the two would wait on each other. Use `import type`.',
  'agent-main-into-mixed-main':
    'An agent’s main/ (kit’s too) imports a src/main module only when that module names no ' +
    `agent (no line of its own allowed in ${ALLOWED} as one that names an agent) and no chain ` +
    'of src/main modules from it imports anything under src/plugins, a list of agents, or ' +
    'another agent’s folder.'
}

const importKey = (c) => [c.rule, c.from, c.to].join('\n')
const methodKey = (m) => keyOf(m.file, m.name)

function cannotRun(why) {
  console.error(`check-agent-imports: ${why}`)
  process.exit(CANNOT_RUN)
}

function zoneOf(file) {
  if (LISTS_OF_AGENTS.has(file)) return { kind: 'list' }
  if (file.startsWith(AGENTS_DIR)) {
    const [owner, part, ...deeper] = file.slice(AGENTS_DIR.length).split('/')
    return {
      kind: 'agent',
      owner,
      part: deeper.length === 0 && part === 'agent.ts' ? 'manifest' : part
    }
  }
  if (file.startsWith('src/plugins/'))
    return { kind: file.split('/').length > 3 ? 'plugin' : 'plugin-list' }
  if (file.startsWith('src/main/')) return { kind: 'main' }
  if (file.startsWith('src/renderer/') || file.startsWith('src/preload/')) return { kind: 'window' }
  if (file.startsWith('src/core/') || file.startsWith('src/shared/')) return { kind: 'open' }
  return undefined
}

const isPluginCode = (zone) => zone.kind === 'plugin' || zone.kind === 'plugin-list'
const isForeignAgent = (zone, owner) =>
  zone.kind === 'agent' && zone.owner !== KIT && zone.owner !== owner

const isCommonCodeOrPlugin = (file) => {
  const zone = zoneOf(file)
  return !!zone && zone.kind !== 'list' && (zone.kind !== 'agent' || zone.owner === KIT)
}

function readModule(file, resolve) {
  const program = parseSource(ROOT, file)
  const edges = []
  const bound = new Map()
  const sameAs = new Map()
  const passedOn = new Map()
  const everythingFrom = []
  const exportedLocals = []
  const ownNames = new Set(['default'])
  const edge = (node, spec, names, typeOnly) => {
    const to = resolve(file, spec)
    if (to && to !== file) edges.push({ to, line: node.loc.start.line, names, typeOnly })
    return to
  }
  const everyOneIsAType = (specifiers, kind) =>
    specifiers.length > 0 && specifiers.every((s) => s[kind] === 'type')
  for (const statement of program.body) {
    const declaration =
      statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement
    for (const d of declaration?.declarations ?? []) {
      const init = withoutCasts(d.init)
      if (d.id.type === 'Identifier' && init?.type === 'Identifier')
        sameAs.set(d.id.name, init.name)
    }
  }
  walk(program, (node) => {
    if (node.type === 'ExportDefaultDeclaration') {
      const exported = withoutCasts(node.declaration)
      if (exported.type === 'Identifier')
        exportedLocals.push({ local: exported.name, exported: 'default' })
    }
    const spec = importedSpecifierOf(node)
    if (node.type === 'ExportNamedDeclaration' && spec === undefined) {
      for (const s of node.specifiers)
        exportedLocals.push({ local: nameOf(s.local), exported: nameOf(s.exported) })
      const declared = node.declaration?.declarations?.map((d) => d.id) ?? [node.declaration?.id]
      for (const id of declared)
        if (id?.type === 'Identifier') exportedLocals.push({ local: id.name, exported: id.name })
      return
    }
    if (spec === undefined) return
    if (node.type === 'ImportDeclaration') {
      const names = node.specifiers.map((s) =>
        s.type === 'ImportSpecifier'
          ? nameOf(s.imported)
          : s.type === 'ImportDefaultSpecifier'
            ? 'default'
            : EVERY_NAME
      )
      const typeOnly = node.importKind === 'type' || everyOneIsAType(node.specifiers, 'importKind')
      const to = edge(node, spec, names, typeOnly)
      if (to) node.specifiers.forEach((s, i) => bound.set(s.local.name, { to, name: names[i] }))
    } else if (node.type === 'ExportNamedDeclaration') {
      const names = node.specifiers.map((s) =>
        s.type === 'ExportSpecifier' ? nameOf(s.local) : EVERY_NAME
      )
      const typeOnly = node.exportKind === 'type' || everyOneIsAType(node.specifiers, 'exportKind')
      const to = edge(node, spec, names, typeOnly)
      if (to)
        node.specifiers.forEach((s, i) => passedOn.set(nameOf(s.exported), { to, name: names[i] }))
    } else if (node.type === 'ExportAllDeclaration') {
      const to = edge(node, spec, [EVERY_NAME], node.exportKind === 'type')
      if (to) everythingFrom.push(to)
    } else if (node.type === 'TSImportType') {
      edge(
        node,
        spec,
        [node.qualifier?.type === 'Identifier' ? node.qualifier.name : EVERY_NAME],
        true
      )
    } else {
      edge(node, spec, [EVERY_NAME], false)
    }
  })
  const importBehind = (local, seen = new Set()) => {
    if (bound.has(local)) return bound.get(local)
    if (seen.has(local) || !sameAs.has(local)) return undefined
    return importBehind(sameAs.get(local), seen.add(local))
  }
  for (const { local, exported } of exportedLocals) {
    const from = importBehind(local)
    if (from) passedOn.set(exported, from)
    else ownNames.add(exported)
  }
  const namesBoundToImports = new Map(
    [...bound.keys(), ...sameAs.keys()]
      .map((local) => [local, importBehind(local)])
      .filter(([, from]) => from)
  )
  return { program, edges, namesBoundToImports, passedOn, everythingFrom, ownNames }
}

function loadModules(files) {
  const known = new Set(files)
  const resolve = (from, spec) => {
    const joined = importedPath(from, spec)
    if (!joined) return undefined
    for (const ending of ENDINGS_TRIED) if (known.has(joined + ending)) return joined + ending
    return joined
  }
  const modules = new Map()
  for (const file of files) {
    try {
      modules.set(file, readModule(file, resolve))
    } catch (e) {
      cannotRun(`cannot parse ${file} (${e.message}); fix the file, then run again.`)
    }
  }
  return modules
}

function declaredIn(modules, file, name, seen = new Set()) {
  const key = keyOf(file, name)
  if (seen.has(key)) return []
  seen.add(key)
  const mod = modules.get(file)
  if (!mod || LISTS_OF_AGENTS.has(file)) return [{ file, name }]
  const throughStars = () => mod.everythingFrom.flatMap((f) => declaredIn(modules, f, name, seen))
  if (name === EVERY_NAME)
    return [
      { file, name },
      ...[...mod.passedOn.values()].flatMap((p) => declaredIn(modules, p.to, p.name, seen)),
      ...throughStars()
    ]
  const passed = mod.passedOn.get(name)
  if (passed) return declaredIn(modules, passed.to, passed.name, seen)
  return mod.ownNames.has(name) ? [{ file, name }] : [{ file, name }, ...throughStars()]
}

function chainTo(modules, start, isGoal, follows) {
  const cameFrom = new Map([[start, undefined]])
  const queue = [start]
  while (queue.length > 0) {
    const file = queue.shift()
    for (const e of modules.get(file)?.edges ?? []) {
      if (cameFrom.has(e.to) || !follows(e)) continue
      cameFrom.set(e.to, file)
      if (isGoal(e.to)) {
        const chain = []
        for (let at = e.to; at !== undefined; at = cameFrom.get(at)) chain.unshift(at)
        return chain
      }
      queue.push(e.to)
    }
  }
  return undefined
}

function boundaryChecker(modules, allowed) {
  const reasonMixed = (file, owner) => {
    const named = namingEntriesOf(allowed, file).length
    if (named > 0) return `it names an agent on ${named} lines allowed by name`
    const isPluginsOrOtherAgents = (to) => {
      const zone = zoneOf(to)
      return !!zone && (isPluginCode(zone) || zone.kind === 'list' || isForeignAgent(zone, owner))
    }
    const chain = chainTo(
      modules,
      file,
      isPluginsOrOtherAgents,
      (e) => zoneOf(e.to)?.kind === 'main' || isPluginsOrOtherAgents(e.to)
    )
    return chain && `it leads to ${chain.join(' → ')}`
  }
  const mixed = new Map()
  const whyMixed = (file, owner) => {
    const key = keyOf(file, owner)
    if (!mixed.has(key)) mixed.set(key, reasonMixed(file, owner))
    return mixed.get(key)
  }
  return (fromFile, toFile) => {
    const from = zoneOf(fromFile)
    const to = zoneOf(toFile)
    if (!from || !to) return undefined
    if (from.kind === 'list') {
      const entry = `${AGENTS_DIR}${to.owner}/${ENTRY_EACH_LIST_OF_AGENTS_IMPORTS[fromFile]}`
      return to.kind !== 'agent' || toFile === entry ? undefined : { rule: 'list-past-entry' }
    }
    if (from.kind !== 'agent') {
      if (to.kind === 'list' && isPluginCode(from)) return { rule: 'plugin-into-list' }
      if (to.kind !== 'agent') return undefined
      if (to.owner === KIT) return { rule: 'outside-into-kit' }
      return { rule: isPluginCode(from) ? 'plugin-into-agent' : 'common-into-agent' }
    }
    if (isPluginCode(to)) return { rule: 'agent-into-plugin' }
    if (to.kind === 'list') return { rule: 'agent-into-list' }
    if (isForeignAgent(to, from.owner)) return { rule: 'agent-into-agent' }
    if (to.kind === 'window') return { rule: 'agent-into-window' }
    const intoMain = to.kind === 'main' || (to.kind === 'agent' && to.part === 'main')
    if (intoMain && from.part !== 'main') return { rule: 'outside-main-into-main' }
    if (to.kind !== 'main') return undefined
    const why = whyMixed(toFile, from.owner)
    return why && { rule: 'agent-main-into-mixed-main', why }
  }
}

function crossings(modules, allowed) {
  const breach = boundaryChecker(modules, allowed)
  const found = new Map()
  const add = (rule, from, to, line, note) => {
    const crossing = { rule, from, to, line, note }
    if (!found.has(importKey(crossing))) found.set(importKey(crossing), crossing)
  }
  for (const [file, mod] of modules) {
    for (const e of mod.edges) {
      const direct = breach(file, e.to)
      if (direct) add(direct.rule, file, e.to, e.line, direct.why)
      const declaredAt = new Set(
        e.names.flatMap((n) => declaredIn(modules, e.to, n)).map((d) => d.file)
      )
      for (const origin of declaredAt) {
        const declaredElsewhere = origin !== e.to && origin !== file && !LISTS_OF_AGENTS.has(origin)
        const passed = declaredElsewhere && breach(file, origin)
        if (passed)
          add(
            passed.rule,
            file,
            origin,
            e.line,
            [`passed on by ${e.to}`, passed.why].filter(Boolean).join('; ')
          )
      }
    }
    if (zoneOf(file)?.part !== 'manifest') continue
    for (const e of mod.edges) {
      if (e.typeOnly || LISTS_OF_AGENTS.has(e.to)) continue
      const chain = chainTo(
        modules,
        e.to,
        (to) => LISTS_OF_AGENTS.has(to),
        (next) => !next.typeOnly
      )
      if (chain) add('manifest-loads-list', file, e.to, e.line, `it loads ${chain.join(' → ')}`)
    }
  }
  return found
}

const holdsRuntimeInterfaces = (file) =>
  (file.startsWith('src/core/agent/') && file !== MANIFEST_TYPES) ||
  file.startsWith(`${AGENTS_DIR}${KIT}/main/`) ||
  file === WHAT_KOLOFT_HANDS_EACH_AGENT

function objectTypesIn(type) {
  if (type.type === 'TSTypeLiteral') return [type]
  if (type.type === 'TSParenthesizedType') return objectTypesIn(type.typeAnnotation)
  return /^TS(Union|Intersection)Type$/.test(type.type) ? type.types.flatMap(objectTypesIn) : []
}

function isAFunctionType(type, typesOfThisFile, seen = new Set()) {
  if (type.type === 'TSParenthesizedType')
    return isAFunctionType(type.typeAnnotation, typesOfThisFile, seen)
  if (type.type === 'TSUnionType')
    return type.types.some((t) => isAFunctionType(t, typesOfThisFile, seen))
  if (type.type !== 'TSTypeReference') return type.type === 'TSFunctionType'
  const named = type.typeName.type === 'Identifier' && type.typeName.name
  if (!typesOfThisFile.has(named) || seen.has(named)) return false
  return isAFunctionType(typesOfThisFile.get(named), typesOfThisFile, seen.add(named))
}

function optionalMethods(modules) {
  const found = new Map()
  for (const [file, mod] of modules) {
    if (!holdsRuntimeInterfaces(file)) continue
    const typesOfThisFile = new Map()
    walk(mod.program, (node) => {
      if (node.type === 'TSTypeAliasDeclaration')
        typesOfThisFile.set(node.id.name, node.typeAnnotation)
    })
    const collect = (owner, members) => {
      for (const m of members) {
        if (!m.key || m.computed) continue
        const name = `${owner}.${nameOf(m.key)}`
        const type = m.type === 'TSPropertySignature' && m.typeAnnotation?.typeAnnotation
        const isMethod =
          m.type === 'TSMethodSignature' || (!!type && isAFunctionType(type, typesOfThisFile))
        if (isMethod && m.optional)
          found.set(methodKey({ file, name }), { file, name, line: m.loc.start.line })
        else if (type)
          collect(
            name,
            objectTypesIn(type).flatMap((o) => o.members)
          )
      }
    }
    walk(mod.program, (node) => {
      if (node.type === 'TSInterfaceDeclaration') collect(node.id.name, node.body.body)
      if (node.type === 'TSTypeAliasDeclaration')
        collect(
          node.id.name,
          objectTypesIn(node.typeAnnotation).flatMap((o) => o.members)
        )
    })
  }
  return found
}

const NO_EXCEPTION =
  '- There is no list of exceptions: neither allowing a line by name nor anything else lets it through.'
const IMPORT_HELP = [
  'How to fix:',
  '- Do not add the import. Code about one agent goes in src/agents/<id>/; what every agent',
  '  fills or uses goes in src/core; parts only agents share go in src/agents/kit; what Koloft',
  `  hands every agent goes in ${WHAT_KOLOFT_HANDS_EACH_AGENT}.`,
  '- An import counts at the file it names and at the file the name is really declared in, so',
  '  passing it on through another file, another name, `import type` or `import()` changes',
  '  nothing.',
  NO_EXCEPTION
]
const METHOD_HELP = [
  'A method of the run-time interfaces (src/core/agent but not manifest.ts, src/agents/kit/main',
  `and ${WHAT_KOLOFT_HANDS_EACH_AGENT}) is never optional: a caller must not pick one agent’s way by whether a`,
  'method is there (ADR-0054).',
  'How to fix:',
  '- Make it required and let every agent answer it; an agent that cannot do it answers with a',
  '  reason code. Delete a method nobody fills. A field that is not a function may be optional.',
  NO_EXCEPTION
]
const FLAG_HELP = [
  `A flag (a field of \`flags\` in AgentManifest, ${MANIFEST_TYPES}) answers one yes-or-no`,
  'question about an agent: `boolean`, or one `boolean` for each of `local` and `ssh` when the',
  'answer differs on a remote machine. Each agent.ts writes its answer as `true` or `false`.',
  'A flag with more answers lets the common code pick one agent’s way by its value, which is',
  'asking "which agent are you" without its name (issue #2410, Section 3).',
  'How to fix:',
  '- Ask a yes-or-no question any agent could answer about itself, and name it after the',
  '  agent’s own fact, not after what Koloft does with the answer.',
  '- A name, a file name or a sentence is a fact, not a flag: put it beside `flags`.',
  '- Work that differs between agents in more than two ways goes in each agent’s own code,',
  '  src/agents/<id>/, behind a method of the interface in src/core/agent.'
]
const FACT_HELP = [
  'Common code and plugins never compare a text an agent states about itself (a field of its',
  'manifest outside `flags`, or a table built from one, such as BACKEND_LABEL) with a text',
  'written in the code: that asks "which agent are you" without its name (issue #2410,',
  'Section 3). Using a fact for what it means is fine: put it in a sentence, pass it on, look',
  'it up, compare it with a value read at run time (a file name on disk, what was typed).',
  'How to fix:',
  '- If Koloft’s own steps really differ, add a yes-or-no flag to the manifests (`flags`),',
  '  named after the agent’s own fact, and read that.',
  '- If the work belongs to one agent, move it into src/agents/<id>/.',
  'This check follows a fact through a local name, a destructuring, a callback or a loop over',
  'AGENT_MANIFESTS, and a table built straight from a fact. It sees ===, !==, a `switch` case',
  'and [texts].includes(fact). It does not follow a fact through a function of your own, a',
  'namespace import or a table built from another table, and it does not see other tests of a',
  'text (startsWith, a list kept under a name). Code review asks the same question there.'
]
const read = readAllowed(ROOT)
if (read.error) cannotRun(read.error)
const modules = loadModules(sourceFilesUnder(ROOT, SOURCE_FILE))
const imports = [...crossings(modules, read.allowed).values()]
const methods = [...optionalMethods(modules).values()]

const out = []
if (imports.length > 0) {
  const rules = [...new Set(imports.map((c) => c.rule))].sort()
  out.push(
    `check-agent-imports: ${imports.length} imports cross a boundary around src/agents (ADR-0054).`,
    ...imports.map(
      (c) => `  ${c.from}:${c.line}  [${c.rule}]  → ${c.to}${c.note ? `  (${c.note})` : ''}`
    ),
    ...rules.map((r) => `[${r}] ${RULES[r]}`),
    ...IMPORT_HELP
  )
}
if (methods.length > 0)
  out.push(
    `check-agent-imports: ${methods.length} optional methods on the run-time interfaces.`,
    ...methods.map((m) => `  ${m.file}:${m.line}  ${m.name}`),
    ...METHOD_HELP
  )
const flagsNotYesOrNo = flagsThatAreNotYesOrNo(modules)
if (flagsNotYesOrNo.length > 0)
  out.push(
    `check-agent-imports: ${flagsNotYesOrNo.length} flags in the agents’ manifests are not yes-or-no.`,
    ...flagsNotYesOrNo.map((f) => `  ${f.file}:${f.line}  ${f.what}  (${f.why})`),
    ...FLAG_HELP
  )
const factsCompared = factsComparedWithFixedText(ROOT, modules, declaredIn, isCommonCodeOrPlugin)
if (factsCompared.length > 0)
  out.push(
    `check-agent-imports: ${factsCompared.length} places compare a fact from an agent’s manifest with a text written in the code.`,
    ...factsCompared.map((c) => `  ${c.file}:${c.line}  ${c.text}`),
    ...FACT_HELP
  )
if (out.length > 0) {
  console.error(out.join('\n'))
  process.exit(1)
}
console.log(
  [
    'check-agent-imports: no import crosses a boundary around src/agents, and no method of the run-time interfaces is optional.',
    ...flagsByKindOfTab(modules)
  ].join('\n')
)
