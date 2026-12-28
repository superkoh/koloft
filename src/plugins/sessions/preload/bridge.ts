import type { PreloadIpc } from '@core/ipc'
import type {
  AttentionEvent,
  BackendAvailability,
  BackendId,
  LeftoverProcess,
  ListeningPort,
  ResumePlan,
  SessionDefaultsDraft,
  SessionDefaultsRead,
  SessionInfo,
  SessionResumeRequest,
  SessionResumeResult,
  SessionSearchHits,
  WorktreeInfo
} from '@shared/types'
import { CHANNELS, type ForceCloseResult, type InstructionsSaveResult } from '../shared/ipc'
import type { InstructionAskView } from '../shared/instructionAsks'
import type { ProjectSettingsAskView } from '../shared/projectSettingsAsk'

export interface SessionsBridge {
  sessions: {
    backends(recheck?: boolean): Promise<BackendAvailability[]>
    installTool(backend: BackendId): Promise<{ tabId: string; cwd: string } | null>
    onToolsChanged(cb: () => void): () => void
    onUpdate(cb: (sessions: SessionInfo[]) => void): () => void
    onRelocated(cb: (e: { tabId: string; dir: string; backendId: BackendId }) => void): () => void
    noteActivity(tabId: string): void
    list(): Promise<SessionInfo[]>
    staysOpenInATab(sessionId: string): Promise<boolean>
    resumePlan(sessionId: string): Promise<ResumePlan>
    resume(req: SessionResumeRequest): Promise<SessionResumeResult>
    archive(id: string): Promise<boolean>
    setResident(id: string, on: boolean): void
    forceClose(id: string): Promise<ForceCloseResult>
    closingLoses(id: string, tabId: string): Promise<string[]>
    closeFully(id: string, tabId: string): Promise<void>
    // CC§2
    transcriptExists(sessionId: string): Promise<boolean>
    noAccountToResume(sessionId: string): Promise<string | null>
    leftovers(): Promise<Record<string, LeftoverProcess[]>>
    onLeftovers(cb: (leftovers: Record<string, LeftoverProcess[]>) => void): () => void
    stopLeftover(sessionId: string, pid: number): Promise<boolean>
    stopBackground(tabId: string, itemId: string): Promise<string | null>
    stopInBackground(sessionId: string): Promise<string | null>
    ports(tabId: string): Promise<ListeningPort[] | null>
    search(searchId: number, term: string): void
    onSearchHits(cb: (found: SessionSearchHits) => void): () => void
    worktrees(workspacePath: string): Promise<WorktreeInfo[]>
  }
  attention: {
    list(): Promise<AttentionEvent[]>
    activeTab(id: string | null): void
    clear(tabId: string): void
    pagesWaiting(tabIds: readonly string[]): void
    onActivateTab(cb: (tabId: string) => void): () => void
    onChanged(cb: (pending: AttentionEvent[]) => void): () => void
  }
  sessionDefaults: {
    read(workspacePath: string): Promise<SessionDefaultsRead>
    write(
      workspacePath: string,
      defaults: SessionDefaultsDraft
    ): Promise<{ ok: boolean; error?: string; inUse?: string }>
    saveEveryWorkspace(text: string, opened: string): Promise<InstructionsSaveResult>
  }
  instructionAsks: {
    list(): Promise<InstructionAskView[]>
    onAsks(cb: (asks: InstructionAskView[]) => void): () => void
    answer(id: string, agreed: boolean): Promise<void>
  }
  projectSettings: {
    read(workspacePath: string): Promise<ProjectSettingsAskView[]>
    answer(id: string, agreed: boolean): Promise<void>
  }
}

export const bridge = (ipc: PreloadIpc): SessionsBridge => ({
  sessions: {
    backends: (recheck) => ipc.invoke(CHANNELS.backends, recheck === true),
    installTool: (backend) => ipc.invoke(CHANNELS.installTool, backend),
    onToolsChanged: (cb) => ipc.listen(CHANNELS.toolsChanged, () => cb()),
    onUpdate: (cb) => ipc.listen(CHANNELS.update, cb),
    onRelocated: (cb) => ipc.listen(CHANNELS.relocated, cb),
    noteActivity: (tabId) => ipc.send(CHANNELS.activity, tabId),
    list: () => ipc.invoke(CHANNELS.list),
    staysOpenInATab: (id) => ipc.invoke(CHANNELS.staysOpenInATab, id),
    resumePlan: (id) => ipc.invoke(CHANNELS.resumePlan, id),
    resume: (req) => ipc.invoke(CHANNELS.resume, req),
    archive: (id) => ipc.invoke(CHANNELS.archive, id),
    setResident: (id, on) => ipc.send(CHANNELS.setResident, id, on),
    forceClose: (id) => ipc.invoke(CHANNELS.forceClose, id),
    closingLoses: (id, tabId) => ipc.invoke(CHANNELS.closingLoses, id, tabId),
    closeFully: (id, tabId) => ipc.invoke(CHANNELS.closeFully, id, tabId),
    transcriptExists: (id) => ipc.invoke(CHANNELS.transcriptExists, id),
    noAccountToResume: (id) => ipc.invoke(CHANNELS.noAccountToResume, id),
    leftovers: () => ipc.invoke(CHANNELS.leftovers),
    onLeftovers: (cb) => ipc.listen(CHANNELS.leftovers, cb),
    stopLeftover: (sessionId, pid) => ipc.invoke(CHANNELS.stopLeftover, sessionId, pid),
    stopBackground: (tabId, itemId) => ipc.invoke(CHANNELS.stopBackground, tabId, itemId),
    stopInBackground: (sessionId) => ipc.invoke(CHANNELS.stopInBackground, sessionId),
    ports: (tabId) => ipc.invoke(CHANNELS.ports, tabId),
    search: (searchId, term) => ipc.send(CHANNELS.search, searchId, term),
    onSearchHits: (cb) => ipc.listen(CHANNELS.searchHits, cb),
    worktrees: (workspacePath) => ipc.invoke(CHANNELS.worktrees, workspacePath)
  },
  attention: {
    list: () => ipc.invoke(CHANNELS.attentionList),
    activeTab: (id) => ipc.send(CHANNELS.activeTab, id),
    clear: (tabId) => ipc.send(CHANNELS.clearAttention, tabId),
    pagesWaiting: (tabIds) => ipc.send(CHANNELS.pagesWaiting, tabIds),
    onActivateTab: (cb) => ipc.listen(CHANNELS.activateTab, (p: { tabId: string }) => cb(p.tabId)),
    onChanged: (cb) => ipc.listen(CHANNELS.attentionChanged, cb)
  },
  sessionDefaults: {
    read: (workspacePath) => ipc.invoke(CHANNELS.defaultsRead, workspacePath),
    write: (workspacePath, defaults) => ipc.invoke(CHANNELS.defaultsWrite, workspacePath, defaults),
    saveEveryWorkspace: (text, opened) => ipc.invoke(CHANNELS.everyWorkspaceSave, text, opened)
  },
  instructionAsks: {
    list: () => ipc.invoke(CHANNELS.instructionAsksList),
    onAsks: (cb) => ipc.listen(CHANNELS.instructionAsks, cb),
    answer: (id, agreed) => ipc.invoke(CHANNELS.instructionAnswer, id, agreed)
  },
  projectSettings: {
    read: (workspacePath) => ipc.invoke(CHANNELS.projectSettingsRead, workspacePath),
    answer: (id, agreed) => ipc.invoke(CHANNELS.projectSettingsAnswer, id, agreed)
  }
})
