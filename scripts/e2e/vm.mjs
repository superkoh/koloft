import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  BASE_IMAGE,
  GUEST_HOME,
  GUEST_LOGIN,
  GUEST_SHARES,
  GUEST_UID,
  IP_WAIT_SECONDS,
  ssh,
  sshArgs,
  sshEnv,
  tart,
  waitForSsh,
  writeAskpass
} from '../macos-vm.mjs'

export const VM_NAME = 'koloft-e2e'
const KIT = path.join(os.tmpdir(), 'koloft-e2e-vm')
const GUEST_KIT = `${GUEST_SHARES}/kit`
const GUEST_NODE = `${GUEST_HOME}/node`
const SHARE_FILE = path.join(KIT, 'share.json')
const CLOSING_FILE = path.join(KIT, 'closing')
const LOCK_DIR = path.join(KIT, 'lock')
const BOOT_LOG = path.join(KIT, 'tart-run.log')
const IDLE_SECONDS_BEFORE_SHUTDOWN = 600
const IDLE_CHECK_SECONDS = 30
const SHUTDOWN_WAIT_SECONDS = 180
// PLATFORM§85
const SCREEN = '1920x1200'
const SHARE_OF_THIS_MACS_CPUS = 1 / 2
const SHARE_OF_THIS_MACS_MEMORY = 1 / 4
const LEAST_MEMORY_MB = 4096
const SAFE_TIME_ZONE = /^[A-Za-z0-9_+\-/]+$/

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export function whyNoVm() {
  if (process.platform !== 'darwin' || process.arch !== 'arm64')
    return 'this is not a Mac with Apple silicon'
  if (spawnSync('tart', ['--version'], { stdio: 'ignore' }).error) return 'tart is not on PATH'
  return null
}

export function testVmExists() {
  return spawnSync('tart', ['get', VM_NAME], { stdio: 'ignore' }).status === 0
}

function vmState() {
  const vm = JSON.parse(tart(['list', '--format', 'json'])).find((v) => v.Name === VM_NAME)
  return vm?.State ?? 'missing'
}

function quote(text) {
  return `'${String(text).replaceAll("'", "'\\''")}'`
}

// PLATFORM§85
function prepareScript() {
  return `#!/bin/zsh
set -eu
root=$1
zone=$2
mkdir -p "$(dirname "$root")"
[ -L "$root" ] || ln -s "${GUEST_SHARES}/root" "$root"
ln -sf "/usr/share/zoneinfo/$zone" /etc/localtime
if ! /usr/bin/xcrun --find git >/dev/null 2>&1; then
  touch /tmp/.com.apple.dt.CommandLineTools.installondemand.in-progress
  label=$(softwareupdate -l 2>/dev/null | grep -E '\\* Label: Command Line Tools' | tail -1 | sed 's/^.*Label: //')
  [ -n "$label" ] && softwareupdate -i "$label" >/dev/null
  rm -f /tmp/.com.apple.dt.CommandLineTools.installondemand.in-progress
fi
/usr/bin/xcrun --find git >/dev/null
cp "${GUEST_KIT}/node" ${GUEST_NODE}
chown ${GUEST_LOGIN} ${GUEST_NODE}
sudo -u ${GUEST_LOGIN} defaults write com.apple.CrashReporter DialogType none
nohup /bin/zsh "${GUEST_KIT}/idle.sh" </dev/null >/dev/null 2>&1 &
`
}

// PLATFORM§85
function idleScript() {
  return `#!/bin/zsh
last_busy=$(date +%s)
while true; do
  sleep ${IDLE_CHECK_SECONDS}
  if pgrep -f 'sshd-session' >/dev/null; then last_busy=$(date +%s); continue; fi
  (( $(date +%s) - last_busy < ${IDLE_SECONDS_BEFORE_SHUTDOWN} )) && continue
  touch "${GUEST_KIT}/closing"
  sleep 3
  if pgrep -f 'sshd-session' >/dev/null; then rm -f "${GUEST_KIT}/closing"; last_busy=$(date +%s); continue; fi
  shutdown -h now
  exit 0
done
`
}

async function withLock(work) {
  fs.mkdirSync(KIT, { recursive: true, mode: 0o700 })
  for (;;) {
    try {
      fs.mkdirSync(LOCK_DIR)
      fs.writeFileSync(path.join(LOCK_DIR, 'pid'), String(process.pid))
      break
    } catch {
      const holder = Number(fs.readFileSync(path.join(LOCK_DIR, 'pid'), 'utf8').trim() || 0)
      let alive = false
      try {
        alive = holder > 0 && process.kill(holder, 0)
      } catch {}
      if (!alive) fs.rmSync(LOCK_DIR, { recursive: true, force: true })
      else await sleep(1000)
    }
  }
  try {
    return await work()
  } finally {
    fs.rmSync(LOCK_DIR, { recursive: true, force: true })
  }
}

async function waitUntilStopped() {
  for (let i = 0; i < SHUTDOWN_WAIT_SECONDS; i++) {
    if (vmState() !== 'running') return
    await sleep(1000)
  }
  throw new Error(`${VM_NAME} was shutting down and did not stop in ${SHUTDOWN_WAIT_SECONDS} s`)
}

function create() {
  console.log(
    `e2e: creating the test VM ${VM_NAME} from ${BASE_IMAGE}, once (tart downloads the image first if this Mac does not have it, about 30 GB)`
  )
  tart(['clone', BASE_IMAGE, VM_NAME], { stdio: 'inherit' })
}

