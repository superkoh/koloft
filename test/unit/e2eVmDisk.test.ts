import { describe, it, expect, vi } from 'vitest'
import { spawn, execFileSync } from 'child_process'
import { once } from 'events'
import fs from 'fs'
import path from 'path'
import { pathToFileURL } from 'url'
import { THIS_TEST_RUNS } from './helpers/endsWithThisTest'
import { tempFolderGoneAfterTheTest } from './helpers/tempFolder'
// @ts-expect-error
import { sshArgs } from '../../scripts/macos-vm.mjs'
// @ts-expect-error
import { NO_ROOM_IN_THE_VM_EXIT } from '../../scripts/local-verify/e2e.mjs'

const SCRIPTS = path.resolve(__dirname, '../../scripts')
const VM_SCRIPT = pathToFileURL(path.join(SCRIPTS, 'e2e/vm.mjs')).href
const THIS_MAC_CAN_RUN_THE_VM = process.platform === 'darwin' && process.arch === 'arm64'
const VM_NAME = 'koloft-e2e'
const VM_IP = '192.0.2.1'
const WANTED_DISK_GB = 60
const KIB_PER_GIB = 1024 * 1024
const CHILD_DEADLINE_MS = 20_000
const EXIT_OF_SSH_WHOSE_LINK_BROKE = 255
const ABOUT_A_MINUTE_S = 75
const PID_ABOVE_ANY_A_SYSTEM_GIVES_OUT = 2 ** 31 - 1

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
ends_if_the_link_is_down() { [ ! -f "$FAKE_VM/link-is-down" ] || exit ${EXIT_OF_SSH_WHOSE_LINK_BROKE}; }
trap 'exit ${EXIT_OF_SSH_WHOSE_LINK_BROKE}' INT
until [ $# -eq 0 ]; do
  case "$1" in
    *@${VM_IP})
      shift
      ends_if_the_link_is_down
      in_the_guest=$(echo "$*" | /usr/bin/sed "s#\${FAKE_COPIES_ON_THE_MAC:-no copies}#$FAKE_COPIES#g")
      PATH="$FAKE_VM/guest-bin" /bin/sh -c "$in_the_guest"
      ended=$?
      ends_if_the_link_is_down
      exit $ended ;;
  esac
  shift
done
echo "fake ssh: no login on ${VM_IP} asked for" >&2
exit 99
`

const FAKE_GUEST_TOOLS = {
  rsync: `#!/bin/sh
for copy; do :; done
name=$(/usr/bin/basename "$copy")
[ -d "$copy" ] || { echo "rsync: $copy: No such file or directory" >&2; exit 11; }
/bin/cp "$FAKE_VM/free-kib-last-seen" "$FAKE_VM/free-kib-seen-before-the-copy"
echo "$name starts its copy" >> "$FAKE_VM/events"
while [ -f "$FAKE_VM/hold-copies" ] && ${THIS_TEST_RUNS}; do /bin/sleep 0.05; done
echo "$name ends its copy" >> "$FAKE_VM/events"
[ ! -f "$FAKE_VM/disk-fills-during-the-copy" ] || { echo "rsync: write failed on $copy: No space left on device (28)" >&2; exit 11; }
[ -f "$FAKE_VM/tests" ] && exec /usr/bin/rsync "$@"
exit 1
`,
  sysctl: `#!/bin/sh
echo 8
echo ${16 * 1024 ** 3}
`,
  grep: `#!/bin/sh
exec /usr/bin/grep "$@"
`,
  pgrep: `#!/bin/sh
[ ! -f "$FAKE_VM/link-breaks-at-the-look" ] || exit ${EXIT_OF_SSH_WHOSE_LINK_BROKE}
[ -f "$FAKE_VM/tests-go-on" ] && /usr/bin/grep -q -- "$2" "$FAKE_VM/tests-go-on"
`,
  pkill: `#!/bin/sh
/usr/bin/touch "$FAKE_VM/told-to-stop"
`,
  ls: `#!/bin/sh
