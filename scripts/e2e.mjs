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
const LIST_OUTPUT_LIMIT = 256 * 1024 * 1024
const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']

const args = process.argv.slice(2)
const hereEnv = { ...process.env, [ENTRY_MARK]: '1' }
const running = []
const hereDone = []
const onStop = []
for (const signal of STOP_SIGNALS)
  process.on(signal, () => {
    for (const stop of onStop) stop()
    for (const child of running) child.kill(signal)
    if (running.length === 0) process.exit(130)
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

function listedFiles() {
  const env = { ...hereEnv }
  delete env[JSON_REPORT]
  const r = spawnSync(
    process.execPath,
    [PLAYWRIGHT_CLI, 'test', '-c', CONFIG, ...args, '--list', '--reporter=json'],
    { cwd: ROOT, env, encoding: 'utf8', maxBuffer: LIST_OUTPUT_LIMIT }
  )
  if (r.status !== 0) {
    process.stderr.write(r.stderr || r.stdout)
    throw new Error(`listing the tests failed (exit ${r.status})`)
  }
  return JSON.parse(r.stdout).suites.map((s) => s.file)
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

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

// ADR-0057
async function main() {
  ensureElectron()
  const noVm = whyNoVm()
  if (noVm) console.log(`e2e: running on this Mac (${noVm})`)
  const { here, vm } =
    noVm || args.includes('--list')
      ? { here: null, vm: [] }
      : splitFiles(TEST_DIR, listedFiles(), realAccountsGiven(process.env))
  if (vm.length === 0) {
    playwrightHere(args, hereEnv)
    return hereDone[0]
  }

  const wantedReport = process.env[JSON_REPORT]
  const both = here.length > 0
  const output = optionValue(args, '--output') ?? DEFAULT_OUTPUT
  const halfArgs = (half) =>
    both
      ? [...withoutOption(withoutOption(args, '--shard'), '--output'), `--output=${output}/${half}`]
      : withoutOption(args, '--shard')
  const stdio = both ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'inherit', 'inherit']
  const shareRoot = shareRootOf()
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-e2e-'))
  const hereReport = path.join(scratch, 'here.json')
  let guest = null
  try {
    if (both) {
      const list = path.join(scratch, 'here.txt')
      fs.writeFileSync(list, here.join('\n') + '\n')
      const local = playwrightHere(
        [...halfArgs('mac'), '--test-list', list],
        { ...hereEnv, ...(wantedReport && { [JSON_REPORT]: hereReport }) },
        stdio
      )
      prefixLines(local.stdout, '[mac] ', process.stdout)
      prefixLines(local.stderr, '[mac] ', process.stderr)
      console.log(`e2e: ${vm.length} file(s) in the test VM, ${here.length} on this Mac`)
    }
    const ip = await ensureVm(shareRoot, onStop).catch((error) => {
      for (const child of running) child.kill('SIGINT')
      throw error
    })
    const switches = runnerSwitches(TEST_DIR)
    guest = runInVm({
      ip,
      cwd: ROOT,
      playwrightArgs: ['-c', CONFIG, ...halfArgs('vm')],
      files: vm,
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter(([k]) => switches.has(k))),
        [ENTRY_MARK]: '1'
      },
      withReport: Boolean(wantedReport),
      stdio
    })
    onStop.push(guest.stop)
    if (both) {
      prefixLines(guest.child.stdout, '[vm] ', process.stdout)
      prefixLines(guest.child.stderr, '[vm] ', process.stderr)
    }
    const codes = await Promise.all([exitOf(guest.child), ...hereDone])
    if (wantedReport) {
      const merged = mergeReports([readJson(guest.report), readJson(hereReport)])
      if (merged) fs.writeFileSync(wantedReport, JSON.stringify(merged))
    }
    return codes.find((c) => c !== 0) ?? 0
  } finally {
    guest?.forget()
    fs.rmSync(scratch, { recursive: true, force: true })
  }
}

process.exitCode = await main().catch((error) => {
  console.error(`e2e: ${error.message}`)
  return 2
})
