import { isSessionKind, resumeFailureMessage, type SessionBackend } from './agentUi'
import {
  CONNECTION_FULL_NOTICE,
  UNREACHABLE_NOTICE,
  type ResumePlan,
  type SessionResumeRequest
} from '@shared/types'
import { basename } from '@shared/preview'
import { notLoadedLine, signInFirstNotice } from '@shared/sessionBackend'
import { markRestoreLaunch, useStore, type Tab } from './store'
import { rowLookups, workspaceOfRow } from './sessionRows'

export interface ResumeTarget {
  backendId: SessionBackend
  id: string
  title: string
  restore?: boolean
  wake?: boolean
}

type RebuildPlan = Extract<ResumePlan, { action: 'rebuild' }>
type DialogPlan = Extract<ResumePlan, { action: 'dialog' }>

export type ResumeDialogState =
  | { kind: 'choose'; target: ResumeTarget; plan: DialogPlan }
  | { kind: 'escape'; target: ResumeTarget; worktreeName: string; cwd: string; reason?: string }

export type ResumeStep =
  | { kind: 'spawn'; req: SessionResumeRequest }
  | { kind: 'dialog'; dialog: ResumeDialogState }
  | { kind: 'notice'; message: string }

const GONE_NOTICE = 'This session can no longer be found.'
export const UNAVAILABLE_NOTICE = "This session's directory no longer exists — transcript only."
export function stillRunningNotice(backend: SessionBackend): string {
  return `This session is still running in another ${backend} process — resuming it would start a second copy.`
}
export const RESTORE_FAILED_NOTICE = 'Failed to restore session.'

type Unavailable = Extract<ResumePlan, { action: 'unavailable' }>['reason']
const NOTICE_FOR: Record<Unavailable, (backend: SessionBackend) => string> = {
  running: stillRunningNotice,
  unreachable: () => UNREACHABLE_NOTICE,
  'connection-full': () => CONNECTION_FULL_NOTICE,
  'sign-in-first': () => signInFirstNotice('this session’s machine'),
  'agent-not-loaded': notLoadedLine,
  'not-found': () => GONE_NOTICE,
  'no-cwd': () => UNAVAILABLE_NOTICE
}

export function planToStep(plan: ResumePlan, target: ResumeTarget): ResumeStep {
  switch (plan.action) {
    case 'direct':
      return { kind: 'spawn', req: { sessionId: target.id, cwd: plan.cwd, mode: 'direct' } }
    case 'rebuild':
      return { kind: 'spawn', req: rebuildRequest(target, plan) }
    case 'dialog':
      return { kind: 'dialog', dialog: { kind: 'choose', target, plan } }
    case 'unavailable':
      return {
        kind: 'notice',
        message: NOTICE_FOR[plan.reason](target.backendId)
      }
  }
}

export function rebuildRequest(target: ResumeTarget, plan: RebuildPlan): SessionResumeRequest {
  return {
    sessionId: target.id,
    cwd: plan.resumeCwd,
    mode: 'rebuild',
    rebuild: { worktreePath: plan.worktreePath, branch: plan.branch, baseRef: plan.baseRef }
  }
}

// CC§3
export function existingRequest(target: ResumeTarget, plan: DialogPlan): SessionResumeRequest {
  return { sessionId: target.id, cwd: plan.resumeCwd, mode: 'direct' }
}

// CC§3
export function renamedRequest(target: ResumeTarget, plan: DialogPlan): SessionResumeRequest {
  return { sessionId: target.id, cwd: plan.resumeCwd, mode: 'renamed', worktree: plan.renamedName }
}

export function mainRequest(target: ResumeTarget, cwd: string): SessionResumeRequest {
  return { sessionId: target.id, cwd, mode: 'main' }
}

export const RUNNING_ELSEWHERE_MS = 60_000
export function mayBeRunningElsewhere(mtime: number, now: number): boolean {
  return now - mtime < RUNNING_ELSEWHERE_MS
}

const inFlight = new Set<string>()
const restoreIds = new Set<string>()

export function resumeInFlight(id: string): boolean {
  return inFlight.has(id)
}

export function rearmResume(sessionId: string): void {
  inFlight.add(sessionId)
  restoreIds.add(sessionId)
}

export function releaseSettledResumes(coldIds: Set<string>): void {
  for (const id of [...inFlight]) {
    if (!coldIds.has(id) && !restoreIds.has(id)) inFlight.delete(id)
  }
}

export function releaseResume(sessionId: string): void {
  inFlight.delete(sessionId)
  restoreIds.delete(sessionId)
  const st = useStore.getState()
  if (st.resumeLaunch?.id === sessionId) st.setResumeLaunch(null)
}

export function cancelResume(target: ResumeTarget): void {
  releaseResume(target.id)
  useStore.getState().setResumeDialog(null)
}

export async function runResume(target: ResumeTarget, req: SessionResumeRequest): Promise<void> {
  const st = useStore.getState()
  st.setResumeDialog(null)
  try {
    const res = await window.api.sessions.resume({ ...req, byHand: !target.wake })
    if (!res.ok) {
      if (res.code === 'rebuild-failed' && req.rebuild) {
        st.setResumeDialog({
          kind: 'escape',
          target,
          worktreeName: basename(req.rebuild.worktreePath),
          cwd: workspaceOfRow(st.workspaceRows, target.id) ?? req.cwd,
          reason: res.reason
        })
        return
      }
      releaseResume(target.id)
      st.showToast(resumeFailureMessage(res))
      return
    }
    if (res.movedTo) releaseResume(target.id)
    st.addTab({
      id: res.id,
      kind: res.kind ?? target.backendId,
      title: target.title,
      cwd: res.cwd,
      sessionId: res.movedTo ?? target.id,
      alive: true,
      resuming: true
    })
    if (target.restore) markRestoreLaunch(res.id)
  } catch {
    releaseResume(target.id)
    st.showToast('Resume failed')
  }
}

function liveTabBoundTo(sessionId: string): string | undefined {
  const { sessions, tabs } = useStore.getState()
  return rowLookups(sessions, tabs, []).boundTabOf(sessionId)
}

export async function resumeSession(target: ResumeTarget): Promise<void> {
  if (inFlight.has(target.id)) return
  const boundAheadOfItsRow = target.wake ? undefined : liveTabBoundTo(target.id)
  if (boundAheadOfItsRow) return useStore.getState().activateTab(boundAheadOfItsRow)
  inFlight.add(target.id)
  if (target.restore) restoreIds.add(target.id)
  if (!target.wake) useStore.getState().setResumeLaunch({ id: target.id, title: target.title })
  let step: ResumeStep
  try {
    step = planToStep(await window.api.sessions.resumePlan(target.id), target)
  } catch {
    releaseResume(target.id)
    useStore.getState().showToast('Resume failed')
    return
  }
  if (step.kind === 'notice') {
    releaseResume(target.id)
    useStore.getState().showToast(step.message)
    return
  }
  if (step.kind === 'dialog') {
    useStore.getState().setResumeDialog(step.dialog)
    return
  }
  await runResume(target, step.req)
}

const waking = new Set<string>()

export async function wakeTab(tab: Tab): Promise<void> {
  if (!tab.asleep || !tab.sessionId || !isSessionKind(tab.kind) || waking.has(tab.id)) return
  waking.add(tab.id)
  try {
    await resumeSession({ id: tab.sessionId, backendId: tab.kind, title: tab.title, wake: true })
  } finally {
    waking.delete(tab.id)
  }
}
