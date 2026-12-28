import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'fs'
import path from 'path'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-keychain-move-'))
  return {
    app: { getPath: () => base, getName: () => 'koloft', isPackaged: false },
    safeStorage: {
      encryptStringAsync: async (text: string) => {
        await store.sealHeldUntil
        if (store.lock.encrypt) throw new Error('Error while encrypting')
        return Buffer.from(text, 'utf8').reverse()
      },
      decryptStringAsync: async (sealed: Buffer) => {
        if (store.lock.decrypt) throw new Error('temporarily unavailable')
        const result = Buffer.from(sealed).reverse().toString('utf8')
        return { result: store.lock.decryptGarbles ? `${result}?` : result, shouldReEncrypt: false }
      }
    }
  }
})

const store = vi.hoisted(() => ({
  legacy: new Map<string, string>(),
  calls: [] as string[],
  beforeFind: undefined as undefined | ((nth: number) => Promise<void>),
  sealHeldUntil: undefined as undefined | Promise<void>,
  lock: { encrypt: false, decrypt: false, decryptGarbles: false, legacyDelete: false }
}))

vi.mock('child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('child_process')>()),
  execFile: (
    _cmd: string,
    args: string[],
    _opts: unknown,
    done: (err: Error | null, stdout: string) => void
  ) => {
    store.calls.push(args[0])
    const at = (flag: string): string => args[args.indexOf(flag) + 1]
    const key = `${at('-s')}|${at('-a')}`
    const fail = (code: number): void => done(Object.assign(new Error('security'), { code }), '')
    if (args[0] === 'find-generic-password') {
      const nth = store.calls.filter((c) => c === 'find-generic-password').length
      void (store.beforeFind?.(nth) ?? Promise.resolve()).then(() => {
        const value = store.legacy.get(key)
        if (value === undefined) fail(44)
        else done(null, `${value}\n`)
      })
      return
    }
    if (args[0] === 'delete-generic-password') {
      if (store.lock.legacyDelete) return fail(51)
      return store.legacy.delete(key) ? done(null, '') : fail(44)
    }
    fail(99)
  }
}))

import { app } from 'electron'
import { BackgroundFile } from '../../src/main/backgroundFile'
import { rereadSettingsOnNextLoad } from '../../src/main/settings'
import {
  connectorSecretRead,
  discordTokenRead,
  gitTokenRead,
  keychainDelete,
  keychainRead,
  keychainWrite,
  keyOfTheTerminalHosts,
  moveLegacySecrets,
  upsertAccountMeta
} from '../../src/main/accounts'
import { sealedRead, sealedWrite } from '../../src/main/sealedSecrets'
import { gitKeychainService, keychainService } from '../../src/shared/types'
import { folderGoneAfterTheFile } from './helpers/tempFolder'

const userData = folderGoneAfterTheFile(app.getPath('userData'))
const sealedFolder = path.join(userData, 'sealed-secrets')
const OAUTH = keychainService('koloft', 'oauth')
const olderEntry = (name: string): string | undefined => store.legacy.get(`${OAUTH}|${name}`)
const sealedFiles = (): string[] =>
  fs.existsSync(sealedFolder) ? fs.readdirSync(sealedFolder) : []
const RELEASE_A_HELD_SEAL_ANYWAY_AFTER_MS = 500
const everyMoveOfBravoDone = async (): Promise<void> => {
  upsertAccountMeta({
    name: 'bravo',
    kind: 'oauth',
    enabled: true,
    fable: 'unknown',
    status: 'ok',
    addedAt: 1
  })
  await moveLegacySecrets([], [])
}

beforeEach(async () => {
  delete process.env.KOLOFT_TEST_BACKGROUND
  delete process.env.KOLOFT_KEYCHAIN_FILE
  await BackgroundFile.whenAllWritten()
  fs.rmSync(path.join(userData, 'settings.json'), { force: true })
  rereadSettingsOnNextLoad()
  fs.rmSync(sealedFolder, { recursive: true, force: true })
  store.legacy.clear()
  store.calls.length = 0
  store.beforeFind = undefined
  store.sealHeldUntil = undefined
  Object.assign(store.lock, {
    encrypt: false,
    decrypt: false,
    decryptGarbles: false,
    legacyDelete: false
  })
})

