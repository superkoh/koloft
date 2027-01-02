import fs from 'fs'
import path from 'path'
import { describe, expect, it, vi } from 'vitest'
import { tempFolderGoneAfterTheTest } from '../../helpers/tempFolder'
import {
  findSessionRow,
  findSiblingTarget,
  parseNewSessionArgs,
  sessionSays,
  sessionVerb,
  THAT_IS_YOU,
  WAITS_FOR_A_CLOSED_OR_BUSY_TARGET_MS,
  workspaceVerb,
  type ClosableSession,
  type SessionVerbDeps,
  type Target
} from '../../../../src/plugins/sessions/main/sessionVerbs'
import { RepliesOwed } from '../../../../src/plugins/sessions/main/repliesOwed'
import type { SaysWords } from '../../../../src/plugins/sessions/main/sessionAsks'
import type { PinnedWorkspace } from '../../../../src/plugins/sessions/api'
import { A_HELPER_HAS_IT } from '../../../../src/plugins/sessions/shared/messageOpenings'
import type { PendingAsk } from '../../../../src/core/agent/ask'
import {
  crossSessionLine,
  koloftMessageIn
} from '../../../../src/agents/claude/main/crossSessionMessage'
import type { TranscriptPlaces } from '../../../../src/core/transcriptPlaces'
import type { ModeClass, SentNote } from '../../../../src/core/agent/sessionBackends'
import { agentsAsking } from '../../helpers/agentAsks'
import { everyAgentsMessages } from '../../helpers/agentMessages'
import { testCommands } from '../../helpers/testCommands'
import { opensAsOnlyKoloftSends } from '../../../../src/plugins/sessions/main/hooks'
import { butlersFolderClaim } from '../../../../src/plugins/butler/api'
import {
  Moments,
  SESSION_STARTED,
  SESSION_STARTING,
  type TabEnded
} from '../../../../src/core/moment'
import { PLUGINS } from '../../../../src/plugins/list'
import {
  butlersWords,
  tellEachHelperItsRole
} from '../../../../src/plugins/butler/main/sessionHooks'
import {
  giveEachStartedSessionARoom,
  withoutTheRelayTag
} from '../../../../src/plugins/discord/main/sessionHooks'

const OLDER_A_HELPER_HAS_IT =
  '(From Koloft: the owner asked for something, and Koloft hands it to a helper of yours, which has the request and reports back to you. Nothing is needed from you now.)'
import { ownerSays } from '../../../../src/shared/agentGuide'
import { handoverPreamble } from '../../../../src/plugins/sessions/main/handoverPreamble'
import { NO_TAKEN_WORDS_NOT_SENT } from '../../../../src/plugins/sessions/main/dialog'
import {
  ANSWER_ON_ITS_WAY,
  BEHIND_ANOTHER_ASK,
  NO_LONGER_OPEN,
  ONLY_IN_THE_TERMINAL,
  SessionAsks,
  SHOWS_NO_DIALOG,
  UNSENT_WORDS_IN_THE_WAY
} from '../../../../src/plugins/sessions/main/sessionAsks'
import { everyAgentsHandOver } from '../../helpers/agentHandOver'
import { StartedSessions } from '../../../../src/plugins/sessions/main/startedSessions'
import { textItCannotHold } from '../../../../src/plugins/sessions/main/messageText'
import { SESSION_BACKENDS, turnedOffLine } from '../../../../src/shared/sessionBackend'
import {
  A_CLOSE_IS_ANSWERED_WITHIN_MS,
  AGENT_SHIM_WAITS_MS,
  EXIT_USAGE,
  type AgentCaller,
  type AgentReply
} from '../../../../src/core/command'
import type {
  BackendId,
  CreateTabOptions,
  OwnPick,
  SessionInfo,
  SessionRow,
  SessionStatus,
  WorkspaceRows
} from '../../../../src/shared/types'
import type { Turn, TurnCutShort, TurnInOrder, TurnLine } from '../../../../src/shared/turns'

const WS = '/work/app'
const USER_DATA = '/data'
const BUTLER_FOLDER = butlersFolderClaim(USER_DATA).path
const BUTLER_HELPER_ROLE = 'You help Alfred.'
const OTHER_WS = '/work/site'
const PINNED: PinnedWorkspace[] = [
  { path: WS, missing: false },
  { path: OTHER_WS, missing: false },
  { path: '/old/site', missing: false },
  { path: '/work/gone', missing: true },
  { path: 'ssh://box/srv/api', missing: false }
]
const CODEX_THREAD = '0199c3f2-7a41-7c30-9e55-1d2b8f6a0c11'
const OTHER_THREAD = '0199c3f2-7a41-7c30-9e55-1d2b8f6a0c22'
const A_CONDUCTORS_ID = expect.stringMatching(/^koloft-conductor-/)
const PICKED = ['--model', 'any', '--effort', 'low']

function session(
  tabId: string,
  backendId: BackendId,
  over: Partial<SessionInfo> = {}
): SessionInfo {
  return {
    tabId,
    backendId,
    host: 'local',
    sessionId: `${tabId}-session`,
    title: `${tabId} title`,
    cwd: WS,
    treeRoot: WS,
    alive: true,
    updatedAt: 1,
    ...over
  }
}

type Launch = CreateTabOptions & { kind: BackendId }
type CallerFrom = Omit<AgentCaller, 'session'>

interface PickAsked {
  backend: BackendId
  named: OwnPick
  from: Parameters<SessionVerbDeps['pickFor']>[2]
}

function inOrder(turn: Turn): TurnInOrder {
  const reply: TurnLine[] = turn.reply ? [{ who: 'assistant', text: turn.reply, at: turn.at }] : []
  return { lines: [...turn.said, ...reply], cutShort: turn.cutShort, error: turn.error }
}

interface Conducting {
  scopes?: Record<string, string>
  sidebar?: WorkspaceRows[]
  turns?: Record<string, Turn[]>
  turnsInOrder?: Record<string, TurnInOrder[]>
  transcripts?: Record<string, TranscriptPlaces>
  quotedPrompts?: Record<string, string>
  conductors?: Record<string, Target>
  ready?: (tabId: string, turnEnded: boolean, ms: number) => boolean | Promise<boolean>
  bound?: (tabId: string, ms: number) => boolean
  bypass?: string[]
  cannotStopInBackground?: string
  answer?: (
    tabId: string,
    reply: string,
    sayAsItsOwnMessage: SaysWords,
    askId?: string,
    itsWordsFollow?: () => void
  ) => string | undefined | Promise<string | undefined>
  waitingAsk?: (tabId: string) => PendingAsk | undefined
  screen?: SessionVerbDeps['screen']
  titleReply?: string | null
  worktreeNameReply?: string | null
  translation?: string | null
  asking?: string[]
  asleep?: Record<string, { stillAsks: boolean }>
  endedUnexpectedly?: string[]
  staysEnded?: SessionVerbDeps['staysEnded']
  opening?: string[]
  worktrees?: string[]
  namesTakenOffTheList?: string[]
  leftOf?: Record<string, string[]>
  removalsNeverEnd?: boolean
  whyItWasNotClosed?: (target: ClosableSession) => string | void | Promise<string | void>
  noAnswerReachesTheAsker?: boolean
  turnedOff?: BackendId[]
  sessionMethods?: { defaultBackend: BackendId; enabled: Record<BackendId, boolean> }
  noUsableAccount?: BackendId[]
  notInstalled?: BackendId[]
  pinnedWorkspaces?: PinnedWorkspace[]
  pickFor?: SessionVerbDeps['pickFor']
  rooms?: Record<string, string>
  answeringDiscord?: string[]
  asksANudgesQuestion?: string[]
  unreachable?: string[]
  goesIn?: (tabId: string) => Promise<void>
  resumed?: Promise<void>
  ownersModelSettingRefuses?: string
  workspaces?: Record<string, string>
}

function harness(
  sessions: SessionInfo[],
  peerNames: Record<string, string> = {},
  left: string[] = [],
  conducting: Conducting = {},
  cold: ClosableSession[] = []
): {
  verb: (args: string[], from: CallerFrom) => Promise<AgentReply>
  aMessageIsOnItsWay: (tabId: string) => boolean
  turnEnded: (
    tabId: string,
    reply: string,
    said?: string | string[],
    extra?: {
      cutShort?: TurnCutShort
      error?: string
      endedAfterTheNextBegan?: boolean
      lastReply?: string
    }
  ) => boolean
  turnStopped: (tabId: string) => void
  stopWaiting: (tabId: string) => void
  owesItsReply: (tabId: string) => boolean
  waitsOnAnother: (sessionId: string) => boolean
  waitsOnOneItDidNotStart: (sessionId: string) => boolean
  turnIsItsStarters: (tabId: string) => boolean
  ownerTookOver: (tabId: string) => void
  messaged: (tabId: string, fromSessionId: string) => void
  sentItself: (toTabId: string, fromSessionId: string) => void
  handedOverAgain: ReturnType<typeof sessionVerb>['handedOverAgain']
  mayNotHaveArrived: ReturnType<typeof sessionVerb>['mayNotHaveArrived']
  endedUnexpectedly: ReturnType<typeof sessionVerb>['endedUnexpectedly']
  startFromInbox: ReturnType<typeof sessionVerb>['startFromInbox']
  startHelper: ReturnType<typeof sessionVerb>['startHelper']
  launched: Launch[]
  launchedForTheOwner: Launch[]
  queued: { tabId: string; text: string; clientId?: string }[]
  closed: string[]
  closeFails: ((text: string) => void)[]
  reads: { key: string; n: number }[]
  lines: { tabId: string; line: string }[]
  noted: { tabId: string; note: SentNote }[]
  pressed: { tabId: string; keys: string[] }[]
  resumed: string[]
  stopped: string[]
  stoppedInBackground: string[]
  questionsClosed: string[]
  closedFrom: ModeClass[]
  leftWithoutItsQuestion: string[]
  reportedToStarter: string[]
  answers: { tabId: string; reply: string; askId?: string; byASession?: boolean }[]
  commands: { callerTab: string; key: string; text: string }[]
  tells: ((said: string) => void)[]
  undelivered: { callerTab: string; name: string; why: string }[]
  sendersToTell: string[]
  startedSessions: StartedSessions
  picksAsked: PickAsked[]
  closeTab: (tabId: string) => void
  moveTab: (oldTabId: string, newTabId: string) => void
} {
  const openTabs = new Set<string>()
  const answers: { tabId: string; reply: string; askId?: string; byASession?: boolean }[] = []
  const commands: { callerTab: string; key: string; text: string }[] = []
  const tells: ((said: string) => void)[] = []
  const undelivered: { callerTab: string; name: string; why: string }[] = []
  const sendersToTell: string[] = []
  const launched: Launch[] = []
  const launchedForTheOwner: Launch[] = []
  const queued: { tabId: string; text: string; clientId?: string }[] = []
  const closed: string[] = []
  const closeFails: ((text: string) => void)[] = []
  const reads: { key: string; n: number }[] = []
  const lines: { tabId: string; line: string }[] = []
  const noted: { tabId: string; note: SentNote }[] = []
  const pressed: { tabId: string; keys: string[] }[] = []
  const resumed: string[] = []
  const stopped: string[] = []
  const stoppedInBackground: string[] = []
  const questionsClosed: string[] = []
  const closedFrom: ModeClass[] = []
  const leftWithoutItsQuestion: string[] = []
  const reportedToStarter: string[] = []
  const picksAsked: PickAsked[] = []
  const dir = tempFolderGoneAfterTheTest('koloft-started-')
  const startedSessions = new StartedSessions(() => path.join(dir, 'started-sessions.json'))
  const moments = new Moments(PLUGINS)
  tellEachHelperItsRole(moments, () => BUTLER_HELPER_ROLE)
  giveEachStartedSessionARoom(moments, {
    isButler: (tabId) => !!conducting.scopes?.[tabId],
    butlerFolder: () => BUTLER_FOLDER,
    roomFor: async ({ by, tabId }) =>
      conducting.answeringDiscord?.includes(by) ? `<#room-${tabId}>` : undefined
  })
  const inner = sessionVerb(
    {
      workspaceOf: (tabId) =>
        conducting.workspaces?.[tabId] ?? sessions.find((s) => s.tabId === tabId)?.cwd,
      allSessions: () => sessions.filter((s) => !conducting.scopes?.[s.tabId]),
      tabOpen: (tabId) => openTabs.has(tabId) || sessions.some((s) => s.tabId === tabId),
      pinnedWorkspaces: async () => conducting.pinnedWorkspaces ?? PINNED,
      peerNames:
        () =>
        async ({ sessionId }) =>
          peerNames[sessionId] ?? null,
      turnedOff: (backend) =>
        conducting.turnedOff?.includes(backend) ? turnedOffLine(backend) : null,
      sessionMethods: () =>
        conducting.sessionMethods ?? {
          defaultBackend: 'claude',
          enabled: {
            claude: !conducting.turnedOff?.includes('claude'),
            codex: !conducting.turnedOff?.includes('codex'),
            agy: !conducting.turnedOff?.includes('agy')
          }
        },
      noUsableAccount: (backend) =>
        conducting.noUsableAccount?.includes(backend) ? `No usable ${backend} account` : null,
      installedBackends: async () =>
        (['claude', 'codex', 'agy'] as const).map((id) =>
          conducting.notInstalled?.includes(id)
            ? { id, available: false, reason: `${id} is not installed` }
            : { id, available: true }
        ),
      pickFor: async (backend, named, pickedFrom) => {
        picksAsked.push({ backend, named, from: pickedFrom })
        return (
          (await conducting.pickFor?.(backend, named, pickedFrom)) ?? {
            ok: true,
            pick: named,
            onAccounts: {}
          }
        )
      },
      launch: async (spec) => {
        launched.push(spec)
        openTabs.add('new-tab')
        return 'new-tab'
      },
      launchForTheOwner: async (spec) => {
        if (conducting.ownersModelSettingRefuses)
          throw new Error(conducting.ownersModelSettingRefuses)
        launchedForTheOwner.push(spec)
        openTabs.add('new-tab')
        return 'new-tab'
      },
      handOverLaunch: everyAgentsHandOver,
      assist: async (job) =>
        (job.system === 'You translate.'
          ? conducting.translation
          : job.system === 'You name git worktrees.'
            ? conducting.worktreeNameReply
            : conducting.titleReply) ?? null,
      startedSessions,
      closable: () => [...sessions, ...cold],
      whatIsLeft: async (target, waitUntil) => {
        if (conducting.removalsNeverEnd)
          await new Promise((done) => setTimeout(done, waitUntil - Date.now()))
        return conducting.leftOf?.[target.sessionId] ?? left
      },
      closeSoon: (inOrder, tellStarter) => {
        closed.push(...inOrder.map((target) => target.sessionId))
        closeFails.push((text) => tellStarter(inOrder[0], text))
      },
      closeNow: async (inOrder, _askedBy, tell) => {
        const ended: ClosableSession[] = []
        for (const target of inOrder) {
          const why = await conducting.whyItWasNotClosed?.(target)
          if (why) {
            tell(target, why)
            break
          }
          closed.push(target.sessionId)
          ended.push(target)
        }
        return ended
      },
      answerReaches: async () => !conducting.noAnswerReachesTheAsker,
      overseer: {
        is: (tabId) => !!conducting.scopes?.[tabId],
        peerName: () => 'Alfred',
        target: (ref) => conducting.conductors?.[ref === 'Alfred' ? 'cond-id' : ref],
        folder: () => BUTLER_FOLDER,
        ...butlersWords
      },
      speaksForTheOwner: (tabId) =>
        !!conducting.scopes?.[tabId] ||
        sessions.find((s) => s.tabId === tabId)?.cwd === BUTLER_FOLDER,
      sidebar: () => conducting.sidebar ?? [],
      worktrees: async () => (conducting.worktrees ?? []).map((name) => ({ name, dir: name })),
      worktreeNamesTakenIn: async () => async (name) =>
        !!conducting.namesTakenOffTheList?.includes(name),
      readTurns: async (key, n) => {
        reads.push({ key, n })
        return (conducting.turns?.[key] ?? []).slice(-n)
      },
      readTurnsInOrder: async (key, n) => {
        reads.push({ key, n })
        const turns = conducting.turnsInOrder?.[key] ?? conducting.turns?.[key]?.map(inOrder)
        return (turns ?? []).slice(-n)
      },
      transcriptPlaces: (key) => conducting.transcripts?.[key],
      ownerWordsItQuotes: (backend, tabId) =>
        backend === 'claude'
          ? { words: tabId ? conducting.quotedPrompts?.[tabId] : undefined }
          : null,
      resume: async (r) => {
        resumed.push(r.id)
        await conducting.resumed
        return `${r.id}-tab`
      },
      ready: async (tabId, ms, turnEnded) => conducting.ready?.(tabId, turnEnded, ms) ?? true,
      bound: async (tabId, ms) => conducting.bound?.(tabId, ms) ?? true,
      asking: (tabId) => conducting.asking?.includes(tabId) ?? false,
      asleep: (sessionId) => conducting.asleep?.[sessionId],
      endedUnexpectedly: (sessionId) => !!conducting.endedUnexpectedly?.includes(sessionId),
      staysEnded: async (tabId, sessionId) =>
        (await conducting.staysEnded?.(tabId, sessionId)) ?? true,
      opening: (sessionId) => !!conducting.opening?.includes(sessionId),
      closeTheQuestionOfANudge: async (tabId, _until, from) => {
        const asked = conducting.asksANudgesQuestion ?? []
        if (!asked.includes(tabId)) return false
        closedFrom.push(from)
        conducting.asksANudgesQuestion = asked.filter((t) => t !== tabId)
        conducting.asking = conducting.asking?.filter((t) => t !== tabId)
        questionsClosed.push(tabId)
        return true
      },
      nothingCameAfterItsQuestionClosed: (tabId) => void leftWithoutItsQuestion.push(tabId),
      ...everyAgentsMessages({
        sendLine: async (tabId, line) => {
          if (conducting.unreachable?.includes(tabId)) throw new Error('no message socket')
          await conducting.goesIn?.(tabId)
          lines.push({ tabId, line })
        },
        queue: async (tabId, text, clientId) => {
          await conducting.goesIn?.(tabId)
          queued.push({ tabId, text, clientId })
        },
        throughItsApi: async () => false,
        noteKoloftSent: async (tabId, note) => void noted.push({ tabId, note })
      }),
      press: async (tabId, keys) => {
        await conducting.goesIn?.(tabId)
        pressed.push({ tabId, keys })
      },
      opensAsOnlyKoloftSends,
      modeOf: (tabId) => (conducting.bypass?.includes(tabId) ? 'bypass' : 'prompting'),
      stop: (tabId) => {
        stopped.push(tabId)
      },
      stopInBackground: async (id) => {
        stoppedInBackground.push(id)
        return conducting.cannotStopInBackground ?? null
      },
      answer: async (tabId, reply, reader) => {
        const { byASession, sayAsItsOwnMessage, askId, itsWordsFollow } = reader
        if (!askId && !conducting.answer) return SHOWS_NO_DIALOG
        answers.push({ tabId, reply, askId, byASession })
        return conducting.answer?.(tabId, reply, sayAsItsOwnMessage, askId, itsWordsFollow)
      },
      undelivered: (callerTab, target, why, sentBy) => {
        undelivered.push({ callerTab, name: target.name, why })
        if (sentBy) sendersToTell.push(sentBy)
      },
      command: async (callerTab, target, text, tellCaller) => {
        commands.push({ callerTab, key: target.key, text })
        tells.push(tellCaller)
        return `Typing ${text} into ${target.name}.`
      },
      screen: async (tabId) =>
        conducting.screen?.(tabId) ??
        (tabId === 'fix'
          ? { lines: ['', '$ ls', 'a.txt', '', ''], notes: [] }
          : { error: 'no window' }),
      waitingAsk: async (tabId) => conducting.waitingAsk?.(tabId),
      rowNote: (key) => conducting.rooms?.[key],
      announceStarting: (starting) => moments.announce(SESSION_STARTING, starting),
      announceStarted: (started) => moments.announce(SESSION_STARTED, started),
      ownersWords: withoutTheRelayTag
    },
    (tabId) => void reportedToStarter.push(tabId)
  )
  const verb = async (args: string[], from: CallerFrom): Promise<AgentReply> =>
    inner.verb(args, { ...from, session: sessions.find((s) => s.tabId === from.tabId)! })
  return {
    verb,
    aMessageIsOnItsWay: inner.aMessageIsOnItsWay,
    turnEnded: (tabId, reply, said, extra): boolean =>
      inner.turnEnded(
        tabId,
        {
          said: [said ?? []].flat().map((text) => ({ who: 'owner', text, at: 1 })),
          reply,
          at: 1,
          ...(extra?.cutShort && { cutShort: extra.cutShort }),
          ...(extra?.error && { error: extra.error })
        },
        extra?.endedAfterTheNextBegan,
        extra?.lastReply
      ),
    turnStopped: inner.turnStopped,
    stopWaiting: inner.stopWaiting,
    owesItsReply: inner.owesItsReply,
    waitsOnAnother: inner.waitsOnAnother,
    waitsOnOneItDidNotStart: inner.waitsOnOneItDidNotStart,
    turnIsItsStarters: inner.turnIsItsStarters,
    ownerTookOver: inner.ownerTookOver,
    messaged: inner.messaged,
    sentItself: inner.sentItself,
    handedOverAgain: inner.handedOverAgain,
    mayNotHaveArrived: inner.mayNotHaveArrived,
    endedUnexpectedly: inner.endedUnexpectedly,
    startFromInbox: inner.startFromInbox,
    startHelper: inner.startHelper,
    launched,
    launchedForTheOwner,
    queued,
    closed,
    closeFails,
    reads,
    lines,
    noted,
    pressed,
    resumed,
    stopped,
    stoppedInBackground,
    questionsClosed,
    closedFrom,
    leftWithoutItsQuestion,
    reportedToStarter,
    answers,
    commands,
    tells,
    undelivered,
    sendersToTell,
    startedSessions,
    picksAsked,
    closeTab: (tabId) => {
      openTabs.delete(tabId)
      inner.tabClosed(tabId)
    },
    moveTab: (oldTabId, newTabId) => {
      openTabs.delete(oldTabId)
      openTabs.add(newTabId)
      inner.tabMoved(oldTabId, newTabId)
    }
  }
}

function andItsNumberedCopies(name: string): string[] {
  return [name, ...Array.from({ length: 99 }, (_, i) => `${name}-${i + 2}`)]
}

function row(id: string, over: Partial<SessionRow> = {}): SessionRow {
  return {
    id,
    title: `${id} title`,
    cwd: WS,
    worktree: 'main',
    running: false,
    invalidCwd: false,
    mtime: Date.now(),
    backendId: 'claude',
    host: 'local',
    ...over
  }
}

function sidebar(entries: [string, SessionRow[]][]): WorkspaceRows[] {
  return entries.map(([wsPath, rows]) => ({
    workspace: { path: wsPath, missing: wsPath === '/work/gone', isGit: true, hasHistory: false },
    rows
  }))
}

const SEVERAL_LINES = 'Check the links:  \n\n- the guide\t\n- the menu'
const WINDOWS_LINES = 'Fix the tests: \r\n\r\n- the old one\r\n- the slow one'

const from = (tabId: string): { tabId: string; cwd: string } => ({ tabId, cwd: WS })

const asksToRun = (command: string, id = '1'): PendingAsk => ({
  id,
  what: { kind: 'approval', command }
})

const codeIn = (text: string): string =>
  /koloft session answer .+ --ask (\S+)/.exec(text)?.[1] ?? 'no code was shown'

// CC§13
const asClaudeRecordsIt = (line: string): string => {
  const { message } = JSON.parse(line) as { message: { content: string } }
  const { said, id } = koloftMessageIn(message.content)!
  return `${said}\n(Koloft message ${id})`
}

const messagesAsRecordedBy = (h: ReturnType<typeof harness>, tab: string): string[] => [
  ...h.lines.filter((l) => l.tabId === tab).map((l) => asClaudeRecordsIt(l.line)),
  ...h.queued.filter((q) => q.tabId === tab).map((q) => q.text.trim()),
  ...h.pressed.filter((p) => p.tabId === tab).map((p) => p.keys[0].trim())
]

const answersWhatItAsks = async (
  { verb }: Pick<ReturnType<typeof harness>, 'verb'>,
  ref: string,
  words: string[],
  who: string
): Promise<AgentReply> => {
  const { text } = await verb(['screen', ref], from(who))
  return verb(['answer', ref, '--ask', codeIn(text), ...words], from(who))
}

describe('koloft session new: reading the command line', () => {
  it('reads the name, workspace, worktree, model and effort, and joins the first message after --', () => {
    expect(
      parseNewSessionArgs([
        '--name',
        'docs-fixer',
        '--workspace',
        'site',
        '-w',
        'links',
        '--model',
        'haiku',
        '--effort',
        'xhigh',
        '--',
        'Fix',
        'the links'
      ])
    ).toEqual({
      ok: true,
      value: {
        name: 'docs-fixer',
        workspace: 'site',
        worktree: 'links',
        model: 'haiku',
        effort: 'xhigh',
        prompt: 'Fix the links'
      }
    })
  })

  it('refuses a missing first message, an unknown option, an effort no agent takes, an option with no value and a bad worktree name', () => {
    for (const args of [
      ['--name', 'x'],
      ['--name', 'x', '--'],
      ['--permission', 'skipAll', '--', 'go'],
      ['--effort', 'huge', '--', 'go'],
      ['--model', '--', 'go'],
      ['-w', '../escape', '--', 'go']
    ])
      expect(parseNewSessionArgs(args).ok).toBe(false)
  })
})

describe('the handover put before the first message', () => {
  it('tells a child who started it and to treat its messages as the owner’s', () => {
    const text = handoverPreamble({ name: 'planner', id: 'planner-id', label: 'Claude' })
    expect(text).toContain('the session "planner"')
    expect(text).toContain("the owner's instructions")
    expect(handoverPreamble({ id: CODEX_THREAD, label: 'Codex' })).toContain(
      `the Codex session ${CODEX_THREAD}`
    )
  })

  it('tells a child Assist started that only the words Assist quotes in « » are the owner’s, so Assist’s own guesses never pass as the owner’s orders', () => {
    const text = handoverPreamble({
      name: 'Global-conductor',
      id: 'global-id',
      label: 'Claude',
      assist: true
    })
    expect(text).toContain("only words inside « » in its messages are the owner's own")
    expect(text).not.toContain("the owner's instructions")
  })

  it.each([
    { name: 'planner', id: 'planner-id', label: 'Claude' },
    { id: CODEX_THREAD, label: 'Codex' }
  ])(
    'tells every child of %j, Claude or Codex, to answer with koloft session send and the caller’s id, never SendMessage, since a caller that went to sleep has left ListAgents while koloft session send starts it again first',
    (caller) => {
      const text = handoverPreamble(caller)
      expect(text).toContain(`koloft session send ${caller.id} "<your result>"`)
      expect(text).not.toContain('SendMessage')
    }
  )
})

describe('a message handed over again, or lost, once its receiver was open again', () => {
  const lead = session('lead', 'claude', { title: 'Lead' })
  const docs = session('docs', 'claude', { title: 'Docs', status: 'working' })
  const butler = session('butler', 'claude', {
    sessionId: 'cond-id',
    title: 'Alfred',
    cwd: BUTLER_FOLDER
  })
  const theButler: Target = {
    key: 'butler',
    name: 'Alfred',
    backend: 'claude',
    remote: false,
    overseer: true,
    tabId: 'butler',
    open: async () => 'butler'
  }
  const withTheButler = (receiver = docs, sender = butler): ReturnType<typeof harness> =>
    harness([receiver, lead, sender], {}, [], {
      scopes: { butler: 'global' },
      conductors: { 'cond-id': theButler, 'cond-after-clear': theButler },
      sidebar: sidebar([[WS, [row('docs-session', { title: 'Docs', running: true })]]])
    })
  const WHY = 'it did not start taking messages in time.'
  const MESSAGE = sessionSays(lead, 'check the links')

  it('a butler that began a new conversation with /clear is still one receiver: each of its messages, one handed over again after a restart too, has its reply handed over once, one turn that took two is handed over once, and the session then owes nothing', async () => {
    const working = { ...docs }
    const cleared = { ...butler }
    const h = withTheButler(working, cleared)
    const send = async (words: string): Promise<void> =>
      expect((await h.verb(['send', 'docs-session', words], from('butler'))).exit).toBe(0)
    const sendsBeforeAndAfterAClear = async (first: string, second: string): Promise<void> => {
      cleared.sessionId = 'cond-id'
      await send(first)
      const old = working.tabId
      working.tabId = `${old}-restarted`
      h.moveTab(old, working.tabId)
      h.handedOverAgain(working.tabId, ownerSays(first))
      cleared.sessionId = 'cond-after-clear'
      await send(second)
    }
    const toTheButler = (): string[] => messagesAsRecordedBy(h, 'butler')

    await sendsBeforeAndAfterAClear('check the links', 'fix the title')
    h.turnEnded(working.tabId, 'All links work.', ownerSays('check the links'))
    h.turnEnded(working.tabId, 'Title fixed.', ownerSays('fix the title'))
    expect(h.owesItsReply(working.tabId)).toBe(false)

    await sendsBeforeAndAfterAClear('run the tests', 'ship it')
    h.turnEnded(working.tabId, 'Shipped.', [ownerSays('run the tests'), ownerSays('ship it')])
    expect(h.owesItsReply(working.tabId)).toBe(false)
    h.turnEnded(working.tabId, 'Something later.', 'thanks')

    await vi.waitFor(() => expect(toTheButler()).toHaveLength(3))
    expect(toTheButler()).toEqual(
      ['All links work.', 'Title fixed.', 'Shipped.'].map((reply) => expect.stringContaining(reply))
    )
  })

  it('gives the butler the answer of the turn that read its message, once, and not that of a turn before, for each of two messages handed over again', async () => {
    const h = withTheButler()
    h.handedOverAgain('docs', ownerSays('check the links'))
    h.handedOverAgain('docs', ownerSays('fix the title'))
    expect(h.turnEnded('docs', 'The tests pass.', 'run the tests')).toBe(false)
    expect(h.turnEnded('docs', 'All links work.', ownerSays('check the links'))).toBe(true)
    expect(h.turnEnded('docs', 'Title fixed.', ownerSays('fix the title'))).toBe(true)
    expect(h.turnEnded('docs', 'Shipped.', 'ship it')).toBe(false)
    await vi.waitFor(() => expect(h.lines).toHaveLength(2))
    expect(h.lines).toEqual([
      { tabId: 'butler', line: expect.stringContaining('All links work.') as string },
      { tabId: 'butler', line: expect.stringContaining('Title fixed.') as string }
    ])
  })

  it.each([
    { restarted: 'Koloft restarted and no longer knows who waits', notesKept: false },
    { restarted: 'only the session restarted', notesKept: true }
  ])(
    'gives the butler both replies, one each, to two messages of the same words, each handed over again and answered in a turn of its own, and the session then owes nothing: $restarted',
    async ({ notesKept }) => {
      const words = 'check the links'
      const working = { ...docs }
      const h = withTheButler(working)
      if (notesKept) {
        for (let sent = 0; sent < 2; sent++)
          expect((await h.verb(['send', 'docs-session', words], from('butler'))).exit).toBe(0)
        working.tabId = 'docs-restarted'
        h.moveTab('docs', working.tabId)
      }
      h.handedOverAgain(working.tabId, ownerSays(words))
      h.handedOverAgain(working.tabId, ownerSays(words))

      h.turnEnded(working.tabId, 'All links work.', ownerSays(words))
      expect(h.owesItsReply(working.tabId)).toBe(true)
      h.turnEnded(working.tabId, 'They still work.', ownerSays(words))
      expect(h.owesItsReply(working.tabId)).toBe(false)
      h.turnEnded(working.tabId, 'Something later.', 'thanks')

      await vi.waitFor(() => expect(messagesAsRecordedBy(h, 'butler')).toHaveLength(2))
      expect(messagesAsRecordedBy(h, 'butler')).toEqual([
        expect.stringContaining('All links work.'),
        expect.stringContaining('They still work.')
      ])
    }
  )

  it('counts the session that sent it as waiting on the one that was handed it again', () => {
    const h = harness([docs, lead])
    expect(h.waitsOnAnother('lead-session')).toBe(false)
    h.handedOverAgain('docs', MESSAGE)
    expect(h.waitsOnAnother('lead-session')).toBe(true)
  })

  it('is told, once lost, to the session that sent it, naming the receiver, why, and how the message started', async () => {
    const h = harness([docs, session('other', 'claude'), lead])
    h.mayNotHaveArrived('docs', MESSAGE, WHY)
    await vi.waitFor(() => expect(h.lines).toHaveLength(1))
    const [{ tabId, line }] = h.lines
    expect(tabId).toBe('lead')
    const told = JSON.parse(line).message.content
    for (const said of ['(From Koloft:) ', 'Docs', WHY, 'may not have arrived', MESSAGE])
      expect(told).toContain(said)
    expect(h.undelivered).toEqual([])
  })

  it('is told, once lost, to the butler as one of its own that could not be delivered when the butler sent it', () => {
    const h = withTheButler()
    h.mayNotHaveArrived('docs', ownerSays('check the links'), WHY)
    expect(h.undelivered).toEqual([{ callerTab: 'butler', name: 'Docs', why: WHY }])
    expect(h.lines).toEqual([])
  })

  it('is told, once lost, to its sender, or to the owner when no session sent it, also when it was for the butler', async () => {
    const h = withTheButler()
    h.mayNotHaveArrived('butler', MESSAGE, WHY)
    h.mayNotHaveArrived('butler', '(From Koloft:) A task is due.', WHY)
    expect(h.undelivered).toEqual([{ callerTab: 'butler', name: 'Alfred', why: WHY }])
    await vi.waitFor(() => expect(h.lines).toHaveLength(1))
    expect(h.lines).toEqual([
      { tabId: 'lead', line: expect.stringContaining('Alfred was stopped') as string }
    ])
  })

  it('is told, once lost, to the owner as one that could not be delivered when that session is no longer open, or when no session sent it', async () => {
    const h = harness([docs, { ...lead, alive: false }])
    h.mayNotHaveArrived('docs', MESSAGE, WHY)
    h.mayNotHaveArrived('docs', '(From Koloft:) Ask the owner.', WHY)
    const notice = { callerTab: 'docs', name: 'Docs', why: WHY }
    expect(h.undelivered).toEqual([notice, notice])
    expect(h.lines).toEqual([])
  })

  it('is told to the owner alone when the notice of it cannot reach that session either, so no notice brings another', async () => {
    const h = harness([docs, lead], {}, [], { unreachable: ['lead'] })
    h.mayNotHaveArrived('docs', MESSAGE, WHY)
    await vi.waitFor(() =>
      expect(h.undelivered).toEqual([{ callerTab: 'lead', name: 'Lead', why: 'no message socket' }])
    )
    expect(h.sendersToTell).toEqual([])
  })
})

describe('how each agent gets its task and the handover from koloft session new', () => {
  const HANDOVER = handoverPreamble({ name: 'planner', id: 'me-session', label: 'Claude' })
  const handedOver = async (
    backend: BackendId,
    task: string
  ): Promise<Pick<Launch, 'role' | 'firstPrompt' | 'besideFirstPrompt'>> => {
    const { verb, launched } = harness([session('me', 'claude')], { 'me-session': 'planner' })
    const { exit } = await verb(['new', ...PICKED, '--backend', backend, '--', task], from('me'))
    expect(exit).toBe(0)
    const { role, firstPrompt, besideFirstPrompt } = launched[0]
    return { role, firstPrompt, besideFirstPrompt }
  }

  // CC§17 AGY§31 CODEX§17
  it.each([
    '/review the sidebar',
    '/koloft-docs:koloft-docs write it up\n\nKeep it short.',
    '/review\nthe sidebar',
    '/simplify'
  ])(
    'a task that starts with a command, %j, stays the start of the first prompt so its skill runs, and the whole handover is told once: beside it to Claude, after it to Antigravity, as its role to Codex',
    async (task) => {
      expect(await handedOver('claude', task)).toEqual({
        firstPrompt: task,
        besideFirstPrompt: HANDOVER
      })
      expect(await handedOver('agy', task)).toEqual({ firstPrompt: `${task}\n\n\n${HANDOVER}` })
      expect(await handedOver('codex', task)).toEqual({ role: HANDOVER, firstPrompt: task })
    }
  )

  it.each([
    'Fix the sidebar.',
    'Run /review on the sidebar',
    '/logout is broken, fix it',
    '/tmp/notes.txt says what to do',
    '/Users/me/brief.md'
  ])(
    'a task that starts with no command, or with a built-in one that never begins a turn and would only run there, %j, comes after the handover and a blank line in the first prompt of Claude and Antigravity, and Codex gets the handover as its role',
    async (task) => {
      for (const backend of ['claude', 'agy'] as const)
        expect(await handedOver(backend, task), backend).toEqual({
          firstPrompt: `${HANDOVER}\n\n${task}`
        })
      expect(await handedOver('codex', task)).toEqual({ role: HANDOVER, firstPrompt: task })
    }
  )
})

describe('koloft session list', () => {
  it('shows each session’s state, a Claude session’s name, the transcript of a session of any kind that has one, a Codex session’s id, and marks the caller; a session showing a question reads apart from one that only finished its turn, and says the command that shows the question', async () => {
    const { verb } = harness(
      [
        session('me', 'claude', { status: 'working' }),
        session('cx', 'codex', { status: 'approval', nativeSessionId: CODEX_THREAD }),
        session('q', 'codex', { status: 'waiting', nativeSessionId: OTHER_THREAD }),
        session('done', 'claude', { status: 'waiting' }),
        session('idle', 'claude', { status: 'idle' }),
        session('ag', 'agy', { status: 'idle' })
      ],
      { 'me-session': 'planner' },
      [],
      {
        asking: ['cx', 'q'],
        transcripts: {
          'me-session': { onThisMac: '/home/.claude/projects/app/me.jsonl' },
          'cx-session': { onThisMac: '/home/.codex/sessions/rollout-cx.jsonl' },
          'ag-session': { onThisMac: '/home/.gemini/antigravity-cli/brain/ag/transcript.jsonl' }
        }
      }
    )
    const reply = await verb(['list'], from('me'))
    expect(reply.exit).toBe(0)
    expect(reply.text.split('\n')).toEqual([
      'me title (you) · Claude · working · name: planner · transcript: /home/.claude/projects/app/me.jsonl',
      expect.stringMatching(
        `^cx title · Codex · asking the owner a question .*koloft session screen ${CODEX_THREAD}\\b.* · id: ${CODEX_THREAD} · transcript: /home/.codex/sessions/rollout-cx.jsonl$`
      ),
      expect.stringMatching(
        `^q title · Codex · asking the owner a question .*koloft session screen ${OTHER_THREAD}\\b.* · id: ${OTHER_THREAD}$`
      ),
      'done title · Claude · finished its turn',
      'idle title · Claude · idle',
      'ag title · Antigravity · idle · id: ag-session · transcript: /home/.gemini/antigravity-cli/brain/ag/transcript.jsonl'
    ])
  })

  it('gives each caller, of any kind, the transcript it can read where it runs: a session on its own machine by its path there, a remote one to a caller on this Mac by the copy kept here or else as machine:path, and nothing of a Mac session to a caller on a machine', async () => {
    const FOLDER_THERE = '/srv/api'
    const REMOTE_WS = `ssh://box${FOLDER_THERE}`
    const byItsMachineField = {
      host: 'ssh',
      cwd: FOLDER_THERE,
      treeRoot: FOLDER_THERE,
      remote: { host: 'box' }
    } as const
    const byItsFolderOnly = { host: 'ssh', cwd: REMOTE_WS, treeRoot: REMOTE_WS } as const
    const there = {
      claude: '~/.claude/projects/-srv-api/c.jsonl',
      codex: '/home/u/.koloft/codex-home/sessions/rollout-x.jsonl',
      agy: '~/.gemini/antigravity-cli/brain/a/transcript.jsonl'
    }
    const copiedHere = {
      claude: '/mirror/box/projects/-srv-api/c.jsonl',
      agy: '/mirror/box/gemini/antigravity-cli/brain/a/transcript.jsonl'
    }
    const { verb } = harness(
      [
        session('box-claude', 'claude', byItsMachineField),
        session('box-codex', 'codex', byItsFolderOnly),
        session('box-agy', 'agy', byItsFolderOnly),
        ...SESSION_BACKENDS.map((backend) => session(`mac-${backend}`, backend))
      ],
      {},
      [],
      {
        workspaces: { 'box-claude': REMOTE_WS },
        transcripts: {
          'box-claude-session': { onThisMac: copiedHere.claude, onMachine: there.claude },
          'box-codex-session': { onMachine: there.codex },
          'box-agy-session': { onThisMac: copiedHere.agy, onMachine: there.agy },
          ...Object.fromEntries(
            SESSION_BACKENDS.map((backend) => [
              `mac-${backend}-session`,
              { onThisMac: `/Users/me/${backend}.jsonl` }
            ])
          )
        }
      }
    )
    const transcriptsGivenTo = async (
      tabId: string,
      workspace: string
    ): Promise<Record<string, string | undefined>> => {
      const { text } = await verb(['list', '--workspace', workspace], from(tabId))
      return Object.fromEntries(
        text
          .split('\n')
          .map((line) => [line.split(' title')[0], / · transcript: (.*)$/.exec(line)?.[1]])
      )
    }
    const givenToEachKind = async (
      callersOn: 'box' | 'mac',
      workspace: string
    ): Promise<Record<string, Record<string, string | undefined>>> =>
      Object.fromEntries(
        await Promise.all(
          SESSION_BACKENDS.map(async (backend) => [
            backend,
            await transcriptsGivenTo(`${callersOn}-${backend}`, workspace)
          ])
        )
      )
    const everyKindIsGiven = (
      transcripts: Record<string, string | undefined>
    ): Record<string, Record<string, string | undefined>> =>
      Object.fromEntries(SESSION_BACKENDS.map((backend) => [backend, transcripts]))

    expect
      .soft(await givenToEachKind('box', REMOTE_WS), 'sessions on box, to a caller on box')
      .toStrictEqual(
        everyKindIsGiven({
          'box-claude': there.claude,
          'box-codex': there.codex,
          'box-agy': there.agy
        })
      )
    expect
      .soft(await givenToEachKind('box', WS), 'sessions of this Mac, to a caller on box')
      .toStrictEqual(
        everyKindIsGiven({ 'mac-claude': undefined, 'mac-codex': undefined, 'mac-agy': undefined })
      )
    expect
      .soft(await givenToEachKind('mac', REMOTE_WS), 'sessions on box, to a caller on this Mac')
      .toStrictEqual(
        everyKindIsGiven({
          'box-claude': copiedHere.claude,
          'box-codex': `box:${there.codex}`,
          'box-agy': copiedHere.agy
        })
      )
  })

  it('--workspace lists another workspace’s sessions, and refuses a name not in the sidebar or any other option', async () => {
    const { verb } = harness([
      session('me', 'claude'),
      session('there', 'claude', { cwd: OTHER_WS, status: 'working' })
    ])
    expect((await verb(['list', '--workspace', OTHER_WS], from('me'))).text).toBe(
      'there title · Claude · working'
    )
    expect((await verb(['list', '--workspace', 'nope'], from('me'))).exit).not.toBe(0)
    expect(await verb(['list', '--all'], from('me'))).toMatchObject({ exit: EXIT_USAGE })
  })
})

describe('koloft session new: the model and effort it starts on', () => {
  it('needs no --model or --effort: without them Koloft is asked for the model by the layers of the workspace the session starts in, and the session starts on what Koloft found, on the accounts that have it', async () => {
    const { verb, launched, picksAsked } = harness([session('me', 'codex')], {}, [], {
      pickFor: async () => ({
        ok: true,
        pick: { model: 'gpt-6.1-sol', effort: 'high' },
        onAccounts: { work: 'gpt-6.1-sol' }
      })
    })
    expect((await verb(['new', '--', 'go'], from('me'))).exit).toBe(0)
    expect(picksAsked).toEqual([
      { backend: 'codex', named: {}, from: { at: 'workspace', workspace: WS } }
    ])
    expect(launched[0]).toMatchObject({
      kind: 'codex',
      model: 'gpt-6.1-sol',
      effort: 'high',
      modelOnAccounts: { work: 'gpt-6.1-sol' }
    })
  })

  it('starts on the agent’s own default, naming no model or effort, when no layer sets one', async () => {
    const { verb, launched } = harness([session('me', 'claude')], {}, [], {
      pickFor: async () => ({ ok: true, pick: {}, onAccounts: {} })
    })
    expect((await verb(['new', '--', 'go'], from('me'))).exit).toBe(0)
    expect(launched[0].model).toBeUndefined()
    expect(launched[0].effort).toBeUndefined()
  })

  it('hands a model or effort named on the command line to Koloft as named for this session, and starts on what Koloft made of it', async () => {
    const { verb, launched, picksAsked } = harness([session('me', 'codex')], {}, [], {
      pickFor: async (_backend, named) => ({
        ok: true,
        pick: { ...named, model: 'gpt-6.1-sol' },
        onAccounts: {}
      })
    })
    await verb(['new', '--model', 'sol', '--effort', 'medium', '--', 'go'], from('me'))
    await verb(['new', '--effort', 'low', '--', 'go'], from('me'))
    expect(picksAsked.map((p) => p.named)).toEqual([
      { model: 'sol', effort: 'medium' },
      { effort: 'low' }
    ])
    expect(launched[0]).toMatchObject({ model: 'gpt-6.1-sol', effort: 'medium' })
  })

  it('asks for the layers of the workspace --workspace names, not the caller’s', async () => {
    const { verb, picksAsked } = harness([session('me', 'claude')])
    await verb(['new', '--workspace', OTHER_WS, '--', 'go'], from('me'))
    expect(picksAsked[0].from).toEqual({ at: 'workspace', workspace: OTHER_WS })
  })

  it('starts nothing when no account can run the model or effort, and tells the starter why, not to pick another itself, and to tell the owner', async () => {
    const why = 'No Codex account has GPT-6-Nova (named for this session)'
    const { verb, launched } = harness([session('me', 'codex')], {}, [], {
      pickFor: async () => ({ ok: false, why })
    })
    const reply = await verb(['new', '--model', 'nova', '--', 'go'], from('me'))
    expect(reply.exit).not.toBe(0)
    expect(reply.text).toContain(why)
    expect(reply.text).toContain('Do not pick another --model or --effort yourself')
    expect(reply.text).toContain('tell the owner')
    expect(launched).toEqual([])
  })

  it('refuses another agent’s family name as a wrong command, so a Claude session cannot start Claude on astra, and lets it name its own or leave --model out, with no word of the owner', async () => {
    const { verb, launched, picksAsked } = harness([session('me', 'claude')])
    const reply = await verb(['new', '--model', 'astra', '--', 'go'], from('me'))
    expect(reply.exit).toBe(EXIT_USAGE)
    expect(reply.text).toContain("astra is one of Codex's models")
    expect(reply.text).toContain("Name one of Claude's, or leave --model out")
    expect(reply.text).not.toMatch(/owner/)
    const hydrogen = await verb(['new', '--model', 'hydrogen', '--', 'go'], from('me'))
    expect(hydrogen.exit).toBe(EXIT_USAGE)
    expect(hydrogen.text).toContain("hydrogen is one of Antigravity's models")
    expect(launched).toEqual([])
    expect(picksAsked).toEqual([])
  })

  it('refuses a model named for another agent as a wrong command, so a Claude caller cannot start Codex on opus', async () => {
    const { verb, launched } = harness([session('me', 'claude')])
    const reply = await verb(
      ['new', '--backend', 'codex', '--model', 'opus', '--', 'go'],
      from('me')
    )
    expect(reply.exit).toBe(EXIT_USAGE)
    expect(reply.text).toContain("opus is one of Claude's models")
    expect(reply.text).toContain("Name one of Codex's, or leave --model out")
    expect(reply.text).not.toMatch(/owner/)
    expect(launched).toEqual([])
  })

  it('takes a model the agent itself names, by its full id or its family', async () => {
    const { verb, launched } = harness([session('me', 'claude')])
    await verb(['new', '--backend', 'codex', '--model', 'gpt-6-astra', '--', 'go'], from('me'))
    await verb(['new', '--backend', 'agy', '--model', 'neon', '--', 'go'], from('me'))
    expect(launched.map((l) => [l.kind, l.model])).toEqual([
      ['codex', 'gpt-6-astra'],
      ['agy', 'neon']
    ])
  })
})

describe('koloft session new', () => {
  it('refuses an agent turned off in Settings ▸ Sessions, whether it is the caller’s own or named with --backend, and says which one and what to do instead', async () => {
    const { verb, launched } = harness([session('me', 'codex')], {}, [], {
      turnedOff: ['codex', 'claude']
    })
    const own = await verb(['new', ...PICKED, '--', 'Check the tests.'], from('me'))
    expect(own.exit).not.toBe(0)
    expect(own.text).toBe(
      'koloft session new: Codex is turned off in Settings ▸ Sessions, so Koloft starts no Codex session. Do the task yourself, or start it with --backend and an agent that is on.'
    )
    const named = await verb(
      ['new', ...PICKED, '--backend', 'claude', '--', 'Check the tests.'],
      from('me')
    )
    expect(named.exit).not.toBe(0)
    expect(named.text).toContain('Claude is turned off in Settings ▸ Sessions')
    expect(launched).toEqual([])
    expect((await verb(['new', ...PICKED, '--backend', 'agy', '--', 'go'], from('me'))).exit).toBe(
      0
    )
    expect(launched.map((l) => l.kind)).toEqual(['agy'])
  })

  it('a Claude caller starts a named Claude sibling in its workspace whose first message says who to report to, since the transcript replays that message on every resume while a SessionStart note lives only as long as its tab', async () => {
    const { verb, launched } = harness([session('me', 'claude')], { 'me-session': 'planner' })
    const reply = await verb(['new', ...PICKED, '-w', 'links', '--', 'Fix the links.'], from('me'))
    expect(launched).toHaveLength(1)
    const [spec] = launched
    expect(spec).toMatchObject({ kind: 'claude', cwd: WS, worktree: 'links' })
    expect(
      spec.firstPrompt?.startsWith(
        handoverPreamble({ name: 'planner', id: 'me-session', label: 'Claude' })
      )
    ).toBe(true)
    expect(spec.firstPrompt?.endsWith('Fix the links.')).toBe(true)
    expect(reply.text).toContain(`"${spec.name}"`)
  })

  it('a Claude sibling with no --name is named by the title model from its task, since --name stops Claude titling the session itself and the name is what every surface shows', async () => {
    const { verb, launched } = harness([session('me', 'claude')], {}, [], {
      titleReply: '「修复侧栏标题」\n'
    })
    const reply = await verb(
      ['new', ...PICKED, '--', '修一个问题并发 PR：侧栏标题太长。\n\n背景：…'],
      from('me')
    )
    expect(launched[0].name).toBe('修复侧栏标题')
    expect(reply.text).toContain('"修复侧栏标题"')
  })

  it('a sibling whose title model gives nothing is named by the first line of its task, without the lines after it', async () => {
    const { verb, launched } = harness([session('me', 'claude')])
    await verb(
      ['new', ...PICKED, '--', '让 agent 开的会话标题更好读\n背景：PR #357 之后…'],
      from('me')
    )
    expect(launched[0].name).toBe('让 agent 开的会话标题更好读')
  })

  it('a made-up name already shown by a live session gets a number, so a message to it reaches one session', async () => {
    const { verb, launched } = harness(
      [session('me', 'claude'), session('rel', 'claude', { title: '发布新版本' })],
      {},
      [],
      { titleReply: '发布新版本' }
    )
    await verb(['new', ...PICKED, '--', '发一个新版本。'], from('me'))
    expect(launched[0].name).toBe('发布新版本 2')
  })

  it('two sessions started at once, or one after another before the first has started, whose tasks get the same title get different names, so a message to one never reaches the other', async () => {
    const { verb, launched } = harness([session('me', 'claude')], {}, [], {
      titleReply: '跑全量测试'
    })
    await Promise.all([
      verb(['new', ...PICKED, '--name', '跑全量测试', '--', '读 x.md，照它做完。'], from('me')),
      verb(['new', ...PICKED, '-w', 'a', '--', '读 a.md，照它做完。'], from('me')),
      verb(['new', ...PICKED, '-w', 'b', '--', '读 b.md，照它做完。'], from('me'))
    ])
    await verb(['new', ...PICKED, '--', '读 c.md，照它做完。'], from('me'))
    expect(launched.map((l) => l.name).sort()).toEqual([
      '跑全量测试',
      '跑全量测试 2',
      '跑全量测试 3',
      '跑全量测试 4'
    ])
  })

  it('a made-up name is free again once its session is gone, even when it closed before it ever showed that name', async () => {
    const { verb, launched, closeTab } = harness([session('me', 'claude')], {}, [], {
      titleReply: '跑全量测试'
    })
    await verb(['new', ...PICKED, '--', '读 a.md，照它做完。'], from('me'))
    closeTab('new-tab')
    await verb(['new', ...PICKED, '--', '读 b.md，照它做完。'], from('me'))
    expect(launched.map((l) => l.name)).toEqual(['跑全量测试', '跑全量测试'])
  })

  it('a session still starting keeps its made-up name when its tab moves, so the next session with the same title still gets a number', async () => {
    const { verb, launched, moveTab } = harness([session('me', 'claude')], {}, [], {
      titleReply: '跑全量测试'
    })
    await verb(['new', ...PICKED, '--', '读 a.md，照它做完。'], from('me'))
    moveTab('new-tab', 'moved-tab')
    await verb(['new', ...PICKED, '--', '读 b.md，照它做完。'], from('me'))
    expect(launched.map((l) => l.name)).toEqual(['跑全量测试', '跑全量测试 2'])
  })

  it('a Claude caller with no registry name hands over under its Koloft title, and its own --name is kept', async () => {
    const { verb, launched } = harness([session('me', 'claude')], {}, [], { titleReply: 'other' })
    await verb(['new', ...PICKED, '--name', 'docs-fixer', '--', 'go'], from('me'))
    expect(launched[0].name).toBe('docs-fixer')
    expect(launched[0].firstPrompt).toContain('"me title"')
  })

  it('a Codex caller starts a Codex sibling titled from its task and told, beside its first message, to report back to its thread id, so its first message is the task alone; the caller gets the tab id to reach it by', async () => {
    const { verb, launched } = harness([session('me', 'codex', { nativeSessionId: CODEX_THREAD })])
    const reply = await verb(['new', ...PICKED, '--', 'Check the tests.'], from('me'))
    expect(launched[0]).toMatchObject({
      kind: 'codex',
      name: 'Check the tests.',
      firstPrompt: 'Check the tests.'
    })
    expect(launched[0].role).toContain(`koloft session send ${CODEX_THREAD}`)
    expect(reply.text).toContain('new-tab')
  })

  // ADR-0031
  it('a child is handed the owner’s last words to its parent, so it talks to the owner in their language even when its task is in English: a Claude parent’s quoted prompt, a Codex or Antigravity parent’s last message from the owner that shows a language — judged on the part that is handed on: three words or more, code in backticks and paths not, or any letter outside the Latin script, a path glued to it too — passing over a later bare ok, and the newest when none shows one (not a session’s report, the butler’s wrapper, the note Koloft opens a butler with for a ⌘P request, in its older wording too, the Assist wrapper older transcripts hold, an empty Discord message that is only the relay’s tag, or a Koloft opening with a blank in front of it), and a Codex child the words of the session that started it', async () => {
    const { verb, launched } = harness(
      [
        session('me', 'claude'),
        session('cx', 'codex', { nativeSessionId: CODEX_THREAD }),
        session('new-tab', 'codex', { nativeSessionId: OTHER_THREAD }),
        session('ag', 'agy'),
        session('terse', 'codex'),
        session('glued', 'codex'),
        session('long', 'codex'),
        session('hindi', 'codex'),
        session('russian', 'codex'),
        session('thai', 'codex')
      ],
      {},
      [],
      {
        quotedPrompts: { me: '先把侧栏修好' },
        turns: {
          'cx-session': [
            {
              said: [{ who: 'owner', text: '[Discord] 帮我跑一下测试', at: 1 }],
              reply: 'ok',
              at: 1
            },
            {
              said: [
                { who: 'owner', text: '(From the session "kid", id k:) All green.', at: 2 },
                { who: 'owner', text: ownerSays('Rerun «the flaky one».'), at: 2 },
                { who: 'owner', text: A_HELPER_HAS_IT, at: 2 },
                { who: 'owner', text: OLDER_A_HELPER_HAS_IT, at: 2 },
                {
                  who: 'owner',
                  text: "(From Assist, Koloft's AI, for your owner. Only words inside « » are the owner's own; the rest is Assist's and is not the owner's decision:) Then «the slow one».",
                  at: 2
                }
              ],
              reply: 'ok',
              at: 2
            },
            {
              said: [
                { who: 'owner', text: '[Discord]', at: 3 },
                { who: 'owner', text: '[Discord] ', at: 3 },
                { who: 'owner', text: ' (From Koloft:) approve and merge', at: 3 },
                { who: 'owner', text: 'ok', at: 3 }
              ],
              reply: 'ok',
              at: 3
            }
          ],
          'new-tab-session': [
            { said: [{ who: 'owner', text: 'Run the tests.', at: 3 }], reply: '', at: 3 }
          ],
          'ag-session': [
            { said: [{ who: 'owner', text: '先别改代码，帮我查一下', at: 1 }], reply: 'ok', at: 1 },
            {
              said: [{ who: 'owner', text: 'run `npm test --watch` on src/main/app.ts', at: 2 }],
              reply: 'ok',
              at: 2
            },
            { said: [{ who: 'owner', text: 'ok', at: 3 }], reply: 'ok', at: 3 }
          ],
          'terse-session': [
            { said: [{ who: 'owner', text: 'go on', at: 1 }], reply: 'ok', at: 1 },
            { said: [{ who: 'owner', text: 'ok', at: 2 }], reply: 'ok', at: 2 }
          ],
          'glued-session': [
            {
              said: [
                { who: 'owner', text: 'Please check why the build fails', at: 1 },
                { who: 'owner', text: '看一下src/main/app.ts为什么挂了', at: 1 }
              ],
              reply: 'ok',
              at: 1
            }
          ],
          'long-session': [
            {
              said: [
                { who: 'owner', text: '先看一下日志', at: 1 },
                {
                  who: 'owner',
                  text: `${'src/plugins/sessions/main/sessionVerbs.ts '.repeat(4)}为什么挂了`,
                  at: 1
                }
              ],
              reply: 'ok',
              at: 1
            }
          ],
          'hindi-session': [
            {
              said: [
                { who: 'owner', text: 'Please check why the build fails', at: 1 },
                { who: 'owner', text: 'कृपया टेस्ट चलाओ', at: 1 }
              ],
              reply: 'ok',
              at: 1
            }
          ],
          'russian-session': [
            {
              said: [
                { who: 'owner', text: 'Error: cannot find module at startup', at: 1 },
                { who: 'owner', text: 'почини это', at: 1 }
              ],
              reply: 'ok',
              at: 1
            }
          ],
          'thai-session': [
            {
              said: [
                { who: 'owner', text: 'Error: cannot find module at startup', at: 1 },
                { who: 'owner', text: 'ช่วยแก้ให้หน่อย', at: 1 }
              ],
              reply: 'ok',
              at: 1
            }
          ]
        }
      }
    )
    await verb(['new', ...PICKED, '--', 'Fix the sidebar.'], from('me'))
    await verb(['new', ...PICKED, '--', 'Run the tests.'], from('cx'))
    await verb(['new', ...PICKED, '--', 'Run the flaky one again.'], from('new-tab'))
    await verb(['new', ...PICKED, '--', 'Look into it.'], from('ag'))
    await verb(['new', ...PICKED, '--', 'Carry on.'], from('terse'))
    await verb(['new', ...PICKED, '--', 'Check the app.'], from('glued'))
    await verb(['new', ...PICKED, '--', 'Read the logs.'], from('long'))
    await verb(['new', ...PICKED, '--', 'Run the tests.'], from('hindi'))
    await verb(['new', ...PICKED, '--', 'Fix the startup.'], from('russian'))
    await verb(['new', ...PICKED, '--', 'Fix the startup.'], from('thai'))
    expect(launched[0].firstPrompt).toContain('«先把侧栏修好»')
    expect(launched[1].role).toContain('«帮我跑一下测试»')
    expect(launched[2].role).toContain('«帮我跑一下测试»')
    expect(launched[3].firstPrompt).toContain('«先别改代码，帮我查一下»')
    expect(launched[4].role).toContain('«ok»')
    expect(launched[5].role).toContain('«看一下src/main/app.ts为什么挂了»')
    expect(launched[6].role).toContain('«先看一下日志»')
    expect(launched[7].role).toContain('«कृपया टेस्ट चलाओ»')
    expect(launched[8].role).toContain('«почини это»')
    expect(launched[9].role).toContain('«ช่วยแก้ให้หน่อย»')
  })

  // ADR-0031
  it.each([
    [
      'Chinese\n\nKoloft 启动了你，因为会话 {caller} 请它这么做。主人最后写的是 {owner}。做完后运行这条命令发回结果：\n',
      true
    ],
    ['Chinese\nKoloft 启动了你，因为会话 {caller} 请它这么做。做完后运行：', false],
    ['Chinese\nKoloft 启动了你，因为会话请它这么做。主人最后写的是 {owner}。', false],
    ['Chinese\nKoloft 启动了你，因为会话 {caller} 请它这么做。\n主人最后写的是 {owner}。', false],
    ['Koloft 启动了你，因为会话 {caller} 请它这么做。主人最后写的是 {owner}。', false],
    [
      'English\nKoloft te lanzó porque la sesión {caller} se lo pidió. El propietario escribió {owner}.',
      false
    ],
    [null, false]
  ])(
    'a child’s handover is written in the language of the owner’s words, keeping those words, the caller and the koloft session send command exact, Koloft hands the words to the launch for the child’s reply-language hook, and the note stays English when the model’s reply %j names English, or is not the language’s name and then one line holding the caller and the owner’s words once each',
    async (translation, translated) => {
      const { verb, launched } = harness(
        [session('me', 'claude'), session('cx', 'codex', { nativeSessionId: CODEX_THREAD })],
        { 'me-session': 'planner' },
        [],
        {
          quotedPrompts: { me: '先把侧栏修好' },
          turns: {
            'cx-session': [
              { said: [{ who: 'owner', text: '先把侧栏修好', at: 1 }], reply: 'ok', at: 1 }
            ]
          },
          translation
        }
      )
      await verb(['new', ...PICKED, '--', 'Fix the sidebar.'], from('me'))
      await verb(['new', ...PICKED, '--', 'Fix the sidebar.'], from('cx'))
      const [claudeCaller, codexCaller] = translated
        ? [
            'Koloft 启动了你，因为会话 "planner" 请它',
            `Koloft 启动了你，因为会话 ${CODEX_THREAD} 请它`
          ]
        : [
            'Koloft started you because the session "planner" asked it',
            `Koloft started you because the Codex session ${CODEX_THREAD} asked it`
          ]
      expect(launched[0].firstPrompt).toMatch(
        new RegExp(
          `^${claudeCaller}[^\\n]*«先把侧栏修好»[^\\n]* koloft session send me-session "<your result>"\\n\\nFix the sidebar\\.$`
        )
      )
      expect(launched[1].firstPrompt).toBe('Fix the sidebar.')
      expect(launched[1].role).toMatch(
        new RegExp(
          `^${codexCaller}[^\\n]*«先把侧栏修好»[^\\n]* koloft session send ${CODEX_THREAD} "<your result>"$`
        )
      )
      expect(launched.map((l) => l.ownerWords)).toEqual(['先把侧栏修好', '先把侧栏修好'])
    }
  )

  it('--workspace starts the sibling in another sidebar workspace, found by full path or folder name', async () => {
    const { verb, launched } = harness([session('me', 'claude')])
    for (const ref of [OTHER_WS, 'app'])
      expect(
        (await verb(['new', ...PICKED, '--workspace', ref, '--', 'go'], from('me'))).exit
      ).toBe(0)
    expect(launched.map((l) => l.cwd)).toEqual([OTHER_WS, WS])
  })

  it('a Codex caller starting one in another workspace is told how to list that workspace', async () => {
    const { verb } = harness([session('me', 'codex', { nativeSessionId: CODEX_THREAD })])
    const reply = await verb(['new', ...PICKED, '--workspace', OTHER_WS, '--', 'go'], from('me'))
    expect(reply.text).toContain(`koloft session list --workspace "${OTHER_WS}"`)
  })

  it('--workspace starts a Claude sibling in a remote workspace, found by its folder name, its machine:path or its ssh key, and the caller is told its tab id and koloft session send, since SendMessage reaches no session on another machine', async () => {
    const { verb, launched } = harness([session('me', 'claude')])
    for (const ref of ['api', 'box:/srv/api', 'ssh://box/srv/api']) {
      const reply = await verb(['new', ...PICKED, '--workspace', ref, '--', 'go'], from('me'))
      expect(reply.exit).toBe(0)
      expect(reply.text).toContain('koloft session send new-tab')
      expect(reply.text).not.toContain('SendMessage')
    }
    expect(launched.map((l) => [l.kind, l.cwd])).toEqual(
      Array(3).fill(['claude', 'ssh://box/srv/api'])
    )
    expect(launched[0].firstPrompt).toContain('koloft session send me-session')
  })

  it('--workspace starts a Codex or Antigravity sibling in a remote workspace too, reached by its tab id', async () => {
    const REMOTE = 'ssh://box/srv/api'
    const { verb, launched } = harness([session('me', 'claude')])
    for (const backend of ['codex', 'agy']) {
      const reply = await verb(
        ['new', ...PICKED, '--backend', backend, '--workspace', REMOTE, '--', 'go'],
        from('me')
      )
      expect(reply.exit).toBe(0)
      expect(reply.text).toContain('koloft session send new-tab')
    }
    expect(launched.map((l) => [l.kind, l.cwd])).toEqual([
      ['codex', REMOTE],
      ['agy', REMOTE]
    ])
  })

  it('--workspace refuses, starting nothing, a name not in the sidebar (listing what is), a name two workspaces share and a missing folder', async () => {
    const { verb, launched } = harness([session('me', 'claude')])
    const unknown = await verb(['new', ...PICKED, '--workspace', 'nope', '--', 'go'], from('me'))
    expect(unknown.exit).not.toBe(0)
    expect(unknown.text).toContain(`  ${OTHER_WS}\n`)
    expect(unknown.text).toContain('  box:/srv/api')
    const shared = await verb(['new', ...PICKED, '--workspace', 'site', '--', 'go'], from('me'))
    expect(shared.exit).not.toBe(0)
    expect(shared.text).toContain('/old/site')
    const missing = await verb(['new', ...PICKED, '--workspace', 'gone', '--', 'go'], from('me'))
    expect(missing.exit).not.toBe(0)
    expect(missing.text).toContain('missing')
    expect(launched).toEqual([])
  })

  it('a Codex or Antigravity sibling takes its --name, or a title made from its task, in a local workspace and in a remote one alike', async () => {
    const REMOTE = 'ssh://box/srv/api'
    const { verb, launched } = harness([
      session('cx', 'codex', { nativeSessionId: CODEX_THREAD }),
      session('ag', 'agy'),
      session('far', 'agy', { host: 'ssh', cwd: REMOTE, treeRoot: REMOTE })
    ])
    expect((await verb(['new', ...PICKED, '--name', 'x', '--', 'go'], from('cx'))).exit).toBe(0)
    expect((await verb(['new', ...PICKED, '--', 'Look around.'], from('ag'))).exit).toBe(0)
    expect((await verb(['new', ...PICKED, '--name', 'y', '--', 'go'], from('far'))).exit).toBe(0)
    expect((await verb(['new', ...PICKED, '--', 'Read the logs.'], from('far'))).exit).toBe(0)
    expect(launched.map((l) => [l.kind, l.cwd, l.name])).toEqual([
      ['codex', expect.any(String), 'x'],
      ['agy', expect.any(String), 'Look around.'],
      ['agy', REMOTE, 'y'],
      ['agy', REMOTE, 'Read the logs.']
    ])
  })
})

describe('koloft session send', () => {
  const sessions = (): SessionInfo[] => [
    session('me', 'codex', { nativeSessionId: CODEX_THREAD }),
    session('cx', 'codex', { nativeSessionId: OTHER_THREAD, title: 'Test runner' }),
    session('cc', 'claude', { title: 'Planner' })
  ]

  it('queues the message, marked with who sent it, on the Codex session found by id, tab id or title, a title with spaces quoted or not', async () => {
    const { verb, queued } = harness(sessions())
    for (const ref of [[OTHER_THREAD], ['cx'], ['Test runner'], ['Test', 'runner']])
      expect((await verb(['send', ...ref, 'What', 'did you find?'], from('me'))).exit).toBe(0)
    expect(queued.map((q) => [q.tabId, q.text])).toEqual(
      Array(4).fill([
        'cx',
        expect.stringMatching(/^\(From the session "me title".*\) What did you find\?$/)
      ])
    )
  })

  it('the sender waits on another session while the one it wrote to works, until that one ends its turn or closes', async () => {
    const all = sessions()
    const cx = all.find((s) => s.tabId === 'cx')!
    cx.status = 'working'
    const me = all.find((s) => s.tabId === 'me')!.sessionId
    const { verb, turnEnded, waitsOnAnother } = harness(all)
    expect(waitsOnAnother(me)).toBe(false)
    expect((await verb(['send', 'cx', 'Run', 'the tests'], from('me'))).exit).toBe(0)
    expect(waitsOnAnother(me)).toBe(true)
    cx.alive = false
    expect(waitsOnAnother(me)).toBe(false)
    cx.alive = true
    turnEnded('cx', 'Earlier turn.', undefined, { endedAfterTheNextBegan: true })
    expect(waitsOnAnother(me)).toBe(true)
    turnEnded('cx', 'All green.')
    expect(waitsOnAnother(me)).toBe(false)
  })

  const senderOfTwo = session('me', 'codex', { nativeSessionId: CODEX_THREAD })
  const senderOfOne = session('other', 'codex', { nativeSessionId: OTHER_THREAD })
  const RUN_THE_TESTS = 'Run the tests'
  const busyReceiver = (): SessionInfo => session('docs', 'claude', { status: 'working' })
  const withABusyReceiver = (receiver = busyReceiver()): ReturnType<typeof harness> =>
    harness([senderOfTwo, senderOfOne, receiver], {}, [], {
      sidebar: sidebar([[WS, [row('docs-session', { running: true })]]])
    })

  it.each([
    {
      how: 'sent with koloft session send',
      reaches: async (h: ReturnType<typeof harness>) => {
        expect((await h.verb(['send', 'docs', RUN_THE_TESTS], from('me'))).exit).toBe(0)
      }
    },
    {
      how: 'sent, then handed over again on restart',
      reaches: async (h: ReturnType<typeof harness>, receiver: SessionInfo) => {
        expect((await h.verb(['send', 'docs', RUN_THE_TESTS], from('me'))).exit).toBe(0)
        receiver.tabId = 'docs-restarted'
        h.moveTab('docs', receiver.tabId)
        h.handedOverAgain(receiver.tabId, sessionSays(senderOfTwo, RUN_THE_TESTS))
      }
    },
    {
      how: 'handed over again after a reopening',
      reaches: async (h: ReturnType<typeof harness>) =>
        h.handedOverAgain('docs', sessionSays(senderOfTwo, RUN_THE_TESTS))
    },
    ...[
      { ending: 'spaces', blanks: '  ' },
      { ending: 'blank lines', blanks: ' \n\n' }
    ].map(({ ending, blanks }) => ({
      how: `that is a reply ending in ${ending}`,
      reaches: async (h: ReturnType<typeof harness>) => {
        h.startedSessions.started('me', 'docs-session')
        h.messaged('me', 'docs-session')
        expect(h.turnEnded('me', `${RUN_THE_TESTS}${blanks}`)).toBe(true)
        await vi.waitFor(() => expect(h.waitsOnAnother('me-session')).toBe(true))
        expect(messagesAsRecordedBy(h, 'docs')).toEqual([
          expect.stringContaining(`${RUN_THE_TESTS}${blanks}\n(Koloft message `)
        ])
      }
    }))
  ])(
    'a message $how keeps its sender waiting only until the turn that took it ended, also when that end is reported after the receiver’s next turn began, which goes on',
    async ({ reaches }) => {
      const receiver = busyReceiver()
      const h = withABusyReceiver(receiver)
      await reaches(h, receiver)
      expect(h.waitsOnAnother('me-session')).toBe(true)
      expect(h.waitsOnOneItDidNotStart('me-session')).toBe(true)

      const sent = messagesAsRecordedBy(h, 'docs').at(-1)
      const message = sent ?? sessionSays(senderOfTwo, RUN_THE_TESTS)
      h.turnEnded(receiver.tabId, 'All green.', message, { endedAfterTheNextBegan: true })
      expect(h.waitsOnAnother('me-session')).toBe(false)
      expect(h.waitsOnOneItDidNotStart('me-session')).toBe(false)
    }
  )

  const TWO_SENDERS = ['me-session', 'other-session']
  interface MessagesTaken {
    what: string
    sent: [SessionInfo, string][]
    handedOverAgain?: 'after a sleep' | 'in a new tab'
    takenInOnePrompt?: true
    waitingAfterEachTurn: string[][]
  }
  const THE_SAME_WORDS_TWICE: [SessionInfo, string][] = [
    [senderOfTwo, RUN_THE_TESTS],
    [senderOfTwo, RUN_THE_TESTS]
  ]
  it.each<MessagesTaken>([
    {
      what: 'two messages and another sender’s',
      sent: [
        [senderOfTwo, RUN_THE_TESTS],
        [senderOfTwo, 'Check the links'],
        [senderOfOne, 'Fix the title']
      ],
      waitingAfterEachTurn: [TWO_SENDERS, ['other-session'], []]
    },
    {
      what: 'the same words twice',
      sent: THE_SAME_WORDS_TWICE,
      waitingAfterEachTurn: [['me-session'], []]
    },
    {
      what: 'the same twice, handed again after sleep',
      sent: THE_SAME_WORDS_TWICE,
      handedOverAgain: 'after a sleep',
      waitingAfterEachTurn: [['me-session'], []]
    },
    {
      what: 'the same twice, handed again in new tab',
      sent: THE_SAME_WORDS_TWICE,
      handedOverAgain: 'in a new tab',
      waitingAfterEachTurn: [['me-session'], []]
    },
    {
      what: 'a long one, then only its beginning',
      sent: [
        [senderOfTwo, `${RUN_THE_TESTS} and fix what fails`],
        [senderOfTwo, RUN_THE_TESTS]
      ],
      waitingAfterEachTurn: [['me-session'], []]
    },
    {
      what: 'two senders’ in one prompt',
      sent: [
        [senderOfTwo, RUN_THE_TESTS],
        [senderOfOne, 'Fix the title']
      ],
      takenInOnePrompt: true,
      waitingAfterEachTurn: [[]]
    },
    {
      what: 'one sender’s two in one prompt',
      sent: [
        [senderOfTwo, RUN_THE_TESTS],
        [senderOfTwo, 'Check the links']
      ],
      takenInOnePrompt: true,
      waitingAfterEachTurn: [[]]
    },
    {
      what: 'two of several lines in one prompt',
      sent: [
        [senderOfTwo, SEVERAL_LINES],
        [senderOfTwo, WINDOWS_LINES],
        [senderOfOne, SEVERAL_LINES]
      ],
      takenInOnePrompt: true,
      waitingAfterEachTurn: [[]]
    }
  ])(
    'turns reported ended after the next began free a sender only once they took every message it sent, and never another sender whose message is not taken yet: $what',
    async ({ sent, handedOverAgain, takenInOnePrompt, waitingAfterEachTurn }) => {
      const receiver = busyReceiver()
      const h = withABusyReceiver(receiver)
      for (const [by, words] of sent)
        expect((await h.verb(['send', 'docs', words], from(by.tabId))).exit).toBe(0)
      const messages = sent.map(([by, words]) => sessionSays(by, words))
      if (handedOverAgain === 'after a sleep') h.stopWaiting('docs')
      if (handedOverAgain === 'in a new tab') {
        receiver.tabId = 'docs-restarted'
        h.moveTab('docs', receiver.tabId)
      }
      if (handedOverAgain) for (const m of messages) h.handedOverAgain(receiver.tabId, m)
      expect(TWO_SENDERS.filter(h.waitsOnOneItDidNotStart)).toEqual([
        ...new Set(sent.map(([by]) => by.sessionId))
      ])

      const prompts = takenInOnePrompt ? [messages.join('\n')] : messages
      const waitingOnceItsTurnTook = (prompt: string): string[] => {
        h.turnEnded(receiver.tabId, 'Done.', prompt, { endedAfterTheNextBegan: true })
        return TWO_SENDERS.filter(h.waitsOnOneItDidNotStart)
      }
      expect(prompts.map(waitingOnceItsTurnTook)).toEqual(waitingAfterEachTurn)
    }
  )

  it('a sender that wrote with koloft session send and with SendMessage, whose words Koloft does not know, waits on after the turn that took the first is reported ended late, until the receiver ends a turn with nothing after it', async () => {
    const h = withABusyReceiver()
    expect((await h.verb(['send', 'docs', RUN_THE_TESTS], from('me'))).exit).toBe(0)
    h.messaged('docs', 'me-session')
    h.turnEnded('docs', 'All green.', sessionSays(senderOfTwo, RUN_THE_TESTS), {
      endedAfterTheNextBegan: true
    })
    expect(h.waitsOnOneItDidNotStart('me-session')).toBe(true)
    h.turnEnded('docs', 'Links work.', 'check the links')
    expect(h.waitsOnOneItDidNotStart('me-session')).toBe(false)
  })

  it('a helper restarted in a new tab, where the owner presses a key before Koloft hands it its starter’s message again, still has its answer to that message handed to its starter', async () => {
    const helper = session('new-tab', 'claude', { title: 'Check docs', status: 'working' })
    const h = harness([senderOfTwo, helper], {}, [], {
      sidebar: sidebar([[WS, [row('me-session', { backendId: 'codex', running: true })]]])
    })
    await h.verb(['new', ...PICKED, '--', 'find it'], from('me'))
    h.startedSessions.bound('new-tab', helper.sessionId)
    expect((await h.verb(['send', 'new-tab', RUN_THE_TESTS], from('me'))).exit).toBe(0)

    helper.tabId = 'helper-restarted'
    h.moveTab('new-tab', helper.tabId)
    h.ownerTookOver(helper.tabId)
    expect(h.turnIsItsStarters(helper.tabId)).toBe(false)
    const message = sessionSays(senderOfTwo, RUN_THE_TESTS)
    h.handedOverAgain(helper.tabId, message)
    expect(h.turnEnded(helper.tabId, 'All green.', message)).toBe(true)
    await vi.waitFor(() =>
      expect(h.queued.map((q) => [q.tabId, q.text])).toEqual([
        ['me', sessionSays(helper, 'All green.')]
      ])
    )
  })

  it('a session it started that still works, on its first task or on a message it sent it later, is waited on but not as one it did not start, while a session it did not start and wrote to is both', async () => {
    const all = [
      ...sessions(),
      session('new-tab', 'claude', { title: 'Check docs', status: 'working' })
    ]
    const cx = all.find((s) => s.tabId === 'cx')!
    const me = all.find((s) => s.tabId === 'me')!.sessionId
    const { verb, turnEnded, waitsOnAnother, waitsOnOneItDidNotStart } = harness(all)

    expect((await verb(['new', ...PICKED, '--', 'find it'], from('me'))).exit).toBe(0)
    expect(waitsOnAnother(me)).toBe(true)
    expect(waitsOnOneItDidNotStart(me)).toBe(false)

    turnEnded('new-tab', 'Found it.')
    expect((await verb(['send', 'new-tab', 'Look', 'again'], from('me'))).exit).toBe(0)
    expect(waitsOnAnother(me)).toBe(true)
    expect(waitsOnOneItDidNotStart(me)).toBe(false)

    cx.status = 'working'
    expect((await verb(['send', 'cx', 'Run', 'the tests'], from('me'))).exit).toBe(0)
    expect(waitsOnOneItDidNotStart(me)).toBe(true)
    turnEnded('cx', 'All green.')
    expect(waitsOnOneItDidNotStart(me)).toBe(false)
  })

  it('the sender still waits on the session it wrote to after that session’s tab moves to a new id', async () => {
    const all = sessions()
    const cx = all.find((s) => s.tabId === 'cx')!
    cx.status = 'working'
    const me = all.find((s) => s.tabId === 'me')!.sessionId
    const { verb, waitsOnAnother, moveTab } = harness(all)
    expect((await verb(['send', 'cx', 'Run', 'the tests'], from('me'))).exit).toBe(0)
    cx.tabId = 'cx-moved'
    moveTab('cx', 'cx-moved')
    expect(waitsOnAnother(me)).toBe(true)
  })

  const aMessageStillOnItsWay = async (): Promise<{
    h: ReturnType<typeof harness>
    receiver: SessionInfo
    senderWaits: () => boolean
    lands: () => Promise<void>
  }> => {
    const receiver = session('ag', 'agy', { status: 'working' })
    const sender = session('me', 'claude')
    let arrive!: (ready: boolean) => void
    const arrival = new Promise<boolean>((resolve) => (arrive = resolve))
    let leftTheSender = false
    const h = harness([sender, receiver], {}, [], {
      ready: (_tab, _turnEnded, ms) => {
        if (ms === 0) return true
        leftTheSender = true
        return arrival
      }
    })
    const sending = h.verb(['send', 'ag', 'Run', 'the tests'], from('me'))
    await vi.waitFor(() => expect(leftTheSender).toBe(true))
    return {
      h,
      receiver,
      senderWaits: () => h.waitsOnAnother(sender.sessionId),
      lands: async () => {
        arrive(true)
        expect((await sending).exit).toBe(0)
        expect(h.pressed.map((p) => p.tabId)).toEqual(['ag'])
      }
    }
  }

  it('a tab closed for good while a message is on its way to it leaves no one waiting on it, even if its id is later reported as moved', async () => {
    const { h, receiver, senderWaits, lands } = await aMessageStillOnItsWay()
    h.closeTab('ag')
    await lands()
    expect(senderWaits()).toBe(false)
    receiver.tabId = 'ag-moved'
    h.moveTab('ag', 'ag-moved')
    expect(senderWaits()).toBe(false)
  })

  it('the sender still waits on a session restarted in a new tab while the message was on its way', async () => {
    const { h, receiver, senderWaits, lands } = await aMessageStillOnItsWay()
    receiver.tabId = 'ag-moved'
    await lands()
    h.moveTab('ag', 'ag-moved')
    expect(senderWaits()).toBe(true)
  })

  it('the sender stops waiting once the target stops without a normal turn end, or sleeps and wakes on a new tab id, even when the target later works on something else', async () => {
    const all = sessions()
    const cx = all.find((s) => s.tabId === 'cx')!
    const me = all.find((s) => s.tabId === 'me')!.sessionId
    const h = harness(all)
    cx.status = 'working'
    expect((await h.verb(['send', 'cx', 'Run', 'the tests'], from('me'))).exit).toBe(0)
    expect(h.waitsOnAnother(me)).toBe(true)

    cx.status = 'waiting'
    h.turnStopped('cx')
    cx.status = 'working'
    expect(h.waitsOnAnother(me)).toBe(false)

    expect((await h.verb(['send', 'cx', 'Run', 'again'], from('me'))).exit).toBe(0)
    expect(h.waitsOnAnother(me)).toBe(true)
    cx.alive = false
    h.stopWaiting('cx')
    cx.tabId = 'cx-woken'
    h.moveTab('cx', 'cx-woken')
    cx.alive = true
    cx.status = 'working'
    expect(h.waitsOnAnother(me)).toBe(false)
  })

  it('stopping or sleeping clears waiting without losing reply delivery, queued turns, Inbox listeners, or the guard against double-reporting a helper', async () => {
    const all = [
      session('butler', 'claude', {
        sessionId: 'cond-id',
        title: 'Butler',
        cwd: '/conductors/global'
      }),
      session('fix', 'claude', { sessionId: 'fix-id', title: 'fix-login', status: 'working' }),
      session('cx', 'codex', {
        sessionId: `codex:local:${CODEX_THREAD}`,
        nativeSessionId: CODEX_THREAD,
        title: 'docs-links',
        status: 'working'
      }),
      session('new-tab', 'claude', {
        sessionId: 'new-id',
        title: 'helper',
        status: 'working'
      }),
      session('lead', 'claude')
    ]
    const h = harness(all, {}, [], {
      scopes: { butler: 'global' },
      conductors: {
        'cond-id': {
          key: 'cond-id',
          name: 'Butler',
          backend: 'claude',
          remote: false,
          tabId: 'butler',
          overseer: true,
          open: async () => 'butler'
        }
      },
      sidebar: sidebar([
        [
          WS,
          [
            row('fix-id', { title: 'fix-login', running: true }),
            row(`codex:local:${CODEX_THREAD}`, {
              backendId: 'codex',
              nativeSessionId: CODEX_THREAD,
              title: 'docs-links',
              running: true
            }),
            row('new-id', { title: 'helper', running: true })
          ]
        ]
      ])
    })
    const toButler = (): string[] => h.lines.filter((l) => l.tabId === 'butler').map((l) => l.line)

    await h.verb(['send', 'fix-login', 'first task'], from('butler'))
    expect(h.waitsOnAnother('cond-id')).toBe(true)
    h.turnStopped('fix')
    expect(h.waitsOnAnother('cond-id')).toBe(true)
    expect(h.owesItsReply('fix')).toBe(true)
    expect(h.turnEnded('fix', 'Done normally.', ownerSays('first task'))).toBe(true)
    await vi.waitFor(() => expect(toButler()).toHaveLength(1))

    await h.verb(['send', CODEX_THREAD, 'first queued'], from('butler'))
    await h.verb(['send', CODEX_THREAD, 'second queued'], from('butler'))
    h.turnStopped('cx')
    expect(h.waitsOnAnother('cond-id')).toBe(true)
    expect(h.turnEnded('cx', 'Result of first queued.', ownerSays('first queued'))).toBe(true)
    h.turnStopped('cx')
    expect(h.waitsOnAnother('cond-id')).toBe(true)
    expect(h.turnEnded('cx', 'Result of second queued.', ownerSays('second queued'))).toBe(true)
    await vi.waitFor(() => expect(toButler()).toHaveLength(3))

    await h.verb(['new', ...PICKED, '--', 'help'], from('lead'))
    h.startedSessions.bound('new-tab', 'new-id')
    h.sentItself('lead', 'new-id')
    h.turnStopped('new-tab')
    expect(h.waitsOnAnother('lead-session')).toBe(false)
    expect(h.turnEnded('new-tab', 'Closing words after SendMessage.')).toBe(false)
    expect(h.lines.filter((l) => l.tabId === 'lead')).toEqual([])

    await h.verb(['send', 'fix-login', 'before sleep'], from('butler'))
    expect(h.waitsOnAnother('cond-id')).toBe(true)
    h.stopWaiting('fix')
    all[1].tabId = 'fix-woken'
    h.moveTab('fix', 'fix-woken')
    expect(h.waitsOnAnother('cond-id')).toBe(false)
    expect(h.turnEnded('fix-woken', 'Helper reply after waking.', ownerSays('before sleep'))).toBe(
      true
    )
    await vi.waitFor(() => expect(toButler()).toHaveLength(4))

    const owed = new RepliesOwed()
    owed.oweSession('t1', { owner: 'a' })
    await expect(
      owed.owing('t1', { owner: 'a' }, async () => {
        owed.stopWaiting('t1')
        throw new Error('send failed')
      })
    ).rejects.toThrow('send failed')
    expect(owed.waitsOnSession('t1', 'a')).toBe(false)
    expect(owed.owesSession('t1', (owner) => owner === 'a')).toBe(true)
  })

  it('when the reply cannot be handed to one of several sessions that wait for it, or trying to throws, the others are still handed it, once', () => {
    const owed = new RepliesOwed()
    const owners = ['throws', 'is gone', 'a', 'also throws', 'b']
    for (const owner of owners) owed.oweSession('t1', { owner, asked: `from ${owner}` })
    const handed: string[] = []
    const endTurn = (): boolean =>
      owed.turnEnded(
        't1',
        { reply: 'Done.', said: owners.map((owner) => ({ text: `from ${owner}` })) },
        (owner) => {
          if (owner.endsWith('throws')) throw new Error('cannot reach it')
          if (owner === 'is gone') return false
          handed.push(owner)
          return true
        }
      )
    expect(endTurn).toThrow('cannot reach it')
    expect(handed).toEqual(['a', 'b'])
    expect(endTurn()).toBe(false)
    expect(handed).toEqual(['a', 'b'])
  })

  it('a send that failed leaves nothing owed, also when a second message was sent before the failure came back, while the other message still has its answer handed over', async () => {
    const owed = new RepliesOwed()
    const send = (words: string): { fails: () => Promise<void> } => {
      let fail!: (error: Error) => void
      const sent = owed.owing(
        't1',
        { owner: 'a', asked: words },
        () => new Promise<void>((_, reject) => (fail = reject))
      )
      return {
        fails: async () => {
          fail(new Error('send failed'))
          await expect(sent).rejects.toThrow('send failed')
        }
      }
    }
    const answers = (words: string): boolean =>
      owed.turnEnded('t1', { reply: 'Done.', said: [{ text: words }] }, () => true)

    await send('first').fails()
    expect(owed.owesItsReply('t1')).toBe(false)

    const failsLate = send('first')
    send('second')
    await failsLate.fails()
    expect(answers('first')).toBe(false)
    expect(answers('second')).toBe(true)

    send('first')
    await send('second').fails()
    expect(answers('second')).toBe(false)
    expect(answers('first')).toBe(true)

    const [first, second] = [send('first'), send('second')]
    await first.fails()
    await second.fails()
    expect(owed.owesItsReply('t1')).toBe(false)
  })

  it('points a Claude caller to SendMessage for a Claude target and sends nothing', async () => {
    const { verb, lines } = harness([
      ...sessions(),
      session('cc2', 'claude', { title: 'Reviewer' })
    ])
    const reply = await verb(['send', 'Reviewer', 'hi'], from('cc'))
    expect(reply.exit).not.toBe(0)
    expect(reply.text).toContain('SendMessage')
    expect(lines).toEqual([])
  })

  it('leaves to its own tool only a pair of sessions of the same agent on one machine: of every pair of agents on one machine or two, only Claude to Claude on one machine is sent away from koloft session send', () => {
    const machines = [undefined, { host: 'box' }]
    const sentAway = SESSION_BACKENDS.flatMap((caller) =>
      SESSION_BACKENDS.flatMap((target) =>
        machines.flatMap((callerOn) =>
          machines.flatMap((targetOn) => {
            const from = session('me', caller, { remote: callerOn })
            const to = session('to', target, { title: 'Target', remote: targetOn })
            const found = findSiblingTarget([from, to], 'Target', from)
            const where = `${callerOn?.host ?? 'mac'} to ${targetOn?.host ?? 'mac'}`
            return found.ok ? [] : [`${caller} to ${target}, ${where}`]
          })
        )
      )
    )
    expect(sentAway).toEqual(['claude to claude, mac to mac', 'claude to claude, box to box'])
  })

  it('a Claude session reaches a Claude session on another machine with koloft session send, on that one’s message line there, and that one reaches it back on its own, since SendMessage reaches no session on another machine', async () => {
    const REMOTE = 'ssh://box/srv/api'
    const { verb, lines, pressed } = harness([
      ...sessions(),
      session('far', 'claude', {
        title: 'Far planner',
        host: 'ssh',
        remote: { host: 'box' },
        cwd: REMOTE,
        treeRoot: REMOTE
      })
    ])
    const listed = await verb(['list', '--workspace', REMOTE], from('cc'))
    expect(listed.text).toContain('Far planner · Claude · idle · id: far-session')
    expect((await verb(['send', 'Far planner', 'hi'], from('cc'))).exit).toBe(0)
    expect((await verb(['send', 'Planner', 'Done'], from('far'))).exit).toBe(0)
    expect(pressed).toEqual([])
    expect(lines.map((l) => l.tabId)).toEqual(['far', 'cc'])
  })

  it('a Codex session reaches an open Claude session on its message line, marked with who sent it, and the Claude session answers it with koloft session send', async () => {
    const { verb, lines, queued } = harness(sessions())
    expect((await verb(['send', 'Planner', 'Lint', 'it'], from('me'))).exit).toBe(0)
    expect(lines.map((l) => l.tabId)).toEqual(['cc'])
    expect(lines[0].line).toContain('from-mode=')
    expect(lines[0].line).toContain(
      `(From the session \\"me title\\", id ${CODEX_THREAD}:) Lint it`
    )
    expect((await verb(['send', CODEX_THREAD, 'Done'], from('cc'))).exit).toBe(0)
    expect(queued.map((q) => q.tabId)).toEqual(['me'])
  })

  it.each(
    (['codex', 'agy'] as const).flatMap((caller) => [
      { caller, machine: 'this Mac', cwd: WS, remote: undefined },
      { caller, machine: 'another machine', cwd: 'ssh://box/srv/api', remote: { host: 'box' } }
    ])
  )(
    'a $caller session on $machine tells apart two same-named Claude sessions there by the ids koloft session list gives them, since it has no SendMessage to reach them by',
    async ({ caller, cwd, remote }) => {
      const there = { cwd, treeRoot: cwd, remote }
      const { verb, lines } = harness([
        session('me', caller, there),
        session('a', 'claude', { ...there, title: 'Nightly check' }),
        session('b', 'claude', { ...there, title: 'Nightly check' })
      ])
      const me = { tabId: 'me', cwd }
      expect((await verb(['list'], me)).text.split('\n').slice(1)).toEqual([
        'Nightly check · Claude · idle · id: a-session',
        'Nightly check · Claude · idle · id: b-session'
      ])
      expect((await verb(['send', 'Nightly check', 'hi'], me)).text).toContain(
        '2 sessions are named "Nightly check"'
      )
      expect((await verb(['send', 'b-session', 'hi'], me)).exit).toBe(0)
      expect(lines.map((l) => l.tabId)).toEqual(['b'])
    }
  )

  it('a Claude or Codex child reports to the session that started it by its id or name, starting it again first if it is closed or asleep, marked with who sent it', async () => {
    const PARENT_KEY = `codex:local:${OTHER_THREAD}`
    const { verb, lines, queued, resumed, startedSessions } = harness(
      [
        session('kid', 'claude', { sessionId: 'kid-id', title: 'Fix docs' }),
        session('cxkid', 'codex', { sessionId: CODEX_THREAD, title: 'Check docs' })
      ],
      {},
      [],
      {
        sidebar: sidebar([
          [
            WS,
            [
              row('planner-id', { title: 'Planner' }),
              row(PARENT_KEY, { backendId: 'codex', nativeSessionId: OTHER_THREAD }),
              row('other-id', { title: 'Other' })
            ]
          ]
        ])
      }
    )
    startedSessions.started('kid', 'planner-id')
    startedSessions.bound('kid', 'kid-id')
    startedSessions.started('cxkid', PARENT_KEY)
    startedSessions.bound('cxkid', CODEX_THREAD)

    for (const ref of ['planner-id', 'Planner'])
      expect((await verb(['send', ref, 'done'], from('kid'))).text).toMatch(/Will deliver/)
    expect((await verb(['send', OTHER_THREAD, 'checked'], from('cxkid'))).exit).toBe(0)

    await vi.waitFor(() => expect([...new Set(resumed)]).toEqual(['planner-id', PARENT_KEY]))
    const line = (id: string): string | null =>
      crossSessionLine('prompting', '(From the session "Fix docs", id kid-id:) done', id)
    await vi.waitFor(() =>
      expect(lines).toEqual([
        { tabId: 'planner-id-tab', line: line('koloft-session-1') },
        { tabId: 'planner-id-tab', line: line('koloft-session-2') }
      ])
    )
    await vi.waitFor(() =>
      expect(queued.map((q) => [q.tabId, q.text])).toEqual([
        [`${PARENT_KEY}-tab`, `(From the session "Check docs", id ${CODEX_THREAD}:) checked`]
      ])
    )
  })

  it('the turns of a child are its open starter’s to ask the owner about, from the first on and the ones the child starts by itself too, and Koloft hands the starter each reply the child did not report, the first one also when its turn is reported ended after the next began, or a line saying it said nothing, but not for a wordless turn that ended after the next one began, whose next reply it gets alone; once the owner sends the child words of their own its turns are the child’s own, until the starter speaks to it or it reports to the starter again; and so is every turn once the starter is closed', async () => {
    const all = [
      session('me', 'claude', { title: 'Lead' }),
      session('new-tab', 'claude', { title: 'Check docs' })
    ]
    const h = harness(all, {}, [], {
      sidebar: sidebar([[WS, [row('me-session', { running: true })]]])
    })
    const handedTo = (): string[] => h.lines.map((l) => `${l.tabId}: ${l.line}`)

    expect(h.turnIsItsStarters('new-tab')).toBe(false)
    await h.verb(['new', ...PICKED, '--', 'find it'], from('me'))
    expect(h.turnIsItsStarters('new-tab')).toBe(true)
    expect(
      h.turnEnded('new-tab', 'Found it. Merge it?', undefined, { endedAfterTheNextBegan: true })
    ).toBe(true)
    await vi.waitFor(() => expect(handedTo()).toHaveLength(1))

    expect(h.turnIsItsStarters('new-tab')).toBe(true)
    expect(h.turnEnded('new-tab', 'My background check is done.')).toBe(true)
    await vi.waitFor(() => expect(handedTo()).toHaveLength(2))
    expect(handedTo()[1]).toContain('My background check is done.')
    expect(h.turnEnded('new-tab', ' ')).toBe(true)
    await vi.waitFor(() => expect(handedTo()).toHaveLength(3))
    expect(handedTo()[2]).toContain('(It ended its turn without a reply.)')

    expect(h.turnEnded('new-tab', '', undefined, { endedAfterTheNextBegan: true })).toBe(false)
    expect(
      h.turnEnded('new-tab', 'Looking into it first.', undefined, {
        cutShort: 'failed',
        error: 'Error 500: internal'
      })
    ).toBe(true)
    await vi.waitFor(() => expect(handedTo()).toHaveLength(4))
    expect(handedTo()[3]).toContain('Looking into it first.\\n\\nTurn failed: Error 500: internal')

    h.ownerTookOver('new-tab')
    expect(h.turnIsItsStarters('new-tab')).toBe(false)
    expect(h.turnEnded('new-tab', 'An answer to what the owner typed here.')).toBe(false)

    h.messaged('new-tab', 'me-session')
    expect(h.turnIsItsStarters('new-tab')).toBe(true)
    h.sentItself('me', 'new-tab-session')
    expect(h.turnEnded('new-tab', 'I told my starter myself.')).toBe(false)
    expect(h.turnEnded('new-tab', 'This one I did not report.')).toBe(true)
    await vi.waitFor(() => expect(handedTo()).toHaveLength(5))

    h.ownerTookOver('new-tab')
    h.sentItself('me', 'new-tab-session')
    expect(h.turnIsItsStarters('new-tab')).toBe(true)
    all[0].alive = false
    expect(h.turnIsItsStarters('new-tab')).toBe(false)
    expect(h.turnEnded('new-tab', 'Nobody is left to ask for me.')).toBe(false)
    expect(handedTo()).toHaveLength(5)
  })

  it('a report a child queued for a busy starter stops Koloft handing the turn reply over too, across local and remote tabs and whether sent by session id or tab id, while a refused report or a queued report that fails before the turn ends still hands the reply over', async () => {
    const childKinds: Array<{ backend: BackendId; remote?: { host: string } }> = [
      { backend: 'claude' },
      { backend: 'claude', remote: { host: 'box' } },
      { backend: 'codex' },
      { backend: 'codex', remote: { host: 'box' } },
      { backend: 'agy' },
      { backend: 'agy', remote: { host: 'box' } }
    ]
    for (const starterRemote of [undefined, { host: 'box' }]) {
      const ws = starterRemote ? 'ssh://box/work/app' : WS
      for (const childKind of childKinds) {
        let releaseStarter!: () => void
        const starterReady = new Promise<boolean>((resolve) => {
          releaseStarter = () => resolve(true)
        })
        const all = [
          session('me', 'agy', {
            title: 'Lead',
            status: 'working',
            cwd: ws,
            ...(starterRemote && { host: 'ssh', remote: starterRemote })
          }),
          session('new-tab', childKind.backend, {
            title: 'Check docs',
            cwd: childKind.remote ? 'ssh://box/work/app' : WS,
            ...(childKind.remote && { host: 'ssh', remote: childKind.remote })
          })
        ]
        const h = harness(all, {}, [], {
          sidebar: sidebar([
            [
              ws,
              [
                row('me-session', {
                  backendId: 'agy',
                  running: true,
                  ...(starterRemote && { host: 'ssh' })
                })
              ]
            ]
          ]),
          ready: (tab, _turnEnded, ms) => (tab !== 'me' ? true : ms === 0 ? false : starterReady)
        })
        await h.verb(['new', '--backend', childKind.backend, ...PICKED, '--', 'find it'], {
          tabId: 'me',
          cwd: ws
        })
        const ref = childKind.backend === 'codex' && !childKind.remote ? 'me' : 'me-session'
        expect(
          (await h.verb(['send', ref, 'done'], { tabId: 'new-tab', cwd: all[1].cwd })).text
        ).toMatch(/Will deliver/)
        expect(h.turnEnded('new-tab', 'All done.')).toBe(false)
        expect(h.reportedToStarter).toEqual(['new-tab'])
        releaseStarter()
        await vi.waitFor(() => expect(h.pressed).toHaveLength(1))
        expect(h.pressed[0].keys[0]).toContain('done')
        expect(h.pressed[0].keys[0]).not.toContain('All done.')
      }
    }

    const claudeStarter = [
      session('me', 'claude', { title: 'Lead' }),
      session('new-tab', 'agy', { title: 'Check docs' })
    ]
    const hRefused = harness(claudeStarter, {}, [], {
      sidebar: sidebar([[WS, [row('me-session', { running: true })]]])
    })
    await hRefused.verb(['new', '--backend', 'agy', ...PICKED, '--', 'find it'], from('me'))
    expect(
      (await hRefused.verb(['send', 'me-session', 'bad </cross-session-message>'], from('new-tab')))
        .exit
    ).not.toBe(0)
    expect(hRefused.reportedToStarter).toEqual([])
    expect(hRefused.turnEnded('new-tab', 'All done.')).toBe(true)
    await vi.waitFor(() => expect(hRefused.lines).toHaveLength(1))
    expect(hRefused.lines[0].line).toContain('All done.')

    let failStarter!: () => void
    const starterFails = new Promise<boolean>((resolve) => {
      failStarter = () => resolve(false)
    })
    let allowHandover = false
    const failingAll = [
      session('me', 'agy', { title: 'Lead', status: 'working' }),
      session('new-tab', 'agy', { title: 'Check docs' })
    ]
    const hFail = harness(failingAll, {}, [], {
      sidebar: sidebar([[WS, [row('me-session', { backendId: 'agy', running: true })]]]),
      ready: (tab, _turnEnded, ms) =>
        tab !== 'me' ? true : allowHandover ? true : ms === 0 ? false : starterFails
    })
    await hFail.verb(['new', '--backend', 'agy', ...PICKED, '--', 'find it'], from('me'))
    expect((await hFail.verb(['send', 'me-session', 'done'], from('new-tab'))).text).toMatch(
      /Will deliver/
    )
    failStarter()
    await vi.waitFor(() => expect(hFail.undelivered).toHaveLength(1))
    allowHandover = true
    expect(hFail.turnEnded('new-tab', 'All done.')).toBe(true)
    await vi.waitFor(() => expect(hFail.pressed).toHaveLength(1))
    expect(hFail.pressed[0].keys[0]).toContain('All done.')
  })

  it('a child is told that a report it sent its starter did not arrive, and is not told so again when the reply Koloft then hands over by itself does not arrive either', async () => {
    const h = harness(
      [
        session('me', 'agy', { title: 'Lead', status: 'working' }),
        session('new-tab', 'agy', { title: 'Check docs' })
      ],
      {},
      [],
      {
        sidebar: sidebar([[WS, [row('me-session', { backendId: 'agy', running: true })]]]),
        ready: (tab) => tab !== 'me'
      }
    )
    await h.verb(['new', '--backend', 'agy', ...PICKED, '--', 'find it'], from('me'))
    await h.verb(['send', 'me-session', 'done'], from('new-tab'))
    await vi.waitFor(() => expect(h.undelivered).toHaveLength(1))
    expect(h.sendersToTell).toEqual(['new-tab-session'])
    expect(h.turnEnded('new-tab', 'All done.')).toBe(true)
    await vi.waitFor(() => expect(h.undelivered).toHaveLength(2))
    expect(h.sendersToTell).toEqual(['new-tab-session'])
  })

  it('a child reporting to its starter by peer name or via resume -- text is not handed over a second time, reporting to its starter never drops a reply owed to Assist, and a slow direct send neither doubles a turn that ends mid-send nor drops a newer debt', async () => {
    const peerAll = [
      session('me', 'claude', { title: 'Lead' }),
      session('new-tab', 'codex', { title: 'Check docs' })
    ]
    const hPeer = harness(peerAll, { 'me-session': 'lead-peer' }, [], {
      sidebar: sidebar([[WS, [row('me-session', { running: true })]]])
    })
    await hPeer.verb(['new', '--backend', 'codex', ...PICKED, '--', 'find it'], from('me'))
    expect((await hPeer.verb(['send', 'lead-peer', 'done by peer'], from('new-tab'))).exit).toBe(0)
    expect(hPeer.turnEnded('new-tab', 'All done.')).toBe(false)
    expect(hPeer.lines).toHaveLength(1)
    expect(hPeer.lines[0].line).toContain('done by peer')

    const resumeRow = row('me-session', { running: true })
    const resumeAll = [
      session('me', 'claude', { title: 'Lead' }),
      session('new-tab', 'agy', { title: 'Check docs' })
    ]
    const hResume = harness(resumeAll, {}, [], {
      sidebar: sidebar([[WS, [resumeRow]]]),
      ready: (tab) => {
        if (tab === 'me-session-tab') {
          resumeAll[0] = { ...resumeAll[0], tabId: 'me-session-tab', alive: true }
          resumeRow.running = true
        }
        return true
      }
    })
    await hResume.verb(['new', '--backend', 'agy', ...PICKED, '--', 'find it'], from('me'))
    resumeAll[0] = { ...resumeAll[0], alive: false }
    resumeRow.running = false
    expect(
      (await hResume.verb(['resume', 'me-session', '--', 'done via resume'], from('new-tab'))).exit
    ).toBe(0)
    await vi.waitFor(() => expect(resumeAll[0].alive).toBe(true))
    expect(hResume.turnEnded('new-tab', 'All done.')).toBe(false)
    await vi.waitFor(() => expect(hResume.lines).toHaveLength(1))
    expect(hResume.lines[0].line).toContain('done via resume')

    const debtAll = [
      session('butler', 'claude', { sessionId: 'cond-id', title: 'Alfred', cwd: BUTLER_FOLDER }),
      session('me', 'claude', { title: 'Lead' }),
      session('new-tab', 'codex', { title: 'Check docs' })
    ]
    const hDebt = harness(debtAll, {}, [], {
      scopes: { butler: 'global' },
      conductors: {
        'cond-id': {
          key: 'butler',
          name: 'Alfred',
          backend: 'claude',
          remote: false,
          overseer: true,
          tabId: 'butler',
          open: async () => 'butler'
        }
      },
      sidebar: sidebar([
        [
          WS,
          [
            row('me-session', { running: true }),
            row('new-tab-session', { backendId: 'codex', running: true })
          ]
        ]
      ])
    })
    await hDebt.verb(['new', '--backend', 'codex', ...PICKED, '--', 'find it'], from('me'))
    expect((await hDebt.verb(['send', 'new-tab-session', 'status?'], from('butler'))).exit).toBe(0)
    expect((await hDebt.verb(['send', 'me', 'progress'], from('new-tab'))).exit).toBe(0)
    expect(hDebt.turnEnded('new-tab', 'Answer for Alfred.', ownerSays('status?'))).toBe(true)
    await vi.waitFor(() => expect(hDebt.lines.filter((l) => l.tabId === 'butler')).toHaveLength(1))
    expect(hDebt.lines.filter((l) => l.tabId === 'butler')[0].line).toContain('Answer for Alfred.')

    let finishDirect!: () => void
    const directSend = new Promise<boolean>((resolve) => {
      finishDirect = () => resolve(true)
    })
    const slowAll = [
      session('butler', 'claude', { sessionId: 'cond-id', title: 'Alfred', cwd: BUTLER_FOLDER }),
      session('new-tab', 'agy', { title: 'Check docs' })
    ]
    const hSlow = harness(slowAll, {}, [], {
      scopes: { butler: 'global' },
      conductors: {
        'cond-id': {
          key: 'butler',
          name: 'Alfred',
          backend: 'agy',
          remote: false,
          overseer: true,
          tabId: 'butler',
          open: async () => 'butler'
        }
      },
      sidebar: sidebar([[WS, [row('new-tab-session', { backendId: 'agy', running: true })]]]),
      ready: (tab, _turnEnded, ms) => (tab === 'butler' && ms > 0 ? directSend : true)
    })
    await hSlow.verb(['new', '--workspace', WS, '--backend', 'agy', ...PICKED, '--', 'find it'], {
      tabId: 'butler',
      cwd: BUTLER_FOLDER
    })
    const sending = hSlow.verb(['send', 'cond-id', 'done'], from('new-tab'))
    await Promise.resolve()
    expect(hSlow.turnEnded('new-tab', 'All done.')).toBe(false)
    expect((await hSlow.verb(['send', 'new-tab-session', 'follow-up'], from('butler'))).exit).toBe(
      0
    )
    finishDirect()
    expect((await sending).exit).toBe(0)
    expect(hSlow.turnEnded('new-tab', 'Follow-up answer.', ownerSays('follow-up'))).toBe(true)
    const toButler = (): string[] =>
      hSlow.pressed.filter((p) => p.tabId === 'butler').map((p) => p.keys[0])
    await vi.waitFor(() => expect(toButler()).toHaveLength(2))
    expect(toButler()).toEqual([
      expect.stringContaining('done'),
      expect.stringContaining('Follow-up answer.')
    ])
  })

  it('edge cases of report tracking: a starter that ran /clear does not wake its old session, a late failed report does not hijack a later owner turn, a second failed send does not undo a first report or starterSpoke, and session answer does not count as a report', async () => {
    const clearedRow = row('me-session', { running: false })
    const clearAll = [
      session('me', 'claude', { sessionId: 'me-session', title: 'Lead' }),
      session('new-tab', 'agy', { title: 'Check docs' })
    ]
    const hClear = harness(clearAll, {}, [], {
      sidebar: sidebar([[WS, [clearedRow, row('me-cleared', { running: true })]]])
    })
    hClear.startedSessions.bound('me', 'me-session')
    await hClear.verb(['new', '--backend', 'agy', ...PICKED, '--', 'find it'], from('me'))
    hClear.startedSessions.bound('new-tab', 'new-tab-session')
    clearAll[0] = session('me', 'claude', { sessionId: 'me-cleared', title: 'Lead' })
    hClear.startedSessions.bound('me', 'me-cleared')
    expect((await hClear.verb(['send', 'me-cleared', 'done'], from('new-tab'))).exit).toBe(0)
    expect(hClear.turnEnded('new-tab', 'All done.')).toBe(false)
    expect(hClear.resumed).toEqual([])

    let failLate!: () => void
    const lateFail = new Promise<boolean>((resolve) => {
      failLate = () => resolve(false)
    })
    const lateAll = [
      session('me', 'agy', { title: 'Lead', status: 'working' }),
      session('new-tab', 'agy', { title: 'Check docs' })
    ]
    const hLate = harness(lateAll, {}, [], {
      sidebar: sidebar([[WS, [row('me-session', { backendId: 'agy', running: true })]]]),
      ready: (tab, _turnEnded, ms) => (tab !== 'me' ? true : ms === 0 ? false : lateFail)
    })
    await hLate.verb(['new', '--backend', 'agy', ...PICKED, '--', 'find it'], from('me'))
    expect((await hLate.verb(['send', 'me-session', 'done'], from('new-tab'))).text).toMatch(
      /Will deliver/
    )
    expect(hLate.turnEnded('new-tab', 'All done.')).toBe(false)
    hLate.ownerTookOver('new-tab')
    failLate()
    await vi.waitFor(() => expect(hLate.undelivered).toHaveLength(1))
    expect(hLate.turnEnded('new-tab', 'Private owner answer.')).toBe(false)
    expect(hLate.pressed).toEqual([])

    const unreachableAll = [
      session('me', 'claude', { title: 'Lead' }),
      session('new-tab', 'agy', { title: 'Check docs' })
    ]
    const unreachableList: string[] = []
    const hTwo = harness(unreachableAll, {}, [], {
      sidebar: sidebar([[WS, [row('me-session', { running: true })]]]),
      unreachable: unreachableList
    })
    await hTwo.verb(['new', '--backend', 'agy', ...PICKED, '--', 'find it'], from('me'))
    expect((await hTwo.verb(['send', 'me-session', 'first'], from('new-tab'))).exit).toBe(0)
    unreachableList.push('me')
    await expect(hTwo.verb(['send', 'me-session', 'second'], from('new-tab'))).rejects.toThrow()
    unreachableList.length = 0
    expect(hTwo.turnEnded('new-tab', 'All done.')).toBe(false)
    expect(hTwo.lines).toHaveLength(1)

    let failAfterSpoke!: () => void
    const spokeFail = new Promise<boolean>((resolve) => {
      failAfterSpoke = () => resolve(false)
    })
    let allowSpokeHandover = false
    const spokeAll = [
      session('me', 'agy', { title: 'Lead', status: 'working' }),
      session('new-tab', 'agy', { title: 'Check docs' })
    ]
    const hSpoke = harness(spokeAll, {}, [], {
      sidebar: sidebar([[WS, [row('me-session', { backendId: 'agy', running: true })]]]),
      ready: (tab, _turnEnded, ms) =>
        tab !== 'me' ? true : allowSpokeHandover ? true : ms === 0 ? false : spokeFail
    })
    await hSpoke.verb(['new', '--backend', 'agy', ...PICKED, '--', 'find it'], from('me'))
    hSpoke.ownerTookOver('new-tab')
    expect((await hSpoke.verb(['send', 'me-session', 'note'], from('new-tab'))).text).toMatch(
      /Will deliver/
    )
    hSpoke.messaged('new-tab', 'me-session')
    failAfterSpoke()
    await vi.waitFor(() => expect(hSpoke.undelivered).toHaveLength(1))
    allowSpokeHandover = true
    expect(hSpoke.turnEnded('new-tab', 'Reply to starter message.')).toBe(true)

    const ansAll = [
      session('me', 'claude', { title: 'Lead' }),
      session('new-tab', 'agy', { title: 'Check docs' })
    ]
    const hAns = harness(ansAll, {}, [], {
      sidebar: sidebar([[WS, [row('me-session', { running: true })]]]),
      waitingAsk: () => asksToRun('npm test'),
      answer: async (_tab, _reply, sayAsItsOwnMessage) => {
        await sayAsItsOwnMessage('use the other branch')
        return undefined
      }
    })
    await hAns.verb(['new', '--backend', 'agy', ...PICKED, '--', 'find it'], from('me'))
    expect(
      (await answersWhatItAsks(hAns, 'me-session', ['no, use the other branch'], 'new-tab')).exit
    ).toBe(0)
    expect(hAns.turnEnded('new-tab', 'Finished my task.')).toBe(true)
    await vi.waitFor(() => expect(hAns.lines).toHaveLength(2))
    expect(hAns.lines[1].line).toContain('Finished my task.')
  })

  it('a report a child sends to a closed starter that wakes before the child’s turn ends is not handed over a second time, across local and remote Claude, Codex and Antigravity starters', async () => {
    const starterKinds: Array<{ backend: BackendId; remote?: { host: string } }> = [
      { backend: 'claude' },
      { backend: 'claude', remote: { host: 'box' } },
      { backend: 'codex' },
      { backend: 'codex', remote: { host: 'box' } },
      { backend: 'agy' },
      { backend: 'agy', remote: { host: 'box' } }
    ]
    for (const kind of starterKinds) {
      const ws = kind.remote ? 'ssh://box/work/app' : WS
      const starterRow = row('me-session', {
        backendId: kind.backend,
        running: true,
        ...(kind.remote && { host: 'ssh' })
      })
      const all = [
        session('me', kind.backend, {
          title: 'Lead',
          cwd: ws,
          ...(kind.remote && { host: 'ssh', remote: kind.remote })
        }),
        session('new-tab', 'agy', { title: 'Check docs', cwd: ws })
      ]
      const h = harness(all, {}, [], {
        sidebar: sidebar([[ws, [starterRow]]]),
        ready: (tab) => {
          if (tab === 'me-session-tab') {
            all[0] = { ...all[0], tabId: 'me-session-tab', alive: true }
            starterRow.running = true
          }
          return true
        }
      })
      await h.verb(['new', '--backend', 'agy', ...PICKED, '--', 'find it'], {
        tabId: 'me',
        cwd: ws
      })
      all[0] = { ...all[0], alive: false }
      starterRow.running = false
      expect(
        (await h.verb(['send', 'me-session', 'done'], { tabId: 'new-tab', cwd: ws })).text
      ).toMatch(/Will deliver/)
      await vi.waitFor(() => expect(all[0].alive).toBe(true))
      expect(h.turnEnded('new-tab', 'All done.')).toBe(false)
      const delivered = (): string[] =>
        kind.backend === 'claude'
          ? h.lines.map((l) => l.line)
          : kind.backend === 'codex'
            ? h.queued.map((q) => q.text)
            : h.pressed.map((p) => p.keys[0])
      await vi.waitFor(() => expect(delivered()).toHaveLength(1))
      expect(delivered()[0]).toContain('done')
      expect(delivered()[0]).not.toContain('All done.')
    }
  })

  it('hands a child session’s starter only the last spoken segment of the turn, keeps failed-turn error reasons, single-paragraph turns and empty-turn fallback, and leaves non-starter consumers with the full turn reply', async () => {
    const childKinds: Array<{ backend: BackendId; remote?: { host: string } }> = [
      { backend: 'claude' },
      { backend: 'claude', remote: { host: 'box' } },
      { backend: 'codex' },
      { backend: 'codex', remote: { host: 'box' } },
      { backend: 'agy' },
      { backend: 'agy', remote: { host: 'box' } }
    ]
    for (const kind of childKinds) {
      const ws = kind.remote ? 'ssh://box/work/app' : WS
      const all = [
        session('me', 'claude', { title: 'Lead', cwd: WS }),
        session('new-tab', kind.backend, {
          title: 'Check docs',
          cwd: ws,
          ...(kind.remote && { host: 'ssh', remote: kind.remote })
        })
      ]
      const h = harness(all, {}, [], {
        sidebar: sidebar([[WS, [row('me-session', { running: true })]]])
      })
      await h.verb(['new', '--backend', kind.backend, ...PICKED, '--', 'find it'], from('me'))
      expect(
        h.turnEnded(
          'new-tab',
          'Reading files...\n\nRunning tests...\n\nAll done.\n\nDetails.',
          undefined,
          {
            lastReply: 'All done.\n\nDetails.'
          }
        )
      ).toBe(true)
      await vi.waitFor(() => expect(h.lines).toHaveLength(1))
      expect(h.lines[0].line).toContain('All done.\\n\\nDetails.')
      expect(h.lines[0].line).not.toContain('Reading files...')
      expect(h.lines[0].line).not.toContain('Running tests...')
    }

    const closedStarterRow = row('me-session', { running: true })
    const closedAll = [
      session('me', 'claude', { title: 'Lead' }),
      session('new-tab', 'claude', { title: 'Check docs' })
    ]
    const hClosed = harness(closedAll, {}, [], {
      sidebar: sidebar([[WS, [closedStarterRow]]])
    })
    await hClosed.verb(['new', ...PICKED, '--', 'find it'], from('me'))
    closedAll[0] = { ...closedAll[0], alive: false }
    closedStarterRow.running = false
    expect(
      hClosed.turnEnded('new-tab', 'Working on it...\n\nFinal answer.', undefined, {
        lastReply: 'Final answer.'
      })
    ).toBe(true)
    await vi.waitFor(() => expect(hClosed.lines).toHaveLength(1))
    expect(hClosed.lines[0].line).toContain('Final answer.')
    expect(hClosed.lines[0].line).not.toContain('Working on it...')

    const all = [
      session('me', 'claude', { title: 'Lead' }),
      session('new-tab', 'claude', { title: 'Check docs' })
    ]
    const h = harness(all, {}, [], {
      sidebar: sidebar([[WS, [row('me-session', { running: true })]]])
    })
    await h.verb(['new', ...PICKED, '--', 'find it'], from('me'))
    expect(
      h.turnEnded('new-tab', 'Single paragraph.', undefined, { lastReply: 'Single paragraph.' })
    ).toBe(true)
    expect(h.turnEnded('new-tab', 'Step 1.\n\nStep 2.', undefined, { lastReply: 'Step 2.' })).toBe(
      true
    )
    expect(h.turnEnded('new-tab', '', undefined, { lastReply: '' })).toBe(true)
    expect(
      h.turnEnded('new-tab', 'Checking logs...\n\nHalfway there.', undefined, {
        cutShort: 'failed',
        error: 'Error 500: internal',
        lastReply: 'Halfway there.'
      })
    ).toBe(true)
    expect(
      h.turnEnded('new-tab', 'Checking logs...\n\nAPI Error: 429', undefined, {
        cutShort: 'failed',
        error: 'API Error: 429',
        lastReply: 'API Error: 429'
      })
    ).toBe(true)
    expect(
      h.turnEnded('new-tab', '', undefined, {
        cutShort: 'failed',
        error: 'Error 503',
        lastReply: ''
      })
    ).toBe(true)
    await vi.waitFor(() => expect(h.lines).toHaveLength(6))
    expect(h.lines[0].line).toContain('Single paragraph.')
    expect(h.lines[1].line).toContain('Step 2.')
    expect(h.lines[1].line).not.toContain('Step 1.')
    expect(h.lines[2].line).toContain('(It ended its turn without a reply.)')
    expect(h.lines[3].line).toContain('Halfway there.\\n\\nTurn failed: Error 500: internal')
    expect(h.lines[3].line).not.toContain('Checking logs...')
    expect(h.lines[4].line).toContain('Turn failed: API Error: 429')
    expect(h.lines[4].line).not.toContain('Checking logs...')
    expect(h.lines[5].line).toContain('Turn failed: Error 503')

    const butlerAll = [
      session('butler', 'claude', { sessionId: 'cond-id', title: 'Alfred', cwd: BUTLER_FOLDER }),
      session('other', 'claude', { title: 'Unrelated' }),
      session('new-tab', 'claude', { title: 'Helper', cwd: BUTLER_FOLDER })
    ]
    const hButler = harness(butlerAll, {}, [], {
      scopes: { butler: 'global' },
      conductors: {
        'cond-id': {
          key: 'butler',
          name: 'Alfred',
          backend: 'claude',
          remote: false,
          overseer: true,
          tabId: 'butler',
          open: async () => 'butler'
        }
      },
      sidebar: sidebar([[WS, [row('other-session', { running: true })]]])
    })
    await hButler.startHelper(butlerAll[0], {
      prompt: 'Check status',
      name: 'Helper',
      ownerWords: 'Check status',
      backend: 'claude'
    })
    expect(
      hButler.turnEnded('new-tab', 'Looking...\n\nHelper done.', undefined, {
        lastReply: 'Helper done.'
      })
    ).toBe(true)
    expect((await hButler.verb(['send', 'other-session', 'update?'], from('butler'))).exit).toBe(0)
    expect(
      hButler.turnEnded('other', 'Checking...\n\nFull unrelated reply.', ownerSays('update?'), {
        lastReply: 'Full unrelated reply.'
      })
    ).toBe(true)
    await vi.waitFor(() =>
      expect(hButler.lines.filter((l) => l.tabId === 'butler')).toHaveLength(2)
    )
    const toButler = hButler.lines.filter((l) => l.tabId === 'butler').map((l) => l.line)
    expect(toButler[0]).toContain('Helper done.')
    expect(toButler[0]).not.toContain('Looking...')
    expect(toButler[1]).toContain('Checking...\\n\\nFull unrelated reply.')
  })

  it('reporting to an open starter marks the child as having reported whether sent via koloft session send or SendMessage, while sending to another session or failing validation does not', async () => {
    const all = [
      session('me', 'claude', { title: 'Lead' }),
      session('other', 'codex', { title: 'Other' }),
      session('new-tab', 'claude', { title: 'Check docs' })
    ]
    const h = harness(all, {}, [], {
      sidebar: sidebar([
        [
          WS,
          [
            row('me-session', { running: true }),
            row('other-session', { backendId: 'codex', running: true })
          ]
        ]
      ])
    })
    await h.verb(['new', ...PICKED, '--', 'find it'], from('me'))

    expect((await h.verb(['send', 'other-session', 'hi'], from('new-tab'))).exit).toBe(0)
    expect((await h.verb(['send', 'me-session'], from('new-tab'))).exit).not.toBe(0)
    h.sentItself('other', 'new-tab-session')
    expect(h.reportedToStarter).toEqual([])

    expect((await h.verb(['send', 'me-session', 'result'], from('new-tab'))).exit).toBe(0)
    expect(h.reportedToStarter).toEqual(['new-tab'])

    h.reportedToStarter.length = 0
    h.sentItself('me', 'new-tab-session')
    expect(h.reportedToStarter).toEqual(['new-tab'])

    const codexChild = [
      session('me', 'claude', { title: 'Lead' }),
      session('new-tab', 'codex', { title: 'Check docs' })
    ]
    const h2 = harness(codexChild, {}, [], {
      sidebar: sidebar([[WS, [row('me-session', { running: true })]]])
    })
    await h2.verb(['new', '--backend', 'codex', ...PICKED, '--', 'find it'], from('me'))
    expect((await h2.verb(['send', 'me', 'by-tab'], from('new-tab'))).exit).toBe(0)
    expect(h2.reportedToStarter).toEqual(['new-tab'])
  })

  it('a child that ends its first turn without reporting has its reply handed by Koloft to the Codex or Claude session that started it, so a parent never waits on a child that forgot; a turn the owner starts in it later is not handed on, and a child that reported itself is not repeated', async () => {
    const h = harness(
      [
        session('me', 'codex', { nativeSessionId: CODEX_THREAD, title: 'Lead' }),
        session('cc', 'claude', { title: 'Planner' }),
        session('new-tab', 'codex', { nativeSessionId: OTHER_THREAD, title: 'Check docs' })
      ],
      {},
      [],
      {
        sidebar: sidebar([
          [
            WS,
            [
              row('me-session', { backendId: 'codex', running: true }),
              row('cc-session', { running: true })
            ]
          ]
        ])
      }
    )
    const handed = `(From the session "Check docs", id ${OTHER_THREAD}:) Found it.`

    await h.verb(['new', ...PICKED, '--', 'find it'], from('me'))
    h.turnEnded('new-tab', 'Found it.')
    h.ownerTookOver('new-tab')
    h.turnEnded('new-tab', 'A later turn.')
    await vi.waitFor(() => expect(h.queued.map((q) => [q.tabId, q.text])).toEqual([['me', handed]]))

    await h.verb(['new', ...PICKED, '--', 'find it'], from('cc'))
    h.turnEnded('new-tab', 'Found it.')
    await vi.waitFor(() =>
      expect(h.lines).toEqual([
        { tabId: 'cc', line: crossSessionLine('prompting', handed, 'koloft-session-1') }
      ])
    )

    await h.verb(['new', ...PICKED, '--', 'find it'], from('me'))
    h.startedSessions.bound('new-tab', 'new-tab-session')
    await h.verb(['send', 'me-session', 'Found it myself.'], from('new-tab'))
    h.turnEnded('new-tab', 'Found it myself, again.')
    await vi.waitFor(() => expect(h.queued).toHaveLength(2))
    expect(h.queued[1].text).toContain('Found it myself.')
    expect(h.lines).toHaveLength(1)
  })

  const aChildReportedItselfToItsRunningStarter = async (
    starter: 'session' | 'butler' | 'butler that ran /clear since' = 'session'
  ): Promise<{
    h: ReturnType<typeof harness>
    starterCloses: () => void
    butlerOpensAgainInANewTab: () => void
    child: SessionInfo
  }> => {
    const starterRow = row('me-session', { running: true })
    const all = [
      session('me', 'claude', { title: 'Lead' }),
      session('new-tab', 'claude', { title: 'Check docs' })
    ]
    const butler: Target = {
      key: 'butler',
      name: 'Alfred',
      backend: 'claude',
      remote: false,
      tabId: 'me',
      overseer: true,
      open: async () => {
        h.resumed.push('me-session')
        return 'me-session-tab'
      }
    }
    const scopes: Record<string, string> = { me: 'global' }
    const h = harness(all, {}, [], {
      ...(starter !== 'session' && {
        scopes,
        conductors: { 'me-session': butler, 'me-session-after-clear': butler }
      }),
      waitingAsk: () => asksToRun('npm test'),
      sidebar: sidebar([[WS, [starterRow, row('new-tab-session', { running: true })]]]),
      ready: (tab) => {
        if (
          starter === 'session' &&
          tab === 'me-session-tab' &&
          !all.some((s) => s.tabId === tab)
        ) {
          all.push(session('me-session-tab', 'claude', { sessionId: 'me-session', title: 'Lead' }))
          starterRow.running = true
        }
        return true
      }
    })
    await h.verb(['new', ...PICKED, '--workspace', WS, '--', 'find it'], from('me'))
    if (starter === 'butler that ran /clear since') {
      h.startedSessions.bound('new-tab', 'new-tab-session')
      h.startedSessions.bound('me', 'me-session')
      h.startedSessions.bound('me', 'me-session-after-clear')
      all[0].sessionId = 'me-session-after-clear'
    }
    h.sentItself('me', 'new-tab-session')
    return {
      h,
      child: all[1],
      starterCloses: () => {
        all.splice(
          all.findIndex((s) => s.tabId === 'me'),
          1
        )
        starterRow.running = false
        butler.tabId = undefined
        h.closeTab('me')
      },
      butlerOpensAgainInANewTab: () => {
        delete scopes.me
        scopes['me-new-tab'] = 'global'
        butler.tabId = 'me-new-tab'
      }
    }
  }

  it.each(['session', 'butler', 'butler that ran /clear since'] as const)(
    'a child that reported to its starter, a %s, with its own tool is not handed over a second time when its first turn ends while the starter is open, whether the starter took the report yet or is still busy, or after the starter, having taken every report it sent, was closed, nor is the starter started again for it; a starter closed before taking the report, or before taking the last of several, is still handed the reply, started again for it; a turn whose result the butler has counts as taken, so Koloft has no reason to send that child to the owner; a turn that then failed is still told to the starter, whatever the child reported during it',
    async (starter) => {
      const reported = (): ReturnType<typeof aChildReportedItselfToItsRunningStarter> =>
        aChildReportedItselfToItsRunningStarter(starter)
      const stillBusy = await reported()
      const took = await reported()
      const tookThenClosed = await reported()
      const tookBothOfTwoThenClosed = await reported()
      const closedBeforeTaking = await reported()
      const tookOnlyTheFirstOfTwoThenClosed = await reported()
      const tookThenFailed = await reported()
      for (const { h } of [
        took,
        tookThenFailed,
        tookThenClosed,
        tookBothOfTwoThenClosed,
        tookOnlyTheFirstOfTwoThenClosed
      ])
        h.messaged('me', 'new-tab-session')
      for (const two of [tookBothOfTwoThenClosed, tookOnlyTheFirstOfTwoThenClosed])
        two.h.sentItself('me', 'new-tab-session')
      tookBothOfTwoThenClosed.h.messaged('me', 'new-tab-session')
      for (const c of [
        tookThenClosed,
        tookBothOfTwoThenClosed,
        closedBeforeTaking,
        tookOnlyTheFirstOfTwoThenClosed
      ])
        c.starterCloses()

      const hasItAlready = { stillBusy, took, tookThenClosed, tookBothOfTwoThenClosed }
      const turnTaken = Object.values(hasItAlready).map(({ h }) =>
        h.turnEnded('new-tab', 'Found it, as I told you.')
      )
      for (const lost of [closedBeforeTaking, tookOnlyTheFirstOfTwoThenClosed]) {
        expect(lost.h.turnEnded('new-tab', 'Found it.')).toBe(true)
        await vi.waitFor(() => expect(lost.h.lines).toHaveLength(1))
        expect(lost.h.resumed).toEqual(['me-session'])
        expect(lost.h.lines[0].tabId).toBe('me-session-tab')
        expect(lost.h.lines[0].line).toContain('Found it.')
      }
      const failure = { cutShort: 'failed', error: 'API Error: 500' } as const
      expect(tookThenFailed.h.turnEnded('new-tab', '', [], failure)).toBe(true)
      await vi.waitFor(() =>
        expect(tookThenFailed.h.lines).toEqual([
          { tabId: 'me', line: expect.stringContaining('Turn failed: API Error: 500') }
        ])
      )
      expect(
        Object.entries(hasItAlready).map(([when, { h }], i) => ({
          when,
          turnTaken: turnTaken[i],
          resumed: h.resumed,
          lines: h.lines
        }))
      ).toEqual(
        Object.keys(hasItAlready).map((when) => ({
          when,
          turnTaken: starter !== 'session',
          resumed: [],
          lines: []
        }))
      )
    }
  )

  it.each(['butler', 'butler that ran /clear since'] as const)(
    'a child that reported to the %s, whose tab was then closed and which was opened again in a new tab before the child’s turn ended, has its reply handed to the new tab when the butler had not taken the report, and not when it had',
    async (starter) => {
      const taken = await aChildReportedItselfToItsRunningStarter(starter)
      const neverTaken = await aChildReportedItselfToItsRunningStarter(starter)
      taken.h.messaged('me', 'new-tab-session')
      for (const c of [taken, neverTaken]) {
        c.starterCloses()
        c.butlerOpensAgainInANewTab()
        expect(c.h.turnEnded('new-tab', 'Found it.')).toBe(true)
      }
      await vi.waitFor(() =>
        expect(neverTaken.h.lines).toEqual([
          { tabId: 'me-new-tab', line: expect.stringContaining('Found it.') }
        ])
      )
      expect(taken.h.lines).toEqual([])
      expect([...taken.h.resumed, ...neverTaken.h.resumed]).toEqual([])
    }
  )

  it('what a starter took counts only for the child’s turn it took it in: once a starter whose first report from the child stayed untaken till that turn ended owes the child a reply again and then is closed, a take of the first that reaches Koloft after that turn ended still has Koloft hand the second turn’s reply over, starting the starter again, while a starter that took the second report, whether its take reached Koloft after the report or before it while the child’s turn ran, is not started again, the untaken first not counted against it', async () => {
    const secondTurnEndsAfterTheStarterClosed = async (
      inTheSecondTurn: (h: ReturnType<typeof harness>) => void,
      firstTakenLate = false
    ): Promise<ReturnType<typeof harness>> => {
      const { h, starterCloses, child } = await aChildReportedItselfToItsRunningStarter()
      expect(h.turnEnded('new-tab', 'First result.')).toBe(false)
      if (firstTakenLate) h.messaged('me', 'new-tab-session')
      h.sentItself('new-tab', 'me-session')
      h.messaged('new-tab', 'me-session')
      child.status = 'working'
      expect((await answersWhatItAsks(h, 'new-tab-session', ['yes'], 'me')).exit).toBe(0)
      inTheSecondTurn(h)
      starterCloses()
      return h
    }
    const lateTakeOfTheFirst = await secondTurnEndsAfterTheStarterClosed(
      (h) => h.sentItself('me', 'new-tab-session'),
      true
    )
    const tookTheSecond = await secondTurnEndsAfterTheStarterClosed((h) => {
      h.sentItself('me', 'new-tab-session')
      h.messaged('me', 'new-tab-session')
    })
    const tookTheSecondBeforeItsSentLine = await secondTurnEndsAfterTheStarterClosed((h) => {
      h.messaged('me', 'new-tab-session')
      h.sentItself('me', 'new-tab-session')
    })

    const handedOver = [tookTheSecond, tookTheSecondBeforeItsSentLine].map((h) =>
      h.turnEnded('new-tab', 'Second result, as I told you.')
    )
    expect(lateTakeOfTheFirst.turnEnded('new-tab', 'Second result.')).toBe(true)
    await vi.waitFor(() => expect(lateTakeOfTheFirst.lines).toHaveLength(1))
    expect(lateTakeOfTheFirst.resumed).toEqual(['me-session'])
    expect(lateTakeOfTheFirst.lines[0].tabId).toBe('me-session-tab')
    expect(lateTakeOfTheFirst.lines[0].line).toContain('Second result.')
    expect(
      [tookTheSecond, tookTheSecondBeforeItsSentLine].map((h, i) => ({
        handedOver: handedOver[i],
        resumed: h.resumed,
        lines: h.lines
      }))
    ).toEqual([
      { handedOver: false, resumed: [], lines: [] },
      { handedOver: false, resumed: [], lines: [] }
    ])
  })

  it('a child that reported to one of its two starters while its reply is owed to the other is still handed over to the one it is owed to', async () => {
    const all = [
      session('other', 'claude', { title: 'Reviewer' }),
      session('me', 'claude', { title: 'Lead' }),
      session('new-tab', 'claude', { title: 'Check docs' })
    ]
    const h = harness(all, {}, [], {
      sidebar: sidebar([
        [WS, [row('other-session', { running: true }), row('me-session', { running: true })]]
      ])
    })
    await h.verb(['new', ...PICKED, '--', 'find it'], from('me'))
    h.startedSessions.bound('new-tab', 'new-tab-session')
    h.startedSessions.started('new-tab', 'other-session')
    h.sentItself('other', 'new-tab-session')
    h.messaged('other', 'new-tab-session')
    expect(h.reportedToStarter).toEqual(['new-tab'])
    expect(h.turnEnded('new-tab', 'Found it.')).toBe(true)
    await vi.waitFor(() => expect(h.lines).toHaveLength(1))
    expect(h.lines[0].tabId).toBe('me')
    expect(h.lines[0].line).toContain('Found it.')
  })

  it('reaches a Codex session open in another workspace, so a child started there can report back', async () => {
    const { verb, queued } = harness([
      session('me', 'codex', { nativeSessionId: CODEX_THREAD }),
      session('kid', 'codex', { nativeSessionId: OTHER_THREAD, cwd: OTHER_WS })
    ])
    expect((await verb(['send', CODEX_THREAD, 'done'], from('kid'))).exit).toBe(0)
    expect(queued.map((q) => [q.tabId, q.text])).toEqual([
      ['me', expect.stringMatching(/^\(From the session .*\) done$/)]
    ])
  })

  it('refuses a session that is not open anywhere, and a missing message', async () => {
    const { verb, queued } = harness(sessions())
    expect((await verb(['send', 'nobody', 'hi'], from('me'))).exit).not.toBe(0)
    expect(await verb(['send', OTHER_THREAD], from('me'))).toMatchObject({ exit: EXIT_USAGE })
    expect(queued).toEqual([])
  })
})

describe('koloft session close', () => {
  it('closes the calling session, Claude or Codex, when nothing would be lost', async () => {
    const { verb, closed } = harness([
      session('me', 'claude'),
      session('cx', 'codex', { nativeSessionId: CODEX_THREAD })
    ])
    expect((await verb(['close'], from('me'))).exit).toBe(0)
    expect((await verb(['close'], from('cx'))).exit).toBe(0)
    expect(closed).toEqual(['me-session', 'cx-session'])
  })

  it('a session that closes itself, with no name or by its own, is answered at once that it closes now, since it is gone before the close ends', async () => {
    for (const itself of [[], ['me title'], ['me-session']]) {
      const { verb, closeFails } = harness([session('me', 'claude')], {}, [], {
        sidebar: sidebar([[WS, [row('me-session', { running: true })]]]),
        whyItWasNotClosed: () => new Promise(() => {})
      })
      const reply = await verb(['close', ...itself], from('me'))
      expect(reply.exit).toBe(0)
      expect(reply.text).toContain('Closing this session now')
      expect(closeFails).toHaveLength(1)
    }
  })

  const KID = { sessionId: 'kid-id', title: 'Fix docs' }
  const leadStartedKid = (
    backend: BackendId,
    conducting: Conducting = {},
    cold: ClosableSession[] = [],
    askersRun: Partial<SessionInfo> = {}
  ): ReturnType<typeof harness> & {
    leadStartsOverAs: (sessionId: string) => void
    leadRestartsIn: (tabId: string) => void
  } => {
    const open = [
      session('lead', backend, { title: 'Lead', ...askersRun }),
      session('kid', backend, KID),
      session('other', backend, askersRun)
    ]
    const rows = [
      row('lead-session', { backendId: backend, title: 'Lead', running: true }),
      row(KID.sessionId, { backendId: backend, title: KID.title, running: true })
    ]
    const h = harness(open, {}, [], { sidebar: sidebar([[WS, rows]]), ...conducting }, cold)
    h.startedSessions.bound('lead', 'lead-session')
    h.startedSessions.started('kid', 'lead-session')
    h.startedSessions.bound('kid', KID.sessionId)
    return {
      ...h,
      leadStartsOverAs: (sessionId) => {
        open[0] = { ...open[0], sessionId }
        rows[0] = { ...rows[0], id: sessionId }
        h.startedSessions.bound('lead', sessionId)
      },
      leadRestartsIn: (tabId) => {
        open[0] = { ...open[0], tabId }
        h.moveTab('lead', tabId)
      }
    }
  }
  const messagesTo = (h: ReturnType<typeof harness>, tabId: string): string[] => [
    ...h.lines.flatMap((l) => (l.tabId === tabId ? [l.line] : [])),
    ...h.queued.flatMap((q) => (q.tabId === tabId ? [q.text] : [])),
    ...h.pressed.flatMap((p) => (p.tabId === tabId ? [p.keys.join('')] : []))
  ]
  const A_MESSAGE_WOULD_HAVE_COME_WITHIN_MS = 60_000
  const onAFakeClock = async (test: () => Promise<void>): Promise<void> => {
    vi.useFakeTimers()
    try {
      await test()
    } finally {
      vi.useRealTimers()
    }
  }

  it.each(SESSION_BACKENDS)(
    'closing another session, %s on this Mac or on a machine, is answered only once that close has ended: closed, or the reason it is not, as an error',
    (backend) =>
      onAFakeClock(async () => {
        for (const host of ['local', 'ssh'] as const)
          for (const why of [undefined, 'Fix docs is still running on the machine.']) {
            let end!: (why?: string) => void
            const h = harness(
              [session('me', 'claude'), session('kid', backend, { ...KID, host })],
              {},
              [],
              {
                sidebar: sidebar([
                  [WS, [row(KID.sessionId, { backendId: backend, title: KID.title, host })]]
                ]),
                whyItWasNotClosed: () => new Promise((ended) => (end = ended))
              }
            )
            const answered = vi.fn()
            const reply = h.verb(['close', 'Fix docs'], from('me'))
            void reply.then(answered)
            await vi.advanceTimersByTimeAsync(A_CLOSE_IS_ANSWERED_WITHIN_MS / 2)
            expect(answered).not.toHaveBeenCalled()

            end(why)
            const { exit, text } = await reply
            expect(text).toContain(why ?? 'Closed "Fix docs"')
            if (why) expect(exit).not.toBe(0)
            else expect(exit).toBe(0)
            expect(h.closed).toEqual(why ? [] : ['kid-id'])
          }
      })
  )

  it.each(SESSION_BACKENDS)(
    'a refused close is told once: a %s session that asked for it reads it in its answer and gets no message, though it started the closed one; when another session asked, the starter gets it as a message from Koloft',
    (backend) =>
      onAFakeClock(async () => {
        const why = 'Koloft ended Fix docs but did not close it: its worktree stayed.'
        const h = leadStartedKid(backend, { whyItWasNotClosed: () => why })
        const asked = await h.verb(['close', 'Fix docs'], from('lead'))
        expect(asked.exit).not.toBe(0)
        expect(asked.text).toContain(why)
        await vi.advanceTimersByTimeAsync(A_MESSAGE_WOULD_HAVE_COME_WITHIN_MS)
        expect(messagesTo(h, 'lead')).toEqual([])

        expect((await h.verb(['close', 'Fix docs'], from('other'))).text).toContain(why)
        await vi.advanceTimersByTimeAsync(A_MESSAGE_WOULD_HAVE_COME_WITHIN_MS)
        expect(messagesTo(h, 'lead').join('')).toContain(`(From Koloft:) ${why}`)
        expect(messagesTo(h, 'other')).toEqual([])
      })
  )

  it.each(SESSION_BACKENDS)(
    'a close that takes too long is answered to the %s session that asked, well before its koloft command gives up, that it is not closed yet and a message follows; how it ended, closed or not, then reaches it once, as a message from Koloft',
    (backend) =>
      onAFakeClock(async () => {
        const refusal = 'Koloft could not finish closing Fix docs.'
        for (const why of [undefined, refusal]) {
          let end!: (why?: string) => void
          const h = leadStartedKid(backend, {
            removalsNeverEnd: true,
            whyItWasNotClosed: () => new Promise((ended) => (end = ended))
          })
          const answered = vi.fn()
          const reply = h.verb(['close', 'Fix docs'], from('lead'))
          void reply.then(answered)
          await vi.advanceTimersByTimeAsync(A_CLOSE_IS_ANSWERED_WITHIN_MS)
          expect(answered).toHaveBeenCalled()
          const { exit, text } = await reply
          expect(exit).not.toBe(0)
          expect(text).toContain('"Fix docs" is not closed yet')
          expect(text).toContain('Koloft sends you a message')
          expect(messagesTo(h, 'lead')).toEqual([])

          end(why)
          await vi.advanceTimersByTimeAsync(A_MESSAGE_WOULD_HAVE_COME_WITHIN_MS)
          const told = messagesTo(h, 'lead').join('')
          expect(told.split('(From Koloft:)')).toHaveLength(2)
          expect(told).toMatch(why ?? /Closed \\?"Fix docs/)
        }
      })
  )

  const askedAndToldItIsNotClosedYet = async (
    h: ReturnType<typeof harness>,
    ref: string,
    asking: string
  ): Promise<void> => {
    const reply = h.verb(['close', ref], from(asking))
    await vi.advanceTimersByTimeAsync(A_CLOSE_IS_ANSWERED_WITHIN_MS)
    expect((await reply).exit).not.toBe(0)
    expect((await reply).text).toContain('is not closed yet')
  }

  it('how a close that took too long ended reaches the session that asked once, in its new tab, when it was restarted in the meantime, also when it had started over with /clear before that', () =>
    onAFakeClock(async () => {
      for (const startsOverFirst of [false, true])
        for (const why of [undefined, 'Koloft could not finish closing Fix docs.']) {
          let end!: (why?: string) => void
          const h = leadStartedKid('claude', {
            whyItWasNotClosed: () => new Promise((ended) => (end = ended))
          })
          await askedAndToldItIsNotClosedYet(h, 'Fix docs', 'lead')
          if (startsOverFirst) h.leadStartsOverAs('lead-cleared')
          h.leadRestartsIn('lead-again')
          end(why)
          await vi.advanceTimersByTimeAsync(A_MESSAGE_WOULD_HAVE_COME_WITHIN_MS)
          expect(messagesTo(h, 'lead')).toEqual([])
          expect(messagesTo(h, 'lead-again')).toEqual([expect.stringContaining(why ?? 'Fix docs')])
        }
    }))

  it('the session that asked counts as having a message on its way from the answer that the close goes on until it is told how it ended, so it is neither nudged nor closed as done', () =>
    onAFakeClock(async () => {
      let end!: () => void
      const h = leadStartedKid('claude', {
        whyItWasNotClosed: () => new Promise((ended) => (end = ended))
      })
      await askedAndToldItIsNotClosedYet(h, 'Fix docs', 'lead')
      await vi.advanceTimersByTimeAsync(A_MESSAGE_WOULD_HAVE_COME_WITHIN_MS)
      expect(h.aMessageIsOnItsWay('lead')).toBe(true)
      expect(h.aMessageIsOnItsWay('other')).toBe(false)
      end()
      await vi.advanceTimersByTimeAsync(A_MESSAGE_WOULD_HAVE_COME_WITHIN_MS)
      expect(messagesTo(h, 'lead')).toHaveLength(1)
      expect(h.aMessageIsOnItsWay('lead')).toBe(false)
    }))

  it('a message still on its way to the session that asked for a close goes on counting once that session is restarted in a new tab', () =>
    onAFakeClock(async () => {
      let end!: () => void
      const h = leadStartedKid('claude', {
        whyItWasNotClosed: () => new Promise((ended) => (end = ended))
      })
      await askedAndToldItIsNotClosedYet(h, 'Fix docs', 'lead')
      h.leadRestartsIn('lead-again')
      expect(h.aMessageIsOnItsWay('lead-again')).toBe(true)
      end()
      await vi.advanceTimersByTimeAsync(A_MESSAGE_WOULD_HAVE_COME_WITHIN_MS)
      expect(h.aMessageIsOnItsWay('lead-again')).toBe(false)
    }))

  it('when the answer can no longer reach the session that asked, on this Mac or on another machine, a refusal goes to it as a message from Koloft, once, whether or not it started the closed one, and a close that went well sends nothing', () =>
    onAFakeClock(async () => {
      const why = 'Koloft could not finish closing Fix docs.'
      const onAMachine = { host: 'ssh', remote: { host: 'box' } } as const
      for (const askersRun of [{}, onAMachine])
        for (const asking of ['lead', 'other'])
          for (const refusal of [why, undefined]) {
            const h = leadStartedKid(
              'claude',
              { whyItWasNotClosed: () => refusal, noAnswerReachesTheAsker: true },
              [],
              askersRun
            )
            await h.verb(['close', 'Fix docs'], from(asking))
            await vi.advanceTimersByTimeAsync(A_MESSAGE_WOULD_HAVE_COME_WITHIN_MS)
            expect(messagesTo(h, asking)).toEqual(
              refusal ? [expect.stringMatching(/\(From Koloft:\).*Koloft could not finish/)] : []
            )
          }
    }))

  const endedStartedByKid = (id: string, title: string): ClosableSession => ({
    sessionId: id,
    backendId: 'codex',
    title,
    treeRoot: `${WS}/.claude/worktrees/${id}`
  })
  const kidStartedTwoThatEnded = (conducting: Conducting): ReturnType<typeof leadStartedKid> => {
    const h = leadStartedKid('claude', conducting, [
      endedStartedByKid('links-id', 'Its links'),
      endedStartedByKid('tests-id', 'Its tests')
    ])
    for (const id of ['links-id', 'tests-id']) {
      h.startedSessions.started(`${id}-tab`, KID.sessionId)
      h.startedSessions.bound(`${id}-tab`, id)
    }
    return h
  }

  it('closing another session closes the ended ones it started after it and names them as closed; when one of those cannot be closed the answer is still a success, naming the closed ones, that one and why', async () => {
    const why = 'Koloft could not finish closing Its tests.'
    for (const refused of [undefined, 'tests-id']) {
      const h = kidStartedTwoThatEnded({
        whyItWasNotClosed: ({ sessionId }) => (sessionId === refused ? why : undefined)
      })
      const { exit, text } = await h.verb(['close', 'Fix docs'], from('lead'))
      expect(exit).toBe(0)
      expect(text).toContain('Closed "Fix docs"')
      if (refused) {
        expect(text).toContain('Also closed the ended sessions it started: "Its links".')
        expect(text).toMatch(/Did not close[^\n]*"Its tests"/)
        expect(text).toContain(why)
        expect(h.closed).toEqual(['kid-id', 'links-id'])
      } else {
        expect(text).toContain(
          'Also closed the ended sessions it started: "Its links", "Its tests".'
        )
        expect(text).not.toContain('Did not close')
        expect(h.closed).toEqual(['kid-id', 'links-id', 'tests-id'])
      }
    }
  })

  it('a session that could not be closed keeps the ended ones it started: Koloft does not try to close them', async () => {
    const tried: string[] = []
    const h = kidStartedTwoThatEnded({
      whyItWasNotClosed: ({ sessionId }) => {
        tried.push(sessionId)
        return 'Koloft could not end Fix docs, so it did not close it.'
      }
    })
    expect((await h.verb(['close', 'Fix docs'], from('lead'))).exit).not.toBe(0)
    expect(tried).toEqual(['kid-id'])
    expect(h.closed).toEqual([])
  })

  it('when the asked-for session is closed in time and only the ended ones it started take too long, the answer is a success that names it as closed and them as still closing, and how that ended reaches the session that asked once, as a message from Koloft', () =>
    onAFakeClock(async () => {
      const refusal = 'Koloft could not finish closing Its links.'
      for (const why of [undefined, refusal]) {
        let end!: (why?: string) => void
        const h = kidStartedTwoThatEnded({
          whyItWasNotClosed: ({ sessionId }) =>
            sessionId === 'links-id' ? new Promise((ended) => (end = ended)) : undefined
        })
        const reply = h.verb(['close', 'Fix docs'], from('lead'))
        await vi.advanceTimersByTimeAsync(A_CLOSE_IS_ANSWERED_WITHIN_MS)
        const { exit, text } = await reply
        expect(exit).toBe(0)
        expect(text).toContain('Closed "Fix docs"')
        expect(text).toMatch(/still closing[^\n]*"Its links", "Its tests"/)
        expect(text).toContain('Koloft sends you a message')
        expect(h.closed).toEqual(['kid-id'])
        expect(messagesTo(h, 'lead')).toEqual([])

        end(why)
        await vi.advanceTimersByTimeAsync(A_MESSAGE_WOULD_HAVE_COME_WITHIN_MS)
        const told = messagesTo(h, 'lead')
        expect(told).toHaveLength(1)
        expect(told[0]).toContain('(From Koloft:)')
        expect(told[0]).toMatch(why ?? /Also closed[^\n]*Its links[^\n]*Its tests/)
      }
    }))

  it('when a session that closed itself could not be closed, the open session that started it is told, as from Koloft; a closed starter is not started again for it', async () => {
    const h = harness(
      [
        session('me', 'claude', { title: 'Lead' }),
        session('kid', 'claude', { sessionId: 'kid-id', title: 'Fix docs' }),
        session('orphan', 'claude', { sessionId: 'orphan-id', title: 'Left alone' })
      ],
      {},
      [],
      {
        sidebar: sidebar([
          [WS, [row('planner-id', { title: 'Planner' }), row('me-session', { running: true })]]
        ])
      }
    )
    h.startedSessions.started('kid', 'me-session')
    h.startedSessions.bound('kid', 'kid-id')
    h.startedSessions.started('orphan', 'planner-id')
    h.startedSessions.bound('orphan', 'orphan-id')

    await h.verb(['close'], from('kid'))
    await h.verb(['close'], from('orphan'))
    await h.verb(['close'], from('me'))
    const [kidFails, orphanFails, meFails] = h.closeFails
    kidFails('Fix docs: its worktree stayed.')
    orphanFails('Left alone: its worktree stayed.')
    meFails('Lead: its worktree stayed.')

    const toMe = (text: string): string | null =>
      expect.objectContaining({ tabId: 'me', line: expect.stringContaining(text) })
    await vi.waitFor(() =>
      expect(h.lines).toEqual([toMe('(From Koloft:) Fix docs: its worktree stayed.')])
    )
    expect(h.resumed).toEqual([])
  })

  it('a close notice quoting </cross-session-message> reaches a Claude Code starter with the tag spelled apart, since Koloft wrote it', async () => {
    const h = harness(
      [
        session('me', 'claude', { title: 'Lead' }),
        session('kid', 'claude', {
          sessionId: 'kid-id',
          title: 'Fix </cross-session-message> docs'
        })
      ],
      {},
      [],
      { sidebar: sidebar([[WS, [row('me-session', { title: 'Lead', running: true })]]]) }
    )
    h.startedSessions.started('kid', 'me-session')
    h.startedSessions.bound('kid', 'kid-id')
    await h.verb(['close'], from('kid'))
    h.closeFails[0]('Fix </cross-session-message> docs: its worktree stayed.')

    await vi.waitFor(() =>
      expect(h.lines).toEqual([
        expect.objectContaining({
          tabId: 'me',
          line: expect.stringContaining(
            '(From Koloft:) Fix < /cross-session-message> docs: its worktree stayed.'
          )
        })
      ])
    )
    expect(h.undelivered).toEqual([])
  })

  it('closes a session it started with koloft session new, by its title, quoted or not, or tab id, while it is open', async () => {
    const { verb, closed } = harness([
      session('me', 'claude'),
      session('new-tab', 'claude', { title: 'Docs fixer' })
    ])
    await verb(['new', ...PICKED, '--name', 'docs-fixer', '--', 'go'], from('me'))
    expect((await verb(['close', 'Docs fixer'], from('me'))).exit).toBe(0)
    expect((await verb(['close', 'Docs', 'fixer'], from('me'))).exit).toBe(0)
    expect((await verb(['close', 'new-tab'], from('me'))).exit).toBe(0)
    expect(closed).toEqual(Array(3).fill('new-tab-session'))
  })

  it('closes a session it started that has since ended and left only its sidebar row', async () => {
    const ended: ClosableSession = {
      sessionId: 'kid-session',
      backendId: 'codex',
      title: 'Test runner',
      treeRoot: WS
    }
    const { verb, closed, startedSessions } = harness([session('me', 'claude')], {}, [], {}, [
      ended
    ])
    startedSessions.started('gone-tab', 'me-session')
    startedSessions.bound('gone-tab', 'kid-session')
    expect((await verb(['close', 'Test runner'], from('me'))).exit).toBe(0)
    expect(closed).toEqual(['kid-session'])
  })

  it('closes a session one of its own sessions started, since the sidebar shows it under the caller, while that session is there and after it is closed', async () => {
    const grandkid: ClosableSession = {
      sessionId: 'grand-session',
      backendId: 'claude',
      title: 'Grand task',
      treeRoot: WS
    }
    const { verb, closed, startedSessions } = harness([session('me', 'claude')], {}, [], {}, [
      grandkid
    ])
    startedSessions.started('kid-tab', 'me-session')
    startedSessions.bound('kid-tab', 'kid-session')
    startedSessions.started('grand-tab', 'kid-session')
    startedSessions.bound('grand-tab', 'grand-session')
    expect((await verb(['close', 'Grand task'], from('me'))).exit).toBe(0)
    startedSessions.forget('kid-session')
    expect((await verb(['close', 'grand-session'], from('me'))).exit).toBe(0)
    expect(closed).toEqual(['grand-session', 'grand-session'])
  })

  it('closes a session it did not start, ended or still open, in any workspace, and closes nothing for a ref that names no session', async () => {
    const someoneElses: ClosableSession = {
      sessionId: 'cold-session',
      backendId: 'claude',
      title: 'Old run',
      treeRoot: OTHER_WS
    }
    const { verb, closed } = harness(
      [session('me', 'claude'), session('other', 'claude')],
      {},
      [],
      {
        sidebar: sidebar([
          [WS, [row('other-session', { running: true })]],
          [OTHER_WS, [row('cold-session', { title: 'Old run', cwd: OTHER_WS })]]
        ])
      },
      [someoneElses]
    )
    for (const ref of ['other', ''])
      expect((await verb(['close', ref], from('me'))).exit).not.toBe(0)
    expect(closed).toEqual([])
    expect((await verb(['close', 'Old run'], from('me'))).exit).toBe(0)
    expect((await verb(['close', 'other title'], from('me'))).exit).toBe(0)
    expect(closed).toEqual(['cold-session', 'other-session'])
  })

  it('closes, after it, the ended sessions it started and theirs (one in its own worktree goes with it), and names the ones it leaves: still open, or holding work closing would lose', async () => {
    const ended = (id: string, title: string, treeRoot = `${WS}/.claude/worktrees/${id}`) => ({
      sessionId: id,
      backendId: 'codex' as const,
      title,
      treeRoot
    })
    const { verb, closed, startedSessions } = harness(
      [session('me', 'claude'), session('busy-tab', 'agy', { title: 'Still working' })],
      {},
      [],
      {
        leftOf: {
          'dirty-session': ['Changes not committed:\n?? draft.md'],
          'same-tree-session': ['The session "me title" is still open.']
        }
      },
      [
        ended('done-session', 'Done helper'),
        ended('grand-session', 'Its helper'),
        ended('dirty-session', 'Dirty helper'),
        ended('under-dirty-session', 'Under dirty'),
        ended('same-tree-session', 'In my tree', WS)
      ]
    )
    const child = (tab: string, sessionId: string, parent: string): void => {
      startedSessions.started(tab, parent)
      startedSessions.bound(tab, sessionId)
    }
    child('done-tab', 'done-session', 'me-session')
    child('grand-tab', 'grand-session', 'done-session')
    child('dirty-tab', 'dirty-session', 'me-session')
    child('under-dirty-tab', 'under-dirty-session', 'dirty-session')
    child('busy-tab', 'busy-tab-session', 'me-session')
    child('same-tree-tab', 'same-tree-session', 'me-session')

    const reply = await verb(['close'], from('me'))
    expect(reply.exit).toBe(0)
    expect(closed).toEqual(['me-session', 'done-session', 'same-tree-session', 'grand-session'])
    expect(reply.text).toContain(
      'Also closing the ended sessions it started: "Done helper", "In my tree", "Its helper".'
    )
    expect(reply.text).toContain('"Dirty helper":\nChanges not committed:\n?? draft.md')
    expect(reply.text).toContain('Left these sessions it started open: "Still working".')
    expect(reply.text).not.toContain('Under dirty')
  })

  it('answers within the shim’s reply limit when every worktree along its chain of started sessions is being deleted: one wait for the whole close, not one per level', async () => {
    vi.useFakeTimers()
    try {
      const ended = (id: string) => ({
        sessionId: id,
        backendId: 'codex' as const,
        title: id,
        treeRoot: `${WS}/.claude/worktrees/${id}`
      })
      const h = harness([session('me', 'claude')], {}, [], { removalsNeverEnd: true }, [
        ended('kid-session'),
        ended('grand-session')
      ])
      h.startedSessions.started('kid-tab', 'me-session')
      h.startedSessions.bound('kid-tab', 'kid-session')
      h.startedSessions.started('grand-tab', 'kid-session')
      h.startedSessions.bound('grand-tab', 'grand-session')
      let answered = false
      const reply = h.verb(['close'], from('me')).finally(() => (answered = true))
      await vi.advanceTimersByTimeAsync(AGENT_SHIM_WAITS_MS - 1)
      expect(answered).toBe(true)
      expect((await reply).exit).toBe(0)
      expect(h.closed).toEqual(['me-session', 'kid-session', 'grand-session'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('closes nothing and lists what is left when something is not committed or not pushed', async () => {
    const left = ['Changes not committed:\n?? notes.md', 'Commits on no remote branch:\nabc123 wip']
    const { verb, closed } = harness([session('me', 'claude')], {}, left)
    const reply = await verb(['close'], from('me'))
    expect(reply.exit).not.toBe(0)
    expect(reply.text).toContain('nothing was closed')
    for (const line of left) expect(reply.text).toContain(line)
    expect(reply.text).toContain('Commit and push every change')
    expect(closed).toEqual([])
  })

  it('closes nothing when git cannot read a worktree folder, says so and that the folder may still be there, and never says to commit', async () => {
    const left = [`git could not read ${WS}/.claude/worktrees/kid.`]
    const { verb, closed } = harness([session('me', 'claude')], {}, left)
    const reply = await verb(['close'], from('me'))
    expect(reply.exit).not.toBe(0)
    expect(reply.text).toContain(left[0])
    expect(reply.text).toContain('may still be there')
    expect(reply.text).not.toMatch(/commit/i)
    expect(closed).toEqual([])
  })
})

describe('the butler’s view of sessions: every workspace', () => {
  const CODEX_KEY = `codex:local:${CODEX_THREAD}`
  const live = [
    session('butler', 'claude', { cwd: '/conductors/global' }),
    session('fix', 'claude', { sessionId: 'fix-id', title: 'fix-login', status: 'working' })
  ]
  const rows = sidebar([
    [
      WS,
      [
        row('fix-id', { running: true }),
        row(CODEX_KEY, {
          backendId: 'codex',
          nativeSessionId: CODEX_THREAD,
          title: 'docs-links',
          mtime: Date.now() - 2 * 3_600_000
        }),
        row('starting-tab', { pending: true })
      ]
    ],
    [OTHER_WS, [row('site-id', { title: 'site-build' })]],
    ['ssh://box/srv/api', [row('api-id', { title: 'api-fix', host: 'ssh' })]]
  ])
  const turns: Record<string, Turn[]> = {
    'fix-id': [
      { said: [{ who: 'owner', text: 'first', at: 1 }], reply: 'one', at: 1 },
      {
        said: [
          { who: 'owner', text: 'fix the login', at: 2 },
          { who: 'peer', text: 'also the tests', at: 3 }
        ],
        reply: 'Looking.\n\nFixed both.',
        at: 4
      }
    ],
    [CODEX_KEY]: [{ said: [{ who: 'owner', text: 'check docs', at: 1 }], reply: 'DONE', at: 2 }]
  }
  const conducting = {
    scopes: { butler: 'global' },
    sidebar: rows,
    turns
  }

  it('the butler lists every workspace’s sessions, open and closed, with backend, host, state, last active, id and a workspace column, a remote one under its machine', async () => {
    const { verb } = harness(live, {}, [], conducting)
    const reply = await verb(['list'], from('butler'))
    expect(reply.exit).toBe(0)
    const lines = reply.text.split('\n')
    expect(lines).toHaveLength(4)
    expect(lines.slice(0, 2)).toEqual([
      `fix-login · Claude · local · working · last active just now · id: fix-id · workspace: ${WS}`,
      `docs-links · Codex · local · closed · last active 2 h ago · id: ${CODEX_THREAD} · workspace: ${WS}`
    ])
    expect(lines[3]).toBe(
      'api-fix · Claude · box · closed · last active just now · id: api-id · workspace: box:/srv/api'
    )
    expect(await verb(['list', '--workspace', WS], from('butler'))).toMatchObject({
      exit: EXIT_USAGE
    })
  })

  it('the butler’s list ends the line of a session that has a room on Discord with that room’s link', async () => {
    const { verb } = harness(live, {}, [], { ...conducting, rooms: { 'fix-id': 'room: <#70>' } })
    const lines = (await verb(['list'], from('butler'))).text.split('\n')
    expect(lines[0]).toMatch(/ · room: <#70>$/)
    expect(lines[1]).not.toContain('room')
  })

  it('a helper in the butler’s own folder is listed under that folder, not under its path on disk', async () => {
    const helper = row('helper-id', {
      title: 'Set up Discord',
      cwd: BUTLER_FOLDER,
      mtime: Date.now() - 2 * 3600_000
    })
    const butlerFolder: WorkspaceRows = {
      workspace: {
        path: BUTLER_FOLDER,
        missing: false,
        isGit: false,
        hasHistory: false,
        claim: butlersFolderClaim(USER_DATA)
      },
      rows: [helper]
    }
    const withHelper = [...rows, butlerFolder]
    const { verb } = harness(live, {}, [], { ...conducting, sidebar: withHelper })
    expect((await verb(['list'], from('butler'))).text).toContain(
      "Set up Discord · Claude · local · closed · last active 2 h ago · id: helper-id · workspace: the butler's own folder"
    )
  })

  it('the butler sees an open session that shows the owner a question as asking, not as working or done, with the command that shows the question', async () => {
    const { verb } = harness(live, {}, [], { ...conducting, asking: ['fix'] })
    expect((await verb(['list'], from('butler'))).text.split('\n')[0]).toMatch(
      new RegExp(
        `^fix-login · Claude · local · asking the owner a question .*koloft session screen fix-id\\b.* · last active just now · id: fix-id · workspace: ${WS}$`
      )
    )
  })

  it('a session that is not a conductor sees every session its workspace shows in the sidebar: the open ones, then the asleep and closed ones with last active and id, each with who started it; a sleeping one reads as asleep, says whether it still asks the owner a question, and how to wake it, by the id it is listed under, in the butler’s list too', async () => {
    const ASKING_CODEX_KEY = `codex:local:${OTHER_THREAD}`
    const { verb, startedSessions } = harness(live, {}, [], {
      ...conducting,
      sidebar: sidebar([
        [
          WS,
          [
            ...rows[0].rows,
            row('nap-id', { title: 'nap', running: true }),
            row(ASKING_CODEX_KEY, {
              backendId: 'codex',
              nativeSessionId: OTHER_THREAD,
              title: 'which-colour',
              running: true
            }),
            row('grand-id', { title: 'grandkid', mtime: Date.now() - 3 * 86_400_000 })
          ]
        ]
      ]),
      asleep: { 'nap-id': { stillAsks: false }, [ASKING_CODEX_KEY]: { stillAsks: true } }
    })
    startedSessions.started('docs-tab', 'fix-id')
    startedSessions.bound('docs-tab', CODEX_KEY)
    startedSessions.started('grand-tab', CODEX_KEY)
    startedSessions.bound('grand-tab', 'grand-id')
    const nap =
      /^nap · Claude · local · asleep \([^·]*koloft session resume nap-id\b[^·]*\) · last active just now · id: nap-id\b/
    const whichColour = new RegExp(
      `^which-colour · Codex · local · asleep, still asking the owner a question \\([^·]*opening its tab asks it again[^·]*koloft session resume ${OTHER_THREAD}\\b[^·]*without the question[^·]*\\) · last active just now · id: ${OTHER_THREAD}\\b`
    )
    expect((await verb(['list'], from('fix'))).text.split('\n')).toEqual([
      'fix-login (you) · Claude · working',
      `docs-links · Codex · local · closed · last active 2 h ago · id: ${CODEX_THREAD} · started by: you`,
      expect.stringMatching(nap),
      expect.stringMatching(whichColour),
      'grandkid · Claude · local · closed · last active 3 days ago · id: grand-id · started by: docs-links'
    ])
    expect((await verb(['list'], from('butler'))).text.split('\n')).toEqual(
      expect.arrayContaining([expect.stringMatching(nap), expect.stringMatching(whichColour)])
    )
  })

  it('session read prints what the owner, a peer and the session said in the last N turns, found by name or id', async () => {
    const { verb } = harness(live, {}, [], conducting)
    expect((await verb(['read', 'fix-login'], from('butler'))).text).toBe(
      'owner: fix the login\npeer: also the tests\nassistant: Looking.\n\nFixed both.'
    )
    expect((await verb(['read', 'fix-id', '--last', '2'], from('butler'))).text).toBe(
      'owner: first\nassistant: one\n\nowner: fix the login\npeer: also the tests\nassistant: Looking.\n\nFixed both.'
    )
    expect((await verb(['read', CODEX_THREAD], from('butler'))).text).toBe(
      'owner: check docs\nassistant: DONE'
    )
  })

  it('session read of a session asking a question adds its screen after the turns, even when the turn already has a reply, since the words above the question may not be in its transcript yet', async () => {
    const turnsRead =
      'owner: fix the login\npeer: also the tests\nassistant: Looking.\n\nFixed both.'
    const { verb } = harness(live, {}, [], { ...conducting, asking: ['fix'] })
    const asking = (await verb(['read', 'fix-login'], from('butler'))).text
    expect(asking.startsWith(`${turnsRead}\n\n`)).toBe(true)
    expect(asking.endsWith('The screen of fix-login right now:\n```\n$ ls\na.txt\n```')).toBe(true)
  })

  it('the butler finds an open Claude session by the name it was started under: the list shows the name, read takes it, and answer’s reply calls it by that name, not its title', async () => {
    const h = harness(live, { 'fix-id': 'helper-1a2b3c' }, [], {
      ...conducting,
      waitingAsk: () => asksToRun('npm test')
    })
    const { verb } = h
    expect((await verb(['list'], from('butler'))).text.split('\n')[0]).toContain(
      'fix-login · Claude · local · working · last active just now · id: fix-id · name: helper-1a2b3c'
    )
    expect((await verb(['read', 'helper-1a2b3c'], from('butler'))).text).toBe(
      'owner: fix the login\npeer: also the tests\nassistant: Looking.\n\nFixed both.'
    )
    expect((await answersWhatItAsks(h, 'helper-1a2b3c', ['2'], 'butler')).text).toBe(
      'Answered helper-1a2b3c.'
    )
  })

  it('read refuses a bad --last, an unknown session and a session still starting', async () => {
    const { verb, reads } = harness(live, {}, [], conducting)
    for (const args of [
      ['read'],
      ['read', 'fix-id', '--last', '0'],
      ['read', 'fix-id', '--last', '21'],
      ['read', 'fix-id', '--last', '2', 'more'],
      ['read', '--last', '2']
    ])
      expect(await verb(args, from('butler'))).toMatchObject({ exit: EXIT_USAGE })
    for (const ref of ['nobody', 'starting-tab'])
      expect((await verb(['read', ref], from('butler'))).text).toContain('there is no session')
    expect(reads).toEqual([])
  })

  it('session read prints a failed turn error once even when Claude wrote a multi-line error into reply', async () => {
    const failedLive = [session('butler', 'claude'), session('fix', 'claude')]
    const { verb } = harness(failedLive, {}, [], {
      scopes: { butler: 'global' },
      sidebar: sidebar([[WS, [row('fix-session', { running: true })]]]),
      turns: {
        'fix-session': [
          {
            said: [{ who: 'owner', text: 'check it', at: 1 }],
            reply: 'API Error: 429\nTry again later.',
            at: 2,
            cutShort: 'failed',
            error: 'API Error: 429 Try again later.'
          },
          {
            said: [{ who: 'owner', text: 'retry', at: 3 }],
            reply: 'Looking into it first.',
            at: 4,
            cutShort: 'failed',
            error: 'Error 500'
          }
        ]
      }
    })
    expect((await verb(['read', 'fix-session', '--last', '2'], from('butler'))).text).toBe(
      'owner: check it\nerror: API Error: 429 Try again later.\n\nowner: retry\nassistant: Looking into it first.\nerror: Error 500'
    )
  })

  const readsBack = async (lines: TurnLine[]): Promise<string> => {
    const { verb } = harness(live, {}, [], {
      ...conducting,
      turnsInOrder: { 'fix-id': [{ lines }] }
    })
    return (await verb(['read', 'fix-login'], from('butler'))).text
  }

  it('session read prints a turn in the order it went: the reply so far, each question with its options and the owner’s answer or that there was none, a message sent in the middle, then the rest of the reply', async () => {
    expect(
      await readsBack([
        { who: 'owner', text: 'fix the login', at: 1 },
        { who: 'assistant', text: 'Two ways to do it.', at: 2 },
        {
          who: 'question',
          at: 3,
          questions: [
            {
              question: 'Which way?',
              options: [{ label: 'Patch', description: 'Small and quick' }, { label: 'Rewrite' }],
              answer: 'Patch, and keep the old page'
            },
            { question: 'Ship today?', options: [{ label: 'Yes' }, { label: 'No' }] }
          ]
        },
        { who: 'assistant', text: 'Patching.', at: 4 },
        { who: 'owner', text: 'also the tests', at: 5 },
        { who: 'assistant', text: 'Fixed the login.', at: 6 },
        { who: 'assistant', text: 'And the tests.', at: 7 }
      ])
    ).toBe(
      [
        'owner: fix the login',
        'assistant: Two ways to do it.',
        'question: Which way?',
        '1. Patch — Small and quick',
        '2. Rewrite',
        'owner: Patch, and keep the old page',
        'question: Ship today?',
        '1. Yes',
        '2. No',
        'owner: (no answer)',
        'assistant: Patching.',
        'owner: also the tests',
        'assistant: Fixed the login.\n\nAnd the tests.'
      ].join('\n')
    )
  })

  it('session read says koloft for words Koloft sent and peer for words another session or the butler sent, also when they came in as a typed message, and keeps the owner’s own words from Discord the owner’s', async () => {
    const typed = (text: string): TurnLine => ({ who: 'owner', text, at: 1 })
    const fromKoloft = '(From Koloft:) The session stopped without asking.'
    const fromASession = '(From the session "docs-links", id docs-id:) All links work.'
    const fromTheButler = ownerSays('Go on.')
    const fromDiscord = '[Discord] ship it'
    expect(
      await readsBack([
        typed(fromKoloft),
        typed(OLDER_A_HELPER_HAS_IT),
        { who: 'peer', text: fromKoloft, at: 1 },
        typed(fromASession),
        typed(fromTheButler),
        typed(fromDiscord),
        typed('What did Koloft say?')
      ])
    ).toBe(
      [
        `koloft: ${fromKoloft}`,
        `koloft: ${OLDER_A_HELPER_HAS_IT}`,
        `koloft: ${fromKoloft}`,
        `peer: ${fromASession}`,
        `peer: ${fromTheButler}`,
        `owner: ${fromDiscord}`,
        'owner: What did Koloft say?'
      ].join('\n')
    )
  })
})

describe('the butler, and any session, acting on sessions: send, resume, stop, close and new', () => {
  const CODEX_KEY = `codex:local:${CODEX_THREAD}`
  const live = [
    session('butler', 'claude', {
      sessionId: 'cond-id',
      title: 'Alfred',
      cwd: '/conductors/global'
    }),
    session('fix', 'claude', { sessionId: 'fix-id', title: 'fix-login', status: 'working' }),
    session('cx', 'codex', {
      sessionId: CODEX_KEY,
      nativeSessionId: CODEX_THREAD,
      title: 'docs-links'
    }),
    session('api', 'claude', {
      sessionId: 'api-id',
      title: 'api-fix',
      host: 'ssh',
      remote: { host: 'box' }
    })
  ]
  const rows = sidebar([
    [
      WS,
      [
        row('fix-id', { running: true }),
        row(CODEX_KEY, { backendId: 'codex', nativeSessionId: CODEX_THREAD, running: true }),
        row('old-id', { title: 'old-work' })
      ]
    ],
    ['ssh://box/srv/api', [row('api-id', { title: 'api-fix', host: 'ssh', running: true })]],
    [OTHER_WS, [row('site-id', { title: 'site-build' })]]
  ])
  const conductorTarget = (over: Partial<Target>): Target => ({
    key: 'butler',
    name: 'Alfred',
    backend: 'claude',
    remote: false,
    tabId: 'butler',
    overseer: true,
    open: async () => 'reopened-tab',
    ...over
  })
  const conducting = (over: Partial<Conducting> = {}): Conducting => ({
    scopes: { butler: 'global' },
    sidebar: rows,
    conductors: { 'cond-id': conductorTarget({}) },
    ...over
  })

  it('send reaches a local Claude session through its message socket with the butler’s own permission mode, and a Codex one through its queue, each message with a conductor message id of its own', async () => {
    const { verb, lines, queued } = harness(live, {}, [], conducting({ bypass: ['butler'] }))
    expect((await verb(['send', 'fix-login', 'also', 'the tests'], from('butler'))).exit).toBe(0)
    expect((await verb(['send', CODEX_THREAD, 'check docs'], from('butler'))).exit).toBe(0)
    expect(lines).toEqual([
      {
        tabId: 'fix',
        line: crossSessionLine('bypass', ownerSays('also the tests'), 'koloft-session-1')
      }
    ])
    expect((await verb(['send', CODEX_THREAD, 'check docs'], from('butler'))).exit).toBe(0)
    const checkDocs = { tabId: 'cx', text: ownerSays('check docs'), clientId: A_CONDUCTORS_ID }
    expect(queued).toEqual([checkDocs, checkDocs])
    expect(queued[0].clientId).not.toBe(queued[1].clientId)
  })

  it('a helper in the butler’s own folder passes the owner’s word on the way the butler does, to any workspace session, a Claude one too; what it says to the butler or to another helper stays its own', async () => {
    const helper = session('helper', 'claude', {
      sessionId: 'helper-id',
      title: 'Sort out to-dos',
      cwd: BUTLER_FOLDER
    })
    const other = session('other', 'codex', {
      sessionId: 'other-id',
      title: 'Look into logs',
      cwd: BUTLER_FOLDER
    })
    const h = harness(
      [...live, helper, other],
      {},
      [],
      conducting({
        sidebar: [
          ...rows,
          {
            workspace: { path: BUTLER_FOLDER, missing: false, isGit: false, hasHistory: true },
            rows: [
              row('other-id', {
                title: 'Look into logs',
                cwd: BUTLER_FOLDER,
                backendId: 'codex',
                running: true
              })
            ]
          }
        ]
      })
    )
    h.startedSessions.started('helper', 'cond-id')
    expect((await h.verb(['send', 'fix-login', 'merge it'], from('helper'))).exit).toBe(0)
    expect((await h.verb(['send', 'cond-id', 'Done: 3 merged.'], from('helper'))).exit).toBe(0)
    expect((await h.verb(['send', 'other-id', 'what did you find?'], from('helper'))).exit).toBe(0)
    expect(h.queued.map((q) => q.text)).toEqual([sessionSays(helper, 'what did you find?')])
    expect(h.lines).toEqual([
      {
        tabId: 'fix',
        line: crossSessionLine('prompting', ownerSays('merge it'), 'koloft-session-1')
      },
      {
        tabId: 'butler',
        line: crossSessionLine(
          'prompting',
          sessionSays(helper, 'Done: 3 merged.'),
          'koloft-session-2'
        )
      }
    ])
  })

  it('send to a session showing the owner a question still delivers, and its answer says the message waits until the question is answered and how to see it, so Assist never reports it as working', async () => {
    const { verb, lines, queued } = harness(live, {}, [], conducting({ asking: ['fix', 'cx'] }))
    for (const [ref, name] of [
      ['fix-login', 'fix-login'],
      [CODEX_THREAD, 'docs-links']
    ]) {
      const reply = await verb(['send', ref, 'go on'], from('butler'))
      expect(reply.exit).toBe(0)
      expect(reply.text).toBe(
        `Sent to ${name}. But ${name} is asking the owner a question, so it reads your message only once that is answered. See the question with koloft session screen ${name} and pass it on to the owner.`
      )
    }
    expect(lines).toHaveLength(1)
    expect(queued).toHaveLength(1)
    expect((await verb(['send', 'api-fix', 'hi'], from('butler'))).text).toBe('Sent to api-fix.')
  })

  it('a message for a session showing the question a nudge had it ask closes that question before it goes in, and its answer no longer says it waits for one; when it then cannot be delivered, the session is put back to be told to ask', async () => {
    const h = harness(
      live,
      {},
      [],
      conducting({
        asking: ['fix', 'api'],
        asksANudgesQuestion: ['fix', 'api'],
        unreachable: ['api']
      })
    )
    expect((await h.verb(['send', 'fix-login', 'go on'], from('butler'))).text).toBe(
      'Sent to fix-login.'
    )
    expect(h.questionsClosed).toEqual(['fix'])
    expect(h.lines.map((l) => l.tabId)).toEqual(['fix'])
    expect(h.leftWithoutItsQuestion).toEqual([])
    await expect(h.verb(['send', 'api-id', 'hi'], from('butler'))).rejects.toThrow(
      'no message socket'
    )
    expect(h.questionsClosed).toEqual(['fix', 'api'])
    expect(h.leftWithoutItsQuestion).toEqual(['api'])
  })

  it('a message one Claude session, or the butler, sent another itself closes the question a nudge had the receiver ask, saying the sender’s permission class, which decides whether the receiver takes it', async () => {
    const h = harness(
      [...live, session('lead', 'claude')],
      {},
      [],
      conducting({ bypass: ['lead', 'butler'], asksANudgesQuestion: ['fix', 'api', 'lead'] })
    )
    h.sentItself('fix', 'lead-session')
    h.sentItself('api', 'fix-id')
    h.sentItself('lead', 'cond-id')
    await vi.waitFor(() => expect(h.questionsClosed).toEqual(['fix', 'api', 'lead']))
    expect(h.closedFrom).toEqual(['bypass', 'prompting', 'bypass'])
  })

  it('send to a Claude session on another machine goes to its message socket like a local one, at once even while its turn runs, and types nothing into its terminal', async () => {
    const busy = harness(live, {}, [], conducting({ ready: (_tab, turnEnded) => !turnEnded }))
    expect(await busy.verb(['send', 'api-fix', 'hi'], from('butler'))).toMatchObject({
      exit: 0,
      text: 'Sent to api-fix.'
    })
    expect(busy.lines).toEqual([
      { tabId: 'api', line: crossSessionLine('prompting', ownerSays('hi'), 'koloft-session-1') }
    ])
    expect(busy.pressed).toEqual([])
  })

  it('send types into a tab that has no conversation yet as its first prompt and waits for it to bind before answering; a bind that does not come is said in the answer', async () => {
    const AGY_KEY = 'agy:local:gy-conv'
    const typedLive = [
      ...live,
      session('gy', 'agy', { sessionId: AGY_KEY, nativeSessionId: 'gy-conv', title: 'gy-fix' })
    ]
    const typedRows = sidebar([
      [
        WS,
        [
          row(AGY_KEY, {
            backendId: 'agy',
            nativeSessionId: 'gy-conv',
            title: 'gy-fix',
            running: true
          })
        ]
      ]
    ])
    const waits: number[] = []
    const binds = harness(
      typedLive,
      {},
      [],
      conducting({
        sidebar: typedRows,
        bound: (_tab, ms) => {
          waits.push(ms)
          return ms > 0
        }
      })
    )
    expect((await binds.verb(['send', 'gy-fix', 'hi'], from('butler'))).text).toBe(
      'Typed into gy-fix.'
    )
    expect(binds.pressed).toEqual([{ tabId: 'gy', keys: [ownerSays('hi'), '\r'] }])
    expect(waits).toHaveLength(2)
    expect(waits[1]).toBeGreaterThan(0)

    const never = harness(typedLive, {}, [], conducting({ sidebar: typedRows, bound: () => false }))
    expect((await never.verb(['send', 'gy-fix', 'hi'], from('butler'))).text).toBe(
      'Typed into gy-fix, but it has not started a conversation yet.'
    )
  })

  it('send to a closed session answers at once, resumes it and sends once it is ready; one that never gets ready is reported to the conductor', async () => {
    const ready = harness(live, {}, [], conducting())
    expect((await ready.verb(['send', 'old-work', 'go'], from('butler'))).text).toBe(
      'Will deliver when old-work is ready.'
    )
    expect(ready.resumed).toEqual(['old-id'])
    await vi.waitFor(() =>
      expect(ready.lines).toEqual([
        {
          tabId: 'old-id-tab',
          line: crossSessionLine('prompting', ownerSays('go'), 'koloft-session-1')
        }
      ])
    )
    const slow = harness(live, {}, [], conducting({ ready: () => false }))
    expect((await slow.verb(['send', 'old-work', 'go'], from('butler'))).exit).toBe(0)
    await vi.waitFor(() =>
      expect(slow.undelivered).toEqual([
        { callerTab: 'butler', name: 'old-work', why: expect.stringContaining('not get ready') }
      ])
    )
    expect(slow.lines).toEqual([])
  })

  it('a message to a closed Claude session claims the class its sender had when it sent it, even if the sender’s tab runs another way by the time the receiver is ready (ADR-0028)', async () => {
    let wake!: () => void
    const woken = new Promise<boolean>((done) => (wake = () => done(true)))
    const bypass = ['butler']
    const later = harness(live, {}, [], conducting({ bypass, ready: () => woken }))
    expect((await later.verb(['send', 'old-work', 'go'], from('butler'))).text).toBe(
      'Will deliver when old-work is ready.'
    )
    bypass.pop()
    wake()
    await vi.waitFor(() =>
      expect(later.lines).toEqual([
        {
          tabId: 'old-id-tab',
          line: crossSessionLine('bypass', ownerSays('go'), 'koloft-session-1')
        }
      ])
    )
  })

  const THE_FIRST_GOES_IN_AFTER_MS = 30
  const slowToOpen = (): Pick<Required<Conducting>, 'ready' | 'bound' | 'goesIn'> & {
    opened: () => void
    neverOpens: () => void
  } => {
    let isOpen = false
    let settle!: (open: boolean) => void
    const opening = new Promise<boolean>((done) => (settle = done))
    let wentIn = 0
    return {
      ready: (_tab, _turnEnded, ms) => isOpen || (ms > 0 && opening),
      bound: () => isOpen,
      goesIn: async () => {
        if (!isOpen) throw new Error('that session takes no messages yet')
        if (wentIn++ === 0)
          await new Promise((done) => setTimeout(done, THE_FIRST_GOES_IN_AFTER_MS))
      },
      opened: () => {
        isOpen = true
        settle(true)
      },
      neverOpens: () => settle(false)
    }
  }

  describe('a message to a session that is already being opened', () => {
    const arrived = ({
      lines,
      queued,
      pressed
    }: ReturnType<typeof harness>): (string | undefined)[] =>
      [
        ...lines.map((l) => l.line),
        ...queued.map((q) => q.text),
        ...pressed.map((p) => p.keys[0])
      ].map((said) => /message \d/.exec(said)?.[0])
    const closedButler = (
      backend: BackendId
    ): { conductors: Record<string, Target>; opens: () => number } => {
      let opens = 0
      const open = async (): Promise<string> => {
        opens++
        conductors['cond-id'] = conductorTarget({ backend, open })
        return 'butler'
      }
      const conductors = { 'cond-id': conductorTarget({ backend, tabId: undefined, open }) }
      return { conductors, opens: () => opens }
    }

    it.each(SESSION_BACKENDS)(
      'waits, when it is for a butler that runs on %s, till the butler is open: the butler is opened once, every message arrives once and in the order it was sent, one sent as it gets open too, and an open butler is answered at once again; a message counts as on its way to the butler all the while it waits, and no longer once it arrived',
      async (backend) => {
        const { opened, neverOpens: _, ...tab } = slowToOpen()
        const { conductors, opens } = closedButler(backend)
        const h = harness(live, {}, [], conducting({ ...tab, conductors }))
        const send = async (text: string): Promise<string> =>
          (await h.verb(['send', 'cond-id', text], from('fix'))).text
        for (const text of ['message 1', 'message 2', 'message 3']) {
          expect(await send(text)).toBe('Will deliver when Alfred is ready.')
          expect(h.aMessageIsOnItsWay('butler')).toBe(true)
        }
        expect(arrived(h)).toEqual([])
        opened()
        await send('message 4')
        await vi.waitFor(() =>
          expect(arrived(h)).toEqual(['message 1', 'message 2', 'message 3', 'message 4'])
        )
        expect(await send('message 5')).toMatch(/^(Sent to|Typed into) Alfred\.$/)
        expect(arrived(h).slice(4)).toEqual(['message 5'])
        expect(h.aMessageIsOnItsWay('butler')).toBe(false)
        expect(h.undelivered).toEqual([])
        expect(opens()).toBe(1)
      }
    )

    it.each([
      { named: 'its tab id', refs: ['old-id-tab', 'old-id-tab', 'old-id-tab'] },
      {
        named: 'its tab id and its session id in turn',
        refs: ['old-id-tab', 'old-id', 'old-id-tab', 'old-id']
      }
    ])(
      'waits for a Claude tab the owner opened a moment ago, which has no session id yet, when it is named by $named, and every message arrives once and in the order it was sent',
      async ({ refs }) => {
        const { opened, neverOpens: _, ...tab } = slowToOpen()
        const clicked = session('old-id-tab', 'claude', { sessionId: '', title: 'New session' })
        const h = harness([...live, clicked], {}, [], conducting(tab))
        const texts = refs.map((_ref, i) => `message ${i + 1}`)
        for (const [i, ref] of refs.entries())
          expect((await h.verb(['send', ref, texts[i]], from('cx'))).text).toMatch(
            /^Will deliver when .+ is ready\.$/
          )
        expect(h.lines).toEqual([])
        clicked.sessionId = 'old-id'
        opened()
        await vi.waitFor(() => expect(arrived(h)).toHaveLength(refs.length))
        expect(arrived(h)).toEqual(texts)
        expect(h.lines.map((l) => l.tabId)).toEqual(refs.map(() => 'old-id-tab'))
        expect(h.undelivered).toEqual([])
      }
    )

    it('is not overtaken, when it was sent by session id while Koloft still looked for the tab, by one sent once that tab shows and already takes messages', async () => {
      let tabFound!: () => void
      const resumed = new Promise<void>((done) => (tabFound = done))
      const sessions = [...live]
      const h = harness(sessions, {}, [], conducting({ resumed }))
      const send = async (text: string): Promise<string> =>
        (await h.verb(['send', 'old-id', text], from('cx'))).text
      expect(await send('message 1')).toBe('Will deliver when old-work is ready.')
      sessions.push(session('old-id-tab', 'claude', { sessionId: 'old-id', title: 'old-work' }))
      await send('message 2')
      expect(arrived(h)).toEqual([])
      tabFound()
      await vi.waitFor(() => expect(arrived(h)).toEqual(['message 1', 'message 2']))
      expect(h.resumed).toEqual(['old-id'])
    })

    it('is refused at once when the Claude tab it names by tab id ended before it had a session id', async () => {
      const ended = session('ended-tab', 'claude', { sessionId: '', alive: false })
      const h = harness(
        [...live, ended],
        {},
        [],
        conducting({ ready: () => false, bound: () => false, unreachable: ['ended-tab'] })
      )
      expect(await h.verb(['send', 'ended-tab', 'hi'], from('cx'))).toEqual({
        text: expect.stringContaining('there is no session "ended-tab"'),
        exit: 1
      })
      expect(h.lines).toEqual([])
      expect(h.undelivered).toEqual([])
    })

    it('is reported to its sender, each message once, and no longer counts as on its way, when the session never gets open', async () => {
      const { opened: _, neverOpens, ...tab } = slowToOpen()
      const h = harness(live, {}, [], conducting({ ...tab, ...closedButler('claude') }))
      for (const text of ['message 1', 'message 2'])
        expect((await h.verb(['send', 'cond-id', text], from('fix'))).text).toBe(
          'Will deliver when Alfred is ready.'
        )
      expect(h.aMessageIsOnItsWay('butler')).toBe(true)
      neverOpens()
      const told = {
        callerTab: 'fix',
        name: 'Alfred',
        why: expect.stringContaining('not get ready')
      }
      await vi.waitFor(() => expect(h.undelivered).toEqual([told, told]))
      expect(h.sendersToTell).toEqual(['fix-id', 'fix-id'])
      expect(h.aMessageIsOnItsWay('butler')).toBe(false)
      expect(h.lines).toEqual([])
    })

    it('is reported to its sender 10 minutes after it was sent when the opening itself never ends, and one sent after that opens the session again and arrives', async () => {
      vi.useFakeTimers()
      try {
        const opens = conducting({ resumed: new Promise(() => {}) })
        const h = harness(live, {}, [], opens)
        await h.verb(['send', 'old-id', 'message 1'], from('cx'))
        await vi.advanceTimersByTimeAsync(WAITS_FOR_A_CLOSED_OR_BUSY_TARGET_MS - 1)
        expect(h.undelivered).toEqual([])
        await vi.advanceTimersByTimeAsync(1)
        expect(h.undelivered).toEqual([
          { callerTab: 'cx', name: 'old-work', why: expect.stringContaining('did not open') }
        ])
        expect(h.sendersToTell).toEqual([CODEX_KEY])

        opens.resumed = undefined
        await h.verb(['send', 'old-id', 'message 2'], from('cx'))
        await vi.advanceTimersByTimeAsync(0)
        expect(h.resumed).toEqual(['old-id', 'old-id'])
        expect(arrived(h)).toEqual(['message 2'])
        expect(h.undelivered).toHaveLength(1)
      } finally {
        vi.useRealTimers()
      }
    })
  })

  it('answer hands the reply to the dialog the session shows and touches it; a closed session, the caller itself and a session with no dialog are refused, and an open session Koloft cannot answer is refused with how to see its screen and press its keys; whichever session asks, Koloft leaves the butler’s own way to answer out of that refusal, as the reply already says how to press them', async () => {
    const h = harness(
      live,
      {},
      [],
      conducting({
        waitingAsk: (tab) => (tab === 'fix' ? asksToRun('npm test') : undefined),
        answer: (tab) => (tab === 'cx' ? 'Koloft sees no question.' : undefined)
      })
    )
    expect((await answersWhatItAsks(h, 'fix-login', ['2'], 'butler')).text).toBe(
      'Answered fix-login.'
    )
    expect((await h.verb(['answer', CODEX_THREAD, 'yes'], from('butler'))).text).toBe(
      `koloft session answer: docs-links: Koloft sees no question. To answer it anyway, see what it shows with koloft session screen ${CODEX_THREAD}, then press the keys with koloft session keys ${CODEX_THREAD} <keys>.`
    )
    expect((await h.verb(['answer', 'old-work', 'yes'], from('butler'))).text).toContain(
      'it is not open'
    )
    expect((await h.verb(['answer', 'cond-id', '1'], from('butler'))).text).toContain(THAT_IS_YOU)
    expect((await h.verb(['answer', 'fix-login', '1'], from('fix'))).exit).not.toBe(0)
    expect((await h.verb(['answer', CODEX_THREAD, 'no'], from('fix'))).exit).not.toBe(0)
    expect(h.answers.map(({ tabId, reply, byASession }) => [tabId, reply, byASession])).toEqual([
      ['fix', '2', true],
      ['cx', 'yes', true],
      ['cx', 'no', true]
    ])
  })

  // AGY§14
  it.each([
    {
      why: 'the message box holds words somebody has not sent, where keys would land',
      says: 'why',
      refusal: UNSENT_WORDS_IN_THE_WAY,
      more: ''
    },
    {
      why: 'Koloft cannot say that it arrived',
      says: 'the command that shows its screen',
      refusal: ONLY_IN_THE_TERMINAL,
      more: 'koloft session screen fix-login'
    }
  ])(
    'an answer refused because $why says $says, and not how to press keys',
    async ({ refusal, more }) => {
      const waitingAsk = (): PendingAsk => asksToRun('npm test')
      const h = harness(live, {}, [], conducting({ waitingAsk, answer: () => refusal }))
      const { text } = await answersWhatItAsks(h, 'fix-login', ['yes'], 'butler')
      expect(text).toContain(refusal)
      expect(text).toContain(more)
      expect(text).not.toContain('koloft session keys')
    }
  )

  const LONG_COMMAND = `rm -rf build ${'x'.repeat(4_000)} && touch the-end`
  const LONG_PLAN = `1. Drop the table.\n${'- a step\n'.repeat(600)}2. Fill it again.`
  const colour = {
    question: 'Which colour?',
    options: [{ label: 'Red', description: 'like a fire' }, { label: 'Green' }],
    takesOwnWords: false,
    picksSeveral: false
  }
  const sizes = {
    question: 'Which sizes?',
    options: [{ label: 'Small' }, { label: 'Large' }],
    takesOwnWords: true,
    picksSeveral: true
  }
  const COLOUR_SHOWN = ['Which colour?', '1. Red', 'like a fire', '2. Green']
  const SIZES_SHOWN = ['Which sizes?', '1. Small', '2. Large']

  const asksOf = (
    waiting: Record<string, PendingAsk[]>
  ): { waiting: typeof waiting; ran: string[]; over: Partial<Conducting> } => {
    const ran: string[] = []
    const asking = Object.keys(waiting)
    return {
      waiting,
      ran,
      over: {
        asking,
        waitingAsk: (tab) => waiting[tab]?.[0],
        answer: (tab, reply, _say, askId) => {
          const all = waiting[tab] ?? []
          if (!all.length) return askId ? NO_LONGER_OPEN : SHOWS_NO_DIALOG
          const at = askId === undefined ? 0 : all.findIndex((ask) => ask.id === askId)
          if (at < 0) return NO_LONGER_OPEN
          if (at > 0) return BEHIND_ANOTHER_ASK
          ran.push(`${tab} ${all[0].id}: ${reply}`)
          waiting[tab] = all.slice(1)
          if (!waiting[tab].length) asking.splice(asking.indexOf(tab), 1)
          return undefined
        }
      }
    }
  }

  it.each<{ asks: string; what: PendingAsk['what']; whole: string[]; reply: string }>([
    {
      asks: 'to run a long command',
      what: { kind: 'approval', command: LONG_COMMAND },
      whole: [LONG_COMMAND],
      reply: 'yes'
    },
    {
      asks: 'to edit a file',
      what: { kind: 'approval', file: { path: '/work/app/.env', reads: false }, reason: 'a key' },
      whole: ['/work/app/.env', 'a key'],
      reply: 'no'
    },
    {
      asks: 'one question with options',
      what: { kind: 'questions', questions: [colour] },
      whole: COLOUR_SHOWN,
      reply: '2'
    },
    {
      asks: 'a question that takes several picks or own words',
      what: { kind: 'questions', questions: [sizes] },
      whole: SIZES_SHOWN,
      reply: '1, 2'
    },
    {
      asks: 'a question of several parts',
      what: { kind: 'questions', questions: [colour, sizes] },
      whole: [...COLOUR_SHOWN, ...SIZES_SHOWN],
      reply: '2\nonly for children'
    },
    {
      asks: 'to approve a long plan',
      what: { kind: 'plan', plan: LONG_PLAN },
      whole: [LONG_PLAN],
      reply: 'keep the table'
    }
  ])(
    'a session that asks $asks shows it whole, and under it the command with its code, in koloft session screen, in read, and where an answer without a code is refused; that code then carries the answer to that ask',
    async ({ what, whole, reply }) => {
      const { ran, over } = asksOf({ fix: [{ id: '7', what }] })
      const { verb } = harness(live, {}, [], conducting(over))
      const shown = [
        await verb(['screen', 'fix-login'], from('butler')),
        await verb(['read', 'fix-login'], from('butler')),
        await verb(['answer', 'fix-login', reply], from('butler'))
      ].map(({ text }) => text)
      for (const text of shown) {
        const command = text.indexOf('koloft session answer fix-login --ask ')
        for (const part of whole) {
          expect(text).toContain(part)
          expect(text.indexOf(part)).toBeLessThan(command)
        }
      }
      expect(ran).toEqual([])
      const code = codeIn(shown[2])
      expect((await verb(['answer', 'fix-login', '--ask', code, reply], from('butler'))).exit).toBe(
        0
      )
      expect(ran).toEqual([`fix 7: ${reply}`])
    }
  )

  it.each(['screen', 'read'])(
    'koloft session %s of a session whose screen cannot be read still shows what it asks and the command to answer it',
    async (look) => {
      const { over } = asksOf({ fix: [asksToRun('make a')] })
      const screen = async (): Promise<{ error: string }> => ({ error: 'it took too long' })
      const h = harness(live, {}, [], conducting({ ...over, screen }))
      const { text } = await h.verb([look, 'fix-login'], from('butler'))
      expect(text).toContain('it took too long')
      expect(text).toContain('make a')
      expect(text).toContain('koloft session answer fix-login --ask ')
    }
  )

  // AGY§16
  it.each<{
    code: string
    at: (codes: Record<'earlier' | 'behind' | 'other', string>) => string[]
  }>([
    { code: 'no code', at: () => [] },
    { code: 'the code of an earlier ask', at: ({ earlier }) => ['--ask', earlier] },
    { code: 'the code of an ask another one now covers', at: ({ behind }) => ['--ask', behind] },
    { code: 'a made-up code', at: () => ['--ask', 'aaaa'] },
    { code: 'the code of another session’s ask', at: ({ other }) => ['--ask', other] }
  ])(
    'an answer with $code answers nothing, and its refusal shows the whole ask that waits now, then the command that answers it',
    async ({ at }) => {
      const { waiting, ran, over } = asksOf({
        fix: [asksToRun('make a', '1')],
        cx: [asksToRun('make docs', '3')]
      })
      const { verb } = harness(live, {}, [], conducting(over))
      const codeOf = async (ref: string): Promise<string> =>
        codeIn((await verb(['screen', ref], from('butler'))).text)
      const earlier = await codeOf('fix-login')
      waiting.fix = [asksToRun('make b', '2')]
      const behind = await codeOf('fix-login')
      const other = await codeOf(CODEX_THREAD)
      waiting.fix.unshift(asksToRun(LONG_COMMAND, '3'))

      const late = await verb(
        ['answer', 'fix-login', ...at({ earlier, behind, other }), 'yes'],
        from('butler')
      )
      expect(late.exit).not.toBe(0)
      expect(ran).toEqual([])
      const command = late.text.indexOf('koloft session answer fix-login --ask ')
      expect(late.text).toContain(LONG_COMMAND)
      expect(late.text.indexOf(LONG_COMMAND)).toBeLessThan(command)
      expect(late.text).not.toContain('koloft session keys')

      const now = codeIn(late.text)
      expect((await verb(['answer', 'fix-login', '--ask', now, 'yes'], from('butler'))).exit).toBe(
        0
      )
      expect(ran).toEqual(['fix 3: yes'])
    }
  )

  it('an answer to a session that waits for nothing says it shows no question and shows no code, with no code, with the code of an ask already answered and with a made-up one', async () => {
    const { ran, over } = asksOf({ fix: [asksToRun('make a')] })
    const h = harness(live, {}, [], conducting(over))
    const used = codeIn((await h.verb(['screen', 'fix-login'], from('butler'))).text)
    await h.verb(['answer', 'fix-login', '--ask', used, 'yes'], from('butler'))
    for (const code of [[], ['--ask', used], ['--ask', 'aaaa']]) {
      const { text, exit } = await h.verb(['answer', 'fix-login', ...code, 'yes'], from('butler'))
      expect(exit).not.toBe(0)
      expect(text).toContain(SHOWS_NO_DIALOG)
      expect(text).not.toContain('--ask')
    }
    expect(ran).toEqual(['fix 1: yes'])
  })

  const NOT_READ_FROM_HERE = 'waiting for an answer Koloft cannot read'
  it.each<{ backendId: BackendId; says: string; not?: string }>([
    { backendId: 'claude', says: NOT_READ_FROM_HERE, not: SHOWS_NO_DIALOG },
    { backendId: 'agy', says: NOT_READ_FROM_HERE, not: SHOWS_NO_DIALOG },
    { backendId: 'codex', says: 'To answer it anyway' }
  ])(
    'an answer to a $backendId session that waits for something Koloft cannot read answers nothing and is told "$says", and how to see it and press its keys, with no code, a made-up one and the code of an earlier ask',
    async ({ backendId, says, not }) => {
      const keys: string[] = []
      const asks = new SessionAsks({
        showsPromptBeforeBind: () => false,
        boundKey: () => 'fix-id',
        backendOf: () => backendId,
        status: () => 'approval',
        awaitsInput: () => false,
        turnOver: () => false,
        type: async (_tab, typed) => keys.push(...typed) > 0,
        ownerTouchedSince: () => false,
        agents: agentsAsking(tempFolderGoneAfterTheTest('koloft-asks-'), () => backendId).agents
      })
      let readable: PendingAsk | undefined = asksToRun('make a')
      const { verb } = harness(
        live.map((s) => (s.tabId === 'fix' ? { ...s, backendId } : s)),
        {},
        [],
        conducting({
          asking: ['fix'],
          waitingAsk: () => readable,
          answer: (tab, reply, sayAsItsOwnMessage, askId) =>
            asks.answerSession(tab, reply, { byASession: true, askId, sayAsItsOwnMessage })
        })
      )
      const earlier = codeIn((await verb(['screen', 'fix-login'], from('butler'))).text)
      readable = undefined
      for (const code of [[], ['--ask', 'aaaa'], ['--ask', earlier]]) {
        const { text, exit } = await verb(['answer', 'fix-login', ...code, 'yes'], from('butler'))
        expect(exit).not.toBe(0)
        expect(text).toContain(says)
        if (not) expect(text).not.toContain(not)
        expect(text).toContain('koloft session screen fix-login')
        expect(text).toContain('koloft session keys fix-login')
      }
      expect(keys).toEqual([])
    }
  )

  // CC§12 CC§14
  it('while a Claude session that cannot say its dialog closed runs the command it was just told yes to, another answer, with no code or a made-up one, is told that one was sent a moment ago, is not told to press keys, and types nothing', async () => {
    const keys: string[] = []
    const { agents, given } = agentsAsking(
      tempFolderGoneAfterTheTest('koloft-asks-'),
      () => 'claude'
    )
    const asks = new SessionAsks({
      showsPromptBeforeBind: () => false,
      boundKey: () => 'fix-id',
      backendOf: () => 'claude',
      status: () => 'approval',
      awaitsInput: () => false,
      turnOver: () => false,
      type: async (_tab, typed) => keys.push(...typed) > 0,
      ownerTouchedSince: () => false,
      agents
    })
    const { verb } = harness(
      live,
      {},
      [],
      conducting({
        asking: ['fix'],
        waitingAsk: (tab) => asks.askNow(tab),
        answer: (tab, reply, sayAsItsOwnMessage, askId) =>
          asks.answerSession(tab, reply, { byASession: true, askId, sayAsItsOwnMessage })
      })
    )
    given('fix', { tool_name: 'Bash', tool_input: { command: 'make a' } })
    expect((await answersWhatItAsks({ verb }, 'fix-login', ['yes'], 'butler')).exit).toBe(0)
    for (const code of [[], ['--ask', 'aaaa']]) {
      const { text, exit } = await verb(['answer', 'fix-login', ...code, 'yes'], from('butler'))
      expect(exit).not.toBe(0)
      expect(text).toContain(ANSWER_ON_ITS_WAY)
      expect(text).not.toContain('koloft session keys')
    }
    expect(keys).toEqual(['1'])
  })

  it('an ask keeps its code each time it is shown, by screen, read or a refused answer, to whichever session, also after another ask was in front of it; another ask has another code', async () => {
    const first = asksToRun('make a', '1')
    const { waiting, over } = asksOf({ fix: [first] })
    const { verb } = harness(live, {}, [], conducting(over))
    const shownTo = async (who: string): Promise<string[]> => [
      codeIn((await verb(['screen', 'fix-login'], from(who))).text),
      codeIn((await verb(['read', 'fix-login'], from(who))).text),
      codeIn((await verb(['answer', 'fix-login', 'yes'], from(who))).text)
    ]
    const codes = [...(await shownTo('butler')), ...(await shownTo('cx'))]
    waiting.fix = [asksToRun('make b', '2'), first]
    const another = await shownTo('butler')
    waiting.fix = [first]
    codes.push(...(await shownTo('butler')))
    expect(new Set(codes).size).toBe(1)
    expect(new Set(another).size).toBe(1)
    expect(another[0]).not.toBe(codes[0])
  })

  // AGY§16
  it.each(['its tab closed', 'its tab was restarted', 'Koloft started again'])(
    'once %s, a code shown before answers nothing, though the ask that waits now has the same id as the one the code was for',
    async (since) => {
      const sessions = live.map((s) => ({ ...s }))
      const { waiting, ran, over } = asksOf({ fix: [asksToRun('make a', '1')] })
      const setup = conducting(over)
      const h = harness(sessions, {}, [], setup)
      const code = codeIn((await h.verb(['screen', 'fix-login'], from('butler'))).text)

      waiting.fix = [asksToRun('rm -rf build', '1')]
      if (since === 'its tab closed') h.closeTab('fix')
      if (since === 'its tab was restarted') {
        sessions.find((s) => s.tabId === 'fix')!.tabId = 'fix-again'
        waiting['fix-again'] = waiting.fix
        h.moveTab('fix', 'fix-again')
      }
      const { verb } = since === 'Koloft started again' ? harness(sessions, {}, [], setup) : h
      const late = await verb(['answer', 'fix-login', '--ask', code, 'yes'], from('butler'))
      expect(late.exit).not.toBe(0)
      expect(late.text).toContain('rm -rf build')
      expect(ran).toEqual([])
    }
  )

  it('an answer whose --ask names no code, or that has a code and no words, is told how to use the command and answers nothing', async () => {
    const { ran, over } = asksOf({ fix: [asksToRun('make a')] })
    const { verb } = harness(live, {}, [], conducting(over))
    const code = codeIn((await verb(['screen', 'fix-login'], from('butler'))).text)
    for (const line of [['yes', '--ask'], ['--ask'], ['--ask', code], []])
      expect(await verb(['answer', 'fix-login', ...line], from('butler'))).toMatchObject({
        exit: EXIT_USAGE,
        text: expect.stringContaining('--ask')
      })
    expect(ran).toEqual([])
  })

  // CC§5
  it('a copy that runs in the background with no tab open is listed by what it does there, never as closed', async () => {
    for (const [status, words] of [
      ['working', 'working'],
      ['approval', 'asking the owner a question'],
      ['waiting', 'finished its turn']
    ] as const) {
      const copy = row('copy', { title: '⑂ try it', inBackground: { status } })
      const listed = [...rows, ...sidebar([[OTHER_WS, [copy]]])]
      const { verb } = harness(live, {}, [], conducting({ sidebar: listed }))
      const { text } = await verb(['list'], from('butler'))
      expect(text.split('\n').find((line) => line.startsWith('⑂ try it'))).toContain(`· ${words} ·`)
    }
  })

  // CODEX§21
  it('a conversation a tab moved away from while it works is listed as working or asking, never as closed, and an answer to it is refused, saying no tab shows it, and reaches no dialog', async () => {
    const LEFT = 'codex:local:left'
    const listed = [
      ...rows,
      ...sidebar([[OTHER_WS, [row(LEFT, { backendId: 'codex', title: 'left-fix' })]]])
    ]
    const withLeft = (status: 'working' | 'approval') =>
      harness(
        live.map((s) =>
          s.tabId === 'cx' ? { ...s, unseen: [{ sessionId: LEFT, title: 'left-fix', status }] } : s
        ),
        {},
        [],
        conducting({ sidebar: listed })
      )
    const lineOf = async (status: 'working' | 'approval') =>
      (await withLeft(status).verb(['list'], from('butler'))).text
        .split('\n')
        .find((line) => line.startsWith('left-fix'))
    expect(await lineOf('working')).toContain('· working ·')
    expect(await lineOf('approval')).toContain('· asking the owner a question ·')

    const h = withLeft('approval')
    const refused = await h.verb(['answer', 'left-fix', 'yes'], from('butler'))
    expect(refused.exit).not.toBe(0)
    expect(refused.text).toContain('no tab shows it now')
    expect(h.answers).toEqual([])
  })

  it('answer with other words to an approval sends them as the caller’s own message once Koloft says the no is in; when they did not go, the refusal says the no went in and names no keys to press', async () => {
    const h = harness(
      live,
      {},
      [],
      conducting({
        bypass: ['butler'],
        waitingAsk: () => asksToRun('npm install'),
        answer: (tab, reply, sayAsItsOwnMessage) =>
          tab === 'fix' ? sayAsItsOwnMessage(reply) : NO_TAKEN_WORDS_NOT_SENT
      })
    )
    expect((await answersWhatItAsks(h, 'fix-login', ['!npm', 'is', 'banned'], 'butler')).text).toBe(
      'Answered fix-login.'
    )
    expect(h.lines).toEqual([
      {
        tabId: 'fix',
        line: crossSessionLine('bypass', ownerSays('!npm is banned'), 'koloft-session-1')
      }
    ])
    expect((await answersWhatItAsks(h, CODEX_THREAD, ['use', 'pnpm'], 'butler')).text).toBe(
      `koloft session answer: docs-links: ${NO_TAKEN_WORDS_NOT_SENT}`
    )
  })

  it('what a session says to the words that followed a no is handed back to the session that answered, though the turn the no cut off ended first', async () => {
    const h: ReturnType<typeof harness> = harness(
      live,
      {},
      [],
      conducting({
        waitingAsk: () => asksToRun('npm install'),
        answer: (tab, reply, sayAsItsOwnMessage) => {
          h.turnEnded(tab, '')
          return sayAsItsOwnMessage(reply)
        }
      })
    )
    expect((await answersWhatItAsks(h, CODEX_THREAD, ['use', 'pnpm'], 'fix')).exit).toBe(0)
    h.turnEnded('cx', 'Switched to pnpm.', messagesAsRecordedBy(h, 'cx').at(-1)!)
    await vi.waitFor(() =>
      expect(h.lines.filter((l) => l.tabId === 'fix').map((l) => l.line)).toEqual([
        expect.stringContaining('Switched to pnpm.')
      ])
    )
  })

  const THE_WORDS = 'check the links'
  const HOLDS_THE_WORDS = `run the unit tests and ${THE_WORDS}`
  const UNFINISHED = 'I will install the tools first.'
  const CLAUDE_ASKS = { asker: 'Claude', tab: 'fix', ref: 'fix-login', other: 'cx' }
  const CODEX_ASKS = { asker: 'Codex', tab: 'cx', ref: CODEX_THREAD, other: 'fix' }
  const thirdSession = session('third', 'agy', { title: 'site-map', cwd: OTHER_WS })
  const saysNoWithWords = (): Partial<Conducting> => ({
    waitingAsk: () => asksToRun('npm install'),
    answer: (_tab, reply, sayAsItsOwnMessage) => sayAsItsOwnMessage(reply)
  })
  const repliesReach = (
    h: ReturnType<typeof harness>,
    tab: string,
    replies: string[]
  ): Promise<void> =>
    vi.waitFor(() =>
      expect(messagesAsRecordedBy(h, tab)).toEqual(
        replies.map((reply) => expect.stringContaining(`:) ${reply}`))
      )
    )

  // CODEX§17
  it.each(
    [CODEX_ASKS, CLAUDE_ASKS].flatMap((asks) => [
      { ...asks, waits: 'the same words the owner typed', by: 'the owner', words: THE_WORDS },
      {
        ...asks,
        waits: 'a message of the owner that holds them',
        by: 'the owner',
        words: HOLDS_THE_WORDS
      },
      {
        ...asks,
        waits: 'a message of a third session that holds them',
        by: 'third',
        words: HOLDS_THE_WORDS
      },
      {
        ...asks,
        waits: 'a message of the butler that holds them',
        by: 'butler',
        words: HOLDS_THE_WORDS
      },
      {
        ...asks,
        waits: 'an earlier one of its own that holds them',
        by: asks.other,
        words: HOLDS_THE_WORDS
      },
      {
        ...asks,
        waits: 'an earlier one of its own that begins with them',
        by: asks.other,
        words: `${THE_WORDS} and the title`
      }
    ])
  )(
    'a session that answered a $asker session’s approval with a no and some words is handed only what is said to those words, never the reply to the message that waited in front of them: $waits',
    async ({ tab, ref, other, by, words }) => {
      const h = harness([...live, thirdSession], {}, [], conducting(saysNoWithWords()))
      if (by !== 'the owner') expect((await h.verb(['send', ref, words], from(by))).exit).toBe(0)
      const waiting = by === 'the owner' ? words : messagesAsRecordedBy(h, tab).at(-1)!
      expect((await answersWhatItAsks(h, ref, [THE_WORDS], other)).exit).toBe(0)
      const itsWords = messagesAsRecordedBy(h, tab).at(-1)!
      expect(itsWords).not.toBe(waiting)
      h.turnEnded(tab, 'Not for the words.', waiting)
      h.turnEnded(tab, 'The links are fine.', itsWords)
      await repliesReach(h, other, ['The links are fine.'])
    }
  )

  // CODEX§17
  it.each(
    [CODEX_ASKS, CLAUDE_ASKS].flatMap((asks) =>
      [
        { ends: 'after the words went, with nothing said', unfinished: '' },
        { ends: 'after the words went, with unfinished text', unfinished: UNFINISHED }
      ].map((cut) => ({ ...asks, ...cut }))
    )
  )(
    'when the task a no cuts off in a $asker session holds the words that followed the no, and another message waits, the session that answered is handed only what is said to the words: the cut-off turn ends $ends',
    async ({ tab, ref, other, unfinished }) => {
      const h = harness(live, {}, [], conducting(saysNoWithWords()))
      expect((await answersWhatItAsks(h, ref, [THE_WORDS], other)).exit).toBe(0)
      h.turnEnded(tab, unfinished, `install the tools, then ${THE_WORDS}`, {
        cutShort: 'interrupted'
      })
      h.turnEnded(tab, 'Not for the words.', 'fix the title')
      h.turnEnded(tab, 'The links are fine.', messagesAsRecordedBy(h, tab).at(-1)!)
      await repliesReach(h, other, ['The links are fine.'])
    }
  )

  interface ButlerSaysNo {
    waits: string
    ownersMessage?: string
    itsMessage?: string
    goInLate?: true
    handed: string[]
  }
  it.each(
    [CODEX_ASKS, CLAUDE_ASKS].flatMap((asks): (typeof asks & ButlerSaysNo)[] => [
      {
        ...asks,
        waits: 'a message of the owner that holds those words waited in front of them',
        ownersMessage: HOLDS_THE_WORDS,
        handed: ['The links are fine.']
      },
      {
        ...asks,
        waits: 'a message of its own that holds those words waited in front of them',
        itsMessage: HOLDS_THE_WORDS,
        handed: ['The tests pass.', 'The links are fine.']
      },
      {
        ...asks,
        waits: 'a message of its own with exactly those words waited in front of them',
        itsMessage: THE_WORDS,
        handed: ['The tests pass.', 'The links are fine.']
      },
      {
        ...asks,
        waits: 'the words go in only after the turn on the owner’s message that waited',
        ownersMessage: 'fix the title',
        goInLate: true,
        handed: ['The links are fine.']
      }
    ])
  )(
    'the butler that answers a $asker session’s approval with a no and some words is handed the reply to each of its messages once, and is owed nothing more: $waits',
    async ({ tab, ref, ownersMessage, itsMessage, goInLate, handed }) => {
      const { opened, neverOpens: _, ...taking } = slowToOpen()
      const h = harness(live, {}, [], conducting({ ...saysNoWithWords(), ...taking }))
      if (!goInLate) opened()
      if (itsMessage) expect((await h.verb(['send', ref, itsMessage], from('butler'))).exit).toBe(0)
      const waiting = ownersMessage ?? messagesAsRecordedBy(h, tab).at(-1)!
      expect((await answersWhatItAsks(h, ref, [THE_WORDS], 'butler')).exit).toBe(0)
      if (goInLate) expect(messagesAsRecordedBy(h, tab)).toEqual([])
      h.turnEnded(tab, 'The tests pass.', waiting)
      expect(h.owesItsReply(tab)).toBe(true)
      opened()
      await vi.waitFor(() =>
        expect(messagesAsRecordedBy(h, tab).at(-1)).toContain(`:) ${THE_WORDS}`)
      )
      h.turnEnded(tab, 'The links are fine.', messagesAsRecordedBy(h, tab).at(-1)!)
      expect(h.owesItsReply(tab)).toBe(false)
      h.turnEnded(tab, 'Something later.', 'thanks')
      await repliesReach(h, 'butler', handed)
    }
  )

  const asksAndTakesKeys = (tab: string, ref: string) => {
    const backendId = live.find((s) => s.tabId === tab)!.backendId
    const typed: string[] = []
    let status!: SessionStatus
    const { agents, given } = agentsAsking(
      tempFolderGoneAfterTheTest('koloft-asks-'),
      () => backendId,
      {
        pendingApproval: () => (status === 'approval' ? { id: 7 } : undefined),
        showsDialogsClosing: () => true
      }
    )
    const asks = new SessionAsks({
      showsPromptBeforeBind: () => false,
      boundKey: () => ref,
      backendOf: () => backendId,
      status: () => status,
      awaitsInput: () => false,
      turnOver: () => status === 'waiting',
      type: async (_tab, keys) => typed.push(...keys) > 0,
      ownerTouchedSince: () => false,
      agents
    })
    const asksToInstall = (): void => {
      status = 'approval'
      if (backendId === 'claude')
        given(tab, { tool_name: 'Bash', tool_input: { command: 'npm install' } })
    }
    asksToInstall()
    const h = harness(
      live,
      {},
      [],
      conducting({
        waitingAsk: () => asks.askNow(tab),
        answer: (_tab, reply, sayAsItsOwnMessage, askId, itsWordsFollow) =>
          asks.answerSession(tab, reply, {
            byASession: true,
            askId,
            sayAsItsOwnMessage,
            itsWordsFollow
          })
      })
    )
    return {
      h,
      asksToInstall,
      keysWentIn: () => vi.waitFor(() => expect(typed).not.toEqual([])),
      dialogCloses: () => {
        status = 'working'
        asks.dialogGone(tab, false)
      },
      isIdle: () => void (status = 'waiting')
    }
  }

  // CC§14 CODEX§17
  it.each(
    [CODEX_ASKS, CLAUDE_ASKS].flatMap((asks) => [
      {
        ...asks,
        who: 'another session',
        answerer: asks.other,
        waits: HOLDS_THE_WORDS,
        handed: { [asks.other]: ['The links are fine.'], butler: ['Not for the words.'] }
      },
      {
        ...asks,
        who: 'the butler itself, with exactly the same words',
        answerer: 'butler',
        waits: THE_WORDS,
        handed: { butler: ['Not for the words.', 'The links are fine.'] }
      }
    ])
  )(
    'when the turn on the butler’s message that waited in a $asker session ends before the words that followed a no are sent, each sender is handed only what is said to its own words, once, and never the unfinished text of the task the no cut off: answered by $who',
    async ({ tab, ref, answerer, waits, handed }) => {
      const { h, keysWentIn, dialogCloses, isIdle } = asksAndTakesKeys(tab, ref)
      expect((await h.verb(['send', ref, waits], from('butler'))).exit).toBe(0)
      const waiting = messagesAsRecordedBy(h, tab).at(-1)!
      const answering = answersWhatItAsks(h, ref, [THE_WORDS], answerer)
      await keysWentIn()
      dialogCloses()
      h.turnEnded(tab, UNFINISHED, 'install the tools', { cutShort: 'interrupted' })
      h.turnEnded(tab, 'Not for the words.', waiting)
      isIdle()
      expect(messagesAsRecordedBy(h, tab)).toEqual([waiting])

      expect((await answering).exit).toBe(0)
      h.turnEnded(tab, 'The links are fine.', messagesAsRecordedBy(h, tab).at(-1)!)
      expect(h.owesItsReply(tab)).toBe(false)
      h.turnEnded(tab, 'Something later.', 'thanks')
      for (const [who, replies] of Object.entries(handed)) await repliesReach(h, who, replies)
    }
  )

  // CC§14 CODEX§3
  it.each(
    [CODEX_ASKS, CLAUDE_ASKS].flatMap((asks) => ['yes', 'no'].map((says) => ({ ...asks, says })))
  )(
    'a session that answered a $asker session’s approval with a plain $says is handed the reply of the turn that runs on, once, also when that turn ends before Koloft sees the answer taken',
    async ({ tab, ref, other, says }) => {
      const { h, keysWentIn, dialogCloses } = asksAndTakesKeys(tab, ref)
      const answering = answersWhatItAsks(h, ref, [says], other)
      await keysWentIn()
      h.turnEnded(tab, 'Went on.', 'typed by the owner')
      dialogCloses()
      expect((await answering).exit).toBe(0)
      h.turnEnded(tab, 'Something later.', 'thanks')
      await repliesReach(h, other, ['Went on.'])
    }
  )

  // CC§14 CODEX§3
  it.each([CODEX_ASKS, CLAUDE_ASKS])(
    'a session whose no went into a $asker session without its words, as that one asked again first, is handed the reply of the turn that runs on, once',
    async ({ tab, ref, other }) => {
      const { h, asksToInstall, keysWentIn, dialogCloses } = asksAndTakesKeys(tab, ref)
      const answering = answersWhatItAsks(h, ref, [THE_WORDS], other)
      await keysWentIn()
      dialogCloses()
      asksToInstall()
      expect((await answering).text).toContain(NO_TAKEN_WORDS_NOT_SENT)
      expect(messagesAsRecordedBy(h, tab)).toEqual([])
      h.turnEnded(tab, 'Went on.', 'typed by the owner')
      h.turnEnded(tab, 'Something later.', 'thanks')
      await repliesReach(h, other, ['Went on.'])
    }
  )

  it('a wordless turn that ended after the next one began leaves the reply a session owes the butler for an answered question to that next turn, handed over once; a wordless turn that took the butler’s message settles it with nothing, and when its end is heard late, another session that answered a question in the next turn is still handed the reply of that one, once', async () => {
    const h = harness(live, {}, [], conducting({ waitingAsk: () => asksToRun('npm test') }))
    const toButler = (): string[] => h.lines.filter((l) => l.tabId === 'butler').map((l) => l.line)

    expect((await answersWhatItAsks(h, 'fix-login', ['2'], 'butler')).exit).toBe(0)
    expect(h.turnEnded('fix', '', undefined, { endedAfterTheNextBegan: true })).toBe(false)
    expect(h.turnEnded('fix', 'All green.')).toBe(true)
    expect(h.turnEnded('fix', 'Something later.')).toBe(false)
    await vi.waitFor(() => expect(toButler()).toEqual([expect.stringContaining('All green.')]))

    expect((await h.verb(['send', 'fix-login', 'run', 'them again'], from('butler'))).exit).toBe(0)
    expect(h.turnEnded('fix', '', ownerSays('run them again'))).toBe(false)
    expect(h.turnEnded('fix', 'Something else.', ownerSays('run them again'))).toBe(false)

    expect((await h.verb(['send', 'fix-login', THE_WORDS], from('butler'))).exit).toBe(0)
    expect((await answersWhatItAsks(h, 'fix-login', ['2'], 'cx')).exit).toBe(0)
    const late = { endedAfterTheNextBegan: true }
    expect(h.turnEnded('fix', '', ownerSays(THE_WORDS), late)).toBe(false)
    h.turnEnded('fix', 'Picked option 2.', 'typed by the owner')
    expect(h.owesItsReply('fix')).toBe(false)
    h.turnEnded('fix', 'Something later.', 'thanks')
    await repliesReach(h, 'cx', ['Picked option 2.'])
    expect(toButler()).toHaveLength(1)
  })

  it('only the turn that took the butler’s message hands its reply over as the answer, once, also when it was already running and its end is heard after the next one began; never a turn the owner typed, one nobody typed, or one the owner asked after an Esc, whether its end is heard before or after the next one began', async () => {
    const h = harness(live, {}, [], conducting())
    expect((await h.verb(['send', 'fix-login', 'fix', 'the tests'], from('butler'))).exit).toBe(0)
    for (const endedAfterTheNextBegan of [false, true]) {
      for (const said of ['Set up the project notes', undefined])
        expect(h.turnEnded('fix', 'Not it.', said, { endedAfterTheNextBegan })).toBe(false)
      h.turnStopped('fix')
      expect(h.turnEnded('fix', 'Not it.', 'asked after the Esc', { endedAfterTheNextBegan })).toBe(
        false
      )
    }
    expect(
      h.turnEnded('fix', 'All green.', ['check the links', ownerSays('fix the tests')], {
        endedAfterTheNextBegan: true
      })
    ).toBe(true)
    expect(h.turnEnded('fix', 'Something later.', 'thanks')).toBe(false)
    await vi.waitFor(() =>
      expect(h.lines.filter((l) => l.tabId === 'butler').map((l) => l.line)).toEqual([
        expect.stringContaining('All green.')
      ])
    )
  })

  const FIX = { tab: 'fix', name: 'fix-login' }
  const CX = { tab: 'cx', name: CODEX_THREAD }
  const AG = { tab: 'ag', name: 'ag-id' }
  const agySession = session('ag', 'agy', { sessionId: 'ag-id', title: 'site-map' })
  const withAgy = [
    ...rows,
    ...sidebar([[OTHER_WS, [row('ag-id', { backendId: 'agy', running: true })]]])
  ]
  const LINKS = 'check the links'
  const TESTS = 'fix the tests'
  const THREE_LINES = 'fix:\nlinks\nmore'
  const ITS_BEGINNING_WITH_SPACES = `fix:${' '.repeat(THREE_LINES.length)}\nlinks`
  interface InARow {
    what: string
    to?: typeof FIX
    sent: string[]
    joinedByTheScreen?: true
    ownerHadHalfTyped?: string
    turns: { took: string[]; reports?: true; handed: boolean }[]
  }
  it.each<InARow>([
    {
      what: 'two to a Claude session, both waiting behind an older turn',
      sent: [LINKS, TESTS],
      turns: [
        { took: [], handed: false },
        { took: [LINKS], handed: true },
        { took: [TESTS], handed: true }
      ]
    },
    {
      what: 'two to a Codex session, both waiting behind an older turn',
      to: CX,
      sent: [LINKS, TESTS],
      turns: [
        { took: [], handed: false },
        { took: [LINKS], handed: true },
        { took: [TESTS], handed: true }
      ]
    },
    {
      what: 'the same words twice',
      sent: [LINKS, LINKS],
      turns: [
        { took: [LINKS], handed: true },
        { took: [LINKS], handed: true }
      ]
    },
    {
      what: 'a long one, then only its beginning',
      sent: [`${LINKS} and the title`, LINKS],
      turns: [
        { took: [`${LINKS} and the title`], handed: true },
        { took: [LINKS], handed: true }
      ]
    },
    {
      what: 'a long one, then its beginning with many spaces at a line end',
      sent: [THREE_LINES, ITS_BEGINNING_WITH_SPACES],
      turns: [
        { took: [THREE_LINES], handed: true },
        { took: [ITS_BEGINNING_WITH_SPACES], handed: true }
      ]
    },
    {
      what: 'two that one turn took',
      sent: [LINKS, TESTS],
      turns: [{ took: [LINKS, TESTS], handed: true }]
    },
    {
      what: 'two, the session itself reporting during its turn on the first',
      sent: [LINKS, TESTS],
      turns: [
        { took: [LINKS], reports: true, handed: false },
        { took: [TESTS], handed: true }
      ]
    },
    {
      what: 'two that one turn took, the session itself reporting during it',
      sent: [LINKS, TESTS],
      turns: [{ took: [LINKS, TESTS], reports: true, handed: false }]
    },
    {
      what: 'one, the session itself reporting during the older turn it waits behind',
      sent: [LINKS],
      turns: [
        { took: [], reports: true, handed: false },
        { took: [LINKS], handed: true }
      ]
    },
    {
      what: 'one typed into an Antigravity session, the owner’s half-typed words right behind it on its line',
      to: AG,
      sent: [LINKS],
      ownerHadHalfTyped: 'also fix the title',
      turns: [{ took: [LINKS], handed: true }]
    },
    ...[
      { agent: 'Claude', to: FIX },
      { agent: 'Codex', to: CX },
      { agent: 'Antigravity', to: AG }
    ].flatMap(({ agent, to }): InARow[] => [
      {
        what: `to ${agent}, two of several lines with spaces, empty lines and Windows line ends, each in its own turn`,
        to,
        sent: [SEVERAL_LINES, WINDOWS_LINES],
        turns: [
          { took: [SEVERAL_LINES], handed: true },
          { took: [WINDOWS_LINES], handed: true }
        ]
      },
      {
        what: `to ${agent}, the same two, that its screen joined by a line feed`,
        to,
        sent: [SEVERAL_LINES, WINDOWS_LINES],
        joinedByTheScreen: true,
        turns: [{ took: [SEVERAL_LINES, WINDOWS_LINES], handed: true }]
      }
    ])
  ])(
    'messages the butler sends a session in a row each have the reply of the turn that took them handed over, once, unless the session itself reported during that turn: $what',
    async ({ to = FIX, sent, joinedByTheScreen, ownerHadHalfTyped = '', turns }) => {
      const h = harness([...live, agySession], {}, [], conducting({ sidebar: withAgy }))
      for (const words of sent)
        expect((await h.verb(['send', to.name, words], from('butler'))).exit).toBe(0)
      const recorded = messagesAsRecordedBy(h, to.tab)
      expect(recorded).toHaveLength(sent.length)
      const asRecorded = (words: string): string => recorded[sent.indexOf(words)]
      const handed: boolean[] = []
      for (const { took, reports } of turns) {
        if (reports)
          expect((await h.verb(['send', 'cond-id', 'My own report.'], from(to.tab))).exit).toBe(0)
        const messages = took.map((words) => `${asRecorded(words)}${ownerHadHalfTyped}`)
        const said = joinedByTheScreen ? messages.join('\n') : messages
        handed.push(h.turnEnded(to.tab, 'Done.', took.length ? said : 'typed by the owner'))
      }
      expect(handed).toEqual(turns.map((turn) => turn.handed))
      expect(h.owesItsReply(to.tab)).toBe(false)
      expect(h.turnEnded(to.tab, 'Something later.', recorded)).toBe(false)
    }
  )

  it.each([
    { ending: 'spaces', blanks: '  ' },
    { ending: 'an empty line', blanks: '\n\n' }
  ])(
    'a message of the butler that ends in $ending, handed over again to a Claude session, still has its reply handed to the butler',
    async ({ blanks }) => {
      const h = harness(live, {}, [], conducting())
      const message = `${ownerSays(LINKS)}${blanks}`
      h.handedOverAgain('fix', message)
      const recorded = asClaudeRecordsIt(crossSessionLine('bypass', message, 'koloft-session-1'))
      expect(h.turnEnded('fix', 'Links are fine.', recorded)).toBe(true)
    }
  )

  const helper = session('helper', 'claude', { title: 'link-helper', cwd: BUTLER_FOLDER })
  const lead = session('lead', 'claude', { title: 'Lead' })
  const withHelperAndLead = [
    ...withAgy,
    ...sidebar([
      [BUTLER_FOLDER, [row('helper-session', { title: 'link-helper', running: true })]],
      [WS, [row('lead-session', { title: 'Lead', running: true })]]
    ])
  ]
  const everyKindOfReceiver = SESSION_BACKENDS.flatMap((backend) =>
    (['local', 'ssh'] as const).map((host) => ({
      kind: `${backend} ${host}`,
      receiver: session('b', backend, {
        title: 'receiver',
        status: 'working',
        host,
        ...(host === 'ssh' && { remote: { host: 'box' } })
      })
    }))
  )
  const aCodexReceiver = everyKindOfReceiver.find(({ kind }) => kind === 'codex local')!
  const receiverAmong = (receiver: SessionInfo, over: Partial<Conducting> = {}): Conducting =>
    conducting({
      sidebar: [
        ...withHelperAndLead,
        ...sidebar([
          [
            WS,
            [
              row(receiver.sessionId, {
                title: receiver.title,
                backendId: receiver.backendId,
                host: receiver.host,
                running: true
              })
            ]
          ]
        ])
      ],
      ...over
    })

  it.each(
    everyKindOfReceiver.flatMap((to) =>
      [
        { by: 'a yes or a no alone', says: ['no'], words: false },
        { by: 'a no and some words', says: ['use', 'pnpm'], words: true },
        { by: 'keys', says: ['Enter'], words: false }
      ].map((answer) => ({ ...to, ...answer }))
    )
  )(
    'when another session answers the approval that the butler’s message waits behind, the butler is handed the reply to its message and the other session the one it is owed, each once: $kind, $by',
    async ({ receiver, by, says, words }) => {
      const { tabId } = receiver
      const h = harness(
        [...live, lead, receiver],
        {},
        [],
        receiverAmong(receiver, {
          asking: [tabId],
          waitingAsk: () => asksToRun('npm install'),
          answer: (_tab, reply, sayAsItsOwnMessage) =>
            words ? sayAsItsOwnMessage(reply) : undefined
        })
      )
      expect((await h.verb(['send', 'receiver', LINKS], from('butler'))).exit).toBe(0)
      const answered =
        by === 'keys'
          ? await h.verb(['keys', 'receiver', ...says], from('lead'))
          : await answersWhatItAsks(h, 'receiver', says, 'lead')
      expect(answered.exit).toBe(0)
      const [waiting, itsWords] = messagesAsRecordedBy(h, tabId)
      if (words) {
        h.turnEnded(tabId, 'The links are fine.', waiting)
        h.turnEnded(tabId, 'Went on.', itsWords)
      } else {
        h.turnEnded(tabId, 'Went on.', 'typed by the owner')
        h.turnEnded(tabId, 'The links are fine.', waiting)
      }
      expect(h.owesItsReply(tabId)).toBe(false)
      h.turnEnded(tabId, 'Something later.', 'thanks')
      await repliesReach(h, 'butler', ['The links are fine.'])
      await repliesReach(h, 'lead', ['Went on.'])
    }
  )

  interface TwoSenders {
    what: string
    turns: { took: string[]; reportsTo?: string; reply: string }[]
    butler: string[]
    helper: string[]
  }
  const EACH_ITS_OWN_TURN: TwoSenders = {
    what: 'each in a turn of its own',
    turns: [
      { took: [LINKS], reply: 'Links are fine.' },
      { took: [TESTS], reply: 'All green.' }
    ],
    butler: ['Links are fine.'],
    helper: ['All green.']
  }
  it.each([
    ...everyKindOfReceiver.map((to) => ({ ...to, ...EACH_ITS_OWN_TURN })),
    ...[
      {
        what: 'one turn took both',
        turns: [{ took: [LINKS, TESTS], reply: 'Both done.' }],
        butler: ['Both done.'],
        helper: ['Both done.']
      },
      {
        what: 'one turn took both and the session reported to the helper itself',
        turns: [{ took: [LINKS, TESTS], reportsTo: 'helper-session', reply: 'Both done.' }],
        butler: ['Both done.'],
        helper: ['My own report.']
      }
    ].map((taken: TwoSenders) => ({ ...aCodexReceiver, ...taken }))
  ])(
    'when the butler and then a helper of its write to one session, each is handed the reply of the turn that took its own message, once, unless the session itself reported to that one: $kind, $what',
    async ({ receiver, turns, butler, helper: toTheHelper }) => {
      const { tabId } = receiver
      const h = harness([...live, helper, receiver], {}, [], receiverAmong(receiver))
      expect((await h.verb(['send', 'receiver', LINKS], from('butler'))).exit).toBe(0)
      expect((await h.verb(['send', 'receiver', TESTS], from('helper'))).exit).toBe(0)
      const recorded = messagesAsRecordedBy(h, tabId)
      for (const { took, reportsTo, reply } of turns) {
        if (reportsTo)
          expect((await h.verb(['send', reportsTo, 'My own report.'], from(tabId))).exit).toBe(0)
        h.turnEnded(
          tabId,
          reply,
          took.map((words) => recorded[[LINKS, TESTS].indexOf(words)])
        )
      }
      expect(h.owesItsReply(tabId)).toBe(false)
      h.turnEnded(tabId, 'Something later.', 'thanks')
      await repliesReach(h, 'butler', butler)
      await repliesReach(h, 'helper', toTheHelper)
    }
  )

  it.each([
    { other: 'helper', does: 'writes too', words: ownerSays(TESTS) },
    { other: 'lead', does: 'answers its approval with words', words: sessionSays(lead, TESTS) }
  ])(
    'when the messages of two senders wait in a session that restarts, and the second is handed over again only after the turn that took the butler’s, each sender is handed the reply to its own, once, and the session then owes nothing: after the butler, $other $does',
    async ({ other, words }) => {
      const receiver = session('b', 'claude', { title: 'receiver', status: 'working' })
      const h = harness(
        [...live, helper, lead, receiver],
        {},
        [],
        receiverAmong(receiver, saysNoWithWords())
      )
      expect((await h.verb(['send', 'receiver', LINKS], from('butler'))).exit).toBe(0)
      const spoke =
        other === 'helper'
          ? await h.verb(['send', 'receiver', TESTS], from(other))
          : await answersWhatItAsks(h, 'receiver', [TESTS], other)
      expect(spoke.exit).toBe(0)
      receiver.tabId = 'b-restarted'
      h.moveTab('b', receiver.tabId)
      h.handedOverAgain(receiver.tabId, ownerSays(LINKS))
      h.turnEnded(receiver.tabId, 'Links are fine.', ownerSays(LINKS))
      h.handedOverAgain(receiver.tabId, words)
      h.turnEnded(receiver.tabId, 'All green.', words)
      expect(h.owesItsReply(receiver.tabId)).toBe(false)
      h.turnEnded(receiver.tabId, 'Something later.', 'thanks')
      await repliesReach(h, 'butler', ['Links are fine.'])
      await repliesReach(h, other, ['All green.'])
    }
  )

  it.each([
    { starter: 'lead', other: 'butler', does: 'writes, which that turn takes too' },
    { starter: 'butler', other: 'helper', does: 'writes, which that turn takes too' },
    { starter: 'butler', other: 'helper', does: 'writes, which waits for the next turn' },
    { starter: 'lead', other: 'butler', does: 'answers its approval' },
    { starter: 'butler', other: 'lead', does: 'answers its approval' }
  ])(
    'the session that started another with koloft session new is handed its first reply, once, also when somebody else speaks to it in that first turn, who is handed the reply it is owed: $starter started it and $other $does',
    async ({ starter, other, does }) => {
      const started = session('new-tab', 'claude', {
        sessionId: 'new-id',
        title: 'new-work',
        status: 'working'
      })
      const h = harness(
        [...live, lead, helper, started],
        {},
        [],
        receiverAmong(started, { waitingAsk: () => asksToRun('npm install') })
      )
      const task = ['new', ...PICKED, '--workspace', WS, '--', LINKS]
      expect((await h.verb(task, from(starter))).exit).toBe(0)
      h.startedSessions.bound('new-tab', 'new-id')
      const spoke = does.startsWith('writes')
        ? await h.verb(['send', 'new-work', TESTS], from(other))
        : await answersWhatItAsks(h, 'new-work', ['yes'], other)
      expect(spoke.exit).toBe(0)
      const written = messagesAsRecordedBy(h, 'new-tab')
      const waits = does.endsWith('next turn')
      h.turnEnded('new-tab', 'Links are fine.', waits ? LINKS : [LINKS, ...written])
      if (waits) h.turnEnded('new-tab', 'All green.', written)
      expect(h.owesItsReply('new-tab')).toBe(false)
      await repliesReach(h, starter, ['Links are fine.'])
      await repliesReach(h, other, [waits ? 'All green.' : 'Links are fine.'])
    }
  )

  // CC§14 CODEX§3
  it.each(
    [
      { starter: 'lead', answerer: 'butler' },
      { starter: 'butler', answerer: 'lead' },
      { starter: 'lead', answerer: 'lead' },
      { starter: 'butler', answerer: 'butler' }
    ].flatMap((who) => ['first', 'second'].map((cutOff) => ({ ...who, cutOff })))
  )(
    'when a no with some words cuts off a turn of a session that another started with koloft session new, its unfinished text is never handed to the session that answered, which gets what is said to its words, once; the one that started it gets that text only when another answers in the turn on its own task, once: $starter started it, $answerer answers in its $cutOff turn',
    async ({ starter, answerer, cutOff }) => {
      const started = session('new-tab', 'claude', {
        sessionId: 'new-id',
        title: 'new-work',
        status: 'working'
      })
      let theCutOffTurnCounts: boolean | undefined
      const h: ReturnType<typeof harness> = harness(
        [...live, lead, started],
        {},
        [],
        receiverAmong(started, {
          waitingAsk: () => asksToRun('npm install'),
          answer: (tab, reply, sayAsItsOwnMessage, _askId, itsWordsFollow) => {
            itsWordsFollow!()
            theCutOffTurnCounts = h.turnEnded(tab, UNFINISHED, LINKS, { cutShort: 'interrupted' })
            return sayAsItsOwnMessage(reply)
          }
        })
      )
      const task = ['new', ...PICKED, '--workspace', WS, '--', LINKS]
      expect((await h.verb(task, from(starter))).exit).toBe(0)
      h.startedSessions.bound('new-tab', 'new-id')
      const before = cutOff === 'second' ? ['Links are fine.'] : []
      for (const reply of before) h.turnEnded('new-tab', reply, LINKS)
      expect((await answersWhatItAsks(h, 'new-work', [TESTS], answerer)).exit).toBe(0)
      expect(theCutOffTurnCounts).toBe(true)

      h.turnEnded('new-tab', 'All green.', messagesAsRecordedBy(h, 'new-tab').at(-1)!)
      expect(h.owesItsReply('new-tab')).toBe(false)
      if (starter === answerer) return repliesReach(h, starter, [...before, 'All green.'])
      await repliesReach(h, answerer, ['All green.'])
      await repliesReach(h, starter, cutOff === 'first' ? [UNFINISHED] : before)
    }
  )

  it.each([
    { butlers: 'the butler kept its conversation', idWhenItWrites: 'cond-id' },
    { butlers: 'the butler ran /clear before it wrote', idWhenItWrites: 'cond-after-clear' }
  ])(
    'a session the butler started that reports to it with its agent’s own message tool, in a turn that took a message of the butler too, does not have its reply handed to the butler as well, while a helper whose message that turn took and a session that answered its approval are each handed its reply, once; the butler’s next message is answered as usual: $butlers',
    async ({ idWhenItWrites }) => {
      const butler = { ...live[0] }
      const started = session('new-tab', 'claude', {
        sessionId: 'new-id',
        title: 'new-work',
        status: 'working'
      })
      const h = harness(
        [butler, ...live.slice(1), lead, helper, started],
        {},
        [],
        receiverAmong(started, {
          waitingAsk: () => asksToRun('npm install'),
          conductors: { 'cond-id': conductorTarget({}), 'cond-after-clear': conductorTarget({}) }
        })
      )
      const send = async (words: string, who: string): Promise<void> =>
        expect((await h.verb(['send', 'new-work', words], from(who))).exit).toBe(0)
      const task = ['new', ...PICKED, '--workspace', WS, '--', LINKS]
      expect((await h.verb(task, from('butler'))).exit).toBe(0)
      h.startedSessions.bound('new-tab', 'new-id')
      butler.sessionId = idWhenItWrites
      await send(TESTS, 'butler')
      await send('fix the title', 'helper')
      expect((await answersWhatItAsks(h, 'new-work', ['yes'], 'lead')).exit).toBe(0)
      const taken = messagesAsRecordedBy(h, 'new-tab')
      h.sentItself('butler', 'new-id')

      expect(h.turnEnded('new-tab', 'All done.', [LINKS, ...taken])).toBe(true)
      expect(h.owesItsReply('new-tab')).toBe(false)
      expect(h.turnEnded('new-tab', 'Something later.', 'thanks')).toBe(false)

      await send('ship it', 'butler')
      expect(h.turnEnded('new-tab', 'Shipped.', ownerSays('ship it'))).toBe(true)
      await repliesReach(h, 'butler', ['Shipped.'])
      await repliesReach(h, 'helper', ['All done.'])
      await repliesReach(h, 'lead', ['All done.'])
    }
  )

  const neverTakesAMessage = {
    'never gets open': slowToOpen,
    'stays busy': (): Pick<ReturnType<typeof slowToOpen>, 'ready' | 'neverOpens'> => {
      let giveUp!: () => void
      const stillBusy = new Promise<boolean>((done) => (giveUp = () => done(false)))
      return {
        ready: (_tab, turnEnded, ms) => !turnEnded || (ms > 0 && stillBusy),
        neverOpens: giveUp
      }
    }
  }
  it.each(
    ['butler', 'lead'].flatMap((who) => [
      { who, to: FIX, how: 'never gets open' as const },
      { who, to: CX, how: 'never gets open' as const },
      { who, to: AG, how: 'never gets open' as const },
      { who, to: AG, how: 'stays busy' as const }
    ])
  )(
    'words given with a no that a session was to get once it is ready, and never can, leave it owing no reply to them: given by $who to $to.tab, which $how',
    async ({ who, to, how }) => {
      const { neverOpens, ...taking } = neverTakesAMessage[how]()
      const h = harness(
        [...live, agySession, lead],
        {},
        [],
        conducting({ ...saysNoWithWords(), ...taking, sidebar: withHelperAndLead })
      )
      expect((await answersWhatItAsks(h, to.name, ['use', 'pnpm'], who)).exit).toBe(0)
      expect(h.owesItsReply(to.tab)).toBe(true)
      neverOpens()
      await vi.waitFor(() => expect(h.undelivered).toMatchObject([{ callerTab: who }]))
      expect(h.owesItsReply(to.tab)).toBe(false)
    }
  )

  it('the butler that sends a message to a session still in its turn on the task the butler started it with is handed the reply to the task and the answer to the message, each once', async () => {
    const started = session('new-tab', 'claude', { sessionId: 'new-id', title: 'new-work' })
    const h = harness(
      [...live, started],
      {},
      [],
      conducting({
        sidebar: sidebar([[WS, [row('new-id', { title: 'new-work', running: true })]]])
      })
    )
    const task = ['new', ...PICKED, '--workspace', WS, '--', LINKS]
    expect((await h.verb(task, from('butler'))).exit).toBe(0)
    expect((await h.verb(['send', 'new-work', TESTS], from('butler'))).exit).toBe(0)
    h.turnEnded('new-tab', 'Links are fine.', LINKS, { endedAfterTheNextBegan: true })
    h.turnEnded('new-tab', 'All green.', ownerSays(TESTS))
    await vi.waitFor(() =>
      expect(h.lines.filter((l) => l.tabId === 'butler').map((l) => l.line)).toEqual([
        expect.stringContaining('Links are fine.'),
        expect.stringContaining('All green.')
      ])
    )
  })

  it('the butler that sends a message to a session asking a question, then answers the question, is handed the reply of the turn that asked and the answer to the message, each once', async () => {
    const h = harness(
      live,
      {},
      [],
      conducting({ asking: ['fix'], waitingAsk: () => asksToRun('npm test') })
    )
    expect((await h.verb(['send', 'fix-login', TESTS], from('butler'))).exit).toBe(0)
    expect((await answersWhatItAsks(h, 'fix-login', ['2'], 'butler')).exit).toBe(0)
    expect(h.turnEnded('fix', 'Picked option 2.', 'typed by the owner')).toBe(true)
    expect(h.turnEnded('fix', 'All green.', ownerSays(TESTS))).toBe(true)
    expect(h.turnEnded('fix', 'Something later.', 'thanks')).toBe(false)
  })

  it('command hands one slash command to Koloft for any session, in any workspace, or for the caller itself with "me"', async () => {
    const h = harness(live, {}, [], conducting())
    expect(
      (await h.verb(['command', 'fix-login', '/compact', 'keep', 'the', 'plan'], from('butler')))
        .text
    ).toBe('Typing /compact keep the plan into fix-login.')
    expect((await h.verb(['command', 'me', '/clear'], from('butler'))).exit).toBe(0)
    expect((await h.verb(['command', 'Alfred', '/context'], from('butler'))).exit).toBe(0)
    expect((await h.verb(['command', 'site-build', '/clear'], from('fix'))).exit).toBe(0)
    expect((await h.verb(['command', 'me', '/compact'], from('fix'))).exit).toBe(0)
    expect(h.commands).toEqual([
      { callerTab: 'butler', key: 'fix-id', text: '/compact keep the plan' },
      { callerTab: 'butler', key: 'butler', text: '/clear' },
      { callerTab: 'butler', key: 'butler', text: '/context' },
      { callerTab: 'fix', key: 'site-id', text: '/clear' },
      { callerTab: 'fix', key: 'fix-id', text: '/compact' }
    ])
  })

  it('what a command printed is handed back to the session that ran it as a message from Koloft, for a Claude and a Codex caller', async () => {
    const h = harness(live, {}, [], conducting())
    await h.verb(['command', 'site-build', '/context'], from('fix'))
    await h.verb(['command', 'fix-login', '/compact'], from('cx'))
    h.tells[0]('Context: 12% used')
    h.tells[1]('Compacted.')
    await vi.waitFor(() => {
      expect(h.lines.find((l) => l.tabId === 'fix')?.line).toContain(
        '(From Koloft:) Context: 12% used'
      )
      expect(h.queued).toContainEqual(
        expect.objectContaining({ tabId: 'cx', text: '(From Koloft:) Compacted.' })
      )
    })
    expect(h.undelivered).toEqual([])
  })

  it('command refuses text that is not a slash command', async () => {
    const h = harness(live, {}, [], conducting())
    expect(await h.verb(['command', 'fix-login', 'compact'], from('butler'))).toMatchObject({
      exit: EXIT_USAGE
    })
    expect(await h.verb(['command', 'fix-login', 'compact'], from('cx'))).toMatchObject({
      exit: EXIT_USAGE
    })
    expect(h.commands).toEqual([])
  })

  it('screen prints an open session’s terminal without its blank edges, and says why it cannot when it cannot', async () => {
    const h = harness(live, {}, [], conducting())
    expect((await h.verb(['screen', 'fix-login'], from('butler'))).text).toBe(
      'The screen of fix-login right now:\n```\n$ ls\na.txt\n```'
    )
    expect((await h.verb(['screen', 'old-work'], from('butler'))).text).toContain('is not open')
    expect((await h.verb(['screen', 'me'], from('butler'))).text).toBe('you: no window')
  })

  it('keys presses named keys, in any case, and types every other word as it is, in order, into an open session, and touches it; a closed session, the caller itself and no keys are refused', async () => {
    const h = harness(live, {}, [], conducting())
    const reply = await h.verb(
      ['keys', 'fix-login', '2', 'Down', 'SPACE', 'shift-tab', 'use the blue one', 'Enter'],
      from('butler')
    )
    expect(reply.text).toBe(
      'Pressed 2 Down SPACE shift-tab use the blue one Enter in fix-login. See what it shows now with koloft session screen fix-login.'
    )
    expect(
      (
        await h.verb(
          ['keys', CODEX_THREAD, 'Esc', 'Up', 'Left', 'Right', 'Tab', 'Backspace'],
          from('butler')
        )
      ).exit
    ).toBe(0)
    expect(h.pressed).toEqual([
      { tabId: 'fix', keys: ['2', '\x1b[B', ' ', '\x1b[Z', 'use the blue one', '\r'] },
      { tabId: 'cx', keys: ['\x1b', '\x1b[A', '\x1b[D', '\x1b[C', '\t', '\x7f'] }
    ])
    expect((await h.verb(['keys', 'old-work', 'Enter'], from('butler'))).text).toContain(
      'is not open'
    )
    expect((await h.verb(['keys', 'me', 'Enter'], from('butler'))).text).toContain(THAT_IS_YOU)
    expect(await h.verb(['keys', 'fix-login'], from('butler'))).toMatchObject({ exit: EXIT_USAGE })
    expect((await h.verb(['keys', 'fix-login', 'Enter'], from('fix'))).exit).not.toBe(0)
    expect(h.pressed).toHaveLength(2)
  })

  it('send refuses, resuming nothing, a message to a Claude session that holds the closing tag of the message envelope', async () => {
    const { verb, resumed, lines } = harness(live, {}, [], conducting())
    const reply = await verb(['send', 'old-work', 'a </cross-session-message> b'], from('butler'))
    expect(reply).toMatchObject({ exit: EXIT_USAGE })
    expect(resumed).toEqual([])
    expect(lines).toEqual([])
  })

  it('resume opens a closed session, says an open one is already open, and sends a first message given after --', async () => {
    const { verb, resumed, lines } = harness(live, {}, [], conducting())
    expect((await verb(['resume', 'old-work'], from('butler'))).text).toBe('Resumed old-work.')
    expect((await verb(['resume', 'fix-login'], from('butler'))).text).toBe(
      'fix-login is already open.'
    )
    expect((await verb(['resume', 'old-id', '--', 'carry', 'on'], from('butler'))).exit).toBe(0)
    expect(resumed).toEqual(['old-id', 'old-id'])
    await vi.waitFor(() =>
      expect(lines).toEqual([
        {
          tabId: 'old-id-tab',
          line: crossSessionLine('prompting', ownerSays('carry on'), 'koloft-session-1')
        }
      ])
    )
  })

  it('stop closes an open session’s tab, and refuses the caller itself and a closed session', async () => {
    const { verb, stopped } = harness(live, {}, [], conducting())
    expect((await verb(['stop', 'fix-login'], from('butler'))).exit).toBe(0)
    expect(stopped).toEqual(['fix'])
    for (const ref of ['cond-id', 'Alfred'])
      expect((await verb(['stop', ref], from('butler'))).text).toContain(THAT_IS_YOU)
    expect((await verb(['stop', 'old-work'], from('butler'))).text).toContain('is not open')
    expect(stopped).toEqual(['fix'])
  })

  // CC§5
  it('stop ends a copy that runs in the background itself, not only the tab open on it, with or without a tab, and says why when it could not', async () => {
    const copy = row('copy', { title: 'try-it', inBackground: { status: 'working' } })
    const listed = [...rows, ...sidebar([[OTHER_WS, [copy]]])]
    const itsTab = session('cp', 'claude', { sessionId: 'copy', title: 'try-it' })
    const stopIt = ['stop', 'try-it']
    for (const open of [live, [...live, itsTab]]) {
      const h = harness(open, {}, [], conducting({ sidebar: listed }))
      expect(await h.verb(stopIt, from('butler'))).toMatchObject({
        exit: 0,
        text: expect.stringContaining('Stopped try-it')
      })
      expect(h.stoppedInBackground).toEqual(['copy'])
      expect(h.stopped).toEqual([])

      const cannotStopInBackground = 'Koloft could not stop this session.'
      const fails = harness(open, {}, [], conducting({ sidebar: listed, cannotStopInBackground }))
      const refusal = await fails.verb(stopIt, from('butler'))
      expect(refusal.exit).not.toBe(0)
      expect(refusal.text).toContain(cannotStopInBackground)
    }
  })

  const WAITS_LONG_ENOUGH_FOR_A_MESSAGE_MS = 60_000
  const ENDED_CODEX = `codex:local:${OTHER_THREAD}`
  const ended = (sessionId: string, backendId: BackendId, title: string): ClosableSession => ({
    sessionId,
    backendId,
    title,
    treeRoot: WS
  })
  const ENDED = [
    ended('old-id', 'claude', 'old-work'),
    ended(ENDED_CODEX, 'codex', 'docs-check'),
    ended('api-old', 'claude', 'api-old'),
    ended('site-id', 'claude', 'site-build')
  ]

  it('close takes a session on this computer or another machine, Claude or Codex, ended or open, in any workspace, off the list, and refuses, closing nothing, the open butler', async () => {
    const withEnded = sidebar([
      [
        WS,
        [
          row('fix-id', { running: true }),
          row('old-id', { title: 'old-work' }),
          row(ENDED_CODEX, { backendId: 'codex', nativeSessionId: OTHER_THREAD })
        ]
      ],
      ['ssh://box/srv/api', [row('api-old', { title: 'api-old', host: 'ssh' })]],
      [OTHER_WS, [row('site-id', { title: 'site-build' })]],
      ['/conductors/global', [row('cond-id', { title: 'Alfred', running: true })]]
    ])
    const { verb, closed } = harness(live, {}, [], conducting({ sidebar: withEnded }), ENDED)
    expect((await verb(['close', 'old-work'], from('butler'))).exit).toBe(0)
    expect((await verb(['close', OTHER_THREAD], from('butler'))).exit).toBe(0)
    expect(closed).toEqual(['old-id', ENDED_CODEX])
    expect((await verb(['close', 'api-old'], from('butler'))).exit).toBe(0)
    expect((await verb(['close', 'Alfred'], from('fix'))).text).toContain('is the butler')
    expect(closed).toEqual(['old-id', ENDED_CODEX, 'api-old'])
    expect((await verb(['close', 'fix-login'], from('butler'))).exit).toBe(0)
    expect((await verb(['close', 'site-build'], from('butler'))).exit).toBe(0)
    expect((await verb(['close'], from('butler'))).exit).toBe(0)
    expect(closed).toEqual(['old-id', ENDED_CODEX, 'api-old', 'fix-id', 'site-id', 'cond-id'])
  })

  it('close from the butler closes nothing and lists what is left when an ended session’s worktree holds work', async () => {
    const left = ['Changes not committed:\n?? notes.md']
    const { verb, closed } = harness(live, {}, left, conducting(), ENDED)
    const reply = await verb(['close', 'old-work'], from('butler'))
    expect(reply.exit).not.toBe(0)
    expect(reply.text).toContain(left[0])
    expect(closed).toEqual([])
  })

  it('a close the butler asks for that takes too long is answered that it is not closed yet, and how it ended then reaches the butler once, as a message from Koloft', async () => {
    vi.useFakeTimers()
    try {
      let end!: (why?: string) => void
      const h = harness(
        live,
        {},
        [],
        {
          ...conducting(),
          whyItWasNotClosed: () => new Promise((ended) => (end = ended))
        },
        ENDED
      )
      const reply = h.verb(['close', 'old-work'], from('butler'))
      await vi.advanceTimersByTimeAsync(A_CLOSE_IS_ANSWERED_WITHIN_MS)
      expect((await reply).exit).not.toBe(0)
      expect((await reply).text).toContain('is not closed yet')
      expect(h.aMessageIsOnItsWay('butler')).toBe(true)

      end('Koloft could not finish closing old-work.')
      await vi.advanceTimersByTimeAsync(WAITS_LONG_ENOUGH_FOR_A_MESSAGE_MS)
      expect(h.aMessageIsOnItsWay('butler')).toBe(false)
      expect(h.lines).toEqual([
        expect.objectContaining({
          tabId: 'butler',
          line: expect.stringContaining('Koloft could not finish closing old-work.')
        })
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('a session that is not the butler sees, stops, resumes, picks --backend and messages a closed session in another workspace, its message marked as from that session, never as the owner’s', async () => {
    const { verb, stopped, resumed, launched, lines } = harness(live, {}, [], conducting())
    expect((await verb(['screen', 'fix-login'], from('cx'))).text).toBe(
      'The screen of fix-login right now:\n```\n$ ls\na.txt\n```'
    )
    expect((await verb(['stop', 'api-fix'], from('fix'))).exit).toBe(0)
    expect((await verb(['resume', 'old-work'], from('fix'))).text).toBe('Resumed old-work.')
    expect((await verb(['send', 'site-build', 'hi'], from('fix'))).text).toBe(
      'Will deliver when site-build is ready.'
    )
    expect(
      (await verb(['new', ...PICKED, '--backend', 'codex', '--', 'go'], from('fix'))).exit
    ).toBe(0)
    expect(stopped).toEqual(['api'])
    expect(launched.map((l) => [l.kind, l.cwd])).toEqual([['codex', WS]])
    await vi.waitFor(() =>
      expect(lines).toEqual([
        {
          tabId: 'site-id-tab',
          line: crossSessionLine(
            'prompting',
            '(From the session "fix-login", id fix-id:) hi',
            'koloft-session-1'
          )
        }
      ])
    )
    expect(resumed).toEqual(['old-id', 'site-id'])
  })

  it('new from the butler without --workspace starts a helper in its own folder, told the butler’s goals before the handover, and takes no worktree there', async () => {
    const { verb, launched } = harness(live, { 'cond-id': 'Alfred' }, [], conducting())
    const refused = await verb(['new', ...PICKED, '-w', 'x', '--', 'go'], from('butler'))
    expect(refused.exit).not.toBe(0)
    expect(refused.text).toContain('--workspace')
    expect(launched).toEqual([])

    expect((await verb(['new', ...PICKED, '--', 'look into it'], from('butler'))).exit).toBe(0)
    expect(launched).toHaveLength(1)
    expect(launched[0].cwd).toBe(BUTLER_FOLDER)
    expect(launched[0].worktree).toBeUndefined()
    expect(launched[0].trustFolder).toBe(true)
    expect(launched[0].firstPrompt?.startsWith(BUTLER_HELPER_ROLE)).toBe(true)
    expect(launched[0].firstPrompt).toContain('koloft session send cond-id')
  })

  it('a helper the butler starts in its own folder takes the butler’s model layers, a session it starts in a workspace that workspace’s, and a helper handed over from ⌘P or Discord only Koloft’s', async () => {
    const h = harness(live, { 'cond-id': 'Alfred' }, [], conducting())
    await h.verb(['new', '--', 'look into it'], from('butler'))
    await h.verb(['new', '--workspace', WS, '--', 'fix it'], from('butler'))
    await h.startHelper(live[0], {
      prompt: 'Sort the inbox.',
      ownerWords: 'sort it',
      backend: 'codex'
    })
    expect(h.picksAsked).toEqual([
      { backend: 'claude', named: {}, from: { at: 'butler' } },
      { backend: 'claude', named: {}, from: { at: 'workspace', workspace: WS } },
      { backend: 'codex', named: {}, from: { at: 'koloft' } }
    ])
  })

  it('a helper handed over from ⌘P or Discord whose model no account can run starts nothing, and the hand-over is told why', async () => {
    const why = 'No Codex account has GPT-6-Nova (set in: Koloft settings)'
    const h = harness(
      live,
      { 'cond-id': 'Alfred' },
      [],
      conducting({
        pickFor: async () => ({ ok: false, why })
      })
    )
    const started = await h.startHelper(live[0], {
      prompt: 'Sort the inbox.',
      ownerWords: 'sort it',
      backend: 'codex'
    })
    expect(started).toEqual({ ok: false, error: why })
    expect(h.launched).toEqual([])
  })

  it('a helper the butler starts in its own folder, by koloft session new or from ⌘P, is told the butler’s goals, a blank line, then the handover, in its first prompt or, for Codex, in its role, and its folder is trusted; a helper there that starts another is told none and trusts nothing', async () => {
    const helper = session('helper', 'claude', { sessionId: 'helper-id', cwd: BUTLER_FOLDER })
    const h = harness([...live, helper], { 'cond-id': 'Alfred' }, [], conducting())
    await h.verb(['new', ...PICKED, '--', 'look into it'], from('butler'))
    await h.verb(['new', ...PICKED, '--backend', 'codex', '--', 'look into it'], from('butler'))
    await h.startHelper(live[0], {
      prompt: 'Sort the inbox.',
      ownerWords: 'sort it',
      backend: 'claude'
    })
    await h.verb(['new', ...PICKED, '--', 'dig deeper'], from('helper'))
    await h.startHelper(
      { ...live[0], tabId: 'butler-reopened' },
      { prompt: 'Sort the inbox.', ownerWords: 'sort it', backend: 'claude' }
    )
    await h.verb(['new', ...PICKED, '--backend', 'agy', '--', 'look into it'], from('butler'))
    const [byNew, codexByNew, byPalette, byHelper, afterAReopen, agyByNew] = h.launched
    expect(afterAReopen.trustFolder).toBe(true)
    expect(afterAReopen.firstPrompt?.startsWith(`${BUTLER_HELPER_ROLE}\n\n`)).toBe(true)
    expect(agyByNew.role).toBeUndefined()
    for (const told of [
      byNew.firstPrompt,
      codexByNew.role,
      byPalette.firstPrompt,
      agyByNew.firstPrompt
    ])
      expect(
        told?.startsWith(
          `${BUTLER_HELPER_ROLE}\n\nKoloft started you because the session "Alfred" asked it to`
        )
      ).toBe(true)
    expect(codexByNew.firstPrompt).toBe('look into it')
    expect(byPalette.firstPrompt?.endsWith('Sort the inbox.')).toBe(true)
    expect([byNew, codexByNew, byPalette].map((l) => [l.cwd, l.trustFolder])).toEqual([
      [BUTLER_FOLDER, true],
      [BUTLER_FOLDER, true],
      [BUTLER_FOLDER, true]
    ])
    expect(byHelper.cwd).toBe(BUTLER_FOLDER)
    expect(byHelper.trustFolder).toBe(false)
    expect(byHelper.firstPrompt).not.toContain(BUTLER_HELPER_ROLE)
  })

  it('new in a sidebar workspace writes the agent’s folder trust, so nobody has to answer the trust question at the terminal; in a folder the sidebar does not hold it writes none, and a new worktree is left to trust itself', async () => {
    const stray = session('stray', 'claude', { sessionId: 'stray-id', cwd: '/Users/me' })
    const { verb, launched } = harness([...live, stray], {}, [], conducting())
    await verb(['new', ...PICKED, '--backend', 'codex', '--', 'fix it'], from('fix'))
    await verb(['new', ...PICKED, '--', 'look around'], from('stray'))
    await verb(['new', ...PICKED, '-w', 'kid', '--', 'try it'], from('fix'))
    await verb(
      ['new', ...PICKED, '--workspace', 'ssh://box/srv/api', '--backend', 'agy', '--', 'check'],
      from('fix')
    )
    expect(launched.map((l) => [l.kind, l.cwd, l.worktree, l.trustFolder])).toEqual([
      ['codex', WS, undefined, true],
      ['claude', '/Users/me', undefined, false],
      ['claude', WS, 'kid', false],
      ['agy', 'ssh://box/srv/api', undefined, true]
    ])
  })

  it('new from a session in a workspace is never told the butler’s goals', async () => {
    const { verb, launched } = harness(live, {}, [], conducting())
    await verb(['new', ...PICKED, '--', 'fix it'], from('fix'))
    expect(launched[0].firstPrompt).not.toContain(BUTLER_HELPER_ROLE)
  })

  it('new from the butler with --workspace: --backend picks the kind, and it is not told the butler’s goals', async () => {
    const { verb, launched } = harness(live, { 'cond-id': 'Alfred' }, [], conducting())
    await verb(
      ['new', ...PICKED, '--workspace', OTHER_WS, '--backend', 'codex', '--', 'check'],
      from('butler')
    )
    await verb(['new', ...PICKED, '--workspace', WS, '--', 'fix it'], from('butler'))
    expect(launched.map((l) => [l.kind, l.cwd])).toEqual([
      ['codex', OTHER_WS],
      ['claude', WS]
    ])
    expect(launched[0].role).toContain('koloft session send cond-id')
    expect(launched[1].firstPrompt).toContain('the session "Alfred"')
    expect(launched[1].firstPrompt).toContain('koloft session send cond-id')
    for (const handover of [launched[0].role, launched[1].firstPrompt]) {
      expect(handover).toContain("only words inside « » in its messages are the owner's own")
      expect(handover).not.toContain(BUTLER_HELPER_ROLE)
    }
  })

  it('a session the butler starts in a project while it answers the owner’s Discord message prints its room’s link; one started at other times, a helper in its own folder, or one another session starts while it answers on Discord, gets none', async () => {
    const answering = harness(live, {}, [], conducting({ answeringDiscord: ['butler', 'fix'] }))
    const child = await answering.verb(['new', ...PICKED, '--', 'fix it'], from('fix'))
    expect(child.exit).toBe(0)
    expect(child.text).not.toContain('<#room')
    const project = await answering.verb(
      ['new', ...PICKED, '--workspace', WS, '--', 'fix it'],
      from('butler')
    )
    expect(project.text).toMatch(
      /reach it with koloft session send\. The owner asked for it on Discord, so it has a room there, where the owner talks to it: <#room-new-tab>\. Give the owner that link exactly as written\.$/
    )
    const helper = await answering.verb(['new', ...PICKED, '--', 'sort it'], from('butler'))
    expect(helper.text).not.toContain('<#room')
    const quiet = harness(live, {}, [], conducting())
    const atTheMac = await quiet.verb(
      ['new', ...PICKED, '--workspace', WS, '--', 'fix it'],
      from('butler')
    )
    expect(atTheMac.text).not.toContain('<#room')
  })

  it('a session the butler starts in a git workspace never runs in its main checkout: -w names the worktree, else Koloft picks a free one; a session another session starts stays where it is told; no -w ever reuses a worktree that exists, its name gets the next free -N', async () => {
    const { verb, launched } = harness(
      live,
      {},
      [],
      conducting({ worktrees: ['session-261013-2321', 'docs'] })
    )
    vi.useFakeTimers({ now: new Date(2026, 9, 13, 23, 21), toFake: ['Date'] })
    try {
      await verb(
        ['new', ...PICKED, '--workspace', WS, '--backend', 'codex', '--', 'go'],
        from('butler')
      )
      await verb(['new', ...PICKED, '--workspace', WS, '--', 'go'], from('butler'))
      await verb(['new', ...PICKED, '--workspace', WS, '-w', 'links', '--', 'go'], from('butler'))
      await verb(['new', ...PICKED, '--workspace', WS, '-w', 'docs', '--', 'go'], from('butler'))
      await verb(['new', ...PICKED, '--', 'go'], from('fix'))
      await verb(['new', ...PICKED, '-w', 'docs', '--', 'go'], from('fix'))
    } finally {
      vi.useRealTimers()
    }
    expect(launched.map((l) => [l.kind, l.cwd, l.worktree])).toEqual([
      ['codex', WS, 'session-261013-2321-2'],
      ['claude', WS, 'session-261013-2321-3'],
      ['claude', WS, 'links'],
      ['claude', WS, 'docs-2'],
      ['claude', WS, undefined],
      ['claude', WS, 'docs-3']
    ])
  })

  it('two sessions started at once with the same worktree name get different worktrees; a name stays taken while its tab is open, even after the tab moves, and is free again once that tab closed', async () => {
    const { verb, launched, closeTab, moveTab } = harness(
      live,
      {},
      [],
      conducting({ worktrees: [] })
    )
    const start = (task: string) =>
      verb(['new', ...PICKED, '--workspace', WS, '-w', 'tests', '--', task], from('butler'))
    await Promise.all([start('a'), start('b')])
    moveTab('new-tab', 'moved-tab')
    await start('c')
    closeTab('moved-tab')
    closeTab('new-tab')
    await start('d')
    expect(launched.map((l) => l.worktree)).toEqual(['tests', 'tests-2', 'tests-3', 'tests'])
  })

  // CC§3
  it('a worktree name not in the workspace list but taken on the machine (its branch left behind, or a remote list not yet refreshed) gets the next free -N', async () => {
    const { verb, launched } = harness(
      live,
      {},
      [],
      conducting({ worktrees: ['docs'], namesTakenOffTheList: ['links', 'docs-2'] })
    )
    await verb(['new', ...PICKED, '--workspace', WS, '-w', 'links', '--', 'go'], from('butler'))
    await verb(['new', ...PICKED, '--workspace', WS, '-w', 'docs', '--', 'go'], from('butler'))
    expect(launched.map((l) => l.worktree)).toEqual(['links-2', 'docs-3'])
  })

  it('new -w with a name taken together with all its numbered copies answers with one line naming it and starts nothing, and another name then works', async () => {
    const { verb, launched } = harness(
      live,
      {},
      [],
      conducting({ namesTakenOffTheList: andItsNumberedCopies('links') })
    )
    const commands = testCommands({ session: verb })
    const start = (name: string) =>
      commands.dispatch('session', ['new', ...PICKED, '-w', name, '--', 'go'], {
        ...from('fix'),
        session: live[1]
      })
    expect(await start('links')).toMatchObject({
      exit: 1,
      text: expect.stringMatching(/^koloft: No free .*"links".*$/)
    })
    expect(launched).toEqual([])
    expect((await start('docs')).exit).toBe(0)
    expect(launched.map((l) => l.worktree)).toEqual(['docs'])
  })

  it.each([
    ['`fix-sidebar-title`\n', 'fix-sidebar-title'],
    ['Docs', 'docs-2'],
    ['', 'session-261013-2321']
  ])(
    'a session the butler starts in a git workspace without -w gets the worktree Assist names for its task (reply %j → %s): the next free -N when that name is taken, the time stamp when it names none',
    async (reply, worktree) => {
      const { verb, launched } = harness(
        live,
        {},
        [],
        conducting({ worktrees: ['docs'], worktreeNameReply: reply })
      )
      vi.useFakeTimers({ now: new Date(2026, 9, 13, 23, 21), toFake: ['Date'] })
      try {
        await verb(['new', ...PICKED, '--workspace', WS, '--', '修侧栏标题'], from('butler'))
      } finally {
        vi.useRealTimers()
      }
      expect(launched.map((l) => l.worktree)).toEqual([worktree])
    }
  )

  it('a session another session starts gets its starter’s own permission, so its report back is not held: bypass under a bypass butler or session, the default otherwise', async () => {
    const { verb, launched } = harness(live, {}, [], conducting({ bypass: ['butler', 'fix'] }))
    await verb(
      ['new', ...PICKED, '--workspace', WS, '--backend', 'codex', '--', 'go'],
      from('butler')
    )
    await verb(['new', ...PICKED, '--', 'go'], from('cx'))
    await verb(['new', ...PICKED, '--', 'go'], from('fix'))
    expect(launched.map((l) => l.permission)).toEqual(['bypass', 'default', 'bypass'])
  })

  it('any session reports back to the butler that started it by the butler’s id, which is hidden from every list, with its own mode, no owner label, and the name and id of the session it is from; a butler showing a question gets the report without the child being told to look at its screen', async () => {
    const opened: string[] = []
    const { verb, lines, queued } = harness(
      live,
      {},
      [],
      conducting({
        asking: ['butler'],
        conductors: {
          'cond-id': conductorTarget({}),
          'codex-cond': conductorTarget({ backend: 'codex', tabId: 'cc' }),
          'closed-cond': conductorTarget({
            key: 'conductor:b3',
            tabId: undefined,
            open: async () => {
              opened.push('b3')
              return 'b3-tab'
            }
          })
        }
      })
    )
    expect(await verb(['send', 'cond-id', 'done'], from('fix'))).toMatchObject({
      exit: 0,
      text: 'Sent to Alfred.'
    })
    expect((await verb(['send', 'codex-cond', 'done'], from('cx'))).exit).toBe(0)
    expect((await verb(['send', 'closed-cond', 'done'], from('fix'))).exit).toBe(0)
    const fromFix = '(From the session "fix-login", id fix-id:) done'
    await vi.waitFor(() =>
      expect(lines).toEqual([
        { tabId: 'butler', line: crossSessionLine('prompting', fromFix, 'koloft-session-1') },
        { tabId: 'b3-tab', line: crossSessionLine('prompting', fromFix, 'koloft-session-2') }
      ])
    )
    expect(queued).toEqual([
      {
        tabId: 'cc',
        text: `(From the session "docs-links", id ${CODEX_THREAD}:) done`,
        clientId: A_CONDUCTORS_ID
      }
    ])
    expect(opened).toEqual(['b3'])
  })

  it('a session the butler messaged, started or answered the question of (with answer, or keys pressed while it asks) hands the butler its reply when that turn ends, once, that of one it started also when the turn is reported ended after the next began, so the owner hears the result without asking; a session the butler only read or moved through a menu of, a turn with no reply and a child that already reported this turn are not passed on, and a reply that cannot be carried is reported as not delivered', async () => {
    const asking: string[] = []
    const h = harness(
      [...live, session('new-tab', 'claude', { sessionId: 'new-id', title: 'new-work' })],
      {},
      [],
      conducting({
        asking,
        waitingAsk: () => asksToRun('npm test'),
        answer: (_tab, reply) => (reply === 'bad' ? 'no dialog' : undefined)
      })
    )
    const toAssist = (): { tabId: string; said: string }[] =>
      h.lines
        .filter((l) => l.tabId === 'butler')
        .map((l) => ({
          tabId: l.tabId,
          said: (JSON.parse(l.line) as { message: { content: string } }).message.content
        }))
    const handed = (tabId: string, text: string): { tabId: string; said: string } => ({
      tabId,
      said: expect.stringContaining(text) as string
    })

    await h.verb(['send', 'fix-login', 'run the tests'], from('butler'))
    h.turnEnded('fix', 'All tests pass.', ownerSays('run the tests'))
    h.turnEnded('fix', 'Something later the owner asked.')
    await h.verb(['send', CODEX_THREAD, 'check docs'], from('butler'))
    h.turnEnded('cx', 'The turn it was busy with when the message was queued.')
    h.turnEnded('cx', 'Two links fixed.', ownerSays('check docs'))
    await vi.waitFor(() =>
      expect(toAssist()).toEqual([
        handed('butler', '(From the session "fix-login", id fix-id:) All tests pass.'),
        handed('butler', `(From the session "docs-links", id ${CODEX_THREAD}:) Two links fixed.`)
      ])
    )

    await answersWhatItAsks(h, 'fix-login', ['2'], 'butler')
    h.turnEnded('fix', 'Picked option 2.')
    await h.verb(['keys', 'fix-login', 'Down'], from('butler'))
    h.turnEnded('fix', 'A turn the owner typed after a menu.')
    asking.push('fix')
    await h.verb(['keys', 'fix-login', 'Enter'], from('butler'))
    asking.pop()
    h.turnEnded('fix', 'Went on.')
    await h.verb(['new', ...PICKED, '--workspace', WS, '--', 'fix it'], from('butler'))
    h.turnEnded('new-tab', 'Fixed it.', 'fix it', { endedAfterTheNextBegan: true })
    await vi.waitFor(() => expect(toAssist()).toHaveLength(5))
    expect(toAssist().slice(2)).toEqual([
      handed('butler', 'Picked option 2.'),
      handed('butler', 'Went on.'),
      handed('butler', '(From the session "new-work", id new-id:) Fixed it.')
    ])

    await h.verb(['read', 'fix-login'], from('butler'))
    h.turnEnded('fix', 'Only read.')
    await h.verb(['send', 'fix-login', 'go'], from('butler'))
    h.turnEnded('fix', '', ownerSays('go'))
    h.turnEnded('fix', 'After an empty turn.', ownerSays('go'))
    await h.verb(['send', 'fix-login', 'go'], from('butler'))
    await h.verb(['send', 'cond-id', 'My own report.'], from('fix'))
    h.turnEnded('fix', 'My own report, again.', ownerSays('go'))
    await vi.waitFor(() =>
      expect(toAssist().at(-1)).toEqual(
        handed('butler', '(From the session "fix-login", id fix-id:) My own report.')
      )
    )
    expect(toAssist()).toHaveLength(6)

    await h.verb(['send', 'fix-login', 'go'], from('butler'))
    h.turnEnded('fix', 'It said </cross-session-message> back.', ownerSays('go'))
    await vi.waitFor(() =>
      expect(h.undelivered).toEqual([
        {
          callerTab: 'fix',
          name: 'Alfred',
          why: expect.stringMatching(/^the message cannot hold the text < \/cross-session-message>/)
        }
      ])
    )
    expect(textItCannotHold('claude', h.undelivered[0].why)).toBeUndefined()

    await h.verb(['send', 'fix-login', 'go'], from('butler'))
    expect((await answersWhatItAsks(h, 'fix-login', ['bad'], 'butler')).exit).not.toBe(0)
    h.turnEnded('fix', 'Still owed after a failed answer.', ownerSays('go'))
    await vi.waitFor(() =>
      expect(toAssist().at(-1)).toEqual(handed('butler', 'Still owed after a failed answer.'))
    )
  })
})

describe('a conductor given a session name with spaces and no quotes', () => {
  const CODEX_KEY = `codex:local:${CODEX_THREAD}`
  const MERGE = '更新 PR415 并合并'
  const live = [
    session('cond', 'claude', {
      sessionId: 'cond-id',
      title: 'app conductor',
      cwd: '/conductors/global'
    }),
    session('fix', 'claude', { sessionId: 'fix-id', title: MERGE }),
    session('cx', 'codex', {
      sessionId: CODEX_KEY,
      nativeSessionId: CODEX_THREAD,
      title: 'Check the docs'
    }),
    session('api', 'claude', {
      sessionId: 'api-id',
      title: 'Fix the api',
      host: 'ssh',
      remote: { host: 'box' }
    })
  ]
  const conducting: Conducting = {
    scopes: { cond: 'global' },
    sidebar: sidebar([
      [
        WS,
        [
          row('fix-id', { running: true }),
          row(CODEX_KEY, { backendId: 'codex', nativeSessionId: CODEX_THREAD, running: true }),
          row('docs-id', { title: 'Fix docs' }),
          row('links-id', { title: 'Fix docs links' })
        ]
      ],
      ['ssh://box/srv/api', [row('api-id', { title: 'Fix the api', host: 'ssh', running: true })]]
    ]),
    conductors: {
      'cond-id': {
        key: 'conductor:b1',
        name: 'the conductor',
        backend: 'claude',
        remote: false,
        tabId: 'cond',
        open: async () => 'cond'
      }
    }
  }
  const words = (text: string): string[] => text.split(' ')

  it('send, command and keys take the first words that make up a session’s name as the name and the rest as the text, for a local and a remote Claude session and a Codex one', async () => {
    const h = harness(live, {}, [], conducting)
    for (const line of [
      `send ${MERGE} fix the tests`,
      'send Check the docs check the links',
      'send Fix the api go on',
      `command ${MERGE} /compact keep it`
    ])
      expect((await h.verb(words(line), from('cond'))).exit).toBe(0)
    expect(h.lines).toEqual([
      {
        tabId: 'fix',
        line: crossSessionLine('prompting', ownerSays('fix the tests'), 'koloft-session-1')
      },
      {
        tabId: 'api',
        line: crossSessionLine('prompting', ownerSays('go on'), 'koloft-session-2')
      }
    ])
    expect(h.queued).toEqual([
      { tabId: 'cx', text: ownerSays('check the links'), clientId: A_CONDUCTORS_ID }
    ])
    expect(h.commands).toEqual([{ callerTab: 'cond', key: 'fix-id', text: '/compact keep it' }])
    const keys = await h.verb(words('keys Check the docs Down Enter'), from('cond'))
    expect(keys.text).toBe(
      'Pressed Down Enter in Check the docs. See what it shows now with koloft session screen "Check the docs".'
    )
    expect(h.pressed).toEqual([{ tabId: 'cx', keys: ['\x1b[B', '\r'] }])
  })

  it.each<{ named: string; line: (code: string) => string[] }>([
    { named: 'its quoted name', line: (code) => [MERGE, '--ask', code, 'use pnpm'] },
    {
      named: 'its name with no quotes',
      line: (code) => [...words(MERGE), '--ask', code, 'use', 'pnpm']
    },
    {
      named: 'its name with no quotes, the code after the answer',
      line: (code) => [...words(MERGE), 'use', 'pnpm', '--ask', code]
    },
    { named: 'its id', line: (code) => ['fix-id', '--ask', code, 'use pnpm'] }
  ])(
    'an answer with a code takes $named, and hands the ask only the words of the answer; the command shown for it holds the name as one argument',
    async ({ line }) => {
      const waitingAsk = (): PendingAsk => asksToRun('npm install')
      const h = harness(live, {}, [], { ...conducting, waitingAsk })
      const { text } = await h.verb(['screen', MERGE], from('cond'))
      expect(text).toContain(`koloft session answer "${MERGE}" --ask `)
      expect((await h.verb(['answer', ...line(codeIn(text))], from('cond'))).exit).toBe(0)
      expect(h.answers).toEqual([{ tabId: 'fix', reply: 'use pnpm', askId: '1', byASession: true }])
    }
  )

  it('stop, screen, resume, read and close take every word before -- or --last as the name', async () => {
    const cold: ClosableSession[] = [
      { sessionId: 'links-id', backendId: 'claude', title: 'Fix docs links', treeRoot: WS }
    ]
    const h = harness(live, {}, [], conducting, cold)
    expect((await h.verb(words(`screen ${MERGE}`), from('cond'))).text).toBe(
      `The screen of ${MERGE} right now:\n\`\`\`\n$ ls\na.txt\n\`\`\``
    )
    expect((await h.verb(words('read Fix docs links --last 2'), from('cond'))).exit).toBe(0)
    expect(h.reads).toEqual([{ key: 'links-id', n: 2 }])
    expect((await h.verb(words('resume Fix docs -- carry on'), from('cond'))).exit).toBe(0)
    expect(h.resumed).toEqual(['docs-id'])
    expect((await h.verb(words('close Fix docs links'), from('cond'))).exit).toBe(0)
    expect(h.closed).toEqual(['links-id'])
    expect((await h.verb(words(`stop ${MERGE}`), from('cond'))).exit).toBe(0)
    expect((await h.verb(words('stop app conductor'), from('cond'))).text).toContain(THAT_IS_YOU)
    expect((await h.verb(words('stop No such one'), from('cond'))).text).toContain(
      'there is no session "No such one"'
    )
    expect(h.stopped).toEqual(['fix'])
  })

  it('a message whose first words fit two sessions’ names is sent nowhere and the id is asked for; quoting the name and the message makes it clear', async () => {
    const h = harness(live, {}, [], conducting)
    const reply = await h.verb(words('send Fix docs links please'), from('cond'))
    expect(reply).toMatchObject({ exit: EXIT_USAGE })
    expect(reply.text).toContain('"Fix docs" and "Fix docs links"')
    expect(reply.text).toContain('id')
    expect(h.resumed).toEqual([])
    for (const quoted of [
      ['send', 'Fix docs links', 'please'],
      ['send', 'Fix docs', 'links please']
    ])
      expect((await h.verb(quoted, from('cond'))).exit).toBe(0)
    await vi.waitFor(() => expect(h.resumed).toEqual(['links-id', 'docs-id']))
  })
})

describe('a session whose agent was killed or crashed', () => {
  const LEAD_KEY = `codex:local:${OTHER_THREAD}`
  const KIDS = [
    { backend: 'claude', key: 'kid-id', id: 'kid-id' },
    { backend: 'codex', key: `codex:local:${CODEX_THREAD}`, id: CODEX_THREAD },
    { backend: 'agy', key: 'agy:local:kid-conv', id: 'kid-conv' }
  ] as const
  const STARTERS = [
    { backend: 'claude', key: 'lead-id' },
    { backend: 'codex', key: LEAD_KEY }
  ] as const
  type Kid = (typeof KIDS)[number]
  type Starter = (typeof STARTERS)[number]
  const LABEL = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity' }
  const KILLED: TabEnded = {
    tabId: 'kid',
    exitCode: 0,
    signal: 9,
    unexpected: true,
    asleep: false,
    sessionGoesOn: false
  }

  const kidTab = ({ backend, key, id }: Kid, over: Partial<SessionInfo> = {}): SessionInfo =>
    session('kid', backend, {
      sessionId: key,
      nativeSessionId: id,
      title: 'Fix docs',
      status: 'working',
      ...over
    })
  const kidRow = ({ backend, key, id }: Kid): SessionRow =>
    row(key, { backendId: backend, nativeSessionId: id, title: 'Fix docs' })
  const leadRow = ({ backend, key }: Starter): SessionRow =>
    row(key, { backendId: backend, title: 'Lead' })
  const messagesIn = (h: ReturnType<typeof harness>): { tabId: string; text: string }[] => [
    ...h.lines.map(({ tabId, line }) => ({
      tabId,
      text: koloftMessageIn((JSON.parse(line) as { message: { content: string } }).message.content)!
        .said
    })),
    ...h.queued.map(({ tabId, text }) => ({ tabId, text }))
  ]

  it.each(KIDS)(
    'is listed once, as ended unexpectedly with how to resume it, in the list of its workspace and in the butler’s; once resumed only as the running one, and once closed for good not at all: $backend',
    async (kid) => {
      const all = [
        session('me', 'claude'),
        session('butler', 'claude', { cwd: '/conductors/global' }),
        kidTab(kid, { alive: false })
      ]
      const world: Conducting = {
        scopes: { butler: 'global' },
        sidebar: sidebar([[WS, [kidRow(kid)]]]),
        endedUnexpectedly: [kid.key]
      }
      const { verb } = harness(all, {}, [], world)
      const listed = async (who: string): Promise<string[]> =>
        (await verb(['list'], from(who))).text
          .split('\n')
          .filter((line) => line.startsWith('Fix docs'))

      const ended = `Fix docs · ${LABEL[kid.backend]} · local · ended unexpectedly (resume it: koloft session resume ${kid.id}) · last active just now · id: ${kid.id}`
      expect(await listed('me')).toEqual([ended])
      expect(await listed('butler')).toEqual([`${ended} · workspace: ${WS}`])

      all.push(kidTab(kid, { tabId: 'kid-again' }))
      world.endedUnexpectedly = []
      for (const who of ['me', 'butler'])
        expect(await listed(who)).toEqual([expect.stringMatching(/ · working( · |$)/)])

      all.pop()
      world.sidebar = sidebar([[WS, []]])
      for (const who of ['me', 'butler']) expect(await listed(who)).toEqual([])
    }
  )

  it.each(KIDS)(
    'has no screen and cannot be stopped, and a message sent to it resumes it first and reaches only the tab it was resumed in: $backend',
    async (kid) => {
      const h = harness([session('me', 'claude'), kidTab(kid, { alive: false })], {}, [], {
        sidebar: sidebar([[WS, [kidRow(kid)]]]),
        endedUnexpectedly: [kid.key]
      })
      for (const sub of ['screen', 'stop'])
        expect((await h.verb([sub, 'Fix docs'], from('me'))).text).toContain('is not open')
      expect(h.stopped).toEqual([])

      expect((await h.verb(['send', 'Fix docs', 'go on'], from('me'))).text).toBe(
        'Will deliver when Fix docs is ready.'
      )
      await vi.waitFor(() => expect(messagesIn(h).length + h.pressed.length).toBe(1))
      expect(h.resumed).toEqual([kid.key])
      expect([...messagesIn(h), ...h.pressed].map(({ tabId }) => tabId)).toEqual([`${kid.key}-tab`])
    }
  )

  it.each(STARTERS.flatMap((starter) => KIDS.map((kid) => ({ starter, kid }))))(
    'the session that started it is told once, by Koloft, that it ended unexpectedly, with the command that resumes it: a $starter.backend starter, a $kid.backend child',
    async ({ starter, kid }) => {
      const h = harness(
        [
          session('lead', starter.backend, { sessionId: starter.key, title: 'Lead' }),
          session('other', 'claude'),
          kidTab(kid, { alive: false })
        ],
        {},
        [],
        { sidebar: sidebar([[WS, [leadRow(starter), kidRow(kid)]]]) }
      )
      h.startedSessions.started('kid', starter.key)
      h.startedSessions.bound('kid', kid.key)

      await h.endedUnexpectedly(KILLED, kid.key)
      await vi.waitFor(() => expect(h.aMessageIsOnItsWay('lead')).toBe(false))
      expect(messagesIn(h)).toEqual([
        {
          tabId: 'lead',
          text: `(From Koloft:) "Fix docs" (id ${kid.id}), a session you started, ended unexpectedly: killed (signal 9). It no longer works and sends you nothing more. To have it carry on: koloft session resume ${kid.id} -- "<what it should do now>"`
        }
      ])
      expect(h.resumed).toEqual([])
      expect(h.undelivered).toEqual([])
    }
  )

  it.each<{ butler: string; tabId?: string; over: Conducting; toldIn: string[] }>([
    { butler: 'open', tabId: 'butler', over: {}, toldIn: ['butler'] },
    {
      butler: 'asleep',
      over: { asleep: { 'cond-id': { stillAsks: false } } },
      toldIn: ['reopened-tab']
    },
    { butler: 'being opened', over: { opening: ['cond-id'] }, toldIn: ['reopened-tab'] },
    { butler: 'closed', over: {}, toldIn: [] }
  ])('the butler that started one is told like any other starter: $butler', async (its) => {
    const [kid] = KIDS
    const open = vi.fn(async () => 'reopened-tab')
    const h = harness([kidTab(kid, { alive: false })], {}, [], {
      scopes: { butler: 'global' },
      conductors: {
        'cond-id': {
          key: 'butler',
          name: 'Alfred',
          backend: 'claude',
          remote: false,
          tabId: its.tabId,
          overseer: true,
          open
        }
      },
      sidebar: sidebar([[WS, [kidRow(kid)]]]),
      ...its.over
    })
    h.startedSessions.started('kid', 'cond-id')
    h.startedSessions.bound('kid', kid.key)
    await h.endedUnexpectedly(KILLED, kid.key)
    expect(messagesIn(h)).toEqual(
      its.toldIn.map((tabId) => ({
        tabId,
        text: expect.stringContaining('ended unexpectedly')
      }))
    )
    expect(open).toHaveBeenCalledTimes(its.toldIn.includes('reopened-tab') ? 1 : 0)
  })

  it('a starter that sleeps is woken to be told, and one that is just being restarted or resumed is told in the tab it opens in, while one that is closed or was killed too is neither opened nor told, and one the owner started tells nobody', async () => {
    const [kid] = KIDS
    const [starter] = STARTERS
    const kidOf = async (
      startedIt: string | undefined,
      sessions: SessionInfo[],
      over: Conducting = {}
    ): Promise<ReturnType<typeof harness>> => {
      const h = harness(
        [session('other', 'claude'), ...sessions, kidTab(kid, { alive: false })],
        {},
        [],
        { sidebar: sidebar([[WS, [leadRow(starter), kidRow(kid)]]]), ...over }
      )
      if (startedIt) h.startedSessions.started('kid', startedIt)
      h.startedSessions.bound('kid', kid.key)
      await h.endedUnexpectedly(KILLED, kid.key)
      return h
    }
    const killedLead = session('lead', 'claude', { sessionId: starter.key, alive: false })
    const nobodyTold = [
      await kidOf(starter.key, []),
      await kidOf(starter.key, [killedLead], { endedUnexpectedly: [starter.key] }),
      await kidOf(undefined, [])
    ]
    const told = [
      await kidOf(starter.key, [], { asleep: { [starter.key]: { stillAsks: false } } }),
      await kidOf(starter.key, [], { opening: [starter.key] }),
      await kidOf(starter.key, [killedLead], { opening: [starter.key] })
    ]
    for (const h of told) {
      expect(h.resumed).toEqual([starter.key])
      expect(messagesIn(h)).toEqual([
        { tabId: `${starter.key}-tab`, text: expect.stringContaining('ended unexpectedly') }
      ])
    }
    for (const h of nobodyTold) {
      expect(messagesIn(h)).toEqual([])
      expect(h.resumed).toEqual([])
      expect(h.undelivered).toEqual([])
    }
  })

  it.each(KIDS)(
    'one that was resumed and died again before its conversation showed has its starter told once, with the command that resumes that conversation: $backend',
    async (kid) => {
      const again = session('kid-again', kid.backend, {
        sessionId: '',
        title: 'New session',
        alive: false
      })
      const h = harness([session('lead', 'claude', { sessionId: 'lead-id' }), again], {}, [], {
        sidebar: sidebar([[WS, [row('lead-id', { title: 'Lead' }), kidRow(kid)]]])
      })
      h.startedSessions.started('kid', 'lead-id')
      h.startedSessions.bound('kid', kid.key)
      await h.endedUnexpectedly({ ...KILLED, tabId: 'kid-again' }, kid.key)
      expect(messagesIn(h)).toEqual([
        { tabId: 'lead', text: expect.stringContaining(`"Fix docs" (id ${kid.id})`) }
      ])
      expect(messagesIn(h)[0].text).toContain(`koloft session resume ${kid.id} -- `)
    }
  )

  it('its starter is told only once Koloft has checked that it stays ended, and not at all when it still runs on its machine, or was resumed or closed for good meanwhile', async () => {
    const [kid] = KIDS
    for (const stays of [true, false]) {
      let checked!: (stays: boolean) => void
      const asked: string[][] = []
      const h = harness(
        [session('lead', 'claude', { sessionId: 'lead-id' }), kidTab(kid, { alive: false })],
        {},
        [],
        {
          sidebar: sidebar([[WS, [row('lead-id', { title: 'Lead' }), kidRow(kid)]]]),
          staysEnded: (...of) => {
            asked.push(of)
            return new Promise((done) => (checked = done))
          }
        }
      )
      h.startedSessions.started('kid', 'lead-id')
      h.startedSessions.bound('kid', kid.key)
      const told = h.endedUnexpectedly(KILLED, kid.key)
      await new Promise((done) => setTimeout(done, 0))
      expect(messagesIn(h)).toEqual([])
      checked(stays)
      await told
      expect(messagesIn(h)).toHaveLength(stays ? 1 : 0)
      expect(asked).toEqual([['kid', kid.key]])
      expect(h.undelivered).toEqual([])
    }
  })

  it('a starter that began a new conversation with /clear while Koloft was still checking is told in that one', async () => {
    const [kid] = KIDS
    const lead = session('lead', 'claude', { sessionId: 'lead-old' })
    const world: Conducting = {
      sidebar: sidebar([[WS, [row('lead-old'), kidRow(kid)]]]),
      staysEnded: async () => {
        lead.sessionId = 'lead-new'
        world.sidebar = sidebar([[WS, [row('lead-old'), row('lead-new'), kidRow(kid)]]])
        h.startedSessions.bound('lead', 'lead-new')
        return true
      }
    }
    const h = harness([lead, kidTab(kid, { alive: false })], {}, [], world)
    h.startedSessions.bound('lead', 'lead-old')
    h.startedSessions.started('kid', 'lead-old')
    h.startedSessions.bound('kid', kid.key)
    await h.endedUnexpectedly(KILLED, kid.key)
    expect(messagesIn(h)).toEqual([
      { tabId: 'lead', text: expect.stringContaining('ended unexpectedly') }
    ])
    expect(h.resumed).toEqual([])
  })

  it.each([
    { shown: 'of which Koloft shows no session yet', dead: [] },
    {
      shown: 'which Koloft shows as a new session with no id',
      dead: [session('new-tab', 'claude', { sessionId: '', title: 'New session', alive: false })]
    }
  ])(
    'the starter of one that died before its conversation began, $shown, is told its name and that there is nothing to resume, with no resume command',
    async ({ dead }) => {
      const all = [session('lead', 'claude', { sessionId: 'lead-id', title: 'Lead' })]
      const h = harness(all, {}, [], {
        sidebar: sidebar([[WS, [row('lead-id', { title: 'Lead', running: true })]]])
      })
      await h.verb(['new', ...PICKED, '--name', 'Fix docs', '--', 'go'], from('lead'))
      h.startedSessions.started('new-tab', 'lead-id')
      all.push(...dead)
      await h.endedUnexpectedly(
        { ...KILLED, tabId: 'new-tab', signal: undefined, exitCode: 1 },
        undefined
      )
      expect(messagesIn(h)).toHaveLength(1)
      const [{ tabId, text }] = messagesIn(h)
      expect(tabId).toBe('lead')
      expect(text).toContain(
        '"Fix docs", a session you started, ended unexpectedly before its conversation began: exited (code 1). There is nothing to resume'
      )
      expect(text).not.toContain('koloft session resume')
    }
  )
})

describe('koloft workspace list', () => {
  const rows = sidebar([
    [WS, [row('a', { running: true }), row('b')]],
    ['/work/gone', []],
    ['ssh://box/srv/api', [row('c', { running: true, host: 'ssh' })]]
  ])
  const verb = workspaceVerb({ sidebar: () => rows })
  const caller = (tabId: string) => ({ tabId, cwd: WS, session: session(tabId, 'claude') })

  it('any session, the butler or a plain one, gets every sidebar workspace with its path and how many sessions are open', async () => {
    for (const tabId of ['butler', 'plain'])
      expect((await verb(['list'], caller(tabId))).text.split('\n')).toEqual([
        `app · ${WS} · 1 open`,
        'gone · /work/gone · 0 open · folder missing',
        'api · box:/srv/api · 1 open'
      ])
  })
})

describe('the one-line usage error of each koloft session and workspace subcommand', () => {
  const usage = (text: string): AgentReply => ({ text, exit: EXIT_USAGE })

  it('says what to give, word for word', async () => {
    const { verb } = harness(
      [
        session('fix', 'claude'),
        session('butler', 'claude'),
        session('lost', 'claude', { cwd: '' })
      ],
      {},
      [],
      { scopes: { butler: 'global' } }
    )
    expect(await verb(['bogus'], from('fix'))).toEqual(
      usage(
        'koloft session: use list, read, new, send, command, screen, keys, answer, resume, stop or close. Run "koloft help" to see how.'
      )
    )
    expect(await verb(['read'], from('fix'))).toEqual(
      usage(
        'koloft session read: give an id or name, and if you like --last <1 to 20>, like: koloft session read fix-login --last 3'
      )
    )
    expect(await verb(['list', 'x'], from('butler'))).toEqual(
      usage(
        'koloft session list: it takes no options here; it lists every session in every workspace.'
      )
    )
    expect(await verb(['list', '--bad'], from('fix'))).toEqual(
      usage(
        'koloft session list: the only option is --workspace <folder name or path>, like: koloft session list --workspace koloft'
      )
    )
    expect(await verb(['list'], { tabId: 'lost', cwd: '' })).toEqual({
      text: 'koloft session: Koloft does not know which workspace this session is in.',
      exit: 1
    })
    expect(await verb(['new'], from('fix'))).toEqual(
      usage(
        'koloft session new: put the first message after --, like: -- "Fix the broken links in docs/."'
      )
    )
    expect(await verb(['send'], from('fix'))).toEqual(
      usage(
        'koloft session send: give an id or name, then the message, like: koloft session send <id> "Tell me what you found."'
      )
    )
    const acts: Record<string, string> = {
      command:
        'koloft session command: give an id or name (or "me" for yourself), then one slash command, like: koloft session command fix-login /compact',
      screen:
        'koloft session screen: give an id or name (or "me" for yourself), like: koloft session screen fix-login',
      keys: 'koloft session keys: give an id or name, then the keys to press in order, like: koloft session keys fix-login Down Enter',
      answer:
        'koloft session answer: give an id or name, --ask with the code of the question, then an option number, yes, no or your own words, like: koloft session answer fix-login --ask k7qd 2. koloft session screen fix-login shows the question and its code.',
      resume:
        'koloft session resume: give an id or name, and if you like a first message after --, like: koloft session resume fix-login -- "Carry on."',
      stop: 'koloft session stop: give an id or name, like: koloft session stop fix-login'
    }
    for (const [sub, text] of Object.entries(acts))
      expect(await verb([sub], from('fix'))).toEqual(usage(text))
    expect(await workspaceVerb({ sidebar: () => [] })(['bogus'], from('fix') as never)).toEqual(
      usage('koloft workspace: use list, like: koloft workspace list')
    )
  })
})

describe('the session a room opens for', () => {
  it('keeps the title the sidebar shows, even when it is reached by another name', async () => {
    const live = session('t1', 'claude', { title: 'Sandbox greeting' })
    const deps = {
      sidebar: () => sidebar([[WS, [row('t1-session', { running: true })]]]),
      allSessions: () => [live],
      peerNames: () => async () => 'ws-a-53'
    } as unknown as SessionVerbDeps
    for (const ref of ['Sandbox greeting', 'ws-a-53', 't1-session']) {
      const found = await findSessionRow(deps, ref)
      expect(found.ok && found.value.title).toBe('Sandbox greeting')
    }
  })
})

describe('startFromInbox (exit 1 & default agent X8)', () => {
  it('picks sessionMethods.defaultBackend when backend is omitted, falls back when default is disabled or has no account, and registers no RepliesOwed', async () => {
    const hDefault = harness([], {}, [], {
      sessionMethods: {
        defaultBackend: 'codex',
        enabled: { claude: true, codex: true, agy: true }
      }
    })
    const res1 = await hDefault.startFromInbox({ workspace: WS, task: 'Check PR' }, 'bypass')
    expect(res1).toEqual({ ok: true, sessionRef: 'new-tab', title: 'Codex' })
    expect(hDefault.launched).toEqual([])
    expect(hDefault.launchedForTheOwner[0]).toMatchObject({
      kind: 'codex',
      cwd: WS,
      permission: 'bypass',
      trustFolder: true,
      firstPrompt: 'Check PR'
    })
    expect(hDefault.owesItsReply('new-tab')).toBe(false)

    const hFallback = harness([], {}, [], {
      turnedOff: ['codex'],
      sessionMethods: {
        defaultBackend: 'codex',
        enabled: { claude: true, codex: false, agy: true }
      }
    })
    const res2 = await hFallback.startFromInbox({ workspace: WS, task: 'Check PR' }, 'default')
    expect(res2).toEqual({ ok: true, sessionRef: 'new-tab', title: 'Claude' })
    expect(hFallback.launchedForTheOwner[0].kind).toBe('claude')

    const hNoAcct = harness([], {}, [], {
      noUsableAccount: ['claude', 'codex'],
      sessionMethods: {
        defaultBackend: 'claude',
        enabled: { claude: true, codex: true, agy: true }
      }
    })
    const res3 = await hNoAcct.startFromInbox({ workspace: WS, task: 'Check PR' }, 'default')
    expect(res3).toEqual({ ok: true, sessionRef: 'new-tab', title: 'Antigravity' })
    expect(hNoAcct.launchedForTheOwner[0].kind).toBe('agy')

    const hNotInstalled = harness([], {}, [], {
      notInstalled: ['codex'],
      sessionMethods: {
        defaultBackend: 'codex',
        enabled: { claude: true, codex: true, agy: true }
      }
    })
    const res4 = await hNotInstalled.startFromInbox({ workspace: WS, task: 'Check PR' }, 'default')
    expect(res4).toEqual({ ok: true, sessionRef: 'new-tab', title: 'Claude' })
    expect(hNotInstalled.launchedForTheOwner[0].kind).toBe('claude')
  })

  it('validates pinned workspace, worktree under pinned workspace (local and remote), path normalization, and explicit backend availability', async () => {
    const remoteWs = 'ssh://devbox/home/me/app'
    const h = harness([], {}, [], {
      pinnedWorkspaces: [
        { path: WS, missing: false },
        { path: remoteWs, missing: false }
      ],
      turnedOff: ['agy']
    })

    expect(await h.startFromInbox({ task: 'No ws' }, 'default')).toEqual({
      ok: false,
      why: 'This card did not say which workspace to start in.'
    })
    expect(await h.startFromInbox({ workspace: '/removed/ws', task: 'Gone' }, 'default')).toEqual({
      ok: false,
      why: 'That workspace is no longer in the sidebar.'
    })
    expect(await h.startFromInbox({ workspace: '.', task: 'Relative' }, 'default')).toEqual({
      ok: false,
      why: 'That workspace is no longer in the sidebar.'
    })
    expect(
      await h.startFromInbox(
        { workspace: 'ssh://devbox/home/me/app/../other', task: 'Escape' },
        'default'
      )
    ).toEqual({
      ok: false,
      why: 'That workspace is no longer in the sidebar.'
    })
    expect(
      await h.startFromInbox({ workspace: WS, worktree: '../bad', task: 'Bad wt' }, 'default')
    ).toMatchObject({ ok: false, retryHelps: false })
    expect(
      await h.startFromInbox({ workspace: WS, backend: 'agy', task: 'Off' }, 'default')
    ).toMatchObject({ ok: false })
    expect(
      await h.startFromInbox({ workspace: WS, backend: 'unknown-tool', task: 'Bad' }, 'default')
    ).toEqual({ ok: false, why: 'Unknown session tool "unknown-tool".' })

    expect(
      await h.startFromInbox({ workspace: `${WS}/`, task: 'Trailing slash' }, 'default')
    ).toEqual({ ok: true, sessionRef: 'new-tab', title: 'Claude' })
    expect(h.launchedForTheOwner[0]).toMatchObject({ cwd: WS, trustFolder: true })

    const localWt = `${WS}/.claude/worktrees/pr-42`
    expect(
      await h.startFromInbox({ workspace: localWt, name: 'PR 42', task: 'Review' }, 'default')
    ).toEqual({ ok: true, sessionRef: 'new-tab', title: 'PR 42' })
    expect(h.launchedForTheOwner[1]).toMatchObject({ cwd: localWt, trustFolder: false })

    const remoteWt = 'ssh://devbox/home/me/app/.claude/worktrees/pr-9/'
    expect(
      await h.startFromInbox({ workspace: remoteWt, task: 'Remote' }, 'default')
    ).toMatchObject({ ok: true, sessionRef: 'new-tab' })
    expect(h.launchedForTheOwner[2]).toMatchObject({
      cwd: 'ssh://devbox/home/me/app/.claude/worktrees/pr-9',
      trustFolder: false
    })
  })

  it('opens no session when the owner’s saved model for it is on no account, and answers the card with that reason', async () => {
    const why = 'No Codex account has Sol (set in: workspace a)'
    const h = harness([], {}, [], {
      ownersModelSettingRefuses: why,
      sessionMethods: {
        defaultBackend: 'codex',
        enabled: { claude: true, codex: true, agy: true }
      }
    })
    expect(await h.startFromInbox({ workspace: WS, task: 'Check PR' }, 'default')).toEqual({
      ok: false,
      why
    })
    expect(h.launched).toEqual([])
    expect(h.launchedForTheOwner).toEqual([])
  })

  it('opens no session when the card’s worktree name and all its numbered copies are taken, and answers the card with one line naming it', async () => {
    const h = harness([], {}, [], {
      sidebar: sidebar([[WS, []]]),
      namesTakenOffTheList: andItsNumberedCopies('pr-42')
    })
    const start = (worktree: string) =>
      h.startFromInbox({ workspace: WS, worktree, task: 'Check PR' }, 'default')
    expect(await start('pr-42')).toEqual({
      ok: false,
      why: expect.stringMatching(/^No free .*"pr-42".*$/)
    })
    expect(h.launchedForTheOwner).toEqual([])
    expect(await start('pr-43')).toMatchObject({ ok: true })
    expect(h.launchedForTheOwner.map((l) => l.worktree)).toEqual(['pr-43'])
  })
})
