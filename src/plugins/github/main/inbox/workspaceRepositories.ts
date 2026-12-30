import { THE_FOLDER_ITSELF, type RepositoryInFolder } from '@core/repositoryInFolder'
import { parseRemoteKey } from '@shared/remoteKey'
import { workspacePlace } from '@shared/workspaceName'
import type {
  CloneThatCannotBeTold,
  InboxRepository,
  RepositoriesOfWorkspaces
} from '../../shared/inboxRepositories'

const SERVER_OWNER_NAME = /^[^/\s]+\/[\w.-]+\/[\w.-]+$/

const NEWS_FROM_BEFORE_THE_UPDATE_RINGS_FOR_MS = 86_400_000

const lower = (name: string): string => name.toLowerCase()

export interface WorkspaceRepository extends InboxRepository {
  workspaces: string[]
  since: number
  isOn: boolean
}

interface HeldRepository {
  folder: string
  repo: string
  since: number
}

export interface SavedRepositories {
  held: Record<string, HeldRepository[]>
  calledNow: Record<string, string>
}

export interface WorkspaceRepositoriesDeps {
  pinnedPaths(): string[]
  repositoriesIn(workspace: string): Promise<RepositoryInFolder[] | undefined>
  accountsMayBeUsedIn(workspace: string, foldersInside: string[]): Promise<void>
  off(): string[]
  switchedOffAreNow(names: string[]): void
  load(): Partial<SavedRepositories>
  save(repositories: SavedRepositories): void
  changed(repositories: RepositoriesOfWorkspaces): void
}

export interface WorkspaceRepositories {
  askAll(): Promise<void>
  askNewOnes(): Promise<void>
  askAgain(workspace: string): Promise<void>
  inWorkspaces(): string
  namesOn(server: string): string[]
  areNowCalled(names: ReadonlyMap<string, string>): void
  list(): WorkspaceRepository[]
  shown(): RepositoriesOfWorkspaces
  foldersOf(workspace: string, isIt: (lowerCaseName: string) => boolean): string[]
}

const placeOf = (workspace: string, folder: string): string =>
  folder === THE_FOLDER_ITSELF ? workspace : `${workspace}/${folder}`

const shownAs = (workspace: string, folder: string): string => {
  const remote = parseRemoteKey(workspace) ?? undefined
  return placeOf(workspacePlace({ path: workspace, remote }), folder)
}

