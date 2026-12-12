import { describe, it, expect } from 'vitest'
import { parkedItemName, waitedOnItemName } from '../../src/shared/backgroundItem'
import { stillWaitingOn } from '../../src/shared/cronHistory'

describe('what a scheduled run left open says it still waits on', () => {
  it('names a checked command a command, so the line never reads "waiting on waiting"', () => {
    const item = { kind: 'waiter' as const, label: 'tail -f x.log' }
    expect(stillWaitingOn(waitedOnItemName(item))).toBe('still waiting on command · tail -f x.log')
    expect(parkedItemName(item)).toBe('waiting · tail -f x.log')
  })

  it('names other background work as the sidebar card does', () => {
    const item = { kind: 'monitor' as const, label: 'tail -f bot.log' }
    expect(waitedOnItemName(item)).toBe(parkedItemName(item))
  })
})
