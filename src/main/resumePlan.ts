import fs from 'fs'
import path from 'path'
import {
  CONNECTION_FULL_NOTICE,
  isPlaceholderSessionTitle,
  UNREACHABLE_NOTICE
} from '@shared/types'
import { formatRemoteKey, parseRemoteKey } from '@shared/remoteKey'
import { turnErrorLine } from '@shared/turns'
import { firstFreeNameIfAny, SESSION_WORKTREES_FOLDER } from '@shared/worktreeName'
import { errorText } from '@core/errorText'
import { branchExists, type GitOut } from '@core/worktree'
import type { Host } from './host/host'
import { problemOf, refusedByAFullMaster, WantsSignIn } from './remote/ssh'
import type {
  BackendSessionRow,
  ResumeFailure,
  ResumePlan,
  SessionResumeRequest,
  SessionResumeResult
} from '@shared/types'

export const THE_SESSION_FOLDER_IS_MISSING = 'The session folder is missing.'

export class MachineOutOfReach extends Error {
  constructor(message: string = UNREACHABLE_NOTICE) {
    super(message)
  }
}

export class ConnectionIsFull extends MachineOutOfReach {
  constructor() {
    super(CONNECTION_FULL_NOTICE)
  }
}

export function noAnswerFrom(r: { code: number | null; stderr: string }): MachineOutOfReach {
  return refusedByAFullMaster(r) ? new ConnectionIsFull() : new MachineOutOfReach(problemOf(r))
}

export type MachineDidNotAnswer = 'sign-in-first' | 'connection-full' | 'unreachable'

export function whyNoAnswer(error: unknown): MachineDidNotAnswer | undefined {
  if (error instanceof WantsSignIn) return 'sign-in-first'
  if (error instanceof ConnectionIsFull) return 'connection-full'
  return error instanceof MachineOutOfReach ? 'unreachable' : undefined
}

export class ResumeRefused extends Error {
  constructor(
    readonly code: ResumeFailure,
    message: string = code,
    readonly reason?: string
  ) {
    super(message)
  }
}

export class LinkLostWhileMakingAWorktree extends Error {
  constructor() {
    super('The connection to this machine was lost while the worktree was being made')
  }
}

const WHERE_GIT_SAYS_WHAT_WENT_WRONG = /^(?:fatal|error): /m

export function rebuildRefused(error: unknown): ResumeRefused {
  if (error instanceof LinkLostWhileMakingAWorktree)
    return new ResumeRefused(
      'rebuild-failed',
      undefined,
      `${error.message}. Once the machine is back, resume the session again to go on.`
    )
  const said = errorText(error)
  const from = Math.max(0, said.search(WHERE_GIT_SAYS_WHAT_WENT_WRONG))
  const reason = turnErrorLine(said.slice(from)) || undefined
  return new ResumeRefused('rebuild-failed', undefined, reason)
}

export function resumeFailed(error: unknown): Extract<SessionResumeResult, { ok: false }> {
  return error instanceof ResumeRefused
    ? { ok: false, code: error.code, reason: error.reason }
    : {
        ok: false,
        code: 'backend',
        message: errorText(error),
        ...(error instanceof MachineOutOfReach ? { outOfReach: true as const } : {})
      }
}

export async function rebuildsTheWorktree(
  mode: SessionResumeRequest['mode'],
  treeThere: () => Promise<boolean>
): Promise<boolean> {
  return mode === 'rebuild' || (!mode && !(await treeThere()))
}

export interface ResumeProbes {
  dirExists(p: string): boolean | Promise<boolean>
  halfMade(tree: string): Promise<boolean>
  occupantOf(dir: string): string | null
  recorded?(dir: string): boolean
  branchExists(repoDir: string, branch: string): Promise<boolean>
  headAt(repoDir: string): Promise<string | null>
}

export function dirExistsSync(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory()
  } catch {
    return false
  }
}

export function dirProbeOn(
  host: Pick<Host, 'dirExistsOrThrow' | 'keyed'>
): (dir: string) => Promise<boolean> {
  return (dir) =>
    host.dirExistsOrThrow(host.keyed(dir)).catch((error) => {
      throw whyNoAnswer(error) ? error : new MachineOutOfReach(errorText(error))
    })
}

export function gitProbes(git: GitOut): Pick<ResumeProbes, 'branchExists' | 'headAt'> {
  const failed = (said: string, noAnswer?: boolean): void => {
    if (refusedByAFullMaster({ stderr: said })) throw new ConnectionIsFull()
    if (noAnswer) throw new MachineOutOfReach()
  }
  return {
    branchExists: (repoDir, branch) => branchExists(git, repoDir, branch, failed),
    headAt: async (repoDir) =>
      (await git(repoDir, ['rev-parse', 'HEAD'], undefined, failed))?.trim() || null
  }
}

