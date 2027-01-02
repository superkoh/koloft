import { describe, expect, it } from 'vitest'
import { CONNECTION_FULL_NOTICE, UNREACHABLE_NOTICE, type ResumePlan } from '@shared/types'
import { BACKEND_LABEL, SESSION_BACKENDS } from '@shared/sessionBackend'
import {
  existingRequest,
  mainRequest,
  mayBeRunningElsewhere,
  planToStep,
  rebuildRequest,
  releaseResume,
  releaseSettledResumes,
  renamedRequest,
  resumeInFlight,
  resumeSession,
  runResume,
  UNAVAILABLE_NOTICE
} from '../../src/renderer/src/resumeFlow'
import { resumeFailureMessage } from '../../src/renderer/src/agentUi'
import { useStore } from '../../src/renderer/src/store'

const target = { id: 'sid-1', backendId: 'claude' as const, title: 'Refactor session management' }

const dialogPlan: Extract<ResumePlan, { action: 'dialog' }> = {
  action: 'dialog',
  worktreePath: '/repo/.claude/worktrees/session-tab',
  worktreeName: 'session-tab',
  occupiedBy: 'Other run',
  resumeCwd: '/repo',
  renamedName: 'session-tab-2'
}

const rebuildPlan: Extract<ResumePlan, { action: 'rebuild' }> = {
  action: 'rebuild',
  worktreeName: 'session-tab',
  worktreePath: '/repo/.claude/worktrees/session-tab',
  branch: 'worktree-session-tab',
  baseRef: 'abc123',
  resumeCwd: '/repo'
}

describe('planToStep (D6/D8 routing)', () => {
  it('spawns straight away on a green plan — no dialog (D8)', () => {
    expect(planToStep({ action: 'direct', cwd: '/repo' }, target)).toEqual({
      kind: 'spawn',
      req: { sessionId: 'sid-1', cwd: '/repo', mode: 'direct' }
    })
  })

  it('spawns the rebuild straight away when the worktree is gone: the row already says so, so the click is the consent', () => {
    expect(planToStep(rebuildPlan, target)).toEqual({
      kind: 'spawn',
      req: {
        sessionId: 'sid-1',
        cwd: '/repo',
        mode: 'rebuild',
        rebuild: {
          worktreePath: '/repo/.claude/worktrees/session-tab',
          branch: 'worktree-session-tab',
          baseRef: 'abc123'
        }
      }
    })
  })

  it('raises the two-choice dialog when the worktree is in use (§4.1)', () => {
    expect(planToStep(dialogPlan, target)).toEqual({
      kind: 'dialog',
      dialog: { kind: 'choose', target, plan: dialogPlan }
    })
  })

  it('degrades to a non-blocking notice when there is nothing to resume into', () => {
    expect(planToStep({ action: 'unavailable', reason: 'no-cwd' }, target)).toEqual({
      kind: 'notice',
      message: UNAVAILABLE_NOTICE
    })
    expect(UNAVAILABLE_NOTICE).toBe("This session's directory no longer exists — transcript only.")
  })

  it('says the session can no longer be found, never that a folder is gone, when its file is gone', () => {
    expect(planToStep({ action: 'unavailable', reason: 'not-found' }, target)).toEqual({
      kind: 'notice',
      message: 'This session can no longer be found.'
    })
  })

  it('says the machine cannot be reached, never that the folder is gone, when the session’s machine is unreachable', () => {
    const step = planToStep({ action: 'unavailable', reason: 'unreachable' }, target)
    expect(step).toMatchObject({ kind: 'notice', message: UNREACHABLE_NOTICE })
    expect(UNREACHABLE_NOTICE).toMatch(/cannot be reached/)
    expect(UNREACHABLE_NOTICE).not.toBe(UNAVAILABLE_NOTICE)
  })

  it('says that too many tabs share one connection, never that the machine cannot be reached or the folder is gone, when the shared connection to the session’s machine is full, whichever agent’s session it is', () => {
    for (const backendId of SESSION_BACKENDS)
      expect(
        planToStep({ action: 'unavailable', reason: 'connection-full' }, { ...target, backendId })
      ).toEqual({ kind: 'notice', message: CONNECTION_FULL_NOTICE })
    expect(CONNECTION_FULL_NOTICE).toMatch(/^Too many tabs share one connection/)
    expect(CONNECTION_FULL_NOTICE).not.toMatch(/reached|no longer exists/)
  })

  it('says to sign in to the machine first, in the tab of a new Claude Code or Codex session there (an Antigravity one cannot ask for it), and then open this one again, whichever agent’s session it is, and never that the machine cannot be reached, when it only wants a sign-in', () => {
    for (const backendId of SESSION_BACKENDS) {
      const step = planToStep(
        { action: 'unavailable', reason: 'sign-in-first' },
        { ...target, backendId }
      )
      expect(step).toMatchObject({
        kind: 'notice',
        message: expect.stringMatching(
          /^Sign in to .*new Claude Code or Codex session there.*in its tab.*open this one again/
        )
      })
      expect(step).toMatchObject({
        message: expect.not.stringMatching(/Antigravity|reached|no longer exists/)
      })
    }
  })

  it('names the agent whose session data could not be loaded and points at Settings ▸ Sessions, never says that the folder is gone', () => {
    for (const backendId of SESSION_BACKENDS)
      expect(
        planToStep({ action: 'unavailable', reason: 'agent-not-loaded' }, { ...target, backendId })
      ).toEqual({
        kind: 'notice',
        message: `${BACKEND_LABEL[backendId]} session data could not be loaded; see Settings ▸ Sessions.`
      })
  })

  it('a session still running in another process is never opened a second time, and the notice names the process of that session’s own agent', () => {
    const running: ResumePlan = { action: 'unavailable', reason: 'running' }
    expect(planToStep(running, target)).toEqual({
      kind: 'notice',
      message:
        'This session is still running in another claude process — resuming it would start a second copy.'
    })
    for (const backendId of SESSION_BACKENDS)
      expect(planToStep(running, { ...target, backendId })).toMatchObject({
        message: expect.stringContaining(`still running in another ${backendId} process`)
      })
  })
})

