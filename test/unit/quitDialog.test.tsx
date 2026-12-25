// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { QuitDialog } from '../../src/renderer/src/components/CloseSessionDialog'
import { useStore } from '../../src/renderer/src/store'
import type { QuitQuestion } from '../../src/shared/types'

let told: string[]

beforeEach(() => {
  told = []
  ;(window as unknown as { api: unknown }).api = {
    app: {
      approveQuit: (sessionsRunOn: boolean) =>
        told.push(sessionsRunOn ? 'keep running & quit' : 'stop all & quit'),
      declineQuit: () => told.push('do not quit')
    }
  }
})
afterEach(() => {
  cleanup()
  useStore.getState().setQuitAsked(null)
})

function asked(about: Partial<QuitQuestion> = {}, beforeQuitting?: () => void): string {
  render(<QuitDialog />)
  act(() =>
    useStore.getState().setQuitAsked({
      sessions: [
        { title: 'Fix the tests', work: 'working' },
        { title: 'Tidy up', work: 'approval' },
        { title: 'Serve it', work: 'background' }
      ],
      terminals: ['npm test'],
      stopEitherWay: [],
      remoteSessionsOpen: false,
      someNotBackYet: false,
      ...about,
      beforeQuitting
    })
  )
  return document.querySelector('.modal')!.textContent!
}

const buttons = (): string[] => screen.getAllByRole('button').map((b) => b.textContent!)

describe('the “Quit Koloft?” question', () => {
  it('lists what has work in hand and offers Cancel, stopping all, and keeping it running, which Enter picks', () => {
    const said = asked()
    for (const line of [
      'Quit Koloft?',
      'Fix the tests · working',
      'Tidy up · waiting for approval',
      'Serve it · background command running',
      'npm test · terminal'
    ])
      expect(said).toContain(line)
    expect(buttons()).toEqual(['Cancel', 'Stop all & quit', 'Keep running & quit'])
    expect(document.activeElement?.textContent).toBe('Keep running & quit')
    fireEvent.click(document.activeElement!)
    expect(told).toEqual(['keep running & quit'])
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('goes away with Esc and leaves Koloft open, and stops all when asked to', () => {
    asked()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(told).toEqual(['do not quit'])
    expect(screen.queryByRole('button')).toBeNull()
    cleanup()
    asked()
    fireEvent.click(screen.getByRole('button', { name: 'Stop all & quit' }))
    expect(told).toEqual(['do not quit', 'stop all & quit'])
  })

  it('throws away what the owner chose to discard only once told to quit, before Koloft goes; Cancel leaves it', () => {
    for (const [button, heard] of [
      ['Cancel', ['do not quit']],
      ['Stop all & quit', ['discard', 'stop all & quit']],
      ['Keep running & quit', ['discard', 'keep running & quit']]
    ] as const) {
      told = []
      asked({}, () => told.push('discard'))
      fireEvent.click(screen.getByRole('button', { name: button }))
      expect(told).toEqual(heard)
      cleanup()
    }
  })

  it('says which agent’s sessions stop either way, and that sessions on other machines are not stopped, only when there are any', () => {
    expect(asked()).not.toMatch(/either way|remote machines/)
    cleanup()
    const said = asked({ stopEitherWay: ['Codex'], remoteSessionsOpen: true })
    expect(said).toMatch(/Codex sessions on this Mac stop either way/)
    expect(said).toMatch(/remote machines are not stopped/)
  })

  it('says that stopping all also stops sessions left running that are not back in a tab yet, only when there are any', () => {
    const line = 'Stop all also stops sessions you left running that are not back in a tab yet.'
    expect(asked()).not.toContain(line)
    cleanup()
    expect(asked({ someNotBackYet: true })).toContain(line)
  })
})
