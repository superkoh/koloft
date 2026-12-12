import { describe, it, expect } from 'vitest'
import { waitedOnItemName } from '../../src/shared/backgroundItem'
import { stillWaitingOn } from '../../src/shared/cronHistory'

describe('what a scheduled run left open says it still waits on', () => {
  it('names a quiet command the session was told to check, never "waiting on waiting"', () => {
    const line = stillWaitingOn(waitedOnItemName({ kind: 'waiter', label: 'tail -f x.log' }))
    expect(line).not.toContain('waiting on waiting')
    expect(line).toContain('tail -f x.log')
  })
})