exec /bin/ls "$@"
`,
  ps: `#!/bin/sh
echo /sbin/launchd
[ ! -f "$FAKE_VM/tests-go-on" ] || /bin/cat "$FAKE_VM/tests-go-on"
`,
  'free-kib': `#!/bin/sh
copies=$(/bin/ls -d "$FAKE_COPIES"/*/node_modules 2>/dev/null | /usr/bin/wc -l)
given_back=0
[ -f "$FAKE_VM/given-back-kib" ] && read -r given_back < "$FAKE_VM/given-back-kib"
echo $((FAKE_FREE_KIB_WITH_NO_COPIES - copies * ${KIB_PER_GIB} + given_back))
`,
  df: `#!/bin/sh
case "$2" in
  "$FAKE_COPIES"/*) [ -e "$2" ] || { echo "df: $2: No such file or directory" >&2; exit 1; } ;;
esac
echo "$(/usr/bin/basename "$2") looks at the free space" >> "$FAKE_VM/events"
free=$(free-kib)
echo $free > "$FAKE_VM/free-kib-last-seen"
echo "Filesystem 1024-blocks Used Available Capacity Mounted"
echo "/dev/disk3s5 62000000 0 $free 50% /"
`,
  sudo: `#!/bin/sh
refuse() { echo "$*" >> "$FAKE_VM/refused-sudo"; exit 99; }
case "$1 $2" in
  "rm -rf"|"mkdir -p")
    for target in "$@"; do
      case "$target" in rm|mkdir|-rf|-p) ;; *..*) refuse "$@" ;; "$FAKE_COPIES"/?*) ;; *) refuse "$@" ;; esac
    done
    if [ "$1" = mkdir ] && [ ! -d "$3" ] && [ "$(free-kib)" -le 0 ]; then
      echo "mkdir: $3: No space left on device" >&2
      exit 1
    fi
    exec "/bin/$@" ;;
  "chown admin"|"lsof -d") exit 0 ;;
  "launchctl asuser") exec /bin/sh "$FAKE_VM/tests" "$@" ;;
  "/bin/zsh "*/prepare.sh) exit 0 ;;
  *) refuse "$@" ;;
esac
`
}

function writeCommand(folder: string, name: string, text: string): void {
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, name), text, { mode: 0o755 })
}

function tmp(): string {
  return fs.realpathSync(tempFolderGoneAfterTheTest('koloft-e2e-vm-disk-'))
}

function linesOf(file: string): string[] {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trimEnd().split('\n') : []
}

function onAFakeMac(env: Record<string, string> = {}) {
  const home = tmp()
  const vm = tmp()
  const bin = path.join(home, 'bin')
  writeCommand(bin, 'tart', FAKE_TART)
  writeCommand(bin, 'ssh', FAKE_SSH_RUNNING_THE_COMMAND_WITH_GUEST_TOOLS_ONLY)
  for (const [name, text] of Object.entries(FAKE_GUEST_TOOLS))
    writeCommand(path.join(vm, 'guest-bin'), name, text)
  const runNode = async (args: string[], onOutput: (soFar: string) => void = () => {}) => {
    const child = spawn(process.execPath, args, {
      cwd: home,
      env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, FAKE_VM: vm, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: CHILD_DEADLINE_MS
    })
    let output = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      output += text
      onOutput(output)
    })
    child.stderr.setEncoding('utf8').on('data', (text: string) => (stderr += text))
    const [exitCode] = await once(child, 'close')
    expect(linesOf(path.join(vm, 'refused-sudo'))).toEqual([])
    return { stderr, exitCode }
  }
  const run = async (call: string, onOutput?: (soFar: string) => void) => {
    const script = `const vm = await import(${JSON.stringify(VM_SCRIPT)})
