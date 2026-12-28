import { describe, it, expect, afterEach } from 'vitest'
import { execFileSync, spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

const REPO = path.resolve(__dirname, '../..')
const SPEC = 'test/e2e/flow.spec.ts'
const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com'
}

const FLOW = `import { test, expect } from './helpers/app'
import { startSessionIn } from './helpers/p1'

const KINDS = ['claude', 'codex', 'agy'] as const
type Kind = (typeof KINDS)[number]

const WAIT_MS = 2000

async function openRow(page: Page, name: string): Promise<void> {
  await page.locator('.ws-row', { hasText: name }).click()
}

async function openRowAndWait(page: Page, name: string): Promise<void> {
  await openRow(page, name)
  await page.waitForTimeout(WAIT_MS)
}

async function seedNotes(page: Page): Promise<void> {
  await page.fill('.notes', 'seed')
}

test('starts a session', async ({ page }) => {
  await startSessionIn(page, 'ws-a')
  await expect(page.locator('.ws-row')).toHaveCount(1)
})

test('clicks a row', async ({ page }) => {
  await openRow(page, 'ws-a')
})

test('opens a row and waits', async ({ page }) => {
  await openRowAndWait(page, 'ws-a')
})

test('writes notes', async ({ page }) => {
  await seedNotes(page)
})

test.describe('the sidebar', () => {
  test.beforeEach(async ({ page }) => {
    const settled = await page.waitForSelector('.ws-row')
    await page.keyboard.press('Escape')
  })

  test('shows rows', async ({ page }) => {
    await expect(page.locator('.ws-row')).toHaveCount(2)
  })

  test('hides rows', async ({ page }) => {
    await page.click('.hide')
  })
})

for (const kind of KINDS) {
  test(\`starts a \${kind} tab\`, async ({ page }) => {
    await startSessionIn(page, kind)
  })
}

test('names a kind', async () => {
  const kind: Kind = 'claude'
  expect(kind).toBe('claude')
})
`

const CASES = {
  startsASession: "test('starts a session'",
  clicksARow: "test('clicks a row'",
  opensARowAndWaits: "test('opens a row and waits'",
  writesNotes: "test('writes notes'",
  showsRows: "test('shows rows'",
  hidesRows: "test('hides rows'",
  loop: 'test(`starts a ${kind} tab`',
  namesAKind: "test('names a kind'"
}

const createdDirs: string[] = []
afterEach(() => {
  for (const d of createdDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8' }).trim()
}

function lineOf(src: string, needle: string): number {
  const at = src.split('\n').findIndex((l) => l.includes(needle))
  if (at < 0) throw new Error(`${needle} is not in the spec`)
  return at + 1
}

const at = (src: string, needle: string, spec = SPEC): string => `${spec}:${lineOf(src, needle)}`

function replace(src: string, from: string, to: string): string {
  if (!src.includes(from)) throw new Error(`${from} is not in the spec`)
  return src.replace(from, to)
}

type Ran = { out: string[]; err: string; status: number | null }

function repo(files: { [file: string]: string | Buffer }) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-e2ecases-')))
  createdDirs.push(dir)
  fs.mkdirSync(path.join(dir, 'scripts/e2e'), { recursive: true })
  fs.copyFileSync(path.join(REPO, 'scripts/e2e-cases.mjs'), path.join(dir, 'scripts/e2e-cases.mjs'))
  fs.copyFileSync(path.join(REPO, 'scripts/e2e/cases.mjs'), path.join(dir, 'scripts/e2e/cases.mjs'))
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'))
  const write = (more: { [file: string]: string | Buffer }): void => {
    for (const [file, text] of Object.entries(more)) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
      fs.writeFileSync(path.join(dir, file), text)
    }
  }
  const commit = (message: string): void => {
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', message)
  }
  git(dir, 'init', '-q', '-b', 'main')
  write({ '.gitignore': 'node_modules\n', ...files })
  commit('base')
  git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  git(dir, 'checkout', '-q', '-b', 'feat')
  const run = (...args: string[]): Ran => {
    const r = spawnSync(process.execPath, [path.join(dir, 'scripts/e2e-cases.mjs'), ...args], {
      cwd: dir,
      env: GIT_ENV,
      encoding: 'utf8'
    })
    return { out: r.stdout.split('\n').filter((l) => l !== ''), err: r.stderr, status: r.status }
  }
  return { dir, write, commit, run }
}

