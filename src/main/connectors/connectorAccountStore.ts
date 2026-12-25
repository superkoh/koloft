import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import {
  INBOX_EVERY_MIN_AT_FIRST,
  INBOX_WISH_MAX_CHARS,
  isInboxEveryMin,
  type AccountInboxSetting,
  type ConnectorAccountMeta,
  type ConnectorAccountStatus,
  type ConnectorStoreFile,
  type InboxEveryMin
} from '@core/connector'
import { PrivateRecordFile } from '@core/privateFile'
import { formatRemoteKey, parseRemoteKey } from '@shared/remoteKey'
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

const NOT_IN_THE_INBOX: AccountInboxSetting = { on: false, wish: '' }

function cleanInboxSetting(raw: unknown): AccountInboxSetting | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const { on, wish } = raw as Record<string, unknown>
  return {
    on: on === true,
    wish: typeof wish === 'string' ? wish.trim().slice(0, INBOX_WISH_MAX_CHARS) : ''
  }
}

function cleanInboxEveryMin(raw: unknown): Record<string, InboxEveryMin> {
  return Object.fromEntries(
    Object.entries(raw && typeof raw === 'object' ? raw : {}).filter(
      (entry): entry is [string, InboxEveryMin] => isInboxEveryMin(entry[1])
    )
  )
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
  const inbox = cleanInboxSetting(r.inbox)
  return {
    id: r.id,
    connectorId: r.connectorId,
    identityKey: r.identityKey,
    label: r.label,
    isDefault: r.isDefault === true,
    status: isStatus(r.status) ? r.status : 'unverified',
    offline: false,
    authEpoch:
      typeof r.authEpoch === 'number' && Number.isInteger(r.authEpoch) && r.authEpoch >= 1
        ? r.authEpoch
        : 1,
    createdAt: typeof r.createdAt === 'number' ? r.createdAt : now,
    updatedAt: typeof r.updatedAt === 'number' ? r.updatedAt : now,
    ...(inbox && { inbox })
  }
}

function repairAccounts(raw: unknown): ConnectorAccountMeta[] {
  if (!Array.isArray(raw)) return []
  const seenIds = new Set<string>()
  const seenIdentities = new Set<string>()
  const hasDefault = new Set<string>()
  const out: ConnectorAccountMeta[] = []
  for (const item of raw) {
    const acct = cleanAccount(item)
    if (!acct) continue
    const identityTuple = `${acct.connectorId}\0${acct.identityKey}`
    if (seenIds.has(acct.id) || seenIdentities.has(identityTuple)) continue
    seenIds.add(acct.id)
    seenIdentities.add(identityTuple)
    if (acct.isDefault) {
      if (hasDefault.has(acct.connectorId)) acct.isDefault = false
      else hasDefault.add(acct.connectorId)
    }
    out.push(acct)
  }
  return out
}

