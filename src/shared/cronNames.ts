import type { BackendId, CronPermission } from './types'
import { AGENT_IDS, AGENT_OF_UNNAMED_OLD_DATA } from '@core/agent/registry'
import { SESSION_WORKTREES_FOLDER } from './worktreeName'

export const CRON_PERMISSIONS: CronPermission[] = ['same', 'acceptEdits', 'skipAll']

export const NEW_JOB_PERMISSION: CronPermission = 'same'

const SLUG_CAP_LEAVING_ROOM_FOR_STAMP_IN_64_CHAR_WORKTREE_NAME = 48

const OWNERS_SESSION_FOLDER_PREFIX = 'session'
// CC§3
const JOB_SLUG_IN_PLACE_OF_THE_OWNERS_SESSION_FOLDER_PREFIX = 'session_job'

export function slugOf(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLUG_CAP_LEAVING_ROOM_FOR_STAMP_IN_64_CHAR_WORKTREE_NAME)
    .replace(/-+$/g, '')
  if (s === OWNERS_SESSION_FOLDER_PREFIX)
    return JOB_SLUG_IN_PLACE_OF_THE_OWNERS_SESSION_FOLDER_PREFIX
  return s || 'job'
}

export function hasWordChar(name: string): boolean {
  return /[A-Za-z0-9]/.test(name)
}

export function isValidModelName(model: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9.:_-]{0,80}$/.test(model)
}

function stamped(prefix: string, at: number): string {
  const d = new Date(at)
  const p2 = (n: number): string => String(n).padStart(2, '0')
  const stamp = `${p2(d.getFullYear() % 100)}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`
  return `${prefix}-${stamp}`
}

export function worktreeBase(name: string, at: number): string {
  return stamped(slugOf(name), at)
}

export function ownersSessionFolderName(at: number): string {
  return stamped(OWNERS_SESSION_FOLDER_PREFIX, at)
}

export function worktreeHomeOf(root: string): string {
  return `${root}/${SESSION_WORKTREES_FOLDER}`
}

export function runFolderNamesOf(slug: string): RegExp {
  return new RegExp(`^${slug}-\\d{6}-\\d{4}(-.+)?$`)
}

export function isRunFolderOf(slug: string, name: string): boolean {
  return runFolderNamesOf(slug).test(name)
}

export function cronBackend(job: { backend?: unknown }): BackendId | undefined {
  if (job.backend === undefined) return AGENT_OF_UNNAMED_OLD_DATA
  return AGENT_IDS.find((id) => id === job.backend)
}
