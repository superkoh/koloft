import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { mergeReports, realAccountsGiven, runnerSwitches, splitFiles } from './e2e/split.mjs'
import { ENTRY_MARK } from './e2e/gate.mjs'
import { JSON_REPORT, ensureVm, runInVm, whyNoVm } from './e2e/vm.mjs'

const ROOT = path.resolve(import.meta.dirname, '..')
const CONFIG = 'playwright.config.ts'
const TEST_DIR = path.join(ROOT, 'test', 'e2e')
const PLAYWRIGHT_CLI = path.join(ROOT, 'node_modules', '@playwright', 'test', 'cli.js')
const DEFAULT_OUTPUT = 'test-results'
const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']
const RUN_ON_THIS_MAC_AS_IS = new Set(['--list', '--help', '-h', '--version'])
const RUNNER_VARIABLES = ['CI', 'DEBUG', 'PWDEBUG', 'FORCE_COLOR']

const args = process.argv.slice(2)
const hereEnv = { ...process.env, [ENTRY_MARK]: '1' }
const running = []
const hereDone = []
const stop = { asked: null, actions: [] }
for (const signal of STOP_SIGNALS)
  process.on(signal, () => {
    stop.asked = signal
    for (const action of stop.actions) action()
    for (const child of running)
      if (child.exitCode === null && child.signalCode === null) child.kill(signal)
  })

function ensureElectron() {
  const electron = path.join(ROOT, 'node_modules', 'electron')
  if (fs.existsSync(path.join(electron, 'path.txt'))) return
  console.log('e2e: downloading Electron once before the run …')
  const r = spawnSync(process.execPath, [path.join(electron, 'install.js')], { stdio: 'inherit' })
  if (r.status !== 0) throw new Error('downloading Electron failed')
}

function withoutOption(list, name) {
  const out = []
  for (let i = 0; i < list.length; i++) {
    if (list[i] === name) i++
    else if (!list[i].startsWith(`${name}=`)) out.push(list[i])
  }
  return out
}

function optionValue(list, name) {
  const i = list.findIndex((a) => a === name || a.startsWith(`${name}=`))
  if (i < 0) return null
  return list[i] === name ? list[i + 1] : list[i].slice(name.length + 1)
}

function playwrightHere(runArgs, env, stdio = 'inherit') {
  const child = spawn(process.execPath, [PLAYWRIGHT_CLI, 'test', '-c', CONFIG, ...runArgs], {
    cwd: ROOT,
    env,
    stdio
  })
  running.push(child)
  hereDone.push(exitOf(child))
  return child
}

function exitOf(child) {
  return new Promise((resolve) =>
    child.on('close', (code, signal) => resolve(code ?? (signal ? 1 : 0)))
  )
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function listedTests(scratch) {
  const report = path.join(scratch, 'list.json')
  const r = spawnSync(
    process.execPath,
    [PLAYWRIGHT_CLI, 'test', '-c', CONFIG, ...args, '--list', '--reporter=json'],
    { cwd: ROOT, env: { ...hereEnv, [JSON_REPORT]: report }, stdio: ['ignore', 'ignore', 'pipe'] }
  )
  const listed = readJson(report)
  if (r.status !== 0 || !listed) {
    process.stderr.write(r.stderr ?? '')
    throw new Error(`listing the tests failed (exit ${r.status})`)
  }
  const tests = new Map()
  const walk = (suite, file, titles) => {
    for (const spec of suite.specs ?? [])
      tests.get(file).add([file, ...titles, spec.title].join(' › '))
    for (const inner of suite.suites ?? [])
      walk(inner, file, inner.title ? [...titles, inner.title] : titles)
  }
  for (const suite of listed.suites) {
    tests.set(suite.file, new Set())
    walk(suite, suite.file, [])
  }
  return tests
}

function shareRootOf() {
  const r = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
    cwd: ROOT,
    encoding: 'utf8'
  })
  const shareRoot = r.status === 0 ? path.dirname(r.stdout.trim()) : ROOT
  if (ROOT !== shareRoot && !ROOT.startsWith(shareRoot + path.sep))
    throw new Error(
      `this checkout (${ROOT}) is outside ${shareRoot}, the folder shared with the test VM; run e2e from a worktree inside it`
    )
  return shareRoot
}

