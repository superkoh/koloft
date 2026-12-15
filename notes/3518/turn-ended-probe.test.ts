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

describe('probe 3518: a fresh local first turn whose prompt line is on disk before the bind', () => {
  for (const replyBeforeBind of [false, true]) {
    it(`reply ${replyBeforeBind ? 'also before' : 'after'} the bind`, async () => {
      const cwd = makeWorkspace({})
      const tracker = newTracker()
      const ended: { said: string[]; reply: string }[] = []
      tracker.on('turn-ended', (e) =>
        ended.push({ said: e.turn.said.map((l) => l.text), reply: e.turn.reply })
      )
      const tab = replyBeforeBind ? 'tabBoth' : 'tabPromptOnly'
      tracker.track(tab, cwd)
      const sid = replyBeforeBind
        ? '7a7a7a7a-7a7a-4a7a-8a7a-7a7a7a7a7a7a'
        : '7b7b7b7b-7b7b-4b7b-8b7b-7b7b7b7b7b7b'
      const before = Date.now() - 200
      const file = writeJsonl(
        cwd,
        sid,
        replyBeforeBind ? [prompt(before), answer(before + 100)] : [prompt(before)]
      )
      tracker.bindSession(tab, file, sid, cwd, '', 'startup')
      tracker.receive(tab, { type: 'prompt' } as never)
      await new Promise((r) => setTimeout(r, 300))
      if (!replyBeforeBind) fs.appendFileSync(file, JSON.stringify(answer(Date.now())) + '\n')
      await new Promise((r) => setTimeout(r, 700))
      tracker.receive(tab, { type: 'stop' } as never)
      await new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 4 + 500))
      console.log(`RESULT replyBeforeBind=${replyBeforeBind}: ${JSON.stringify(ended)}`)
      expect(true).toBe(true)
    })
  }
})