function shareOfThisMac() {
  const cpus = Math.max(2, Math.floor(os.cpus().length * SHARE_OF_THIS_MACS_CPUS))
  const memoryMb = Math.max(
    LEAST_MEMORY_MB,
    Math.floor((os.totalmem() / 1024 / 1024) * SHARE_OF_THIS_MACS_MEMORY)
  )
  return { cpus, memoryMb }
}

async function boot(shareRoot) {
  const { cpus, memoryMb } = shareOfThisMac()
  tart(['set', VM_NAME, '--cpu', String(cpus), '--memory', String(memoryMb), '--display', SCREEN])
  writeAskpass(KIT)
  fs.copyFileSync(process.execPath, path.join(KIT, 'node'))
  fs.writeFileSync(path.join(KIT, 'prepare.sh'), prepareScript())
  fs.writeFileSync(path.join(KIT, 'idle.sh'), idleScript())
  fs.rmSync(CLOSING_FILE, { force: true })
  const log = fs.openSync(BOOT_LOG, 'w')
  const vm = spawn(
    'tart',
    ['run', '--no-graphics', '--no-audio', `--dir=root:${shareRoot}`, `--dir=kit:${KIT}`, VM_NAME],
    { detached: true, stdio: ['ignore', log, log] }
  )
  fs.closeSync(log)
  vm.unref()
  let exited = false
  vm.on('exit', () => (exited = true))
  console.log(`e2e: starting ${VM_NAME} (${cpus} CPUs, ${Math.round(memoryMb / 1024)} GB)`)
  let ip = null
  for (let i = 0; i < IP_WAIT_SECONDS && !ip; i++) {
    if (exited)
      throw new Error(
        `tart could not start ${VM_NAME}: ${fs.readFileSync(BOOT_LOG, 'utf8').trim() || 'no message'}`
      )
    const r = spawnSync('tart', ['ip', VM_NAME], { encoding: 'utf8' })
    if (r.status === 0 && r.stdout.trim()) ip = r.stdout.trim()
    else await sleep(1000)
  }
  if (!ip) throw new Error(`${VM_NAME} got no IP address in ${IP_WAIT_SECONDS} s`)
  await waitForSsh(ip, KIT)
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  if (!SAFE_TIME_ZONE.test(zone)) throw new Error(`unexpected time zone name: ${zone}`)
  const prepared = ssh(
    ip,
    KIT,
    `sudo /bin/zsh ${quote(`${GUEST_KIT}/prepare.sh`)} ${quote(shareRoot)} ${quote(zone)}`,
    { stdio: ['ignore', 'inherit', 'inherit'] }
  )
  if (prepared.status !== 0)
    throw new Error(`preparing ${VM_NAME} failed (exit ${prepared.status})`)
  fs.writeFileSync(SHARE_FILE, JSON.stringify({ shareRoot }))
  return ip
}

// ADR-0057
export async function ensureVm(shareRoot) {
  return withLock(async () => {
    let state = vmState()
    if (state === 'running' && fs.existsSync(CLOSING_FILE)) {
      console.log(
        `e2e: ${VM_NAME} is shutting down after being idle; waiting, then starting it again`
      )
      await waitUntilStopped()
      state = vmState()
    }
    if (state === 'missing') create()
    if (state !== 'running') return boot(shareRoot)
    const shared = fs.existsSync(SHARE_FILE)
      ? JSON.parse(fs.readFileSync(SHARE_FILE, 'utf8')).shareRoot
      : null
    if (shared !== shareRoot)
      throw new Error(
        `${VM_NAME} is running with ${shared ?? 'another folder'} shared, not ${shareRoot}. It stops by itself ${IDLE_SECONDS_BEFORE_SHUTDOWN / 60} minutes after its last run; try again then, or stop it with \`tart stop ${VM_NAME}\` if nothing runs in it.`
      )
    return tart(['ip', VM_NAME])
  })
}

// PLATFORM§85
export function runInVm({ ip, cwd, runId, playwrightArgs, files, env, withReport, stdio }) {
  const runDir = path.join(KIT, 'runs', runId)
  const guestRunDir = `${GUEST_KIT}/runs/${runId}`
  fs.mkdirSync(runDir, { recursive: true })
  fs.writeFileSync(path.join(runDir, 'list.txt'), files.join('\n') + '\n')
  const guestEnv = {
    ...env,
    ...(withReport && { PLAYWRIGHT_JSON_OUTPUT_NAME: `${guestRunDir}/report.json` })
  }
  const exports = Object.entries(guestEnv)
    .map(([k, v]) => `export ${k}=${quote(v)}`)
    .join('\n')
  const fullArgs = [...playwrightArgs, '--test-list', `${guestRunDir}/list.txt`]
  fs.writeFileSync(
    path.join(runDir, 'run.sh'),
    `#!/bin/zsh
cd ${quote(cwd)} || exit 1
export TMPDIR=$(getconf DARWIN_USER_TEMP_DIR)
${exports}
exec ${GUEST_NODE} node_modules/@playwright/test/cli.js test ${fullArgs.map(quote).join(' ')}
`
  )
  const child = spawn(
    'ssh',
    sshArgs(
      ip,
      `sudo launchctl asuser ${GUEST_UID} sudo -u ${GUEST_LOGIN} HOME=${GUEST_HOME} USER=${GUEST_LOGIN} /bin/zsh ${quote(`${guestRunDir}/run.sh`)}`
    ),
    { env: sshEnv(KIT), stdio }
  )
  return {
    child,
    report: path.join(runDir, 'report.json'),
    stop: () => ssh(ip, KIT, `pkill -INT -f ${quote(`runs/${runId}/`)}`),
    forget: () => fs.rmSync(runDir, { recursive: true, force: true })
  }
}