function cleanBindings(
  raw: unknown,
  accounts: readonly ConnectorAccountMeta[]
): Record<string, Record<string, string>> {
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
  const out: Record<string, Record<string, string>> = {}
  for (const [wsKey, perConnector] of Object.entries(raw as Record<string, unknown>)) {
    if (!wsKey || !perConnector || typeof perConnector !== 'object' || Array.isArray(perConnector))
      continue
    const cleanPer: Record<string, string> = {}
    for (const [connectorId, accountId] of Object.entries(
      perConnector as Record<string, unknown>
    )) {
      if (
        connectorId &&
        typeof accountId === 'string' &&
        validByConnector.get(connectorId)?.has(accountId)
      ) {
        cleanPer[connectorId] = accountId
      }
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
  isDefault?: boolean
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
  private data: Required<ConnectorStoreFile> = {
    version: 1,
    accounts: [],
    bindings: {},
    inboxEveryMin: {}
  }
  private readonly offlineIds = new Set<string>()

  constructor(private readonly deps: ConnectorAccountStoreDeps) {
    this.recordFile = new PrivateRecordFile<unknown>(deps.file)
    this.normalizeWs = deps.normalizeWorkspace ?? normalizeConnectorWorkspaceKey
    this.now = deps.now ?? Date.now
    this.newId = deps.newId ?? (() => crypto.randomUUID())
  }

  private ensureLoaded(): Required<ConnectorStoreFile> {
    if (!this.loaded) {
      const raw = this.recordFile.get()
      const accounts = repairAccounts(raw.accounts)
      const bindings = cleanBindings(raw.bindings, accounts)
      const inboxEveryMin = cleanInboxEveryMin(raw.inboxEveryMin)
      this.data = { version: 1, accounts, bindings, inboxEveryMin }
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
    record.inboxEveryMin = data.inboxEveryMin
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
    const existingForConnector = data.accounts.filter((a) => a.connectorId === input.connectorId)
    const shouldBeDefault = input.isDefault ?? existingForConnector.length === 0
    if (shouldBeDefault) {
      for (const acct of existingForConnector) acct.isDefault = false
    }
    const ts = this.now()
    const created: ConnectorAccountMeta = {
      id,
      connectorId: input.connectorId,
      identityKey: input.identityKey,
      label: input.label,
      isDefault: shouldBeDefault,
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

  setDefaultAccount(connectorId: string, accountId: string): boolean {
    const data = this.ensureLoaded()
    const target = data.accounts.find((a) => a.connectorId === connectorId && a.id === accountId)
    if (!target) return false
    const ts = this.now()
    for (const acct of data.accounts) {
      if (acct.connectorId !== connectorId) continue
      const nextDefault = acct.id === accountId
      if (acct.isDefault !== nextDefault) {
        acct.isDefault = nextDefault
        acct.updatedAt = ts
      }
    }
    this.persist()
    return true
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

  inboxSetting(accountId: string): AccountInboxSetting {
    return this.getAccount(accountId)?.inbox ?? NOT_IN_THE_INBOX
  }

  setInboxSetting(accountId: string, patch: Partial<AccountInboxSetting>): boolean {
    const target = this.ensureLoaded().accounts.find((a) => a.id === accountId)
    if (!target) return false
    target.inbox = cleanInboxSetting({ ...this.inboxSetting(accountId), ...patch })
    target.updatedAt = this.now()
    this.persist()
    return true
  }

  inboxEveryMin(connectorId: string): InboxEveryMin {
    return this.ensureLoaded().inboxEveryMin[connectorId] ?? INBOX_EVERY_MIN_AT_FIRST
  }

  setInboxEveryMin(connectorId: string, everyMin: InboxEveryMin): void {
    this.ensureLoaded().inboxEveryMin[connectorId] = everyMin
    this.persist()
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
    if (removed.isDefault) {
      const sameConnector = data.accounts.filter((a) => a.connectorId === removed.connectorId)
      if (sameConnector.length > 0) {
        const oldest = sameConnector.reduce((best, cur) =>
          cur.createdAt < best.createdAt ? cur : best
        )
        oldest.isDefault = true
        oldest.updatedAt = this.now()
      }
    }
    const clearedWorkspaces: string[] = []
    for (const [wsKey, perConnector] of Object.entries(data.bindings)) {
      let wsChanged = false
      for (const [connectorId, boundId] of Object.entries(perConnector)) {
        if (boundId === accountId) {
          delete perConnector[connectorId]
          wsChanged = true
        }
      }
      if (wsChanged) {
        clearedWorkspaces.push(wsKey)
        if (Object.keys(perConnector).length === 0) delete data.bindings[wsKey]
      }
    }
    this.persist()
    return { removed: { ...removed, offline: false }, clearedWorkspaces }
  }

  getBinding(workspace: string, connectorId: string): string | undefined {
    const wsKey = this.normalizeWs(workspace)
    return this.ensureLoaded().bindings[wsKey]?.[connectorId]
  }

  getBindingsForWorkspace(workspace: string): Record<string, string> {
    const wsKey = this.normalizeWs(workspace)
    return { ...(this.ensureLoaded().bindings[wsKey] ?? {}) }
  }

  allBindings(): Record<string, Record<string, string>> {
    const bindings = this.ensureLoaded().bindings
    const copy: Record<string, Record<string, string>> = {}
    for (const [wsKey, perConnector] of Object.entries(bindings)) {
      copy[wsKey] = { ...perConnector }
    }
    return copy
  }

  setBinding(workspace: string, connectorId: string, accountId: string): void {
    const data = this.ensureLoaded()
    const account = data.accounts.find((a) => a.id === accountId && a.connectorId === connectorId)
    if (!account) {
      throw new Error(`Account "${accountId}" not found for connector "${connectorId}".`)
    }
    const wsKey = this.normalizeWs(workspace)
    data.bindings[wsKey] = { ...(data.bindings[wsKey] ?? {}), [connectorId]: accountId }
    this.persist()
  }

  clearBinding(workspace: string, connectorId: string): boolean {
    const data = this.ensureLoaded()
    const wsKey = this.normalizeWs(workspace)
    const per = data.bindings[wsKey]
    if (!per || !(connectorId in per)) return false
    delete per[connectorId]
    if (Object.keys(per).length === 0) delete data.bindings[wsKey]
    this.persist()
    return true
  }

  removeWorkspaceBindings(workspace: string): boolean {
    const data = this.ensureLoaded()
    const wsKey = this.normalizeWs(workspace)
    if (!(wsKey in data.bindings)) return false
    delete data.bindings[wsKey]
    this.persist()
    return true
  }

  workspacesUsingAccount(accountId: string): string[] {
    const data = this.ensureLoaded()
    const used: string[] = []
    for (const [wsKey, perConnector] of Object.entries(data.bindings)) {
      if (Object.values(perConnector).includes(accountId)) used.push(wsKey)
    }
    return used
  }
}
