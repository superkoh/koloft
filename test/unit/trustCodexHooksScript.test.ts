import { afterEach, expect, it } from 'vitest'
import { execFileSync, spawnSync, type SpawnSyncReturns } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { acceptCodexTrust, codexTrustsFolder } from '../../src/agents/codex/main/codexTrust'

const script = path.resolve(__dirname, '../../scripts/trust-codex-hooks.mjs')

let dir: string
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const LOCAL = path.join('.codex', 'config.toml')
const KOLOFTS = path.join('.koloft', 'codex-home', 'config.toml')

function mainCheckout(): string {
  const commonDir = execFileSync(
    'git',
    ['rev-parse', '--path-format=absolute', '--git-common-dir'],
    { cwd: path.dirname(script), encoding: 'utf8' }
  ).trim()
  return fs.realpathSync(path.dirname(commonDir))
}

function runInAHome(
  has: Record<string, string>,
  linked = false
): { home: string; run: SpawnSyncReturns<string> } {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'trust-codex-hooks-')))
  fs.mkdirSync(path.join(dir, '.codex', 'sessions'), { recursive: true })
  if (linked || !has[LOCAL] || has[KOLOFTS])
    fs.mkdirSync(path.join(dir, '.koloft', 'codex-home'), { recursive: true })
  for (const [file, text] of Object.entries(has)) fs.writeFileSync(path.join(dir, file), text)
  if (linked) fs.symlinkSync(path.join(dir, LOCAL), path.join(dir, KOLOFTS))
  const run = spawnSync('node', [script, '--codex', path.join(dir, 'no-codex')], {
    encoding: 'utf8',
    env: { ...process.env, HOME: dir, CODEX_HOME: undefined }
  })
  return { home: dir, run }
}

// CODEX§11
it.each([
  ['a file with no table for the folder', () => 'model = "gpt-5"\n', undefined],
  [
    'a table for the folder that has a comment after its header and no answer yet, changed in place',
    (repo: string) => `[projects."${repo}"] # work\nkept = 1\n`,
    (repo: string) => `[projects."${repo}"] # work\ntrust_level = "trusted"\nkept = 1\n`
  ]
])(
  "runs under plain node and writes the folder's trust table the way the app does, so the app adds no second table for it, from %s",
  (_, before, after) => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'trust-codex-hooks-')))
    const config = path.join(dir, 'config.toml')
    const repo = mainCheckout()
    fs.writeFileSync(config, before(repo))

    const run = spawnSync(
      'node',
      [script, '--config', config, '--codex', path.join(dir, 'no-codex')],
      { encoding: 'utf8' }
    )
    expect(run.stderr).toMatch(/could not start .*no-codex app-server/)
    expect(codexTrustsFolder(config, repo)).toBe(true)
    if (after) expect(fs.readFileSync(config, 'utf8')).toBe(after(repo))

    acceptCodexTrust(config, repo)
    expect(fs.readFileSync(config, 'utf8').match(/^\[projects\./gm)).toHaveLength(1)
  }
)

// CODEX§16 ADR-0039
it.each<{
  on: string
  has: Record<string, string>
  linked?: true
  writes: string
  leavesOut?: string
}>([
  {
    on: 'a machine where ~/.codex holds only the session folders it shares with Koloft',
    has: { [KOLOFTS]: 'model = "k"\n' },
    writes: KOLOFTS,
    leavesOut: LOCAL
  },
  {
    on: 'a machine where Koloft’s config.toml is a link to the one in ~/.codex',
    has: { [LOCAL]: 'model = "own"\n' },
    linked: true,
    writes: LOCAL
  },
  {
    on: 'a machine Koloft never used',
    has: { [LOCAL]: 'model = "own"\n' },
    writes: LOCAL,
    leavesOut: KOLOFTS
  },
  {
    on: 'a machine Koloft used where neither folder has a config.toml',
    has: {},
    writes: KOLOFTS,
    leavesOut: LOCAL
  }
])('with no file named, trusts the folder in the config.toml that Codex reads on $on', (c) => {
  const { home, run } = runInAHome(c.has, c.linked)
  expect(run.stderr).toMatch(/could not start .*no-codex app-server/)
  expect(codexTrustsFolder(path.join(home, c.writes), mainCheckout())).toBe(true)
  if (c.leavesOut) expect(fs.existsSync(path.join(home, c.leavesOut))).toBe(false)
  if (c.linked) expect(fs.lstatSync(path.join(home, KOLOFTS)).isSymbolicLink()).toBe(true)
})

it('with no file named, asks which one is meant and changes neither when ~/.codex and Koloft’s Codex home each have a config.toml of their own', () => {
  const both = { [LOCAL]: 'model = "own"\n', [KOLOFTS]: 'model = "k"\n' }
  const { home, run } = runInAHome(both)
  expect(run.status).toBe(1)
  expect(run.stderr).toMatch(/both .* exist; pass --config/)
  for (const [file, text] of Object.entries(both))
    expect(fs.readFileSync(path.join(home, file), 'utf8')).toBe(text)
})
