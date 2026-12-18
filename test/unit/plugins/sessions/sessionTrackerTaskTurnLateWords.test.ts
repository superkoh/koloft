import { describe, it, vi } from 'vitest'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-run-state-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

import {
  HANG_NOT_LATENCY_BUDGET_FOR_A_LOADED_CI_MS,
  newTracker,
  makeWorkspace,
  writeJsonl,
  waitFor,
  saidNow,
  taskTurnsWhoseOnlyWordsLandAfterTheirStop,
  useSessionTrackers
} from '../../helpers/sessionTracker'

const THE_WAIT_FOR_A_TURNS_LAST_WORDS_OUTLASTS_ANY_READ_OF_THEM_MS =
  HANG_NOT_LATENCY_BUDGET_FOR_A_LOADED_CI_MS

useSessionTrackers(THE_WAIT_FOR_A_TURNS_LAST_WORDS_OUTLASTS_ANY_READ_OF_THEM_MS)

// CC§2 CC§8
describe('SessionTracker — a local turn Claude Code opens for a finished background task', () => {
  const lastWordsLateBy: [string, number][] = [
    ['a few tens of milliseconds', 40],
    ['half a second, the latest Claude Code was measured writing them', 500]
  ]

  lastWordsLateBy.forEach(([late, lateMs], n) =>
    it(`whose only words land ${late} after its Stop ends once with them as its reply, and the next such turn ends with its own`, async () => {
      const cwd = makeWorkspace({})
      const tracker = newTracker()
      const tab = `tabTaskLate${n}`
      tracker.track(tab, cwd)
      const sid = `52410000-000${n}-4000-8222-222222222222`
      const earlier = '2026-10-03T04:29:01.000Z'
      const file = writeJsonl(cwd, sid, [
        {
          type: 'user',
          origin: { kind: 'human' },
          isSidechain: false,
          timestamp: earlier,
          message: { role: 'user', content: 'earlier question' }
        },
        { ...(saidNow({ type: 'text', text: 'earlier' }) as object), timestamp: earlier }
      ])
      tracker.bindSession(tab, file, sid, cwd)
      await waitFor(tracker, (x) => x.tabId === tab && x.title === 'earlier question')
      await taskTurnsWhoseOnlyWordsLandAfterTheirStop(tracker, tab, file, lateMs)
    })
  )
})