const stop = { asked: null, actions: [] }
try { await ${call} } catch (error) { process.stderr.write(error.message) }`
    return (await runNode(['--input-type=module', '-e', script], onOutput)).stderr
  }
  return {
    home,
    vm,
    run,
    runNode,
    runs: path.join(home, 'Library', 'Caches', 'koloft-e2e-vm', 'shared', 'runs')
  }
}

async function startVm(diskGb: number | 'no VM yet') {
  const { vm, run } = onAFakeMac()
  if (diskGb !== 'no VM yet') fs.writeFileSync(path.join(vm, 'disk'), String(diskGb))
  expect(await run('vm.ensureVm(stop)')).toBe('')
  return {
    diskGbAtStart: Number(fs.readFileSync(path.join(vm, 'disk-at-start'), 'utf8')),
    resized: fs.readFileSync(path.join(vm, 'tart-calls'), 'utf8').includes('--disk-size')
  }
}

describe('the disk the test VM starts with', () => {
  it('a stopped VM whose disk is smaller than wanted is grown before it starts', async () => {
    expect((await startVm(WANTED_DISK_GB - 10)).diskGbAtStart).toBe(WANTED_DISK_GB)
  })

  it('a stopped VM whose disk is already the wanted size or larger is started without a resize', async () => {
    expect(await startVm(WANTED_DISK_GB)).toEqual({ diskGbAtStart: WANTED_DISK_GB, resized: false })
    expect(await startVm(WANTED_DISK_GB + 20)).toEqual({
      diskGbAtStart: WANTED_DISK_GB + 20,
      resized: false
    })
  })

  it('a VM made for the first time starts with the wanted size', async () => {
    expect((await startVm('no VM yet')).diskGbAtStart).toBe(WANTED_DISK_GB)
  })
})

const MINE = 'mine'

function vmHoldingCopies(input: { freeGib: number; oldestFirst: string[] }) {
  const repo = tmp()
  execFileSync('git', ['init', '-q', repo])
  const onTheMac = path.join(repo, '.claude', 'worktrees')
  const copies = tmp()
  for (const name of [MINE, ...input.oldestFirst])
    fs.mkdirSync(path.join(onTheMac, name), { recursive: true })
  input.oldestFirst.forEach((name, i) => {
    const copy = path.join(copies, name)
    fs.mkdirSync(path.join(copy, 'node_modules'), { recursive: true })
    fs.utimesSync(copy, 1_000_000 + i * 1000, 1_000_000 + i * 1000)
  })
  const mac = onAFakeMac({
    FAKE_COPIES_ON_THE_MAC: onTheMac,
    FAKE_COPIES: copies,
    FAKE_FREE_KIB_WITH_NO_COPIES: String((input.freeGib + input.oldestFirst.length) * KIB_PER_GIB)
  })
  const runFrom = (name: string, onOutput?: (soFar: string) => void) =>
    mac.run(
      `vm.runInVm({ stop, ip: '${VM_IP}', cwd: ${JSON.stringify(path.join(onTheMac, name))} })`,
      onOutput
    )
  return { ...mac, onTheMac, copies, runFrom }
}

type OtherRun = { pid: number; workers: number; waitingSince?: number }

async function startRun(input: {
  freeGib: number
  mineIsCopied: boolean
  idleOldestFirst?: string[]
  otherRuns?: Record<string, OtherRun>
  gibGivenBackOnceItSaysItWaits?: number
}) {
  const otherRuns = Object.entries(input.otherRuns ?? {})
  const { onTheMac, copies, vm, runs, runFrom } = vmHoldingCopies({
    freeGib: input.freeGib,
    oldestFirst: [
      ...(input.mineIsCopied ? [MINE] : []),
      ...otherRuns.map(([name]) => name),
      ...(input.idleOldestFirst ?? [])
    ]
  })
  for (const [name, holder] of otherRuns) {
    fs.mkdirSync(path.join(runs, name), { recursive: true })
    fs.writeFileSync(
      path.join(runs, name, 'copy'),
      JSON.stringify({
        ...holder,
        since: new Date().toISOString(),
        copy: path.join(onTheMac, name)
      })
    )
  }
  let saidItWaits = false
  const message = await runFrom(MINE, (output) => {
    if (saidItWaits || !/GiB free.*waiting/.test(output)) return
    saidItWaits = true
    const givenBack = (input.gibGivenBackOnceItSaysItWaits ?? 0) * KIB_PER_GIB
    fs.writeFileSync(path.join(vm, 'given-back-kib'), `${givenBack}\n`)
  })
  const seenBeforeTheCopy = path.join(vm, 'free-kib-seen-before-the-copy')
  const copyStarted = fs.existsSync(seenBeforeTheCopy)
  return {
    message,
    saidItWaits,
    copiesLeft: fs.readdirSync(copies).sort(),
    copyStarted,
    freeGibSeenBeforeTheCopy: copyStarted
      ? Number(fs.readFileSync(seenBeforeTheCopy, 'utf8')) / KIB_PER_GIB
      : null
  }
}

describe('a run in a test VM with little free space, each copy in it taking 1 GiB', () => {
  it('removes idle copies of other worktrees, oldest first and only until enough is free, then goes on', async () => {
    const { copiesLeft, copyStarted } = await startRun({
      freeGib: 2.5,
      idleOldestFirst: ['z-oldest', 'm-middle', 'a-newest'],
      mineIsCopied: true
    })
    expect(copiesLeft).toEqual(['a-newest', MINE])
    expect(copyStarted).toBe(true)
  })

  it('stops before the tests, saying how much is free and how much is needed, when removing every idle copy is not enough', async () => {
    const { message, copiesLeft, copyStarted } = await startRun({
      freeGib: 2,
      idleOldestFirst: ['idle'],
      mineIsCopied: true
    })
    expect(copiesLeft).toEqual([MINE])
    expect(message).toMatch(/\b3(\.0)? GiB free\b.*\b4(\.0)? GiB\b/)
    expect(copyStarted).toBe(false)
  })

  it('needs room for the copy too when the worktree has none in the VM yet', async () => {
    const freeGib = 4.5
    expect((await startRun({ freeGib, mineIsCopied: true })).copyStarted).toBe(true)
    const firstCopy = await startRun({ freeGib, mineIsCopied: false })
    expect(firstCopy.message).toMatch(/\b4\.5 GiB free\b/)
    expect(firstCopy.copyStarted).toBe(false)
  })

  it('makes room from the idle copies first when the disk is completely full and the worktree has no folder in the VM yet, then goes on', async () => {
    const run = await startRun({
      freeGib: 0,
      idleOldestFirst: ['6-oldest', '5', '4', '3', '2', '1', '0-newest'],
      mineIsCopied: false
    })
    expect(run.copiesLeft).toEqual(['0-newest', MINE])
    expect(run.copyStarted).toBe(true)
  })

  it.runIf(THIS_MAC_CAN_RUN_THE_VM).each([
    { when: 'it is refused for too little room', freeGib: 2, says: /GiB free/ },
    { when: 'the disk fills during its copy', freeGib: 20, says: /No space left on device/ }
  ])(
    'ends npm run test:e2e with the exit code the merger reads as no room in the VM when $when',
    async ({ freeGib, says }) => {
      const { onTheMac, vm, runNode } = vmHoldingCopies({ freeGib, oldestFirst: [MINE] })
      fs.writeFileSync(path.join(vm, 'disk-fills-during-the-copy'), '')
      fs.writeFileSync(path.join(vm, 'disk'), String(WANTED_DISK_GB))
      const checkout = path.join(onTheMac, MINE)
      const scripts = path.join(checkout, 'scripts')
      fs.cpSync(SCRIPTS, scripts, { recursive: true })
      writeCommand(path.join(checkout, 'test/e2e'), 'a.spec.ts', '')
      writeCommand(path.join(checkout, 'node_modules/electron'), 'path.txt', '')
      writeCommand(
        path.join(checkout, 'node_modules/@playwright/test'),
        'cli.js',
        `const suites = [{ title: 'a.spec.ts', file: 'a.spec.ts', specs: [{ title: 'a' }] }]
