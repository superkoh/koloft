import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { acceptCodexTrust } from '../../src/agents/codex/main/codexTrust'
import {
  installRealCodexOnACopiedLoginThatCannotRefresh,
  installRealCodexWithNoConnectedApps,
  setupE2EEnv,
  type E2EEnv
} from '../e2e/helpers/env'
import { codexLoan } from '../handtest/codexLoan'

const HOUR = 3_600_000
const NOW = Date.UTC(2026, 10, 20, 3, 0, 0)

const profiles: string[] = []

function loginExpiringIn(ms: number): string {
  const payload = Buffer.from(JSON.stringify({ exp: (NOW + ms) / 1000 })).toString('base64url')
  return JSON.stringify({ tokens: { access_token: `h.${payload}.s` } })
}

function profileWith(logins: Record<string, string>): string {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-loan-'))
  profiles.push(profile)
  for (const [name, auth] of Object.entries(logins)) {
    fs.mkdirSync(path.join(profile, 'codex-homes', name), { recursive: true })
    fs.writeFileSync(path.join(profile, 'codex-homes', name, 'auth.json'), auth)
  }
  return profile
}

const account = (name: string, enabled = true) => ({ name, kind: 'codex-home', enabled })

afterEach(() => {
  for (const p of profiles.splice(0)) fs.rmSync(p, { recursive: true, force: true })
})

describe('the hand-test sandbox lends a Codex login only while no refresh can come during a run', () => {
  it('lends the enabled account whose access token lasts longest', () => {
    const profile = profileWith({ a: loginExpiringIn(48 * HOUR), b: loginExpiringIn(200 * HOUR) })
    expect(codexLoan(profile, [account('a'), account('b')], NOW)).toMatchObject({ name: 'b' })
  })

  it('never lends a turned-off account, however fresh', () => {
    const profile = profileWith({
      off: loginExpiringIn(200 * HOUR),
      on: loginExpiringIn(48 * HOUR)
    })
    expect(codexLoan(profile, [account('off', false), account('on')], NOW)).toMatchObject({
      name: 'on'
    })
  })

  it('refuses, naming the account and when Codex would refresh it, when that is within a day', () => {
    const profile = profileWith({ on: loginExpiringIn(20 * HOUR) })
    const loan = codexLoan(profile, [account('on')], NOW)
    expect(loan).not.toHaveProperty('auth')
    expect(loan).toMatchObject({ notLent: expect.stringContaining('"on"') })
    expect(loan).toMatchObject({ notLent: expect.stringContaining('2026-11-20T22:55:00.000Z') })
  })

  it('says until when a lent login is safe: well before Codex refreshes it, 5 minutes before expiry', () => {
    const profile = profileWith({ on: loginExpiringIn(48 * HOUR) })
    const loan = codexLoan(profile, [account('on')], NOW) as { safeUntil: number }
    expect(loan.safeUntil).toBeLessThan(NOW + 48 * HOUR - 5 * 60_000)
    expect(loan.safeUntil).toBeGreaterThan(NOW + 24 * HOUR)
  })

  it('does not take a signed-out login for an API key', () => {
    const profile = profileWith({
      out: JSON.stringify({ OPENAI_API_KEY: null, tokens: null }),
      good: loginExpiringIn(48 * HOUR)
    })
    expect(codexLoan(profile, [account('out'), account('good')], NOW)).toMatchObject({
      name: 'good'
    })
  })

  it('lends an API key, which never refreshes, with no time limit', () => {
    const profile = profileWith({
      key: JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'k' }),
      soon: loginExpiringIn(1 * HOUR)
    })
    const loan = codexLoan(profile, [account('soon'), account('key')], NOW)
    expect(loan).toMatchObject({ name: 'key' })
    expect(loan).not.toHaveProperty('safeUntil')
  })

  it('passes over a login it cannot read for one it can', () => {
    const profile = profileWith({
      broken: '{"tokens": {"access_token": "opaque"',
      good: loginExpiringIn(48 * HOUR)
    })
    expect(codexLoan(profile, [account('broken'), account('good')], NOW)).toMatchObject({
      name: 'good'
    })
  })

  it('refuses when no enabled account is signed in', () => {
    const profile = profileWith({ off: loginExpiringIn(200 * HOUR) })
    expect(codexLoan(profile, [account('off', false), account('none')], NOW)).toHaveProperty(
      'notLent'
    )
  })
})

function settingsIn(toml: string): Record<string, unknown> {
  const settings: Record<string, unknown> = {}
  let table = ''
  for (const line of toml.split('\n').filter(Boolean)) {
    const header = /^\[(.+)\]$/.exec(line)
    if (header) {
      table = `${header[1]}.`
      continue
    }
    const [name, value] = line.split(' = ')
    if (table + name in settings) throw new Error(`set twice, not valid TOML: ${table}${name}`)
    settings[table + name] = JSON.parse(value)
  }
  return settings
}

describe.each<[string, (env: E2EEnv, codex: string, config: string) => void]>([
  ['the real Codex of the sandbox', installRealCodexWithNoConnectedApps],
  [
    'the real Codex of a spec, on a copied login',
    (env, codex, config) => {
      const login = path.join(env.home, 'made-up-login.json')
      fs.writeFileSync(
        login,
        JSON.stringify({ tokens: { access_token: 'made-up', refresh_token: 'made-up' } })
      )
      installRealCodexOnACopiedLoginThatCannotRefresh(env, codex, login, config)
    }
  ]
])('%s cannot use the apps connected in ChatGPT', (_, install) => {
  let env: E2EEnv
  let argsCodexGot: string

  beforeEach(() => {
    env = setupE2EEnv()
    argsCodexGot = path.join(env.home, 'args-codex-got')
    const codex = path.join(env.home, 'recording-codex')
    fs.writeFileSync(codex, `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsCodexGot}'\n`, { mode: 0o755 })
    install(
      env,
      codex,
      'sandbox_mode = "read-only"\n\n[projects."/first"]\ntrust_level = "trusted"\n'
    )
  })

  afterEach(() => env.cleanup())

  it('has apps and plugins off in the shared config.toml, beside the settings and folder trust of the caller and a folder trusted later', () => {
    const shared = path.join(env.home, '.codex', 'config.toml')
    acceptCodexTrust(shared, env.workspaces.a)
    expect(settingsIn(fs.readFileSync(shared, 'utf8'))).toEqual({
      'features.apps': false,
      'features.plugins': false,
      sandbox_mode: 'read-only',
      'projects."/first".trust_level': 'trusted',
      [`projects.${JSON.stringify(env.workspaces.a)}.trust_level`]: 'trusted'
    })
  })

  it('has them off on the command line too, for a run that skips config.toml, and gets its own arguments unchanged', () => {
    const standIn = path.join(env.fakeBin, 'codex')
    expect(env.launchEnv.KOLOFT_CODEX_CMD).toBe(standIn)
    const args = ['exec', '--ignore-user-config', '-c', 'model="m"', 'say two words']
    execFileSync(standIn, args, { env: env.launchEnv })
    expect(fs.readFileSync(argsCodexGot, 'utf8').trimEnd().split('\n')).toEqual([
      '--disable',
      'apps',
      '--disable',
      'plugins',
      ...args
    ])
  })
})