describe('a secret Koloft stores is sealed by Koloft itself, never written through the security tool', () => {
  it('is read back from the sealed store, never runs add-generic-password, and its file holds no plain text and only its owner can read it', async () => {
    expect(await keychainWrite('oauth', 'bravo', 'sk-ant-oat01-plain')).toBe(true)
    expect(await keychainRead('oauth', 'bravo')).toBe('sk-ant-oat01-plain')
    expect(store.calls).not.toContain('add-generic-password')
    const [file] = sealedFiles()
    const full = path.join(sealedFolder, file)
    expect(fs.readFileSync(full, 'utf8')).not.toContain('sk-ant-oat01-plain')
    expect(fs.statSync(full).mode & 0o777).toBe(0o600)
    expect(fs.statSync(sealedFolder).mode & 0o777).toBe(0o700)
  })

  it('a write over an entry an older Koloft left removes that entry', async () => {
    store.legacy.set(`${OAUTH}|bravo`, 'old')
    expect(await keychainWrite('oauth', 'bravo', 'new')).toBe(true)
    expect(olderEntry('bravo')).toBeUndefined()
    expect(await keychainRead('oauth', 'bravo')).toBe('new')
  })

  it('a write the Keychain refuses reports failure and leaves an older entry as it was', async () => {
    store.legacy.set(`${OAUTH}|bravo`, 'old')
    store.lock.encrypt = true
    expect(await keychainWrite('oauth', 'bravo', 'new')).toBe(false)
    expect(olderEntry('bravo')).toBe('old')
    expect(sealedFiles()).toEqual([])
  })

  it('a sealed secret the Keychain will not open now reads as none, and is kept for when it opens', async () => {
    await keychainWrite('oauth', 'bravo', 'sealed-one')
    store.lock.decrypt = true
    expect(await keychainRead('oauth', 'bravo')).toBeNull()
    expect(sealedFiles()).toHaveLength(1)
    store.lock.decrypt = false
    expect(await keychainRead('oauth', 'bravo')).toBe('sealed-one')
  })

  it('a write whose older entry cannot be removed reports failure, as that entry would win the next read, and the secret from before is the one read afterwards, be it in that entry or already sealed', async () => {
    store.legacy.set(`${OAUTH}|bravo`, 'old')
    await keychainWrite('oauth', 'carol', 'old and sealed')
    store.lock.legacyDelete = true
    expect(await keychainWrite('oauth', 'bravo', 'new')).toBe(false)
    expect(await keychainRead('oauth', 'bravo')).toBe('old')
    expect(await keychainWrite('oauth', 'carol', 'new')).toBe(false)
    expect(await keychainRead('oauth', 'carol')).toBe('old and sealed')
    await everyMoveOfBravoDone()
  })

  it('a write made while the start-up move works on the same entry is the one kept', async () => {
    store.legacy.set(`${OAUTH}|bravo`, 'from-before')
    upsertAccountMeta({
      name: 'bravo',
      kind: 'oauth',
      enabled: true,
      fable: 'unknown',
      status: 'ok',
      addedAt: 1
    })
    const moving = moveLegacySecrets([], [])
    const writing = keychainWrite('oauth', 'bravo', 'signed-in-again')
    await Promise.all([moving, writing])
    expect(await writing).toBe(true)
    expect(olderEntry('bravo')).toBeUndefined()
    expect(await keychainRead('oauth', 'bravo')).toBe('signed-in-again')
  })

  it('a move stands down when another Koloft run sharing the folder writes the entry meanwhile', async () => {
    store.legacy.set(`${OAUTH}|bravo`, 'from-before')
    upsertAccountMeta({
      name: 'bravo',
      kind: 'oauth',
      enabled: true,
      fable: 'unknown',
      status: 'ok',
      addedAt: 1
    })
    store.beforeFind = async (nth) => {
      if (nth !== 2) return
      await sealedWrite(OAUTH, 'bravo', 'written-by-the-other-run')
      store.legacy.delete(`${OAUTH}|bravo`)
    }
    await moveLegacySecrets([], [])
    store.beforeFind = undefined
    expect(await keychainRead('oauth', 'bravo')).toBe('written-by-the-other-run')
  })

  it('a delete removes the sealed copy and an entry an older Koloft left', async () => {
    await keychainWrite('oauth', 'bravo', 'sealed-one')
    store.legacy.set(`${OAUTH}|bravo`, 'older')
    expect(await keychainDelete('oauth', 'bravo')).toBe(true)
    expect(sealedFiles()).toEqual([])
    expect(olderEntry('bravo')).toBeUndefined()
    expect(await keychainRead('oauth', 'bravo')).toBeNull()
  })
})