function prefixLines(stream, prefix, out) {
  let rest = ''
  stream.setEncoding('utf8')
  stream.on('data', (chunk) => {
    const lines = (rest + chunk).split('\n')
    rest = lines.pop()
    for (const line of lines) out.write(`${prefix}${line}\n`)
  })
  stream.on('end', () => rest && out.write(`${prefix}${rest}\n`))
}

function stoppedCode() {
  return 128 + os.constants.signals[stop.asked]
}

// ADR-0057
async function run(scratch) {
  ensureElectron()
  const noVm = whyNoVm()
  if (noVm) console.log(`e2e: running on this Mac (${noVm})`)
  if (noVm || args.some((a) => RUN_ON_THIS_MAC_AS_IS.has(a))) {
    playwrightHere(args, hereEnv)
    return hereDone[0]
  }
  const tests = listedTests(scratch)
  const { here, vm } = splitFiles(TEST_DIR, [...tests.keys()], realAccountsGiven(process.env))
  if (stop.asked) return stoppedCode()
  if (vm.length === 0) {
    playwrightHere(args, hereEnv)
    return hereDone[0]
  }

  const testsOf = (files) => [...new Set(files.flatMap((f) => [...tests.get(f)]))]
  const wantedReport = process.env[JSON_REPORT]
  const both = here.length > 0
  const output = optionValue(args, '--output') ?? DEFAULT_OUTPUT
  const halfArgs = (half) =>
    both
      ? [...withoutOption(withoutOption(args, '--shard'), '--output'), `--output=${output}/${half}`]
      : withoutOption(args, '--shard')
  const stdio = both ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'inherit', 'inherit']
  const shareRoot = shareRootOf()
  const hereReport = path.join(scratch, 'here.json')
  if (both) {
    const list = path.join(scratch, 'here.txt')
    fs.writeFileSync(list, testsOf(here).join('\n') + '\n')
    const local = playwrightHere(
      [...halfArgs('mac'), '--test-list', list],
      { ...hereEnv, ...(wantedReport && { [JSON_REPORT]: hereReport }) },
      stdio
    )
    prefixLines(local.stdout, '[mac] ', process.stdout)
    prefixLines(local.stderr, '[mac] ', process.stderr)
    console.log(`e2e: ${vm.length} file(s) in the test VM, ${here.length} on this Mac`)
  }
  const ip = await ensureVm(shareRoot, stop).catch((error) => {
    for (const child of running) child.kill('SIGINT')
    throw error
  })
  if (stop.asked) {
    await Promise.all(hereDone)
    return stoppedCode()
  }
  const switches = runnerSwitches(TEST_DIR)
  const guest = runInVm({
    ip,
    cwd: ROOT,
    playwrightArgs: ['-c', CONFIG, ...halfArgs('vm')],
    tests: testsOf(vm),
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter(([k]) => switches.has(k) || RUNNER_VARIABLES.includes(k))
      ),
      [ENTRY_MARK]: '1'
    },
    withReport: Boolean(wantedReport),
    stdio
  })
  stop.actions.push(guest.stop)
  try {
    if (both) {
      prefixLines(guest.child.stdout, '[vm] ', process.stdout)
      prefixLines(guest.child.stderr, '[vm] ', process.stderr)
    }
    const codes = await Promise.all([exitOf(guest.child), ...hereDone])
    if (wantedReport) {
      const merged = mergeReports([readJson(guest.report), readJson(hereReport)])
      if (merged) fs.writeFileSync(wantedReport, JSON.stringify(merged))
    }
    return stop.asked ? stoppedCode() : (codes.find((c) => c !== 0) ?? 0)
  } finally {
    guest.forget()
  }
}

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-e2e-'))
process.exitCode = await run(scratch)
  .catch((error) => {
    if (stop.asked) return stoppedCode()
    console.error(`e2e: ${error.message}`)
    return 2
  })
  .finally(() => fs.rmSync(scratch, { recursive: true, force: true }))
