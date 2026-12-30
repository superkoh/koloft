import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import type {
  AccountIdsByConnector,
  ConnectorAccountMeta,
  ConnectorAccountStatus,
  ConnectorStoreFile
} from '@core/connector'
import { PrivateRecordFile } from '@core/privateFile'
import { formatRemoteKey, parseRemoteKey } from '@shared/remoteKey'
import type { MovedRow } from '@shared/movedRow'
import { projectInfoFor, realpathSafe } from '../projectInfo'
import { worktreeFolderAround, worktreeHomeRoot } from '../resumePlan'

const VALID_STATUSES = new Set<ConnectorAccountStatus>(['ok', 'expired', 'unverified'])

function resolveThroughExistingAncestor(target: string): string {
  const abs = path.resolve(target)
  const suffix: string[] = []
  let current = abs
  while (true) {
    try {
      const real = fs.realpathSync(current)
      return suffix.length > 0 ? path.join(real, ...suffix.reverse()) : real
    } catch {
      const parent = path.dirname(current)
      if (parent === current) return abs
      suffix.push(path.basename(current))
      current = parent
    }
  }
}

export function normalizeConnectorWorkspaceKey(workspace: string): string {
  const remote = parseRemoteKey(workspace)
  if (remote) {
    const normalized = path.posix.normalize(remote.path)
    const cleanPath = normalized.length > 1 ? normalized.replace(/\/+$/, '') || '/' : normalized
    const worktreeFolder = worktreeFolderAround(cleanPath)
    const rootPath = (worktreeFolder && worktreeHomeRoot(worktreeFolder)) || cleanPath
    return formatRemoteKey(remote.host, rootPath)
  }
  if (!path.isAbsolute(workspace)) return workspace
  const resolved = resolveThroughExistingAncestor(workspace)
  return realpathSafe(projectInfoFor(resolved).root)
}

function isStatus(value: unknown): value is ConnectorAccountStatus {
  return typeof value === 'string' && VALID_STATUSES.has(value as ConnectorAccountStatus)
}

function cleanAccount(raw: unknown): ConnectorAccountMeta | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  if (
    typeof r.id !== 'string' ||
    !r.id.trim() ||
    typeof r.connectorId !== 'string' ||
    !r.connectorId ||
    typeof r.identityKey !== 'string' ||
    !r.identityKey ||
    typeof r.label !== 'string' ||
    !r.label
  ) {
    return null
  }
  const now = Date.now()
  return {
    id: r.id,
    connectorId: r.connectorId,
    identityKey: r.identityKey,
    label: r.label,
    status: isStatus(r.status) ? r.status : 'unverified',
    offline: false,
    authEpoch:
      typeof r.authEpoch === 'number' && Number.isInteger(r.authEpoch) && r.authEpoch >= 1
        ? r.authEpoch
        : 1,
    createdAt: typeof r.createdAt === 'number' ? r.createdAt : now,
    updatedAt: typeof r.updatedAt === 'number' ? r.updatedAt : now
  }
}

function repairAccounts(raw: unknown): ConnectorAccountMeta[] {
  if (!Array.isArray(raw)) return []
  const seenIds = new Set<string>()
  const seenIdentities = new Set<string>()
  const out: ConnectorAccountMeta[] = []
  for (const item of raw) {
    const acct = cleanAccount(item)
    if (!acct) continue
    const identityTuple = `${acct.connectorId}\0${acct.identityKey}`
    if (seenIds.has(acct.id) || seenIdentities.has(identityTuple)) continue
    seenIds.add(acct.id)
    seenIdentities.add(identityTuple)
    out.push(acct)
  }
  return out
}

function cleanBindings(
  raw: unknown,
  accounts: readonly ConnectorAccountMeta[]
): Record<string, AccountIdsByConnector> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const validByConnector = new Map<string, Set<string>>()
  for (const acct of accounts) {
    let ids = validByConnector.get(acct.connectorId)
    if (!ids) {
      ids = new Set<string>()
      validByConnector.set(acct.connectorId, ids)
    }
    ids.add(acct.id)
  }
  const out: Record<string, AccountIdsByConnector> = {}
  for (const [wsKey, perConnector] of Object.entries(raw as Record<string, unknown>)) {
    if (!wsKey || !perConnector || typeof perConnector !== 'object' || Array.isArray(perConnector))
      continue
    const cleanPer: AccountIdsByConnector = {}
    for (const [connectorId, saved] of Object.entries(perConnector as Record<string, unknown>)) {
      const valid = validByConnector.get(connectorId)
      const oneOrMore: unknown[] = Array.isArray(saved) ? saved : [saved]
      const ids = [...new Set(oneOrMore)].filter(
        (id): id is string => typeof id === 'string' && !!valid?.has(id)
      )
      if (ids.length > 0) cleanPer[connectorId] = ids
    }
    if (Object.keys(cleanPer).length > 0) out[wsKey] = cleanPer
  }
  return out
}