function picksAfter(after: string): Ran {
  const r = repo({ [SPEC]: FLOW })
  r.write({ [SPEC]: after })
  return r.run()
}

const SAMPLE_NOTE = /every case there runs it/
const EACH_KIND_NOTE = /each kind of tab/

describe('node scripts/e2e-cases.mjs, from what the branch changed in the e2e specs', () => {
  it('prints a case whose own code changed as <spec>:<line of its test( call>, and no other case', () => {
    const after = replace(FLOW, 'toHaveCount(2)', 'toHaveCount(3)')
    const r = picksAfter(after)
    expect(r.status).toBe(0)
    expect(r.out).toEqual([at(after, CASES.showsRows)])
  })

  it('picks a case a line was only deleted from', () => {
    const after = replace(FLOW, "  await expect(page.locator('.ws-row')).toHaveCount(1)\n", '')
    expect(picksAfter(after).out).toEqual([at(after, CASES.startsASession)])
  })

  it('picks the cases that use a changed helper, directly or through another helper, and says on stderr why each was picked', () => {
    const after = replace(FLOW, '{ hasText: name }).click()', '{ hasText: name }).dblclick()')
    const r = picksAfter(after)
    const lines = [at(after, CASES.clicksARow), at(after, CASES.opensARowAndWaits)]
    expect(r.out).toEqual(lines)
    for (const l of lines) expect(r.err).toMatch(new RegExp(`:${l.split(':')[1]}\\s+\\S`))
  })

  it.each([
    ['a constant', 'const WAIT_MS = 2000', 'const WAIT_MS = 3000', CASES.opensARowAndWaits],
    [
      'a type',
      'type Kind = (typeof KINDS)[number]',
      "type Kind = (typeof KINDS)[number] | 'none'",
      CASES.namesAKind
    ]
  ])('picks the cases that use %s whose code changed', (_, from, to, picked) => {
    const after = replace(FLOW, from, to)
    expect(picksAfter(after).out).toEqual([at(after, picked)])
  })

  it('picks the case a loop generates from a changed constant, and the cases using a type built from that constant', () => {
    const after = replace(FLOW, "'agy'] as const", "'agy', 'other'] as const")
    expect(picksAfter(after).out).toEqual([at(after, CASES.loop), at(after, CASES.namesAKind)])
  })

  it('picks the one line of a loop that generates a case per kind of tab when its header changed', () => {
    const after = replace(
      FLOW,
      'for (const kind of KINDS) {',
      'for (const kind of KINDS.slice(0, 2)) {'
    )
    const r = picksAfter(after)
    expect(r.out).toEqual([at(after, CASES.loop)])
    expect(r.err).toMatch(SAMPLE_NOTE)
  })

  it.each([
    ['a changed line of its beforeEach', "press('Escape')", "press('Tab')"],
    [
      'a line deleted from its beforeEach, though that line declared a name',
      "    const settled = await page.waitForSelector('.ws-row')\n",
      ''
    ],
    [
      'a line added to its describe body outside its cases',
      "test.describe('the sidebar', () => {\n",
      "test.describe('the sidebar', () => {\n  test.describe.configure({ mode: 'serial' })\n"
    ],
    [
      'its whole beforeEach deleted',
      "  test.beforeEach(async ({ page }) => {\n    const settled = await page.waitForSelector('.ws-row')\n    await page.keyboard.press('Escape')\n  })\n\n",
      ''
    ]
  ])(
    'picks one case of a group as a sample for %s, and says every case there runs it and to add one case per kind of tab',
    (_, from, to) => {
      const after = replace(FLOW, from, to)
      const r = picksAfter(after)
      expect(r.out).toHaveLength(1)
      expect([at(after, CASES.showsRows), at(after, CASES.hidesRows)]).toContain(r.out[0])
      expect(r.err).toMatch(SAMPLE_NOTE)
      expect(r.err).toMatch(EACH_KIND_NOTE)
    }
  )

  it('picks the case a loop makes as a sample when a declaration line is deleted from the loop body', () => {
    const before = replace(
      FLOW,
      'for (const kind of KINDS) {\n',
      'for (const kind of KINDS) {\n  const settled = page.waitForSelector(`.${kind}`)\n'
    )
    const r = repo({ [SPEC]: before })
    r.write({ [SPEC]: FLOW })
    const ran = r.run()
    expect(ran.out).toEqual([at(FLOW, CASES.loop)])
    expect(ran.err).toMatch(SAMPLE_NOTE)
  })

  it('picks the cases that use any name a changed destructuring declaration binds', () => {
    const before = replace(
      FLOW,
      'const WAIT_MS = 2000\n',
      "const WAIT_MS = 2000\nconst [FIRST_KIND, { label: SECOND_LABEL }] = [KINDS[0], { label: 'codex' }]\n"
    )
    const withUse = replace(
      before,
      '  await seedNotes(page)\n',
      "  await seedNotes(page)\n  expect(SECOND_LABEL).toBe('codex')\n"
    )
    const after = replace(withUse, "{ label: 'codex' }]", "{ label: 'agy' }]")
    const r = repo({ [SPEC]: withUse })
    r.write({ [SPEC]: after })
    expect(r.run().out).toEqual([at(after, CASES.writesNotes)])
  })

  it('picks every case of a new spec file not yet added to git', () => {
    const r = repo({ 'test/e2e/other.spec.ts': "import { test } from './helpers/app'\n" })
    r.write({ [SPEC]: FLOW })
    const every = [...new Set(Object.values(CASES).map((c) => at(FLOW, c)))].sort(
      (a, b) => Number(a.split(':')[1]) - Number(b.split(':')[1])
    )
    expect(r.run().out).toEqual(every)
  })

  const WITH_USE = replace(
    FLOW,
    'const WAIT_MS = 2000\n',
    'const WAIT_MS = 2000\n\ntest.use({ viewport: { width: 1200, height: 800 } })\n'
  )

  it.each([
    ['added', FLOW, WITH_USE],
    ['deleted', WITH_USE, FLOW]
  ])(
    'picks one case of the whole file as a sample for a file-level test.use %s',
    (_, before, after) => {
      const r = repo({ [SPEC]: before })
      r.write({ [SPEC]: after })
      const ran = r.run()
      const every = Object.values(CASES).map((c) => at(after, c))
      expect(ran.out).toHaveLength(1)
      expect(every).toContain(ran.out[0])
      expect(ran.err).toMatch(SAMPLE_NOTE)
    }
  )

  it('picks nothing for a change to only an import line', () => {
    const after = replace(
      FLOW,
      "import { startSessionIn } from './helpers/p1'",
      "import { startSessionIn, wsRows } from './helpers/p1'"
    )
    const r = picksAfter(after)
    expect(r.status).toBe(0)
    expect(r.out).toEqual([])
  })

  it('picks nothing for a whole case and the whole helper only it used, both deleted', () => {
    const noHelper = replace(
      FLOW,
      "async function seedNotes(page: Page): Promise<void> {\n  await page.fill('.notes', 'seed')\n}\n\n",
      ''
    )
    const after = replace(
      noHelper,
      "test('writes notes', async ({ page }) => {\n  await seedNotes(page)\n})\n\n",
      ''
    )
    expect(picksAfter(after).out).toEqual([])
  })

  it('reads commits on the branch and uncommitted edits against where the branch left origin/main, not what origin/main changed since', () => {
    const r = repo({ [SPEC]: FLOW })
    const committed = replace(FLOW, 'toHaveCount(2)', 'toHaveCount(3)')
    r.write({ [SPEC]: committed })
    r.commit('branch edit')
    git(r.dir, 'checkout', '-q', 'main')
    r.write({ [SPEC]: replace(FLOW, "openRow(page, 'ws-a')", "openRow(page, 'ws-b')") })
    r.commit('main moved')
    git(r.dir, 'update-ref', 'refs/remotes/origin/main', 'main')
    git(r.dir, 'checkout', '-q', 'feat')
    const after = replace(committed, "page.click('.hide')", "page.click('.hide-all')")
    r.write({ [SPEC]: after })
    expect(r.run().out).toEqual([at(after, CASES.showsRows), at(after, CASES.hidesRows)])
  })

  it('reads a spec in a folder under test/e2e', () => {
    const nested = 'test/e2e/blackbox/bb.spec.ts'
    const r = repo({ [SPEC]: FLOW, [nested]: FLOW })
    const after = replace(FLOW, 'toHaveCount(2)', 'toHaveCount(3)')
    r.write({ [nested]: after })
    expect(r.run().out).toEqual([at(after, CASES.showsRows, nested)])
  })

  it('names a changed helper and fixture beside the specs on stderr, and prints no case for them', () => {
    const r = repo({
      [SPEC]: FLOW,
      'test/e2e/helpers/p1.ts': 'export const startSessionIn = 1\n',
      'test/e2e/fixtures/fake-claude.js': 'console.log(1)\n'
    })
    r.write({
      'test/e2e/helpers/p1.ts': 'export const startSessionIn = 2\n',
      'test/e2e/fixtures/fake-claude.js': 'console.log(2)\n'
    })
    const ran = r.run()
    expect(ran.out).toEqual([])
    expect(ran.err).toContain('test/e2e/helpers/p1.ts')
    expect(ran.err).toContain('test/e2e/fixtures/fake-claude.js')
  })

  it('names a changed screenshot by its snapshot folder on stderr', () => {
    const folder = 'test/e2e/flow.spec.ts-snapshots'
    const png = (n: number): Buffer => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, n, 0, 0xff])
    const r = repo({ [SPEC]: FLOW, [`${folder}/flow-top.darwin27.png`]: png(1) })
    r.write({ [`${folder}/flow-top.darwin27.png`]: png(2) })
    const ran = r.run()
    expect(ran.out).toEqual([])
    expect(ran.err).toContain(`${folder}/`)
    expect(ran.err).not.toContain('flow-top.darwin27.png')
  })
})

