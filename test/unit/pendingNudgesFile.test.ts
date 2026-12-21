import fs from 'fs'
import path from 'path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { app } from 'electron'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-pending-nudges-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

afterAll(() => fs.rmSync(app.getPath('userData'), { recursive: true, force: true }))

import { BackgroundFile } from '../../src/main/backgroundFile'
import {
  flushPendingNudges,
  loadLastRunPendingNudges,
  savePendingNudges
} from '../../src/main/pendingNudgesFile'

const savedFile = (): string => path.join(app.getPath('userData'), 'pending-nudges.json')

describe('the sessions still to look at after a Koloft restart', () => {
  it('the plain list an installed Koloft saved before an update still loads as the sessions owed a nudge, none of them counted as having replied to its starter', () => {
    fs.writeFileSync(savedFile(), JSON.stringify(['sid-1', 'sid-2']))
    expect(loadLastRunPendingNudges()).toEqual({
      owed: ['sid-1', 'sid-2'],
      repliedToItsStarter: []
    })
  })

  it('what one run saves, the sessions owed a nudge and the helpers among them whose reply is with their starter, is what the next run loads', async () => {
    savePendingNudges(['helper-a', 'helper-b', 'other'], ['helper-a'])
    flushPendingNudges()
    await BackgroundFile.whenAllWritten()
    expect(loadLastRunPendingNudges()).toEqual({
      owed: ['helper-a', 'helper-b', 'other'],
      repliedToItsStarter: ['helper-a']
    })
  })
})
