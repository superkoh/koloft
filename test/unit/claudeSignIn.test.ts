import { afterAll, describe, expect, it, vi } from 'vitest'
import fs from 'fs'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-claude-sign-in-'))
  return { app: { getPath: () => base, getName: () => 'koloft', isPackaged: false } }
})

import { app } from 'electron'
import {
  claudeAccountsOf,
  type ClaudeAccountDeps
} from '../../src/agents/claude/main/claudeAccounts'

afterAll(() => fs.rmSync(app.getPath('userData'), { recursive: true, force: true }))

function signInsWithFakeTerminals() {
  let next = 0
  const alive = new Set<string>()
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
      availability: async () => ({ available: true })
    },
    cronTestMs: (_name: string, dflt: number) => dflt,
    setupLine: () => undefined,
    signInsWithoutATab: { opened: () => {}, done: () => {} }
  } as unknown as ClaudeAccountDeps
  return { accounts: claudeAccountsOf(deps).accounts, alive }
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
})
