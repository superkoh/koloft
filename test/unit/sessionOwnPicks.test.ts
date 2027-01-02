import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { BackgroundFile } from '../../src/main/backgroundFile'
import { SessionOwnPicks } from '../../src/main/sessionOwnPicks'

let home: string
beforeEach(() => (home = fs.mkdtempSync(path.join(os.tmpdir(), 'own-picks-'))))
afterEach(async () => {
  await BackgroundFile.whenAllWritten()
  fs.rmSync(home, { recursive: true, force: true })
})

it('a session shown by a running tab and by an ended one is remembered with what the running one runs on, whichever comes first', () => {
  const running = {
    backendId: 'claude',
    sessionId: 's1',
    ownPick: { effort: 'max' },
    alive: true
  } as const
  const ended = { ...running, ownPick: { effort: 'low' }, alive: false } as const
  const picks = new SessionOwnPicks(path.join(home, 'picks.json'))
  picks.note([running, ended])
  expect(picks.of('claude', 's1')).toEqual({ effort: 'max' })
  picks.note([ended, running])
  expect(picks.of('claude', 's1')).toEqual({ effort: 'max' })
  picks.flushSync()
})
