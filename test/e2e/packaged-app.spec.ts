import { execFileSync, spawn, spawnSync, type ChildProcess } from 'child_process'
import fs from 'fs'
import net from 'net'
import os from 'os'
import path from 'path'
import { test, expect } from './helpers/app'
import {
  addKeychainEntry,
  E2E_CLAUDE_ACCOUNT,
  E2E_CLAUDE_ACCOUNT_KEY,
  type E2EEnv
} from './helpers/env'
import { portFreeOnTheMac, startEchoServer } from './helpers/fixtureServer'

const REPO_ROOT = path.join(__dirname, '..', '..')
const ELECTRON_BUILDER_CLI = path.join(REPO_ROOT, 'node_modules', 'electron-builder', 'cli.js')
const PACKAGED_BUILD_APIKEY_SVC = 'koloft-anthropic-api'
const PACKING_TAKES_UP_TO_MS = 10 * 60_000
const PACK_LOG_TAIL_CHARS = 4000
const BOOTS_WITHIN_MS = 30_000
const A_REFUSED_START_ENDS_WITHIN_MS = 15_000
const QUITS_WITHIN_MS = 10_000
const AN_EVERY_MINUTE_JOB_FIRES_WITHIN_MS = 75_000
const A_CLICK_LANDS_WITHIN_MS = 60_000
const A_SESSION_DRAWS_AND_CLICKS_WITHIN_MS =
  BOOTS_WITHIN_MS + AN_EVERY_MINUTE_JOB_FIRES_WITHIN_MS + A_CLICK_LANDS_WITHIN_MS
const SETTING_UP_A_CASE_TAKES_UP_TO_MS = 15_000
const POLL_MS = 200
const SWITCHES_THAT_WOULD_RUN_ANOTHER_PROGRAM = [
  'gpu-launcher',
  'browser-subprocess-path',
  'renderer-cmd-prefix',
  'utility-cmd-prefix'
]

let packedDir: string | undefined
let koloftApp: string
let signedByADeveloper: boolean

function itsSignatureNamesADeveloper(app: string): boolean {
  const described = spawnSync('/usr/bin/codesign', ['-dvv', app], { encoding: 'utf8' })
  return described.stderr.includes('Authority=Developer ID Application:')
}

function packTheApp(): string {
  packedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-packaged-'))
  const packLog = path.join(packedDir, 'electron-builder.log')
  const packLogFd = fs.openSync(packLog, 'w')
  try {
    execFileSync(
      process.execPath,
      [
        ELECTRON_BUILDER_CLI,
        '--mac',
        '--arm64',
        '--dir',
        '-c.mac.identity=-',
        '-c.npmRebuild=false',
        `-c.directories.output=${packedDir}`
      ],
      { cwd: REPO_ROOT, stdio: ['ignore', packLogFd, packLogFd] }
    )
  } catch (error) {
    const printed = fs.readFileSync(packLog, 'utf8').slice(-PACK_LOG_TAIL_CHARS)
    throw new Error(`${(error as Error).message}\nelectron-builder printed:\n${printed}`)
  } finally {
    fs.closeSync(packLogFd)
  }
  return path.join(packedDir, 'mac-arm64', 'Koloft.app')
}

test.describe.configure({ mode: 'default' })

test.beforeAll(() => {
  test.setTimeout(PACKING_TAKES_UP_TO_MS)
  koloftApp = process.env.KOLOFT_PACKAGED_APP ?? packTheApp()
  signedByADeveloper = itsSignatureNamesADeveloper(koloftApp)
})

test.afterAll(() => {
  if (packedDir) fs.rmSync(packedDir, { recursive: true, force: true })
})

function copyOfTheApp(env: E2EEnv): string {
  const copy = path.join(env.home, 'Koloft.app')
  execFileSync('cp', ['-cR', koloftApp, copy])
  return copy
}

const aChangedCopyIsWatchedForMs = (): number =>
  signedByADeveloper ? BOOTS_WITHIN_MS : A_REFUSED_START_ENDS_WITHIN_MS

function allowTimeToStartChangedCopies(copies: number): void {
  const needed =
    SETTING_UP_A_CASE_TAKES_UP_TO_MS + copies * (aChangedCopyIsWatchedForMs() + QUITS_WITHIN_MS)
  test.setTimeout(Math.max(test.info().timeout, needed))
}

function itsSealHolds(app: string): boolean {
  return spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]).status === 0
}

async function expectTheChangedCopyNeverRan(env: E2EEnv, copy: string, run: Run): Promise<void> {
  if (signedByADeveloper) {
    expect(itsSealHolds(copy)).toBe(false)
    await until(() => ended(run) || playwrightCliWritten(env), aChangedCopyIsWatchedForMs())
    expect(run.child.exitCode).not.toBe(0)
  } else {
    expect(await until(() => ended(run), aChangedCopyIsWatchedForMs())).toBe(true)
    expect(failed(run)).toBe(true)
  }
  expect(playwrightCliWritten(env)).toBe(false)
}

