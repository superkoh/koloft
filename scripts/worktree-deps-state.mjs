import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'

export const REINSTALL = 'node scripts/worktree-deps.mjs --here'
export const LOCK_HEARTBEAT_MS = 60_000
export const FETCH_VENDOR = ['node', ['scripts/fetch-vendor.cjs']]
export const SETUP_STEPS = [
  ['npm', ['ci']],
  ['npm', ['run', 'rebuild']],
  ['node', ['node_modules/electron/install.js']],
  FETCH_VENDOR
]
const SILENT_LOCK_IS_DEAD_MS = 5 * LOCK_HEARTBEAT_MS
const NPM_HIDDEN_LOCKFILE = path.join('node_modules', '.package-lock.json')

export function worktreeOf(cwd) {
  const [root = '', gitDir = '', commonDir = ''] =
    spawnSync(
      'git',
      [
        '-C',
        cwd,
        'rev-parse',
        '--path-format=absolute',
        '--show-toplevel',
        '--git-dir',
        '--git-common-dir'
      ],
      { encoding: 'utf8' }
    )
      .stdout?.trim()
      .split('\n') ?? []
  return {
    root,
    mainRoot: commonDir && path.dirname(commonDir),
    linked: root !== '' && gitDir !== commonDir,
    nodeModules: path.join(root, 'node_modules'),
    lock: path.join(gitDir, 'worktree-deps.lock'),
    vendorLock: path.join(gitDir, 'vendor-fetch.lock'),
    failed: path.join(gitDir, 'worktree-deps.failed'),
    log: path.join(gitDir, 'worktree-deps.log')
  }
}

export function isAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e.code === 'EPERM'
  }
}

export function readLock(file) {
  try {
    return { text: fs.readFileSync(file, 'utf8'), mtimeMs: fs.statSync(file).mtimeMs }
  } catch {
    return undefined
  }
}

export function lockIsHeld(lock) {
  const pid = Number(lock.text)
  return Date.now() - lock.mtimeMs < SILENT_LOCK_IS_DEAD_MS && pid > 0 && isAlive(pid)
}

export function depsState(w) {
  if (!w.linked) return 'ready'
  const lock = readLock(w.lock)
  if (lock) return lockIsHeld(lock) ? 'installing' : 'failed'
  return fs.existsSync(w.failed) ? 'failed' : 'ready'
}

// ADR-0056
export function nodeModulesMatchLock(dir) {
  let wanted
  let installed
  try {
    wanted = JSON.parse(fs.readFileSync(path.join(dir, 'package-lock.json'), 'utf8')).packages
    installed = JSON.parse(fs.readFileSync(path.join(dir, NPM_HIDDEN_LOCKFILE), 'utf8')).packages
  } catch {
    return false
  }
  if (!wanted || !installed) return false
  const same = (key) =>
    key in wanted &&
    key in installed &&
    installed[key].version === wanted[key].version &&
    installed[key].resolved === wanted[key].resolved
  return (
    Object.entries(wanted).every(([key, p]) => key === '' || p.optional || same(key)) &&
    Object.keys(installed).every(same)
  )
}

export const needsInstall = (w, state = depsState(w)) =>
  w.linked && state !== 'installing' && (state === 'failed' || !fs.existsSync(w.nodeModules))

export const vendorBehind = (w, state = depsState(w)) =>
  !needsInstall(w, state) &&
  state === 'ready' &&
  createRequire(import.meta.url)('./fetch-vendor.cjs').outOfDate().length > 0

export function failureNote(w) {
  const said = fs.existsSync(w.failed)
    ? fs.readFileSync(w.failed, 'utf8').trim()
    : `Installing this worktree's node_modules stopped before it finished (log: ${w.log}).`
  return `${said} Run \`${REINSTALL}\` in this worktree (it installs node_modules from scratch), then try again.`
}
