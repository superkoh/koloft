#!/usr/bin/env node
const fs = require('fs')
const path = require('path')
const cp = require('child_process')

const SSH_UNREACHABLE_EXIT = 255
const UBUNTU_USER_PRIVATE_GROUP_UMASK = 0o002

process.umask(UBUNTU_USER_PRIVATE_GROUP_UMASK)

const STATE = process.env.KOLOFT_FAKE_SSH_STATE || path.join(process.env.HOME, 'fake-ssh')
const cfg = JSON.parse(fs.readFileSync(path.join(STATE, 'config.json'), 'utf8'))
const argv = process.argv.slice(2)
// PLATFORM§33
const COMMAND_IS_THE_FIRST_LINE_OF_THE_INPUT = /\bread -r (\w+) && eval "\$\1"/
if (COMMAND_IS_THE_FIRST_LINE_OF_THE_INPUT.test(argv[argv.length - 1]))
  argv[argv.length - 1] = firstLineOfTheInputLeavingTheRest()
const remoteCmd = argv[argv.length - 1] || ''

function firstLineOfTheInputLeavingTheRest() {
  const line = []
  const byte = Buffer.alloc(1)
  while (fs.readSync(0, byte) === 1 && byte[0] !== 0x0a) line.push(byte[0])
  return Buffer.from(line).toString('utf8')
}

function log(rec) {
  try {
    fs.appendFileSync(cfg.log, JSON.stringify({ ...rec, ts: Date.now() }) + '\n')
  } catch {}
}

log({ argv, phase: 'start', cols: process.stdout.columns ?? null })

function done(code) {
  log({ argv, phase: 'end', exit: code })
  process.exit(code)
}

function machineEnvWithFakeBinsFirst(extra) {
  return {
    ...process.env,
    HOME: cfg.machine,
    PWD: cfg.machine,
    PATH: `${cfg.bin}:${cfg.nodeDir}:/usr/bin:/bin:/usr/sbin:/sbin`,
    ...extra
  }
}

function runSh(cmd, stdin, extraEnv) {
  const r = cp.spawnSync('sh', ['-c', cmd], {
    stdio: [stdin, 'inherit', 'inherit'],
    env: machineEnvWithFakeBinsFirst(extraEnv),
    cwd: cfg.machine
  })
  return r.status == null ? 1 : r.status
}

