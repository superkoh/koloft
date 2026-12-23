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
const remoteCmd = argv[argv.length - 1] || ''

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

if (remoteCmd.includes('tar xmf -')) {
  done(runSh(remoteCmd, 'inherit'))
}

if (argv.includes('-tt')) {
  const m = /tabs\/([^"/]+)\.sh"?\s+(\w+)/.exec(remoteCmd)
  if (!m) done(2)
  const script = path.join(cfg.machine, '.koloft', 'tabs', `${m[1]}.sh`)
  const r = cp.spawnSync('sh', [script, m[2]], {
    stdio: 'inherit',
    cwd: cfg.machine,
    env: machineEnvWithFakeBinsFirst({
      KOLOFT_FAKE_CLAUDE_LOG: cfg.claudeCalls,
      KOLOFT_SCRATCHPAD_BASE: cfg.scratchpadBase
    })
  })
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

const fileLookupsHeld = path.join(STATE, 'file-lookups-held')
function heldLookup() {
  let heldText
  try {
    heldText = fs.readFileSync(fileLookupsHeld, 'utf8')
  } catch {
    return false
  }
  const script = scriptSentAsBase64()
  return script.includes('test -f "$1"') && script.includes(heldText)
}

if (heldLookup()) {
  const nap = new Int32Array(new SharedArrayBuffer(4))
  while (fs.existsSync(fileLookupsHeld)) Atomics.wait(nap, 0, 0, 50)
}
done(runSh(remoteCmd, argv.includes('-n') ? 'ignore' : 'inherit'))
