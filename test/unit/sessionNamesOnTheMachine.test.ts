import { spawnSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  relistWhenSessionNamesChange,
  sessionNamesHeartbeat
} from '../../src/agents/kit/main/sessionNamesOnTheMachine'
import { tempFolderGoneAfterTheTest } from './helpers/tempFolder'

const LINE = 'names '
const SETTLE_MS = 1000
const heartbeat = sessionNamesHeartbeat(LINE, 'true')

function watching(listing: () => boolean = () => true): {
  answer: (host: string, sum: string | null) => void
  relisted: string[]
} {
  const relisted: string[] = []
  const answered = relistWhenSessionNamesChange({
    heartbeat,
    settleMs: SETTLE_MS,
    relist: async (host, firstAnswer) => {
      relisted.push(firstAnswer ? `${host} first` : host)
      return listing()
    }
  })
  return {
    answer: (host, sum) => answered(host, sum === null ? null : ['other line', LINE + sum]),
    relisted
  }
}

describe('relisting a machine when the session names in its store change', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('lists each machine once on its first answer, saying it is the first, and again only once its names change, after the store has had time to list the new session', async () => {
    const { answer, relisted } = watching()
    answer('a', '1 0')
    answer('b', '1 0')
    await vi.advanceTimersByTimeAsync(SETTLE_MS)
    expect(relisted).toEqual(['a first', 'b first'])
    answer('a', '1 0')
    await vi.advanceTimersByTimeAsync(SETTLE_MS)
    expect(relisted).toEqual(['a first', 'b first'])
    answer('a', '2 10')
    await vi.advanceTimersByTimeAsync(SETTLE_MS - 1)
    expect(relisted).toEqual(['a first', 'b first'])
    await vi.advanceTimersByTimeAsync(1)
    expect(relisted).toEqual(['a first', 'b first', 'a'])
  })

  it('says whether any session is in the store when it lists: not while the store is missing or empty, on the first answer either, and yes while one is there', async () => {
    const store = path.join(tempFolderGoneAfterTheTest('session-names-'), 'store')
    const session = path.join(store, 'a.jsonl')
    const asks = sessionNamesHeartbeat(LINE, `find "${store}" -type f`)
    const relist = vi.fn(async (_host: string, _first: boolean, _there: boolean) => true)
    const answered = relistWhenSessionNamesChange({
      heartbeat: asks,
      settleMs: SETTLE_MS,
      relist
    })
    const beats = async (host: string): Promise<void> => {
      const { stdout } = spawnSync('/bin/sh', ['-c', asks.shell], { encoding: 'utf8' })
      answered(host, stdout.split('\n'))
      await vi.advanceTimersByTimeAsync(SETTLE_MS)
    }
    await beats('store missing')
    fs.mkdirSync(store)
    await beats('store empty')
    fs.writeFileSync(session, '')
    await beats('store empty')
    await beats('one there')
    fs.rmSync(session)
    await beats('one there')
    expect(relist.mock.calls).toEqual([
      ['store missing', true, false],
      ['store empty', true, false],
      ['store empty', false, true],
      ['one there', true, true],
      ['one there', false, false]
    ])
  })

  it('lists a machine once for changes that come before the last one has settled', async () => {
    const { answer, relisted } = watching()
    answer('a', '1 0')
    await vi.advanceTimersByTimeAsync(SETTLE_MS / 2)
    answer('a', '2 10')
    await vi.advanceTimersByTimeAsync(SETTLE_MS / 2)
    answer('a', '3 20')
    await vi.advanceTimersByTimeAsync(SETTLE_MS)
    expect(relisted).toEqual(['a'])
  })

  it('lists a machine again on its next answer when the last listing could not reach it, though its names did not change', async () => {
    let reaches = false
    const { answer, relisted } = watching(() => reaches)
    answer('a', '1 0')
    await vi.advanceTimersByTimeAsync(SETTLE_MS)
    reaches = true
    answer('a', '1 0')
    await vi.advanceTimersByTimeAsync(SETTLE_MS)
    answer('a', '1 0')
    await vi.advanceTimersByTimeAsync(SETTLE_MS)
    expect(relisted).toEqual(['a first', 'a first'])
  })

  it('keeps what it last listed through a heartbeat that failed, so a change made while the machine was out of reach still lists it', async () => {
    const { answer, relisted } = watching()
    answer('a', '1 0')
    await vi.advanceTimersByTimeAsync(SETTLE_MS)
    answer('a', null)
    answer('a', '2 10')
    await vi.advanceTimersByTimeAsync(SETTLE_MS)
    expect(relisted).toEqual(['a first', 'a'])
  })
})
