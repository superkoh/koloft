import { describe, it, expect, afterEach } from 'vitest'
import { spawnSync, execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { pathToFileURL } from 'url'

const VM_SCRIPT = pathToFileURL(path.resolve(__dirname, '../../scripts/e2e/vm.mjs')).href
const VM_NAME = 'koloft-e2e'
const VM_IP = '192.0.2.1'
const WANTED_DISK_GB = 60
const KIB_PER_GIB = 1024 * 1024
const CHILD_DEADLINE_MS = 20_000

const createdDirs: string[] = []
afterEach(() => {
  for (const d of createdDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

const FAKE_TART = `#!/bin/sh
cd "$FAKE_VM" || exit 1
echo "$*" >> tart-calls
case "$1" in
  list)
    if [ -f disk ]; then echo '[{"Name":"${VM_NAME}","State":"stopped"}]'; else echo '[]'; fi ;;
  clone) echo 50 > disk ;;
  get) echo "{\\"Disk\\":$(cat disk)}" ;;
  set)
    while [ $# -gt 0 ]; do
      if [ "$1" = --disk-size ]; then
        [ "$2" -gt "$(cat disk)" ] || { echo "a disk can only grow" >&2; exit 1; }
        echo "$2" > disk
      fi
      shift
    done ;;
  run) cat disk > disk-at-start.next && mv disk-at-start.next disk-at-start ;;
  ip)
    tries=0
    until [ -f disk-at-start ] || [ $tries -ge 200 ]; do sleep 0.05; tries=$((tries + 1)); done
    echo ${VM_IP} ;;
  stop) ;;
  *) echo "fake tart: unexpected $*" >&2; exit 99 ;;
esac
`

const FAKE_SSH_RUNNING_THE_COMMAND_WITH_GUEST_TOOLS_ONLY = `#!/bin/sh
until [ $# -eq 0 ]; do
  case "$1" in *@${VM_IP}) shift; PATH="$FAKE_VM/guest-bin" exec /bin/sh -c "$*" ;; esac
  shift
done
echo "fake ssh: no login on ${VM_IP} asked for" >&2
exit 99
`

const FAKE_GUEST_TOOLS = {
  rsync: `#!/bin/sh
echo > "$FAKE_VM/copy-started"
exit 1
`,
  ls: `#!/bin/sh
exec /bin/ls "$@"
`,
  ps: `#!/bin/sh
echo /sbin/launchd
`,
  df: `#!/bin/sh
copies=$(/bin/ls "$FAKE_COPIES" | /usr/bin/wc -l)
echo "Filesystem 1024-blocks Used Available Capacity Mounted"
echo "/dev/disk3s5 62000000 0 $((FAKE_FREE_KIB_WITH_NO_COPIES - copies * ${KIB_PER_GIB})) 50% /"
`,
  sudo: `#!/bin/sh
[ "$1" = rm ] || exit 0
[ "$2" = -rf ] || exit 99
shift 2
for target in "$@"; do
  case "$target" in *..*) exit 99 ;; "$FAKE_COPIES"/?*) ;; *) exit 99 ;; esac
done
exec /bin/rm -rf "$@"
`
}

function writeCommand(folder: string, name: string, text: string): void {
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, name), text, { mode: 0o755 })
}

function tmp(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-e2e-vm-disk-')))
  createdDirs.push(dir)
  return dir
}

function onAFakeMac(call: string, env: Record<string, string> = {}) {
  const home = tmp()
  const vm = tmp()
  const bin = path.join(home, 'bin')
  writeCommand(bin, 'tart', FAKE_TART)
  writeCommand(bin, 'ssh', FAKE_SSH_RUNNING_THE_COMMAND_WITH_GUEST_TOOLS_ONLY)
  for (const [name, text] of Object.entries(FAKE_GUEST_TOOLS))
    writeCommand(path.join(vm, 'guest-bin'), name, text)
  const run = () =>
    spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `const vm = await import(${JSON.stringify(VM_SCRIPT)})
const stop = { asked: null, actions: [] }
try { await ${call} } catch (error) { process.stderr.write(error.message) }`
      ],
      {
        cwd: home,
        env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, FAKE_VM: vm, ...env },
        encoding: 'utf8',
        timeout: CHILD_DEADLINE_MS
      }
    )
  return { vm, run }
}

