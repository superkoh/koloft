import { parse } from '@babel/parser'

const TEST_OBJECTS = new Set(['test', 'it'])
const TEST_MODIFIERS = new Set(['only', 'skip', 'fixme', 'fail', 'slow'])
const NOT_CHILDREN = new Set([
  'loc',
  'start',
  'end',
  'extra',
  'leadingComments',
  'trailingComments',
  'innerComments'
])
const FUNCTIONS = new Set([
  'ArrowFunctionExpression',
  'FunctionExpression',
  'FunctionDeclaration',
  'ObjectMethod',
  'ClassMethod',
  'ClassPrivateMethod'
])
const DECLARATIONS = new Set([
  'VariableDeclaration',
  'FunctionDeclaration',
  'ClassDeclaration',
  'TSInterfaceDeclaration',
  'TSTypeAliasDeclaration',
  'TSEnumDeclaration'
])

const STARTS_A_TEST_OR_A_NAME =
  /^((test|it)(\.(only|skip|fixme|fail|slow))?\(\s*['"`]|(export\s+)?(import|const|let|var|(async\s+)?function|class|type|interface|enum)\s|[})\]]|\/\/|\/\*)/

function removesWholeTestsOrNames(text) {
  const lines = text.split('\n').filter((l) => l.trim())
  const indent = (l) => l.length - l.trimStart().length
  const outer = Math.min(...lines.map(indent))
  return lines
    .filter((l) => indent(l) === outer)
    .every((l) => STARTS_A_TEST_OR_A_NAME.test(l.trimStart()))
}

export function changedLines(diffText) {
  const out = new Map()
  let file = null
  let newLine = 0
  let removing = null
  for (const line of diffText.split('\n')) {
    if (!line.startsWith('-') || line.startsWith('--- ')) removing = null
    if (line.startsWith('diff --git')) {
      file = null
      continue
    }
    if (line.startsWith('+++ ')) {
      const p = line.slice(4).replace(/^b\//, '')
      file = p === '/dev/null' ? null : p
      if (file && !out.has(file)) out.set(file, { added: new Set(), removed: [] })
      continue
    }
    if (line.startsWith('--- ')) continue
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (hunk) {
      newLine = Number(hunk[1])
      continue
    }
    if (!file) continue
    if (line.startsWith('+')) out.get(file).added.add(newLine++)
    else if (line.startsWith('-')) {
      if (!removing) {
        removing = { at: newLine, text: '' }
        out.get(file).removed.push(removing)
      }
      removing.text += `${line.slice(1)}\n`
    } else if (line.startsWith(' ')) newLine++
  }
  return out
}

function calleeParts(expr) {
  const parts = []
  let e = expr
  while (e) {
    if (e.type === 'Identifier') {
      parts.unshift(e.name)
      break
    }
    if (e.type === 'MemberExpression' && e.property.type === 'Identifier') {
      parts.unshift(e.property.name)
      e = e.object
      continue
    }
    if (e.type === 'CallExpression') {
      e = e.callee
      continue
    }
    break
  }
  return parts
}

function children(node) {
  const out = []
  for (const [key, value] of Object.entries(node)) {
    if (NOT_CHILDREN.has(key)) continue
    if (Array.isArray(value)) {
      for (const v of value) if (v && typeof v.type === 'string') out.push(v)
    } else if (value && typeof value.type === 'string') out.push(value)
  }
  return out
}

function takesCallback(call) {
  return call.arguments.some((a) => FUNCTIONS.has(a.type))
}

function testCallKind(call) {
  const parts = calleeParts(call.callee)
  if (!TEST_OBJECTS.has(parts[0]) || !takesCallback(call)) return null
  if (parts.includes('describe')) return 'describe'
  if (parts.length === 1 || TEST_MODIFIERS.has(parts.at(-1))) return 'test'
  return null
}

function boundNames(pattern) {
  if (!pattern) return []
  if (pattern.type === 'Identifier') return [pattern.name]
  if (pattern.type === 'ObjectPattern')
    return pattern.properties.flatMap((p) => boundNames(p.type === 'RestElement' ? p : p.value))
  if (pattern.type === 'ArrayPattern') return pattern.elements.flatMap(boundNames)
  if (pattern.type === 'RestElement') return boundNames(pattern.argument)
  if (pattern.type === 'AssignmentPattern') return boundNames(pattern.left)
  return []
}

function declaredNames(node) {
  if (node.type === 'VariableDeclaration') return node.declarations.flatMap((d) => boundNames(d.id))
  return node.id ? [node.id.name] : []
}

const lineRange = (node) => ({ start: node.loc.start.line, end: node.loc.end.line })

function outline(src) {
  const ast = parse(src, {
    sourceType: 'module',
    plugins: ['typescript', 'jsx'],
    errorRecovery: true
  })
  const lines = src.split('\n')
  const file = { start: 1, end: lines.length, tests: [], kind: 'file' }
  const scopes = [file]
  const decls = []
  const imports = []
  const visit = (node, stack, declLevel) => {
    if (node.type === 'ImportDeclaration') {
      imports.push(lineRange(node))
      return
    }
    if (node.type === 'CallExpression') {
      const kind = testCallKind(node)
      if (kind === 'test') {
        const t = { ...lineRange(node), line: node.callee.loc.start.line }
        for (const s of stack) s.tests.push(t)
        return
      }
      if (kind === 'describe') {
        const s = { ...lineRange(node), tests: [], kind: 'describe' }
        scopes.push(s)
        for (const arg of node.arguments) {
          const body = FUNCTIONS.has(arg.type) ? arg.body : null
          if (body?.type === 'BlockStatement')
            for (const st of body.body) visit(st, [...stack, s], true)
          else visit(body ?? arg, [...stack, s], Boolean(body))
        }
        return
      }
    }
    if (declLevel && DECLARATIONS.has(node.type)) {
      decls.push({
        ...lineRange(node),
        names: declaredNames(node),
        text: src.slice(node.start, node.end)
      })
      for (const c of children(node)) visit(c, stack, false)
      return
    }
    const block = node.type.endsWith('Statement') && stack.length > 0
    const here = block ? { ...lineRange(node), tests: [], kind: 'block' } : null
    if (here) scopes.push(here)
    const inner = here ? [...stack, here] : stack
    const stillDeclLevel = declLevel && !FUNCTIONS.has(node.type)
    for (const c of children(node))
      visit(c, inner, stillDeclLevel && c !== node.left && c !== node.init)
  }
  for (const stmt of ast.program.body) visit(stmt, [file], true)
  const kept = scopes.filter((s) => s.kind !== 'block' || s.tests.length > 0)
  const inAny = (ranges, line) => ranges.some((r) => line >= r.start && line <= r.end)
  const within = (o, s) =>
    o !== s && o.start >= s.start && o.end <= s.end && (o.start > s.start || o.end < s.end)
  for (const s of kept) {
    const covered = [...s.tests, ...kept.filter((o) => within(o, s)), ...decls, ...imports]
    s.glue = []
    for (let line = s.start; line <= s.end; line++)
      if (!inAny(covered, line) && lines[line - 1].trim() !== '') s.glue.push(line)
  }
  const withGlue = kept.filter((s) => s.kind === 'file' || s.glue.length > 0)
  return { tests: file.tests, scopes: withGlue, decls, imports, lines }
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const wordRe = (name) => new RegExp(`(?<![\\w$])${escapeRe(name)}(?![\\w$])`)

function innermost(ranges, from, to = from) {
  let best = null
  for (const r of ranges)
    if (from >= r.start && to <= r.end && (!best || r.end - r.start < best.end - best.start))
      best = r
  return best
}

export function pickCases(src, { added = [], removed = [], words = [] }) {
  const o = outline(src)
  const changed = [
    ...[...added].filter((l) => o.lines[l - 1]?.trim()).map((l) => ({ from: l, to: l })),
    ...removed
      .filter((r) => r.text.trim())
      .map((r) => ({
        from: Math.max(1, r.at - 1),
        to: Math.min(r.at, o.lines.length),
        wholeStatement: removesWholeTestsOrNames(r.text)
      }))
  ]
  const picked = new Map()
  const pick = (t, why) => picked.has(t.line) || picked.set(t.line, why)
  const scopesHit = new Map()
  const hit = (s, why) => scopesHit.has(s) || scopesHit.set(s, why)
  const names = new Set()
  for (const { from, to, wholeStatement } of changed) {
    const where = from === to ? `line ${from}` : `lines ${from}-${to}`
    const t = innermost(o.tests, from, to)
    if (t) {
      pick(t, `${where} changed in it`)
      continue
    }
    const d = innermost(o.decls, from, to)
    if (d) {
      for (const n of d.names) names.add(n)
      continue
    }
    if (innermost(o.imports, from, to)) continue
    const s = innermost(o.scopes, from, to)
    if (wholeStatement && !s.glue.includes(from) && !s.glue.includes(to)) continue
    hit(s, `${where} changed`)
  }
  const wordRes = new Map()
  const reOf = (n) => wordRes.get(n) ?? wordRes.set(n, wordRe(n)).get(n)
  const mentions = (text) =>
    words.some((w) => text.includes(w)) || [...names].some((n) => reOf(n).test(text))
  let grew = true
  while (grew) {
    grew = false
    for (const d of o.decls)
      if (d.names.some((n) => !names.has(n)) && mentions(d.text)) {
        for (const n of d.names) names.add(n)
        grew = true
      }
  }
  const used = [...names, ...words]
  for (const t of o.tests) {
    const text = o.lines.slice(t.start - 1, t.end).join('\n')
    if (mentions(text)) pick(t, `it uses ${used.filter((u) => text.includes(u)).join(', ')}`)
  }
  for (const s of o.scopes) {
    const glue = s.glue.map((l) => o.lines[l - 1]).join('\n')
    if (mentions(glue)) hit(s, `its setup uses ${used.filter((u) => glue.includes(u)).join(', ')}`)
  }
  const samples = []
  for (const [s, why] of scopesHit) {
    const where = s.kind === 'file' ? 'the whole file' : `lines ${s.start}-${s.end}`
    const already = s.tests.find((t) => picked.has(t.line))
    const sample = already ?? s.tests[0]
    if (!sample) continue
    if (!already) pick(sample, `a sample of ${where}`)
    samples.push({ where, why, cases: s.tests.length, sample: sample.line })
  }
  return {
    lines: [...picked.keys()].sort((a, b) => a - b),
    why: picked,
    samples,
    total: new Set(o.tests.map((t) => t.line)).size
  }
}