describe('node scripts/e2e-cases.mjs --uses', () => {
  it('prints the cases of the named spec that use the word, directly or through a helper of that spec', () => {
    const r = repo({ [SPEC]: FLOW })
    expect(r.run('--uses', 'waitForTimeout', SPEC).out).toEqual([at(FLOW, CASES.opensARowAndWaits)])
  })

  it('takes several words', () => {
    const r = repo({ [SPEC]: FLOW })
    expect(r.run('--uses', 'waitForTimeout', '--uses', 'seedNotes', SPEC).out).toEqual([
      at(FLOW, CASES.opensARowAndWaits),
      at(FLOW, CASES.writesNotes)
    ])
  })

  it('picks one case of a group as a sample when the word is in the code every case of it runs', () => {
    const r = repo({ [SPEC]: FLOW })
    const ran = r.run('--uses', 'Escape', SPEC)
    expect(ran.out).toHaveLength(1)
    expect([at(FLOW, CASES.showsRows), at(FLOW, CASES.hidesRows)]).toContain(ran.out[0])
    expect(ran.err).toMatch(SAMPLE_NOTE)
  })

  it('looks in every spec when none is named, those in folders under test/e2e too', () => {
    const nested = 'test/e2e/blackbox/bb.spec.ts'
    const other = 'test/e2e/other.spec.ts'
    const r = repo({
      [SPEC]: FLOW,
      [nested]: FLOW,
      [other]: "import { test } from './helpers/app'\n\ntest('does nothing', async () => {})\n"
    })
    expect(r.run('--uses', 'seedNotes').out.sort()).toEqual(
      [at(FLOW, CASES.writesNotes), at(FLOW, CASES.writesNotes, nested)].sort()
    )
  })
})
