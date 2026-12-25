import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { isAlive } from '../worktree-deps-state.mjs'
import { exec, git } from './exec.mjs'

export const LOCK_KIND = { batch: 'batch', release: 'release' }

export async function localVerifyFolder({ cwd, run = exec }) {
  const common = await git(run, cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  return path.join(common, 'local-verify')
}

export async function mergeLockPath({ cwd, run = exec }) {
  return path.join(await localVerifyFolder({ cwd, run }), 'merge.lock')
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
}

function startedAfter(pid, since) {
  const r = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8' })
  const started = Date.parse(r.stdout ?? '')
  return Number.isFinite(started) && Number.isFinite(since) && started > since
}

function holderIn(text, now) {
  if (text === undefined) return null
  let holder
  try {
    holder = JSON.parse(text)
  } catch {
    return null
  }
  if (!(holder.pid > 0) || !isAlive(holder.pid)) return null
  if (startedAfter(holder.pid, Date.parse(holder.since))) return null
  if (holder.until && Date.parse(holder.until) <= now) return null
  return holder
}

export function lockHolder(file, now = Date.now()) {
  return holderIn(readText(file), now)
}

// ADR-0056
export function tryLock(file, { pid = process.pid, kind, until = null, now = Date.now() }) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const text = JSON.stringify({ pid, kind, until, since: new Date(now).toISOString() })
  const mine = `${file}.${pid}`
  fs.writeFileSync(mine, text)
  try {
    if (linked(mine, file)) return true
    const stale = readText(file)
    if (holderIn(stale, now)) return false
    const aside = `${file}.aside.${pid}.${process.hrtime.bigint()}`
    try {
      fs.renameSync(file, aside)
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
      return linked(mine, file)
    }
    try {
      if (readText(aside) === stale) return linked(mine, file)
      linked(aside, file)
      return false
    } finally {
      fs.rmSync(aside, { force: true })
    }
  } finally {
    fs.rmSync(mine, { force: true })
  }
}

function linked(from, to) {
  try {
    fs.linkSync(from, to)
    return true
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
    return false
  }
}

export function unlock(file, pid = process.pid) {
  const text = readText(file)
  if (text === undefined) return
  try {
    if (JSON.parse(text).pid !== pid) return
  } catch {
    return
  }
  fs.rmSync(file, { force: true })
}
