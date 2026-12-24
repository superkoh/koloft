import fs from 'node:fs'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { syncBuiltinESMExports } from 'node:module'
import './noRealAgentDownload'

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
  changedAtMs: number
}

type Picture = Map<string, Entry>
type WatchEvent = ['rename' | 'change', string]

function entryOf(st: fs.Stats): Entry {
  const isDir = st.isDirectory()
  return {
    ino: st.ino,
    isDir,
    stamp: isDir ? '' : `${st.size}:${st.mtimeMs}:${st.ctimeMs}`,
    changedAtMs: st.ctimeMs
  }
}

function lookAtOrThrow(target: string, recursive: boolean): Picture {
  const top = statSync(target)
  const seen: Picture = new Map()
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

function lookAt(target: string, recursive: boolean): Picture | null {
  try {
    return lookAtOrThrow(target, recursive)
  } catch {
    return null
  }
}

function foldersMoved(from: Picture, to: Picture): Map<string, string> {
  const goneByIno = new Map<number, string>()
  for (const [name, entry] of from) if (entry.isDir && !to.has(name)) goneByIno.set(entry.ino, name)
  const moved = new Map<string, string>()
  for (const [name, entry] of to) {
    const oldName = entry.isDir && !from.has(name) ? goneByIno.get(entry.ino) : undefined
    if (oldName !== undefined) moved.set(name, oldName)
  }
  return moved
}

function cameAlongWithItsFolder(
  name: string,
  entry: Entry,
  moved: Map<string, string>,
  otherSide: Picture
): boolean {
  for (let up = path.dirname(name); up !== '.'; up = path.dirname(up)) {
    const otherName = moved.get(up)
    if (otherName === undefined) continue
    const there = otherSide.get(path.join(otherName, path.relative(up, name)))
    return there !== undefined && there.ino === entry.ino && there.stamp === entry.stamp
  }
  return false
}

function namesThatChanged(before: Picture, now: Picture): WatchEvent[] {
  const movedIn = foldersMoved(before, now)
  const movedOut = new Map([...movedIn].map(([to, from]) => [from, to]))
  const madeOrChanged: Array<[number, WatchEvent]> = []
  for (const [name, entry] of now) {
    const was = before.get(name)
    if (!was || was.ino !== entry.ino) {
      if (!cameAlongWithItsFolder(name, entry, movedIn, before))
        madeOrChanged.push([entry.changedAtMs, ['rename', name]])
    } else if (was.stamp !== entry.stamp) madeOrChanged.push([entry.changedAtMs, ['change', name]])
  }
  const inWriteOrder = madeOrChanged.sort((a, b) => a[0] - b[0]).map(([, event]) => event)
  const gone: WatchEvent[] = []
  for (const [name, entry] of before)
    if (!now.has(name) && !cameAlongWithItsFolder(name, entry, movedOut, now))
      gone.push(['rename', name])
  return [...inWriteOrder, ...gone]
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
  let before: Picture
  try {
    before = lookAtOrThrow(watched, recursive)
  } catch (err) {
    throw Object.assign(err as Error, { syscall: 'watch' })
  }
  const watcher = new EventEmitter() as fs.FSWatcher
  if (listener) watcher.on('change', listener)
  let closed = false
  const handOver = (event: WatchEvent): void =>
    process.nextTick(() => {
      if (!closed) watcher.emit('change', ...event)
    })
  const looking = startLooking(() => {
    const now = lookAt(watched, recursive)
    if (!now) {
      stopLooking(looking)
      for (const name of before.keys()) handOver(['rename', name])
      return
    }
    const events = namesThatChanged(before, now)
    before = now
    events.forEach(handOver)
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

// PLATFORM§40
fs.watch = pollingWatch as typeof fs.watch
syncBuiltinESMExports()
