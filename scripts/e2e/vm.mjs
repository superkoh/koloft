import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BATCH_CHECKOUT_FOLDER } from '../local-verify/home.mjs'
import { lockHolder, tryLock, unlock } from '../local-verify/lock.mjs'
import { worktreeOf } from '../worktree-deps-state.mjs'
import {
  BASE_IMAGE,
  GUEST_HOME,
  GUEST_LOGIN,
  GUEST_SHARES,
  IP_WAIT_SECONDS,
  SSH_LINK_BROKE_EXIT,
  SSH_OPTIONS,
  asGuestUser,
  quote,
  sleep,
  ssh,
  sshArgs,
  sshEnv,
  tart,
  waitForSsh,
  writeAskpass
} from '../macos-vm.mjs'

export const VM_NAME = 'koloft-e2e'
export const JSON_REPORT = 'PLAYWRIGHT_JSON_OUTPUT_NAME'
const KIT = path.join(os.homedir(), 'Library', 'Caches', 'koloft-e2e-vm')
const SHARED = path.join(KIT, 'shared')
const GUEST_KIT = `${GUEST_SHARES}/kit`
const GUEST_NODE = `${GUEST_HOME}/node`
const READY_FILE = path.join(KIT, 'ready')
const CLOSING_FILE = path.join(SHARED, 'closing')
const LAST_USE_FILE = path.join(SHARED, 'last-use')
const LOCK_FILE = path.join(KIT, 'lock')
const COPIES_LOCK_FILE = path.join(KIT, 'copies.lock')
const COPYING_LOCK_FILE = path.join(KIT, 'copying.lock')
const RUNS = path.join(SHARED, 'runs')
const LEASE_FILE = 'copy'
const STOPPED_FILE = 'stopped'
const SECONDS_A_STOPPED_RUN_GETS_TO_END = 120
const LOOK_INTO_THE_VM_DEADLINE_MS = 30_000
const MATCHED = 0
const NONE_MATCHED = 1
const BOOT_LOG = path.join(KIT, 'tart-run.log')
const IDLE_SECONDS_BEFORE_SHUTDOWN = 600
const IDLE_CHECK_SECONDS = 30
const SECONDS_BETWEEN_CLOSING_AND_SHUTDOWN = 5
const SHUTDOWN_WAIT_SECONDS = 180
const NODE_DOES_NOT_START_IN_THE_VM = 3
// PLATFORM§85
const SCREEN = '1920x1200'
const SHARE_OF_THIS_MACS_CPUS = 1 / 2
const SHARE_OF_THIS_MACS_MEMORY = 1 / 4
const LEAST_MEMORY_MB = 4096
const DISK_GB = 60
const SAFE_TIME_ZONE = /^[A-Za-z0-9_+\-/]+$/
const RSYNC = '/usr/bin/rsync'
const WORKTREES = '.claude/worktrees'
const NOT_COPIED_INTO_THE_VM = [
  '/.git',
  '/test-results',
  '/.claude',
  `/${BATCH_CHECKOUT_FOLDER}`,
  '/dist',
  '/node_modules/.vitest-cache*',
  '/node_modules/.vite/vitest'
]
const PACKED_APP_FOLDER_THE_RELEASE_BUILD_TESTS_IN_THE_VM = '/release/mac-arm64'
// PLATFORM§85
const NOT_COPIED_AND_DELETED_FROM_THE_VM_COPY = ['/release/*', '/release-beta']
// PLATFORM§85
const GIB_ALL_RUNS_WRITE_AT_THEIR_PEAK = 4
const GIB_A_FIRST_COPY_TAKES = 1.5
const KIB_PER_GIB = 1024 * 1024
const HAS_A_COPY = 'has-a-copy'
const PROCESS_LIST_MAX_BYTES = 64 * 1024 * 1024
const CPUS_PER_TEST_RUNNING = 2
// PLATFORM§85
const MB_PER_TEST_RUNNING = 2048
const ALL_RUNS_TOGETHER_PER_ONE_RUN = 3 / 2
const SHARE_OF_ONE_RUN_WORTH_STARTING_WITH = 1 / 2
const SECONDS_BETWEEN_LOOKS_FOR_ROOM = 5
const TESTS_AT_ONCE_OF_A_RUN_WHOSE_ENTRY_KEEPS_NO_COUNT = 4
const MB = 1024 * 1024

