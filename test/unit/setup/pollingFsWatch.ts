import fs from 'node:fs'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { syncBuiltinESMExports } from 'node:module'

const LOOKS_AGAIN_EVERY_MS = 20

const statSync = fs.statSync
const lstatSync = fs.lstatSync
const readdirSync = fs.readdirSync
const startLooking = setInterval
const stopLooking = clearInterval

interface Entry {
  ino: number
  isDir: boolean
  stamp: string
}

function entryOf(st: fs.Stats): Entry {
  const isDir = st.isDirectory()
  return { ino: st.ino, isDir, stamp: isDir ? '' : `${st.size}:${st.mtimeMs}:${st.ctimeMs}` }
}

function lookAt(target: string, recursive: boolean): Map<string, Entry> | null {
  let top: fs.Stats
  try {
    top = statSync(target)
  } catch {
    return null
  }
  const seen = new Map<string, Entry>()
  if (!top.isDirectory()) {
    seen.set(path.basename(target), entryOf(top))
    return seen
  }
  const walk = (dir: string, rel: string): void => {
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch {
      return
    }
    for (const name of names) {
      const full = path.join(dir, name)
      const relName = rel ? path.join(rel, name) : name
      let st: fs.Stats
      try {
        st = lstatSync(full)
      } catch {
        continue
      }
      const entry = entryOf(st)
      seen.set(relName, entry)
      if (entry.isDir && recursive) walk(full, relName)
    }
  }
  walk(target, '')
  return seen
}

function insideOneOf(name: string, folders: Set<string>): boolean {
  for (let up = path.dirname(name); up !== '.'; up = path.dirname(up))
    if (folders.has(up)) return true
  return false
}

function foldersMovedFrom(from: Map<string, Entry>, to: Map<string, Entry>): Set<string> {
  const foldersThere = new Set([...to.values()].filter((e) => e.isDir).map((e) => e.ino))
  const moved = new Set<string>()
  for (const [name, entry] of from)
    if (!to.has(name) && entry.isDir && foldersThere.has(entry.ino)) moved.add(name)
  return moved
}

function namesThatChanged(
  before: Map<string, Entry>,
  now: Map<string, Entry>
): Array<['rename' | 'change', string]> {
  const movedIn = foldersMovedFrom(now, before)
  const movedOut = foldersMovedFrom(before, now)
  const events: Array<['rename' | 'change', string]> = []
  for (const [name, entry] of now) {
    const was = before.get(name)
    if (!was || was.ino !== entry.ino) {
      if (!insideOneOf(name, movedIn)) events.push(['rename', name])
    } else if (was.stamp !== entry.stamp) events.push(['change', name])
  }
  for (const name of before.keys())
    if (!now.has(name) && !insideOneOf(name, movedOut)) events.push(['rename', name])
  return events
}

type WatchListener = (event: 'rename' | 'change', filename: string) => void

function pollingWatch(
  target: fs.PathLike,
  optionsOrListener?: fs.WatchOptions | BufferEncoding | WatchListener | null,
  maybeListener?: WatchListener
): fs.FSWatcher {
  const options =
    typeof optionsOrListener === 'object' && optionsOrListener ? optionsOrListener : {}
  const listener = typeof optionsOrListener === 'function' ? optionsOrListener : maybeListener
  const watched = target.toString()
  const recursive = options.recursive === true
  let before = lookAt(watched, recursive)
  if (!before)
    throw Object.assign(new Error(`ENOENT: no such file or directory, watch '${watched}'`), {
      code: 'ENOENT',
      errno: -2,
      syscall: 'watch',
      path: watched
    })
  const watcher = new EventEmitter() as fs.FSWatcher
  if (listener) watcher.on('change', listener)
  let closed = false
  const looking = startLooking(() => {
    const now = lookAt(watched, recursive)
    if (!now || !before) return
    const events = namesThatChanged(before, now)
    before = now
    for (const [event, name] of events) {
      if (closed) return
      watcher.emit('change', event, name)
    }
  }, LOOKS_AGAIN_EVERY_MS)
  if (options.persistent === false) looking.unref()
  watcher.close = () => {
    if (closed) return
    closed = true
    stopLooking(looking)
    process.nextTick(() => watcher.emit('close'))
  }
  watcher.ref = () => (looking.ref(), watcher)
  watcher.unref = () => (looking.unref(), watcher)
  return watcher
}

fs.watch = pollingWatch as typeof fs.watch
syncBuiltinESMExports()
