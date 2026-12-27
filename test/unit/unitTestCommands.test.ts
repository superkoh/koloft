import { afterAll, describe, expect, it } from 'vitest'
import { execFileSync, spawn } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

const REPO = path.resolve(__dirname, '../..')
const APPLE_SILICON_MAC = process.platform === 'darwin' && process.arch === 'arm64'
const HIGHEST_PRIORITY_THAT_YIELDS_TO_THE_VM = 20
const WHERE_LOWERING_ENDS_THE_RUN = [
  '/usr/bin/sandbox-exec',
  '-p',
  `(version 1)(allow default)
  (deny process-exec (literal "/usr/sbin/taskpolicy"))
  (allow process-exec (literal "/bin/ps") (with no-sandbox))`
]
const PRINT_PRIORITY_OF_THREE_NEW_PROCESSES = [
  '-c',
  "for i in 1 2 3; do /bin/sh -c 'ps -o pri= -p $$; :'; done"
]
const givesWay = (priorities: string) =>
  Math.max(...priorities.trim().split(/\s+/).map(Number)) <= HIGHEST_PRIORITY_THAT_YIELDS_TO_THE_VM
const PROBE = `
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
test('good', () => {
  const priorities = execFileSync('/bin/sh', ${JSON.stringify(PRINT_PRIORITY_OF_THREE_NEW_PROCESSES)})
  writeFileSync(new URL('priorities', import.meta.url), priorities)
})
test('bad', () => {
  throw new Error('bad ran')
})
`

const projects: string[] = []
afterAll(() => {
  for (const dir of projects) fs.rmSync(dir, { recursive: true, force: true })
})

function projectWithOneGoodAndOneBadTest(machine: { tart: boolean }) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-unit-commands-')))
  projects.push(dir)
  const bin = path.join(dir, 'bin')
  fs.mkdirSync(bin)
  fs.symlinkSync(process.execPath, path.join(bin, 'node'))
  const npm = execFileSync('/bin/sh', ['-c', 'command -v npm'], { encoding: 'utf8' }).trim()
  fs.symlinkSync(npm, path.join(bin, 'npm'))
  if (machine.tart)
    fs.writeFileSync(path.join(bin, 'tart'), '#!/bin/sh\necho 2.0.0\n', { mode: 0o755 })
  const envWithoutTheOuterVitestOrTheRealTart = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: process.env.HOME,
    NO_COLOR: '1',
    npm_config_logs_max: '0',
    npm_config_update_notifier: 'false'
  }
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      env: envWithoutTheOuterVitestOrTheRealTart
    })
  git('init', '-q', '-b', 'main')
  git('commit', '-q', '--allow-empty', '-m', 'init')
  fs.copyFileSync(path.join(REPO, 'package.json'), path.join(dir, 'package.json'))
  fs.symlinkSync(path.join(REPO, 'scripts'), path.join(dir, 'scripts'))
  fs.writeFileSync(path.join(dir, 'probe.test.mjs'), PROBE)

  return {
    npmRun: (script: string, ...options: string[]) =>
      new Promise<{ code: number | null; output: string }>((resolve, reject) => {
        const [program, ...args] = [
          ...(process.platform === 'darwin' && !machine.tart ? WHERE_LOWERING_ENDS_THE_RUN : []),
          ...[path.join(bin, 'npm'), 'run', script, '--', '--globals', ...options]
        ]
        const child = spawn(program, args, {
          cwd: dir,
          env: envWithoutTheOuterVitestOrTheRealTart,
          stdio: ['ignore', 'pipe', 'pipe']
        })
        let output = ''
        child.stdout.on('data', (chunk) => (output += chunk))
        child.stderr.on('data', (chunk) => (output += chunk))
        child.on('error', reject)
        child.on('close', (code) => resolve({ code, output }))
      }),
    itsTestsGaveWay: () => givesWay(fs.readFileSync(path.join(dir, 'priorities'), 'utf8'))
  }
}

const thisTestGivesWay = () =>
  givesWay(execFileSync('/bin/sh', PRINT_PRIORITY_OF_THREE_NEW_PROCESSES, { encoding: 'utf8' }))

describe.concurrent('the unit test commands', () => {
  it.each(['test:unit', 'test:unit:changed', 'test:unit:watch'])(
    '%s runs what its options pick, and gives way to the test VM on a Mac that can have one',
    async (script) => {
      const project = projectWithOneGoodAndOneBadTest({ tart: true })

      const { code, output } = await project.npmRun(script, '-t', 'good')

      expect(output).toMatch(/Tests +1 passed \| 1 skipped/)
      expect(code).toBe(0)
      expect(project.itsTestsGaveWay()).toBe(APPLE_SILICON_MAC || thisTestGivesWay())
    }
  )

  it('without tart the tests are never lowered, as nothing could lift them again', async () => {
    const project = projectWithOneGoodAndOneBadTest({ tart: false })

    const { code, output } = await project.npmRun('test:unit', '-t', 'good')

    expect(output).toMatch(/Tests +1 passed \| 1 skipped/)
    expect(code).toBe(0)
    expect(project.itsTestsGaveWay()).toBe(thisTestGivesWay())
  })

  it('a red test shows in the output and in the exit code', async () => {
    const project = projectWithOneGoodAndOneBadTest({ tart: true })

    const { code, output } = await project.npmRun('test:unit')

    expect(output).toContain('Error: bad ran')
    expect(output).toMatch(/Tests +1 failed \| 1 passed/)
    expect(code).toBe(1)
  })
})