export function whyNoVm() {
  if (process.platform !== 'darwin' || process.arch !== 'arm64')
    return 'this is not a Mac with Apple silicon'
  if (spawnSync('tart', ['--version'], { stdio: 'ignore' }).error) return 'tart is not on PATH'
  return null
}

function vmState() {
  const vm = JSON.parse(tart(['list', '--format', 'json'])).find((v) => v.Name === VM_NAME)
  return vm?.State ?? 'missing'
}

function stopVm() {
  spawnSync('tart', ['stop', VM_NAME], { stdio: 'ignore' })
}

// PLATFORM§85
function prepareScript() {
  return `#!/bin/zsh
set -eu
zone=$1
cp "${GUEST_KIT}/idle.sh" /var/root/koloft-e2e-idle.sh
nohup /bin/zsh /var/root/koloft-e2e-idle.sh </dev/null >/dev/null 2>&1 &
ln -sf "/usr/share/zoneinfo/$zone" /etc/localtime
cmp -s "${GUEST_KIT}/node" ${GUEST_NODE} || cp "${GUEST_KIT}/node" ${GUEST_NODE}
chown ${GUEST_LOGIN} ${GUEST_NODE}
${GUEST_NODE} --version >/dev/null 2>&1 || exit ${NODE_DOES_NOT_START_IN_THE_VM}
if ! /usr/bin/xcrun --find git >/dev/null 2>&1; then
  touch /tmp/.com.apple.dt.CommandLineTools.installondemand.in-progress
  label=$(softwareupdate -l 2>/dev/null | grep -E '\\* Label: Command Line Tools' | tail -1 | sed 's/^.*Label: //')
  [ -n "$label" ] && softwareupdate -i "$label" >/dev/null
  rm -f /tmp/.com.apple.dt.CommandLineTools.installondemand.in-progress
fi
if ! /usr/bin/xcrun --find git >/dev/null 2>&1; then
  echo "the Command Line Tools did not install (softwareupdate listed: \${label:-no Command Line Tools})" >&2
  grep 'Install Failed' /var/log/install.log | tail -1 >&2
  exit 1
fi
sudo -u ${GUEST_LOGIN} defaults write com.apple.CrashReporter DialogType none
`
}

// PLATFORM§85
function idleScript() {
  return `#!/bin/zsh
last_session=$(date +%s)
idle() {
  pgrep -f 'sshd-session' >/dev/null && last_session=$(date +%s)
  local used=$(stat -f %m "${GUEST_KIT}/last-use" 2>/dev/null || echo 0)
  (( used > last_session )) && last_session=$used
  (( $(date +%s) - last_session >= ${IDLE_SECONDS_BEFORE_SHUTDOWN} ))
}
while true; do
  sleep ${IDLE_CHECK_SECONDS}
  idle || continue
  touch "${GUEST_KIT}/closing"
  sleep ${SECONDS_BETWEEN_CLOSING_AND_SHUTDOWN}
  if idle; then shutdown -h now; exit 0; fi
  rm -f "${GUEST_KIT}/closing"
done
`
}

function stopIfAsked(stop) {
  if (stop.asked) throw new Error(`stopped by ${stop.asked}`)
}

async function withLock(stop, work, file = LOCK_FILE, doing = `setting up ${VM_NAME}`) {
  fs.mkdirSync(SHARED, { recursive: true, mode: 0o700 })
  let told = false
  while (!tryLock(file, { kind: VM_NAME })) {
    stopIfAsked(stop)
    if (!told)
      console.log(
        `e2e: waiting for another e2e run (pid ${lockHolder(file)?.pid ?? '?'}) to finish ${doing}`
      )
    told = true
    await sleep(1000)
  }
  try {
    return await work()
  } finally {
    unlock(file)
  }
}