describe('resume requests (D10/D12 modes)', () => {
  it('rebuild carries the recreate spec and resumes at the plan cwd', () => {
    expect(rebuildRequest(target, rebuildPlan)).toEqual({
      sessionId: 'sid-1',
      cwd: '/repo',
      mode: 'rebuild',
      rebuild: {
        worktreePath: '/repo/.claude/worktrees/session-tab',
        branch: 'worktree-session-tab',
        baseRef: 'abc123'
      }
    })
  })

  it('"resume in existing" is a plain resume at the plan cwd — claude re-enters', () => {
    expect(existingRequest(target, dialogPlan)).toEqual({
      sessionId: 'sid-1',
      cwd: '/repo',
      mode: 'direct'
    })
  })

  it('"resume in new worktree" passes the renamed name through to `-w` (D10)', () => {
    expect(renamedRequest(target, dialogPlan)).toEqual({
      sessionId: 'sid-1',
      cwd: '/repo',
      mode: 'renamed',
      worktree: 'session-tab-2'
    })
  })

  it('the D12 escape resumes in main with no isolation', () => {
    expect(mainRequest(target, '/repo')).toEqual({
      sessionId: 'sid-1',
      cwd: '/repo',
      mode: 'main'
    })
  })
})

describe('history rows (D5/D9)', () => {
  it('tags a transcript touched within the last minute — Koloft cannot see outside claudes', () => {
    const now = 1_000_000_000
    expect(mayBeRunningElsewhere(now - 59_000, now)).toBe(true)
    expect(mayBeRunningElsewhere(now - 61_000, now)).toBe(false)
    expect(mayBeRunningElsewhere(now + 5_000, now)).toBe(true)
  })
})

function stubApi(): { resumePlan: () => Promise<ResumePlan> } {
  const sessions = {
    resumePlan: async (): Promise<ResumePlan> => ({ action: 'direct', cwd: '/repo' }),
    resume: async (): Promise<{ ok: true; id: string; cwd: string }> => ({
      ok: true,
      id: 'pty-1',
      cwd: '/repo'
    })
  }
  ;(globalThis as { window?: unknown }).window = { api: { sessions } }
  return sessions
}

describe('the in-flight latch (double-click dedupe)', () => {
  it('lets go of a member-row resume as soon as its row is no longer cold', async () => {
    stubApi()
    await resumeSession({ id: 'sid-member', backendId: 'claude', title: 'a session' })
    expect(resumeInFlight('sid-member')).toBe(true)
    releaseSettledResumes(new Set())
    expect(resumeInFlight('sid-member')).toBe(false)
  })

  it('holds a D5 restore across the rows push that has no row for it at all, so a second click cannot spawn a second pty', async () => {
    stubApi()
    await resumeSession({
      id: 'sid-restore',
      backendId: 'claude',
      title: 'from history',
      restore: true
    })
    expect(resumeInFlight('sid-restore')).toBe(true)
    releaseSettledResumes(new Set())
    releaseSettledResumes(new Set())
    expect(resumeInFlight('sid-restore')).toBe(true)
    releaseResume('sid-restore')
    expect(resumeInFlight('sid-restore')).toBe(false)
  })
})

