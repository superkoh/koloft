import { describe, expect, it } from 'vitest'
import { RepliesOwed } from '../../../../src/plugins/sessions/main/repliesOwed'

const turn = { reply: 'Done.', said: [] }

describe('RepliesOwed', () => {
  it('a tab forgotten before it replied owes nothing any more: its next turn pays no listener and no session', () => {
    const owed = new RepliesOwed()
    const heard: string[] = []
    const paid: string[] = []
    owed.oweListener('t1', (reply) => void heard.push(reply))
    owed.oweSession('t1', { owner: 'butler' })
    owed.forget('t1')
    expect(owed.owesSession('t1', 'butler')).toBe(false)
    expect(owed.turnEnded('t1', turn, (owner) => paid.push(owner) > 0)).toBe(false)
    expect([heard, paid]).toEqual([[], []])
  })
})