require('fs').writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_NAME, JSON.stringify({ suites }))`
      )
      const { stderr, exitCode } = await runNode([path.join(scripts, 'e2e.mjs')])
      expect(stderr).toMatch(says)
      expect(exitCode).toBe(NO_ROOM_IN_THE_VM_EXIT)
    }
  )

  it('says it waits while another run has tests running in the VM, and goes on once that run gives enough room back', async () => {
    const run = await startRun({
      freeGib: 3,
      mineIsCopied: true,
      otherRuns: { testing: { pid: process.pid, workers: 8 } },
      gibGivenBackOnceItSaysItWaits: 2
    })
    expect(run.saidItWaits).toBe(true)
    expect(run.freeGibSeenBeforeTheCopy).toBe(5)
    expect(run.copiesLeft).toEqual([MINE, 'testing'])
  })

  it('stops at once, not waiting, when the other runs are only copying or waiting themselves, or have died', async () => {
    const run = await startRun({
      freeGib: 2,
      mineIsCopied: true,
      otherRuns: {
        copying: { pid: process.pid, workers: 0 },
        waiting: { pid: process.pid, workers: 0, waitingSince: Date.now() },
        died: { pid: PID_ABOVE_ANY_A_SYSTEM_GIVES_OUT, workers: 8 }
      }
    })
    expect(run.message).toMatch(/GiB free/)
    expect(run.saidItWaits).toBe(false)
    expect(run.copyStarted).toBe(false)
  })
})

describe('two runs from different worktrees that copy into the test VM at the same time', () => {
  it('the later one looks at the free space only once the first has ended its copy', async () => {
    const { vm, runFrom } = vmHoldingCopies({
      freeGib: 20,
      oldestFirst: ['first', 'later']
    })
    const events = () => linesOf(path.join(vm, 'events'))
    const hold = path.join(vm, 'hold-copies')
    fs.writeFileSync(hold, '')
    const first = runFrom('first')
    await vi.waitFor(() => expect(events()).toContain('first starts its copy'), CHILD_DEADLINE_MS)
    let laterSaid = ''
    const later = runFrom('later', (output) => (laterSaid = output))
    const laterWaitsOrLooks = () =>
      /waiting for another e2e run/.test(laterSaid) || events().some((e) => e.startsWith('later'))
    await vi.waitFor(() => expect(laterWaitsOrLooks()).toBe(true), CHILD_DEADLINE_MS)
    fs.rmSync(hold)
    await Promise.all([first, later])
    const eventsOnceTheFirstCopyEnded = events().slice(events().indexOf('first ends its copy') + 1)
    expect(events().filter((e) => e.startsWith('later'))).toEqual(eventsOnceTheFirstCopyEnded)
    expect(eventsOnceTheFirstCopyEnded).toContain('later starts its copy')
  })
})

const GO_ON = `for script; do :; done
echo "node cli.js test --workers=1 --test-list \${script%run.sh}list.txt" > "$FAKE_VM/tests-go-on"`

const TESTS_IN_THE_VM = {
  passAndEnd: 'exit 0',
  passAndEndJustBeforeTheLinkBreaks: 'touch "$FAKE_VM/link-breaks-at-the-look"',
  loseTheLinkForGood: 'touch "$FAKE_VM/link-is-down"',
  goOnWhileTheLinkIsDown: `${GO_ON}; touch "$FAKE_VM/link-is-down"`,
  goOnAfterTheirLinkBroke: `${GO_ON}; exit ${EXIT_OF_SSH_WHOSE_LINK_BROKE}`,
  endWithTheirLink: `exit ${EXIT_OF_SSH_WHOSE_LINK_BROKE}`,
  runUntilToldToStop: `while [ ! -f "$FAKE_VM/told-to-stop" ] && ${THIS_TEST_RUNS}; do /bin/sleep 0.05; done`
}

type Tests = keyof typeof TESTS_IN_THE_VM

function vmToRunTestsIn() {
  const { onTheMac, vm, run, runs } = vmHoldingCopies({ freeGib: 20, oldestFirst: [MINE] })
  const macHalf = path.join(vm, 'mac-half-runs')
  const onlyMacHalf = path.join(vm, 'only-the-mac-half-runs')
  const runTests = async (tests: Tests, { stoppedByTheUser = false, hasAMacHalf = false } = {}) => {
    fs.writeFileSync(
      path.join(vm, 'tests'),
      `PATH=/usr/bin:/bin\necho started\n${TESTS_IN_THE_VM[tests]}\n`
    )
    const cwd = path.join(onTheMac, MINE)
    const seen = path.join(vm, 'seen.json')
    let printed = ''
    const said = await run(
      `(async () => {
  const { once } = await import('node:events')
  const fs = await import('node:fs')
  const guest = await vm.runInVm({
    stop, ip: '${VM_IP}', cwd: ${JSON.stringify(cwd)},
    playwrightArgs: [], tests: ['a.spec.ts › a'], repeatEach: 1, askedWorkers: null, env: {},
    withReport: false, stdio: ['ignore', 'pipe', 'inherit']
  })
  const testsHeld = () =>
    fs.readdirSync(${JSON.stringify(runs)})
      .map((id) => ${JSON.stringify(runs)} + '/' + id + '/copy')
      .filter((lease) => fs.existsSync(lease))
      .reduce((sum, lease) => sum + vm.testsHeldBy(JSON.parse(fs.readFileSync(lease, 'utf8'))), 0)
  const heldWhileTheyRan = testsHeld()
  fs.writeFileSync(guest.report, '{}')
  const closed = once(guest.child, 'close')
  const started = once(guest.child.stdout, 'data')
  if (${stoppedByTheUser}) {
    await started
    stop.asked = 'SIGINT'
    guest.child.kill('SIGINT')
    guest.stop()
  }
  const [exitCode] = await closed
  const heldOnceTheirSshEnded = testsHeld()
  const reportCanStillBeRead = fs.existsSync(guest.report)
  while (${hasAMacHalf} && fs.existsSync(${JSON.stringify(macHalf)})) {
    fs.writeFileSync(${JSON.stringify(onlyMacHalf)}, '')
    await new Promise((r) => setTimeout(r, 50))
  }
  guest.forget()
  fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({
    exitCode, heldWhileTheyRan, heldOnceTheirSshEnded, heldAfterTheRun: testsHeld(),
    reportCanStillBeRead, report: guest.report
  }))
})()`,
      (soFar) => (printed = soFar)
    )
    return { said, printed, ...JSON.parse(fs.readFileSync(seen, 'utf8')) }
  }
  const runTestsWhoseMacHalfGoesOnDuring = async (tests: Tests, during: () => Promise<void>) => {
    fs.writeFileSync(macHalf, '')
    const duringTheMacHalf = async () => {
      try {
        await vi.waitFor(() => expect(fs.existsSync(onlyMacHalf)).toBe(true), CHILD_DEADLINE_MS)
        await during()
      } finally {
        fs.rmSync(macHalf)
      }
    }
    await Promise.all([runTests(tests, { hasAMacHalf: true }), duringTheMacHalf()])
  }
  const gone = (name: string) => fs.rmSync(path.join(vm, name), { force: true })
  const linkIsBack = () => ['link-is-down', 'link-breaks-at-the-look'].forEach(gone)
  const testsAreGone = () => gone('tests-go-on')
  return { runs, runTests, runTestsWhoseMacHalfGoesOnDuring, linkIsBack, testsAreGone }
}

const runTests = (tests: Tests, how?: { stoppedByTheUser: boolean }) =>
  vmToRunTestsIn().runTests(tests, how)

const LOST_CONNECTION = /connection to \S+ was lost/

describe('a run whose tests go on in the test VM over ssh', () => {
  it('ends with an error that says the connection was lost, and gives its place back, once the VM is out of reach', async () => {
    const run = await runTests('loseTheLinkForGood')
    expect(run.said).toMatch(LOST_CONNECTION)
    expect(run.exitCode).toBeGreaterThan(0)
    expect(run).toMatchObject({ heldWhileTheyRan: 1, heldOnceTheirSshEnded: 0, heldAfterTheRun: 0 })
  })

  it('keeps its place when only its own connection broke and its tests still go on, and gives it back when none does', async () => {
    const goingOn = await runTests('goOnAfterTheirLinkBroke')
    expect(goingOn.said).toMatch(LOST_CONNECTION)
    expect(goingOn).toMatchObject({ heldOnceTheirSshEnded: 1, heldAfterTheRun: 1 })
    const ended = await runTests('endWithTheirLink')
    expect(ended.said).toMatch(LOST_CONNECTION)
    expect(ended).toMatchObject({
      heldWhileTheyRan: 1,
      heldOnceTheirSshEnded: 0,
      heldAfterTheRun: 0
    })
  })

  it('says nothing of a lost connection when the user stopped it, though ssh ends the same way', async () => {
    const run = await runTests('runUntilToldToStop', { stoppedByTheUser: true })
    expect(run.exitCode).toBe(EXIT_OF_SSH_WHOSE_LINK_BROKE)
    expect(run.said).toBe('')
    expect(run.heldAfterTheRun).toBe(0)
  })

  it('says nothing of a lost connection and gives its place back when the tests end by themselves', async () => {
    expect(await runTests('passAndEnd')).toMatchObject({
      said: '',
      exitCode: 0,
      heldWhileTheyRan: 1,
      heldOnceTheirSshEnded: 0,
      heldAfterTheRun: 0,
      reportCanStillBeRead: true
    })
  })

  it('gives its place back and keeps its report when the tests passed but the VM is out of reach right after, and the next run clears what they still write', async () => {
    const { runs, runTests, linkIsBack } = vmToRunTestsIn()
    const run = await runTests('passAndEndJustBeforeTheLinkBreaks')
    expect(run).toMatchObject({
      said: '',
      exitCode: 0,
      heldWhileTheyRan: 1,
      heldOnceTheirSshEnded: 0,
      heldAfterTheRun: 0,
      reportCanStillBeRead: true
    })
    fs.mkdirSync(path.dirname(run.report), { recursive: true })
    fs.writeFileSync(run.report, '{}')
    linkIsBack()
    expect((await runTests('passAndEnd')).exitCode).toBe(0)
    expect(fs.readdirSync(runs)).toEqual([])
  })

  it('has its tests counted and told to stop by another run when they outlive the connection, even while its Mac half goes on, and its folder cleared once they are gone', async () => {
    const vm = vmToRunTestsIn()
    await vm.runTestsWhoseMacHalfGoesOnDuring('goOnWhileTheLinkIsDown', async () => {
      const [cutOff] = fs.readdirSync(vm.runs)
      vm.linkIsBack()
      const another = await vm.runTests('passAndEnd')
      expect(another.printed).toContain(`other runs in it hold 1 (run ${cutOff}`)
      expect(another.printed).toContain(`told the tests run ${cutOff} left in ${VM_NAME} to stop`)
      expect(fs.readdirSync(vm.runs)).toEqual([cutOff])
    })
    vm.testsAreGone()
    expect((await vm.runTests('passAndEnd')).exitCode).toBe(0)
    expect(fs.readdirSync(vm.runs)).toEqual([])
  })

  it('has ssh give up on a VM that shows no sign of life for about a minute', () => {
    const settings = execFileSync('/usr/bin/ssh', ['-G', ...sshArgs(VM_IP, 'true')], {
      encoding: 'utf8'
    })
    const setting = (name: string) =>
      Number(settings.match(new RegExp(`^${name} (\\d+)$`, 'm'))?.[1])
    const givesUpAfterSeconds = setting('serveraliveinterval') * setting('serveralivecountmax')
    expect(givesUpAfterSeconds).toBeGreaterThan(0)
    expect(givesUpAfterSeconds).toBeLessThanOrEqual(ABOUT_A_MINUTE_S)
  })
})
