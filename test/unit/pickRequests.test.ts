import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
  answerPickRequest,
  PICKED_SECRET_FILE_PREFIX,
  removeSecretsLeftInPicks
} from '../../src/main/pickRequests'
import { passOf, TAB_PASS_ENV } from '../../src/main/tabPass'

const TAB = 'tab-1'
const SECRET = 'sk-handed-over'
const A_MINUTE_MS = 60_000
let pickDir: string
let picked: number

const deps = {
  resumeSessionIdOf: (tabId: string) => (tabId === TAB ? {} : undefined),
  pick: async () => {
    picked++
    return { answer: { account: 'acct1', kind: 'oauth' }, secret: SECRET }
  }
}

const reply = (id: string): unknown =>
  JSON.parse(fs.readFileSync(path.join(pickDir, `res-${id}.json`), 'utf8'))
const handed = (id: string): string | undefined => {
  const f = path.join(pickDir, `${PICKED_SECRET_FILE_PREFIX}${id}`)
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : undefined
}

const asked = (id: string): string => {
  fs.writeFileSync(path.join(pickDir, `req-${id}.json`), '{}')
  return `req-${id}.json`
}

beforeEach(() => {
  pickDir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-picks-'))
  picked = 0
})

afterEach(() => fs.rmSync(pickDir, { recursive: true, force: true }))

describe('a request for the account of a start gets the sign-in only when it proves its tab', () => {
  it('with the tab’s pass: the answer, and the sign-in in a file only its owner can read', async () => {
    await answerPickRequest(pickDir, asked('a1'), { tabId: TAB, pass: passOf(TAB) }, deps)
    expect(reply('a1')).toEqual({ account: 'acct1', kind: 'oauth' })
    expect(handed('a1')).toBe(SECRET)
    expect(fs.statSync(path.join(pickDir, `${PICKED_SECRET_FILE_PREFIX}a1`)).mode & 0o777).toBe(
      0o600
    )
  })

  it('with the tab’s pass, but the shim already gave up and left: no sign-in is written', async () => {
    const req = asked('a2')
    fs.rmSync(path.join(pickDir, req))
    await answerPickRequest(pickDir, req, { tabId: TAB, pass: passOf(TAB) }, deps)
    expect(handed('a2')).toBeUndefined()
  })

  for (const [why, pass] of [
    ['no pass', undefined],
    ['another tab’s pass', passOf('tab-2')],
    ['a made-up pass', 'f'.repeat(64)]
  ] as const) {
    it(`with ${why}: a refusal naming the tab pass, no account picked and no sign-in handed out`, async () => {
      await answerPickRequest(pickDir, asked('b1'), { tabId: TAB, pass }, deps)
      expect(reply('b1')).toEqual({ refused: expect.stringContaining(TAB_PASS_ENV) })
      expect(handed('b1')).toBeUndefined()
      expect(picked).toBe(0)
    })
  }
})

describe('a sign-in a shim never took does not stay on disk', () => {
  it('one older than a shim waits for it is removed, one just handed over is kept', () => {
    const left = path.join(pickDir, `${PICKED_SECRET_FILE_PREFIX}old`)
    const fresh = path.join(pickDir, `${PICKED_SECRET_FILE_PREFIX}new`)
    fs.writeFileSync(left, SECRET, { mode: 0o600 })
    fs.writeFileSync(fresh, SECRET, { mode: 0o600 })
    const aMinuteAgo = new Date(Date.now() - 60_000)
    fs.utimesSync(left, aMinuteAgo, aMinuteAgo)
    removeSecretsLeftInPicks(pickDir)
    expect(fs.existsSync(left)).toBe(false)
    expect(fs.existsSync(fresh)).toBe(true)
  })

  it('one a run that ended just before this start handed over is removed later in this run, not left for a later start', () => {
    const fromTheRunBefore = path.join(pickDir, `${PICKED_SECRET_FILE_PREFIX}crashed`)
    fs.writeFileSync(fromTheRunBefore, SECRET, { mode: 0o600 })
    vi.useFakeTimers()
    try {
      removeSecretsLeftInPicks(pickDir)
      expect(fs.existsSync(fromTheRunBefore)).toBe(true)
      vi.advanceTimersByTime(A_MINUTE_MS)
      expect(fs.existsSync(fromTheRunBefore)).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})