function startVm(diskGb: number | 'no VM yet') {
  const { vm, run } = onAFakeMac('vm.ensureVm(stop)')
  if (diskGb !== 'no VM yet') fs.writeFileSync(path.join(vm, 'disk'), String(diskGb))
  const { stderr } = run()
  expect(stderr).toBe('')
  return {
    diskGbAtStart: Number(fs.readFileSync(path.join(vm, 'disk-at-start'), 'utf8')),
    resized: fs.readFileSync(path.join(vm, 'tart-calls'), 'utf8').includes('--disk-size')
  }
}

describe('the disk the test VM starts with', () => {
  it('a stopped VM whose disk is smaller than wanted is grown before it starts', () => {
    expect(startVm(WANTED_DISK_GB - 10).diskGbAtStart).toBe(WANTED_DISK_GB)
  })

  it('a stopped VM whose disk is already the wanted size or larger is started without a resize', () => {
    expect(startVm(WANTED_DISK_GB)).toEqual({ diskGbAtStart: WANTED_DISK_GB, resized: false })
    expect(startVm(WANTED_DISK_GB + 20)).toEqual({
      diskGbAtStart: WANTED_DISK_GB + 20,
      resized: false
    })
  })

  it('a VM made for the first time starts with the wanted size', () => {
    expect(startVm('no VM yet').diskGbAtStart).toBe(WANTED_DISK_GB)
  })
})

const MINE = 'mine'

function startRun(input: { freeGib: number; idleOldestFirst: string[]; mineIsCopied: boolean }) {
  const repo = tmp()
  execFileSync('git', ['init', '-q', repo])
  const copies = path.join(repo, '.claude', 'worktrees')
  const mine = path.join(copies, MINE)
  const oldestFirst = [MINE, ...input.idleOldestFirst]
  oldestFirst.forEach((name, i) => {
    const copy = path.join(copies, name)
    fs.mkdirSync(copy, { recursive: true })
    if (name === MINE && input.mineIsCopied) fs.mkdirSync(path.join(copy, 'node_modules'))
    fs.utimesSync(copy, 1_000_000 + i * 1000, 1_000_000 + i * 1000)
  })
  const options = {
    ip: VM_IP,
    cwd: mine,
    output: path.join(mine, 'test-results'),
    playwrightArgs: [],
    tests: ['a.spec.ts'],
    repeatEach: 1,
    askedWorkers: null,
    env: {},
    withReport: false,
    stdio: 'ignore'
  }
  const { vm, run } = onAFakeMac(`vm.runInVm({ stop, ...${JSON.stringify(options)} })`, {
    FAKE_COPIES: copies,
    FAKE_FREE_KIB_WITH_NO_COPIES: String((input.freeGib + oldestFirst.length) * KIB_PER_GIB)
  })
  const { stderr } = run()
  return {
    message: stderr,
    copiesLeft: fs.readdirSync(copies).sort(),
    copyStarted: fs.existsSync(path.join(vm, 'copy-started'))
  }
}

describe('a run in a test VM with little free space, each copy in it taking 1 GiB', () => {
  it('removes idle copies of other worktrees, oldest first and only until enough is free, then goes on', () => {
    const { copiesLeft, copyStarted } = startRun({
      freeGib: 2.5,
      idleOldestFirst: ['z-oldest', 'm-middle', 'a-newest'],
      mineIsCopied: true
    })
    expect(copiesLeft).toEqual(['a-newest', MINE])
    expect(copyStarted).toBe(true)
  })

  it('stops before the tests, saying how much is free and how much is needed, when removing every idle copy is not enough', () => {
    const { message, copiesLeft, copyStarted } = startRun({
      freeGib: 2,
      idleOldestFirst: ['idle'],
      mineIsCopied: true
    })
    expect(copiesLeft).toEqual([MINE])
    expect(message).toMatch(/\b3(\.0)? GiB free\b.*\b4(\.0)? GiB\b/)
    expect(copyStarted).toBe(false)
  })

  it('needs room for the copy too when the worktree has none in the VM yet', () => {
    const roomForTheRunsAlone = { freeGib: 4.5, idleOldestFirst: [] }
    expect(startRun({ ...roomForTheRunsAlone, mineIsCopied: true }).copyStarted).toBe(true)
    const firstCopy = startRun({ ...roomForTheRunsAlone, mineIsCopied: false })
    expect(firstCopy.message).toMatch(/\b4\.5 GiB free\b/)
    expect(firstCopy.copyStarted).toBe(false)
  })
})
