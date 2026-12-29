import type { InboxRepository } from '../../shared/inboxRepositories'

const SERVER_OWNER_NAME = /^[^/\s]+\/[\w.-]+\/[\w.-]+$/

const NEWS_FROM_BEFORE_THE_UPDATE_RINGS_FOR_MS = 86_400_000

const lower = (name: string): string => name.toLowerCase()

export interface WorkspaceRepository extends InboxRepository {
  workspaces: string[]
  since: number
  isOn: boolean
}

export interface SavedRepositories {
  workspaces: Record<string, { repo: string; since: number }>
  calledNow: Record<string, string>
}

export interface WorkspaceRepositoriesDeps {
  pinnedPaths(): string[]
  repoOf(workspace: string): Promise<string | null | undefined>
  off(): string[]
  load(): Partial<SavedRepositories>
  save(repositories: SavedRepositories): void
  changed(repositories: InboxRepository[]): void
}

export interface WorkspaceRepositories {
  askAll(): Promise<void>
  askNewOnes(): Promise<void>
  inWorkspaces(): string
  namesOn(server: string): string[]
  areNowCalled(names: ReadonlyMap<string, string>): void
  list(): WorkspaceRepository[]
  shown(): InboxRepository[]
}

export function workspaceRepositories(d: WorkspaceRepositoriesDeps): WorkspaceRepositories {
  const saved = d.load()
  const joined = new Map(Object.entries(saved.workspaces ?? {}))
  const calledNow = new Map(Object.entries(saved.calledNow ?? {}))
  const hasAnswered = new Set<string>()
  let isFirstAskEver = !saved.workspaces
  let kept = ''

  const nameNow = (name: string): string => calledNow.get(lower(name)) ?? name
  const isSameRepository = (a: string, b: string): boolean =>
    lower(nameNow(a)) === lower(nameNow(b))
  const everyName = (): string[] => [
    ...new Set([...[...joined.values()].map(({ repo }) => repo), ...d.off()].map(lower))
  ]

  const list = (): WorkspaceRepository[] => {
    const byName = new Map<string, WorkspaceRepository>()
    for (const workspace of d.pinnedPaths()) {
      const its = joined.get(workspace)
      if (!its) continue
      const name = nameNow(its.repo)
      const known = byName.get(lower(name))
      byName.set(lower(name), {
        name,
        names: [...new Set([...(known?.names ?? []), lower(its.repo)])],
        workspaces: [...(known?.workspaces ?? []), workspace],
        since: Math.min(known?.since ?? Infinity, its.since),
        isOn: true
      })
    }
    for (const off of d.off()) {
      const its = byName.get(lower(nameNow(off)))
      if (!its) continue
      its.isOn = false
      its.names = [...new Set([...its.names, lower(off)])]
    }
    return [...byName.values()]
  }

  const shown = (): InboxRepository[] => list().map(({ name, names }) => ({ name, names }))

  const keep = (): void => {
    const names = new Set(everyName())
    for (const name of calledNow.keys()) if (!names.has(name)) calledNow.delete(name)
    const toSave = {
      workspaces: Object.fromEntries(joined),
      calledNow: Object.fromEntries(calledNow)
    }
    const now = JSON.stringify([toSave, shown()])
    if (now === kept) return
    kept = now
    d.save(toSave)
    d.changed(shown())
  }

  const joins = (workspace: string, repo: string): void => {
    const its = joined.get(workspace)
    if (its?.repo === repo) return
    const joinedAt = isFirstAskEver
      ? Date.now() - NEWS_FROM_BEFORE_THE_UPDATE_RINGS_FOR_MS
      : Date.now()
    const since = its && isSameRepository(its.repo, repo) ? its.since : joinedAt
    joined.set(workspace, { repo, since })
  }

  const ask = async (workspaces: string[]): Promise<void> => {
    await Promise.all(
      workspaces.map(async (workspace) => {
        const repo = await d.repoOf(workspace)
        if (repo === undefined) return
        hasAnswered.add(workspace)
        if (repo === null || !SERVER_OWNER_NAME.test(repo)) joined.delete(workspace)
        else joins(workspace, repo)
      })
    )
    isFirstAskEver = false
    const pinned = new Set(d.pinnedPaths())
    for (const workspace of joined.keys()) if (!pinned.has(workspace)) joined.delete(workspace)
    for (const workspace of hasAnswered) if (!pinned.has(workspace)) hasAnswered.delete(workspace)
    keep()
  }

  return {
    askAll: () => ask(d.pinnedPaths()),
    askNewOnes: () => ask(d.pinnedPaths().filter((workspace) => !hasAnswered.has(workspace))),
    inWorkspaces: () =>
      JSON.stringify([...joined].map(([workspace, { repo }]) => [workspace, repo])),
    namesOn: (server) => everyName().filter((name) => name.startsWith(`${server}/`)),
    areNowCalled: (names) => {
      for (const [name, now] of names) calledNow.set(name, now)
      keep()
    },
    list,
    shown
  }
}