const resourcesOf = (app: string): string => path.join(app, 'Contents', 'Resources')

const filesUnder = (dir: string): string[] =>
  fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => path.relative(dir, path.join(d.parentPath, d.name)))
    .sort()

interface Run {
  child: ChildProcess
  output: () => string
}

function start(
  env: E2EEnv,
  opts: { app?: string; args?: string[]; extraEnv?: Record<string, string> } = {}
): Run {
  addKeychainEntry(env, PACKAGED_BUILD_APIKEY_SVC, E2E_CLAUDE_ACCOUNT, E2E_CLAUDE_ACCOUNT_KEY)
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

async function stop(run: Run): Promise<void> {
  if (ended(run)) return
  run.child.kill('SIGTERM')
  if (!(await until(() => ended(run), QUITS_WITHIN_MS))) run.child.kill('SIGKILL')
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

function itsWindowIsDrawn(run: Run): boolean {
  const children = spawnSync('/usr/bin/pgrep', ['-P', String(run.child.pid), '-f', 'Renderer'], {
    encoding: 'utf8'
  })
  return children.stdout.trim() !== ''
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

function markerProgram(env: E2EEnv, marker: string): string {
  const program = path.join(env.home, 'writes-marker.sh')
  fs.writeFileSync(program, `#!/bin/sh\necho ran >> '${marker}'\nexec "$@"\n`, { mode: 0o755 })
  return program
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

function headerOf(asar: string): { at: number; text: string } {
  const at = 16
  const bytes = fs.readFileSync(asar)
  return { at, text: bytes.toString('latin1', at, at + bytes.readUInt32LE(12)) }
}

function renameAFileInTheAsarHeader(asar: string): void {
  const header = headerOf(asar)
  const inHeader = header.text.indexOf('"LICENSE"')
  expect(inHeader).toBeGreaterThan(0)
  const name = header.at + inHeader
  const fd = fs.openSync(asar, 'r+')
  fs.writeSync(fd, Buffer.from('X'), 0, 1, name + 1)
  fs.closeSync(fd)
}

function runEveryMinute(env: E2EEnv): void {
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
}

test.describe('the packaged Koloft.app runs no code but its own', () => {
  test('started as a plain Node with ELECTRON_RUN_AS_NODE, it runs neither the script it is given nor itself', async ({
    env
  }) => {
    const marker = path.join(env.home, 'run-as-node.txt')
    const run = start(env, {
      args: [markerScript(env, marker)],
      extraEnv: { ELECTRON_RUN_AS_NODE: '1' }
    })
    try {
      expect(await until(() => ended(run), A_REFUSED_START_ENDS_WITHIN_MS)).toBe(true)
      expect(fs.existsSync(marker)).toBe(false)
      expect(playwrightCliWritten(env)).toBe(false)
    } finally {
      await stop(run)
    }
  })

  test('NODE_OPTIONS --require, --inspect and --remote-debugging-port do nothing', async ({
    env
  }) => {
    const marker = path.join(env.home, 'node-options.txt')
    const [inspect, debugging] = [await portFreeOnTheMac(), await portFreeOnTheMac()]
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
      await stop(run)
    }
  })

  test('a switch that names a program to start its helper processes with starts nothing', async ({
    env
  }) => {
    const marker = path.join(env.home, 'launcher.txt')
    const program = markerProgram(env, marker)
    const run = start(env, {
      args: SWITCHES_THAT_WOULD_RUN_ANOTHER_PROGRAM.map((name) => `--${name}=${program}`)
    })
    try {
      expect(await until(() => itsWindowIsDrawn(run), BOOTS_WITHIN_MS)).toBe(true)
      expect(fs.existsSync(marker)).toBe(false)
    } finally {
      await stop(run)
    }
  })

  test('of node-pty only what the terminal host loads ships, beside it in terminal-host, and none of it is left in app.asar or app.asar.unpacked', () => {
    const resources = resourcesOf(koloftApp)
    const shipped = filesUnder(path.join(resources, 'terminal-host'))
    const scripts = shipped.filter((file) => file.startsWith('node_modules/node-pty/lib/'))
    expect(scripts).toContain('node_modules/node-pty/lib/index.js')
    expect(scripts.filter((file) => !file.endsWith('.js') || file.endsWith('.test.js'))).toEqual([])
    expect(shipped.filter((file) => !scripts.includes(file))).toEqual([
      'node_modules/node-pty/LICENSE',
      'node_modules/node-pty/build/Release/pty.node',
      'node_modules/node-pty/build/Release/spawn-helper',
      'node_modules/node-pty/package.json',
      'terminalHost.js'
    ])
    expect(
      filesUnder(path.join(resources, 'app.asar.unpacked')).filter((file) =>
        file.includes('node-pty')
      )
    ).toEqual([])
    const listed = headerOf(path.join(resources, 'app.asar')).text
    expect(listed).toContain('"index.js":{')
    expect(listed).not.toContain('"node-pty":{')
    expect(listed).not.toContain('"terminalHost.js":{')
  })

  for (const { what, file } of [
    { what: 'a changed', file: 'terminal-host/terminalHost.js' },
    { what: 'a changed', file: 'terminal-host/node_modules/node-pty/build/Release/pty.node' },
    { what: 'an added', file: 'terminal-host/node_modules/node-pty.js' }
  ])
    test(`${what} ${file} stops it before it starts, saying which file it is`, async ({ env }) => {
      allowTimeToStartChangedCopies(1)
      const copy = copyOfTheApp(env)
      expect(fs.existsSync(path.join(resourcesOf(copy), file))).toBe(what === 'a changed')
      fs.appendFileSync(path.join(resourcesOf(copy), file), '\n')
      const run = start(env, { app: copy })
      try {
        await expectTheChangedCopyNeverRan(env, copy, run)
        const macOSHeldItBeforeKoloftCouldSpeak = signedByADeveloper && run.output() === ''
        if (!macOSHeldItBeforeKoloftCouldSpeak) expect(run.output()).toContain(file)
      } finally {
        await stop(run)
      }
    })

  test('a changed app.asar header does not run, nor an app folder in place of app.asar', async ({
    env
  }) => {
    allowTimeToStartChangedCopies(2)
    const copy = copyOfTheApp(env)
    const asar = path.join(copy, 'Contents', 'Resources', 'app.asar')
    renameAFileInTheAsarHeader(asar)
    const headerRun = start(env, { app: copy })
    try {
      await expectTheChangedCopyNeverRan(env, copy, headerRun)
    } finally {
      await stop(headerRun)
    }

    fs.rmSync(asar)
    const marker = path.join(env.home, 'app-folder.txt')
    const appFolder = path.join(copy, 'Contents', 'Resources', 'app')
    fs.mkdirSync(appFolder)
    fs.writeFileSync(
      path.join(appFolder, 'package.json'),
      JSON.stringify({ name: 'koloft', main: 'main.js' })
    )
    fs.copyFileSync(markerScript(env, marker), path.join(appFolder, 'main.js'))
    const folderRun = start(env, { app: copy })
    try {
      await until(() => fs.existsSync(marker) || ended(folderRun), aChangedCopyIsWatchedForMs())
      expect(fs.existsSync(marker)).toBe(false)
      expect(playwrightCliWritten(env)).toBe(false)
    } finally {
      await stop(folderRun)
    }
  })
})

test('the packaged Koloft.app starts a session that draws its status line and clicks a Workbench page with playwright-cli on the Node it ships', async ({
  env
}) => {
  test.setTimeout(
    SETTING_UP_A_CASE_TAKES_UP_TO_MS + A_SESSION_DRAWS_AND_CLICKS_WITHIN_MS + QUITS_WITHIN_MS
  )
  const server = await startEchoServer()
  const url = server.page(
    '/smoke',
    `<title>smoke</title><button onclick="fetch('/clicked')">Press me</button>`
  )
  const driver = path.join(env.home, 'click.sh')
  fs.writeFileSync(
    driver,
    [
      `playwright-cli open '${url}'`,
      `ref=$(playwright-cli snapshot | sed -n 's/.*button "Press me".*\\[ref=\\([^]]*\\)\\].*/\\1/p' | head -n 1)`,
      'playwright-cli click "$ref"',
      ''
    ].join('\n')
  )
  fs.writeFileSync(
    path.join(env.home, 'fake-claude-task-line'),
    `/sh sh '${driver}' > '${env.home}/click.log' 2>&1`
  )
  runEveryMinute(env)
  const statusLine = path.join(env.home, 'fake-claude-statusline.out')
  const run = start(env)
  try {
    expect(
      await until(
        () => fs.existsSync(statusLine) && server.count('/clicked') > 0,
        A_SESSION_DRAWS_AND_CLICKS_WITHIN_MS
      ),
      `status line drawn: ${fs.existsSync(statusLine)}, page clicked: ${server.count('/clicked') > 0}\n${run.output()}\n${fs.readFileSync(path.join(env.home, 'click.log'), { encoding: 'utf8', flag: 'a+' })}`
    ).toBe(true)
    expect(fs.readFileSync(statusLine, 'utf8').trim()).not.toBe('')
  } finally {
    await stop(run)
    await server.close()
  }
})
