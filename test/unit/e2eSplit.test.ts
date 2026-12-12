import { describe, it, expect, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
// @ts-expect-error
import * as untyped from '../../scripts/e2e/split.mjs'

type Report = {
  suites?: { file: string }[]
  errors?: unknown[]
  stats?: Record<string, number | string>
}
const { splitFiles, mergeReports, realAccountsGiven, runnerSwitches } = untyped as {
  runnerSwitches: (testDir: string) => Set<string>
  splitFiles: (
    testDir: string,
    files: string[],
    realAccounts: boolean
  ) => { here: string[]; vm: string[] }
  mergeReports: (reports: (Report | null)[]) => Report | null
  realAccountsGiven: (env: Record<string, string | undefined>) => boolean
}

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

function testDir(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-split-'))
  dirs.push(dir)
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    fs.writeFileSync(path.join(dir, name), text)
  }
  return dir
}

describe('which e2e files stay on this Mac', () => {
  const dir = () =>
    testDir({
      'helpers/docker.ts': '',
      'helpers/screenCompare.ts': '',
      'helpers/lab.ts': "export * from './docker'\n",
      'helpers/env.ts': 'const gh = process.env.KOLOFT_SMOKE_GH\n',
      'plain.spec.ts': "import { setupE2EEnv } from './helpers/env'\n",
      'lab.spec.ts': "import { startLab } from './helpers/lab'\n",
      'shots.spec.ts': "import { expectScreen } from './helpers/screenCompare'\n",
      'smoke.spec.ts': 'const claude = process.env.KOLOFT_SMOKE_CLAUDE\n',
      'nested/deep.spec.ts': "import x from '../helpers/docker.ts'\n",
      'required.spec.ts': "const lab = require('./helpers/lab.js')\n"
    })

  it('keeps a file that reaches the Docker lab or the screen baselines, through any helper chain', () => {
    const d = dir()
    const files = [
      'plain.spec.ts',
      'lab.spec.ts',
      'shots.spec.ts',
      'smoke.spec.ts',
      'nested/deep.spec.ts',
      'required.spec.ts'
    ]
    expect(splitFiles(d, files, false)).toEqual({
      here: ['lab.spec.ts', 'shots.spec.ts', 'nested/deep.spec.ts', 'required.spec.ts'],
      vm: ['plain.spec.ts', 'smoke.spec.ts']
    })
  })

  it('keeps a file that reads real accounts only when the run was given them, not every file whose helper mentions one', () => {
    const d = dir()
    expect(splitFiles(d, ['plain.spec.ts', 'smoke.spec.ts'], true)).toEqual({
      here: ['smoke.spec.ts'],
      vm: ['plain.spec.ts']
    })
  })

  it('counts a run as given real accounts only when a KOLOFT_SMOKE_ variable holds a value', () => {
    expect(realAccountsGiven({ KOLOFT_SMOKE_CLAUDE: '', KOLOFT_E2E_X: '1' })).toBe(false)
    expect(realAccountsGiven({ KOLOFT_SMOKE_CLAUDE: '/bin/claude' })).toBe(true)
  })
})

describe('the switches a VM run takes along', () => {
  it('are the KOLOFT_ variables the specs and helpers read, not the ones only the app’s children read, and never a real account', () => {
    const d = testDir({
      'opt-in.spec.ts': "test.skip(process.env.KOLOFT_REAL_INSTALL !== '1')\n",
      'helpers/env.ts': 'const a = process.env.KOLOFT_SMOKE_ACCOUNT\n',
      'fixtures/fake-agent.js': 'const tab = process.env.KOLOFT_TAB_ID\n'
    })
    expect([...runnerSwitches(d)]).toEqual(['KOLOFT_REAL_INSTALL'])
  })
})

describe('merging the two halves’ JSON reports', () => {
  it('holds both halves’ files, errors and counts, and spans both halves’ time, so local-verify sees every spec', () => {
    const merged = mergeReports([
      {
        suites: [{ file: 'a.spec.ts' }],
        errors: [],
        stats: {
          startTime: '2026-01-01T00:00:10.000Z',
          duration: 5000,
          expected: 3,
          unexpected: 0,
          flaky: 1,
          skipped: 2
        }
      },
      null,
      {
        suites: [{ file: 'b.spec.ts' }],
        errors: ['boom'],
        stats: {
          startTime: '2026-01-01T00:00:00.000Z',
          duration: 8000,
          expected: 1,
          unexpected: 1,
          flaky: 0,
          skipped: 0
        }
      }
    ])
    expect(merged?.suites?.map((s) => s.file)).toEqual(['a.spec.ts', 'b.spec.ts'])
    expect(merged?.errors).toEqual(['boom'])
    expect(merged?.stats).toEqual({
      startTime: '2026-01-01T00:00:00.000Z',
      duration: 15000,
      expected: 4,
      unexpected: 1,
      flaky: 1,
      skipped: 2
    })
  })

  it('gives no report when neither half wrote one', () => {
    expect(mergeReports([null, null])).toBeNull()
  })
})
