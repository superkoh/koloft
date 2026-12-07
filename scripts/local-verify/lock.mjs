import fs from 'node:fs'
import path from 'node:path'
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

function holderIn(text, now) {
  if (text === undefined) return null
  let holder
  try {
    holder = JSON.parse(text)
  } catch {
    return null
  }
  if (!(holder.pid > 0) || !isAlive(holder.pid)) return null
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
    if (holderIn(readText(file), now)) return false
    const takeover = `${file}.takeover`
    if (!holderIn(readText(takeover), -Infinity)) fs.rmSync(takeover, { force: true })
    if (!linked(mine, takeover)) return false
    try {
      if (holderIn(readText(file), now)) return false
      fs.rmSync(file, { force: true })
      return linked(mine, file)
    } finally {
      fs.rmSync(takeover, { force: true })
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
