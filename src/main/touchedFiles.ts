import type { FileAccess, PreviewItem } from '@shared/types'
import { basename } from '@shared/preview'

export interface FileAcc {
  access: FileAccess
  added: number
  removed: number
  wroteAt: number
  onlyInHistory?: true
}

const MAX_FILES = 300

export function noteWrite(
  files: Map<string, FileAcc>,
  abs: string,
  added: number,
  removed: number,
  at: number,
  fromHistory = false
): void {
  const cur = files.get(abs)
  if (cur && cur.access === 'wrote') {
    cur.added += added
    cur.removed += removed
    cur.wroteAt = Math.max(cur.wroteAt, at)
    if (!fromHistory) delete cur.onlyInHistory
  } else {
    files.set(abs, {
      access: 'wrote',
      added,
      removed,
      wroteAt: at,
      ...(fromHistory && { onlyInHistory: true as const })
    })
  }
}

export function shellWrittenFiles(wrote: unknown): string[] {
  return Array.isArray(wrote) ? wrote.filter((f): f is string => typeof f === 'string') : []
}

export function noteRead(files: Map<string, FileAcc>, abs: string): void {
  if (!files.has(abs)) files.set(abs, { access: 'read', added: 0, removed: 0, wroteAt: 0 })
}

export function touchedItem(src: string, acc: FileAcc): PreviewItem {
  const item: PreviewItem = { src, label: basename(src), access: acc.access }
  if (acc.added) item.added = acc.added
  if (acc.removed) item.removed = acc.removed
  if (acc.access === 'wrote') item.wroteAt = acc.wroteAt
  if (acc.onlyInHistory) item.onlyInHistory = true
  return item
}

export function wroteEvent(
  touched: Map<string, FileAcc>,
  last: string | undefined,
  liveWrites: number
) {
  return {
    type: 'files-changed' as const,
    files: capTouched([...touched].map(([src, acc]) => touchedItem(src, acc))),
    lastTouched: last,
    lastWritten: last,
    liveWrites
  }
}

export function capTouched(all: PreviewItem[]): PreviewItem[] {
  return all.length <= MAX_FILES
    ? all
    : [
        ...all.filter((f) => f.access === 'wrote'),
        ...all.filter((f) => f.access !== 'wrote')
      ].slice(0, MAX_FILES)
}
