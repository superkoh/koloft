import fs from 'fs'
import path from 'path'

const MID_WRITE_PARSE_RETRIES = 3
const MID_WRITE_RETRY_MS = 60
export function readJsonDrop(
  full: string,
  attempt: number,
  handle: (obj: unknown) => void
): Promise<void> {
  return new Promise((done) => {
    fs.readFile(full, 'utf8', (err, data) => {
      if (err) return done()
      let obj: unknown
      try {
        obj = JSON.parse(data)
      } catch {
        if (attempt < MID_WRITE_PARSE_RETRIES) {
          setTimeout(
            () => void readJsonDrop(full, attempt + 1, handle).then(done),
            MID_WRITE_RETRY_MS
          )
        } else done()
        return
      }
      try {
        handle(obj)
      } finally {
        done()
      }
    })
  })
}

export function readJson(file: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

export function writeWholeBeforeVisible(dest: string, text: string): void {
  const tmp = `${dest}.tmp`
  fs.writeFileSync(tmp, text)
  fs.renameSync(tmp, dest)
}

// PLATFORM§108
const A_PATH_UNDER_THIS_FOLLOWS_NO_LINK = '/.nofollow'

// PLATFORM§108
export function dropFolderReachedThroughNoLink(dir: string): string {
  const parent = A_PATH_UNDER_THIS_FOLLOWS_NO_LINK + fs.realpathSync(path.dirname(dir))
  const thisMacKnowsSuchPaths = fs.existsSync(parent)
  return thisMacKnowsSuchPaths ? path.join(parent, path.basename(dir)) : dir
}

// PLATFORM§108
function pathWhoseChangesAreTold(dir: string): string {
  return dir.startsWith(`${A_PATH_UNDER_THIS_FOLLOWS_NO_LINK}/`)
    ? dir.slice(A_PATH_UNDER_THIS_FOLLOWS_NO_LINK.length)
    : dir
}

export type DropHandlerFor = (name: string) => ((obj: unknown, full: string) => void) | null

export type InWriteOrder = (name: string) => boolean

const noDropInWriteOrder: InWriteOrder = () => false

function readNamedDrop(dir: string, name: string, handlerFor: DropHandlerFor): Promise<void> {
  if (!name.endsWith('.json')) return Promise.resolve()
  const handle = handlerFor(name)
  if (!handle) return Promise.resolve()
  const full = path.join(dir, name)
  return readJsonDrop(full, 0, (obj) => handle(obj, full))
}

async function readInWriteOrder(
  dir: string,
  handlerFor: DropHandlerFor,
  inWriteOrder: InWriteOrder
): Promise<void> {
  const names = await fs.promises.readdir(dir)
  const written = await Promise.all(
    names.filter(isWriteOrdered(inWriteOrder)).map((name) =>
      fs.promises.stat(path.join(dir, name)).then(
        (st) => ({ name, at: st.mtimeMs }),
        () => null
      )
    )
  )
  const found = written.filter((w): w is { name: string; at: number } => w !== null)
  // PLATFORM§28
  for (const { name } of found.sort((a, b) => a.at - b.at))
    await readNamedDrop(dir, name, handlerFor)
}

function isWriteOrdered(inWriteOrder: InWriteOrder): (name: string) => boolean {
  return (name) => name.endsWith('.json') && inWriteOrder(name)
}

function onePassAtATime(
  dir: string,
  handlerFor: DropHandlerFor,
  inWriteOrder: InWriteOrder
): () => void {
  const eachOnce = oncePerName(handlerFor)
  let passes = Promise.resolve()
  let nextPassWaiting = false
  return () => {
    if (nextPassWaiting) return
    nextPassWaiting = true
    passes = passes
      .then(() => {
        nextPassWaiting = false
        return readInWriteOrder(dir, eachOnce, inWriteOrder)
      })
      .catch(() => {})
  }
}

function sweepJsonDrops(
  dir: string,
  sweepFor: DropHandlerFor,
  inWriteOrder: InWriteOrder,
  passInWriteOrder: () => void
): void {
  fs.readdir(dir, (err, names) => {
    if (err) return
    const ordered = isWriteOrdered(inWriteOrder)
    for (const name of names) if (!ordered(name)) void readNamedDrop(dir, name, sweepFor)
    if (names.some(ordered)) passInWriteOrder()
  })
}

function watchWith(
  dir: string,
  handlerFor: DropHandlerFor,
  inWriteOrder: InWriteOrder,
  passInWriteOrder: () => void
): fs.FSWatcher | null {
  try {
    return fs.watch(pathWhoseChangesAreTold(dir), (_event, filename) => {
      if (!filename) return
      const name = filename.toString()
      if (!name.endsWith('.json')) return
      // PLATFORM§28
      if (inWriteOrder(name)) passInWriteOrder()
      else void readNamedDrop(dir, name, handlerFor)
    })
  } catch {
    return null
  }
}

export function watchJsonDrops(dir: string, handlerFor: DropHandlerFor): fs.FSWatcher | null {
  return watchWith(dir, handlerFor, noDropInWriteOrder, () => {})
}

// PLATFORM§28
const SWEEP_FOR_A_LOST_DROP_MS = 1000

export function watchAndSweepJsonDrops(
  dir: string,
  handlerFor: DropHandlerFor,
  sweepFor: DropHandlerFor = handlerFor,
  inWriteOrder: InWriteOrder = noDropInWriteOrder
): fs.FSWatcher | null {
  const passInWriteOrder = onePassAtATime(dir, handlerFor, inWriteOrder)
  const watcher = watchWith(dir, handlerFor, inWriteOrder, passInWriteOrder)
  if (watcher) {
    passInWriteOrder()
    const sweep = setInterval(
      () => sweepJsonDrops(dir, sweepFor, inWriteOrder, passInWriteOrder),
      SWEEP_FOR_A_LOST_DROP_MS
    ).unref()
    watcher.on('close', () => clearInterval(sweep))
  }
  return watcher
}

export function oncePerName(handlerFor: DropHandlerFor): DropHandlerFor {
  const handled = new Set<string>()
  return (name) => {
    if (handled.has(name)) return null
    const handle = handlerFor(name)
    return (
      handle &&
      ((obj, full): void => {
        if (handled.has(name)) return
        handled.add(name)
        handle(obj, full)
      })
    )
  }
}
