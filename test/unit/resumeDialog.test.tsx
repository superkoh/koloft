// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { ResumeDialog } from '../../src/renderer/src/components/ResumeDialog'
import { useStore } from '../../src/renderer/src/store'

afterEach(() => {
  cleanup()
  useStore.getState().setResumeDialog(null)
})

function buttonsOffered(renamedName?: string): string[] {
  useStore.getState().setResumeDialog({
    kind: 'choose',
    target: { id: 'sid-1', backendId: 'claude', title: 'Refactor' },
    plan: {
      action: 'dialog',
      worktreePath: '/repo/.claude/worktrees/links',
      worktreeName: 'links',
      occupiedBy: 'Other run',
      resumeCwd: '/repo',
      renamedName
    }
  })
  render(<ResumeDialog />)
  return screen.getAllByRole('button').map((b) => b.textContent!)
}

describe('the dialog for resuming a session whose worktree another session is using', () => {
  it('offers a new worktree by its name, with the keyboard focus on it', () => {
    expect(buttonsOffered('links-2')).toEqual([
      'Cancel',
      'Resume in the same worktree',
      'Resume in new worktree "links-2"'
    ])
    expect(document.activeElement?.textContent).toBe('Resume in new worktree "links-2"')
  })

  it('leaves out only the new worktree when no free name is left for one, with the keyboard focus on Cancel', () => {
    expect(buttonsOffered()).toEqual(['Cancel', 'Resume in the same worktree'])
    expect(document.activeElement?.textContent).toBe('Cancel')
  })
})
