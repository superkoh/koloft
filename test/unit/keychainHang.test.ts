import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-keychain-hang-'))
  return {
    app: { getPath: () => base, getName: () => 'koloft', isPackaged: false },
    safeStorage: {
      encryptStringAsync: async (text: string) => Buffer.from(text, 'utf8'),
      decryptStringAsync: async (sealed: Buffer) => ({
        result: Buffer.from(sealed).toString('utf8'),
        shouldReEncrypt: false
      })
    }
  }
})

import { keychainRead } from '../../src/main/accounts'

const SECURITY_CAP_AND_A_SLOW_RUNNER_MS = 14_000

let fakeBin: string
let pathBefore: string | undefined

beforeAll(() => {
  delete process.env.KOLOFT_TEST_BACKGROUND
  fakeBin = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-hanging-security-'))
  fs.writeFileSync(
    path.join(fakeBin, 'security'),
    `#!/bin/sh\necho $$ > "${fakeBin}/pid"\nexec sleep 60\n`,
    { mode: 0o755 }
  )
  pathBefore = process.env.PATH
  process.env.PATH = `${fakeBin}:${pathBefore}`
})

afterAll(() => {
  process.env.PATH = pathBefore
  fs.rmSync(fakeBin, { recursive: true, force: true })
})

describe('a Keychain that never answers', () => {
  it('a read gives up within its cap and reads as none, leaving no security process behind', async () => {
    const t0 = Date.now()
    expect(await keychainRead('oauth', 'bravo')).toBeNull()
    expect(Date.now() - t0).toBeLessThan(SECURITY_CAP_AND_A_SLOW_RUNNER_MS)
    const pid = Number(fs.readFileSync(path.join(fakeBin, 'pid'), 'utf8'))
    expect(() => process.kill(pid, 0)).toThrow()
  }, 20_000)
})