describe('an entry an older Koloft wrote through the security tool moves to the sealed store, so an upgrade signs nobody out', () => {
  it('is read, sealed, read back, and only then removed', async () => {
    store.legacy.set(`${OAUTH}|bravo`, 'from-before')
    expect(await keychainRead('oauth', 'bravo')).toBe('from-before')
    expect(await keychainRead('oauth', 'bravo')).toBe('from-before')
    expect(olderEntry('bravo')).toBeUndefined()
    expect(sealedFiles()).toHaveLength(1)
  })

  it('a read hands back the older entry’s secret at once, without waiting for its move, and the move is done before the next read of that entry', async () => {
    let releaseTheSeal = (): void => {}
    store.sealHeldUntil = new Promise((resolve) => (releaseTheSeal = resolve))
    const fallback = setTimeout(() => releaseTheSeal(), RELEASE_A_HELD_SEAL_ANYWAY_AFTER_MS)
    store.legacy.set(`${OAUTH}|bravo`, 'from-before')
    expect(await keychainRead('oauth', 'bravo')).toBe('from-before')
    expect(olderEntry('bravo')).toBe('from-before')
    releaseTheSeal()
    clearTimeout(fallback)
    expect(await keychainRead('oauth', 'bravo')).toBe('from-before')
    expect(olderEntry('bravo')).toBeUndefined()
  })

  it('the sealed file and its folder reach the disk before the older entry is deleted, so a power cut keeps one of them', async () => {
    fs.mkdirSync(userData, { recursive: true })
    const probe = await fs.promises.open(userData, 'r')
    const fileHandle = Object.getPrototypeOf(probe) as { sync: () => Promise<void> }
    await probe.close()
    const sync = fileHandle.sync
    const rename = fs.promises.rename
    const syncs = vi.spyOn(fileHandle, 'sync').mockImplementation(async function (this: unknown) {
      store.calls.push('sync')
      return sync.call(this)
    })
    const renames = vi
      .spyOn(fs.promises, 'rename')
      .mockImplementation(async (from: fs.PathLike, to: fs.PathLike) => {
        store.calls.push('rename')
        return rename(from, to)
      })
    try {
      store.legacy.set(`${OAUTH}|bravo`, 'from-before')
      expect(await keychainRead('oauth', 'bravo')).toBe('from-before')
      expect(await keychainRead('oauth', 'bravo')).toBe('from-before')
      expect(
        store.calls.filter((c) => ['sync', 'rename', 'delete-generic-password'].includes(c))
      ).toEqual(['sync', 'rename', 'sync', 'delete-generic-password'])
    } finally {
      syncs.mockRestore()
      renames.mockRestore()
    }
  })

  for (const [step, lock] of [
    ['sealing it fails', 'encrypt'],
    ['reading it back fails', 'decrypt'],
    ['what reads back differs', 'decryptGarbles']
  ] as const) {
    it(`when ${step}, the older entry stays, still reads, and no sealed copy is left`, async () => {
      store.legacy.set(`${OAUTH}|bravo`, 'from-before')
      store.lock[lock] = true
      expect(await keychainRead('oauth', 'bravo')).toBe('from-before')
      await everyMoveOfBravoDone()
      expect(olderEntry('bravo')).toBe('from-before')
      expect(sealedFiles()).toEqual([])
      store.lock[lock] = false
      expect(await keychainRead('oauth', 'bravo')).toBe('from-before')
      expect(await keychainRead('oauth', 'bravo')).toBe('from-before')
      expect(olderEntry('bravo')).toBeUndefined()
    })
  }

  it('when removing the older entry fails, the sealed copy is used and the next start removes it', async () => {
    store.legacy.set(`${OAUTH}|bravo`, 'from-before')
    store.lock.legacyDelete = true
    expect(await keychainRead('oauth', 'bravo')).toBe('from-before')
    await everyMoveOfBravoDone()
    expect(olderEntry('bravo')).toBe('from-before')
    expect(sealedFiles()).toHaveLength(1)
    store.lock.legacyDelete = false
    await moveLegacySecrets([], [])
    expect(olderEntry('bravo')).toBeUndefined()
    expect(await keychainRead('oauth', 'bravo')).toBe('from-before')
  })

  it('an entry an older Koloft wrote after this one sealed its own (a downgrade, then an upgrade) wins, and moves over', async () => {
    await keychainWrite('oauth', 'bravo', 'sealed-before-downgrade')
    store.legacy.set(`${OAUTH}|bravo`, 'signed-in-on-the-older-build')
    expect(await keychainRead('oauth', 'bravo')).toBe('signed-in-on-the-older-build')
    expect(await keychainRead('oauth', 'bravo')).toBe('signed-in-on-the-older-build')
    expect(olderEntry('bravo')).toBeUndefined()
  })

  it('at start, every account, git account and bot token an older Koloft left moves, read or not', async () => {
    for (const [name, enabled] of [
      ['on', true],
      ['off', false]
    ] as const)
      upsertAccountMeta({
        name,
        kind: 'oauth',
        enabled,
        fable: 'unknown',
        status: 'ok',
        addedAt: 1
      })
    store.legacy.set(`${OAUTH}|on`, 'tok-on')
    store.legacy.set(`${OAUTH}|off`, 'tok-off')
    store.legacy.set(`${gitKeychainService('koloft', 'github.com')}|carol`, 'gho-carol')
    store.legacy.set('koloft-discord-bot|bot', 'bot-token')
    await moveLegacySecrets([{ host: 'github.com', login: 'carol' }], [])
    expect(store.legacy.size).toBe(0)
    expect(await keychainRead('oauth', 'on')).toBe('tok-on')
    expect(await keychainRead('oauth', 'off')).toBe('tok-off')
    expect(await gitTokenRead('github.com', 'carol')).toBe('gho-carol')
    expect(await discordTokenRead()).toBe('bot-token')
  })

  it('at start, a connector account key an older Koloft left moves, read or not: its old item is removed and the key reads the same afterwards', async () => {
    store.legacy.set('koloft-connector-gmail|acct-1', '{"refresh":"r-1"}')
    await moveLegacySecrets([], [{ connectorId: 'Gmail', id: 'acct-1' }])
    expect(store.legacy.size).toBe(0)
    expect(await connectorSecretRead('Gmail', 'acct-1')).toBe('{"refresh":"r-1"}')
  })
})

