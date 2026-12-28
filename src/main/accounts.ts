import { app } from 'electron'
import { execFile } from 'child_process'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import {
  ACCOUNT_NAME_RE,
  connectorKeychainService,
  gitKeychainService,
  keepsSecretInKeychain,
  keychainNamespace,
  keychainService,
  type AccountKind,
  type AccountMeta,
  type AccountStatus
} from '@shared/types'
import { loadSettings, saveSettings } from './settings'
import { sealedDelete, sealedRead, sealedWrite } from './sealedSecrets'

function serviceForAppNameAtCall(kind: AccountKind): string {
  return keychainService(app.getName(), kind)
}

function testKeychainFile(): string | null {
  if (process.env.KOLOFT_TEST_BACKGROUND !== '1') return null
  const f = process.env.KOLOFT_KEYCHAIN_FILE
  return f && f.length ? f : null
}

type FixtureShape = Record<string, Record<string, string>>

function readFixture(file: string): FixtureShape {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as FixtureShape
  } catch {
    return {}
  }
}

const SECURITY_ITEM_NOT_FOUND = 44
const SECURITY_GIVES_UP_WELL_INSIDE_THE_SHIMS_PICK_WAIT_MS = 3_000

// ADR-0001
function execSecurity(args: string[]): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    const timeout = SECURITY_GIVES_UP_WELL_INSIDE_THE_SHIMS_PICK_WAIT_MS
    execFile('security', args, { timeout }, (err, stdout) => {
      let code = 0
      if (err) {
        const raw = (err as { code?: unknown }).code
        code = typeof raw === 'number' ? raw : 1
      }
      resolve({ code, stdout: stdout ?? '' })
    })
  })
}

export function keychainRead(kind: AccountKind, name: string): Promise<string | null> {
  return readSecret(serviceForAppNameAtCall(kind), name)
}

export function keychainWrite(kind: AccountKind, name: string, secret: string): Promise<boolean> {
  return writeSecret(serviceForAppNameAtCall(kind), name, secret)
}

function discordBotService(): string {
  return keychainNamespace(app.getName()) + '-discord-bot'
}

const DISCORD_BOT_ACCOUNT = 'bot'

export function discordTokenRead(): Promise<string | null> {
  return readSecret(discordBotService(), DISCORD_BOT_ACCOUNT)
}

export function discordTokenWrite(token: string): Promise<boolean> {
  return writeSecret(discordBotService(), DISCORD_BOT_ACCOUNT, token)
}

const MARKS_A_HOST_KEY = 'terminal-host-key:'
const A_KEPT_HOST_KEY = new RegExp(`^${MARKS_A_HOST_KEY}([0-9a-f]{64})$`)

// ADR-0062
export async function keyOfTheTerminalHosts(aHostIsLeft: boolean): Promise<string | null> {
  const service = `${keychainNamespace(app.getName())}-terminal-hosts`
  const inTests = testKeychainFile() !== null
  const sealed = inTests ? await readSecret(service, 'key') : await sealedRead(service, 'key')
  const kept = typeof sealed === 'string' ? sealed : sealed && sealed.found
  const [, key] = A_KEPT_HOST_KEY.exec(kept ?? '') ?? []
  if (key) return key
  if (sealed === 'unreadable' && aHostIsLeft) return null
  const fresh = crypto.randomBytes(32).toString('hex')
  const write = inTests ? writeSecret : sealedWrite
  return (await write(service, 'key', MARKS_A_HOST_KEY + fresh)) ? fresh : null
}

const workOnEntry = new Map<string, Promise<unknown>>()

function oneAtATime<T>(service: string, name: string, work: () => Promise<T>): Promise<T> {
  const key = `${service}\0${name}`
  const run = (workOnEntry.get(key) ?? Promise.resolve()).then(work, work)
  const settled = run.catch(() => {})
  workOnEntry.set(key, settled)
  void settled.then(() => {
    if (workOnEntry.get(key) === settled) workOnEntry.delete(key)
  })
  return run
}

