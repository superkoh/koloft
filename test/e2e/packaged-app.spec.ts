import { execFileSync, spawn, type ChildProcess } from 'child_process'
import fs from 'fs'
import net from 'net'
import os from 'os'
import path from 'path'
import { test, expect } from './helpers/app'
import { E2E_CLAUDE_ACCOUNT, E2E_CLAUDE_ACCOUNT_KEY, type E2EEnv } from './helpers/env'

const REPO_ROOT = path.join(__dirname, '..', '..')
const PACKAGED_BUILD_APIKEY_SVC = 'koloft-anthropic-api'
const PACKING_TAKES_UP_TO_MS = 10 * 60_000
const BOOTS_WITHIN_MS = 30_000
const A_REFUSED_START_ENDS_WITHIN_MS = 15_000
const AN_EVERY_MINUTE_JOB_FIRES_WITHIN_MS = 75_000
const POLL_MS = 200

let packedDir: string | undefined
let koloftApp: string

function packTheApp(): string {
  packedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-packaged-'))
  execFileSync(
    'npx',
    [
      'electron-builder',
      '--mac',
      '--arm64',
      '--dir',
      '-c.mac.identity=-',
      '-c.npmRebuild=false',
      `-c.directories.output=${packedDir}`
    ],
    { cwd: REPO_ROOT, stdio: 'ignore' }
  )
  return path.join(packedDir, 'mac-arm64', 'Koloft.app')
}

test.beforeAll(() => {
  test.setTimeout(PACKING_TAKES_UP_TO_MS)
  koloftApp = process.env.KOLOFT_PACKAGED_APP ?? packTheApp()
})

test.afterAll(() => {
  if (packedDir) fs.rmSync(packedDir, { recursive: true, force: true })
})

function copyOfTheApp(env: E2EEnv): string {
  const copy = path.join(env.home, 'Koloft.app')
  execFileSync('cp', ['-cR', koloftApp, copy])
  return copy
}

const resourcesOf = (app: string): string => path.join(app, 'Contents', 'Resources')

function withThePackagedKeychainEntry(env: E2EEnv): void {
  const entries = JSON.parse(fs.readFileSync(env.keychainFile, 'utf8')) as Record<string, unknown>
  entries[PACKAGED_BUILD_APIKEY_SVC] = { [E2E_CLAUDE_ACCOUNT]: E2E_CLAUDE_ACCOUNT_KEY }
  fs.writeFileSync(env.keychainFile, JSON.stringify(entries), { mode: 0o600 })
}

interface Run {
  child: ChildProcess
  output: () => string
}

function start(
  env: E2EEnv,
  opts: { app?: string; args?: string[]; extraEnv?: Record<string, string> } = {}
): Run {
  withThePackagedKeychainEntry(env)
  let text = ''
  const child = spawn(
    path.join(opts.app ?? koloftApp, 'Contents', 'MacOS', 'Koloft'),
    [...(opts.args ?? []), `--user-data-dir=${env.userData}`, ...env.extraArgs],
    { env: { ...env.launchEnv, ...opts.extraEnv } as Record<string, string> }
  )
  child.stdout?.on('data', (d: Buffer) => (text += d.toString()))
  child.stderr?.on('data', (d: Buffer) => (text += d.toString()))
  return { child, output: () => text }
}

const ended = (run: Run): boolean => run.child.exitCode !== null || run.child.signalCode !== null

const failed = (run: Run): boolean => ended(run) && run.child.exitCode !== 0

function stop(run: Run): void {
  if (!ended(run)) run.child.kill('SIGKILL')
}

function playwrightCliWritten(env: E2EEnv): boolean {
  const commands = path.join(env.userData, 'commands')
  return (
    fs.existsSync(commands) &&
    fs
      .readdirSync(commands)
      .some((entry) => fs.existsSync(path.join(commands, entry, 'bin', 'playwright-cli')))
  )
}

async function until(test: () => boolean, deadlineMs: number): Promise<boolean> {
  const end = Date.now() + deadlineMs
  while (Date.now() < end) {
    if (test()) return true
    await new Promise((r) => setTimeout(r, POLL_MS))
  }
  return test()
}

function markerScript(env: E2EEnv, marker: string): string {
  const script = path.join(env.home, 'writes-marker.js')
  fs.writeFileSync(script, `require('fs').writeFileSync(${JSON.stringify(marker)}, 'ran')\n`)
  return script
}

function portAnswers(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1')
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => resolve(false))
  })
}

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo
      server.close(() => resolve(port))
    })
  })
}

