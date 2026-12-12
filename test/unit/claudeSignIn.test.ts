import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-claude-sign-in-'))
  return { app: { getPath: () => base, getName: () => 'koloft', isPackaged: false } }
})
vi.mock('../../src/agents/claude/main/claudeAccountProbe', async (orig) => ({
  ...(await orig<object>()),
  probeAccount: vi.fn()
}))
vi.mock('../../src/main/accounts', async (orig) => ({
  ...(await orig<object>()),
  keychainWrite: vi.fn(async () => false)
}))

import { app } from 'electron'
import {
  claudeAccountsOf,
  type ClaudeAccountDeps
} from '../../src/agents/claude/main/claudeAccounts'
import { probeAccount, type ProbeResult } from '../../src/agents/claude/main/claudeAccountProbe'
import { keychainWrite } from '../../src/main/accounts'

afterAll(() => fs.rmSync(app.getPath('userData'), { recursive: true, force: true }))
afterEach(() => vi.clearAllMocks())

const SIGN_IN_OUTPUT_STARTS = '\x1b]7600;koloft-sign-in\x07'
const TOKEN = `sk-ant-oat01-${'a'.repeat(40)}`

function signInsWithFakeTerminals(
  availability: () => Promise<{ available: boolean }> = async () => ({ available: true })
) {
  let next = 0
  const alive = new Set<string>()
  const said = new Map<string, (data: string) => void>()
  const deps = {
    ptyMgr: {
      create: () => {
        const id = `login-${++next}`
        alive.add(id)
        return { id }
      },
      get: (id: string) => (alive.has(id) ? { alive: true, cwd: '/' } : undefined),
      kill: (id: string) => alive.delete(id)
    },
    signInChanged: () => {},
    claudeBackend: {
      picked: () => {},
      forgetAvailability: () => {},
      availability
    },
    cronTestMs: (_name: string, dflt: number) => dflt,
    setupLine: () => undefined,
    signInsWithoutATab: {
      opened: (id: string, w: { said: (data: string) => void }) => said.set(id, w.said),
      done: () => {}
    }
  } as unknown as ClaudeAccountDeps
  return { accounts: claudeAccountsOf(deps).accounts, alive, said }
}

describe('Claude guided sign-in', () => {
  it('ending an account whose sign-in already gave way leaves the sign-in of another account running', async () => {
    vi.useFakeTimers()
    try {
      const { accounts, alive } = signInsWithFakeTerminals()
      await accounts.signIn('oauth', 'first', false)
      await accounts.signIn('oauth', 'second', false)
      expect([...alive]).toEqual(['login-2'])

      accounts.cancelSignIn('oauth', 'first')
      expect([...alive]).toEqual(['login-2'])

      accounts.cancelSignIn('oauth', 'second')
      expect([...alive]).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('a cancel while Koloft still checks whether Claude Code is installed stops the sign-in before its terminal opens; a sign-in nobody cancels opens one', async () => {
    let installed!: () => void
    const { accounts, alive } = signInsWithFakeTerminals(
      () => new Promise((done) => (installed = () => done({ available: true })))
    )
    const cancelled = accounts.signIn('oauth', 'early', false)
    accounts.cancelSignIn('oauth', 'early')
    installed()
    await cancelled
    expect([...alive]).toEqual([])

    const kept = accounts.signIn('oauth', 'early', false)
    installed()
    await kept
    expect([...alive]).toEqual(['login-1'])
    accounts.cancelSignIn('oauth', 'early')
  })

  it('a cancel while the printed token is being checked saves no account and closes its terminal, even when a sign-in of the same name starts again before the check ends; a sign-in nobody cancels goes on to write its token to the Keychain', async () => {
    const checked: ((r: ProbeResult) => void)[] = []
    vi.mocked(probeAccount).mockImplementation(
      () => new Promise<ProbeResult>((done) => void checked.push(done))
    )
    const { accounts, alive, said } = signInsWithFakeTerminals()
    const printToken = (tab: string): void => said.get(tab)!(`${SIGN_IN_OUTPUT_STARTS}${TOKEN}\r\n`)

    await accounts.signIn('oauth', 'kept', false)
    printToken('login-1')
    await vi.waitFor(() => expect(checked).toHaveLength(1))
    checked[0]({ ok: false, error: 'unknown' })
    await vi.waitFor(() => expect(keychainWrite).toHaveBeenCalledWith('oauth', 'kept', TOKEN))

    await accounts.signIn('oauth', 'dropped', false)
    printToken('login-2')
    await vi.waitFor(() => expect(checked).toHaveLength(2))
    accounts.cancelSignIn('oauth', 'dropped')
    await accounts.signIn('oauth', 'dropped', false)
    checked[1]({ ok: false, error: 'unknown' })
    await vi.waitFor(() => expect(alive.has('login-2')).toBe(false))
    expect(keychainWrite).not.toHaveBeenCalledWith('oauth', 'dropped', TOKEN)
    accounts.cancelSignIn('oauth', 'dropped')
  })
})
