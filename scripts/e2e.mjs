import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { mergeReports, realAccountsGiven, splitFiles } from './e2e/split.mjs'
import { ENTRY_MARK } from './e2e/gate.mjs'
import { ensureVm, runInVm, whyNoVm } from './e2e/vm.mjs'

const ROOT = path.resolve(import.meta.dirname, '..')
const CONFIG = 'playwright.config.ts'
const TEST_DIR = path.join(ROOT, 'test', 'e2e')
const PLAYWRIGHT_CLI = path.join(ROOT, 'node_modules', '@playwright', 'test', 'cli.js')
const JSON_REPORT = 'PLAYWRIGHT_JSON_OUTPUT_NAME'
const FORWARDED_TO_THE_VM = /^KOLOFT_E2E_/
const LIST_OUTPUT_LIMIT = 256 * 1024 * 1024

const args = process.argv.slice(2)
const hereEnv = { ...process.env, [ENTRY_MARK]: '1' }

function ensureElectron() {
  const electron = path.join(ROOT, 'node_modules', 'electron')
  if (fs.existsSync(path.join(electron, 'path.txt'))) return
  console.log('e2e: downloading Electron once before the run …')
  const r = spawnSync(process.execPath, [path.join(electron, 'install.js')], { stdio: 'inherit' })
  if (r.status !== 0) throw new Error('downloading Electron failed')
}

function playwrightHere(extra, env, stdio = 'inherit') {
  return spawn(process.execPath, [PLAYWRIGHT_CLI, 'test', '-c', CONFIG, ...args, ...extra], {
    cwd: ROOT,
    env,
    stdio
  })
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
  return r.status === 0 ? path.dirname(r.stdout.trim()) : ROOT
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

function hasOutputArg() {
  return args.some((a) => a === '--output' || a.startsWith('--output='))
}

// ADR-0057
async function main() {
  ensureElectron()
  const noVm = whyNoVm()
  if (noVm || args.includes('--list')) {
    if (noVm) console.log(`e2e: running on this Mac (${noVm})`)
    return exitOf(playwrightHere([], hereEnv))
  }
  const { here, vm } = splitFiles(TEST_DIR, listedFiles(), {
    realAccounts: realAccountsGiven(process.env)
  })
  if (vm.length === 0) return exitOf(playwrightHere([], hereEnv))

  const ip = await ensureVm(shareRootOf())
  const wantedReport = process.env[JSON_REPORT]
  const both = here.length > 0
  const ownOutput = both && !hasOutputArg()
  const stdio = both ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'inherit', 'inherit']
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-e2e-'))
  const guest = runInVm({
    ip,
    cwd: ROOT,
    runId: `${process.pid}-${crypto.randomBytes(4).toString('hex')}`,
    playwrightArgs: ['-c', CONFIG, ...args, ...(ownOutput ? ['--output=test-results/vm'] : [])],
    files: vm,
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter(([k]) => FORWARDED_TO_THE_VM.test(k))
      ),
      [ENTRY_MARK]: '1'
    },
    withReport: Boolean(wantedReport),
    stdio
  })
  const children = [guest.child]
  const hereReport = path.join(scratch, 'here.json')
  if (both) {
    prefixLines(guest.child.stdout, '[vm] ', process.stdout)
    prefixLines(guest.child.stderr, '[vm] ', process.stderr)
    const list = path.join(scratch, 'here.txt')
    fs.writeFileSync(list, here.join('\n') + '\n')
    const local = playwrightHere(
      ['--test-list', list, ...(ownOutput ? ['--output=test-results/mac'] : [])],
      { ...hereEnv, ...(wantedReport && { [JSON_REPORT]: hereReport }) },
      stdio
    )
    prefixLines(local.stdout, '[mac] ', process.stdout)
    prefixLines(local.stderr, '[mac] ', process.stderr)
    children.push(local)
    console.log(`e2e: ${vm.length} file(s) in the test VM, ${here.length} on this Mac`)
  }
  const stopAll = () => {
    guest.stop()
    for (const c of children.slice(1)) c.kill('SIGINT')
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, stopAll)
  try {
    const codes = await Promise.all(children.map(exitOf))
    if (wantedReport) {
      const merged = mergeReports([readJson(guest.report), both ? readJson(hereReport) : null])
      if (merged) fs.writeFileSync(wantedReport, JSON.stringify(merged))
    }
    return codes.find((c) => c !== 0) ?? 0
  } finally {
    guest.forget()
    fs.rmSync(scratch, { recursive: true, force: true })
  }
}

process.exitCode = await main().catch((error) => {
  console.error(`e2e: ${error.message}`)
  return 2
})