test.describe('the packaged Koloft.app runs no code but its own', () => {
  test('ELECTRON_RUN_AS_NODE does not turn it into a plain Node that runs a script it is given', async ({
    env
  }) => {
    const marker = path.join(env.home, 'run-as-node.txt')
    const run = start(env, {
      args: [markerScript(env, marker)],
      extraEnv: { ELECTRON_RUN_AS_NODE: '1' }
    })
    try {
      await until(() => fs.existsSync(marker) || playwrightCliWritten(env), BOOTS_WITHIN_MS)
      expect(fs.existsSync(marker)).toBe(false)
      expect(playwrightCliWritten(env)).toBe(true)
    } finally {
      stop(run)
    }
  })

  test('NODE_OPTIONS --require, --inspect and --remote-debugging-port do nothing', async ({
    env
  }) => {
    const marker = path.join(env.home, 'node-options.txt')
    const [inspect, debugging] = [await freePort(), await freePort()]
    const run = start(env, {
      args: [`--inspect=127.0.0.1:${inspect}`, `--remote-debugging-port=${debugging}`],
      extraEnv: { NODE_OPTIONS: `--require ${markerScript(env, marker)}` }
    })
    try {
      expect(await until(() => playwrightCliWritten(env), BOOTS_WITHIN_MS)).toBe(true)
      expect(fs.existsSync(marker)).toBe(false)
      expect(await portAnswers(inspect)).toBe(false)
      expect(await portAnswers(debugging)).toBe(false)
    } finally {
      stop(run)
    }
  })

  test('only the two native files node-pty loads sit outside app.asar', () => {
    const ptyDir = path.join(
      resourcesOf(koloftApp),
      'app.asar.unpacked',
      'node_modules',
      'node-pty'
    )
    const files = fs
      .readdirSync(ptyDir, { recursive: true, withFileTypes: true })
      .filter((d) => d.isFile())
      .map((d) => path.relative(ptyDir, path.join(d.parentPath, d.name)))
      .sort()
    expect(files).toEqual(['build/Release/pty.node', 'build/Release/spawn-helper'])
  })

  test('a changed pty.node stops it before it starts', async ({ env }) => {
    const copy = copyOfTheApp(env)
    const ptyNode = path.join(
      resourcesOf(copy),
      'app.asar.unpacked',
      'node_modules',
      'node-pty',
      'build',
      'Release',
      'pty.node'
    )
    fs.appendFileSync(ptyNode, 'changed')
    const run = start(env, { app: copy })
    try {
      await until(() => ended(run), A_REFUSED_START_ENDS_WITHIN_MS)
      expect(failed(run)).toBe(true)
      expect(playwrightCliWritten(env)).toBe(false)
    } finally {
      stop(run)
    }
  })

  test('a changed app.asar header does not run, nor an app folder in place of app.asar', async ({
    env
  }) => {
    const copy = copyOfTheApp(env)
    const asar = path.join(resourcesOf(copy), 'app.asar')
    const fd = fs.openSync(asar, 'r+')
    fs.writeSync(fd, Buffer.from('XXXX'), 0, 4, 24)
    fs.closeSync(fd)
    const headerRun = start(env, { app: copy })
    try {
      await until(() => ended(headerRun), A_REFUSED_START_ENDS_WITHIN_MS)
      expect(failed(headerRun)).toBe(true)
      expect(playwrightCliWritten(env)).toBe(false)
    } finally {
      stop(headerRun)
    }

    fs.rmSync(asar)
    const marker = path.join(env.home, 'app-folder.txt')
    const appFolder = path.join(resourcesOf(copy), 'app')
    fs.mkdirSync(appFolder)
    fs.writeFileSync(
      path.join(appFolder, 'package.json'),
      JSON.stringify({ name: 'koloft', main: 'main.js' })
    )
    fs.copyFileSync(markerScript(env, marker), path.join(appFolder, 'main.js'))
    const folderRun = start(env, { app: copy })
    try {
      await until(() => fs.existsSync(marker) || ended(folderRun), A_REFUSED_START_ENDS_WITHIN_MS)
      expect(fs.existsSync(marker)).toBe(false)
    } finally {
      stop(folderRun)
    }
  })
})

test('the packaged Koloft.app starts a session that draws its status line and runs playwright-cli on the Node it ships', async ({
  env
}) => {
  test.setTimeout(BOOTS_WITHIN_MS + AN_EVERY_MINUTE_JOB_FIRES_WITHIN_MS + 30_000)
  const version = path.join(env.home, 'playwright-cli-version.txt')
  fs.writeFileSync(
    path.join(env.home, 'fake-claude-task-line'),
    `/sh playwright-cli --version > '${version}.part' 2>&1; mv '${version}.part' '${version}'`
  )
  fs.writeFileSync(
    path.join(env.userData, 'cron.json'),
    JSON.stringify({
      version: 1,
      jobs: [
        {
          id: 'packaged-smoke',
          workspacePath: env.workspaces.a,
          name: 'packaged smoke',
          task: 'start',
          schedule: { kind: 'every', n: 1, unit: 'minutes' },
          permission: 'same',
          enabled: true,
          createdAt: 1,
          history: []
        }
      ]
    })
  )
  const statusLine = path.join(env.home, 'fake-claude-statusline.out')
  const run = start(env)
  try {
    expect(
      await until(
        () => fs.existsSync(statusLine) && fs.existsSync(version),
        BOOTS_WITHIN_MS + AN_EVERY_MINUTE_JOB_FIRES_WITHIN_MS
      ),
      run.output()
    ).toBe(true)
    expect(fs.readFileSync(statusLine, 'utf8').trim()).not.toBe('')
    expect(fs.readFileSync(version, 'utf8')).toMatch(/^\d+\.\d+\.\d+/m)
  } finally {
    stop(run)
  }
})
