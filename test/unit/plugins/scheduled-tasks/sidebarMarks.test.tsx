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

describe('the scheduled-job mark on a sidebar row', () => {
  it('says on hover that a scheduled job started the session', () => {
    const { container } = render(<CronMark />)
    expect(container.querySelector('.ws-tab-cron')?.getAttribute('title')).toBe(
      'started by a scheduled job'
    )
  })
})
