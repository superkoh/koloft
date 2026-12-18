import fs from 'node:fs'
import { spawn } from 'node:child_process'
import {
  FETCH_VENDOR,
  LOCK_HEARTBEAT_MS,
  REINSTALL,
  SETUP_STEPS,
  depsState,
  lockIsHeld,
  needsInstall,
  readLock,
  vendorBehind,
  worktreeOf
} from './worktree-deps-state.mjs'

function claim(lock) {
  const mine = `${lock}.${process.pid}`
  fs.writeFileSync(mine, String(process.pid))
  try {
    fs.linkSync(mine, lock)
    return true
  } catch {
    return false
  } finally {
    fs.rmSync(mine, { force: true })
  }
}

function removeLockIfStill(lock, text) {
  if (text !== undefined && readLock(lock)?.text === text) fs.rmSync(lock, { force: true })
}

function stillHeld(lock) {
  const now = new Date()
  fs.utimesSync(lock, now, now)
}

const exitCodeOf = (cmd, args, cwd, out) =>
  new Promise((resolve) =>
    spawn(cmd, args, { cwd, stdio: ['ignore', out, out] })
      .on('close', resolve)
      .on('error', () => resolve(1))
  )

const cwd = process.argv.includes('--here')
  ? process.cwd()
  : JSON.parse(fs.readFileSync(0, 'utf8')).cwd
const w = worktreeOf(cwd)
const deadLock = readLock(w.lock)?.text
const state = depsState(w)
const vendorOnly = vendorBehind(w, state)
if (!needsInstall(w, state) && !vendorOnly) process.exit(0)
const lock = vendorOnly ? w.vendorLock : w.lock
if (vendorOnly) {
  const vendorLock = readLock(lock)
  if (vendorLock && !lockIsHeld(vendorLock)) removeLockIfStill(lock, vendorLock.text)
}
if (state === 'failed') removeLockIfStill(lock, deadLock)
if (!claim(lock)) process.exit(0)
if (state === 'failed') fs.rmSync(w.nodeModules, { recursive: true, force: true })

const out = fs.openSync(w.log, 'w')
const heartbeat = setInterval(() => stillHeld(lock), LOCK_HEARTBEAT_MS)
let failedStep
for (const [cmd, args] of vendorOnly ? [FETCH_VENDOR] : SETUP_STEPS)
  if ((await exitCodeOf(cmd, args, w.root, out)) !== 0) {
    failedStep = [cmd, args]
    break
  }
clearInterval(heartbeat)
if (failedStep && vendorOnly)
  console.error(
    `Fetching vendor/ failed (log: ${w.log}); a dev build and the tests that run what Koloft ships fail until \`node scripts/fetch-vendor.cjs\` finishes here.`
  )
else if (failedStep) {
  fs.rmSync(w.nodeModules, { recursive: true, force: true })
  const said =
    `Installing this worktree's node_modules failed at \`${failedStep[0]} ${failedStep[1].join(' ')}\` (log: ${w.log}). ` +
    `node_modules was removed, so Node resolves packages from the parent checkout and a push is stopped until the next session start or \`${REINSTALL}\` installs it: fix it before building or testing here.`
  fs.writeFileSync(w.failed, said)
  console.error(said)
} else fs.rmSync(w.failed, { force: true })
fs.rmSync(lock, { force: true })
if (failedStep) process.exit(2)