async function readSecret(service: string, name: string): Promise<string | null> {
  const fixture = testKeychainFile()
  if (fixture) return readFixture(fixture)[service]?.[name] ?? null
  return oneAtATime(service, name, async () => {
    const legacy = await legacyRead(service, name)
    if (legacy !== null) {
      void oneAtATime(service, name, () => moveLegacySecret(service, name))
      return legacy
    }
    const sealed = await sealedRead(service, name)
    return sealed === 'none' || sealed === 'unreadable' ? null : sealed.found
  })
}

async function moveIntoSealedStore(service: string, name: string, secret: string): Promise<void> {
  // ADR-0004
  if ((await legacyRead(service, name)) !== secret) return
  if (!(await sealedWrite(service, name, secret))) return
  const back = await sealedRead(service, name)
  if (back === 'none' || back === 'unreadable' || back.found !== secret) {
    await sealedDelete(service, name)
    return
  }
  await legacyDelete(service, name)
}

// ADR-0001
async function moveLegacySecret(service: string, name: string): Promise<string | null> {
  const legacy = await legacyRead(service, name)
  if (legacy === null) return null
  const sealed = await sealedRead(service, name)
  if (sealed !== 'none' && sealed !== 'unreadable' && sealed.found === legacy) {
    await legacyDelete(service, name)
  } else {
    await moveIntoSealedStore(service, name, legacy)
  }
  return legacy
}

// ADR-0001
export async function moveLegacySecrets(
  gitAccounts: { host: string; login: string }[],
  connectorAccounts: { connectorId: string; id: string }[]
): Promise<void> {
  if (testKeychainFile()) return
  const entries: [string, string][] = [
    ...listAccounts()
      .filter((a) => keepsSecretInKeychain(a.kind))
      .map((a): [string, string] => [serviceForAppNameAtCall(a.kind), a.name]),
    ...gitAccounts.map((a): [string, string] => [
      gitKeychainService(app.getName(), a.host),
      a.login
    ]),
    ...connectorAccounts.map((a): [string, string] => [
      connectorKeychainService(app.getName(), a.connectorId),
      a.id
    ]),
    [discordBotService(), DISCORD_BOT_ACCOUNT]
  ]
  for (const [service, name] of entries) {
    await oneAtATime(service, name, () => moveLegacySecret(service, name))
  }
}

async function legacyRead(service: string, name: string): Promise<string | null> {
  const { code, stdout } = await execSecurity([
    'find-generic-password',
    '-s',
    service,
    '-a',
    name,
    '-w'
  ])
  if (code !== 0) return null
  const secret = stdout.replace(/\n$/, '')
  // ADR-0062
  return secret.length && !secret.startsWith(MARKS_A_HOST_KEY) ? secret : null
}

async function writeSecret(service: string, name: string, secret: string): Promise<boolean> {
  const fixture = testKeychainFile()
  if (fixture) {
    const data = readFixture(fixture)
    data[service] = { ...(data[service] ?? {}), [name]: secret }
    try {
      fs.writeFileSync(fixture, JSON.stringify(data, null, 2), { mode: 0o600 })
      return true
    } catch {
      return false
    }
  }
  return oneAtATime(service, name, async () => {
    const before = await sealedRead(service, name)
    if (!(await sealedWrite(service, name, secret))) return false
    if (await legacyDelete(service, name)) return true
    if (typeof before === 'object') await sealedWrite(service, name, before.found)
    return false
  })
}

async function deleteSecret(service: string, name: string): Promise<boolean> {
  const fixture = testKeychainFile()
  if (fixture) {
    const data = readFixture(fixture)
    if (data[service]?.[name] === undefined) return true
    delete data[service][name]
    try {
      fs.writeFileSync(fixture, JSON.stringify(data, null, 2), { mode: 0o600 })
      return true
    } catch {
      return false
    }
  }
  return oneAtATime(service, name, async () => {
    const sealedGone = await sealedDelete(service, name)
    return (await legacyDelete(service, name)) && sealedGone
  })
}

async function legacyDelete(service: string, name: string): Promise<boolean> {
  const { code } = await execSecurity(['delete-generic-password', '-s', service, '-a', name])
  // PLATFORM§3
  return code === 0 || code === SECURITY_ITEM_NOT_FOUND
}

