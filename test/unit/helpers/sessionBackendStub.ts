import { vi } from 'vitest'
import type { SessionBackend } from '../../../src/core/agent/sessionBackends'
import { KEEPS_NO_WORKTREE_RECORDS } from '../../../src/core/agent/worktreeRecords'
import { rowsKeptInMemory } from '../../../src/agents/kit/main/rowsKeptInMemory'
import type { BackendId, BackendSessionInfo, BackendSessionRow } from '@shared/types'
import type { AgentAsks } from '../../../src/core/agent/ask'

export const ASKS_NOTHING: AgentAsks = {
  askNow: () => undefined,
  askShown: () => undefined,
  pendingAsk: async () => undefined,
  answer: async () => ({ refused: 'no-ask' }),
  takesAReplyNow: () => false,
  closeItsQuestionsForAMessage: async () => false,
  waitsOnAnAnswerItsHookHolds: () => false,
  askGone: () => {},
  toolRan: () => false,
  forgetAsks: () => {},
  answersMayComeFromElsewhere: () => {},
  askWentUnanswered: () => false,
  listenToAsks: () => () => {}
}

export function stubBackend(
  id: BackendId,
  rows: () => Promise<BackendSessionRow[]> = async () => [],
  sessions: BackendSessionInfo[] = []
) {
  return {
    id,
    availability: async () => ({ id, available: true }),
    list: () => sessions,
    historyRows: rows,
    create: async () => ({ ok: true as const, id: 'tab', cwd: '/repo' }),
    resume: async () => ({ ok: true as const, id: 'tab', cwd: '/repo' }),
    forgetAvailability: () => {},
    resumePlan: async () => ({ action: 'unavailable' as const, reason: 'not-found' as const }),
    takeBack: async () => {},
    hasTab: () => false,
    workspaceOfTab: () => undefined,
    tabsIn: () => [],
    aliveTabFor: () => undefined,
    runningBindings: () => new Map<string, string>(),
    stop: () => {},
    archive: () => true,
    adopt: () => {},
    transcriptExists: () => true,
    observe: () => {},
    occupantOf: () => null,
    worktreeRecords: KEEPS_NO_WORKTREE_RECORDS,
    accountUsable: () => true,
    trustsFolder: () => true,
    projectSettingsIn: async () => null,
    toldBesidesTheWorkspace: (): string[] => [],
    turns: async () => [],
    turnsInOrder: async () => [],
    transcriptPlaces: () => undefined,
    permissionAResumeKeeps: () => undefined,
    permissionClass: () => 'prompting' as const,
    ownerWordsItQuotes: () => null,
    accountItPicked: () => undefined,
    peerNames: () => async () => null,
    runningElsewhere: () => false,
    workStillRunning: async () => false,
    tabExited: () => {},
    leftSomeRunningWithNoTab: () => false,
    quitWaitsForIt: () => false,
    endBeforeQuit: async () => {},
    flushSync: () => {},
    beforeWorkspaceRemoved: async () => {},
    showsPromptBeforeBind: () => false,
    queueDrained: () => true,
    sessionGone: () => false,
    noticeRemoteExits: () => {},
    mirrorPulled: () => {},
    foldersToMirrorFrom: () => [],
    tmuxOfTab: () => undefined,
    tabOfTmuxSession: () => undefined,
    machineOfTab: () => undefined,
    machinesWithTabs: () => [],
    sessionsRunningOnTheMachine: () => [],
    endOnTheMachine: async () => false,
    goneFromTheMachine: () => true,
    worktreeExitWatch: () => undefined,
    showsAPanel: async () => undefined,
    stopBackground: async () => null,
    stopInBackground: async () => null,
    send: async () => 'taken' as const,
    mightNotTakeAMessageNow: async () => false,
    handOverLaunch: (): never => {
      throw new Error('a stub backend starts no session handed over')
    },
    ...rowsKeptInMemory({
      rows: () => [],
      members: () => new Set<string>(),
      localHistoryFolders: async () => []
    }),
    ...ASKS_NOTHING
  } satisfies SessionBackend
}

export const lifecycle = () => ({
  prompted: vi.fn(),
  didSomething: vi.fn(),
  bound: vi.fn(),
  exited: vi.fn(),
  clearAttention: vi.fn(),
  open: vi.fn(),
  turnEnded: vi.fn(),
  asked: vi.fn(),
  promptBeforeBind: vi.fn(),
  unseenTurn: vi.fn()
})
