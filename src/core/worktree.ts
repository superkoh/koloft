import { worktreeHomeOf } from '@shared/cronNames'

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

export interface WorktreeNameProbes {
  git: GitOut
  held(tree: string): boolean
  dirExists(dir: string): boolean | Promise<boolean>
}

// CC§3
export async function worktreeNameTaken(
  p: WorktreeNameProbes,
  root: string,
  name: string
): Promise<boolean> {
  const tree = `${worktreeHomeOf(root)}/${name}`
  return (
    p.held(tree) ||
    (await p.dirExists(tree)) ||
    (await branchExists(p.git, root, `worktree-${name}`))
  )
}

export interface TidyResult {
  removed: boolean
  kept: string[]
  unreachable?: true
}
