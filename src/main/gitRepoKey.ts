import { execFile } from 'child_process'
import fs from 'fs'
import { isRemoteKey, parseRemoteKey } from '@shared/remoteKey'
import { isGitCheckoutAsync } from './projectInfo'
import { mapAtMost } from '@core/mapAtMost'
import type { GitOut } from '@core/worktree'

const REPO_KEY_GIT_TIMEOUT_MS = 5000
const FOLDERS_ASKED_AT_ONCE = 8
export const COMMON_GIT_DIR = ['rev-parse', '--path-format=absolute', '--git-common-dir']

const plainGitOut: GitOut = (dir, args, timeoutMs = REPO_KEY_GIT_TIMEOUT_MS) =>
  new Promise((resolve) => {
    execFile('git', ['-C', dir, ...args], { timeout: timeoutMs }, (err, stdout) =>
      resolve(err ? null : stdout)
    )
  })

// PLATFORM§46
export async function repoKeyOf(
  wsPath: string,
  gitOut: GitOut = plainGitOut
): Promise<string | null> {
  const commonDir = (await gitOut(wsPath, COMMON_GIT_DIR))?.trim()
  if (!commonDir) return null
  try {
    return await fs.promises.realpath(commonDir)
  } catch {
    return null
  }
}

export type RemoteRepoKeys = (machine: string, paths: string[]) => Promise<(string | null)[]>

export class GitRepoKeys {
  private keys = new Map<string, string | null>()

  constructor(
    private gitOut: GitOut = plainGitOut,
    private remote: RemoteRepoKeys = async (_, paths) => paths.map(() => null)
  ) {}

  private async keysOf(wsPaths: string[]): Promise<(string | null)[]> {
    const out: (string | null)[] = wsPaths.map(() => null)
    const byMachine = new Map<string, number[]>()
    const here: number[] = []
    wsPaths.forEach((p, i) => {
      const remote = parseRemoteKey(p)
      if (!remote) here.push(i)
      else byMachine.set(remote.host, [...(byMachine.get(remote.host) ?? []), i])
    })
    await mapAtMost(here, FOLDERS_ASKED_AT_ONCE, async (i) => {
      out[i] = await repoKeyOf(wsPaths[i], this.gitOut)
    })
    await Promise.all(
      [...byMachine].map(async ([machine, at]) => {
        const found = await this.remote(
          machine,
          at.map((i) => parseRemoteKey(wsPaths[i])!.path)
        )
        at.forEach((i, n) => (out[i] = found[n] ?? null))
      })
    )
    return out
  }

  private otherFolders = new Map<string, string>()
  private foldersInside = new Map<string, string[]>()

  known(wsPath: string): string | null {
    return this.keys.get(wsPath) ?? this.otherFolders.get(wsPath) ?? null
  }

  async resolve(dir: string): Promise<string | null> {
    const known = this.known(dir)
    if (known) return known
    const [found] = await this.keysOf([dir])
    if (found) this.otherFolders.set(dir, found)
    return found
  }

  async refresh(wsPaths: string[]): Promise<void> {
    const kept = async (p: string): Promise<boolean> => {
      if (isRemoteKey(p)) return !!this.keys.get(p)
      if (!this.keys.has(p)) return false
      return this.keys.get(p) !== null || !(await isGitCheckoutAsync(p))
    }
    const keptAt = await Promise.all(wsPaths.map(kept))
    const ask = wsPaths.filter((_, i) => !keptAt[i])
    const found = await this.keysOf(ask)
    const asked = new Map(ask.map((p, i) => [p, found[i]]))
    this.keys = new Map(wsPaths.map((p) => [p, asked.get(p) ?? this.keys.get(p) ?? null]))
  }

  set(wsPath: string, repoKey: string): void {
    if (this.keys.has(wsPath)) this.keys.set(wsPath, repoKey)
  }

  async holds(wsPath: string, foldersInside: string[]): Promise<boolean> {
    const before = this.foldersInside.get(wsPath) ?? []
    const isAnotherList = before.join('\n') !== foldersInside.join('\n')
    this.foldersInside.set(wsPath, foldersInside)
    const keysBefore = foldersInside.map((folder) => this.known(folder))
    const found = await this.keysOf(foldersInside)
    foldersInside.forEach((folder, i) => found[i] && this.otherFolders.set(folder, found[i]))
    return isAnotherList || foldersInside.some((folder, i) => this.known(folder) !== keysBefore[i])
  }

  workspacesOf(repoKey: string): string[] {
    const isInside = (wsPath: string): boolean =>
      !!this.foldersInside.get(wsPath)?.some((folder) => this.known(folder) === repoKey)
    return [...this.keys]
      .filter(([wsPath, key]) => key === repoKey || isInside(wsPath))
      .map(([wsPath]) => wsPath)
  }
}
