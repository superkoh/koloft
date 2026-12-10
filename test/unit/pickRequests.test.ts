import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { answerPickRequest, PICKED_SECRET_FILE_PREFIX } from '../../src/main/pickRequests'
import { passOf } from '../../src/main/tabPass'

const TAB = 'tab-1'
const SECRET = 'sk-handed-over'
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

beforeEach(() => {
  pickDir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-picks-'))
  picked = 0
})

afterEach(() => fs.rmSync(pickDir, { recursive: true, force: true }))

describe('a request for the account of a start gets the sign-in only when it proves its tab', () => {
  it('with the tab’s pass: the answer, and the sign-in in a file only its owner can read', async () => {
    await answerPickRequest(pickDir, 'req-a1.json', { tabId: TAB, pass: passOf(TAB) }, deps)
    expect(reply('a1')).toEqual({ account: 'acct1', kind: 'oauth' })
    expect(handed('a1')).toBe(SECRET)
    expect(fs.statSync(path.join(pickDir, `${PICKED_SECRET_FILE_PREFIX}a1`)).mode & 0o777).toBe(
      0o600
    )
  })

  for (const [why, pass] of [
    ['no pass', undefined],
    ['another tab’s pass', passOf('tab-2')],
    ['a made-up pass', 'f'.repeat(64)]
  ] as const) {
    it(`with ${why}: an empty answer, no account picked and no sign-in handed out`, async () => {
      await answerPickRequest(pickDir, 'req-b1.json', { tabId: TAB, pass }, deps)
      expect(reply('b1')).toEqual({})
      expect(handed('b1')).toBeUndefined()
      expect(picked).toBe(0)
    })
  }
})
