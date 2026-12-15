import { describe, it, expect, vi } from 'vitest'
import fs from 'fs'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-run-state-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

import {
  TURN_TEXT_WAIT_SHORTENED_MS,
  newTracker,
  makeWorkspace,
  writeJsonl,
  useSessionTrackers
} from './helpers/sessionTracker'

useSessionTrackers()

const prompt = (ms: number): unknown => ({
  type: 'user',
  origin: { kind: 'human' },
  isSidechain: false,
  timestamp: new Date(ms).toISOString(),
  message: { role: 'user', content: 'Reply with the single word: ok' }
})
const answer = (ms: number): unknown => ({
  type: 'assistant',
  isSidechain: false,
  timestamp: new Date(ms).toISOString(),
  message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] }
})
const line = (o: unknown): string => JSON.stringify(o) + '\n'
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const STOP_BEFORE_REPLY_LANDS_MS = 80

const cases = [
  { name: 'nothing on disk at bind', tab: 'tabNone', sid: '7c7c7c7c-7c7c-4c7c-8c7c-7c7c7c7c7c7c' },
  { name: 'prompt on disk at bind', tab: 'tabPrompt', sid: '7b7b7b7b-7b7b-4b7b-8b7b-7b7b7b7b7b7b' },
  {
    name: 'prompt and reply on disk at bind, Stop already in the log',
    tab: 'tabBoth',
    sid: '7a7a7a7a-7a7a-4a7a-8a7a-7a7a7a7a7a7a'
  }
]

describe('probe 3518: a fresh local first turn, Stop hook 80 ms before the reply line lands', () => {
  for (const c of cases) {
    it(c.name, async () => {
      const cwd = makeWorkspace({})
      const tracker = newTracker()
      const ended: { said: string[]; reply: string }[] = []
      tracker.on('turn-ended', (e) =>
        ended.push({ said: e.turn.said.map((l) => l.text), reply: e.turn.reply })
      )
      tracker.track(c.tab, cwd)
      const t0 = Date.now() - 2000
      const onDisk =
        c.tab === 'tabNone'
          ? []
          : c.tab === 'tabPrompt'
            ? [prompt(t0)]
            : [prompt(t0), answer(t0 + 900)]
      const file = writeJsonl(cwd, c.sid, onDisk)
      tracker.bindSession(c.tab, file, c.sid, cwd, '', 'startup')
      if (c.tab === 'tabNone') fs.appendFileSync(file, line(prompt(Date.now())))
      tracker.receive(c.tab, { type: 'prompt' } as never)
      await sleep(300)
      tracker.receive(c.tab, { type: 'stop' } as never)
      await sleep(STOP_BEFORE_REPLY_LANDS_MS)
      if (c.tab !== 'tabBoth') fs.appendFileSync(file, line(answer(Date.now())))
      const statuses: string[] = []
      for (let i = 0; i < 12; i++) {
        await sleep((TURN_TEXT_WAIT_SHORTENED_MS * 4 + 3000) / 12)
        const s = tracker.list().find((x) => x.tabId === c.tab)?.status ?? '?'
        if (statuses[statuses.length - 1] !== s) statuses.push(s)
      }
      console.log(
        `RESULT ${c.name}: turn-ended ${JSON.stringify(ended)}; row status ${statuses.join(' -> ')}`
      )
      expect(true).toBe(true)
    })
  }
})