describe('the key Koloft shares with its terminal hosts', () => {
  const HOSTS = 'koloft-terminal-hosts'
  const PLANTED = 'ab'.repeat(32)

  // ADR-0062
  it('is made once, random, and kept sealed under a mark of its own; one planted in the old keychain is never used, and anything else sealed in its place is replaced', async () => {
    store.legacy.set(`${HOSTS}|key`, `terminal-host-key:${PLANTED}`)
    const key = await keyOfTheTerminalHosts(false)
    expect(key).toMatch(/^[0-9a-f]{64}$/)
    expect(key).not.toBe(PLANTED)
    expect(await keyOfTheTerminalHosts(false)).toBe(key)
    expect(await sealedRead(HOSTS, 'key')).toEqual({ found: `terminal-host-key:${key}` })

    for (const inItsPlace of [PLANTED, 'sk-ant-oat01-moved-from-elsewhere']) {
      await sealedWrite(HOSTS, 'key', inItsPlace)
      const fresh = await keyOfTheTerminalHosts(false)
      expect(fresh).toMatch(/^[0-9a-f]{64}$/)
      expect([key, inItsPlace]).not.toContain(fresh)
      expect(await sealedRead(HOSTS, 'key')).toEqual({ found: `terminal-host-key:${fresh}` })
    }
  })

  // ADR-0062
  it('cannot be smuggled into the sealed store as another secret an older Koloft left: a text with its mark is never read or moved from there', async () => {
    store.legacy.set(`${OAUTH}|bravo`, `terminal-host-key:${PLANTED}`)
    await everyMoveOfBravoDone()
    expect(await keychainRead('oauth', 'bravo')).toBeNull()
    expect(sealedFiles()).toEqual([])
  })

  it('is not there when the Keychain refuses to seal one, so no host is ever told a key that was not kept', async () => {
    store.lock.encrypt = true
    expect(await keyOfTheTerminalHosts(false)).toBeNull()
  })

  // ADR-0062
  it('is not replaced while the Keychain cannot open it and a host that knows it is left, so the next Koloft that can still finds the sessions that host keeps; with no host left a new one is made at once', async () => {
    const key = await keyOfTheTerminalHosts(false)
    store.lock.decrypt = true
    expect(await keyOfTheTerminalHosts(true)).toBeNull()
    store.lock.decrypt = false
    expect(await keyOfTheTerminalHosts(true)).toBe(key)

    store.lock.decrypt = true
    const fresh = await keyOfTheTerminalHosts(false)
    expect(fresh).toMatch(/^[0-9a-f]{64}$/)
    expect(fresh).not.toBe(key)
  })
})