export function keychainDelete(kind: AccountKind, name: string): Promise<boolean> {
  return deleteSecret(serviceForAppNameAtCall(kind), name)
}

export function gitTokenRead(host: string, login: string): Promise<string | null> {
  return readSecret(gitKeychainService(app.getName(), host), login)
}

export function gitTokenWrite(host: string, login: string, token: string): Promise<boolean> {
  return writeSecret(gitKeychainService(app.getName(), host), login, token)
}

export function gitTokenDelete(host: string, login: string): Promise<boolean> {
  return deleteSecret(gitKeychainService(app.getName(), host), login)
}

export function connectorSecretRead(
  connectorId: string,
  accountId: string
): Promise<string | null> {
  if (!connectorId || !accountId) return Promise.resolve(null)
  return readSecret(connectorKeychainService(app.getName(), connectorId), accountId)
}

export function connectorSecretWrite(
  connectorId: string,
  accountId: string,
  payloadJson: string
): Promise<boolean> {
  if (!connectorId || !accountId) return Promise.resolve(false)
  return writeSecret(connectorKeychainService(app.getName(), connectorId), accountId, payloadJson)
}

export function connectorSecretDelete(connectorId: string, accountId: string): Promise<boolean> {
  if (!connectorId || !accountId) return Promise.resolve(false)
  return deleteSecret(connectorKeychainService(app.getName(), connectorId), accountId)
}

export function listAccounts(): AccountMeta[] {
  return loadSettings().accounts
}

export function findAccount(name: string, kind: AccountKind): AccountMeta | undefined {
  return listAccounts().find((a) => a.kind === kind && a.name.toLowerCase() === name.toLowerCase())
}

export type AddValidation = 'ok' | 'invalid-name' | 'duplicate'

export function validateNewAccount(name: string, kind: AccountKind): AddValidation {
  if (!ACCOUNT_NAME_RE.test(name)) return 'invalid-name'
  if (findAccount(name, kind)) return 'duplicate'
  return 'ok'
}

export function upsertAccountMeta(meta: AccountMeta): AccountMeta[] {
  const current = listAccounts()
  const at = current.findIndex(
    (a) => a.kind === meta.kind && a.name.toLowerCase() === meta.name.toLowerCase()
  )
  const next = [...current]
  if (at >= 0) next[at] = meta
  else next.push(meta)
  return saveSettings({ accounts: next }).accounts
}

export function removeAccountMeta(name: string, kind: AccountKind): AccountMeta[] {
  const rest = listAccounts().filter(
    (a) => !(a.kind === kind && a.name.toLowerCase() === name.toLowerCase())
  )
  return saveSettings({ accounts: rest }).accounts
}

export function setAccountEnabled(
  name: string,
  kind: AccountKind,
  enabled: boolean
): AccountMeta[] {
  const acct = findAccount(name, kind)
  if (!acct) return listAccounts()
  return upsertAccountMeta({ ...acct, enabled })
}

function setStatus(name: string, kind: AccountKind, status: AccountStatus): void {
  const acct = findAccount(name, kind)
  if (acct && acct.status !== status) upsertAccountMeta({ ...acct, status })
}

const consecutive401 = new Map<string, number>()

function keyOf(name: string, kind: AccountKind): string {
  return `${kind}:${name.toLowerCase()}`
}

export type ProbeOutcome = 'ok' | '401' | 'fail'

export function recordProbeOutcome(
  name: string,
  kind: AccountKind,
  outcome: ProbeOutcome
): AccountStatus | undefined {
  const acct = findAccount(name, kind)
  if (!acct) return undefined
  const k = keyOf(name, kind)
  if (outcome === 'ok') {
    consecutive401.delete(k)
    if (acct.status !== 'ok') setStatus(name, kind, 'ok')
    return 'ok'
  }
  if (outcome === '401') {
    const n = (consecutive401.get(k) ?? 0) + 1
    consecutive401.set(k, n)
    if (n >= 2 && acct.status !== 'expired') {
      setStatus(name, kind, 'expired')
      return 'expired'
    }
    return acct.status
  }
  consecutive401.delete(k)
  return acct.status
}

export function resetProbeOutcomeState(): void {
  consecutive401.clear()
}