export interface AddConnectorAccountInput {
  id?: string
  connectorId: string
  identityKey: string
  label: string
  status?: ConnectorAccountStatus
}

export interface ConnectorAccountStoreDeps {
  file: () => string
  normalizeWorkspace?: (workspace: string) => string
  now?: () => number
  newId?: () => string
}

export class ConnectorAccountStore {
  private readonly recordFile: PrivateRecordFile<unknown>
  private readonly normalizeWs: (workspace: string) => string
  private readonly now: () => number
  private readonly newId: () => string
  private loaded = false
  private data: ConnectorStoreFile = {
    version: 1,
    accounts: [],
    bindings: {}
  }
  private readonly offlineIds = new Set<string>()

  constructor(private readonly deps: ConnectorAccountStoreDeps) {
    this.recordFile = new PrivateRecordFile<unknown>(deps.file)
    this.normalizeWs = deps.normalizeWorkspace ?? normalizeConnectorWorkspaceKey
    this.now = deps.now ?? Date.now
    this.newId = deps.newId ?? (() => crypto.randomUUID())
  }

  private ensureLoaded(): ConnectorStoreFile {
    if (!this.loaded) {
      const raw = this.recordFile.get()
      const accounts = repairAccounts(raw.accounts)
      const bindings = cleanBindings(raw.bindings, accounts)
      this.data = { version: 1, accounts, bindings }
      this.loaded = true
    }
    return this.data
  }

  private persist(): void {
    const data = this.ensureLoaded()
    const targetFile = this.deps.file()
    fs.mkdirSync(path.dirname(targetFile), { recursive: true })
    const record = this.recordFile.get()
    for (const key of Object.keys(record)) delete record[key]
    record.version = 1
    record.accounts = data.accounts.map((a) => ({ ...a, offline: false }))
    record.bindings = data.bindings
    this.recordFile.save()
  }

  private withRuntimeOffline(account: ConnectorAccountMeta): ConnectorAccountMeta {
    return { ...account, offline: this.offlineIds.has(account.id) }
  }

  normalizeWorkspace(workspace: string): string {
    return this.normalizeWs(workspace)
  }

  listAccounts(connectorId?: string): ConnectorAccountMeta[] {
    const accounts = this.ensureLoaded().accounts
    const filtered = connectorId ? accounts.filter((a) => a.connectorId === connectorId) : accounts
    return filtered.map((a) => this.withRuntimeOffline(a))
  }

  listReadyAccounts(connectorId: string): ConnectorAccountMeta[] {
    return this.listAccounts(connectorId).filter((a) => a.status === 'ok' && !a.offline)
  }

  getAccount(accountId: string): ConnectorAccountMeta | undefined {
    const found = this.ensureLoaded().accounts.find((a) => a.id === accountId)
    return found ? this.withRuntimeOffline(found) : undefined
  }

  findByIdentity(connectorId: string, identityKey: string): ConnectorAccountMeta | undefined {
    const found = this.ensureLoaded().accounts.find(
      (a) => a.connectorId === connectorId && a.identityKey === identityKey
    )
    return found ? this.withRuntimeOffline(found) : undefined
  }

  addAccount(input: AddConnectorAccountInput): ConnectorAccountMeta {
    const data = this.ensureLoaded()
    if (input.id !== undefined && !input.id.trim()) {
      throw new Error('Connector account id must not be empty.')
    }
    const id = input.id ?? this.newId()
    if (data.accounts.some((a) => a.id === id)) {
      throw new Error(`Connector account id "${id}" already exists.`)
    }
    const duplicate = data.accounts.find(
      (a) => a.connectorId === input.connectorId && a.identityKey === input.identityKey
    )
    if (duplicate) {
      throw new Error(
        `Connector "${input.connectorId}" already has an account for identity "${input.identityKey}".`
      )
    }
    const ts = this.now()
    const created: ConnectorAccountMeta = {
      id,
      connectorId: input.connectorId,
      identityKey: input.identityKey,
      label: input.label,
      status: input.status ?? 'ok',
      offline: false,
      authEpoch: 1,
      createdAt: ts,
      updatedAt: ts
    }
    data.accounts.push(created)
    this.persist()
    return this.withRuntimeOffline(created)
  }