export function occupantName(s: { title: string; sessionId: string }): string {
  if (s.title && !isPlaceholderSessionTitle(s.title)) return s.title
  return s.sessionId || 'a launching session'
}

// CC§3
export function worktreeHomeRoot(worktreePath: string): string | null {
  const remote = parseRemoteKey(worktreePath)
  const tree = remote?.path ?? worktreePath
  if (!path.isAbsolute(tree)) return null
  const home = path.dirname(tree)
  const root = path.dirname(path.dirname(home))
  if (path.join(root, SESSION_WORKTREES_FOLDER) !== home) return null
  return remote ? formatRemoteKey(remote.host, root) : root
}

export function worktreeFolderAround(dir: string): string | undefined {
  for (let d = dir; path.dirname(d) !== d; d = path.dirname(d)) {
    if (worktreeHomeRoot(d)) return d
  }
  return undefined
}

export function worktreeNameAround(dir: string): string | undefined {
  const tree = worktreeFolderAround(dir)
  return tree && path.basename(tree)
}

// CC§3
function freeWorktreeName(
  base: string,
  repo: string,
  home: string,
  probes: ResumeProbes
): Promise<string | undefined> {
  const taken = async (name: string): Promise<boolean> =>
    name === base ||
    !!probes.recorded?.(`${home}/${name}`) ||
    (await probes.dirExists(`${home}/${name}`)) ||
    (await probes.branchExists(repo, `worktree-${name}`))
  return firstFreeNameIfAny(base, taken)
}

// CC§3
export async function halfMadeByGit(
  cwd: string,
  probes: Pick<ResumeProbes, 'halfMade' | 'branchExists'>
): Promise<boolean> {
  const root = worktreeHomeRoot(cwd)
  return (
    !!root &&
    (await probes.halfMade(cwd)) &&
    (await probes.branchExists(root, `worktree-${path.basename(cwd)}`))
  )
}

// CC§3
async function planUnboundRebuild(cwd: string, probes: ResumeProbes): Promise<ResumePlan> {
  const root = worktreeHomeRoot(cwd)
  if (!root) return { action: 'unavailable', reason: 'no-cwd' }
  const worktreeName = path.basename(cwd)
  const branch = `worktree-${worktreeName}`
  const baseRef = (await probes.branchExists(root, branch)) ? branch : await probes.headAt(root)
  if (!baseRef) return { action: 'unavailable', reason: 'no-cwd' }
  return { action: 'rebuild', worktreeName, worktreePath: cwd, branch, baseRef, resumeCwd: cwd }
}

export function planResume(
  row: BackendSessionRow | undefined,
  probes: ResumeProbes,
  bucketDir?: string
): Promise<ResumePlan> {
  return planWithProbes(row, probes, bucketDir).catch((error): ResumePlan => {
    const reason = whyNoAnswer(error)
    if (!reason) throw error
    return { action: 'unavailable', reason }
  })
}

async function planWithProbes(
  row: BackendSessionRow | undefined,
  probes: ResumeProbes,
  bucketDir?: string
): Promise<ResumePlan> {
  if (!row) return { action: 'unavailable', reason: 'not-found' }
  const ws = row.worktreeState
  if (!ws) {
    if ((await probes.dirExists(row.cwd)) && !(await halfMadeByGit(row.cwd, probes)))
      return { action: 'direct', cwd: row.cwd }
    return planUnboundRebuild(row.cwd, probes)
  }
  // CC§2 CC§3
  const resumeCwd =
    bucketDir && path.resolve(bucketDir) === path.resolve(ws.worktreePath)
      ? ws.worktreePath
      : ws.originalCwd

  const occupiedBy = probes.occupantOf(ws.worktreePath)
  if (
    !(await probes.dirExists(ws.worktreePath)) ||
    (!occupiedBy && (await probes.halfMade(ws.worktreePath)))
  ) {
    // CC§3
    const branchLives = await probes.branchExists(ws.originalCwd, ws.worktreeBranch)
    return {
      action: 'rebuild',
      worktreeName: ws.worktreeName,
      worktreePath: ws.worktreePath,
      branch: ws.worktreeBranch,
      baseRef: branchLives ? ws.worktreeBranch : ws.originalHeadCommit,
      resumeCwd
    }
  }

  // CC§3
  if (!occupiedBy) return { action: 'direct', cwd: resumeCwd }
  return {
    action: 'dialog',
    worktreePath: ws.worktreePath,
    worktreeName: ws.worktreeName,
    occupiedBy,
    resumeCwd,
    renamedName: await freeWorktreeName(
      ws.worktreeName,
      ws.originalCwd,
      path.dirname(ws.worktreePath),
      probes
    )
  }
}