function withCopiesLock(stop, work) {
  return withLock(stop, work, COPIES_LOCK_FILE, `making room in ${VM_NAME}`)
}

async function closingSettled(stop) {
  for (let i = 0; i < SHUTDOWN_WAIT_SECONDS; i++) {
    stopIfAsked(stop)
    const state = vmState()
    if (state !== 'running' || !fs.existsSync(CLOSING_FILE)) return state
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

// PLATFORM§85
function growDisk() {
  const { Disk } = JSON.parse(tart(['get', VM_NAME, '--format', 'json']))
  if (Disk < DISK_GB) tart(['set', VM_NAME, '--disk-size', String(DISK_GB)])
}

function shareOfThisMac() {
  const cpus = Math.max(2, Math.floor(os.cpus().length * SHARE_OF_THIS_MACS_CPUS))
  const memoryMb = Math.max(
    LEAST_MEMORY_MB,
    Math.floor((os.totalmem() / 1024 / 1024) * SHARE_OF_THIS_MACS_MEMORY)
  )
  return { cpus, memoryMb }
}

async function startAndPrepare() {
  const { cpus, memoryMb } = shareOfThisMac()
  growDisk()
  tart(['set', VM_NAME, '--cpu', String(cpus), '--memory', String(memoryMb), '--display', SCREEN])
  writeAskpass(KIT)
  fs.copyFileSync(process.execPath, path.join(SHARED, 'node'), fs.constants.COPYFILE_FICLONE)
  fs.writeFileSync(path.join(SHARED, 'prepare.sh'), prepareScript())
  fs.writeFileSync(path.join(SHARED, 'idle.sh'), idleScript())
  fs.rmSync(CLOSING_FILE, { force: true })
  fs.rmSync(READY_FILE, { force: true })
  const log = fs.openSync(BOOT_LOG, 'w')
  const vm = spawn('tart', ['run', '--no-graphics', '--no-audio', `--dir=kit:${SHARED}`, VM_NAME], {
    detached: true,
    stdio: ['ignore', log, log]
  })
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
    `sudo /bin/zsh ${quote(`${GUEST_KIT}/prepare.sh`)} ${quote(zone)}`,
    { stdio: ['ignore', 'inherit', 'inherit'] }
  )
  if (prepared.status === NODE_DOES_NOT_START_IN_THE_VM)
    throw new Error(
      `the node running this script (${process.execPath}) does not start in ${VM_NAME}, most likely because it loads libraries only this Mac has; run the e2e entry with a self-contained node, such as the build from nodejs.org`
    )
  if (prepared.status !== 0)
    throw new Error(`preparing ${VM_NAME} failed (exit ${prepared.status})`)
  fs.writeFileSync(READY_FILE, '')
  return ip
}

async function boot(stop) {
  stop.actions.push(stopVm)
  try {
    return await startAndPrepare()
  } catch (error) {
    stopVm()
    throw error
  } finally {
    stop.actions.splice(stop.actions.indexOf(stopVm), 1)
  }
}

// ADR-0057
export async function ensureVm(stop) {
  return withLock(stop, async () => {
    fs.writeFileSync(LAST_USE_FILE, '')
    let state = vmState()
    if (state === 'running' && fs.existsSync(CLOSING_FILE)) {
      console.log(`e2e: ${VM_NAME} is about to shut down after being idle; waiting for it`)
      state = await closingSettled(stop)
    }
    if (state === 'missing') create()
    if (state === 'running' && !fs.existsSync(READY_FILE)) {
      console.log(`e2e: ${VM_NAME} is running but was never set up; starting it again`)
      stopVm()
      state = 'stopped'
    }
    if (state !== 'running') return boot(stop)
    return tart(['ip', VM_NAME])
  })
}

const LEFT_OUT = NOT_COPIED_INTO_THE_VM.map((p) => `--exclude=${p}`)
const RULES_OF_THE_COPY_INTO_THE_VM = [
  `--include=${PACKED_APP_FOLDER_THE_RELEASE_BUILD_TESTS_IN_THE_VM}`,
  ...LEFT_OUT,
  ...NOT_COPIED_AND_DELETED_FROM_THE_VM_COPY.map((p) => `--filter=-s ${p}`)
]

function rsync(from, to, rules = RULES_OF_THE_COPY_INTO_THE_VM) {
  return spawnSync(
    RSYNC,
    ['-a', '--delete', ...rules, '-e', ['ssh', ...SSH_OPTIONS].join(' '), from, to],
    { env: sshEnv(KIT), stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8' }
  )
}

const unusedIn = (inUse) => (copy) =>
  !new RegExp(`${copy.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w.-])`).test(inUse)

const copiesIn = (folder, listed) =>
  listed
    .split('\n')
    .filter(Boolean)
    .map((name) => path.join(folder, name))

export function copiesOfGoneWorktrees({ folder, listed, inUse, existsHere }) {
  return copiesIn(folder, listed)
    .filter(unusedIn(inUse))
    .filter((copy) => !existsHere(copy))
}

export function idleCopies({ folder, oldestFirst, inUse, leased }) {
  return copiesIn(folder, oldestFirst).filter(unusedIn([inUse, ...leased].join('\n')))
}

const runFolders = () => (fs.existsSync(RUNS) ? fs.readdirSync(RUNS) : [])

const guestRunPattern = (runId) => quote(`run[s]/${runId}/`)

function liveRuns() {
  return runFolders()
    .map((runId) => {
      const holder = lockHolder(path.join(RUNS, runId, LEASE_FILE))
      return holder && { ...holder, runId }
    })
    .filter(Boolean)
}

function leasedCopies() {
  return liveRuns().map((run) => run.copy)
}

export function runsLeftBehind({ processes, liveRunIds }) {
  const workersOf = new Map()
  for (const line of processes.split('\n')) {
    const runId = line.match(/runs\/(\d+-[0-9a-f]+)\//)?.[1]
    if (!runId || liveRunIds.includes(runId)) continue
    const workers = Number(line.match(/--workers=(\d+)(?![\d%])/)?.[1] ?? 0)
    workersOf.set(runId, Math.max(workersOf.get(runId) ?? 0, workers))
  }
  return [...workersOf].map(([runId, workers]) => ({
    runId,
    workers: workers || TESTS_AT_ONCE_OF_A_RUN_WHOSE_ENTRY_KEEPS_NO_COUNT,
    leftBehind: true
  }))
}

function markStopped(runDir) {
  fs.mkdirSync(runDir, { recursive: true })
  fs.writeFileSync(path.join(runDir, STOPPED_FILE), '')
}

function stopRunLeftBehind(ip, runId) {
  const runDir = path.join(RUNS, runId)
  const stoppedAt = fs.statSync(path.join(runDir, STOPPED_FILE), { throwIfNoEntry: false })?.mtimeMs
  if (stoppedAt && Date.now() - stoppedAt < SECONDS_A_STOPPED_RUN_GETS_TO_END * 1000) return
  const pattern = guestRunPattern(runId)
  const killEveryProcessUnderIt = `tree=$(pgrep -f ${pattern}) || exit ${NONE_MATCHED}
next=$tree
while [ -n "$next" ]; do next=$(for p in $next; do pgrep -P $p; done); tree="$tree $next"; done
sudo kill -KILL $tree 2>/dev/null; exit ${MATCHED}`
  const [command, said] = stoppedAt
    ? [
        `/bin/sh -c ${quote(killEveryProcessUnderIt)}`,
        `killed the tests run ${runId} left in ${VM_NAME}, still running ${SECONDS_A_STOPPED_RUN_GETS_TO_END} s after being told to stop`
      ]
    : [
        `pkill -INT -f ${pattern}`,
        `told the tests run ${runId} left in ${VM_NAME} to stop, as its run on this Mac ended`
      ]
  const sent = ssh(ip, KIT, command, { timeout: LOOK_INTO_THE_VM_DEADLINE_MS })
  if (sent.status !== MATCHED && sent.status !== NONE_MATCHED) return
  markStopped(runDir)
  console.log(`e2e: ${said}`)
}

function stopRunsLeftBehind(ip, live) {
  const r = ssh(ip, KIT, `ps -axww -o command= | grep ${quote('run[s]/')}`, {
    timeout: LOOK_INTO_THE_VM_DEADLINE_MS
  })
  if (r.status !== MATCHED && r.status !== NONE_MATCHED) return []
  const folders = runFolders()
  const fromAnEntryThatKeepsNoLease = (runId) =>
    [LEASE_FILE, STOPPED_FILE].every((file) => !fs.existsSync(path.join(RUNS, runId, file)))
  const olderEntry = new Set(folders.filter(fromAnEntryThatKeepsNoLease))
  const leftBehind = runsLeftBehind({
    processes: r.stdout,
    liveRunIds: live.map((run) => run.runId)
  })
  const kept = new Set([...[...live, ...leftBehind].map((run) => run.runId), ...olderEntry])
  for (const runId of folders)
    if (!kept.has(runId)) fs.rmSync(path.join(RUNS, runId), { recursive: true, force: true })
  for (const { runId } of leftBehind) if (!olderEntry.has(runId)) stopRunLeftBehind(ip, runId)
  return leftBehind
}

export function testsAtOnce({ cpus, memoryMb }) {
  return Math.max(
    1,
    Math.min(Math.round(cpus / CPUS_PER_TEST_RUNNING), Math.floor(memoryMb / MB_PER_TEST_RUNNING))
  )
}

export function allRunsAtOnce(size) {
  return Math.max(
    1,
    Math.min(
      Math.floor(testsAtOnce(size) * ALL_RUNS_TOGETHER_PER_ONE_RUN),
      Math.floor(size.memoryMb / MB_PER_TEST_RUNNING)
    )
  )
}

export function shareOfTheVm({ oneRun, allRuns, asked, tests, taken, someoneWaitsAhead }) {
  if (someoneWaitsAhead) return 0
  const wanted = asked ?? Math.max(1, Math.min(oneRun, tests))
  if (taken === 0) return wanted
  const free = allRuns - taken
  if (asked !== null && asked < allRuns) return free >= asked ? asked : 0
  const least = Math.min(wanted, Math.ceil(oneRun * SHARE_OF_ONE_RUN_WORTH_STARTING_WITH))
  return free >= least ? Math.min(wanted, free) : 0
}

export function waitsAhead(myWaitSince, others) {
  return others.some((run) => run.waitingSince && (!myWaitSince || run.waitingSince < myWaitSince))
}

export function workersAsked(asked, cpus) {
  if (asked === null) return null
  return asked.endsWith('%')
    ? Math.max(1, Math.floor((cpus * Number(asked.slice(0, -1))) / 100))
    : Number(asked)
}

function writeLease(file, holder) {
  fs.writeFileSync(`${file}.next`, JSON.stringify(holder))
  fs.renameSync(`${file}.next`, file)
}

function sizeOfVm(ip) {
  const r = ssh(ip, KIT, 'sysctl -n hw.ncpu hw.memsize')
  const [cpus, bytes] = (r.stdout ?? '').trim().split('\n').map(Number)
  if (r.status !== 0 || !(cpus > 0) || !(bytes > 0))
    throw new Error(
      `could not read the size of ${VM_NAME} (${r.error?.message ?? (r.stderr.trim() || `exit ${r.status}`)})`
    )
  return { cpus, memoryMb: Math.floor(bytes / MB) }
}

const othersIn = (runs) =>
  runs
    .map((run) =>
      run.leftBehind
        ? `run ${run.runId}, with no live run on this Mac counting it: ${testsHeldBy(run)}`
        : `pid ${run.pid} in ${run.copy}: ${run.waitingSince ? 'waiting' : testsHeldBy(run)}`
    )
    .join(', ')

export function testsHeldBy(run) {
  if (run.waitingSince) return 0
  return run.workers ?? TESTS_AT_ONCE_OF_A_RUN_WHOSE_ENTRY_KEEPS_NO_COUNT
}

async function takeRoomInVm({ stop, ip, runId, lease, holder, asked: askedAs, tests }) {
  const size = sizeOfVm(ip)
  const oneRun = testsAtOnce(size)
  const allRuns = allRunsAtOnce(size)
  const asked = workersAsked(askedAs, size.cpus)
  let waitingSince = null
  for (;;) {
    const { workers, others, taken, startsWaiting } = await withCopiesLock(stop, () => {
      const live = liveRuns()
      const others = [...live, ...stopRunsLeftBehind(ip, live)].filter(
        (run) => run.runId !== runId && (testsHeldBy(run) > 0 || run.waitingSince)
      )
      const taken = others.reduce((sum, run) => sum + testsHeldBy(run), 0)
      const someoneWaitsAhead = waitsAhead(waitingSince, others)
      const workers = shareOfTheVm({ oneRun, allRuns, asked, tests, taken, someoneWaitsAhead })
      const startsWaiting = workers === 0 && !waitingSince
      if (workers > 0) writeLease(lease, { ...holder, workers })
      if (startsWaiting) {
        waitingSince = Date.now()
        writeLease(lease, { ...holder, waitingSince })
      }
      return { workers, others, taken, startsWaiting }
    })
    const theirs = `other runs in it hold ${taken} (${othersIn(others)})`
    if (workers > 0) {
      const againstAsked =
        asked === null
          ? ''
          : workers === asked
            ? ', as --workers asks'
            : `, not the ${asked} --workers asks, which never fit beside other runs`
      console.log(
        `e2e: ${VM_NAME} has ${size.cpus} CPUs and ${Math.round(size.memoryMb / 1024)} GB, so this run runs ${workers} tests at a time${againstAsked}${others.length > 0 ? `; ${theirs}` : ''}`
      )
      return workers
    }
    if (startsWaiting)
      console.log(
        `e2e: waiting for room in ${VM_NAME}, first come first served: all runs in it together run at most ${allRuns} tests at a time, and ${theirs}`
      )
    stopIfAsked(stop)
    await sleep(SECONDS_BETWEEN_LOOKS_FOR_ROOM * 1000)
    stopIfAsked(stop)
  }
}

function copiesFolder(cwd) {
  const { mainRoot } = worktreeOf(cwd)
  return mainRoot ? path.join(mainRoot, WORKTREES) : null
}

function processesInVm(ip, whatIsLeft) {
  const r = ssh(ip, KIT, 'ps -axww -o command= && sudo lsof -d cwd -Fn', {
    maxBuffer: PROCESS_LIST_MAX_BYTES,
    timeout: LOOK_INTO_THE_VM_DEADLINE_MS
  })
  if (r.status === 0 && r.stdout.trim()) return r.stdout
  const why =
    r.error?.code === 'ETIMEDOUT'
      ? `no answer in ${LOOK_INTO_THE_VM_DEADLINE_MS / 1000} s`
      : (r.error?.message ?? `exit ${r.status}`)
  console.log(`e2e: left ${whatIsLeft} in ${VM_NAME}: could not tell which are in use (${why})`)
  return null
}

function removeCopiesOfGoneWorktrees(ip, cwd) {
  const folder = copiesFolder(cwd)
  if (!folder) return
  const listed = ssh(ip, KIT, `ls -1 ${quote(folder)}`)
  if (listed.status !== 0) return
  const goneAndUnused = (inUse) =>
    copiesOfGoneWorktrees({ folder, listed: listed.stdout, inUse, existsHere: fs.existsSync })
  if (goneAndUnused('').length === 0) return
  const inUse = processesInVm(ip, 'old copies')
  if (!inUse) return
  const gone = goneAndUnused(inUse)
  if (gone.length === 0) return
  const removed = ssh(ip, KIT, `sudo rm -rf ${gone.map(quote).join(' ')}`)
  console.log(
    removed.status === 0
      ? `e2e: removed from ${VM_NAME} the copies of worktrees gone from this Mac: ${gone.join(', ')}`
      : `e2e: could not remove old copies from ${VM_NAME}: ${removed.stderr.trim()}`
  )
}

const tooLittle = (room) => room && room.freeGib < room.neededGib

async function makeRoomFromIdleCopies(stop, ip, cwd) {
  let room = roomForTheCopy(ip, cwd)
  const folder = copiesFolder(cwd)
  if (!folder || !tooLittle(room)) return room
  const removed = []
  const failed = new Set()
  const removeOldestIdle = () => {
    room = roomForTheCopy(ip, cwd)
    if (!tooLittle(room)) return false
    const listed = ssh(ip, KIT, `ls -1tr ${quote(folder)}`)
    if (listed.status !== 0) return false
    const inUse = processesInVm(ip, 'idle copies')
    if (!inUse) return false
    const oldest = idleCopies({
      folder,
      oldestFirst: listed.stdout,
      inUse,
      leased: leasedCopies()
    }).find((copy) => !failed.has(copy))
    if (!oldest) return false
    const r = ssh(ip, KIT, `sudo rm -rf ${quote(oldest)}`)
    if (r.status === 0) removed.push(oldest)
    else {
      failed.add(oldest)
      console.log(`e2e: could not remove ${oldest} from ${VM_NAME}: ${r.stderr.trim()}`)
    }
    return true
  }
  while (await withCopiesLock(stop, removeOldestIdle));
  if (removed.length > 0)
    console.log(
      `e2e: made room in ${VM_NAME} by removing idle copies of other worktrees, oldest first: ${removed.join(', ')}`
    )
  return room
}

export class NoRoomInTheVm extends Error {}

async function waitForRoomForTheCopy(stop, ip, cwd) {
  let told = false
  for (;;) {
    const room = await makeRoomFromIdleCopies(stop, ip, cwd)
    if (!tooLittle(room)) return
    const free = `the test VM has ${room.freeGib.toFixed(1)} GiB free, less than the ${room.neededGib} GiB this copy and its run need`
    if (!liveRuns().some((run) => testsHeldBy(run) > 0)) throw new NoRoomInTheVm(free)
    if (!told) console.log(`e2e: ${free}; waiting for other runs in it to give some back`)
    told = true
    await sleep(SECONDS_BETWEEN_LOOKS_FOR_ROOM * 1000)
    stopIfAsked(stop)
  }
}

function roomForTheCopy(ip, cwd) {
  const r = ssh(
    ip,
    KIT,
    `{ df -k ${quote(cwd)} 2>/dev/null || df -k ${GUEST_HOME}; } && { test -d ${quote(`${cwd}/node_modules`)} && echo ${HAS_A_COPY} || true; }`
  )
  if (r.status !== 0) return null
  const lines = r.stdout.trim().split('\n')
  const freeGib = Number(lines[1]?.split(/\s+/)[3]) / KIB_PER_GIB
  const neededGib =
    GIB_ALL_RUNS_WRITE_AT_THEIR_PEAK + (lines.includes(HAS_A_COPY) ? 0 : GIB_A_FIRST_COPY_TAKES)
  return Number.isFinite(freeGib) ? { freeGib, neededGib } : null
}

export function foldersTheGuestOwns(cwd, mainRoot) {
  const below = mainRoot ? path.relative(mainRoot, cwd) : ''
  if (!below || below.startsWith('..') || path.isAbsolute(below)) return [cwd]
  return below.split(path.sep).map((_, i, parts) => path.join(mainRoot, ...parts.slice(0, i + 1)))
}

// PLATFORM§85
async function copyIntoVm(stop, ip, cwd) {
  const owned = foldersTheGuestOwns(cwd, worktreeOf(cwd).mainRoot).map(quote).join(' ')
  removeCopiesOfGoneWorktrees(ip, cwd)
  await withLock(
    stop,
    async () => {
      await waitForRoomForTheCopy(stop, ip, cwd)
      ssh(ip, KIT, `sudo mkdir -p ${quote(cwd)} && sudo chown ${GUEST_LOGIN} ${owned}`)
      const r = rsync(`${cwd}/`, `${GUEST_LOGIN}@${ip}:${quote(cwd)}/`)
      if (r.status !== 0) {
        const why = `copying ${cwd} into ${VM_NAME} failed: ${r.stderr.trim()}`
        throw /No space left on device/.test(why) ? new NoRoomInTheVm(why) : new Error(why)
      }
    },
    COPYING_LOCK_FILE,
    `copying its checkout into ${VM_NAME}`
  )
}

// PLATFORM§85
export async function runInVm({
  stop,
  ip,
  cwd,
  output,
  playwrightArgs,
  tests,
  repeatEach,
  askedWorkers,
  env,
  withReport,
  stdio
}) {
  const runId = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`
  const runDir = path.join(RUNS, runId)
  const lease = path.join(runDir, LEASE_FILE)
  const guestRunDir = `${GUEST_KIT}/runs/${runId}`
  const forget = () => fs.rmSync(runDir, { recursive: true, force: true })
  const holder = { pid: process.pid, since: new Date().toISOString(), copy: cwd, workers: 0 }
  await withCopiesLock(stop, () => {
    fs.mkdirSync(runDir, { recursive: true })
    writeLease(lease, holder)
  })
  let workers
  try {
    await copyIntoVm(stop, ip, cwd)
    workers = await takeRoomInVm({
      stop,
      ip,
      runId,
      lease,
      holder,
      asked: askedWorkers,
      tests: tests.length * repeatEach
    })
  } catch (error) {
    forget()
    throw error
  }
  fs.writeFileSync(path.join(runDir, 'list.txt'), tests.join('\n') + '\n')
  const guestEnv = {
    ...env,
    ...(withReport && { [JSON_REPORT]: `${guestRunDir}/report.json` })
  }
  const exports = Object.entries(guestEnv)
    .map(([k, v]) => `export ${k}=${quote(v)}`)
    .join('\n')
  const fullArgs = [
    ...playwrightArgs,
    `--workers=${workers}`,
    '--test-list',
    `${guestRunDir}/list.txt`
  ]
  fs.writeFileSync(
    path.join(runDir, 'run.sh'),
    `#!/bin/zsh
cd ${quote(cwd)} || exit 1
touch .
export TMPDIR=$(getconf DARWIN_USER_TEMP_DIR)
${exports}
exec ${GUEST_NODE} node_modules/@playwright/test/cli.js test ${fullArgs.map(quote).join(' ')}
`
  )
  const child = spawn(
    'ssh',
    sshArgs(ip, asGuestUser(`/bin/zsh ${quote(`${guestRunDir}/run.sh`)}`)),
    { env: sshEnv(KIT), stdio }
  )
  let guestRunStillGoing = false
  child.on('exit', (code) => {
    const lostTheConnection = code === SSH_LINK_BROKE_EXIT
    if (lostTheConnection && !stop.asked)
      console.error(`e2e: the connection to ${VM_NAME} was lost, so this run did not finish`)
    const looked = ssh(ip, KIT, `pgrep -f ${guestRunPattern(runId)}`).status
    guestRunStillGoing = looked !== NONE_MATCHED
    if (looked === MATCHED) return
    if (looked === NONE_MATCHED || !lostTheConnection) return writeLease(lease, holder)
    const alreadyExpired = { ...holder, until: holder.since }
    writeLease(lease, alreadyExpired)
  })
  return {
    child,
    report: path.join(runDir, 'report.json'),
    stop: () => {
      markStopped(runDir)
      return ssh(ip, KIT, `pkill -INT -f ${guestRunPattern(runId)}`)
    },
    collectOutput: () => {
      fs.mkdirSync(output, { recursive: true })
      rsync(`${GUEST_LOGIN}@${ip}:${quote(output)}/`, `${output}/`, LEFT_OUT)
    },
    forget: () => guestRunStillGoing || forget()
  }
}
