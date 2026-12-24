import { afterEach, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { acceptCodexTrust, codexTrustsFolder } from '../../src/agents/codex/main/codexTrust'

const script = path.resolve(__dirname, '../../scripts/trust-codex-hooks.mjs')

let dir: string
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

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
    const commonDir = execFileSync(
      'git',
      ['rev-parse', '--path-format=absolute', '--git-common-dir'],
      { cwd: path.dirname(script), encoding: 'utf8' }
    ).trim()
    const repo = fs.realpathSync(path.dirname(commonDir))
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