  updateAccount(
    accountId: string,
    patch: { label?: string; status?: ConnectorAccountStatus }
  ): ConnectorAccountMeta | undefined {
    const data = this.ensureLoaded()
    const target = data.accounts.find((a) => a.id === accountId)
    if (!target) return undefined
    let changed = false
    if (patch.label !== undefined && patch.label !== target.label) {
      target.label = patch.label
      changed = true
    }
    if (patch.status !== undefined && patch.status !== target.status) {
      target.status = patch.status
      changed = true
    }
    if (changed) {
      target.updatedAt = this.now()
      this.persist()
    }
    return this.withRuntimeOffline(target)
  }

  setStatus(accountId: string, status: ConnectorAccountStatus): ConnectorAccountMeta | undefined {
    return this.updateAccount(accountId, { status })
  }

  setOffline(accountId: string, offline: boolean): ConnectorAccountMeta | undefined {
    const target = this.ensureLoaded().accounts.find((a) => a.id === accountId)
    if (!target) return undefined
    if (offline) this.offlineIds.add(accountId)
    else this.offlineIds.delete(accountId)
    return this.withRuntimeOffline(target)
  }

  markReconnected(accountId: string, patch?: { label?: string }): ConnectorAccountMeta | undefined {
    const data = this.ensureLoaded()
    const target = data.accounts.find((a) => a.id === accountId)
    if (!target) return undefined
    this.offlineIds.delete(accountId)
    target.status = 'ok'
    target.authEpoch += 1
    if (patch?.label !== undefined) target.label = patch.label
    target.updatedAt = this.now()
    this.persist()
    return this.withRuntimeOffline(target)
  }

  removeAccount(accountId: string): {
    removed: ConnectorAccountMeta | undefined
    clearedWorkspaces: string[]
  } {
    const data = this.ensureLoaded()
    const index = data.accounts.findIndex((a) => a.id === accountId)
    if (index < 0) return { removed: undefined, clearedWorkspaces: [] }
    const [removed] = data.accounts.splice(index, 1)
    this.offlineIds.delete(accountId)
    const clearedWorkspaces: string[] = []
    for (const [wsKey, perConnector] of Object.entries(data.bindings)) {
      const ids = perConnector[removed.connectorId]
      if (!ids?.includes(accountId)) continue
      clearedWorkspaces.push(wsKey)
      this.writeAccountsIn(
        wsKey,
        removed.connectorId,
        ids.filter((id) => id !== accountId)
      )
    }
    this.persist()
    return { removed: { ...removed, offline: false }, clearedWorkspaces }
  }

  accountsIn(workspace: string, connectorId: string): string[] {
    return this.getBindingsForWorkspace(workspace)[connectorId] ?? []
  }

  getBindingsForWorkspace(workspace: string): AccountIdsByConnector {
    return structuredClone(this.ensureLoaded().bindings[this.normalizeWs(workspace)] ?? {})
  }

  allBindings(): Record<string, AccountIdsByConnector> {
    return structuredClone(this.ensureLoaded().bindings)
  }

  setAccountsIn(workspace: string, connectorId: string, accountIds: readonly string[]): void {
    const { accounts } = this.ensureLoaded()
    const ids = [...new Set(accountIds)]
    for (const id of ids) {
      if (!accounts.some((a) => a.id === id && a.connectorId === connectorId)) {
        throw new Error(`Account "${id}" not found for connector "${connectorId}".`)
      }
    }
    this.writeAccountsIn(this.normalizeWs(workspace), connectorId, ids)
    this.persist()
  }

  private writeAccountsIn(wsKey: string, connectorId: string, ids: string[]): void {
    const { bindings } = this.ensureLoaded()
    const per = { ...bindings[wsKey], [connectorId]: ids }
    if (ids.length === 0) delete per[connectorId]
    if (Object.keys(per).length === 0) delete bindings[wsKey]
    else bindings[wsKey] = per
  }

  removeWorkspaceBindings(workspace: string): boolean {
    const data = this.ensureLoaded()
    const wsKey = this.normalizeWs(workspace)
    if (!(wsKey in data.bindings)) return false
    delete data.bindings[wsKey]
    this.persist()
    return true
  }

  moveWorkspaceBindings({ from, to }: MovedRow): void {
    const { bindings } = this.ensureLoaded()
    const old = bindings[this.normalizeWs(from)]
    if (!old) return
    const wsKey = this.normalizeWs(to)
    bindings[wsKey] = { ...old, ...bindings[wsKey] }
    delete bindings[this.normalizeWs(from)]
    this.persist()
  }

  workspacesUsingAccount(accountId: string): string[] {
    const data = this.ensureLoaded()
    const used: string[] = []
    for (const [wsKey, perConnector] of Object.entries(data.bindings)) {
      if (Object.values(perConnector).some((ids) => ids.includes(accountId))) used.push(wsKey)
    }
    return used
  }
}
