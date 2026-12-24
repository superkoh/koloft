import { worktreeHomeOf } from '@shared/cronNames'
import { barePath } from '@shared/remoteKey'

export type GitOut = (
  dir: string,
  args: string[],
  timeoutMs?: number,
  onFailure?: (stderr: string, noAnswer?: boolean) => void
) => Promise<string | null>

export async function branchExists(
  git: GitOut,
  repoDir: string,
  branch: string,
  onFailure?: Parameters<GitOut>[3]
): Promise<boolean> {
  const args = ['rev-parse', '--verify', 'refs/heads/' + branch]
  return (await git(repoDir, args, undefined, onFailure)) !== null
}

export interface RegisteredWorktree {
  head: string
  branch: string | null
  locked: boolean
}

export async function worktreeRegisteredAt(
  git: GitOut,
  root: string,
  tree: string
): Promise<RegisteredWorktree | undefined> {
  const listed = (await git(root, ['worktree', 'list', '--porcelain'])) ?? ''
  const [, ...fields] =
    listed
      .split('\n\n')
      .map((entry) => entry.split('\n'))
      .find(([first]) => first === `worktree ${barePath(tree)}`) ?? []
  if (!fields.length) return undefined
  const field = (name: string): string | undefined =>
    fields.find((f) => f.startsWith(name))?.slice(name.length)
  return {
    head: field('HEAD ') ?? '',
    branch: field('branch refs/heads/') ?? null,
    locked: field('locked') !== undefined
  }
}

export interface WorktreeNameProbes {
  git: GitOut
  held(tree: string): boolean
  dirExists(dir: string): boolean | Promise<boolean>
}

// CC§3 PLATFORM§30
export async function worktreeNameTaken(
  p: WorktreeNameProbes,
  root: string,
  name: string
): Promise<boolean> {
  const tree = `${worktreeHomeOf(root)}/${name}`
  return (
    p.held(tree) ||
    (await p.dirExists(tree)) ||
    (await branchExists(p.git, root, `worktree-${name}`)) ||
    !!(await worktreeRegisteredAt(p.git, root, tree))?.locked
  )
}

export interface TidyResult {
  removed: boolean
  kept: string[]
  unreachable?: true
}
