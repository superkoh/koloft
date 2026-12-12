// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import {
  CronMark,
  startedByAJob
} from '../../../../src/plugins/scheduled-tasks/renderer/sidebarMarks'
import type { CronJob, SessionRow } from '../../../../src/shared/types'

afterEach(cleanup)

const WS = '/ws'

const job = (name: string): CronJob => ({
  id: name,
  workspacePath: WS,
  name,
  task: 'do it',
  schedule: { kind: 'after', n: 2, unit: 'hours' },
  permission: 'same',
  enabled: true,
  createdAt: 0,
  history: []
})

const rowIn = (worktree: string): Pick<SessionRow, 'id' | 'worktree'> => ({
  id: 'session-of-' + worktree,
  worktree
})

describe('which sidebar rows a scheduled job started', () => {
  const started = startedByAJob({
    jobs: [job('agent 对齐'), job('推进所有 issue')],
    live: [],
    folders: {},
    notes: {}
  })

  it("marks a session in a job's own run folder", () => {
    expect(started(WS, rowIn('agent-261211-0700'), undefined)).toBe(true)
    expect(started(WS, rowIn('issue-261211-0500-2'), undefined)).toBe(true)
  })

  it("leaves alone a session whose worktree only begins with the words left of a job's name", () => {
    expect(started(WS, rowIn('agent-decoupling'), undefined)).toBe(false)
    expect(started(WS, rowIn('issue-3301'), undefined)).toBe(false)
  })
})

describe("rows a job's History names as its runs", () => {
  const renamed: CronJob = {
    ...job('nightly report'),
    history: [
      { dueAt: 1, state: 'closed', sessionId: 'ran-in-the-folder' },
      { dueAt: 2, state: 'closed', worktree: 'nightly-261211-1650' },
      { dueAt: 3, state: 'closed', worktree: 'a-long-name-cut-short-261211-1651-4e9f' }
    ]
  }
  const started = startedByAJob({ jobs: [renamed], live: [], folders: {}, notes: {} })

  it('marks a closed run that ran in the workspace folder itself, by its session id', () => {
    expect(started(WS, { id: 'ran-in-the-folder', worktree: 'main' }, undefined)).toBe(true)
    expect(started(WS, { id: 'someone-else', worktree: 'main' }, undefined)).toBe(false)
  })

  it('marks a run folder named under an earlier name of the job, or with a shortened name', () => {
    expect(started(WS, rowIn('nightly-261211-1650'), undefined)).toBe(true)
    expect(started(WS, rowIn('a-long-name-cut-short-261211-1651-4e9f'), undefined)).toBe(true)
    expect(started('/other-ws', rowIn('nightly-261211-1650'), undefined)).toBe(false)
  })
})

describe('the scheduled-job mark on a sidebar row', () => {
  it('says on hover that a scheduled job started the session', () => {
    const { container } = render(<CronMark />)
    expect(container.querySelector('.ws-tab-cron')?.getAttribute('title')).toBe(
      'started by a scheduled job'
    )
  })
})
