import { describe, it, expect, afterEach } from 'vitest'
import { spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

const script = path.resolve(__dirname, '../../scripts/check-agent-words.mjs')
const ALLOWED = 'scripts/agent-words-allowed.json'

const createdDirs: string[] = []
afterEach(() => {
  for (const d of createdDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

const manifest = (id: string, anyCase: string[], wholeWord: string[], quoted: string[]): string =>
  `export const agent = { id: '${id}', wordsThatNameMe: ${JSON.stringify({ anyCase, wholeWord, quoted })} }\n`

type Entry = { file: string; text: string; namesAnAgent?: boolean; reason?: string }

function fixtureRepo(files: Record<string, string>, allowed?: Entry[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-agent-words-'))
  createdDirs.push(dir)
  const all: Record<string, string> = {
    'src/agents/list.ts':
      "import { agent as alpha } from './alpha/agent'\nimport { agent as beta } from './beta/agent'\nexport const AGENTS = [alpha, beta] as const\n",
    'src/agents/alpha/agent.ts': manifest(
      'alpha',
      ['alpha', 'codex'],
      ['AskFirst', '--first-flag'],
      ['first-home']
    ),
    'src/agents/beta/agent.ts': manifest('beta', ['beta'], ['beta_tool'], ['tok']),
    ...files
  }
  for (const [rel, text] of Object.entries(all)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
    fs.writeFileSync(path.join(dir, rel), text)
  }
  if (allowed) {
    fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true })
    fs.writeFileSync(path.join(dir, ALLOWED), JSON.stringify(allowed))
  }
  return dir
}

function check(
  dir: string,
  ...args: string[]
): { code: number | null; out: string; reported: string[] } {
  const r = spawnSync('node', [script, ...args], { cwd: dir, encoding: 'utf8' })
  const out = r.stdout + r.stderr
  return {
    code: r.status,
    out,
    reported: [...out.matchAll(/^ {2}(src\/\S+:\d+)/gm)].map((m) => m[1])
  }
}

const readAllowed = (dir: string): Entry[] =>
  JSON.parse(fs.readFileSync(path.join(dir, ALLOWED), 'utf8'))

const lines = (...l: string[]): string => l.join('\n') + '\n'

const FALSE_HIT: Entry = {
  file: 'src/main/a.ts',
  text: "mode: 'tok'",
  namesAnAgent: false,
  reason: 'a git host sign-in mode'
}
const KEPT_NAME: Entry = {
  file: 'src/renderer/b.css',
  text: '.badge.beta { color: red; }',
  namesAnAgent: true,
  reason: 'waits for #12'
}

describe('check-agent-words', () => {
  it('passes when every line that names an agent outside its folder is allowed by name, and says how many name an agent and how many are false hits', () => {
    const dir = fixtureRepo(
      {
        'src/main/a.ts': lines("mode: 'tok'", 'const x = 1'),
        'src/renderer/b.css': lines('.badge.beta { color: red; }')
      },
      [FALSE_HIT, KEPT_NAME]
    )
    const r = check(dir)
    expect(r.code).toBe(0)
    expect(r.out).toContain('2 allowed by name')
    expect(r.out).toContain('1 name an agent, 1 are false hits')
  })

  it('fails on a line that names an agent in any code file, with no file of allowed lines at all, saying where agent code goes and how to allow a line by name', () => {
    const dir = fixtureRepo({
      'src/main/a.ts': lines('const x = 1', 'const alphaHome = 2'),
      'src/main/b.mjs': lines("export const id = 'beta'"),
      'src/renderer/c.css': lines('.badge.alpha { color: red; }')
    })
    const r = check(dir)
    expect(r.code).toBe(1)
    expect(r.reported).toEqual(['src/main/a.ts:2', 'src/main/b.mjs:1', 'src/renderer/c.css:1'])
    expect(r.out).toContain('src/agents/<id>/')
    expect(r.out).toContain(ALLOWED)
    expect(r.out).toContain('npm run check:agent-removal')
  })

  it('lets a line allowed by name through once per entry, and fails when an allowed line is gone until --prune drops it', () => {
    expect(check(fixtureRepo({ 'src/main/a.ts': lines("mode: 'tok'") }, [FALSE_HIT])).code).toBe(0)
    const twice = check(
      fixtureRepo({ 'src/main/a.ts': lines("mode: 'tok'", "mode: 'tok'") }, [FALSE_HIT])
    )
    expect(twice.reported).toEqual(['src/main/a.ts:2'])
    const dir = fixtureRepo({ 'src/main/a.ts': lines("mode: 'tok' ") }, [FALSE_HIT, KEPT_NAME])
    const before = check(dir)
    expect(before.code).toBe(1)
    expect(before.out).toContain('src/renderer/b.css  .badge.beta { color: red; }')
    const pruned = check(dir, '--prune')
    expect(pruned.code).toBe(0)
    expect(readAllowed(dir)).toEqual([FALSE_HIT])
  })

  it('stops with exit 2, naming the file, when the allowed lines cannot be read, an entry does not say whether it names an agent, or one that names an agent cites no issue and no ADR', () => {
    const broken = fixtureRepo({ 'src/main/a.ts': lines('const x = 1') }, [])
    fs.writeFileSync(path.join(broken, ALLOWED), '<<<<<<< HEAD\n[]\n')
    const unreadable = check(broken)
    expect(unreadable.code).toBe(2)
    expect(unreadable.out).toContain(ALLOWED)
    const { namesAnAgent: _left, ...noKind } = FALSE_HIT
    expect(check(fixtureRepo({}, [noKind])).out).toContain('"namesAnAgent" must be true')
    const uncited = check(fixtureRepo({}, [{ ...KEPT_NAME, reason: 'kept for now' }]))
    expect(uncited.code).toBe(2)
    expect(uncited.out).toContain('cites the issue it waits for or the ADR that keeps it')
    expect(
      check(
        fixtureRepo({ 'src/renderer/b.css': lines(KEPT_NAME.text) }, [
          { ...KEPT_NAME, reason: 'ADR-0054: a value on disk' }
        ])
      ).code
    ).toBe(0)
  })

  it('lets an agent folder name itself but not another agent, checks kit as common code, and never checks the list', () => {
    const dir = fixtureRepo({
      'src/agents/alpha/main/start.ts': lines('const alphaOwn = 1', 'const betaThere = 2'),
      'src/agents/beta/renderer/ui.tsx': lines("const k = 'tok'", 'const t = beta_tool'),
      'src/agents/kit/shared.ts': lines('const fromKit = alpha')
    })
    expect(check(dir).reported).toEqual([
      'src/agents/alpha/main/start.ts:2',
      'src/agents/kit/shared.ts:1'
    ])
  })

  it('matches any-case words inside names, whole words only as a whole, and quoted words only in quotes', () => {
    const dir = fixtureRepo(
      {
        'src/main/a.ts': lines(
          'const ALPHA_DIR = 1',
          'askFirst()',
          'AskFirstNow()',
          'run(AskFirst)',
          '--first-flag-two',
          "args.push('--first-flag')",
          'const tokens = 1',
          'kind="tok"',
          'kind = `tok`'
        )
      },
      []
    )
    expect(check(dir).reported).toEqual([
      'src/main/a.ts:1',
      'src/main/a.ts:4',
      'src/main/a.ts:6',
      'src/main/a.ts:8',
      'src/main/a.ts:9'
    ])
  })

  it('does not count a comment that only holds doc markers, even one whose prefix is an agent word', () => {
    const dir = fixtureRepo(
      {
        'src/main/a.ts': lines('// CODEX§5', 'run() // CODEX§5 ADR-0054', 'const codexDir = 1'),
        'src/renderer/a.tsx': lines('{/* CODEX§5 */}'),
        'src/renderer/a.css': lines('/* CODEX§5 */')
      },
      []
    )
    expect(check(dir).reported).toEqual(['src/main/a.ts:3'])
  })

  it('reports an id type with one agent left out and an agent picked by its place in a list', () => {
    const dir = fixtureRepo(
      {
        'src/main/a.ts': lines(
          'type Rest = Exclude<AgentId, typeof first>',
          'const second = AGENTS[1]',
          'const last = AGENT_IDS.at(-1)',
          'const every = AGENTS.map((a) => a.id)',
          'type Others = Exclude<SessionBackend, typeof picked>'
        )
      },
      []
    )
    expect(check(dir).reported).toEqual([
      'src/main/a.ts:1',
      'src/main/a.ts:2',
      'src/main/a.ts:3',
      'src/main/a.ts:5'
    ])
  })
})