export function workspaceRepositories(d: WorkspaceRepositoriesDeps): WorkspaceRepositories {
  const saved = d.load()
  const joined = new Map(Object.entries(saved.held ?? {}))
  const calledNow = new Map(Object.entries(saved.calledNow ?? {}))
  const cannotBeTold = new Map<string, CloneThatCannotBeTold[]>()
  const hasAnswered = new Set<string>()
  let isFirstAskEver = !saved.held
  let kept = ''

  const nameNow = (name: string): string => calledNow.get(lower(name)) ?? name
  const isSameRepository = (a: string, b: string): boolean =>
    lower(nameNow(a)) === lower(nameNow(b))
  const everyName = (): string[] => [
    ...new Set([...[...joined.values()].flat().map(({ repo }) => repo), ...d.off()].map(lower))
  ]

  const list = (): WorkspaceRepository[] => {
    const holders = new Map<string, (HeldRepository & { workspace: string })[]>()
    for (const workspace of d.pinnedPaths())
      for (const its of joined.get(workspace) ?? []) {
        const name = lower(nameNow(its.repo))
        holders.set(name, [...(holders.get(name) ?? []), { ...its, workspace }])
      }
    const byName = new Map<string, WorkspaceRepository>()
    for (const [name, all] of holders) {
      const areItThemselves = all.filter(({ folder }) => folder === THE_FOLDER_ITSELF)
      const startIn = areItThemselves.length ? areItThemselves : all
      byName.set(name, {
        name: nameNow(all[0].repo),
        names: [...new Set([name, ...all.map(({ repo }) => lower(repo))])],
        workspaces: [...new Set(startIn.map(({ workspace }) => workspace))],
        since: Math.min(...all.map(({ since }) => since)),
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

  const shown = (): RepositoriesOfWorkspaces => ({
    listed: list().map(({ name, names }) => ({ name, names })),
    cannotBeTold: d.pinnedPaths().flatMap((workspace) => cannotBeTold.get(workspace) ?? [])
  })

  const keep = (): void => {
    const names = new Set(everyName())
    for (const name of calledNow.keys()) if (!names.has(name)) calledNow.delete(name)
    const toSave = {
      held: Object.fromEntries(joined),
      calledNow: Object.fromEntries(calledNow)
    }
    const now = JSON.stringify([toSave, shown()])
    if (now === kept) return
    kept = now
    d.save(toSave)
    d.changed(shown())
  }

  const heldNow = (workspace: string, found: RepositoryInFolder[]): HeldRepository[] => {
    const before = joined.get(workspace) ?? []
    const joinedAt = isFirstAskEver
      ? Date.now() - NEWS_FROM_BEFORE_THE_UPDATE_RINGS_FOR_MS
      : Date.now()
    return found.flatMap(({ folder, repo }) => {
      if (repo === undefined) return before.filter((its) => its.folder === folder)
      if (repo === null || !SERVER_OWNER_NAME.test(repo)) return []
      const known = before.find((its) => isSameRepository(its.repo, repo))
      return { folder, repo, since: known?.since ?? joinedAt }
    })
  }

  const askOne = async (workspace: string): Promise<void> => {
    const found = await d.repositoriesIn(workspace)
    if (!found) return
    hasAnswered.add(workspace)
    const held = heldNow(workspace, found)
    if (held.length) joined.set(workspace, held)
    else joined.delete(workspace)
    cannotBeTold.set(
      workspace,
      found.flatMap(({ folder, mayBeOneOf }) =>
        mayBeOneOf ? [{ place: shownAs(workspace, folder), mayBeOneOf }] : []
      )
    )
    const inside = held.filter(({ folder }) => folder !== THE_FOLDER_ITSELF)
    await d.accountsMayBeUsedIn(
      workspace,
      inside.map(({ folder }) => placeOf(workspace, folder))
    )
  }

  const running = new Map<string, Promise<void>>()
  const askOneAtATime = (workspace: string): Promise<void> => {
    const asked =
      running.get(workspace) ?? askOne(workspace).finally(() => running.delete(workspace))
    running.set(workspace, asked)
    return asked
  }

  const ask = async (workspaces: string[]): Promise<void> => {
    await Promise.all(workspaces.map(askOneAtATime))
    const pinned = new Set(d.pinnedPaths())
    for (const workspace of joined.keys()) if (!pinned.has(workspace)) joined.delete(workspace)
    for (const workspace of hasAnswered) if (!pinned.has(workspace)) hasAnswered.delete(workspace)
    keep()
  }

  const askEveryOneOf = async (workspaces: string[]): Promise<void> => {
    await ask(workspaces)
    isFirstAskEver = false
  }

  return {
    askAll: () => askEveryOneOf(d.pinnedPaths()),
    askNewOnes: () =>
      askEveryOneOf(d.pinnedPaths().filter((workspace) => !hasAnswered.has(workspace))),
    askAgain: (workspace) => ask([workspace]),
    inWorkspaces: () =>
      JSON.stringify(
        [...joined].map(([workspace, held]) => [workspace, held.map((its) => its.repo)])
      ),
    namesOn: (server) => everyName().filter((name) => name.startsWith(`${server}/`)),
    areNowCalled: (names) => {
      for (const [name, now] of names) calledNow.set(name, now)
      const off = d.off()
      const offNow = [...new Set(off.map((name) => lower(nameNow(name))))]
      if (offNow.join('\n') !== off.join('\n')) d.switchedOffAreNow(offNow)
      keep()
    },
    list,
    shown,
    foldersOf: (workspace, isIt) =>
      (joined.get(workspace) ?? [])
        .filter(({ repo }) => isIt(lower(repo)) || isIt(lower(nameNow(repo))))
        .map(({ folder }) => placeOf(workspace, folder))
  }
}