describe('a session Koloft has already bound in a live tab while its row still reads cold', () => {
  it('goes to that tab and never asks for a resume plan, so the session is not attached a second time', async () => {
    const api = stubApi()
    let plans = 0
    api.resumePlan = async () => {
      plans++
      return { action: 'direct', cwd: '/repo' }
    }
    useStore.setState({
      tabs: [
        { id: 'pty-elsewhere', kind: 'claude', title: 'other', cwd: '/repo', alive: true },
        {
          id: 'pty-reattached',
          kind: 'claude',
          title: 'reattached',
          cwd: '/repo',
          sessionId: 'sid-reattached',
          alive: true
        }
      ],
      sessions: [{ tabId: 'pty-reattached', sessionId: 'sid-reattached', alive: true }] as never,
      activeTabId: 'pty-elsewhere'
    })

    await resumeSession({ id: 'sid-reattached', backendId: 'claude', title: 'reattached' })

    expect(useStore.getState().activeTabId).toBe('pty-reattached')
    expect(plans).toBe(0)
    useStore.setState({ tabs: [], sessions: [] })
  })

  it('a session record still naming a tab the window no longer has does not swallow the resume', async () => {
    const api = stubApi()
    let plans = 0
    api.resumePlan = async () => {
      plans++
      return { action: 'unavailable', reason: 'not-found' }
    }
    useStore.setState({
      tabs: [],
      sessions: [{ tabId: 'pty-gone', sessionId: 'sid-stale', alive: true }] as never
    })

    await resumeSession({ id: 'sid-stale', backendId: 'claude', title: 'stale' })

    expect(plans).toBe(1)
    useStore.setState({ sessions: [] })
  })
})

describe('the click-time placeholder: the store holds the target before the first IPC, so a slow plan never reads as a hang', () => {
  it('is up from the click until the tab lands, and gone the moment it does', async () => {
    const api = stubApi()
    let answer!: (p: ResumePlan) => void
    api.resumePlan = () => new Promise<ResumePlan>((r) => (answer = r))
    const done = resumeSession({ id: 'sid-slow', backendId: 'claude', title: 'Slow to plan' })
    expect(useStore.getState().resumeLaunch).toEqual({ id: 'sid-slow', title: 'Slow to plan' })
    answer({ action: 'direct', cwd: '/repo' })
    await done
    expect(useStore.getState().resumeLaunch).toBeNull()
    expect(useStore.getState().activeTabId).toBe('pty-1')
    releaseResume('sid-slow')
  })

  it('comes down when the resume ends without a tab (failed plan)', async () => {
    const api = stubApi()
    api.resumePlan = () => Promise.reject(new Error('ipc down'))
    await resumeSession({ id: 'sid-fail', backendId: 'claude', title: 'Never lands' })
    expect(useStore.getState().resumeLaunch).toBeNull()
  })
})

describe('a rebuild that fails', () => {
  it('says why, and offers the resume in the workspace the row sits in, not the deleted worktree the request ran from', async () => {
    const api = stubApi() as unknown as { resume: () => Promise<unknown> }
    api.resume = async () => ({ ok: false, code: 'rebuild-failed', reason: 'fatal: no room' })
    useStore.setState({
      workspaceRows: [{ workspace: { path: '/repo' }, rows: [{ id: target.id }] }] as never,
      resumeDialog: null
    })
    await runResume(target, {
      ...rebuildRequest(target, rebuildPlan),
      cwd: '/repo/.claude/worktrees/session-tab'
    })
    expect(useStore.getState().resumeDialog).toEqual({
      kind: 'escape',
      target,
      worktreeName: 'session-tab',
      cwd: '/repo',
      reason: 'fatal: no room'
    })
    useStore.setState({ workspaceRows: [], resumeDialog: null })
  })
})

describe('resumeFailureMessage', () => {
  it('keeps the vanished-folder wording distinct from a generic failure', () => {
    expect(resumeFailureMessage({ ok: false, code: 'cwd-missing' })).toBe(
      'Folder is gone — cannot resume here'
    )
    expect(resumeFailureMessage({ ok: false, code: 'invalid-args' })).toBe('Resume failed')
    expect(resumeFailureMessage({ ok: false, code: 'rebuild-failed' })).toBe('Resume failed')
  })

  it("gives the agent's own reason, or a generic failure when it gave none", () => {
    expect(resumeFailureMessage({ ok: false, code: 'backend', message: 'No account' })).toBe(
      'No account'
    )
    expect(resumeFailureMessage({ ok: false, code: 'backend', message: '' })).toBe('Resume failed')
  })
})
