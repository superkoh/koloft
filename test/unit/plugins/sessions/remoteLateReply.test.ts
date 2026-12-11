import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { encodeCwd } from '@shared/cwdKey'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-run-state-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

let trackerWiredAsTheAppWiresIt: typeof import('../../helpers/claudeRunState').trackerWiredAsTheAppWiresIt
let home: string

const RESUME_AFTER_STOP_SHORTENED_MS = 500
const PAST_THE_TIME_A_REPLY_AFTER_A_STOP_MEANS_A_NEW_TURN_MS = RESUME_AFTER_STOP_SHORTENED_MS + 400
const TURN_TEXT_WAIT_SHORTENED_BUT_LONGER_THAN_THAT_MS = 1500

beforeAll(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-late-reply-home-'))
  process.env.HOME = home
  process.env.KOLOFT_RESUME_AFTER_STOP_MS = String(RESUME_AFTER_STOP_SHORTENED_MS)
  process.env.KOLOFT_TURN_TEXT_WAIT_MS = String(TURN_TEXT_WAIT_SHORTENED_BUT_LONGER_THAN_THAT_MS)
  ;({ trackerWiredAsTheAppWiresIt } = await import('../../helpers/claudeRunState'))
})

afterAll(() => {
  fs.rmSync(home, { recursive: true, force: true })
})

const A_TURN_FROM_BEFORE_THE_BIND = new Date(Date.UTC(2026, 9, 3, 4, 29)).toISOString()

const record = (type: 'user' | 'assistant', content: unknown, at?: string): string =>
  JSON.stringify({
    type,
    isSidechain: false,
    timestamp: at ?? new Date().toISOString(),
    ...(type === 'user' && { origin: { kind: 'human' } }),
    message: { role: type, content }
  }) + '\n'

describe('a remote tab whose Stop reaches the Mac before its turn’s lines', () => {
  it('stays done when the prompt reaches the mirror in one pull and the reply in a later one, past the time after which a reply after a Stop means a new turn', async () => {
    const sid = '14141414-1414-4141-8141-141414141414'
    const cwd = '/home/koh/app'
    const mirror = path.join(home, 'remote', 'devbox', 'projects')
    const file = path.join(mirror, encodeCwd(cwd), sid + '.jsonl')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(
      file,
      record('user', 'earlier question', A_TURN_FROM_BEFORE_THE_BIND) +
        record('assistant', [{ type: 'text', text: 'earlier answer' }], A_TURN_FROM_BEFORE_THE_BIND)
    )
    const tracker = trackerWiredAsTheAppWiresIt()
    const replies: string[] = []
    tracker.on('turn-ended', (e) => replies.push(e.turn.reply))
    const status = (): string | undefined => tracker.list().find((x) => x.tabId === 'tabRT')?.status
    try {
      tracker.track('tabRT', cwd, { host: 'devbox', projectsRoot: mirror, tmuxName: `k-${sid}` })
      tracker.bindSession('tabRT', file, sid, cwd)
      await expect
        .poll(() => tracker.list().find((x) => x.tabId === 'tabRT')?.title)
        .toBe('earlier question')
      tracker.receive('tabRT', { type: 'prompt' })
      await expect.poll(status).toBe('working')
      tracker.receive('tabRT', { type: 'stop' })
      await expect.poll(status).not.toBe('working')

      fs.appendFileSync(file, record('user', 'hello'))
      await new Promise((r) =>
        setTimeout(r, PAST_THE_TIME_A_REPLY_AFTER_A_STOP_MEANS_A_NEW_TURN_MS)
      )
      fs.appendFileSync(file, record('assistant', [{ type: 'text', text: 'Hi.' }]))
      await expect
        .poll(() => replies, { timeout: TURN_TEXT_WAIT_SHORTENED_BUT_LONGER_THAN_THAT_MS * 4 })
        .toEqual(['Hi.'])
      expect(status()).not.toBe('working')
    } finally {
      tracker.untrack('tabRT')
    }
  })

  it('a freshly started remote session whose first turn timestamp is earlier than when SessionStart reached the Mac still emits turn-ended when its lines arrive', async () => {
    const sid = '15151515-1515-4151-8151-151515151515'
    const cwd = '/home/koh/app'
    const mirror = path.join(home, 'remote', 'devbox', 'projects')
    const file = path.join(mirror, encodeCwd(cwd), sid + '.jsonl')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tracker = trackerWiredAsTheAppWiresIt()
    const replies: string[] = []
    tracker.on('turn-ended', (e) => replies.push(e.turn.reply))
    try {
      tracker.track('tabFresh', cwd, { host: 'devbox', projectsRoot: mirror, tmuxName: `k-${sid}` })
      const slightlyBeforeBind = new Date(Date.now() - 2_000).toISOString()
      tracker.bindSession('tabFresh', file, sid, cwd, '', 'startup')
      tracker.receive('tabFresh', { type: 'prompt' })
      tracker.receive('tabFresh', { type: 'stop' })
      await new Promise((r) => setTimeout(r, 50))

      fs.writeFileSync(
        file,
        record('user', 'run the nightly job', slightlyBeforeBind) +
          record('assistant', [{ type: 'text', text: 'Done.' }], slightlyBeforeBind)
      )
      await expect
        .poll(() => replies, { timeout: TURN_TEXT_WAIT_SHORTENED_BUT_LONGER_THAN_THAT_MS * 4 })
        .toEqual(['Done.'])
    } finally {
      tracker.untrack('tabFresh')
    }
  })

  it('a freshly started remote session whose first turn is already in the mirror before SessionStart binds still emits turn-ended when Stop arrives', async () => {
    const sid = '16161616-1616-4161-8161-161616161616'
    const cwd = '/home/koh/app'
    const mirror = path.join(home, 'remote', 'devbox', 'projects')
    const file = path.join(mirror, encodeCwd(cwd), sid + '.jsonl')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const slightlyBeforeBind = new Date(Date.now() - 2_000).toISOString()
    fs.writeFileSync(
      file,
      record('user', 'run the nightly job', slightlyBeforeBind) +
        record('assistant', [{ type: 'text', text: 'Done.' }], slightlyBeforeBind)
    )
    const tracker = trackerWiredAsTheAppWiresIt()
    const replies: string[] = []
    tracker.on('turn-ended', (e) => replies.push(e.turn.reply))
    try {
      tracker.track('tabFreshEarly', cwd, {
        host: 'devbox',
        projectsRoot: mirror,
        tmuxName: `k-${sid}`
      })
      tracker.bindSession('tabFreshEarly', file, sid, cwd, '', 'startup')
      tracker.receive('tabFreshEarly', { type: 'prompt' })
      await new Promise((r) => setTimeout(r, 50))
      tracker.receive('tabFreshEarly', { type: 'stop' })

      await expect
        .poll(() => replies, { timeout: TURN_TEXT_WAIT_SHORTENED_BUT_LONGER_THAN_THAT_MS * 4 })
        .toEqual(['Done.'])
    } finally {
      tracker.untrack('tabFreshEarly')
    }
  })
})
