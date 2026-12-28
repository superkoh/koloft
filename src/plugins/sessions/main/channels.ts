import type { MainIpc } from '@core/ipc'
import { errorText } from '@core/errorText'
import { ChangedWhileOpen } from '@core/ownerInstructions'
import { backendIdOf } from '@shared/sessionBackend'
import type {
  AttentionEvent,
  BackendAvailability,
  BackendId,
  LeftoverProcess,
  ListeningPort,
  ResumePlan,
  SessionDefaultsRead,
  SessionInfo,
  SessionResumeRequest,
  SessionResumeResult,
  SessionSearchHits,
  WorktreeInfo
} from '@shared/types'
import { CHANNELS, type ForceCloseResult, type InstructionsSaveResult } from '../shared/ipc'
import type { InstructionAskView } from '../shared/instructionAsks'
import type { InstructionAsks } from './instructionAsks'
import type { ProjectSettingsAsks } from './projectSettingsAsks'
import type { WorktreeRecordsOfEveryAgent } from '@core/agent/worktreeRecords'

export interface Backends {
  aliveTabFor(key: string): string | undefined
  transcriptExists(key: string): boolean | Promise<boolean>
  noAccountToResume(key: string): string | null
  resumePlan(key: string): Promise<ResumePlan>
  resume(request: SessionResumeRequest): Promise<SessionResumeResult>
  forgetAvailability(): void
  worktreeRecords: Pick<WorktreeRecordsOfEveryAgent, 'of'>
}

export interface ChannelDeps {
  backends: Backends
  noteActivity(tabId: string): void
  listedAndNotClosing(sessionId: string): Promise<void>
  installed(): Promise<BackendAvailability[]>
  installTool(backend: BackendId): { tabId: string; cwd: string } | null
  list(): SessionInfo[]
  staysOpenInATab(sessionId: string): Promise<boolean>
  archive(id: string): boolean
  setResident(id: string, on: boolean): void
  killTab(tabId: string): Promise<boolean>
  endOnTheMachine(sessionKey: string): Promise<ForceCloseResult>
  closingLoses(sessionId: string, tabId: string): Promise<string[]>
  closeFully(sessionId: string, tabId: string): Promise<void>
  leftovers(): Record<string, LeftoverProcess[]>
  stopLeftover(sessionId: string, pid: number): Promise<boolean>
  stopBackground(tabId: string, itemId: string): Promise<string | null>
  stopInBackground(sessionId: string): Promise<string | null>
  ports(tabId: string): Promise<ListeningPort[] | null>
  search(searchId: number, term: string): void
  attention(): AttentionEvent[]
  clearAttention(tabId: string): void
  mayResumeByHand(sessionId: string): Promise<boolean>
  afterResumeFirstPrompt(tabId: string, prompt: string): void
  lookedAt(tabId: string | null): void
  pagesWaiting(tabIds: string[]): void
  readDefaults(
    workspacePath: string
  ): Promise<Omit<Extract<SessionDefaultsRead, { ok: true }>, 'ok'>>
  writeDefaults(workspacePath: string, raw: unknown): Promise<void>
  saveEveryWorkspace(text: string, opened: string): InstructionsSaveResult
  instructionAsks(): Pick<InstructionAsks, 'views' | 'answer'>
  projectSettings: Pick<ProjectSettingsAsks, 'ofWorkspace' | 'answerFromTheMenu'>
  worktrees(workspacePath: string): Promise<WorktreeInfo[]>
  dirExistsOrThrow(dir: string): Promise<boolean>
}

const NO_SESSION_NAMED = 'Koloft was not told which session to close.'
const NO_SESSION_TO_STOP = 'Koloft was not told which session to stop.'
const NO_COMMAND_NAMED = 'Koloft was not told which command to stop.'

