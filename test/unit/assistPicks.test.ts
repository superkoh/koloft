import { describe, expect, it } from 'vitest'
import {
  butlerBackend,
  butlerBackends,
  butlerPickOn,
  withButlerPick
} from '../../src/shared/assistPicks'
import type { AssistSetting, SessionMethods } from '../../src/shared/types'
import { DEFAULT_SETTINGS } from '../../src/shared/settingsOps'
import { meta } from './helpers/accounts'

const METHODS = DEFAULT_SETTINGS.sessionMethods

const withAccounts = (assist: AssistSetting, ...accounts: ReturnType<typeof meta>[]) => ({
  assist,
  sessionMethods: METHODS,
  accounts
})

const off = (backend: keyof SessionMethods['enabled']): SessionMethods => ({
  defaultBackend: 'codex',
  enabled: { ...METHODS.enabled, [backend]: false }
})

describe('which agent the butler runs on when the owner never picked one', () => {
  it('is the agent of the account added first that can still be used, and the default agent only when no account can', () => {
    const codexFirst = [
      meta({ name: 'late', kind: 'oauth', addedAt: 30 }),
      meta({ name: 'early', kind: 'codex-home', addedAt: 10 }),
      meta({ name: 'gone', kind: 'agy-home', addedAt: 1, status: 'expired' }),
      meta({ name: 'off', kind: 'oauth', addedAt: 2, enabled: false })
    ]
    expect(butlerBackend(withAccounts({}, ...codexFirst))).toBe('codex')
    expect(butlerBackend(withAccounts({}))).toBe(METHODS.defaultBackend)
  })

  it('skips an agent switched off in Settings ▸ Sessions, and takes records with no date in the order they were added', () => {
    const s = {
      assist: {},
      sessionMethods: { ...METHODS, enabled: { ...METHODS.enabled, agy: false } },
      accounts: [
        meta({ name: 'x', kind: 'agy-home', addedAt: 0 }),
        meta({ name: 'y', kind: 'codex-home', addedAt: 0 }),
        meta({ name: 'z', kind: 'oauth', addedAt: 0 })
      ]
    }
    expect(butlerBackend(s)).toBe('codex')
  })
})

describe('the agent the owner picked for the butler', () => {
  it('is the one it runs on, whatever agent has the oldest account, and is tried first, then the rest by account age', () => {
    const s = withAccounts(
      { butler: { backend: 'agy' } },
      meta({ kind: 'codex-home', addedAt: 1 }),
      meta({ kind: 'oauth', addedAt: 2 })
    )
    expect(butlerBackend(s)).toBe('agy')
    expect(butlerBackends(s)).toEqual(['agy', 'codex', 'claude'])
  })

  it('while it is turned off in Settings ▸ Sessions, gives way to the default agent, and is the butler’s again once it is back on', () => {
    const assist: AssistSetting = { butler: { backend: 'claude', model: 'opus' } }
    expect(butlerBackend({ assist, sessionMethods: off('claude'), accounts: [] })).toBe('codex')
    expect(butlerBackend({ assist, sessionMethods: METHODS, accounts: [] })).toBe('claude')
  })
})

describe('the butler’s own model and thinking', () => {
  it('apply only on the agent the pick names, so a butler moved to the default agent starts on that agent’s defaults', () => {
    const assist: AssistSetting = { butler: { backend: 'claude', model: 'opus', effort: 'high' } }
    expect(butlerPickOn('claude', { assist })).toEqual(assist.butler)
    expect(butlerPickOn('codex', { assist })).toBeUndefined()
    expect(butlerPickOn('claude', { assist: {} })).toBeUndefined()
  })

  it('are saved as the butler’s pick, and a pick emptied back to Default leaves no record', () => {
    expect(withButlerPick({ backend: 'codex', model: 'gpt-6.1-sol', effort: 'max' })).toEqual({
      butler: { backend: 'codex', model: 'gpt-6.1-sol', effort: 'max' }
    })
    expect(withButlerPick(undefined)).toEqual({})
  })
})
