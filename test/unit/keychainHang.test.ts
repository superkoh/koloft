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

import { app } from 'electron'
import { folderGoneAfterTheFile } from './helpers/tempFolder'
import { keychainRead } from '../../src/main/accounts'
import { sealedWrite } from '../../src/main/sealedSecrets'
import { keychainService } from '../../src/shared/types'

folderGoneAfterTheFile(app.getPath('userData'))

const SHIMS_WAIT_FOR_ITS_PICK_AND_SECRET_MS = 160 * 50
const ROOM_THE_SHIM_NEEDS_AFTER_THE_READ_MS = 2_000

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
  it('a read gives up on the older entry well inside the shim’s wait for its secret, returns the sealed secret, and leaves no security process behind', async () => {
    await sealedWrite(keychainService('koloft', 'oauth'), 'bravo', 'sealed-one')
    const t0 = Date.now()
    expect(await keychainRead('oauth', 'bravo')).toBe('sealed-one')
    expect(Date.now() - t0).toBeLessThan(
      SHIMS_WAIT_FOR_ITS_PICK_AND_SECRET_MS - ROOM_THE_SHIM_NEEDS_AFTER_THE_READ_MS
    )
    const pid = Number(fs.readFileSync(path.join(fakeBin, 'pid'), 'utf8'))
    expect(() => process.kill(pid, 0)).toThrow()
  }, 20_000)
})
