import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  BackendSessionInfo,
  BaseChoice,
  GitHead,
  GitNumstatMap,
  GitStatusMap
} from '@shared/types'

export interface GitChangeSet {
  git: GitStatusMap
  numstat: GitNumstatMap
  base: string | null | undefined
  head: GitHead | null
  rootMissing: boolean
  watchDead: boolean
  firstReadFailed: boolean
  reread: () => void
}

function sameMap<V>(
  a: Record<string, V>,
  b: Record<string, V>,
  eq: (x: V, y: V) => boolean
): boolean {
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  for (const k of keys) {
    if (!(k in b) || !eq(a[k], b[k])) return false
  }
  return true
}

export function useWatchlessRefresh(
  enabled: boolean,
  session: Pick<BackendSessionInfo, 'updatedAt' | 'liveWrites'> | null | undefined,
  throttleMs: number,
  refresh: () => void
): void {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const activityAt = session?.updatedAt
  const writes = session?.liveWrites
  useEffect(() => {
    if (!enabled || timer.current) return
    timer.current = setTimeout(() => {
      timer.current = null
      refresh()
    }, throttleMs)
  }, [enabled, activityAt, writes, throttleMs, refresh])
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current)
      timer.current = null
    },
    [enabled]
  )
}

export function useGitChangeSet(
  root: string | null,
  active: boolean,
  baseChoice: BaseChoice,
  refreshNonce: number
): GitChangeSet {
  const [git, setGit] = useState<GitStatusMap>({})
  const [numstat, setNumstat] = useState<GitNumstatMap>({})
  const [base, setBase] = useState<string | null | undefined>(undefined)
  const [head, setHead] = useState<GitHead | null>(null)
  const [rootMissing, setRootMissing] = useState(false)
  const [watchDead, setWatchDead] = useState(false)
  const [readFailed, setReadFailed] = useState(false)
  const [headLog, setHeadLog] = useState<{ root: string; path: string } | null>(null)
  const fetchNow = useRef<(() => void) | null>(null)
  const reread = useCallback(() => {
    setReadFailed(false)
    fetchNow.current?.()
  }, [])

  useEffect(() => {
    setGit({})
    setNumstat({})
    setBase(undefined)
    setHead(null)
    setRootMissing(false)
    setWatchDead(false)
    setReadFailed(false)
  }, [root])

  useEffect(() => {
    if (active) return
    setGit({})
    setNumstat({})
    setBase(undefined)
    setHead(null)
    setReadFailed(false)
  }, [active])

  useEffect(() => {
    if (!active || !root) return
    const dir = root
    let seq = 0
    let newestShown = 0
    const fetchGit = (): void => {
      const mine = ++seq
      window.api.fs
        .gitChanges(dir, baseChoice)
        .then((r) => {
          if (mine < newestShown) return
          newestShown = mine
          setBase(r.base)
          setHead((prev) => (sameHead(prev, r.head) ? prev : r.head))
          setGit((prev) => (sameMap(prev, r.status, (x, y) => x === y) ? prev : r.status))
          setNumstat((prev) =>
            sameMap(prev, r.numstat, (x, y) => x.added === y.added && x.removed === y.removed)
              ? prev
              : r.numstat
          )
          setRootMissing(r.missing)
          setReadFailed(false)
        })
        .catch(() => {
          if (mine === seq) setReadFailed(true)
        })
    }
    fetchGit()
    fetchNow.current = fetchGit
    let watching = true
    window.api.fs.watchDir(dir).then((live) => {
      if (watching) setWatchDead(!live)
    })
    const off = window.api.fs.onDirChange((changed) => {
      if (changed === dir) fetchGit()
    })
    return () => {
      newestShown = ++seq
      fetchNow.current = null
      watching = false
      off()
      window.api.fs.unwatchDir(dir)
    }
  }, [active, root, baseChoice, refreshNonce])

  const headLogOfRoot = headLog && headLog.root === root ? headLog.path : null

  // PLATFORM§30
  useEffect(() => {
    if (!active || !root || headLogOfRoot) return
    let live = true
    window.api.fs.gitHeadLog(root).then(
      (path) => {
        if (live && path) setHeadLog({ root, path })
      },
      () => {}
    )
    return () => {
      live = false
    }
  }, [active, root, headLogOfRoot, base, refreshNonce])

  useEffect(() => {
    if (!active || !headLogOfRoot) return
    window.api.fs.watchFile(headLogOfRoot)
    const off = window.api.fs.onFileChange((p) => {
      if (p === headLogOfRoot) fetchNow.current?.()
    })
    return () => {
      off()
      window.api.fs.unwatchFile(headLogOfRoot)
    }
  }, [active, headLogOfRoot])

  const firstReadFailed = readFailed && base === undefined
  return { git, numstat, base, head, rootMissing, watchDead, firstReadFailed, reread }
}

export const branchOf = (head: GitHead | null): string | null =>
  head && 'branch' in head ? head.branch : null

function sameHead(a: GitHead | null, b: GitHead | null): boolean {
  return a === b || (!!a && !!b && branchOf(a) === branchOf(b))
}