function nap(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

// PLATFORM§33
if (fs.existsSync(path.join(STATE, 'connecting-hangs'))) {
  log({ argv, phase: 'held' })
  const givesUpAfter = argv.map((a) => /^ConnectTimeout=(\d+)$/.exec(a)).find(Boolean)
  nap(givesUpAfter ? Number(givesUpAfter[1]) * 1000 : Infinity)
  process.stderr.write('Connection timed out during banner exchange\n')
  done(SSH_UNREACHABLE_EXIT)
}

const callsHeld = path.join(STATE, 'calls-held')
function thisCallIsHeld() {
  let held
  try {
    held = JSON.parse(fs.readFileSync(callsHeld, 'utf8'))
  } catch {
    return false
  }
  const sent = `${remoteCmd}\n${scriptSentAsBase64()}`
  const isHeld = held.some((texts) => texts.every((text) => sent.includes(text)))
  if (isHeld) log({ argv, phase: 'held' })
  return isHeld
}

// PLATFORM§33
const wantsAPassword = path.join(STATE, 'wants-a-password')
if (fs.existsSync(wantsAPassword)) {
  const thePersonTypes = fs.readFileSync(wantsAPassword, 'utf8')
  if (argv.includes('BatchMode=yes') || thePersonTypes !== 'the right one') {
    process.stderr.write('dev@devbox: Permission denied (publickey,password).\n')
    done(SSH_UNREACHABLE_EXIT)
  }
  fs.rmSync(wantsAPassword)
}

if (remoteCmd.includes('tar xmf -')) {
  done(runSh(remoteCmd, 'inherit'))
}

const RUNS_ON_THERE_THOUGH_ITS_LINE_IS_GONE =
  'while [ -e "$1" ]; do sleep 0.05; done; sh "$2" "$3"; echo $? > "$4"'

if (argv.includes('-tt')) {
  const m = /tabs\/([^"/]+)\.sh"?\s+(\w+)/.exec(remoteCmd)
  if (!m) done(2)
  const script = path.join(cfg.machine, '.koloft', 'tabs', `${m[1]}.sh`)
  const onTheMachine = {
    cwd: cfg.machine,
    env: machineEnvWithFakeBinsFirst({
      KOLOFT_FAKE_CLAUDE_LOG: cfg.claudeCalls,
      KOLOFT_SCRATCHPAD_BASE: cfg.scratchpadBase
    })
  }
  if (thisCallIsHeld()) {
    const over = path.join(STATE, 'held-tab-script-over')
    const args = [
      '-c',
      RUNS_ON_THERE_THOUGH_ITS_LINE_IS_GONE,
      'held',
      callsHeld,
      script,
      m[2],
      over
    ]
    cp.spawn('sh', args, { ...onTheMachine, stdio: 'ignore', detached: true }).on('close', () =>
      done(Number(fs.readFileSync(over, 'utf8')))
    )
    return
  }
  const r = cp.spawnSync('sh', [script, m[2]], { ...onTheMachine, stdio: 'inherit' })
  const linkDrop = path.join(STATE, 'tab-link-drop')
  if (fs.existsSync(linkDrop)) {
    fs.rmSync(linkDrop, { force: true })
    done(SSH_UNREACHABLE_EXIT)
  }
  done(r.status == null ? 1 : r.status)
}

if (argv.includes('-t')) {
  done(runSh(remoteCmd, 'inherit'))
}

if (remoteCmd.includes('test -d "$HOME/.koloft/m-')) {
  done(runSh(remoteCmd, 'ignore'))
}

// PLATFORM§33
if (fs.existsSync(path.join(STATE, 'hb-fail'))) done(SSH_UNREACHABLE_EXIT)
// CC§13
if (argv.includes('-W')) {
  const socket = require('net').connect(argv[argv.indexOf('-W') + 1])
  socket.on('error', (e) => {
    process.stderr.write(`Stdio forwarding request failed: ${e.message}\n`)
    done(SSH_UNREACHABLE_EXIT)
  })
  socket.on('close', () => done(0))
  socket.resume()
  process.stdin.pipe(socket)
  return
}
// PLATFORM§33
if (argv.includes('-O')) {
  const control = argv[argv.indexOf('-O') + 1]
  if (control === 'check') process.stderr.write(`Master running (pid=${process.ppid})\n`)
  if (control === 'forward')
    process.stdout.write(`${/:(\d+)$/.exec(argv[argv.indexOf('-R') + 1])[1]}\n`)
  done(0)
}

function scriptSentAsBase64() {
  const encoded = / ([A-Za-z0-9+/=]+)$/.exec(remoteCmd)
  return encoded ? Buffer.from(encoded[1], 'base64').toString('utf8') : remoteCmd
}

function linkBreaksOnThisCall() {
  let cut
  try {
    cut = JSON.parse(fs.readFileSync(path.join(STATE, 'link-breaks'), 'utf8'))
  } catch {
    return false
  }
  if (!scriptSentAsBase64().includes(cut.onCallsNaming)) return false
  const counted = path.join(STATE, 'link-breaks-counted')
  fs.appendFileSync(counted, '.')
  const n = fs.statSync(counted).size
  return n >= cut.from && n < cut.from + cut.long
}
if (linkBreaksOnThisCall()) {
  process.stderr.write('ssh: connect to host devbox port 22: Connection refused\n')
  done(SSH_UNREACHABLE_EXIT)
}

if (thisCallIsHeld()) {
  while (fs.existsSync(callsHeld)) nap(50)
}

const slowCalls = path.join(STATE, 'slow-calls')
if (fs.existsSync(slowCalls)) {
  const { onCallsNaming, takeMs } = JSON.parse(fs.readFileSync(slowCalls, 'utf8'))
  if (scriptSentAsBase64().includes(onCallsNaming)) nap(takeMs)
}
done(runSh(remoteCmd, argv.includes('-n') ? 'ignore' : 'inherit'))
