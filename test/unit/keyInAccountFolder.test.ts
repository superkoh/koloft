import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { codexHomeAccounts, codexKeyOnDisk } from '../../src/agents/codex/main/codexAccounts'
import { agyHomeOf, agyKeyOnDisk, setAgyApiKeyRoute } from '../../src/agents/agy/main/agyAccounts'

let userData: string

beforeEach(() => {
  userData = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'home-key-')))
})

afterEach(() => {
  fs.rmSync(userData, { recursive: true, force: true })
})

const write = (file: string, value: unknown): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(value))
}

describe('telling a pasted API-key account from a sign-in by its own folder, before any probe has run', () => {
  it('reads a Codex key from auth.json and a Gemini key from the gemini model provider; a sign-in or an empty folder is not a key', () => {
    write(path.join(userData, 'codex-homes', 'key', 'auth.json'), {
      auth_mode: 'apikey',
      OPENAI_API_KEY: 'sk-made-up'
    })
    write(path.join(userData, 'codex-homes', 'chatgpt', 'auth.json'), {
      auth_mode: 'chatgpt',
      OPENAI_API_KEY: null,
      tokens: { access_token: 'a', account_id: 'b' }
    })
    expect(codexKeyOnDisk(userData, 'key')).toBe(true)
    expect(codexKeyOnDisk(userData, 'chatgpt')).toBe(false)
    expect(codexKeyOnDisk(userData, 'missing')).toBe(false)

    setAgyApiKeyRoute(agyHomeOf(userData, 'gemini'), true)
    expect(agyKeyOnDisk(userData, 'gemini')).toBe(true)
    expect(agyKeyOnDisk(userData, 'google')).toBe(false)
  })
})

describe('a pasted OpenAI API key in a Codex account’s sign-in folder', () => {
  const inFolder = (name: string, file: string): string =>
    path.join(userData, 'codex-homes', name, file)

  const folderOnAKey = (name: string): void =>
    write(inFolder(name, 'auth.json'), { auth_mode: 'apikey', OPENAI_API_KEY: 'sk-made-up' })

  const accounts = () =>
    codexHomeAccounts({
      app: { getPath: () => userData },
      accountViews: () => [],
      allLimitedNotice: () => undefined,
      findAccount: () => undefined,
      foldHomeSignIn: () => {},
      listAccounts: () => [],
      noteHomeAccount: () => {},
      pushHomeAccount: () => {},
      savedHomeUsageOf: () => undefined,
      usageViews: new Map(),
      viewKey: (name) => name,
      sessionAccounts: () => undefined,
      codexSharedConfig: () => path.join(userData, 'shared', 'config.toml'),
      codexSessions: () => null,
      signInInATab: async (_kind, name, _again, own) => {
        await own.homeLogin(name)
        return { ok: false, error: 'unknown' }
      }
    }).accounts

  it('goes when the account is deleted, while the rest of the folder stays, and so does the login file of an account signed in through the browser', () => {
    folderOnAKey('metered')
    write(inFolder('metered', 'sessions/past.jsonl'), {})
    write(inFolder('browser', 'auth.json'), { auth_mode: 'chatgpt', OPENAI_API_KEY: null })

    accounts().forget('codex-home', 'metered')
    accounts().forget('codex-home', 'browser')

    expect(fs.existsSync(inFolder('metered', 'auth.json'))).toBe(false)
    expect(fs.existsSync(inFolder('metered', 'sessions/past.jsonl'))).toBe(true)
    expect(fs.existsSync(inFolder('browser', 'auth.json'))).toBe(true)
  })

  it('stays when an account there is signed in again', async () => {
    folderOnAKey('metered')

    await accounts().signIn('codex-home', 'metered', true)

    expect(codexKeyOnDisk(userData, 'metered')).toBe(true)
  })
})
