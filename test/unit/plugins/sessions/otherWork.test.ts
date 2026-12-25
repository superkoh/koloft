import { describe, it, expect } from 'vitest'
import { waitsOnOtherWork, type Helper } from '../../../../src/plugins/sessions/main/otherWork'

const nobodyOwes = (): boolean => false
const noParent = (): undefined => undefined

describe('waitsOnOtherWork — what Koloft itself can see a session waiting on', () => {
  it('a Monitor it left watching for an event, or a command it kept after it was told to check what each waits for, but no other leftover: a server never ends, an idle teammate or a finished helper is waited on by no one', () => {
    const job = (kind: 'monitor' | 'waiter' | 'server' | 'teammate' | 'agent') => ({
      sessionId: 'me',
      background: [{ id: 'b', kind, label: kind, state: 'waiting' as const }]
    })
    for (const waits of ['monitor', 'waiter'] as const)
      expect(waitsOnOtherWork(job(waits), [], noParent, nobodyOwes)).toBe(true)
    for (const other of ['server', 'teammate', 'agent'] as const)
      expect(waitsOnOtherWork(job(other), [], noParent, nobodyOwes)).toBe(false)
  })

  it('a session that owes it a reply, or that it wrote to and that has not finished', () => {
    expect(waitsOnOtherWork({ sessionId: 'me' }, [], noParent, (id) => id === 'me')).toBe(true)
  })

  it('a session it started that is still working or asking, and no one else’s', () => {
    const helpers: Helper[] = [
      { sessionId: 'mine', alive: true, status: 'waiting' },
      { sessionId: 'theirs', alive: true, status: 'working' }
    ]
    const parentOf = (id: string): string | undefined =>
      ({ mine: 'me', theirs: 'other' })[id] as string | undefined
    expect(waitsOnOtherWork({ sessionId: 'me' }, helpers, parentOf, nobodyOwes)).toBe(false)
    helpers[0].status = 'approval'
    expect(waitsOnOtherWork({ sessionId: 'me' }, helpers, parentOf, nobodyOwes)).toBe(true)
  })
})
