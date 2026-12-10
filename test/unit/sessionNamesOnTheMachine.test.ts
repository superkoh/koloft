import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  relistWhenSessionNamesChange,
  sessionNamesHeartbeat
} from '../../src/agents/kit/main/sessionNamesOnTheMachine'

const LINE = 'names '
const SETTLE_MS = 1000
const heartbeat = sessionNamesHeartbeat(LINE, 'true')

function watching(relistsOnItsFirstAnswer: boolean): {
  answer: (host: string, sum: string | null) => void
  relisted: string[]
} {
  const relisted: string[] = []
  const answered = relistWhenSessionNamesChange({
    heartbeat,
    settleMs: SETTLE_MS,
    relistsOnItsFirstAnswer,
    relist: (host) => relisted.push(host)
  })
  return {
    answer: (host, sum) => answered(host, sum === null ? null : ['other line', LINE + sum]),
    relisted
  }
}

describe('relisting a machine when the session names in its store change', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('relists that machine once the store has had time to list the new session, and only when its names changed', () => {
    const { answer, relisted } = watching(false)
    answer('a', '1 0')
    answer('b', '1 0')
    answer('a', '1 0')
    vi.advanceTimersByTime(SETTLE_MS)
    expect(relisted).toEqual([])
    answer('a', '2 10')
    vi.advanceTimersByTime(SETTLE_MS - 1)
    expect(relisted).toEqual([])
    vi.advanceTimersByTime(1)
    expect(relisted).toEqual(['a'])
  })

  it('relists on the first answer from a machine only when asked to', () => {
    const asked = watching(true)
    asked.answer('a', '1 0')
    vi.advanceTimersByTime(SETTLE_MS)
    expect(asked.relisted).toEqual(['a'])
  })

  it('keeps what it last saw through a heartbeat that failed, so a change made while the machine was out of reach still relists it', () => {
    const { answer, relisted } = watching(false)
    answer('a', '1 0')
    answer('a', null)
    answer('a', '2 10')
    vi.advanceTimersByTime(SETTLE_MS)
    expect(relisted).toEqual(['a'])
  })
})
