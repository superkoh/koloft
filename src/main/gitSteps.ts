import type { GitHead, GitReadiness, GitStepResult, PrWorktreeResult } from '@shared/types'
import { SESSION_WORKTREES_FOLDER } from '@shared/worktreeName'
import { pullErrorReason } from './gitFreshness'

export interface GitRunResult {
  code: number | null
  stdout: string
  stderr: string
}

export type GitRun = (args: string[], network?: boolean) => Promise<GitRunResult>

export const GIT_STEP_TIMEOUT_MS = 60_000

export const GIT_REF_RE = /^[A-Za-z0-9._][A-Za-z0-9._/-]{0,120}$/

function refused(r: GitRunResult, what: string): { ok: false; reason: string } {
  return {
    ok: false,
    reason:
      r.code === null ? `${what} timed out` : pullErrorReason(r.stderr, r.stdout, `${what} failed`)
  }
}

const OUTSIDE_SESSION_WORKTREES = ['--', ':/', `:(top,exclude)${SESSION_WORKTREES_FOLDER}`]

export async function commitAll(run: GitRun, message: string): Promise<GitStepResult> {
  const text = message.trim()
  if (!text) return { ok: false, reason: 'Write a commit message first.' }
  const added = await run(['add', '-A', ...OUTSIDE_SESSION_WORKTREES])
  if (added.code !== 0) return refused(added, 'commit')
  const made = await run(['commit', '-q', '-m', text])
  return made.code === 0 ? { ok: true } : refused(made, 'commit')
}

// CC§3 PLATFORM§32
export async function addPrWorktree(
  run: GitRun,
  remote: string,
  pr: number,
  branch: string
): Promise<PrWorktreeResult> {
  const top = await run(['rev-parse', '--show-toplevel'])
  if (top.code !== 0) return refused(top, 'worktree add')
  const dir = `${top.stdout.trim()}/${SESSION_WORKTREES_FOLDER}/pr-${pr}`
  const local = await run(['show-ref', '--verify', '--quiet', `refs/heads/${branch}`])
  if (local.code !== 0) {
    const fetched = await run(['fetch', remote, `pull/${pr}/head:${branch}`], true)
    if (fetched.code !== 0) return refused(fetched, 'fetch')
  }
  const added = await run(['worktree', 'add', dir, branch])
  return added.code === 0 ? { ok: true, dir } : refused(added, 'worktree add')
}

export async function pushBranch(run: GitRun, remote: string): Promise<GitStepResult> {
  const r = await run(['push', '-u', remote, 'HEAD'], true)
  return r.code === 0 ? { ok: true } : refused(r, 'push')
}

const HEAD_IS_NOT_A_BRANCH = 1

export async function readHead(run: GitRun): Promise<GitHead | null> {
  const r = await run(['symbolic-ref', '--quiet', '--short', 'HEAD'])
  if (r.code === 0) return { branch: r.stdout.trim() }
  return r.code === HEAD_IS_NOT_A_BRANCH ? { detached: true } : null
}

export async function readReadiness(run: GitRun, remote: string): Promise<GitReadiness | null> {
  const [head, status, url] = await Promise.all([
    readHead(run),
    run([
      '--no-optional-locks',
      'status',
      '--porcelain',
      '--untracked-files=normal',
      ...OUTSIDE_SESSION_WORKTREES
    ]),
    run(['config', '--get', `remote.${remote}.url`])
  ])
  if (!head || status.code !== 0) return null
  return {
    head,
    commitable: status.stdout.trim() !== '',
    pushRemote: url.code === 0 ? remote : null
  }
}