export function registerChannels(ipc: MainIpc, deps: ChannelDeps): void {
  const { backends } = deps
  // PLATFORM§21
  ipc.on(CHANNELS.activity, (id: unknown) => {
    if (typeof id === 'string' && id) deps.noteActivity(id)
  })
  ipc.handle(CHANNELS.list, () => deps.list())
  ipc.handle(
    CHANNELS.staysOpenInATab,
    (id: unknown) => typeof id === 'string' && deps.staysOpenInATab(id)
  )
  ipc.handle(CHANNELS.backends, (recheck: unknown) => {
    if (recheck === true) backends.forgetAvailability()
    return deps.installed()
  })
  ipc.handle(CHANNELS.installTool, (backend: unknown) => {
    const id = backendIdOf(backend)
    return id ? deps.installTool(id) : null
  })
  ipc.handle(CHANNELS.archive, (id: unknown): boolean => {
    if (typeof id !== 'string' || !id) return false
    return deps.archive(id)
  })
  ipc.on(CHANNELS.setResident, (id: unknown, on: unknown) => {
    if (typeof id !== 'string' || !id || typeof on !== 'boolean') return
    deps.setResident(id, on)
  })
  ipc.handle(CHANNELS.forceClose, async (id: unknown): Promise<ForceCloseResult> => {
    if (typeof id !== 'string' || !id) return { ok: false, ownerToldWhy: false }
    const tabId = backends.aliveTabFor(id)
    if (!tabId) return deps.endOnTheMachine(id)
    const ok = await deps.killTab(tabId)
    return { ok, ownerToldWhy: !ok }
  })
  const ids = (id: unknown, tabId: unknown): [string, string] | null =>
    typeof id === 'string' && id && typeof tabId === 'string' && tabId ? [id, tabId] : null
  ipc.handle(CHANNELS.closingLoses, async (id: unknown, tabId: unknown): Promise<string[]> => {
    const both = ids(id, tabId)
    return both ? deps.closingLoses(...both) : [NO_SESSION_NAMED]
  })
  ipc.handle(CHANNELS.closeFully, async (id: unknown, tabId: unknown): Promise<void> => {
    const both = ids(id, tabId)
    if (both) await deps.closeFully(...both)
  })
  // CC§2
  ipc.handle(CHANNELS.transcriptExists, (id: unknown): boolean | Promise<boolean> => {
    if (typeof id !== 'string' || !id) return false
    return backends.transcriptExists(id)
  })
  ipc.handle(CHANNELS.noAccountToResume, (id: unknown): string | null => {
    if (typeof id !== 'string' || !id) return null
    return backends.noAccountToResume(id)
  })
  ipc.on(CHANNELS.search, (searchId: unknown, term: unknown) => {
    if (typeof searchId !== 'number' || typeof term !== 'string') return
    deps.search(searchId, term)
  })
  ipc.handle(CHANNELS.leftovers, () => deps.leftovers())
  ipc.handle(CHANNELS.ports, (tabId: unknown) =>
    typeof tabId === 'string' ? deps.ports(tabId) : null
  )
  ipc.handle(CHANNELS.stopLeftover, (sessionId: unknown, pid: unknown) =>
    typeof sessionId === 'string' && typeof pid === 'number'
      ? deps.stopLeftover(sessionId, pid)
      : false
  )
  ipc.handle(CHANNELS.stopBackground, (tabId: unknown, itemId: unknown) => {
    const both = ids(tabId, itemId)
    return both ? deps.stopBackground(...both) : NO_COMMAND_NAMED
  })
  ipc.handle(CHANNELS.stopInBackground, (id: unknown) =>
    typeof id === 'string' ? deps.stopInBackground(id) : NO_SESSION_TO_STOP
  )
  ipc.handle(CHANNELS.resumePlan, async (id: unknown): Promise<ResumePlan> => {
    if (typeof id !== 'string' || !id) return { action: 'unavailable', reason: 'not-found' }
    await deps.listedAndNotClosing(id)
    return backends.resumePlan(id)
  })
  ipc.handle(CHANNELS.resume, async (req: SessionResumeRequest) => {
    if (typeof req?.sessionId !== 'string') return { ok: false, code: 'invalid-args' }
    try {
      if (req.byHand && !(await deps.mayResumeByHand(req.sessionId)))
        return { ok: false, code: 'called-off' }
    } catch (error) {
      return { ok: false, code: 'backend', message: errorText(error) }
    }
    const res = await backends.resume(req)
    if (res.ok && typeof req.firstPrompt === 'string' && req.firstPrompt)
      deps.afterResumeFirstPrompt(res.id, req.firstPrompt)
    return res
  })
  ipc.handle(CHANNELS.attentionList, () => deps.attention())
  ipc.on(CHANNELS.clearAttention, (tabId: unknown) => {
    if (typeof tabId === 'string' && tabId) deps.clearAttention(tabId)
  })
  ipc.on(CHANNELS.activeTab, (id: string | null) => {
    deps.lookedAt(typeof id === 'string' && id ? id : null)
  })
  ipc.on(CHANNELS.pagesWaiting, (tabIds: unknown) => {
    if (Array.isArray(tabIds)) deps.pagesWaiting(tabIds.filter((id) => typeof id === 'string'))
  })
  ipc.handle(CHANNELS.defaultsRead, async (workspacePath: string): Promise<SessionDefaultsRead> => {
    try {
      return { ok: true, ...(await deps.readDefaults(workspacePath)) }
    } catch (error) {
      return { ok: false, error: errorText(error) }
    }
  })
  ipc.handle(CHANNELS.defaultsWrite, (workspacePath: string, raw: unknown) =>
    deps.writeDefaults(workspacePath, raw).then(
      () => ({ ok: true }),
      (error: unknown) => ({
        ok: false,
        error: errorText(error),
        ...(error instanceof ChangedWhileOpen && { inUse: error.inUse })
      })
    )
  )
  ipc.handle(
    CHANNELS.everyWorkspaceSave,
    (text: unknown, opened: unknown): InstructionsSaveResult =>
      typeof text === 'string' && typeof opened === 'string'
        ? deps.saveEveryWorkspace(text, opened)
        : { ok: false, error: 'Koloft could not read the text.' }
  )
  ipc.handle(CHANNELS.instructionAsksList, () => deps.instructionAsks().views())
  ipc.handle(CHANNELS.instructionAnswer, (id: unknown, agreed: unknown): void => {
    if (typeof id === 'string' && typeof agreed === 'boolean')
      deps.instructionAsks().answer(id, agreed)
  })
  ipc.handle(CHANNELS.projectSettingsRead, (workspacePath: string) =>
    deps.projectSettings.ofWorkspace(workspacePath)
  )
  ipc.handle(CHANNELS.projectSettingsAnswer, (id: unknown, agreed: unknown): void => {
    if (typeof id === 'string' && typeof agreed === 'boolean')
      deps.projectSettings.answerFromTheMenu(id, agreed)
  })
  ipc.handle(CHANNELS.worktrees, async (p: string) => {
    const trees = await deps.worktrees(p)
    const recorded = backends.worktreeRecords.of(p)
    const there = await Promise.all(
      recorded.map(
        ({ record }) =>
          record.state === 'ready' &&
          deps.dirExistsOrThrow(record.worktreePath).catch(() => undefined)
      )
    )
    for (const [i, { backendId, record }] of recorded.entries()) {
      if (there[i]) continue
      const existing = trees.find((t) => t.dir === record.worktreePath)
      if (there[i] === undefined) {
        if (!existing)
          trees.push({
            name: record.worktreeName,
            dir: record.worktreePath,
            branch: record.worktreeBranch ?? undefined
          })
      } else if (existing) {
        existing.recoveryResourceId = record.id
        existing.recoveryBackend = backendId
      } else
        trees.push({
          name: record.worktreeName,
          dir: record.worktreePath,
          branch: record.worktreeBranch ?? undefined,
          recoveryResourceId: record.id,
          recoveryBackend: backendId
        })
    }
    return trees
  })
}

export const pushes = (ipc: MainIpc) => ({
  sessions: (sessions: SessionInfo[]): boolean => ipc.push(CHANNELS.update, sessions),
  toolsChanged: (): boolean => ipc.push(CHANNELS.toolsChanged),
  relocated: (e: { tabId: string; dir: string; backendId: BackendId }): boolean =>
    ipc.push(CHANNELS.relocated, e),
  leftovers: (leftovers: Record<string, LeftoverProcess[]>): boolean =>
    ipc.push(CHANNELS.leftovers, leftovers),
  searchHits: (found: SessionSearchHits): boolean => ipc.push(CHANNELS.searchHits, found),
  attention: (pending: AttentionEvent[]): boolean => ipc.push(CHANNELS.attentionChanged, pending),
  activateTab: (tabId: string): boolean => ipc.push(CHANNELS.activateTab, { tabId }),
  instructionAsks: (asks: InstructionAskView[]): boolean => ipc.push(CHANNELS.instructionAsks, asks)
})
