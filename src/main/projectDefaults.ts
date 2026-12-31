import type { SessionDefaults } from '@shared/types'
import { NO_DEFAULTS } from '@shared/sessionDefaults'

export const SET_ONCE_CONNECTED =
  'Koloft cannot reach this machine now, so it cannot tell which repository this is. Set these once it is connected.'

export const A_FOLDER_WITH_NO_REPOSITORY_IS_ASKED_AGAIN_AFTER_MS = 5 * 60_000

export interface RepoOfAFolder {
  repo: string | null
  oneOf?: string[] | null
  isSurelyTheOwners?: boolean
}

const ON_NO_REPOSITORY: RepoOfAFolder = { repo: null }

export interface ProjectDefaultsDeps {
  rootOf(dir: string): string
  reachable(root: string): Promise<unknown>
  repoOf(root: string, fresh: boolean): Promise<RepoOfAFolder>
  saved(): Record<string, SessionDefaults>
  save(all: Record<string, SessionDefaults>): void
  repositoryOf(root: string): string | undefined
  rememberRepository(root: string, repo: string): void
  now(): number
}

export interface ProjectDefaults {
  of(dir: string): Promise<SessionDefaults | undefined>
  onceItsMachineAnswers(dir: string): Promise<SessionDefaults | undefined>
  read(dir: string): Promise<SessionDefaults>
  write(
    dir: string,
    next: (saved: SessionDefaults | undefined) => SessionDefaults | undefined
  ): Promise<void>
}

export function projectDefaults(d: ProjectDefaultsDeps): ProjectDefaults {
  const askedFresh = new Map<string, { at: number; its: RepoOfAFolder }>()
  const freshRepoOf = async (root: string): Promise<RepoOfAFolder> => {
    const its = await d.repoOf(root, true).catch(() => ON_NO_REPOSITORY)
    askedFresh.set(root, { at: d.now(), its })
    return its
  }
  const repoOf = async (root: string): Promise<RepoOfAFolder> => {
    const kept = await d.repoOf(root, false).catch(() => ON_NO_REPOSITORY)
    if (kept.repo || kept.oneOf) return kept
    const asked = askedFresh.get(root)
    return asked && d.now() - asked.at < A_FOLDER_WITH_NO_REPOSITORY_IS_ASKED_AGAIN_AFTER_MS
      ? asked.its
      : freshRepoOf(root)
  }
  const repoWithItsDefaults = (
    saved: Record<string, SessionDefaults>,
    root: string,
    { repo, oneOf, isSurelyTheOwners }: RepoOfAFolder
  ): string | null => {
    if (oneOf === undefined || (repo && (isSurelyTheOwners || saved[repo]))) return repo
    const before = d.repositoryOf(root)
    const stillHoldsThem = before && saved[before] && (oneOf === null || oneOf.includes(before))
    return stillHoldsThem ? before : repo
  }
  const placeOfItsDefaults = (
    saved: Record<string, SessionDefaults>,
    root: string,
    its: RepoOfAFolder
  ): string => {
    const repo = repoWithItsDefaults(saved, root, its)
    const isTiedToTheFolder = its.oneOf !== undefined && saved[root]
    return repo && saved[repo] && !isTiedToTheFolder ? repo : root
  }
  const remember = (root: string, its: RepoOfAFolder, place: string): void => {
    const isARepository = its.oneOf !== undefined && place !== root
    if (isARepository && d.repositoryOf(root) !== place) d.rememberRepository(root, place)
  }
  const savedFor = (
    saved: Record<string, SessionDefaults>,
    root: string,
    its: RepoOfAFolder
  ): SessionDefaults | undefined => {
    const place = placeOfItsDefaults(saved, root, its)
    remember(root, its, place)
    return saved[place]
  }
  const checkedPlaceOf = async (dir: string): Promise<{ root: string; its: RepoOfAFolder }> => {
    const root = d.rootOf(dir)
    await d.reachable(root).catch(() => {
      throw new Error(SET_ONCE_CONNECTED)
    })
    return { root, its: await freshRepoOf(root) }
  }
  return {
    of: async (dir) => {
      const saved = d.saved()
      if (Object.keys(saved).length === 0) return undefined
      try {
        const root = d.rootOf(dir)
        return savedFor(saved, root, await repoOf(root))
      } catch {
        return undefined
      }
    },
    onceItsMachineAnswers: async (dir) => {
      const saved = d.saved()
      if (Object.keys(saved).length === 0) return undefined
      try {
        const { root, its } = await checkedPlaceOf(dir)
        return savedFor(saved, root, its)
      } catch {
        return undefined
      }
    },
    read: async (dir) => {
      const { root, its } = await checkedPlaceOf(dir)
      return savedFor(d.saved(), root, its) ?? NO_DEFAULTS
    },
    write: async (dir, next) => {
      const { root, its } = await checkedPlaceOf(dir)
      const all = { ...d.saved() }
      const kept = next(savedFor(all, root, its))
      const repo = repoWithItsDefaults(all, root, its)
      const staysInTheFolder = its.oneOf !== undefined && repo && all[repo] && all[root]
      const place = staysInTheFolder ? root : (repo ?? root)
      if (repo && !all[repo]) delete all[root]
      if (kept) all[place] = kept
      else delete all[place]
      d.save(all)
      if (kept) remember(root, its, place)
    }
  }
}
