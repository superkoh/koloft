import fs from 'fs'
import os from 'os'
import path from 'path'
import { randomUUID } from 'crypto'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import {
  A,
  aSavedSessionInAWorktreeOnAnotherMachine,
  deps,
  directory,
  fakeMachine,
  historyOrTrustedHooks,
  HOOK_HASH,
  hookListing,
  type MachineDeps,
  mocks,
  ON_DISK,
  other,
  REPLY_LANGUAGE_LISTED,
  repo,
  sessions,
  theSessionsAreNow,
  transports,
  useCodexSessions
} from '../../helpers/codexSessions'
import { BackgroundFile } from '../../../../src/main/backgroundFile'
import {
  CodexSessions,
  machineImagesDir,
  type CodexSessionDeps
} from '../../../../src/agents/codex/main/codexSessions'
import { storedBackend } from '../../../../src/agents/kit/main/stored'
import { ClaudeBackend, type ClaudeBackendDeps } from '../../../../src/agents/claude/main/backend'
import { removeUntouchedWorktreeWith } from '../../../../src/main/untouchedWorktreeRemoval'
import { worktreeRecordsOfEveryAgent } from '../../../../src/core/agent/worktreeRecords'
import { TreeRemovals } from '../../../../src/main/treeRemovals'
import { anotherSessionIn, removeTree } from '../../../../src/plugins/sessions/main/sessionClose'
import { removingTheWorktree } from '../../../../src/main/worktreesBeingPrepared'
import { codexSessionKey } from '../../../../src/agents/codex/main/codexSessionKey'
import type { WorktreeResource } from '../../../../src/core/agent/worktreeRecords'
import {
  CodexRefused,
  type CodexTransportOptions
} from '../../../../src/agents/codex/main/codexTransport'
import { codexMessages } from '../../../../src/agents/codex/main/codexMessages'
import { sentWordsFile, sentWordsLine } from '../../../../src/main/hookFiles'
import {
  CODEX_THERE_BEFORE_THE_OWNERS_CONFIG_IS_READ,
  HAS_CODEX_HOME_CMD,
  READS_WITHOUT_HOLDING_CMD,
  realDirAndConfigCmd,
  noteThreadBesideTheServerCmd,
  serverOfThreadCmd,
  startTheTabServerAgainCmd,
  stopCodexServerCmd,
  stopCodexServerNobodyKeepsCmd,
  sweepCodexServersCmd,
  THE_SERVER_STILL_RUNS_EXIT,
  type MachineLogin,
  type MachineUpstreamOptions,
  type ServerStartedAgain
} from '../../../../src/agents/codex/main/codexMachine'
import { ANSWER_STARTS, answerOf, SSH_LINK_BROKE_EXIT } from '../../../../src/main/remote/ssh'
import { attachedToAnAgentThatKeptRunning } from '../../../../src/main/tabIds'
import { folderTrustLevel } from '../../../../src/agents/codex/main/codexConfigTables.mjs'
import { CODEX_ASKS_AND_WAITS } from '../../../../src/agents/codex/main/codexLaunchConfig'
import { trustCodexFolder } from '../../../../src/agents/codex/main/codexTrust'
import {
  CODEX_QUESTIONS_REACH_THE_OWNER_HOOK,
  CODEX_SHELL_WRITES_HOOKS
} from '../../../../src/agents/codex/main/codexHooks'
import { execFileSync, spawn, spawnSync } from 'child_process'
import { gitProbes } from '../../../../src/main/resumePlan'
import { localGitOut } from '../../../../src/main/host/localHost'
import { projectInfoFor } from '../../../../src/main/projectInfo'
import { MIN_CODEX_VERSION } from '../../../../src/agents/codex/shared/codexMinimum'
import { portOffset } from '@shared/worktreeName'
import { keyedOn } from '@shared/remoteKey'
import type { AgreedTo } from '@core/projectSettings'
import { PLACEHOLDER_TITLES } from '@shared/types'
import { holdsPass, passOf, tabSpeakingAs } from '../../../../src/main/tabPass'
import {
  A_QUIT_ENDS_EVERYTHING,
  type WhatAQuitEndsToo
} from '../../../../src/core/agent/sessionBackends'
import { whatCodexCommandsSee, type CodexVariableLimits } from '../../helpers/codexCommandEnv'
import { envOutsideATab } from '../../helpers/envOutsideATab'
import { FAKE_CODEX, machineServer, stops, useCodexMachines } from '../../helpers/codexOnAMachine'
import { standInMachine, type MachineSaid, type StandInSetup } from '../../helpers/standInMachine'
import { seedRepo } from '../../helpers/gitShim'
import {
  commitIncludeRules,
  filesIn,
  HALF_MADE_SHAPES,
  leaveHalfMade
} from '../../helpers/halfMadeWorktree'
import {
  machineIo,
  machineIoThatWantsASignIn,
  SHARED_CONNECTION_IS_FULL,
  WANTS_A_SIGN_IN
} from '../../helpers/anotherMachine'

const A_RESUME_THAT_DID_NOT_WAIT_HAS_STARTED_MS = 200
const A_RESUME_WAITS_FOR_CODEX_AT_MOST_MS = 5000
const A_MACHINES_LIST_IS_LATE_AFTER_MS = 2000

const B = '22222222-2222-4222-8222-222222222222'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

function untilACallMakesItSo(called: Mock, isSo: () => boolean): Promise<void> {
  const answers = called.getMockImplementation()
  return new Promise((resolve) => {
    called.mockImplementation((...given) => {
      const answer = answers?.(...given)
      if (isSo()) resolve()
      return answer
    })
  })
}

const tuiArgv = ({ argv = [] }: { argv?: string[] }): string[] =>
  argv.slice(argv.indexOf('--remote'))

const homeOnTheMachine = (): string => path.join(directory, 'machine-home')

const runsTheRealScriptBeforeTheConfigIsRead: StandInSetup['sh'] = (script, args) => {
  if (script !== CODEX_THERE_BEFORE_THE_OWNERS_CONFIG_IS_READ) return { code: 0 }
  const withNoToolsOfThisMac = script.replaceAll(':/opt/homebrew/bin:/usr/local/bin:', ':')
  const ran = spawnSync('/bin/sh', ['-c', withNoToolsOfThisMac, 'sh', ...args], {
    env: { HOME: homeOnTheMachine(), PATH: '/usr/bin:/bin' },
    encoding: 'utf8'
  })
  return { code: ran.status ?? 1, stdout: ran.stdout, stderr: ran.stderr }
}

function theTabsScriptWritesItsTrustInto(machineCodexHome: string): void {
  const scriptFile = path.join(directory, 'tabs', 'pty-reserved', 'pty-reserved.sh')
  const script = fs.readFileSync(scriptFile, 'utf8')
  fs.rmSync(scriptFile)
  const from = script.search(/^cd .* \|\| exit 3$/m)
  const to = script.indexOf('\nif [ "$2" = again ]; then', from)
  expect(from).toBeGreaterThanOrEqual(0)
  expect(to).toBeGreaterThan(from)
  const trustPart = script.slice(from, to)
  execFileSync('/bin/sh', ['-c', `H=${JSON.stringify(machineCodexHome)}\n${trustPart}`])
}

function bind(index = 0, id = A, cwd = repo, requestId = 1, method = 'thread/start') {
  const receive = transports[index].options.onFrame
  receive('client', { id: requestId, method, params: { threadId: id } })
  receive('server', {
    id: requestId,
    result: { thread: { id, cwd, name: 'A session', createdAt: 1, status: { type: 'idle' } } }
  })
}

// CODEX§11
function opensWithAnApprover(
  id: string,
  approver: 'user' | 'auto_review',
  {
    method = 'thread/resume',
    status = { type: 'idle' },
    forkedFromId = null,
    theScreenNamesIt = false
  }: {
    method?: string
    status?: object
    forkedFromId?: string | null
    theScreenNamesIt?: boolean
  } = {}
): void {
  const { onFrame } = transports.at(-1)!.options
  const requestId = `open-${randomUUID()}`
  const thread = { id, cwd: repo, createdAt: 1, status, forkedFromId }
  const approvalsReviewer = theScreenNamesIt ? approver : null
  onFrame('client', { id: requestId, method, params: { threadId: id, approvalsReviewer } })
  onFrame('server', { id: requestId, result: { thread, approvalsReviewer: approver } })
}

const thePersonPicksTheModelIn = (threadId: string): void =>
  transports.at(-1)!.options.onFrame('client', {
    id: `pick-${randomUUID()}`,
    method: 'thread/settings/update',
    params: { threadId, approvalsReviewer: 'auto_review' }
  })

const settingsKoloftSent = (threadId?: string): unknown[] =>
  transports
    .flatMap(({ request }) => request.mock.calls)
    .flatMap(([method, params]) =>
      method === 'thread/settings/update' && (!threadId || params.threadId === threadId)
        ? [params]
        : []
    )

function theAccountSays(config: { approvals_reviewer?: string }): void {
  const name = { type: 'user', file: '/homes/work/config.toml', profile: null }
  mocks.request.mockImplementation(async (method: string) =>
    method === 'config/read'
      ? { config, layers: [{ name, version: 'sha256:2', config }] }
      : historyOrTrustedHooks(method)
  )
}

const THE_ACCOUNTS_FILE = '/homes/work/config.toml'
const THE_MACHINES_OWN_FILE = '/home/someone/.koloft/codex-home/config.toml'
const OUTSIDE_EVERY_PROJECT = '/'

function projectsSay(
  projects: Record<string, Record<string, unknown>>,
  {
    mine = {},
    neverTrusted = false,
    onAMachineWhoseOwnSays
  }: { mine?: object; neverTrusted?: boolean; onAMachineWhoseOwnSays?: object } = {}
): void {
  mocks.request.mockImplementation(async (method: string, params: { cwd: string }) => {
    if (method === 'fs/readDirectory') throw codexRefuses('No such file or directory (os error 2)')
    if (method !== 'config/read') return historyOrTrustedHooks(method)
    const project = projects[params.cwd]
    const layer = {
      name: { type: 'project', dotCodexFolder: path.join(params.cwd, '.codex') },
      config: project,
      ...(neverTrusted && {
        disabledReason: `To load it, add ${params.cwd} as a trusted project`
      })
    }
    const readThere = !!onAMachineWhoseOwnSays && params.cwd !== OUTSIDE_EVERY_PROJECT
    const file = readThere ? THE_MACHINES_OWN_FILE : THE_ACCOUNTS_FILE
    const own = readThere ? onAMachineWhoseOwnSays : mine
    const user = { name: { type: 'user', file }, config: own }
    return {
      config: { ...own, ...(!neverTrusted && project) },
      layers: project ? [layer, user] : [user]
    }
  })
}

// CODEX§11
function theFileForEveryoneOnThisMacSays(system: object): void {
  const answer = mocks.request.getMockImplementation()!
  mocks.request.mockImplementation(async (method: string, params: unknown, home?: string) => {
    const read = await answer(method, params, home)
    if (method !== 'config/read' || home !== '/homes/work') return read
    const name = { type: 'system', file: '/etc/codex/config.toml' }
    return {
      config: { ...system, ...read.config },
      layers: [...read.layers, { name, version: 'sha256:3', config: system }]
    }
  })
}

const everyMockHasAnswered = (): Promise<void> => new Promise((done) => setImmediate(done))

const toThePerson = (threadId: string): object => ({ threadId, approvalsReviewer: 'user' })

interface QueueParams {
  clientUserMessageId?: string
  input?: { text: string }[]
  queuedSubmissionId?: string
  cursor?: string
}

const codexRefuses = (message: string): Error => new CodexRefused(message)

// CODEX§17
function codexQueue() {
  const waiting: { id: string; clientUserMessageId?: string; input: { text: string }[] }[] = []
  return {
    waiting,
    answer(method: string, params: QueueParams): object {
      if (method === 'thread/queue/add') {
        const { clientUserMessageId, input = [] } = params
        const queuedSubmission = { id: randomUUID(), clientUserMessageId, input }
        waiting.push(queuedSubmission)
        return { queuedSubmission }
      }
      if (method === 'thread/queue/list') {
        const page = Number(params.cursor ?? 0)
        return {
          data: waiting.slice(page, page + 1),
          nextCursor: page + 1 < waiting.length ? String(page + 1) : null
        }
      }
      if (method === 'thread/queue/delete') {
        const at = waiting.findIndex((message) => message.id === params.queuedSubmissionId)
        return { deleted: at >= 0 && waiting.splice(at, 1).length === 1 }
      }
      if (method === 'thread/read') return { thread: { id: A, status: { type: 'idle' } } }
      return {}
    }
  }
}

const sendFromASession = (tabId: string, text: string, koloftWroteTheOpening: boolean) =>
  codexMessages({
    queue: (...args) => sessions.queueMessage(...args),
    noteKoloftSent: async () => {}
  }).send(tabId, {
    text,
    koloftWroteTheOpening,
    sentBy: 'session',
    senderPermission: 'prompting',
    until: Date.now() + 1000
  })

const askedOf = ({ request }: (typeof transports)[number]): unknown[] =>
  request.mock.calls.map(([method]) => method)

interface ThreadHeld {
  status?: string
  activeFlags?: string[]
  itsReadComesAfter?: Promise<void>
  asItIsJoined?: () => void
  helperOf?: string
  agentPath?: string
  runs?: string[]
  runsOnceJoined?: string[]
  itsTurnsOldestFirstAtEachAsk?: (string[] | 'refused')[]
  itsRunningTurn?: string
  refusesToBeJoined?: true
}

// CODEX§4 CODEX§47
function theServerHolds(
  { request }: (typeof transports)[number],
  held: Record<string, ThreadHeld>
): void {
  interface Asked {
    threadId?: string
    limit?: number
    sortDirection?: string
  }
  const timesAskedForTurns = new Map<string, number>()
  request.mockImplementation(async (method: string, asked: Asked) => {
    const { threadId, limit, sortDirection } = asked
    if (method === 'thread/loaded/list') return { data: Object.keys(held) }
    const found = threadId && held[threadId]
    if (!found) return {}
    if (method === 'thread/turns/list') {
      const now = found.status === 'active' ? 'inProgress' : 'completed'
      const answers = found.itsTurnsOldestFirstAtEachAsk ?? [[now]]
      const nth = timesAskedForTurns.get(threadId) ?? 0
      timesAskedForTurns.set(threadId, nth + 1)
      const answer = answers[Math.min(nth, answers.length - 1)]
      if (answer === 'refused') throw codexRefuses('no turns for you')
      const turns = answer.map((status, n) => ({
        id: status === 'inProgress' ? (found.itsRunningTurn ?? 'first') : `t${n}`,
        status
      }))
      return { data: (sortDirection === 'desc' ? turns.reverse() : turns).slice(0, limit) }
    }
    if (method === 'thread/backgroundTerminals/list')
      return {
        data: (found.runs ?? []).map((command) => ({
          itemId: command,
          processId: `p-${command}`,
          command,
          cwd: repo
        }))
      }
    if (method !== 'thread/read' && method !== 'thread/resume') return {}
    if (method === 'thread/resume') {
      if (found.refusesToBeJoined) throw codexRefuses('thread not found')
      found.runs = found.runsOnceJoined ?? found.runs
      found.asItIsJoined?.()
    }
    const status = { type: found.status ?? 'idle', activeFlags: found.activeFlags ?? [] }
    const parentThreadId = found.helperOf ?? null
    const spawn = {
      parent_thread_id: parentThreadId,
      depth: 1,
      agent_path: found.agentPath ?? null,
      agent_nickname: 'Pauli',
      agent_role: null
    }
    const source = parentThreadId ? { subAgent: { thread_spawn: spawn } } : 'cli'
    if (method === 'thread/read') await found.itsReadComesAfter
    return { thread: { id: threadId, cwd: repo, createdAt: 1, status, parentThreadId, source } }
  })
}

const threadsKoloft = (
  did: 'follows' | 'lets go of',
  { request }: (typeof transports)[number]
): unknown[] =>
  request.mock.calls.flatMap(([method, params]) =>
    method === (did === 'follows' ? 'thread/resume' : 'thread/unsubscribe') ? [params.threadId] : []
  )

const trustedTable = (dir: string): string =>
  `[projects.${JSON.stringify(dir)}]\ntrust_level = "trusted"\n`

const REPLY_LANGUAGE_ENV = {
  KOLOFT_CODEX_REPLY_LANGUAGE: '/koloft/codex-reply-language.sh',
  KOLOFT_CODEX_SAID: expect.stringMatching(/\/said$/)
}

const RESERVED_TAB_ENV = {
  KOLOFT_TAB_ID: 'pty-reserved',
  KOLOFT_TAB_PASS: passOf('pty-reserved'),
  PLAYWRIGHT_CLI_SESSION: 'koloft-pty-reserved',
  PLAYWRIGHT_MCP_OUTPUT_DIR: path.join(os.tmpdir(), 'koloft-playwright', 'pty-reserved')
}

const SHELL_LOOK_BEFORE = `{matcher="Bash",hooks=[{type="command",command=${JSON.stringify(CODEX_SHELL_WRITES_HOOKS[0].command)}}]}`
const NO_QUESTION_WITHOUT_A_BOX = `{matcher="request_user_input_async",hooks=[{type="command",command=${JSON.stringify(CODEX_QUESTIONS_REACH_THE_OWNER_HOOK.command)}}]}`

// CODEX§38
const NO_VARIABLE_LIMITS: CodexVariableLimits = {
  inherit: null,
  exclude: null,
  set: null,
  include_only: null,
  filters: null
}

const configReadFor = (cwd: string): unknown => expect.objectContaining({ cwd })

function addMember(id = A, cwd = repo, worktreeResourceId?: string) {
  sessions.store.upsertMember({
    id,
    key: codexSessionKey(id),
    workspacePath: repo,
    cwd,
    title: 'Saved',
    createdAt: 1,
    updatedAt: 1,
    worktreeResourceId
  })
}

useCodexSessions()

const THE_SERVERS_OWN_PASS = '5e'.repeat(32)
const A_QUIT_THAT_KEEPS_THEM: WhatAQuitEndsToo = {
  terminalsKeptHere: false,
  serversKeptOnMachines: false,
  whatIsNotBackYet: false
}
const A_QUIT_THAT_ASKED_NOTHING: WhatAQuitEndsToo = {
  ...A_QUIT_ENDS_EVERYTHING,
  whatIsNotBackYet: false
}

describe('CodexSessions', () => {
  it('Force Close of a Codex session on a machine with no tab shows the owner nothing of its own, so it answers that nobody was told anything and the sidebar may still warn', async () => {
    const backend = storedBackend(sessions, {} as never, {} as never, () => false)

    await expect(backend.endOnTheMachine('devbox', codexSessionKey(A))).resolves.toBe(false)
  })

  it('moves binding and membership ownership to the native switched checkout', async () => {
    await sessions.launch({ kind: 'codex', cwd: repo })
    bind()
    bind(0, B, other, 2, 'thread/resume')
    expect(sessions.store.getMember(codexSessionKey(A))?.cwd).toBe(repo)
    expect(sessions.store.getMember(codexSessionKey(B))).toMatchObject({
      cwd: other,
      workspacePath: other
    })
    expect(sessions.list()[0]).toMatchObject({ sessionId: codexSessionKey(B), cwd: other })
    expect(sessions.rows(repo).map((row) => row.id)).toEqual([codexSessionKey(A)])
  })

  // CODEX§14
  it('picks "1. Try new model" once when a Codex tab stops before its thread opens at the question about a retiring model, and presses nothing for the same rows once the thread is open', async () => {
    const question = fs.readFileSync(
      path.join(__dirname, '../../../e2e/fixtures/codex-model-retirement-question.bin'),
      'utf8'
    )
    const asking = await sessions.launch({ kind: 'codex', cwd: repo, firstPrompt: 'hello' })
    sessions.terminalSaid(asking.id, question)
    sessions.terminalSaid(asking.id, question)
    expect(vi.mocked(deps.pty.write).mock.calls).toEqual([[asking.id, '1']])

    const open = await sessions.launch({ kind: 'codex', cwd: other })
    bind(1, B, other)
    sessions.terminalSaid(open.id, question)
    expect(deps.pty.write).toHaveBeenCalledTimes(1)
  })

  it('says a /fork carries the tab’s conversation on in the new one, and says nothing of the kind for a /resume of another conversation or for a fork the tab only opens', async () => {
    const wentOn: string[][] = []
    deps.forked = (...keys) => void wentOn.push(keys)
    deps.replaced = (...keys) => void wentOn.push(keys)
    const forkOfA = { id: B, cwd: repo, createdAt: 1, forkedFromId: A }
    const opens = (method: string, thread: { id: string }): void => {
      const { onFrame } = transports[0].options
      onFrame('client', { id: method, method, params: { threadId: thread.id } })
      onFrame('server', { id: method, result: { thread } })
    }
    await sessions.launch({ kind: 'codex', cwd: repo })
    bind()
    opens('thread/resume', forkOfA)
    bind(0, A, repo, 3, 'thread/resume')
    expect(wentOn).toEqual([])
    opens('thread/fork', forkOfA)
    expect(wentOn).toEqual([[codexSessionKey(A), codexSessionKey(B)]])
  })

  it('starts the Codex TUI with its update notice turned off, so nothing covers a new session', async () => {
    await sessions.launch({ kind: 'codex', cwd: repo })
    const argv = vi.mocked(deps.pty.create).mock.calls[0][0].argv ?? []
    const at = argv.indexOf('check_for_update_on_startup=false')
    expect(at).toBeGreaterThan(0)
    expect(argv[at - 1]).toBe('-c')
  })

  it('starts the Codex TUI with its hold on fast keys turned off, so each typed key shows at once', async () => {
    await sessions.launch({ kind: 'codex', cwd: repo })
    const argv = vi.mocked(deps.pty.create).mock.calls[0][0].argv ?? []
    expect(argv[argv.indexOf('disable_paste_burst=true') - 1]).toBe('-c')
  })

  it("starts and resumes the Codex TUI with its file side panel off, so a file in a reply shows its whole path and a click on it opens no panel, with the model's questions still on, which the TUI's own feature flags would otherwise turn off, and with each skill's description still told to the model", async () => {
    const first = await sessions.launch({ kind: 'codex', cwd: repo })
    bind()
    await sessions.stop(first.id)
    await sessions.resume({ sessionId: codexSessionKey(A), cwd: repo })
    const launches = vi.mocked(deps.pty.create).mock.calls.map(([c]) => c.argv!)
    expect(launches).toHaveLength(2)
    for (const argv of launches) {
      expect(argv[argv.indexOf('features.tui_workspace=false') - 1]).toBe('-c')
      expect(argv[argv.indexOf(CODEX_ASKS_AND_WAITS) - 1]).toBe('-c')
      expect(argv[argv.indexOf('features.omit_skill_descriptions=false') - 1]).toBe('-c')
    }
  })

  it('replaces membership on native new while keeping the former history available', async () => {
    await sessions.launch({ kind: 'codex', cwd: repo })
    bind()
    bind(0, B, repo, 2)
    expect(sessions.members().has(codexSessionKey(A))).toBe(false)
    expect(sessions.members().has(codexSessionKey(B))).toBe(true)
    expect(sessions.rows(repo).some((row) => row.id === codexSessionKey(A))).toBe(true)
  })

  it('names the session a native new replaced, so its Keep running mark can follow; a switch names none', async () => {
    deps.replaced = vi.fn()
    await sessions.launch({ kind: 'codex', cwd: repo })
    bind()
    bind(0, B, repo, 2)
    expect(deps.replaced).toHaveBeenCalledWith(codexSessionKey(A), codexSessionKey(B))
    bind(0, A, repo, 3, 'thread/resume')
    expect(deps.replaced).toHaveBeenCalledTimes(1)
  })

  it('says a native new started the tab over, so a room follows it even once its first turn is in; the first bind and a switch do not', async () => {
    const { id } = await sessions.launch({ kind: 'codex', cwd: repo })
    const startedOver = (): unknown[] =>
      vi
        .mocked(deps.events)
        .mock.calls.filter(([tab, e]) => tab === id && e.type === 'bound')
        .map(([, e]) => e.type === 'bound' && e.startedOver)
    bind()
    bind(0, B, repo, 2)
    bind(0, A, repo, 3, 'thread/resume')
    expect(startedOver()).toEqual([undefined, true, undefined])
  })

  it('keeps a bound run visible if saving its member fails', async () => {
    await sessions.launch({ kind: 'codex', cwd: repo })
    vi.spyOn(sessions.store, 'upsertMember').mockImplementation(() => {
      throw new Error('disk full')
    })
    bind()
    expect(sessions.members().has(codexSessionKey(A))).toBe(true)
    expect(sessions.list()).toHaveLength(1)
    expect(deps.error).toHaveBeenCalled()
  })

  it('retains old history and membership when a later page fails', async () => {
    mocks.request.mockImplementation(async (_method, params) =>
      params.archived ? { data: [] } : { data: [{ id: A, cwd: repo }] }
    )
    expect(await sessions.historyRows(repo)).toHaveLength(1)
    addMember()
    mocks.request.mockImplementation(async (_method, params) => {
      if (params.cursor) throw new Error('page failed')
      return { data: [{ id: B, cwd: repo }], nextCursor: 'second' }
    })
    await expect(sessions.historyRows(repo)).rejects.toThrow('page failed')
    expect(sessions.rows(repo).map((row) => row.id)).toEqual([codexSessionKey(A)])
    expect(sessions.members().has(codexSessionKey(A))).toBe(true)
  })

  it('looks at each history folder on disk once per history list, not on every rows read (the shared stored-sessions rows, so Antigravity too)', async () => {
    mocks.request.mockImplementation(async (_method, params) =>
      params.archived
        ? { data: [] }
        : {
            data: [
              { id: A, cwd: repo },
              { id: B, cwd: repo }
            ]
          }
    )
    await sessions.refreshHistory()
    const projectInfo = vi.spyOn(deps, 'projectInfo')
    const stat = vi.spyOn(fs, 'statSync')
    expect(sessions.rows(repo)).toHaveLength(2)
    expect(projectInfo).toHaveBeenCalledTimes(1)
    expect(stat).toHaveBeenCalledTimes(1)
    sessions.rows(repo)
    sessions.rows(other)
    expect(projectInfo).toHaveBeenCalledTimes(1)
    expect(stat).toHaveBeenCalledTimes(1)
    await sessions.refreshHistory()
    sessions.rows(repo)
    expect(projectInfo).toHaveBeenCalledTimes(2)
    expect(stat).toHaveBeenCalledTimes(2)
  })

  it('calls a thread gone only once a listing finished without it, never before the first listing, after a failed one or while a listing runs', async () => {
    const listed = codexSessionKey(A)
    const unlisted = codexSessionKey(B)
    expect(sessions.threadGone(unlisted)).toBe(false)
    mocks.request.mockRejectedValue(new Error('history unreadable'))
    await sessions.refreshHistory()
    expect(sessions.threadGone(unlisted)).toBe(false)
    mocks.request.mockImplementation(async (_method, params) => ({
      data: params.archived ? [] : [{ id: A, cwd: repo }]
    }))
    const listing = sessions.refreshHistory()
    expect(sessions.threadGone(unlisted)).toBe(false)
    await listing
    expect(sessions.threadGone(listed)).toBe(false)
    expect(sessions.threadGone(unlisted)).toBe(true)
  })

  // CODEX§15 AGY§8
  it('a remembered session leaves the sessions list once a finished listing left its thread out, and comes back once listed again; an archived one stays for its unarchive hint, and so do one bound under half a minute ago and one that ran after that listing (the shared stored-sessions rows, so Antigravity too)', async () => {
    const C = '33333333-3333-4333-8333-333333333333'
    const D = '44444444-4444-4444-8444-444444444444'
    addMember(A)
    addMember(B)
    sessions.store.upsertMember({
      id: C,
      key: codexSessionKey(C),
      workspacePath: repo,
      cwd: repo,
      title: 'Just bound',
      createdAt: Date.now(),
      updatedAt: Date.now()
    })
    const { id: tab } = await sessions.launch({ kind: 'codex', cwd: repo })
    bind(0, D)
    sessions.store.updateMember(codexSessionKey(D), { updatedAt: 1 })
    mocks.request.mockImplementation(async (_method, params) => ({
      data: params.archived ? [{ id: B, cwd: repo }] : []
    }))
    await sessions.refreshHistory()
    const shown = () =>
      sessions
        .rows(repo)
        .map((row) => row.id)
        .sort()
    const stays = [B, C, D].map((id) => codexSessionKey(id))
    expect(shown()).toEqual(stays)
    await sessions.stop(tab)
    await sessions.refreshHistory()
    expect(shown()).toEqual(stays)
    mocks.request.mockImplementation(async (_method, params) => ({
      data: [{ id: params.archived ? B : A, cwd: repo }]
    }))
    await sessions.refreshHistory()
    expect(shown()).toEqual([A, B, C, D].map((id) => codexSessionKey(id)))
  })

  // CODEX§16
  it("a remembered session on a remote machine stays through a listing of this Mac alone and while the machine shows no Codex home, and leaves once that machine's own listing left it out", async () => {
    let homeThere = false
    deps.machine = fakeMachine({
      run: () => ({ code: homeThere ? 0 : 1 })
    })
    const remoteRepo = keyedOn('box', '/srv/repo')!
    const key = codexSessionKey(A, 'box')
    sessions.store.upsertMember({
      id: A,
      key,
      workspacePath: remoteRepo,
      cwd: remoteRepo,
      title: 'Saved',
      createdAt: 1,
      updatedAt: 1
    })
    mocks.request.mockImplementation(async () => ({ data: [] }))
    await sessions.refreshHistory()
    expect(sessions.rows(remoteRepo).map((row) => row.id)).toEqual([key])
    await sessions.refreshMachineHistory('box', true)
    expect(sessions.rows(remoteRepo).map((row) => row.id)).toEqual([key])
    homeThere = true
    await sessions.refreshMachineHistory('box', true)
    expect(sessions.rows(remoteRepo)).toEqual([])
    homeThere = false
    await sessions.refreshMachineHistory('box', true)
    expect(sessions.rows(remoteRepo).map((row) => row.id)).toEqual([key])
  })

  it('a remote session keeps the name its machine last listed after Koloft starts again, before that machine is listed again, and a rename made while the listing ran is not taken back', async () => {
    deps.machine = fakeMachine()
    const remoteRepo = keyedOn('box', '/srv/repo')!
    const remember = (id: string, title: string): void =>
      sessions.store.upsertMember({
        id,
        key: codexSessionKey(id, 'box'),
        workspacePath: remoteRepo,
        cwd: remoteRepo,
        title,
        createdAt: 1,
        updatedAt: 1
      })
    remember(A, 'Codex session')
    remember(B, 'Old name')
    mocks.request.mockImplementation(async (_method, params) => {
      if (params.archived) return { data: [] }
      await new Promise((resolve) => setTimeout(resolve, 5))
      sessions.store.updateMember(codexSessionKey(B, 'box'), {
        title: 'Renamed meanwhile',
        updatedAt: Date.now()
      })
      return {
        data: [
          { id: A, cwd: '/srv/repo', name: 'Fix the login' },
          { id: B, cwd: '/srv/repo', name: 'Old name' }
        ]
      }
    })
    await sessions.refreshMachineHistory('box', true)
    await BackgroundFile.whenAllWritten()

    const startedAgain = new CodexSessions(path.join(directory, 'sessions.json'), deps)
    expect(
      Object.fromEntries(startedAgain.rows(remoteRepo).map((r) => [r.nativeSessionId, r.title]))
    ).toEqual({ [A]: 'Fix the login', [B]: 'Renamed meanwhile' })
  })

  const NO_SESSION_FILES_YET = { firstAnswer: true, namesAreThere: false }
  const SESSION_FILES_THERE = { firstAnswer: true, namesAreThere: true }

  // CODEX§16
  it("a machine's first heartbeat answer after Koloft starts lists that machine when session files are there, though Koloft never read or ran a session on it, so its sessions can be restored", async () => {
    deps.machine = fakeMachine()
    const remoteRepo = keyedOn('box', '/srv/repo')!
    deps.projectInfo = (folder) => ({ root: folder, treeRoot: folder })
    deps.pinnedWorkspaces = () => [remoteRepo]
    mocks.request.mockImplementation(async (_method, params) => ({
      data: params.archived ? [] : [{ id: A, cwd: '/srv/repo', name: 'Typed in a terminal' }]
    }))
    await expect(sessions.relistMachine('box', SESSION_FILES_THERE)).resolves.toBe(true)
    const asked = mocks.request.mock.calls.length
    expect(asked).toBeGreaterThan(0)
    const offered = await sessions.historyRows(remoteRepo)
    expect(offered.map((row) => row.title)).toEqual(['Typed in a terminal'])
    expect(mocks.request).toHaveBeenCalledTimes(asked)
  })

  it("shows the person nothing when the listing for a machine's first heartbeat answer fails, as nobody asked for it, and shows it when a later one fails", async () => {
    deps.machine = fakeMachine()
    mocks.request.mockRejectedValue(new Error('thread/list broke'))
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(sessions.relistMachine('box', SESSION_FILES_THERE)).resolves.toBe(true)
    expect(deps.error).not.toHaveBeenCalled()
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('thread/list broke'))
    logged.mockRestore()
    const namesChanged = { firstAnswer: false, namesAreThere: true }
    await expect(sessions.relistMachine('box', namesChanged)).resolves.toBe(true)
    expect(deps.error).toHaveBeenCalledWith(expect.stringContaining('thread/list broke'))
  })

  it("a machine's first heartbeat answer after Koloft starts lists that machine when a session remembered there still has the default name, so it takes the name the machine has for it", async () => {
    deps.machine = fakeMachine()
    const remoteRepo = keyedOn('box', '/srv/repo')!
    sessions.store.upsertMember({
      id: A,
      key: codexSessionKey(A, 'box'),
      workspacePath: remoteRepo,
      cwd: remoteRepo,
      title: PLACEHOLDER_TITLES.codex,
      createdAt: 1,
      updatedAt: 1
    })
    mocks.request.mockImplementation(async (_method, params) => ({
      data: params.archived ? [] : [{ id: A, cwd: '/srv/repo', name: 'Fix the login' }]
    }))
    await expect(sessions.relistMachine('box', NO_SESSION_FILES_YET)).resolves.toBe(true)
    expect(sessions.rows(remoteRepo).map((r) => r.title)).toEqual(['Fix the login'])
  })

  it("a machine's first heartbeat answer after Koloft starts does not list that machine when no session file is there and every session remembered there has its name, though one on another machine or on this Mac still has the default name", async () => {
    let homeChecks = 0
    deps.machine = fakeMachine({
      run: (command) => {
        if (command === HAS_CODEX_HOME_CMD) homeChecks++
        return { code: 0 }
      }
    })
    const remember = (id: string, machine: string | undefined, title: string): void => {
      const workspace = machine ? keyedOn(machine, '/srv/repo')! : repo
      sessions.store.upsertMember({
        id,
        key: codexSessionKey(id, machine),
        workspacePath: workspace,
        cwd: workspace,
        title,
        createdAt: 1,
        updatedAt: 1
      })
    }
    remember(A, 'box', 'Fix the login')
    remember(B, 'other-box', PLACEHOLDER_TITLES.codex)
    remember(randomUUID(), undefined, PLACEHOLDER_TITLES.codex)
    await expect(sessions.relistMachine('box', NO_SESSION_FILES_YET)).resolves.toBe(true)
    expect(homeChecks).toBe(0)
    expect(mocks.request).not.toHaveBeenCalled()
  })

  // CODEX§16
  it("a later listing of a remote machine asks its open Codex line alone while that line lists sessions, and checks the machine's Codex home again once it lists none", async () => {
    let homeChecks = 0
    let homeThere = true
    deps.machine = fakeMachine({
      run: (command) => {
        if (command === HAS_CODEX_HOME_CMD) homeChecks++
        return { code: homeThere ? 0 : 1 }
      }
    })
    const remoteRepo = keyedOn('box', '/srv/repo')!
    const remembered = codexSessionKey(B, 'box')
    sessions.store.upsertMember({
      id: B,
      key: remembered,
      workspacePath: remoteRepo,
      cwd: remoteRepo,
      title: 'Saved',
      createdAt: 1,
      updatedAt: 1
    })
    const shown = () => sessions.rows(remoteRepo).map((row) => row.id)
    mocks.request.mockImplementation(async (_method, params) => ({
      data: params.archived ? [] : [{ id: A, cwd: '/srv/repo' }]
    }))
    await sessions.refreshMachineHistory('box', true)
    expect(homeChecks).toBe(1)
    expect(shown()).toEqual([])
    await sessions.refreshMachineHistory('box', true)
    expect(homeChecks).toBe(1)
    expect(mocks.rpcOptions).toHaveLength(1)
    expect(shown()).toEqual([])
    homeThere = false
    mocks.request.mockImplementation(async () => ({ data: [] }))
    await sessions.refreshMachineHistory('box', true)
    expect(homeChecks).toBe(2)
    expect(shown()).toEqual([remembered])
  })

  // CODEX§16
  it("a listing that fails on a remote machine's open Codex line is asked again once the machine's Codex home is seen there, one that is only late is waited for and not asked for twice, and a machine that answers neither is said to be out of reach in ssh's own words as soon as that check says so", async () => {
    let linkUp = true
    let homeChecks = 0
    deps.machine = fakeMachine({
      run: (command) => {
        if (command === HAS_CODEX_HOME_CMD) homeChecks++
        return { code: linkUp ? 0 : 255, stdout: '', stderr: 'ssh: connect to host box: timed out' }
      }
    })
    const threads = { data: [{ id: A, cwd: '/srv/repo' }] }
    mocks.request.mockImplementation(async () => threads)
    await sessions.refreshMachineHistory('box', true)
    mocks.request.mockReset()
    mocks.request.mockRejectedValueOnce(new Error('line stalled')).mockResolvedValue(threads)
    await sessions.refreshMachineHistory('box', true)
    expect(homeChecks).toBe(2)
    expect(mocks.request).toHaveBeenCalledTimes(3)
    vi.useFakeTimers()
    const late = deferred<typeof threads>()
    mocks.request.mockReset()
    mocks.request.mockReturnValueOnce(late.promise).mockResolvedValue(threads)
    const listed = sessions.refreshMachineHistory('box', true)
    await vi.advanceTimersByTimeAsync(A_MACHINES_LIST_IS_LATE_AFTER_MS)
    expect(homeChecks).toBe(3)
    late.resolve(threads)
    await listed
    expect(mocks.request.mock.calls.map(([, params]) => params.archived)).toEqual([false, true])
    linkUp = false
    mocks.request.mockReturnValue(new Promise(() => {}))
    const saysSo = expect(sessions.refreshMachineHistory('box', true)).rejects.toThrow(
      'ssh: connect to host box: timed out'
    )
    await vi.advanceTimersByTimeAsync(A_MACHINES_LIST_IS_LATE_AFTER_MS)
    await saysSo
  })

  // CODEX§16
  it('Koloft quitting while it waits for a late list from a remote machine opens no new line to that machine', async () => {
    let homeChecks = 0
    deps.machine = fakeMachine({
      run: (command) => {
        if (command === HAS_CODEX_HOME_CMD) homeChecks++
        return { code: 0 }
      }
    })
    await sessions.refreshMachineHistory('box', true)
    vi.useFakeTimers()
    const late = deferred<never>()
    mocks.request.mockReturnValue(late.promise)
    const looked = sessions.refreshMachineHistory('box', true).catch(() => {})
    await vi.advanceTimersByTimeAsync(A_MACHINES_LIST_IS_LATE_AFTER_MS)
    expect(homeChecks).toBe(2)
    const lines = mocks.rpcOptions.length
    await sessions.stopAll()
    late.reject(new Error('Codex RPC connection is closed'))
    await looked
    expect(mocks.rpcOptions).toHaveLength(lines)
  })

  it('opening a session of this Mac by its id before Koloft has read the session list reads it and finds the session; only one the list does not have can no longer be found (the shared stored-sessions plan, so Antigravity too)', async () => {
    mocks.request.mockImplementation(async (_method, params) => ({
      data: params.archived ? [] : [{ id: A, cwd: repo }]
    }))
    const backend = storedBackend(
      sessions,
      ON_DISK,
      { runningElsewhere: async () => false } as never,
      () => false
    )
    expect(await backend.resumePlan(codexSessionKey(A))).toEqual({ action: 'direct', cwd: repo })
    expect(await backend.resumePlan(codexSessionKey(B))).toEqual({
      action: 'unavailable',
      reason: 'not-found'
    })
  })

  it('opening a remote session by its id before Koloft has read that machine’s list reads it and finds the session; a machine out of reach is said to be so, one whose shared connection is full is said to be that, one that wants a sign-in is said to want it first, and only a machine that answered without the session makes it one that can no longer be found (the shared stored-sessions plan, so Antigravity too)', async () => {
    let linkUp = false
    let answersSsh: MachineSaid = {
      code: 255,
      stdout: '',
      stderr: 'ssh: connect to host box: timed out'
    }
    deps.machine = fakeMachine({ run: () => (linkUp ? { code: 0 } : answersSsh) })
    mocks.request.mockImplementation(async (_method, params) => ({
      data: params.archived ? [] : [{ id: A, cwd: '/srv/repo' }]
    }))
    const backend = storedBackend(
      sessions,
      ON_DISK,
      { runningElsewhere: async () => false } as never,
      () => false,
      () => ({ ...ON_DISK, dirExists: async () => true, halfMade: async () => false })
    )
    const planFor = (id: string) => backend.resumePlan(codexSessionKey(id, 'box'))
    expect(await planFor(A)).toEqual({ action: 'unavailable', reason: 'unreachable' })
    answersSsh = SHARED_CONNECTION_IS_FULL
    expect(await planFor(A)).toEqual({ action: 'unavailable', reason: 'connection-full' })
    answersSsh = WANTS_A_SIGN_IN
    expect(await planFor(A)).toEqual({ action: 'unavailable', reason: 'sign-in-first' })
    linkUp = true
    expect(await planFor(A)).toEqual({ action: 'direct', cwd: keyedOn('box', '/srv/repo') })
    expect(await planFor(B)).toEqual({ action: 'unavailable', reason: 'not-found' })
  })

  it('offers the welcome one folder use per thread on this Mac, leaving out archived threads and a remote machine’s', async () => {
    const C = '33333333-3333-4333-8333-333333333333'
    const D = '44444444-4444-4444-8444-444444444444'
    deps.machine = fakeMachine()
    mocks.request.mockImplementation(async (_method, params) => ({
      data: params.archived ? [] : [{ id: D, cwd: '/srv/repo', updatedAt: 900 }]
    }))
    await sessions.refreshMachineHistory('box', true)
    mocks.request.mockImplementation(async (_method, params) => ({
      data: params.archived
        ? [{ id: B, cwd: repo, updatedAt: 300 }]
        : [
            { id: A, cwd: repo, updatedAt: 100 },
            { id: C, cwd: other, createdAt: 200 }
          ]
    }))
    expect(await sessions.localHistoryFolders()).toEqual([
      {
        path: repo,
        sessions: 1,
        mtime: 100_000,
        agents: { codex: { sessions: 1, mtime: 100_000 } }
      },
      {
        path: other,
        sessions: 1,
        mtime: 200_000,
        agents: { codex: { sessions: 1, mtime: 200_000 } }
      }
    ])
  })

  it('reports unavailable history instead of returning an empty successful listing', async () => {
    vi.mocked(sessions['program'].availability).mockResolvedValue({
      id: 'codex',
      available: false,
      reason: 'CLI missing'
    })
    await expect(sessions.historyRows(repo)).rejects.toThrow('CLI missing')
  })

  it('excludes archived native history from restoration and preserves managed members when resume is refused', async () => {
    mocks.request.mockImplementation(async (_method, params) => ({
      data: [{ id: params.archived ? A : B, cwd: repo }]
    }))
    expect((await sessions.historyRows(repo)).map((row) => row.id)).toEqual([codexSessionKey(B)])
    addMember()
    expect(await sessions.transcriptExists(codexSessionKey(A))).toBe(false)
    await expect(sessions.resume({ sessionId: codexSessionKey(A), cwd: repo })).rejects.toThrow(
      `codex unarchive ${A}`
    )
    expect(sessions.members().has(codexSessionKey(A))).toBe(true)
    expect(mocks.create).not.toHaveBeenCalled()
  })

  it('retains archived status when a later history refresh fails partway through', async () => {
    mocks.request.mockImplementation(async (_method, params) => ({
      data: params.archived ? [{ id: A, cwd: repo }] : []
    }))
    await sessions.refreshHistory()
    mocks.request.mockImplementation(async (_method, params) => {
      if (params.archived) throw new Error('archived page unavailable')
      return { data: [] }
    })
    await expect(sessions.historyRows(repo)).rejects.toThrow('archived page unavailable')
    expect(await sessions.transcriptExists(codexSessionKey(A))).toBe(false)
  })

  it('exposes freshly read history to the resume planner without a workspace rescan', async () => {
    mocks.request.mockImplementation(async (_method, params) =>
      params.archived ? { data: [] } : { data: [{ id: A, cwd: repo }] }
    )
    await sessions.refreshHistory()
    expect(sessions.findRow(codexSessionKey(A))).toMatchObject({
      id: codexSessionKey(A),
      cwd: repo
    })
  })

  it('names a tab as one of its workspace, and of no other, while it starts and once its session is bound, until it is being stopped', async () => {
    const first = await sessions.launch({ kind: 'codex', cwd: repo })
    const second = await sessions.launch({ kind: 'codex', cwd: repo })
    expect(sessions.tabsIn(repo)).toEqual([first.id, second.id])
    expect(sessions.tabsIn(other)).toEqual([])
    bind()
    expect(sessions.tabsIn(repo)).toEqual([first.id, second.id])
    const stopping = [sessions.stop(first.id), sessions.stop(second.id)]
    expect(sessions.tabsIn(repo)).toEqual([])
    await Promise.all(stopping)
  })

  it('waits for confirmed stop before clearing a run and retains membership on stop failure', async () => {
    const launched = await sessions.launch({ kind: 'codex', cwd: repo })
    bind()
    const gate = deferred<void>()
    transports[0].stop.mockReturnValueOnce(gate.promise)
    const stopping = sessions.stop(launched.id)
    expect(sessions.hasTab(launched.id)).toBe(true)
    expect(deps.pty.kill).not.toHaveBeenCalled()
    gate.reject(new Error('still running'))
    await expect(stopping).rejects.toThrow('still running')
    expect(sessions.hasTab(launched.id)).toBe(true)
    expect(sessions.members().has(codexSessionKey(A))).toBe(true)
    await sessions.stop(launched.id)
    expect(sessions.hasTab(launched.id)).toBe(false)
    expect(sessions.members().has(codexSessionKey(A))).toBe(true)
  })

  it.each([
    { died: 'at work', cleanUp: 'had failed', by: 'a click' },
    { died: 'at work', cleanUp: 'still runs', by: 'a click' },
    { died: 'at work', cleanUp: 'had failed', by: 'a resume with no mode' },
    { died: 'at work', cleanUp: 'still runs', by: 'a resume with no mode' },
    { died: 'before a resume showed it', cleanUp: 'had failed', by: 'a click' },
    { died: 'before a resume showed it', cleanUp: 'had failed', by: 'a resume with no mode' }
  ])(
    'a killed session with its own worktree, dead $died, whose clean-up $cleanUp, is cleaned up and opened there by $by: neither said to be open nor asked about, as if another session were in its worktree',
    async ({ died, cleanUp, by }) => {
      seedRepo(repo)
      const key = codexSessionKey(A)
      const first = await sessions.launch({ kind: 'codex', cwd: repo, worktree: 'own' })
      const { cwd } = first
      expect(cwd).toBe(path.join(repo, '.claude', 'worktrees', 'own'))
      bind(0, A, cwd)
      let killed = first.id
      if (died !== 'at work') {
        await sessions.stop(first.id)
        killed = (await sessions.resume({ sessionId: key, cwd })).id
      }
      const backend = storedBackend(
        sessions,
        { ...ON_DISK, occupantOf: (dir: string) => sessions.occupantOf(dir) },
        { runningElsewhere: async () => false } as never,
        () => false
      )
      const { stop } = transports.at(-1)!
      Object.assign(deps.pty, { get: (tabId: string) => ({ alive: tabId !== killed }) })
      const gate = deferred<void>()
      stop.mockReturnValueOnce(gate.promise)
      const stopping = sessions.stop(killed, 1)
      if (cleanUp === 'had failed') {
        gate.reject(new Error('still running'))
        await expect(stopping).rejects.toThrow('still running')
      } else setTimeout(() => gate.resolve(), 20)

      if (by === 'a click')
        expect(await backend.resumePlan(key)).toMatchObject({ action: 'direct', cwd })
      const again = await backend.resume({
        sessionId: key,
        cwd,
        mode: by === 'a click' ? 'direct' : undefined
      })
      expect(again).toMatchObject({ ok: true, cwd })
      expect(stop).toHaveBeenCalledTimes(cleanUp === 'had failed' ? 2 : 1)
      expect(sessions.tabsIn(repo)).not.toContain(killed)
      expect(sessions.hasTab(killed)).toBe(false)
    }
  )

  // CODEX§15
  it('a launch and a resume both run in the account home the picker chose, since every home shares one sessions folder', async () => {
    const first = await sessions.launch({ kind: 'codex', cwd: repo })
    expect(transports[0].options.env?.CODEX_HOME).toBe('/homes/work')
    expect(vi.mocked(deps.pty.create).mock.calls[0][0].processEnv?.CODEX_HOME).toBe('/homes/work')
    bind()
    expect(sessions.list()[0].pickedAccount).toBe('work')
    await sessions.stop(first.id)

    vi.mocked(deps.pickHome).mockReturnValue({ account: 'home', home: '/homes/home' })
    await sessions.resume({ sessionId: codexSessionKey(A), cwd: repo })
    expect(transports[1].options.env?.CODEX_HOME).toBe('/homes/home')
  })

  // CODEX§12
  it("a Codex tab's Scratchpad is the folder Codex saves the thread's images in, under the account home the tab runs in", async () => {
    await sessions.launch({ kind: 'codex', cwd: repo })
    bind()
    expect(sessions.list()[0].scratchpadDir).toBe(`/homes/work/generated_images/${A}`)
  })

  // CODEX§12
  it("a remote Codex thread's images folder is found under the machine's CODEX_HOME that holds its rollout, and is unknown while the thread names no rollout", () => {
    const rollout = `/home/u/.koloft/codex-home/sessions/2026/10/31/rollout-x-${A}.jsonl`
    expect(machineImagesDir('box', A, rollout)).toBe(
      keyedOn('box', `/home/u/.koloft/codex-home/generated_images/${A}`)
    )
    expect(machineImagesDir('box', A, null)).toBeUndefined()
  })

  it('a second launch started while the first is still opening already counts the first one on its account, so the picker can steer it elsewhere; a tab being closed no longer counts', async () => {
    const seen: string[][] = []
    vi.mocked(deps.pickHome).mockImplementation(() => {
      seen.push(sessions.launchedSessions().map((s) => s.account ?? ''))
      return { account: 'work', home: '/homes/work' }
    })
    const [first] = await Promise.all([
      sessions.launch({ kind: 'codex', cwd: repo }),
      sessions.launch({ kind: 'codex', cwd: repo })
    ])
    expect(seen).toEqual([[], ['work']])
    expect(sessions.launchedSessions().map((s) => s.account)).toEqual(['work', 'work'])
    const closing = sessions.stop(first.id)
    expect(sessions.launchedSessions().map((s) => s.account)).toEqual(['work'])
    await closing
  })

  it('a launch whose model only some accounts list asks the picker among those accounts, and runs the picked account’s own id of the model', async () => {
    const modelOnAccounts = { work: 'gpt-6.1-sol', home: 'gpt-6.3-sol' }
    vi.mocked(deps.pickHome).mockReturnValue({ account: 'work', home: '/homes/work' })
    await sessions.launch({ kind: 'codex', cwd: repo, model: 'gpt-6.3-sol', modelOnAccounts })
    expect(vi.mocked(deps.pickHome)).toHaveBeenCalledWith(undefined, modelOnAccounts)
    const argv = vi.mocked(deps.pty.create).mock.calls[0][0].argv!
    expect(argv[argv.indexOf('-m') + 1]).toBe('gpt-6.1-sol')
  })

  // CODEX§14 CODEX§15
  describe('a Codex conversation opened again', () => {
    const listed = (...ids: string[]) => ({
      data: ids.map((id) => ({
        id,
        supportedReasoningEfforts: ['low', 'medium', 'high'].map((reasoningEffort) => ({
          reasoningEffort
        }))
      }))
    })
    const UP_TO_6_1 = listed('gpt-6.1-sol', 'gpt-6-sol', 'gpt-6-luna')
    const UP_TO_6_2 = listed('gpt-6.1-sol', 'gpt-7-astra', 'gpt-6.2-sol', 'gpt-6-luna')
    const onSol = (version: string, reasoningEffort: string | null = 'high') => ({
      model: `gpt-${version}-sol`,
      reasoningEffort,
      modelProvider: 'openai'
    })
    const codexAnswers = (thread: object, models: unknown): void => {
      mocks.request.mockImplementation(async (method: string, _params: unknown, home?: string) => {
        if (method === 'thread/read')
          return { thread: { id: A, ...(home === deps.homeOf(A) && thread) } }
        if (method === 'model/list') return home === '/homes/work' ? models : UP_TO_6_1
        return historyOrTrustedHooks(method)
      })
    }
    const launched = (): string => {
      const { executable, argv } = vi.mocked(deps.pty.create).mock.calls[0][0]
      return [executable, ...argv!].join(' ')
    }
    const named = (): string => {
      const model = /-m'? '?([\w.-]+)/.exec(launched())?.[1]
      const effort = /model_reasoning_effort="(\w+)"/.exec(launched())?.[1]
      return [model ?? 'no model', effort].filter(Boolean).join(' at ')
    }

    it.each([
      {
        ran: 'on an older version',
        thread: onSol('6.1'),
        names: 'gpt-6.2-sol at high'
      },
      {
        ran: 'at a thinking level the newer version does not take',
        thread: onSol('6.1', 'xhigh'),
        names: 'gpt-6.2-sol'
      },
      { ran: 'on the newest already', thread: onSol('6.2'), names: 'no model' },
      {
        ran: 'on the newest already, on another account',
        thread: onSol('6.2'),
        lastHome: '/homes/home',
        names: 'gpt-6.2-sol at high'
      },
      {
        ran: 'on the newest already, started outside Koloft',
        thread: onSol('6.2'),
        lastHome: undefined,
        names: 'no model'
      },
      {
        ran: 'on a version newer than any this account lists, on another account',
        thread: onSol('6.3'),
        lastHome: '/homes/home',
        names: 'no model'
      },
      {
        ran: 'on another provider than Codex’s own',
        thread: { ...onSol('6.1'), modelProvider: 'gateway' },
        names: 'no model'
      },
      {
        ran: 'on an older version, its caller naming a model',
        thread: onSol('6.1'),
        asked: { model: 'gpt-6-luna' },
        names: 'gpt-6-luna'
      }
    ])('one that last ran $ran names $names', async ({ thread, names, asked, ...ran }) => {
      const lastHome = 'lastHome' in ran ? ran.lastHome : '/homes/work'
      vi.mocked(deps.homeOf).mockReturnValue(lastHome)
      codexAnswers(thread, UP_TO_6_2)
      addMember()
      await sessions.resume({ sessionId: codexSessionKey(A), cwd: repo, ...asked })
      expect(named()).toBe(names)
    })

    // CODEX§14 CODEX§16
    it.each<{ ran: string; seen: object; now?: object; names: string }>([
      {
        ran: 'on an older version',
        seen: onSol('6.1'),
        now: onSol('6.1'),
        names: 'gpt-6.2-sol at high'
      },
      {
        ran: 'on the newest already',
        seen: onSol('6.2'),
        now: onSol('6.2'),
        names: 'no model'
      },
      {
        ran: 'on another model, picked in plain codex there',
        seen: onSol('6.2'),
        now: { ...onSol('6.2', 'medium'), model: 'gpt-6-luna' },
        names: 'gpt-6-luna at medium'
      },
      {
        ran: 'at another thinking level, picked in plain codex there',
        seen: onSol('6.2'),
        now: onSol('6.2', 'low'),
        names: 'gpt-6.2-sol at low'
      },
      {
        ran: 'on another model, picked in plain codex there, that has a newer version by now',
        seen: { ...onSol('6.1'), model: 'gpt-6-luna' },
        now: onSol('6.1', 'medium'),
        names: 'gpt-6.2-sol at medium'
      },
      {
        ran: 'on a version newer than any this account lists, picked in plain codex there',
        seen: onSol('6.1'),
        now: onSol('6.3', 'medium'),
        names: 'gpt-6.3-sol at medium'
      },
      {
        ran: 'on the newest in plain codex, never in Koloft',
        seen: {},
        now: onSol('6.2'),
        names: 'no model'
      },
      {
        ran: 'on an older version in plain codex, never in Koloft',
        seen: {},
        now: onSol('6.1'),
        names: 'gpt-6.2-sol at high'
      },
      {
        ran: 'on an older version, as far as Koloft knows when nothing newer can be read',
        seen: onSol('6.1'),
        names: 'gpt-6.2-sol at high'
      }
    ])('one on another machine that last ran $ran names $names', async ({ seen, now, names }) => {
      await resumedOnAnotherMachine(seen, async () => {
        if (!now) throw codexRefuses('session is archived')
        return { thread: { id: A }, ...now }
      })
      expect(named()).toBe(names)
    })

    // CODEX§14 CODEX§16
    it('one on another machine still moves to the newer version of its model, within five seconds, when the Codex that reads what plain codex last ran there never answers', async () => {
      const asked = deferred<void>()
      vi.useFakeTimers()
      const resuming = resumedOnAnotherMachine(onSol('6.1'), () => {
        asked.resolve()
        return new Promise(() => {})
      })
      await asked.promise
      await vi.advanceTimersByTimeAsync(A_RESUME_WAITS_FOR_CODEX_AT_MOST_MS)
      await resuming
      expect(named()).toBe('gpt-6.2-sol at high')
    })

    async function resumedOnAnotherMachine(
      seen: object,
      readAside: () => Promise<object>
    ): Promise<void> {
      deps.machine = fakeMachine()
      deps.remoteDirExists = async () => true
      vi.mocked(sessions['program'].availability).mockRestore()
      codexAnswers(seen, UP_TO_6_2)
      const others = mocks.request.getMockImplementation()!
      mocks.request.mockImplementation(async (method: string, ...rest: unknown[]) => {
        return method === 'thread/resume' ? readAside() : others(method, ...rest)
      })
      const cwd = keyedOn('box', '/srv/repo')!
      const key = codexSessionKey(A, 'box')
      sessions.store.upsertMember({
        id: A,
        key,
        workspacePath: cwd,
        cwd,
        title: 'Saved',
        createdAt: 1,
        updatedAt: 1
      })
      await sessions.resume({ sessionId: key, cwd })
    }

    it.each([
      { what: 'refuses to list the models', answer: () => Promise.reject(new Error('no login')) },
      { what: 'never answers', answer: () => new Promise(() => {}) }
    ])('still starts, naming no model, when Codex $what', async ({ answer }) => {
      vi.mocked(deps.homeOf).mockReturnValue('/homes/work')
      codexAnswers(onSol('6.1'), undefined)
      const others = mocks.request.getMockImplementation()!
      const asked = deferred<void>()
      mocks.request.mockImplementation((method: string, ...rest: unknown[]) => {
        if (method !== 'model/list') return others(method, ...rest)
        asked.resolve()
        return answer()
      })
      addMember()
      vi.useFakeTimers()
      const resuming = sessions.resume({ sessionId: codexSessionKey(A), cwd: repo })
      await asked.promise
      await vi.advanceTimersByTimeAsync(A_RESUME_WAITS_FOR_CODEX_AT_MOST_MS)
      await resuming
      expect(named()).toBe('no model')
    })
  })

  it('a Codex tab says which account it was launched on, and none once it is gone', async () => {
    vi.mocked(deps.pickHome).mockReturnValue({ account: 'work', home: '/homes/work' })
    const { id } = await sessions.launch({ kind: 'codex', cwd: repo })

    expect(sessions.accountPickedFor(id)).toEqual({ name: 'work', kind: 'codex-home' })
    await sessions.stop(id)
    expect(sessions.accountPickedFor(id)).toBeUndefined()
  })

  // CODEX§15
  it('lists history from the default home every account home shares, tells a thread has a transcript from the file its listing named without asking Codex, and reads a thread whose listed file is not written yet on that same app-server', async () => {
    const written = path.join(directory, 'rollout-a.jsonl')
    const later = path.join(directory, 'rollout-b.jsonl')
    fs.writeFileSync(written, '')
    mocks.request.mockImplementation(async (method, params) => {
      if (method === 'thread/read') return { thread: { id: B, cwd: repo, path: later } }
      return params.archived
        ? { data: [] }
        : {
            data: [
              { id: A, cwd: repo, path: written },
              { id: B, cwd: repo, path: later }
            ]
          }
    })
    expect((await sessions.historyRows(repo)).map((row) => row.id).sort()).toEqual(
      [codexSessionKey(A), codexSessionKey(B)].sort()
    )
    const asked = mocks.request.mock.calls.length
    expect(await sessions.transcriptExists(codexSessionKey(A))).toBe(true)
    expect(mocks.request.mock.calls.length).toBe(asked)
    expect(await sessions.transcriptExists(codexSessionKey(B))).toBe(false)
    fs.writeFileSync(later, '')
    expect(await sessions.transcriptExists(codexSessionKey(B))).toBe(true)
    expect(mocks.request.mock.calls.slice(asked).map(([method]) => method)).toEqual(['thread/read'])
    expect(mocks.rpcHomes).toEqual([undefined])
  })

  // CODEX§15
  it('reads what a closed session said from the account home that ran it, and a session with no such home is resumed in the default home by an app-server closed at once, with none of its project’s own settings, then read there, at most once a run', async () => {
    const said = [
      {
        completedAt: 1,
        items: [
          { type: 'userMessage', content: [{ type: 'text', text: 'Hello' }] },
          { type: 'agentMessage', text: 'Hi there' }
        ]
      }
    ]
    const indexed = new Set<string | undefined>(['/homes/work'])
    mocks.request.mockImplementation(async (method, _params, home) => {
      if (method === 'thread/resume') indexed.add(home)
      if (method === 'thread/read' || method === 'thread/resume')
        return { thread: { id: A, cwd: repo, turns: indexed.has(home) ? said : [] } }
      return historyOrTrustedHooks(method)
    })
    vi.mocked(deps.homeOf).mockImplementation((key) =>
      key === codexSessionKey(A) ? '/homes/work' : undefined
    )
    const texts = (turns: { reply: string }[]) => turns.map((t) => t.reply)

    expect(texts(await sessions.readTurns(codexSessionKey(A), 5))).toEqual(['Hi there'])
    expect(mocks.request.mock.calls.map(([m, , home]) => `${m} ${home}`)).toEqual([
      'thread/read /homes/work'
    ])

    mocks.request.mockClear()
    expect(texts(await sessions.readTurns(codexSessionKey(B), 5))).toEqual(['Hi there'])
    expect(mocks.request.mock.calls.map(([m, , home]) => `${m} ${home}`)).toEqual([
      'thread/read undefined',
      'thread/read undefined',
      'thread/resume undefined',
      'thread/read undefined'
    ])
    expect(mocks.request.mock.calls[2][1]).toMatchObject({
      threadId: B,
      config: { projects: { [repo]: { trust_level: 'untrusted' } } }
    })
    const [, , resumed, reread] = mocks.request.mock.invocationCallOrder
    expect(mocks.close.mock.invocationCallOrder.some((at) => at > resumed && at < reread)).toBe(
      true
    )

    indexed.delete(undefined)
    mocks.request.mockClear()
    expect(await sessions.readTurns(codexSessionKey(B), 5)).toEqual([])
    expect(mocks.request.mock.calls.map(([m, , home]) => `${m} ${home}`)).toEqual([
      'thread/read undefined',
      'thread/read undefined'
    ])
  })

  // CODEX§15
  it('two reads at once of a session the default home has not loaded both wait for its one resume, and a resume that failed is logged and not tried again in this run', async () => {
    const said = [{ completedAt: 1, items: [{ type: 'agentMessage', text: 'Hi there' }] }]
    const loaded = new Set<string>()
    const resumeOfA = deferred<void>()
    mocks.request.mockImplementation(async (method, params: { threadId: string }) => {
      if (method === 'thread/resume' && params.threadId === B) throw new Error('timed out')
      if (method === 'thread/resume') await resumeOfA.promise
      if (method === 'thread/resume') loaded.add(params.threadId)
      if (method === 'thread/read' || method === 'thread/resume')
        return { thread: { id: params.threadId, turns: loaded.has(params.threadId) ? said : [] } }
      return historyOrTrustedHooks(method)
    })
    vi.mocked(deps.homeOf).mockReturnValue(undefined)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const calls = (method: string, id: string) =>
      mocks.request.mock.calls.filter(([m, p]) => m === method && p.threadId === id).length
    const replies = (turns: { reply: string }[]) => turns.map((t) => t.reply)

    const both = Promise.all([0, 1].map(() => sessions.readTurns(codexSessionKey(A), 5)))
    await vi.waitFor(() => expect(calls('thread/resume', A)).toBe(1))
    await vi.waitFor(() => expect(calls('thread/read', A)).toBe(3))
    resumeOfA.resolve()
    expect((await both).map(replies)).toEqual([['Hi there'], ['Hi there']])
    expect(calls('thread/resume', A)).toBe(1)

    expect(await sessions.readTurns(codexSessionKey(B), 5)).toEqual([])
    expect(logged).toHaveBeenCalledWith(expect.stringContaining(`could not load ${B}`))
    expect(await sessions.readTurns(codexSessionKey(B), 5)).toEqual([])
    expect(calls('thread/resume', B)).toBe(1)
    logged.mockRestore()
  })

  describe('what a closed session on a machine said', () => {
    const replied = (...texts: string[]) =>
      texts.map((text) => ({ completedAt: 1, items: [{ type: 'agentMessage', text }] }))
    const readers = () =>
      mocks.rpcOptions.filter(({ args }) => args?.at(-1) === READS_WITHOUT_HOLDING_CMD)
    const isAskedOfAReader = () => mocks.rpcOptions.at(-1) === readers().at(-1)
    const replies = async () =>
      (await sessions.readTurns(codexSessionKey(A, 'box'), 5)).map((turn) => turn.reply)

    // CODEX§11 CODEX§16 CODEX§47
    it('is read anew each time, by an app-server of its own there that holds no session: one open in a terminal there can be read, turns taken on with plain codex later are read too, and neither its project’s own settings, under the folder’s real name either, nor the MCP servers of the person there start', async () => {
      deps.machine = fakeMachine({
        sh: (_script, args) =>
          args[0] === '/srv/link/repo' ? { code: 0, stdout: '/data/repo\n' } : { code: 1 }
      })
      const turns = replied('Hi there')
      const readersThatLoaded = new Set<unknown>()
      mocks.request.mockImplementation(async (method) => {
        if (method === 'thread/resume') {
          if (!isAskedOfAReader()) throw codexRefuses('already has an active writer')
          readersThatLoaded.add(readers().at(-1))
        }
        if (method === 'thread/read' || method === 'thread/resume') {
          const loaded = isAskedOfAReader() && readersThatLoaded.has(readers().at(-1))
          return { thread: { id: A, cwd: '/srv/link/repo', turns: loaded ? [...turns] : [] } }
        }
        if (method === 'config/read')
          return { config: { mcp_servers: { notes: { command: 'notes-mcp' }, tickets: {} } } }
        return historyOrTrustedHooks(method)
      })

      expect(await replies()).toEqual(['Hi there'])
      turns.push(...replied('And on, in a terminal'))
      expect(await replies()).toEqual(['Hi there', 'And on, in a terminal'])

      expect(readers()).toHaveLength(2)
      expect(readers()[0]).toMatchObject({ binary: 'ssh', args: expect.arrayContaining(['box']) })
      expect(mocks.close).toHaveBeenCalledTimes(2)
      const [resumed] = mocks.request.mock.calls.filter(([method]) => method === 'thread/resume')
      const untrusted = { trust_level: 'untrusted' }
      expect(resumed[1]).toEqual({
        threadId: A,
        config: {
          mcp_servers: { notes: { enabled: false }, tickets: { enabled: false } },
          projects: {
            '/srv/link/repo': untrusted,
            '/srv/link': untrusted,
            '/srv': untrusted,
            '/data/repo': untrusted,
            '/data': untrusted
          }
        }
      })
    })

    // CODEX§16
    it('holds, for a fork, the turns it took over from the session it came from and the one before that, and only its own once those cannot be read', async () => {
      const C = '33333333-3333-4333-8333-333333333333'
      deps.machine = fakeMachine()
      const cameFrom: Record<string, string | undefined> = { [A]: B, [B]: C }
      const own: Record<string, object[]> = {
        [A]: replied('fork'),
        [B]: replied('source'),
        [C]: replied('first')
      }
      const loaded = new Map<unknown, Set<string>>()
      const refused = new Set<string>()
      const loadedByThisReader = () => loaded.get(readers().at(-1)) ?? new Set()
      const turnsOf = (id: string): object[] => [
        ...(cameFrom[id] && loadedByThisReader().has(cameFrom[id]) ? turnsOf(cameFrom[id]) : []),
        ...own[id]
      ]
      mocks.request.mockImplementation(async (method, { threadId }: { threadId: string }) => {
        if (method === 'thread/resume') {
          if (refused.has(threadId)) throw codexRefuses('session is archived')
          loaded.set(readers().at(-1), loadedByThisReader().add(threadId))
        }
        if (method === 'thread/read' || method === 'thread/resume')
          return {
            thread: {
              id: threadId,
              cwd: '/srv/repo',
              forkedFromId: cameFrom[threadId] ?? null,
              turns: loadedByThisReader().has(threadId) ? turnsOf(threadId) : []
            }
          }
        return historyOrTrustedHooks(method)
      })
      expect(await replies()).toEqual(['first', 'source', 'fork'])
      for (const [method, params] of mocks.request.mock.calls)
        if (method === 'thread/resume')
          expect(params.config.projects['/srv/repo']).toEqual({ trust_level: 'untrusted' })
      expect(readers()).toHaveLength(1)

      for (const id of [B, C]) refused.add(id)
      expect(await replies()).toEqual(['fork'])
    })

    // CODEX§47
    it('is read from the app-server that lists the sessions there when one of its own cannot load it, as with an archived one, and says why it cannot be read when that one knows no turns either', async () => {
      deps.machine = fakeMachine()
      const turnsKoloftsHomeKnows = replied('Put away')
      mocks.request.mockImplementation(async (method) => {
        if (method === 'thread/resume') throw codexRefuses('session is archived')
        if (method === 'thread/read')
          return {
            thread: {
              id: A,
              cwd: '/srv/repo',
              turns: isAskedOfAReader() ? [] : [...turnsKoloftsHomeKnows]
            }
          }
        return historyOrTrustedHooks(method)
      })
      expect(await replies()).toEqual(['Put away'])
      expect(readers()).toHaveLength(1)
      expect(mocks.close).toHaveBeenCalledTimes(1)

      turnsKoloftsHomeKnows.length = 0
      await expect(replies()).rejects.toThrow('session is archived')
    })
  })

  // CODEX§15
  it('a closed session whose account home cannot be read is read from the default home instead', async () => {
    mocks.request.mockImplementation(async (method, _params, home) => {
      if (method === 'thread/read' && home === '/homes/gone') throw new Error('thread not found')
      if (method === 'thread/read')
        return {
          thread: {
            id: A,
            cwd: repo,
            turns: [{ completedAt: 1, items: [{ type: 'agentMessage', text: 'Still here' }] }]
          }
        }
      return historyOrTrustedHooks(method)
    })
    vi.mocked(deps.homeOf).mockReturnValue('/homes/gone')
    const turns = await sessions.readTurns(codexSessionKey(A), 5)
    expect(turns.map((t) => t.reply)).toEqual(['Still here'])
  })

  describe('what a session said with the questions it asked in between, which only its rollout holds (CODEX§20)', () => {
    const COLOUR = {
      id: 'colour',
      question: 'Which colour?',
      options: [
        { label: 'Red', description: 'Choose red.' },
        { label: 'Green', description: 'Choose "green".' }
      ]
    }
    const SIZE = { id: 'size', question: 'Which size?', options: [{ label: 'S' }, { label: 'L' }] }
    const payload = (type: string, of: object): object => ({
      timestamp: '2026-12-21T10:00:00.000Z',
      type,
      payload: of
    })
    const message = (type: 'UserMessage' | 'AgentMessage', id: string): object =>
      payload('event_msg', { type: 'item_completed', item: { type, id, content: [] } })
    const plainCall = (call_id: string): object =>
      payload('response_item', {
        type: 'function_call',
        name: 'request_user_input',
        arguments: JSON.stringify({ questions: [COLOUR, SIZE] }),
        call_id
      })
    const literal = ({ id, question, options }: typeof COLOUR | typeof SIZE): string => {
      const each = options.map((o) =>
        Object.entries(o)
          .map(([k, v]) => `${k}:${JSON.stringify(v)}`)
          .join(',')
      )
      return `{header:"Pick",id:"${id}",question:${JSON.stringify(question)},options:[{${each.join('},{')}}]}`
    }
    const callFromCodeMode = (call_id: string): object =>
      payload('response_item', {
        type: 'custom_tool_call',
        call_id,
        name: 'exec',
        input: `text(await tools.message_user__request_user_input({questions:[${literal(COLOUR)},${literal(SIZE)}]}))`
      })
    const output = (call_id: string, words: string): object =>
      payload('response_item', { type: 'function_call_output', call_id, output: words })
    const bothAnswers = JSON.stringify({
      answers: {
        size: { answers: ['None of the above', 'user_note: medium please'] },
        colour: { answers: ['Green'] }
      }
    })
    const verified = (call_id: string, questions: object[]): object =>
      payload('retained_context', { type: 'verified_answer', call_id, questions })
    const colourVerified = {
      question: 'Which colour?\nGreen: Choose "green".',
      answer: 'Green'
    }
    const sizeVerified = {
      question: 'Which size?',
      answer: 'None of the above\nuser_note: medium please'
    }
    const ASKED_AND_ANSWERED: [string, object[]][] = [
      [
        'called plainly',
        [
          plainCall('call_1'),
          verified('call_1', [colourVerified, sizeVerified]),
          output('call_1', bothAnswers)
        ]
      ],
      [
        'called plainly by an older Codex, which kept no verified answer',
        [plainCall('call_1'), output('call_1', bothAnswers)]
      ],
      [
        'called plainly, with a verified answer to only one of the two after the call’s own output',
        [plainCall('call_1'), output('call_1', bothAnswers), verified('call_1', [colourVerified])]
      ],
      [
        'called from code mode, whose verified answer names another call',
        [
          callFromCodeMode('call_1'),
          verified('exec-932da096', [colourVerified, sizeVerified]),
          payload('response_item', {
            type: 'custom_tool_call_output',
            call_id: 'call_1',
            output: 'Script running with cell ID 1'
          })
        ]
      ]
    ]
    const rolloutWith = (asked: object[]): string =>
      [
        payload('session_meta', { id: A, base_instructions: 'request_user_input answers' }),
        message('UserMessage', 'u1'),
        message('AgentMessage', 'a1'),
        ...asked,
        message('UserMessage', 'u2'),
        message('AgentMessage', 'a2'),
        message('UserMessage', 'u3'),
        message('AgentMessage', 'a3'),
        plainCall('call_3'),
        output('call_3', 'aborted by user after 0.1s')
      ]
        .map((r) => JSON.stringify(r) + '\n')
        .join('')
    const user = (id: string, text: string): object => ({
      type: 'userMessage',
      id,
      content: [{ type: 'text', text }]
    })
    const agent = (id: string, text: string): object => ({ type: 'agentMessage', id, text })
    const TURNS = [
      {
        id: 't1',
        status: 'completed',
        completedAt: 1,
        items: [
          user('u1', 'paint the door'),
          agent('a1', 'Two things first.'),
          user('u2', 'the window too'),
          agent('a2', 'Both done.')
        ]
      },
      {
        id: 't2',
        status: 'interrupted',
        completedAt: 2,
        items: [user('u3', 'and the roof?'), agent('a3', 'Again.')]
      }
    ]
    const asked = (...answers: (string | undefined)[]): unknown => [
      ['Which colour?', ['Red — Choose red.', 'Green — Choose "green".'], answers[0]],
      ['Which size?', ['S', 'L'], answers[1]]
    ]
    const FIRST_TURN = [
      'owner: paint the door',
      'assistant: Two things first.',
      asked('Green', 'medium please'),
      'owner: the window too',
      'assistant: Both done.'
    ]
    const SECOND_TURN = ['owner: and the roof?', 'assistant: Again.', asked()]
    const MESSAGES_ALONE = [
      FIRST_TURN.filter((l) => typeof l === 'string'),
      SECOND_TURN.filter((l) => typeof l === 'string')
    ]

    const read = async (key: string, n: number): Promise<unknown[]> =>
      (await sessions.readTurnsInOrder(key, n)).map((turn) =>
        turn.lines.map((l) =>
          l.who === 'question'
            ? l.questions.map((q) => [
                q.question,
                q.options.map((o) => (o.description ? `${o.label} — ${o.description}` : o.label)),
                q.answer
              ])
            : `${l.who}: ${l.text}`
        )
      )
    const codexKnows = (rollout: string, home?: string): void => {
      mocks.request.mockImplementation(async (method, params, askedHome) => {
        if (method !== 'thread/read') return historyOrTrustedHooks(method)
        if (askedHome !== home) throw new Error('thread not found')
        return {
          thread: { id: A, cwd: repo, path: rollout, turns: params.includeTurns ? TURNS : [] }
        }
      })
    }
    const machineRunsTheRealShell = (): MachineDeps =>
      fakeMachine({
        sh: (script, args) => {
          const { status, stdout, stderr } = spawnSync('sh', ['-c', script, 'sh', ...args], {
            encoding: 'utf8'
          })
          return { code: status, stdout, stderr }
        }
      })

    it.each(ASKED_AND_ANSWERED)(
      'a closed session’s two questions, %s, stand where they were asked with their options and what the owner picked or wrote, and one the owner stopped has no answer',
      async (_how, records) => {
        const rollout = path.join(directory, 'rollout-a.jsonl')
        fs.writeFileSync(rollout, rolloutWith(records))
        codexKnows(rollout)
        expect(await read(codexSessionKey(A), 5)).toEqual([FIRST_TURN, SECOND_TURN])
        expect(await read(codexSessionKey(A), 1)).toEqual([SECOND_TURN])
      }
    )

    it('a session on a remote machine shows them the same, read from the file on that machine', async () => {
      const rollout = path.join(directory, "it's a rollout.jsonl")
      fs.writeFileSync(rollout, rolloutWith(ASKED_AND_ANSWERED[0][1]))
      codexKnows(rollout)
      deps.machine = machineRunsTheRealShell()
      expect(await read(codexSessionKey(A, 'box'), 5)).toEqual([FIRST_TURN, SECOND_TURN])
    })

    it('a session another account’s home ran shows them before any listing has it', async () => {
      const rollout = path.join(directory, 'rollout-a.jsonl')
      fs.writeFileSync(rollout, rolloutWith(ASKED_AND_ANSWERED[0][1]))
      codexKnows(rollout, '/homes/work')
      vi.mocked(deps.homeOf).mockReturnValue('/homes/work')
      expect(await read(codexSessionKey(A), 5)).toEqual([FIRST_TURN, SECOND_TURN])
    })

    const heard = (method: string, params: object): void =>
      transports[0].options.onFrame('server', { method, params: { threadId: A, ...params } })
    const hearsTheRestOf = (turn: (typeof TURNS)[number]): void => {
      for (const item of turn.items) heard('item/completed', { turnId: turn.id, item })
      heard('turn/completed', { turn: { id: turn.id, status: turn.status } })
    }
    const hears = (turn: (typeof TURNS)[number]): void => {
      heard('turn/started', { turn: { id: turn.id } })
      hearsTheRestOf(turn)
    }

    it('an open tab shows them among the messages it heard live', async () => {
      const rollout = path.join(directory, 'rollout-a.jsonl')
      fs.writeFileSync(rollout, rolloutWith(ASKED_AND_ANSWERED[0][1]))
      codexKnows(rollout)
      await sessions.launch({ kind: 'codex', cwd: repo })
      bind()
      TURNS.forEach(hears)
      expect(await read(codexSessionKey(A), 5)).toEqual([FIRST_TURN, SECOND_TURN])
    })

    // CODEX§16
    it.each([
      ['after its first turn', 'idle'],
      ['in the middle of its first turn', 'active']
    ])(
      'an open tab resumed %s, whose resume reply carries no old turns, shows what was said and asked before the resume and what it heard since, each once and in order',
      async (_when, type) => {
        const rollout = path.join(directory, 'rollout-a.jsonl')
        fs.writeFileSync(rollout, rolloutWith(ASKED_AND_ANSWERED[0][1]))
        codexKnows(rollout)
        addMember()
        await sessions.resume({ sessionId: codexSessionKey(A), cwd: repo })
        const receive = transports[0].options.onFrame
        receive('client', {
          id: 1,
          method: 'thread/resume',
          params: { threadId: A, excludeTurns: true }
        })
        const status = type === 'active' ? { type, activeFlags: [] } : { type }
        const thread = { id: A, cwd: repo, name: 'A session', createdAt: 1, turns: [], status }
        receive('server', { id: 1, result: { thread } })
        if (type === 'active') hearsTheRestOf({ ...TURNS[0], items: TURNS[0].items.slice(3) })
        hears(TURNS[1])
        const all = [...FIRST_TURN, ...SECOND_TURN]
        expect((await read(codexSessionKey(A), 5)).flat()).toEqual(all)
      }
    )

    it.each(['this Mac', 'a remote machine'])(
      'a session on %s whose rollout cannot be read still shows every message, and the owner is told once, not at each read',
      async (where) => {
        codexKnows(path.join(directory, 'gone.jsonl'))
        deps.machine = machineRunsTheRealShell()
        const key = codexSessionKey(A, where === 'this Mac' ? undefined : 'box')
        expect(await read(key, 5)).toEqual(MESSAGES_ALONE)
        expect(await read(key, 5)).toEqual(MESSAGES_ALONE)
        expect(deps.error).toHaveBeenCalledTimes(1)
      }
    )
  })

  // CODEX§15
  it('a thread whose rollout Codex compressed to .jsonl.zst still has a transcript, on this Mac and on a remote machine, though its listing still names the .jsonl', async () => {
    const listed = path.join(directory, 'rollout-a.jsonl')
    const read = path.join(directory, 'rollout-b.jsonl')
    fs.writeFileSync(listed + '.zst', '')
    fs.writeFileSync(read + '.zst', '')
    mocks.request.mockImplementation(async (method, params) => {
      if (method === 'thread/read') return { thread: { id: B, cwd: repo, path: read } }
      return params.archived ? { data: [] } : { data: [{ id: A, cwd: repo, path: listed }] }
    })
    await sessions.refreshHistory()
    expect(await sessions.transcriptExists(codexSessionKey(A))).toBe(true)
    expect(await sessions.transcriptExists(codexSessionKey(B))).toBe(true)

    const onMachine = new Set<string>()
    deps.machine = fakeMachine({ sh: (_script, [file]) => ({ code: onMachine.has(file) ? 0 : 1 }) })
    mocks.request.mockImplementation(async () => ({
      thread: { id: B, cwd: '/srv/repo', path: '/srv/rollout-b.jsonl' }
    }))
    const remote = codexSessionKey(B, 'box')
    expect(await sessions.transcriptExists(remote)).toBe(false)
    onMachine.add('/srv/rollout-b.jsonl.zst')
    expect(await sessions.transcriptExists(remote)).toBe(true)
  })

  // CODEX§24
  it('a search offers the threads of the given workspaces but no archived one, and asks thread/search once, in the default home every account shares', async () => {
    const C = '33333333-3333-4333-8333-333333333333'
    const D = '44444444-4444-4444-8444-444444444444'
    mocks.request.mockImplementation(async (method, params) => {
      if (method === 'thread/list')
        return params.archived
          ? { data: [{ id: D, cwd: repo, name: 'Parser, archived' }] }
          : {
              data: [
                { id: A, cwd: repo, name: 'Parser plan' },
                { id: B, cwd: repo, name: 'Quiet title' },
                { id: C, cwd: other, name: 'Elsewhere' }
              ]
            }
      if (method !== 'thread/search') return { data: [] }
      return {
        data: [
          { snippet: '... the PARSER crashed on an empty file', thread: { id: B, cwd: repo } },
          { snippet: 'parser here too', thread: { id: C, cwd: other } }
        ],
        nextCursor: null
      }
    })
    await sessions.refreshHistory()
    expect(
      sessions
        .searchable([repo])
        .map((c) => [c.row.id, c.row.backendId, c.workspacePath])
        .sort()
    ).toEqual(
      [
        [codexSessionKey(A), 'codex', repo],
        [codexSessionKey(B), 'codex', repo]
      ].sort()
    )
    expect(await sessions.searchSnippets('parser')).toEqual([
      { id: codexSessionKey(B), snippet: '... the PARSER crashed on an empty file' },
      { id: codexSessionKey(C), snippet: 'parser here too' }
    ])
    expect(mocks.request).toHaveBeenCalledWith(
      'thread/search',
      expect.objectContaining({ searchTerm: 'parser', archived: false }),
      undefined
    )
    expect(mocks.request.mock.calls.filter(([method]) => method === 'thread/search')).toHaveLength(
      1
    )

    mocks.request.mockRejectedValue(new Error('state database locked'))
    expect(await sessions.searchSnippets('parser')).toEqual([])
  })

  // CODEX§16 CODEX§24
  it('a search asks thread/search on each connected machine holding a thread not yet found, keys its hits with that machine, checks no other thread there, and never reaches a machine Koloft is not connected to', async () => {
    const C = '33333333-3333-4333-8333-333333333333'
    deps.machine = fakeMachine({}, (machine) => machine === 'box')
    mocks.request.mockImplementation(async (method) =>
      method === 'thread/search'
        ? {
            data: [
              { snippet: 'the parser crashed', thread: { id: B, cwd: '/srv/repo' } },
              { snippet: 'parser in a workspace not searched', thread: { id: C, cwd: '/srv/x' } }
            ],
            nextCursor: null
          }
        : { data: [] }
    )
    const found: { id: string; snippet: string }[] = []
    await sessions.searchMachines(
      [codexSessionKey(A), codexSessionKey(B, 'box'), codexSessionKey(A, 'far')],
      'parser',
      new AbortController().signal,
      (hit) => found.push(hit)
    )
    expect(found).toEqual([{ id: codexSessionKey(B, 'box'), snippet: 'the parser crashed' }])
    expect(
      mocks.request.mock.calls
        .filter(([method]) => method === 'thread/searchOccurrences')
        .map(([, params]) => params.threadId)
    ).toEqual([B])
    const reached = mocks.rpcOptions.map((o) => o.args ?? [])
    expect(reached.some((args) => args.includes('box'))).toBe(true)
    expect(reached.some((args) => args.includes('far'))).toBe(false)
  })

  // CODEX§16
  it('a search of the machines ends only once the machine has answered, however long that takes, with its hits in hand, or once it has failed', async () => {
    deps.machine = fakeMachine()
    const answer = deferred<unknown>()
    mocks.request.mockImplementation(async (method) =>
      method === 'thread/search' ? answer.promise : { data: [] }
    )
    const found: { id: string; snippet: string }[] = []
    const searchTheMachine = (): Promise<void> =>
      sessions.searchMachines(
        [codexSessionKey(B, 'box')],
        'parser',
        new AbortController().signal,
        (hit) => found.push(hit)
      )
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let ended = false
      const searching = searchTheMachine().then(() => {
        ended = true
      })
      await vi.advanceTimersByTimeAsync(600_000)
      expect(ended).toBe(false)

      answer.resolve({
        data: [{ snippet: 'the parser crashed', thread: { id: B, cwd: '/srv/repo' } }],
        nextCursor: null
      })
      await searching
      expect(found).toEqual([{ id: codexSessionKey(B, 'box'), snippet: 'the parser crashed' }])
    } finally {
      vi.useRealTimers()
    }

    mocks.request.mockRejectedValue(new Error('app-server gone'))
    await searchTheMachine()
    expect(found).toHaveLength(1)
  })

  // CODEX§24
  it("a thread found only by the environment block Codex adds itself is left out, a thread where the person or the model said the term shows that line, and a thread Codex has not indexed yet, or could not check, keeps its thread/search hit unless that hit is one of Codex's own blocks", async () => {
    const C = '33333333-3333-4333-8333-333333333333'
    const D = '44444444-4444-4444-8444-444444444444'
    const E = '55555555-5555-4555-8555-555555555555'
    const environment = '... /repo</cwd> <shell>zsh</shell> <current_date>2026-10-25 ...'
    const searched: Record<string, string> = {
      [A]: environment,
      [B]: environment,
      [C]: 'switch the login shell to zsh',
      [D]: environment,
      [E]: 'zsh history is gone'
    }
    const said: Record<string, string[]> = { [B]: ['... so I reran it in ZSH and it passed'] }
    const indexedTurns: Record<string, unknown[]> = { [A]: [{ id: 'turn' }], [B]: [{ id: 'turn' }] }
    mocks.request.mockImplementation(async (method, params) => {
      if (method === 'thread/search')
        return {
          data: Object.entries(searched).map(([id, snippet]) => ({
            snippet,
            thread: { id, cwd: repo }
          })),
          nextCursor: null
        }
      if (method === 'thread/searchOccurrences') {
        if (params.threadId === E) throw new Error(`thread not loaded: ${E}`)
        return { data: (said[params.threadId] ?? []).map((snippet) => ({ snippet })) }
      }
      if (method === 'thread/turns/list') return { data: indexedTurns[params.threadId] ?? [] }
      return { data: [] }
    })

    expect(await sessions.searchSnippets('zsh')).toEqual([
      { id: codexSessionKey(B), snippet: '... so I reran it in ZSH and it passed' },
      { id: codexSessionKey(C), snippet: 'switch the login shell to zsh' },
      { id: codexSessionKey(E), snippet: 'zsh history is gone' }
    ])
  })

  it('waits for an in-flight stop before restarting and prevents duplicate resume', async () => {
    const launched = await sessions.launch({ kind: 'codex', cwd: repo })
    bind()
    const gate = deferred<void>()
    transports[0].stop.mockReturnValueOnce(gate.promise)
    const stopping = sessions.stop(launched.id)
    const restarting = sessions.resume({ sessionId: codexSessionKey(A), cwd: repo })
    await expect(sessions.resume({ sessionId: codexSessionKey(A), cwd: repo })).rejects.toThrow(
      'already opening'
    )
    expect(mocks.create).toHaveBeenCalledTimes(1)
    gate.resolve()
    await stopping
    await restarting
    expect(mocks.create).toHaveBeenCalledTimes(2)
    expect(sessions.runningBindings().get(codexSessionKey(A))).toBe('pty-2')
    expect(sessions.list()).toEqual([])
  })

  it('a restart hands nothing over and resumes in the same worktree, a closed tab hands its worktree over for removal only once its Codex is gone, a resume after that removal rebuilds the worktree there, and quitting Koloft hands nothing over', async () => {
    const worktree = path.join(repo, '.claude', 'worktrees', 'w1')
    fs.mkdirSync(worktree, { recursive: true })
    fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${repo}\n`)
    const resource: WorktreeResource = {
      id: randomUUID(),
      originalCwd: repo,
      worktreePath: worktree,
      worktreeName: 'w1',
      worktreeBranch: 'worktree-w1',
      originalHeadCommit: 'a'.repeat(40),
      state: 'ready',
      managed: true
    }
    sessions.store.putResource(resource)
    vi.spyOn(sessions.worktrees, 'create').mockResolvedValue(resource)
    const rebuild = vi.spyOn(sessions.worktrees, 'rebuild').mockImplementation(async () => {
      fs.mkdirSync(worktree, { recursive: true })
      return resource
    })
    const leftWorktree = vi.fn(async (left: WorktreeResource) => {
      expect(deps.pty.kill).toHaveBeenCalled()
      fs.rmSync(left.worktreePath, { recursive: true })
    })
    deps.leftWorktree = leftWorktree

    const launched = await sessions.launch({ kind: 'codex', cwd: repo, worktree: 'w1' })
    bind(0, A, worktree)
    await sessions.stop(launched.id, undefined, true)
    expect(leftWorktree).not.toHaveBeenCalled()
    const inPlace = await sessions.resume({ sessionId: codexSessionKey(A), cwd: worktree })
    expect(rebuild).not.toHaveBeenCalled()
    bind(1, A, worktree, 1, 'thread/resume')

    await sessions.stop(inPlace.id)
    expect(leftWorktree.mock.calls).toEqual([[resource]])
    expect(fs.existsSync(worktree)).toBe(false)

    const restarted = await sessions.resume({ sessionId: codexSessionKey(A), cwd: worktree })
    expect(rebuild).toHaveBeenCalledWith(resource.id)
    expect(restarted.cwd).toBe(worktree)
    bind(2, A, worktree, 1, 'thread/resume')
    await sessions.stopAll()
    expect(leftWorktree).toHaveBeenCalledTimes(1)
    expect(fs.existsSync(worktree)).toBe(true)
  })

  it('a plain resume waits while another agent still builds or removes its worktree folder, and rebuilds the folder when that left it gone', async () => {
    const worktree = path.join(repo, '.claude', 'worktrees', 'w1')
    fs.mkdirSync(worktree, { recursive: true })
    const resource: WorktreeResource = {
      id: randomUUID(),
      originalCwd: repo,
      worktreePath: worktree,
      worktreeName: 'w1',
      worktreeBranch: 'worktree-w1',
      originalHeadCommit: 'a'.repeat(40),
      state: 'ready',
      managed: true
    }
    sessions.store.putResource(resource)
    vi.spyOn(sessions.worktrees, 'create').mockResolvedValue(resource)
    const rebuild = vi.spyOn(sessions.worktrees, 'rebuild').mockImplementation(async () => {
      fs.mkdirSync(worktree, { recursive: true })
      return resource
    })
    const launched = await sessions.launch({ kind: 'codex', cwd: repo, worktree: 'w1' })
    bind(0, A, worktree)
    await sessions.stop(launched.id, undefined, true)
    let anotherAgentDone = (): void => {}
    const { preparing } = deps.worktreesOfEveryAgent
    preparing.set(worktree, new Promise<void>((r) => (anotherAgentDone = r)))

    const resuming = sessions.resume({ sessionId: codexSessionKey(A), cwd: worktree })
    await new Promise((r) => setTimeout(r, A_RESUME_THAT_DID_NOT_WAIT_HAS_STARTED_MS))
    expect(deps.pty.create).toHaveBeenCalledTimes(1)
    fs.rmSync(worktree, { recursive: true })
    preparing.delete(worktree)
    anotherAgentDone()
    expect((await resuming).cwd).toBe(worktree)
    expect(rebuild).toHaveBeenCalledWith(resource.id)
  })

  it('a resume or a restart whose deleted worktree cannot be rebuilt answers rebuild-failed with the reason, and a plain resume of the deleted folder answers cwd-missing, as a Claude Code resume does', async () => {
    const worktree = path.join(repo, '.claude', 'worktrees', 'w2')
    fs.mkdirSync(worktree, { recursive: true })
    const resource: WorktreeResource = {
      id: randomUUID(),
      originalCwd: repo,
      worktreePath: worktree,
      worktreeName: 'w2',
      worktreeBranch: 'worktree-w2',
      originalHeadCommit: 'a'.repeat(40),
      state: 'ready',
      managed: true
    }
    sessions.store.putResource(resource)
    vi.spyOn(sessions.worktrees, 'create').mockResolvedValue(resource)
    const reason = 'The missing worktree is locked; unlock it before rebuilding'
    vi.spyOn(sessions.worktrees, 'rebuild').mockRejectedValue(new Error(reason))
    const launched = await sessions.launch({ kind: 'codex', cwd: repo, worktree: 'w2' })
    bind(0, A, worktree)
    await sessions.stop(launched.id, undefined, true)
    fs.rmSync(worktree, { recursive: true })
    const backend = storedBackend(sessions, {} as never, {} as never, () => false)
    const key = codexSessionKey(A)

    await expect(
      backend.resume({ sessionId: key, cwd: worktree, mode: 'rebuild' })
    ).resolves.toEqual({ ok: false, code: 'rebuild-failed', reason })
    await expect(backend.resume({ sessionId: key, cwd: worktree })).resolves.toEqual({
      ok: false,
      code: 'rebuild-failed',
      reason
    })
    await expect(
      backend.resume({ sessionId: key, cwd: worktree, mode: 'direct' })
    ).resolves.toEqual({ ok: false, code: 'cwd-missing' })
  })

  const gitIn = (dir: string, ...args: string[]) =>
    execFileSync('git', ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
      encoding: 'utf8'
    }).trim()

  async function untouchedWorktreeFoo(): Promise<WorktreeResource> {
    gitIn(repo, 'init', '-q', '--initial-branch=main')
    fs.writeFileSync(path.join(repo, 'file.txt'), 'initial\n')
    gitIn(repo, 'add', 'file.txt')
    gitIn(repo, 'commit', '-q', '-m', 'base')
    return sessions.worktrees.create(repo, 'foo')
  }

  const closeTheOtherTabIn = (made: WorktreeResource): Promise<void> =>
    removeUntouchedWorktreeWith(
      {
        sleeperTrees: () => [],
        cronRunner: null,
        sessionBackends: {
          occupantOf: (dir) => sessions.occupantOf(dir),
          worktreeRecords: worktreeRecordsOfEveryAgent(() => [
            { id: 'codex', worktreeRecords: sessions.worktrees.records }
          ])
        },
        worktreesOfEveryAgent: deps.worktreesOfEveryAgent,
        treeRemovals: new TreeRemovals(),
        removeTree,
        hostGitOut: localGitOut,
        dirExists: async (dir) => fs.existsSync(dir),
        toast: (text) => {
          throw new Error(text)
        }
      },
      { id: 'codex' },
      made
    )

  it.each([1, 2, 3, 4, 5, 6])(
    'closing a session for good a moment after a Codex session began taking its worktree over waits for that, then keeps the folder and names the starting session (try %i of 6)',
    async () => {
      gitIn(repo, 'init', '-q', '--initial-branch=main')
      fs.writeFileSync(path.join(repo, 'file.txt'), 'initial\n')
      gitIn(repo, 'add', 'file.txt')
      gitIn(repo, 'commit', '-q', '-m', 'base')
      deps.projectInfo = (p) => ({ root: repo, treeRoot: p, worktreeName: path.basename(p) })
      const { preparing } = deps.worktreesOfEveryAgent
      const tree = path.join(repo, '.claude', 'worktrees', 'foo')
      gitIn(repo, 'worktree', 'add', '-q', '-b', 'worktree-foo', tree)
      const starting = sessions.launch({ kind: 'codex', cwd: tree })
      while (!preparing.has(tree)) await new Promise((r) => setImmediate(r))
      const left = await removingTheWorktree(
        { preparing, treeRemovals: new TreeRemovals() },
        tree,
        async () => {
          const someoneIn = anotherSessionIn((dir) => sessions.occupantOf(dir), tree)
          if (!someoneIn.length)
            await removeTree(localGitOut, {
              root: repo,
              treeRoot: tree,
              worktreeName: 'foo',
              branches: []
            })
          return someoneIn
        }
      )
      expect(left).toEqual([`The session "a starting Codex session" is still open in ${tree}.`])
      await expect(starting).resolves.toMatchObject({ cwd: tree })
      expect(sessions.worktrees.records.at(tree)).toMatchObject({ state: 'ready' })
      expect(fs.existsSync(path.join(tree, 'file.txt'))).toBe(true)
    }
  )

  it('a resume sent to the main folder does not keep its old untouched worktree while it starts, so closing the other tab there removes it', async () => {
    const made = await untouchedWorktreeFoo()
    addMember(A, made.worktreePath, made.id)
    const held = deferred<void>()
    const reached = deferred<void>()
    vi.spyOn(sessions['program'], 'availability').mockImplementation(async () => {
      reached.resolve()
      await held.promise
      return { id: 'codex', available: true }
    })

    const starting = sessions.resume({
      sessionId: codexSessionKey(A),
      cwd: made.worktreePath,
      mode: 'main'
    })
    await reached.promise
    await closeTheOtherTabIn(made)
    held.resolve()

    expect(fs.existsSync(made.worktreePath)).toBe(false)
    await expect(starting).resolves.toMatchObject({ cwd: repo })
  })

  it.each([
    { moment: 'still checks that Codex is there', holds: 'availability' },
    {
      moment: "has taken the folder over and reads the workspace's instructions",
      holds: 'workspaceInstructions'
    },
    { moment: 'is a resume that waits for the folder to settle', holds: 'whenSettled' }
  ] as const)(
    'closing a tab whose untouched worktree a second session of the same agent is starting in keeps the folder while that session $moment',
    async ({ holds }) => {
      const made = await untouchedWorktreeFoo()
      const projectInfo = deps.projectInfo
      deps.projectInfo = (p) =>
        p === made.worktreePath ? { root: repo, treeRoot: p, worktreeName: 'foo' } : projectInfo(p)
      const held = deferred<void>()
      const reached = deferred<void>()
      if (holds === 'availability')
        vi.spyOn(sessions['program'], 'availability').mockImplementation(async () => {
          reached.resolve()
          await held.promise
          return { id: 'codex', available: true }
        })
      else if (holds === 'workspaceInstructions')
        deps.workspaceInstructions = async () => {
          reached.resolve()
          await held.promise
          return []
        }
      else {
        addMember(A, made.worktreePath, made.id)
        vi.spyOn(sessions.worktrees, 'whenSettled').mockImplementation(async () => {
          reached.resolve()
          await held.promise
        })
      }

      const starting =
        holds === 'whenSettled'
          ? sessions.resume({ sessionId: codexSessionKey(A), cwd: made.worktreePath })
          : sessions.launch({ kind: 'codex', cwd: made.worktreePath })
      await reached.promise
      await closeTheOtherTabIn(made)
      held.resolve()

      expect(fs.existsSync(path.join(made.worktreePath, 'file.txt'))).toBe(true)
      expect(gitIn(repo, 'branch', '--list', 'worktree-foo')).not.toBe('')
      await expect(starting).resolves.toMatchObject({ cwd: made.worktreePath })
    }
  )

  it.each([
    {
      how: 'in a subfolder of it',
      folderIn: (tree: string): string => {
        fs.mkdirSync(path.join(tree, 'pkg'))
        return path.join(tree, 'pkg')
      }
    },
    {
      how: 'through a symlink to it',
      folderIn: (tree: string): string => {
        fs.symlinkSync(tree, path.join(directory, 'link-to-foo'))
        return path.join(directory, 'link-to-foo')
      }
    }
  ])(
    'closing a tab whose untouched worktree a second session of the same agent was started $how keeps the folder before that session binds',
    async ({ folderIn }) => {
      const made = await untouchedWorktreeFoo()
      deps.projectInfo = projectInfoFor
      await sessions.launch({ kind: 'codex', cwd: folderIn(made.worktreePath) })
      await closeTheOtherTabIn(made)

      expect(fs.existsSync(path.join(made.worktreePath, 'file.txt'))).toBe(true)
      expect(gitIn(repo, 'branch', '--list', 'worktree-foo')).not.toBe('')
    }
  )

  it('a launch in a new worktree whose terminal fails to start removes the worktree and branch it made and says why, so the next try of the same name gets that name (the shared stored-sessions launch, so Antigravity too)', async () => {
    gitIn(repo, 'init', '-q', '--initial-branch=main')
    fs.writeFileSync(path.join(repo, 'file.txt'), 'initial\n')
    gitIn(repo, 'add', 'file.txt')
    gitIn(repo, 'commit', '-q', '-m', 'base')
    deps.leftWorktree = closeTheOtherTabIn
    vi.mocked(deps.pty.create).mockImplementationOnce(() => {
      throw new Error('posix_spawnp failed.')
    })
    const tree = path.join(repo, '.claude', 'worktrees', 'foo')

    await expect(sessions.launch({ kind: 'codex', cwd: repo, worktree: 'foo' })).rejects.toThrow(
      'posix_spawnp failed.'
    )
    expect(fs.existsSync(tree)).toBe(false)
    expect(gitIn(repo, 'branch', '--list', 'worktree-foo')).toBe('')

    await expect(
      sessions.launch({ kind: 'codex', cwd: repo, worktree: 'foo' })
    ).resolves.toMatchObject({ cwd: tree })
    expect(fs.existsSync(path.join(tree, 'file.txt'))).toBe(true)
  })

  it('a launch in a new worktree that Koloft quitting cancels leaves the worktree it made alone, so no removal races the quit (the shared stored-sessions launch, so Antigravity too)', async () => {
    gitIn(repo, 'init', '-q', '--initial-branch=main')
    fs.writeFileSync(path.join(repo, 'file.txt'), 'initial\n')
    gitIn(repo, 'add', 'file.txt')
    gitIn(repo, 'commit', '-q', '-m', 'base')
    const leftWorktree = vi.fn(closeTheOtherTabIn)
    deps.leftWorktree = leftWorktree
    const held = deferred<void>()
    const reached = deferred<void>()
    deps.workspaceInstructions = async () => {
      reached.resolve()
      await held.promise
      return []
    }
    const tree = path.join(repo, '.claude', 'worktrees', 'foo')

    const starting = sessions.launch({ kind: 'codex', cwd: repo, worktree: 'foo' })
    await reached.promise
    const quitting = sessions.stopAll()
    held.resolve()

    await expect(starting).rejects.toThrow(/Koloft is shutting down/)
    await quitting
    expect(leftWorktree).not.toHaveBeenCalled()
    expect(fs.existsSync(path.join(tree, 'file.txt'))).toBe(true)
    expect(gitIn(repo, 'branch', '--list', 'worktree-foo')).not.toBe('')
  })

  it.each([
    { where: 'on this Mac', machine: undefined },
    { where: 'on another machine', machine: 'box' }
  ])(
    'a resume into a worktree a Claude Code tab on the same machine works in asks where to resume, $where',
    async ({ machine }) => {
      const at = (p: string): string => keyedOn(machine, p)!
      const worktree = '/srv/repo/.claude/worktrees/w1'
      const resource: WorktreeResource = {
        id: randomUUID(),
        originalCwd: at('/srv/repo'),
        worktreePath: at(worktree),
        worktreeName: 'w1',
        worktreeBranch: 'worktree-w1',
        originalHeadCommit: 'a'.repeat(40),
        state: 'ready',
        managed: true
      }
      sessions.store.putResource(resource)
      const key = codexSessionKey(A, machine)
      sessions.store.upsertMember({
        id: A,
        key,
        workspacePath: at('/srv/repo'),
        cwd: at(worktree),
        title: 'Saved',
        createdAt: 1,
        updatedAt: 1,
        worktreeResourceId: resource.id
      })
      const claudeCode = new ClaudeBackend({
        tracker: {
          list: () => [
            {
              tabId: 'claude-tab',
              sessionId: 'claude-session',
              title: 'Claude Code at work',
              alive: true,
              cwd: worktree,
              treeRoot: worktree,
              ...(machine ? { remote: { host: machine } } : {})
            }
          ]
        },
        store: () => undefined
      } as unknown as ClaudeBackendDeps)
      const probes = {
        dirExists: (p: string) => p === at(worktree),
        halfMade: async () => false,
        occupantOf: (dir: string) => claudeCode.occupantOf(dir),
        ...gitProbes(localGitOut)
      }
      const backend = storedBackend(
        sessions,
        probes,
        { runningElsewhere: async () => false } as never,
        () => false,
        () => probes
      )

      await expect(backend.resumePlan(key)).resolves.toMatchObject({
        action: 'dialog',
        worktreePath: at(worktree),
        occupiedBy: 'Claude Code at work'
      })
    }
  )

  it('a session in a deleted .claude/worktrees folder Koloft has no record of, even one reached through a symlink, is rebuilt there on resume, on its worktree-<name> branch while that lives, and is recorded from then on, as a Claude Code one is; a rebuild that fails records nothing', async () => {
    const gitIn = (dir: string, ...args: string[]) =>
      execFileSync('git', ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
        encoding: 'utf8'
      }).trim()
    gitIn(repo, 'init', '-q')
    gitIn(repo, 'commit', '-q', '--allow-empty', '-m', 'base')
    const worktree = path.join(repo, '.claude', 'worktrees', 'lost')
    gitIn(repo, 'worktree', 'add', '-q', '-b', 'worktree-lost', worktree)
    gitIn(worktree, 'commit', '-q', '--allow-empty', '-m', 'work')
    const branchTip = gitIn(repo, 'rev-parse', 'worktree-lost')
    const linked = path.join(directory, 'linked')
    fs.symlinkSync(repo, linked)
    const sessionCwd = path.join(linked, '.claude', 'worktrees', 'lost')
    addMember(A, sessionCwd)
    gitIn(repo, 'worktree', 'lock', worktree)
    fs.rmSync(worktree, { recursive: true })
    const backend = storedBackend(
      sessions,
      ON_DISK,
      { runningElsewhere: async () => false } as never,
      () => false
    )
    const key = codexSessionKey(A)

    await expect(backend.resumePlan(key)).resolves.toMatchObject({
      action: 'rebuild',
      branch: 'worktree-lost'
    })
    await expect(
      backend.resume({ sessionId: key, cwd: sessionCwd, mode: 'rebuild' })
    ).resolves.toEqual({
      ok: false,
      code: 'rebuild-failed',
      reason: 'The missing worktree is locked; unlock it before rebuilding'
    })
    expect(sessions.store.listResources()).toEqual([])
    gitIn(repo, 'worktree', 'unlock', worktree)

    const resumed = await backend.resume({ sessionId: key, cwd: sessionCwd, mode: 'rebuild' })
    expect(resumed).toMatchObject({ ok: true, cwd: worktree })
    expect(gitIn(worktree, 'rev-parse', 'HEAD')).toBe(branchTip)
    bind(0, A, worktree, 1, 'thread/resume')
    expect(sessions.findRow(key)?.worktreeState).toMatchObject({
      worktreePath: worktree,
      worktreeBranch: 'worktree-lost',
      managed: false
    })
  })

  it.each([
    { how: 'a click', recorded: true },
    { how: 'a resume with no mode', recorded: true },
    { how: 'a click', recorded: false },
    { how: 'a resume with no mode', recorded: false },
    { how: '"resume here" beside another session', recorded: true }
  ])(
    'a session whose worktree folder an interrupted rebuild left half made starts again by $how only once that folder is whole, with the work left in it kept, and not at all while it cannot be made whole (Koloft has a record of the worktree: $recorded)',
    async ({ how, recorded }) => {
      seedRepo(repo)
      commitIncludeRules(repo)
      const { id, worktreePath } = await sessions.worktrees.create(repo, 'half')
      addMember(A, worktreePath, recorded ? id : undefined)
      if (!recorded) sessions.worktrees.records.forgetUnusedAt(worktreePath)
      const half = leaveHalfMade(repo, worktreePath, HALF_MADE_SHAPES[0])
      const inUse = how.startsWith('"resume here"')
      const backend = storedBackend(
        sessions,
        { ...ON_DISK, occupantOf: () => (inUse ? 'Another session at work' : null) },
        { runningElsewhere: async () => false } as never,
        () => false
      )
      const startedIn: { cwd: string; held: string[] }[] = []
      vi.mocked(deps.pty.create).mockImplementation(({ cwd }) => {
        startedIn.push({ cwd, held: fs.readdirSync(cwd) })
        return { id: 'pty-half' } as ReturnType<typeof deps.pty.create>
      })

      const key = codexSessionKey(A)
      let mode: 'rebuild' | 'direct' | undefined
      if (how !== 'a resume with no mode') {
        expect(await backend.resumePlan(key)).toMatchObject({
          action: inUse ? 'dialog' : 'rebuild',
          resumeCwd: worktreePath
        })
        mode = inUse ? 'direct' : 'rebuild'
      }
      const resume = () => backend.resume({ sessionId: key, cwd: worktreePath, mode })
      const inTheWay = path.join(worktreePath, 'folder')
      fs.writeFileSync(inTheWay, 'a file where a folder goes\n')
      expect(await resume()).toEqual({
        ok: false,
        code: 'rebuild-failed',
        reason: "fatal: cannot create directory at 'folder': File exists"
      })
      expect(startedIn).toEqual([])
      fs.rmSync(inTheWay)
      half.expectStillHalfMade()

      expect(await resume()).toMatchObject({ ok: true, cwd: worktreePath })
      expect(startedIn).toEqual([
        { cwd: worktreePath, held: expect.arrayContaining(['.git', 'missing.txt', 'folder']) }
      ])
      half.expectFinishedInPlace({ branch: 'worktree-half' })
    }
  )

  it.each(['a git repository', 'no git repository'])(
    'a session in a folder a hook of another version-control tool made under .claude/worktrees of a root that is %s, with no .git and no worktree-<name> branch, starts again there by a click, and the folder is left as it is (the shared stored-sessions resume, so Antigravity too)',
    async (root) => {
      if (root === 'a git repository') seedRepo(repo)
      deps.projectInfo = projectInfoFor
      const folder = path.join(repo, '.claude', 'worktrees', 'half')
      fs.mkdirSync(folder, { recursive: true })
      fs.writeFileSync(path.join(folder, 'work.txt'), 'kept by the other tool\n')
      addMember(A, folder)
      const key = codexSessionKey(A)
      const backend = storedBackend(
        sessions,
        ON_DISK,
        { runningElsewhere: async () => false } as never,
        () => false
      )

      expect(await backend.resumePlan(key)).toMatchObject({ action: 'direct' })
      expect(await backend.resume({ sessionId: key, cwd: folder, mode: 'direct' })).toMatchObject({
        ok: true,
        cwd: folder
      })
      expect(filesIn(folder)).toEqual({ 'work.txt': 'kept by the other tool\n' })
    }
  )

  it('a restart of a session in a worktree on a machine that wants a password, so that every call Koloft makes there on its own is refused, still opens its tab, where the owner signs in (the shared stored-sessions resume, so Antigravity too)', async () => {
    let io = machineIo
    const { key, worktreePath } = await aSavedSessionInAWorktreeOnAnotherMachine(
      () => io,
      async () => true,
      () => (io === machineIo ? { code: 0 } : WANTS_A_SIGN_IN)
    )
    vi.mocked(deps.pty.create).mockClear()
    io = machineIoThatWantsASignIn
    await expect(sessions.resume({ sessionId: key, cwd: worktreePath })).resolves.toMatchObject({
      cwd: worktreePath
    })
    expect(deps.pty.create).toHaveBeenCalledOnce()
  })

  it('a restarting session reads as running from the old run stopping until the new one starts, and cold again, with the sidebar told, when the new one fails', async () => {
    const launched = await sessions.launch({ kind: 'codex', cwd: repo })
    bind()
    const serverUp = deferred<void>()
    mocks.create.mockImplementationOnce(async () => {
      await serverUp.promise
      throw new Error('app-server did not start')
    })
    const stopping = sessions.stop(launched.id)
    const restarting = sessions.resume({ sessionId: codexSessionKey(A), cwd: repo })
    await stopping
    expect(sessions.hasTab(launched.id)).toBe(false)
    expect(sessions.rows(repo)[0]).toMatchObject({ id: codexSessionKey(A), running: true })
    vi.mocked(deps.changed).mockClear()
    serverUp.resolve()
    await expect(restarting).rejects.toThrow('app-server did not start')
    expect(sessions.rows(repo)[0]).toMatchObject({ id: codexSessionKey(A), running: false })
    expect(deps.changed).toHaveBeenCalled()
  })

  it('retains members for uncertain native exit, evicts only an acknowledged native unsubscribe', async () => {
    const first = await sessions.launch({ kind: 'codex', cwd: repo })
    bind()
    transports[0].options.onFrame('client', {
      id: 2,
      method: 'thread/unsubscribe',
      params: { threadId: A }
    })
    await sessions.stop(first.id, 0)
    expect(sessions.members().has(codexSessionKey(A))).toBe(true)
    const second = await sessions.resume({ sessionId: codexSessionKey(A), cwd: repo })
    bind(1, A, repo, 1, 'thread/resume')
    transports[1].options.onFrame('client', {
      id: 2,
      method: 'thread/unsubscribe',
      params: { threadId: A }
    })
    transports[1].options.onFrame('server', { id: 2, result: { status: 'unsubscribed' } })
    await sessions.stop(second.id, 0)
    expect(sessions.members().has(codexSessionKey(A))).toBe(false)
  })

  // CODEX§16
  it.each([
    { where: 'on another machine', machine: 'box', told: [['owner', 'check the logs']] },
    { where: 'on this Mac', machine: undefined, told: [] }
  ])(
    'a Codex tab $where whose turn was working when Koloft quit, and whose thread holds that turn completed, tells it once reopened only when its app-server ran on the machine',
    async ({ machine, told }) => {
      if (machine) {
        deps.machine = fakeMachine({
          tabFiles: (tabId) => ({ dir: path.join(directory, tabId), pushedLine: () => '' })
        })
        deps.remoteDirExists = async () => true
      }
      const leftTurn = {
        id: 'left',
        status: 'completed',
        completedAt: 1791012578,
        items: [
          {
            type: 'userMessage',
            id: 'u1',
            content: [{ type: 'text', text: 'check the logs', text_elements: [] }]
          },
          { type: 'agentMessage', id: 'a1', text: 'All clear.', phase: 'final_answer' }
        ]
      }
      mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) =>
        method === 'thread/read'
          ? { thread: { id: A, cwd: '/srv/repo', turns: params.includeTurns ? [leftTurn] : [] } }
          : historyOrTrustedHooks(method)
      )
      vi.mocked(sessions['program'].availability).mockRestore()
      const folder = machine ? '/srv/repo' : repo
      const cwd = keyedOn(machine, folder)!
      await sessions.launch({ kind: 'codex', cwd })
      bind(0, A, folder)
      transports[0].options.onFrame('server', {
        method: 'turn/started',
        params: { threadId: A, turn: { id: 'left' } }
      })
      await sessions.stopAll()
      await BackgroundFile.whenAllWritten()

      theSessionsAreNow(new CodexSessions(path.join(directory, 'sessions.json'), deps))
      const reopened = await sessions.resume({ sessionId: codexSessionKey(A, machine), cwd })
      const receive = transports[1].options.onFrame
      receive('client', {
        id: 1,
        method: 'thread/resume',
        params: { threadId: A, excludeTurns: true }
      })
      receive('server', {
        id: 1,
        result: {
          thread: {
            id: A,
            cwd: folder,
            name: 'A session',
            createdAt: 1,
            status: { type: 'idle' },
            turns: []
          }
        }
      })
      const ended = () =>
        vi
          .mocked(deps.events)
          .mock.calls.flatMap(([tab, event]) =>
            tab === reopened.id && event.type === 'turn-ended'
              ? [event.turn.said.map((line) => [line.who, line.text])]
              : []
          )
      if (told.length) await vi.waitFor(() => expect(ended()).toEqual([told]))
      else {
        await new Promise((resolve) =>
          setTimeout(resolve, A_RESUME_THAT_DID_NOT_WAIT_HAS_STARTED_MS)
        )
        expect(ended()).toEqual([])
      }
    }
  )

  it('a waiting Codex session turns idle after 4 minutes and closes itself 30 minutes later, but not while a background command is still open', async () => {
    vi.useFakeTimers()
    const closes: string[] = []
    deps.runtime.on('auto-close', ({ tabId }: { tabId: string }) => closes.push(tabId))
    const launched = await sessions.launch({ kind: 'codex', cwd: repo })
    bind()
    const status = () => sessions.list()[0]?.status
    expect(status()).toBe('waiting')
    const command = { type: 'commandExecution', id: 'dev', command: 'npm run dev' }
    const receive = transports[0].options.onFrame
    receive('server', {
      method: 'item/started',
      params: { threadId: A, item: { ...command, status: 'inProgress' } }
    })
    await vi.advanceTimersByTimeAsync(4 * 60_000 - 1)
    expect(status()).toBe('waiting')
    await vi.advanceTimersByTimeAsync(1)
    expect(status()).toBe('idle')
    await vi.advanceTimersByTimeAsync(31 * 60_000)
    expect(closes).toEqual([])
    receive('server', {
      method: 'item/completed',
      params: { threadId: A, item: { ...command, status: 'completed' } }
    })
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect(closes).toEqual([launched.id])
  })

  // CODEX§4
  describe('a Codex session with a helper that Codex never says is over', () => {
    const CHILD = '33333333-3333-4333-8333-333333333333'
    const USUAL_TIME_TO_SLEEP_MS = 34 * 60_000
    const FAR_PAST_IT_MS = 3 * USUAL_TIME_TO_SLEEP_MS
    const APPROVAL = 7
    let slept: string[]

    const server = (method: string, params: Record<string, unknown>, id?: number): void =>
      transports.at(-1)!.options.onFrame('server', {
        method,
        ...(id !== undefined && { id }),
        params: { threadId: A, ...params }
      })
    const childStatus = (type: string, activeFlags: string[] = []): void =>
      server('thread/status/changed', { threadId: CHILD, status: { type, activeFlags } })
    const childTurn = (
      method: 'turn/started' | 'turn/completed',
      id: string,
      status = 'completed'
    ): void => server(method, { threadId: CHILD, turn: { id, status } })
    const childStarts = (turn: string): void => {
      childStatus('active')
      childTurn('turn/started', turn)
    }
    const childEnds = (turn: string): void => {
      childStatus('idle')
      childTurn('turn/completed', turn)
    }
    const theMainAgentCalls = (tool: string, childIs: string): void =>
      server('item/completed', {
        item: {
          type: 'collabAgentToolCall',
          id: `call ${tool}`,
          tool,
          status: 'completed',
          senderThreadId: A,
          receiverThreadIds: [CHILD],
          agentsStates: { [CHILD]: { status: childIs } }
        }
      })
    const inAMainTurn = (id: string, whatItDoes: () => void): void => {
      server('turn/started', { turn: { id } })
      whatItDoes()
      server('turn/completed', { turn: { id, status: 'completed' } })
    }
    const childAsks = (method: string): void =>
      server(method, { threadId: CHILD, command: 'npm test', questions: [] }, APPROVAL)
    const askedOfTheOwner = (method: string, flag: string): void => {
      childStatus('active', [flag])
      childAsks(method)
    }
    const theOwnerAnswers = (result: object): void => {
      transports.at(-1)!.options.onFrame('client', { id: APPROVAL, result })
      childStatus('active')
      childEnds('first')
    }
    const helperCommand = (method: string, status: string): void =>
      server(method, {
        threadId: CHILD,
        item: { type: 'commandExecution', id: 'dev', command: 'npm run dev', status }
      })
    const helpersListed = (): unknown =>
      sessions
        .list()
        .at(-1)
        ?.background?.map(({ kind, label, state }) => `${kind} · ${label} · ${state}`)
    const FINISHED = ['agent · Agent 33333333 · waiting']
    const WORKING = ['agent · Agent 33333333 · working']
    const V1: ThreadHeld = { helperOf: A }
    const V2: ThreadHeld = { helperOf: A, agentPath: '/root/lint_checker' }
    const FAILED = {
      status: 'systemError',
      itsTurnsOldestFirstAtEachAsk: [['completed', 'failed']]
    }
    const INTERRUPTED = { itsTurnsOldestFirstAtEachAsk: [['completed', 'interrupted']] }
    const COMPLETED = { itsTurnsOldestFirstAtEachAsk: [['interrupted', 'completed']] }
    const V2_AT_REST = ['agent · lint_checker · waiting']
    const waitedOn = (tabId: string): string[] =>
      deps.runtime
        .parkedWork(tabId)
        .map(({ kind, label, state }) => `${kind} · ${label} · ${state}`)
    const theMainAgentIsTold = (
      kind: 'started' | 'interacted' | 'completed' | 'interrupted'
    ): void =>
      server('item/completed', {
        item: {
          type: 'subAgentActivity',
          id: `call ${kind}`,
          kind,
          agentThreadId: CHILD,
          agentPath: V2.agentPath
        }
      })
    const v2Ends = (): void => {
      childEnds('first')
      theMainAgentIsTold('completed')
    }

    beforeEach(() => {
      vi.useFakeTimers()
      slept = []
      deps.runtime.on('auto-close', ({ tabId }: { tabId: string }) => slept.push(tabId))
    })

    async function aSessionThatSpawnedAHelper(): Promise<string> {
      const { id } = await sessions.launch({ kind: 'codex', cwd: repo })
      bind()
      inAMainTurn('main', () => {
        theMainAgentCalls('spawnAgent', 'pendingInit')
        childStarts('first')
      })
      return id
    }

    async function sleepsOnlyAfterTheUsualTime(tabId: string): Promise<void> {
      await vi.advanceTimersByTimeAsync(USUAL_TIME_TO_SLEEP_MS - 1)
      expect(slept).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      expect(slept).toEqual([tabId])
    }

    it('goes to sleep after the usual 30 idle minutes once the helper has finished, and until then its row still lists the helper as waiting', async () => {
      const tab = await aSessionThatSpawnedAHelper()
      childEnds('first')
      expect(helpersListed()).toEqual(FINISHED)
      await sleepsOnlyAfterTheUsualTime(tab)
      expect(helpersListed()).toEqual(FINISHED)
    })

    it.each<[string, () => void, () => void]>([
      ['still works', () => {}, () => childEnds('first')],
      [
        'waits on an approval',
        () => askedOfTheOwner('item/commandExecution/requestApproval', 'waitingOnApproval'),
        () => theOwnerAnswers({ decision: 'accept' })
      ],
      [
        'waits on an answer to its question',
        () => askedOfTheOwner('item/tool/requestUserInput', 'waitingOnUserInput'),
        () => theOwnerAnswers({ answers: {} })
      ],
      [
        'has finished but left a command running',
        () => {
          helperCommand('item/started', 'inProgress')
          childEnds('first')
        },
        () => helperCommand('item/completed', 'completed')
      ],
      [
        'has finished but left a command running, though only a wait of the main agent told Koloft that it finished',
        () => {
          helperCommand('item/started', 'inProgress')
          inAMainTurn('wait', () => theMainAgentCalls('wait', 'completed'))
          expect(helpersListed()).toEqual(
            expect.arrayContaining([...FINISHED, 'command · npm run dev · unknown'])
          )
        },
        () => helperCommand('item/completed', 'completed')
      ],
      [
        'does new work it was given after it had finished',
        () => {
          childEnds('first')
          inAMainTurn('more', () => {
            theMainAgentCalls('sendInput', 'completed')
            childStarts('second')
          })
        },
        () => childEnds('second')
      ],
      [
        'does new work it was given after it had finished, though Codex calls it finished once more after that work started',
        () => {
          childEnds('first')
          inAMainTurn('more', () => {
            childStarts('second')
            theMainAgentCalls('sendInput', 'completed')
          })
          expect(helpersListed()).toEqual(WORKING)
        },
        () => childEnds('second')
      ]
    ])(
      'stays awake while the helper %s, and goes to sleep the usual time after that is over',
      async (_what, begins, isOver) => {
        const tab = await aSessionThatSpawnedAHelper()
        begins()
        await vi.advanceTimersByTimeAsync(FAR_PAST_IT_MS)
        expect(slept).toEqual([])
        isOver()
        expect(helpersListed()).toEqual(FINISHED)
        await vi.advanceTimersByTimeAsync(USUAL_TIME_TO_SLEEP_MS)
        expect(slept).toEqual([tab])
      }
    )

    it('counts the helper as finished once the main agent waited for it and Codex says it completed, though the end of its turn never reached Koloft', async () => {
      const tab = await aSessionThatSpawnedAHelper()
      inAMainTurn('wait', () => theMainAgentCalls('wait', 'completed'))
      expect(helpersListed()).toEqual(FINISHED)
      await sleepsOnlyAfterTheUsualTime(tab)
    })

    describe('on a server that ran on while Koloft was away', () => {
      async function koloftIsBackAndFinds(
        helper: ThreadHeld,
        beforeTheOtherReadIsIn = (): void => {}
      ): Promise<string> {
        const { id } = await sessions.launch({ kind: 'codex', cwd: repo })
        const helperWasRead = deferred<void>()
        theServerHolds(transports[0], {
          [A]: { itsReadComesAfter: helperWasRead.promise },
          [CHILD]: helper
        })
        bind(0, A, repo, 1, 'thread/resume')
        await vi.advanceTimersByTimeAsync(0)
        beforeTheOtherReadIsIn()
        helperWasRead.resolve()
        await vi.advanceTimersByTimeAsync(0)
        return id
      }

      it.each<[string, ThreadHeld, string, () => void, unknown, (() => void)?]>([
        [
          'at work',
          { ...V1, status: 'active' },
          'Agent 33333333 · working',
          () => childEnds('first'),
          FINISHED
        ],
        [
          'with a task name at work',
          { ...V2, status: 'active' },
          'lint_checker · working',
          v2Ends,
          undefined
        ],
        [
          'waiting on an approval',
          {
            ...V2,
            status: 'active',
            activeFlags: ['waitingOnApproval'],
            asItIsJoined: () => childAsks('item/commandExecution/requestApproval')
          },
          'lint_checker · unknown',
          () => {
            theOwnerAnswers({ decision: 'accept' })
            theMainAgentIsTold('completed')
          },
          undefined
        ],
        [
          'waiting on an answer to its question',
          {
            ...V1,
            status: 'active',
            activeFlags: ['waitingOnUserInput'],
            asItIsJoined: () => childAsks('item/tool/requestUserInput')
          },
          'Agent 33333333 · unknown',
          () => theOwnerAnswers({ answers: {} }),
          FINISHED
        ],
        [
          'finished, and given new work before Koloft has read every thread',
          V1,
          'Agent 33333333 · working',
          () => childEnds('second'),
          FINISHED,
          () => childStatus('active')
        ],
        [
          'at work, and asking for an approval before Koloft has read every thread',
          {
            ...V1,
            status: 'active',
            asItIsJoined: () => childAsks('item/commandExecution/requestApproval')
          },
          'Agent 33333333 · unknown',
          () => theOwnerAnswers({ decision: 'accept' }),
          FINISHED,
          () => childStatus('active', ['waitingOnApproval'])
        ],
        [
          'waiting on an approval that is answered before Koloft has read every thread',
          { ...V1, status: 'active', activeFlags: ['waitingOnApproval'] },
          'Agent 33333333 · working',
          () => childEnds('first'),
          FINISHED,
          () => childStatus('active')
        ]
      ])(
        'lists a helper it finds %s, under the name it had, stays awake until that helper ends, and goes to sleep the usual time after',
        async (_what, helper, line, ends, onceOver, meanwhile) => {
          const tab = await koloftIsBackAndFinds(helper, meanwhile)
          expect(helpersListed()).toEqual([`agent · ${line}`])
          expect(sessions.list()[0].status).toBe(line.endsWith('working') ? 'working' : 'approval')
          expect(threadsKoloft('follows', transports[0])).toEqual([CHILD])
          await vi.advanceTimersByTimeAsync(FAR_PAST_IT_MS)
          expect(slept).toEqual([])
          ends()
          expect(helpersListed()).toEqual(onceOver)
          await sleepsOnlyAfterTheUsualTime(tab)
        }
      )

      it.each<[string, ThreadHeld, string[] | undefined, 'finished' | 'held', (() => void)?]>([
        ['had finished, and lists it as waiting', { ...V1, ...COMPLETED }, FINISHED, 'finished'],
        [
          'with a task name had finished, and does not list it',
          { ...V2, ...COMPLETED },
          undefined,
          'finished'
        ],
        ['had failed, and lists it as waiting', { ...V1, ...FAILED }, FINISHED, 'held'],
        [
          'with a task name had failed, and lists it as waiting',
          { ...V2, ...FAILED },
          V2_AT_REST,
          'held'
        ],
        [
          'had been interrupted, and lists it as waiting',
          { ...V1, ...INTERRUPTED },
          FINISHED,
          'held'
        ],
        [
          'with a task name had been interrupted, and lists it as waiting',
          { ...V2, ...INTERRUPTED },
          V2_AT_REST,
          'held'
        ],
        [
          'with a task name fails before Koloft has read every thread, and lists it as waiting',
          { ...V2, status: 'active' },
          V2_AT_REST,
          'held',
          () => childStatus('systemError')
        ],
        [
          'finishes before Koloft has read every thread, and lists it as waiting',
          {
            ...V1,
            status: 'active',
            itsTurnsOldestFirstAtEachAsk: [['inProgress'], ['completed']]
          },
          FINISHED,
          'finished',
          () => childStatus('idle')
        ],
        [
          'with a task name finishes before Koloft has read every thread, and does not list it',
          {
            ...V2,
            status: 'active',
            itsTurnsOldestFirstAtEachAsk: [['inProgress'], ['completed']]
          },
          undefined,
          'finished',
          () => childStatus('idle')
        ],
        [
          'is told to have completed its turn before Koloft has read every thread, and lists it as waiting',
          { ...V1, status: 'active', itsTurnsOldestFirstAtEachAsk: [['inProgress'], 'refused'] },
          FINISHED,
          'finished',
          () => childEnds('first')
        ],
        [
          'with a task name is told to have completed its turn before Koloft has read every thread, and does not list it',
          { ...V2, status: 'active', itsTurnsOldestFirstAtEachAsk: [['inProgress'], 'refused'] },
          undefined,
          'finished',
          () => childEnds('first')
        ],
        [
          'is interrupted before Koloft has read every thread, and lists it as waiting',
          {
            ...V1,
            status: 'active',
            itsTurnsOldestFirstAtEachAsk: [['inProgress'], ['interrupted']]
          },
          FINISHED,
          'held',
          () => childStatus('idle')
        ],
        [
          'had finished, but is given new work and interrupted in it before Koloft has read every thread, and lists it as waiting',
          { ...V1, itsTurnsOldestFirstAtEachAsk: [['completed'], ['completed', 'interrupted']] },
          FINISHED,
          'held',
          () => ['active', 'idle'].forEach((type) => childStatus(type))
        ],
        [
          'with a task name had finished, which Codex refuses to say, and lists it as waiting',
          { ...V2, itsTurnsOldestFirstAtEachAsk: ['refused'] },
          V2_AT_REST,
          'held'
        ],
        [
          'had finished, which Codex says only when asked again, and lists it as waiting',
          { ...V1, itsTurnsOldestFirstAtEachAsk: ['refused', ['completed']] },
          FINISHED,
          'finished'
        ],
        [
          'with a task name had finished, which Codex says only when asked again, and does not list it',
          { ...V2, itsTurnsOldestFirstAtEachAsk: ['refused', ['completed']] },
          undefined,
          'finished'
        ]
      ])(
        'goes to sleep after the usual time, but until then joins the helper so Codex does not close it, and counts it as work still waited on unless Codex said it finished, when a helper %s',
        async (_what, helper, listed, how, meanwhile) => {
          const tab = await koloftIsBackAndFinds(helper, meanwhile)
          expect(helpersListed()).toEqual(listed)
          expect(waitedOn(tab)).toEqual(how === 'held' ? listed : [])
          expect(threadsKoloft('follows', transports[0])).toEqual([CHILD])
          await sleepsOnlyAfterTheUsualTime(tab)
        }
      )

      it('goes to sleep after the usual time, and lists and joins no helper, when the main agent closes the helper before Koloft has read every thread', async () => {
        const tab = await koloftIsBackAndFinds({ ...V1, status: 'active' }, () => {
          childStatus('notLoaded')
          theMainAgentCalls('closeAgent', 'completed')
        })
        expect(helpersListed()).toBeUndefined()
        expect(threadsKoloft('follows', transports[0])).toEqual([])
        await sleepsOnlyAfterTheUsualTime(tab)
      })

      it('lists a helper with a task name that was idle when Koloft read it under that name each time it is given new work, and stays awake until it ends; while it is finished it holds neither a scheduled run open nor the session awake past the usual time', async () => {
        const tab = await koloftIsBackAndFinds(V2)
        const holdsNothing = async (): Promise<void> => {
          expect(helpersListed()).toBeUndefined()
          expect(deps.runtime.parkedWork(tab)).toEqual([])
          expect(await deps.runtime.stillWorking(tab)).toBe(false)
        }
        await holdsNothing()
        const doesNewWork = async (): Promise<void> => {
          inAMainTurn('more', () => {
            theMainAgentIsTold('interacted')
            childStatus('active')
          })
          expect(helpersListed()).toEqual(['agent · lint_checker · working'])
          await vi.advanceTimersByTimeAsync(FAR_PAST_IT_MS)
          expect(slept).toEqual([])
          v2Ends()
          await holdsNothing()
        }
        await doesNewWork()
        await doesNewWork()
        await sleepsOnlyAfterTheUsualTime(tab)
      })

      it.each<[string, ThreadHeld, string, string[]]>([
        ['no longer waits on it once that turn completed', V1, 'completed', []],
        ['waits on it once that turn was interrupted', V1, 'interrupted', FINISHED],
        ['no longer waits on it, with a task name, once that turn completed', V2, 'completed', []],
        [
          'waits on it, with a task name, once that turn was interrupted',
          V2,
          'interrupted',
          V2_AT_REST
        ]
      ])(
        'counts a helper it found in the middle of a turn as at work until that turn is over, not just until it is idle, and %s',
        async (_what, helper, itsTurn, waitsOn) => {
          const tab = await koloftIsBackAndFinds({ ...helper, status: 'active' })
          childStatus('idle')
          expect(await deps.runtime.stillWorking(tab)).toBe(true)
          expect(waitedOn(tab)).toEqual([])
          childTurn('turn/completed', 'first', itsTurn)
          expect(await deps.runtime.stillWorking(tab)).toBe(false)
          expect(waitedOn(tab)).toEqual(waitsOn)
        }
      )

      it.each<[string, ThreadHeld, string[]]>([
        ['', V1, FINISHED],
        [' with a task name', V2, V2_AT_REST]
      ])(
        'counts a helper%s it found at work, but could not join and so hears no turn end of, as at rest once it is idle, and waits on it',
        async (_kind, helper, atRest) => {
          const tab = await koloftIsBackAndFinds({
            ...helper,
            status: 'active',
            refusesToBeJoined: true
          })
          expect(await deps.runtime.stillWorking(tab)).toBe(true)
          childStatus('idle')
          expect(await deps.runtime.stillWorking(tab)).toBe(false)
          expect(waitedOn(tab)).toEqual(atRest)
        }
      )

      it.each([
        ['failed', FAILED],
        ['been interrupted', INTERRUPTED]
      ])(
        'takes a helper with a task name that had %s off its row, and no longer waits on it, only once new work it was given is done',
        async (_how, itsEnd) => {
          const tab = await koloftIsBackAndFinds({ ...V2, ...itsEnd })
          expect(helpersListed()).toEqual(V2_AT_REST)
          childStarts('first')
          expect(helpersListed()).toEqual(['agent · lint_checker · working'])
          v2Ends()
          expect(helpersListed()).toBeUndefined()
          expect(waitedOn(tab)).toEqual([])
        }
      )

      it.each([
        [
          'before',
          [() => theMainAgentCalls('sendInput', 'completed'), () => childStatus('active')]
        ],
        ['after', [() => childStatus('active'), () => theMainAgentCalls('sendInput', 'completed')]]
      ])(
        'stays awake while a helper that had finished does new work, of which only its status is told, when Codex calls it finished %s that work starts, and goes to sleep the usual time after it ends',
        async (_when, inThisOrder) => {
          const tab = await koloftIsBackAndFinds(V1)
          inAMainTurn('more', () => inThisOrder.forEach((happens) => happens()))
          expect(helpersListed()).toEqual(WORKING)
          await vi.advanceTimersByTimeAsync(FAR_PAST_IT_MS)
          expect(slept).toEqual([])
          childStatus('idle')
          expect(helpersListed()).toEqual(FINISHED)
          await sleepsOnlyAfterTheUsualTime(tab)
        }
      )

      it('stays awake while a command runs that a helper left behind in a turn already under way when Koloft came back, and goes to sleep once the command has ended', async () => {
        const tab = await koloftIsBackAndFinds({
          ...V1,
          status: 'active',
          itsRunningTurn: 'begun while Koloft was away'
        })
        expect(helpersListed()).toEqual(WORKING)
        helperCommand('item/started', 'inProgress')
        childEnds('begun while Koloft was away')
        expect(helpersListed()).toEqual([...FINISHED, 'command · npm run dev · unknown'])
        await vi.advanceTimersByTimeAsync(FAR_PAST_IT_MS)
        expect(slept).toEqual([])
        helperCommand('item/completed', 'completed')
        expect(helpersListed()).toEqual(FINISHED)
        await vi.advanceTimersByTimeAsync(USUAL_TIME_TO_SLEEP_MS)
        expect(slept).toEqual([tab])
      })
    })

    describe('whose connection to Codex broke and came back', () => {
      async function theConnectionIsBackAndCodexHolds(
        held: Record<string, ThreadHeld>
      ): Promise<void> {
        transports[0].options.onDisconnect?.()
        theServerHolds(transports[0], { [A]: {}, ...held })
        bind(0, A, repo, 2, 'thread/resume')
        await vi.advanceTimersByTimeAsync(0)
      }

      type Row = [string, () => void, Record<string, ThreadHeld>, string[] | undefined, string]
      const v1Spawns = (): void => theMainAgentCalls('spawnAgent', 'pendingInit')
      const v2Spawns = (): void => theMainAgentIsTold('started')
      it.each<Row>([
        [
          'that finished meanwhile as waiting',
          v1Spawns,
          { [CHILD]: { ...V1, ...COMPLETED } },
          FINISHED,
          'finished'
        ],
        [
          'with a task name that finished meanwhile no more',
          v2Spawns,
          { [CHILD]: { ...V2, ...COMPLETED } },
          undefined,
          'finished'
        ],
        [
          'that failed meanwhile as waiting',
          v1Spawns,
          { [CHILD]: { ...V1, ...FAILED } },
          FINISHED,
          'held'
        ],
        [
          'with a task name that failed meanwhile as waiting',
          v2Spawns,
          { [CHILD]: { ...V2, ...FAILED } },
          V2_AT_REST,
          'held'
        ],
        [
          'that was interrupted meanwhile as waiting',
          v1Spawns,
          { [CHILD]: { ...V1, ...INTERRUPTED } },
          FINISHED,
          'held'
        ],
        [
          'with a task name that was interrupted meanwhile as waiting',
          v2Spawns,
          { [CHILD]: { ...V2, ...INTERRUPTED } },
          V2_AT_REST,
          'held'
        ],
        ['that the main agent closed meanwhile no more', v1Spawns, {}, undefined, 'finished']
      ])(
        'lists a helper %s, counts it as work still waited on unless Codex said it finished, and goes to sleep after the usual time',
        async (_what, spawns, held, listed, how) => {
          const { id } = await sessions.launch({ kind: 'codex', cwd: repo })
          bind()
          inAMainTurn('main', () => {
            spawns()
            childStarts('first')
          })
          await theConnectionIsBackAndCodexHolds(held)
          expect(helpersListed()).toEqual(listed)
          expect(waitedOn(id)).toEqual(how === 'held' ? listed : [])
          await sleepsOnlyAfterTheUsualTime(id)
        }
      )

      it.each<[string, () => void, ThreadHeld, string[], string[] | undefined]>([
        ['', v1Spawns, V1, WORKING, FINISHED],
        [' with a task name', v2Spawns, V2, ['agent · lint_checker · working'], undefined]
      ])(
        'no longer counts a helper%s as at work once the connection is back, when it broke after the helper was idle and before its turn was over, and goes to sleep after the usual time',
        async (_kind, spawns, helper, atWork, listed) => {
          const { id } = await sessions.launch({ kind: 'codex', cwd: repo })
          bind()
          inAMainTurn('main', () => {
            spawns()
            childStarts('first')
          })
          childStatus('idle')
          expect(helpersListed()).toEqual(atWork)
          await theConnectionIsBackAndCodexHolds({ [CHILD]: { ...helper, ...COMPLETED } })
          expect(helpersListed()).toEqual(listed)
          expect(await deps.runtime.stillWorking(id)).toBe(false)
          await sleepsOnlyAfterTheUsualTime(id)
        }
      )

      it('counts a helper as at rest and waits on it once it says it is idle, though Codex never answered which threads it holds', async () => {
        const { id } = await sessions.launch({ kind: 'codex', cwd: repo })
        bind()
        inAMainTurn('main', () => {
          v1Spawns()
          childStarts('first')
        })
        transports[0].options.onDisconnect?.()
        transports[0].request.mockImplementation((method: string) =>
          method === 'thread/loaded/list' ? new Promise(() => {}) : Promise.resolve({})
        )
        bind(0, A, repo, 2, 'thread/resume')
        await vi.advanceTimersByTimeAsync(0)
        expect(helpersListed()).toEqual(WORKING)
        childStatus('idle')
        expect(waitedOn(id)).toEqual(FINISHED)
        expect(await deps.runtime.stillWorking(id)).toBe(false)
      })

      it('lists and waits on a helper with a task name that had finished before the connection broke, and was given new work and interrupted in it meanwhile', async () => {
        const { id } = await sessions.launch({ kind: 'codex', cwd: repo })
        bind()
        inAMainTurn('main', () => {
          v2Spawns()
          childStarts('first')
        })
        v2Ends()
        expect(helpersListed()).toBeUndefined()
        expect(waitedOn(id)).toEqual([])
        await theConnectionIsBackAndCodexHolds({ [CHILD]: { ...V2, ...INTERRUPTED } })
        expect(helpersListed()).toEqual(V2_AT_REST)
        expect(waitedOn(id)).toEqual(V2_AT_REST)
      })

      async function aHelperStoppedOnPurposeBeforeTheConnectionBroke(): Promise<string> {
        const { id } = await sessions.launch({ kind: 'codex', cwd: repo })
        bind()
        inAMainTurn('main', () => {
          v2Spawns()
          childStarts('first')
          theMainAgentIsTold('interrupted')
          childStatus('idle')
          childTurn('turn/completed', 'first', 'interrupted')
        })
        await theConnectionIsBackAndCodexHolds({ [CHILD]: { ...V2, ...INTERRUPTED } })
        return id
      }

      it('neither lists nor waits on a helper the main agent had stopped on purpose, and goes to sleep after the usual time', async () => {
        const id = await aHelperStoppedOnPurposeBeforeTheConnectionBroke()
        expect(helpersListed()).toBeUndefined()
        expect(waitedOn(id)).toEqual([])
        await sleepsOnlyAfterTheUsualTime(id)
      })

      it('still waits, after one more break, on a helper that was once stopped on purpose and then interrupted in new work', async () => {
        const id = await aHelperStoppedOnPurposeBeforeTheConnectionBroke()
        childStarts('second')
        childStatus('idle')
        childTurn('turn/completed', 'second', 'interrupted')
        expect(waitedOn(id)).toEqual(V2_AT_REST)
        await theConnectionIsBackAndCodexHolds({ [CHILD]: { ...V2, ...INTERRUPTED } })
        expect(waitedOn(id)).toEqual(V2_AT_REST)
      })

      it('stays awake while a helper brought back with resume_agent does work it was given meanwhile, and goes to sleep the usual time after that ends', async () => {
        const { id } = await sessions.launch({ kind: 'codex', cwd: repo })
        bind()
        inAMainTurn('back', () => theMainAgentCalls('resumeAgent', 'pendingInit'))
        expect(helpersListed()).toEqual(FINISHED)
        await theConnectionIsBackAndCodexHolds({
          [CHILD]: { ...V1, status: 'active', itsRunningTurn: 'new' }
        })
        expect(helpersListed()).toEqual(WORKING)
        await vi.advanceTimersByTimeAsync(FAR_PAST_IT_MS)
        expect(slept).toEqual([])
        childEnds('new')
        expect(helpersListed()).toEqual(FINISHED)
        await sleepsOnlyAfterTheUsualTime(id)
      })
    })

    describe('whose connection to Codex breaks, with more news while Koloft reads which helpers there are', () => {
      const theScreenIsBack = (requestId: number): void =>
        bind(0, A, repo, requestId, 'thread/resume')

      it.each([
        ['', () => theMainAgentCalls('spawnAgent', 'pendingInit'), 'Agent 33333333'],
        [' with a task name', () => theMainAgentIsTold('started'), 'lint_checker']
      ])(
        'keeps on its row a helper%s spawned after Koloft asked for the list of threads, which therefore lacks it',
        async (_kind, spawns, name) => {
          await sessions.launch({ kind: 'codex', cwd: repo })
          bind()
          transports[0].options.onDisconnect?.()
          theServerHolds(transports[0], { [A]: {} })
          theScreenIsBack(2)
          inAMainTurn('main', spawns)
          await vi.advanceTimersByTimeAsync(0)
          expect(helpersListed()).toEqual([`agent · ${name} · working`])
        }
      )

      it('takes off its row a helper with a task name that ended while the connection was down, when Codex closes it before Koloft has read every thread, and goes to sleep after the usual time', async () => {
        const { id } = await sessions.launch({ kind: 'codex', cwd: repo })
        bind()
        inAMainTurn('main', () => {
          theMainAgentIsTold('started')
          childStarts('first')
        })
        expect(helpersListed()).toEqual(['agent · lint_checker · working'])
        const lastRead = deferred<void>()
        transports[0].options.onDisconnect?.()
        theServerHolds(transports[0], {
          [A]: { itsReadComesAfter: lastRead.promise },
          [CHILD]: V2
        })
        theScreenIsBack(2)
        await vi.advanceTimersByTimeAsync(0)
        childStatus('notLoaded')
        server('thread/closed', { threadId: CHILD })
        lastRead.resolve()
        await vi.advanceTimersByTimeAsync(0)
        expect(helpersListed()).toBeUndefined()
        await sleepsOnlyAfterTheUsualTime(id)
      })

      it.each<[string, (read: ReturnType<typeof deferred<void>>) => void]>([
        ['is answered', ({ resolve }) => resolve()],
        ['fails', ({ reject }) => reject(new Error('the connection is gone'))]
      ])(
        'does not list as working again a helper that ended while the connection broke a second time, when the last read of the first time %s only after the second time is done',
        async (_how, comesIn) => {
          const { id } = await sessions.launch({ kind: 'codex', cwd: repo })
          bind()
          inAMainTurn('main', () => {
            theMainAgentCalls('spawnAgent', 'pendingInit')
            childStarts('first')
          })
          const lastRead = deferred<void>()
          transports[0].options.onDisconnect?.()
          theServerHolds(transports[0], {
            [A]: { itsReadComesAfter: lastRead.promise },
            [CHILD]: { ...V1, status: 'active' }
          })
          theScreenIsBack(2)
          await vi.advanceTimersByTimeAsync(0)
          transports[0].options.onDisconnect?.()
          theServerHolds(transports[0], { [A]: {}, [CHILD]: V1 })
          theScreenIsBack(3)
          await vi.advanceTimersByTimeAsync(0)
          expect(helpersListed()).toEqual(FINISHED)
          comesIn(lastRead)
          await vi.advanceTimersByTimeAsync(0)
          expect(helpersListed()).toEqual(FINISHED)
          await sleepsOnlyAfterTheUsualTime(id)
        }
      )
    })

    describe('that the main agent brought back with resume_agent after the session slept and woke', () => {
      async function aWokenSessionWhoseHelperIsBack(): Promise<string> {
        const first = await aSessionThatSpawnedAHelper()
        childEnds('first')
        await sessions.stop(first)
        await sessions.resume({ sessionId: codexSessionKey(A), cwd: repo })
        bind(1, A, repo, 1, 'thread/resume')
        inAMainTurn('back', () => {
          childStatus('idle')
          theMainAgentCalls('resumeAgent', 'pendingInit')
        })
        return sessions.list()[0].tabId!
      }

      it('lists the helper as waiting and goes to sleep after the usual time while it has no work', async () => {
        const tab = await aWokenSessionWhoseHelperIsBack()
        expect(helpersListed()).toEqual(FINISHED)
        await sleepsOnlyAfterTheUsualTime(tab)
      })

      it('takes the helper off its row once the main agent closes it', async () => {
        await aWokenSessionWhoseHelperIsBack()
        expect(helpersListed()).toEqual(FINISHED)
        inAMainTurn('over', () => {
          childStatus('notLoaded')
          theMainAgentCalls('closeAgent', 'completed')
        })
        expect(helpersListed()).toBeUndefined()
      })

      it.each([
        ['before', [() => theMainAgentCalls('sendInput', 'pendingInit'), () => childStarts('new')]],
        ['after', [() => childStarts('new'), () => theMainAgentCalls('sendInput', 'pendingInit')]]
      ])(
        'stays awake while the helper does the new work it was sent, told %s that work starts, and goes to sleep the usual time after it ends',
        async (_when, inThisOrder) => {
          const tab = await aWokenSessionWhoseHelperIsBack()
          inAMainTurn('more', () => inThisOrder.forEach((happens) => happens()))
          expect(helpersListed()).toEqual(WORKING)
          await vi.advanceTimersByTimeAsync(FAR_PAST_IT_MS)
          expect(slept).toEqual([])
          childEnds('new')
          expect(helpersListed()).toEqual(FINISHED)
          await sleepsOnlyAfterTheUsualTime(tab)
        }
      )
    })
  })

  it('shows the files a Codex patch wrote on the session, and counts the patch as a live write only once its file is in the list', async () => {
    await sessions.launch({ kind: 'codex', cwd: repo })
    bind()
    const file = path.join(repo, 'notes.txt')
    fs.writeFileSync(file, 'new\n')
    const listed = untilACallMakesItSo(
      vi.mocked(deps.changed),
      () => !!sessions.list()[0]?.files?.length
    )
    transports[0].options.onFrame('server', {
      method: 'item/completed',
      params: {
        threadId: A,
        item: {
          type: 'fileChange',
          id: 'patch',
          status: 'completed',
          changes: [{ path: file, kind: { type: 'update', move_path: null }, diff: '+new\n' }]
        }
      }
    })
    expect(sessions.list()[0]).toMatchObject({ files: [], liveWrites: 0 })
    await listed
    expect(sessions.list()[0]).toMatchObject({
      files: [{ src: file, access: 'wrote', added: 1 }],
      lastWritten: file,
      liveWrites: 1
    })
  })

  it('lists a file a Codex patch reached through a symlinked folder once, under its real path, and leaves out a file that is gone', async () => {
    await sessions.launch({ kind: 'codex', cwd: repo })
    bind()
    fs.mkdirSync(path.join(repo, 'real'))
    fs.symlinkSync(path.join(repo, 'real'), path.join(repo, 'link'))
    const real = path.join(repo, 'real', 'a.txt')
    fs.writeFileSync(real, 'one\ntwo\n')
    const update = (file: string): unknown => ({
      path: file,
      kind: { type: 'update', move_path: null },
      diff: '+x\n'
    })
    const listed = untilACallMakesItSo(
      vi.mocked(deps.changed),
      () => !!sessions.list()[0]?.files?.length
    )
    transports[0].options.onFrame('server', {
      method: 'item/completed',
      params: {
        threadId: A,
        item: {
          type: 'fileChange',
          id: 'patch',
          status: 'completed',
          changes: [
            update(path.join(repo, 'link', 'a.txt')),
            update(real),
            update(path.join(repo, 'gone.txt'))
          ]
        }
      }
    })
    await listed
    expect(sessions.list()[0].files).toEqual([
      expect.objectContaining({ src: real, label: 'a.txt', access: 'wrote', added: 2 })
    ])
  })

  it('hands an open command Codex ran to the Workbench for that tab', async () => {
    const launched = await sessions.launch({ kind: 'codex', cwd: repo })
    bind()
    transports[0].options.onFrame('server', {
      method: 'item/completed',
      params: {
        threadId: A,
        item: {
          type: 'commandExecution',
          id: 'open',
          status: 'completed',
          command: "/bin/zsh -lc 'open ./report.html'",
          cwd: repo,
          commandActions: [{ type: 'unknown', command: 'open ./report.html' }]
        }
      }
    })
    expect(deps.events).toHaveBeenCalledWith(launched.id, {
      type: 'open',
      target: path.join(repo, 'report.html')
    })
  })

  it("points Codex's zsh at a dotfile folder of the run's own, whose open shim asks Koloft through /tmp and reads no KOLOFT_ variable", async () => {
    await sessions.launch({ kind: 'codex', cwd: repo })
    const zdot = transports[0].options.env?.ZDOTDIR
    expect(zdot?.startsWith(path.join(directory, 'codex-open') + path.sep)).toBe(true)
    expect(vi.mocked(deps.pty.create).mock.calls[0][0].processEnv?.ZDOTDIR).toBe(zdot)
    const script = fs.readFileSync(path.join(path.dirname(zdot!), 'open'), 'utf8')
    expect(script).toMatch(/\/tmp\/koloft-cx-open-\d+-[0-9a-f-]{36}/)
    expect(script).not.toContain('KOLOFT_')
  })

  it("an open the shim drops in the run's request folder reaches that tab's Workbench, and stopping the run removes the shim and the folder", async () => {
    const launched = await sessions.launch({ kind: 'codex', cwd: repo })
    bind()
    const shimDir = path.dirname(transports[0].options.env!.ZDOTDIR!)
    const requestDir = /\/tmp\/koloft-cx-open-\d+-[0-9a-f-]{36}/.exec(
      fs.readFileSync(path.join(shimDir, 'open'), 'utf8')
    )![0]
    const events = vi.mocked(deps.events)
    const told = untilACallMakesItSo(events, () => events.mock.lastCall?.[1].type === 'open')
    fs.writeFileSync(
      path.join(requestDir, 'drop-1.json'),
      JSON.stringify({ openId: 'drop-1', path: path.join(repo, 'report.html'), url: '', cwd: repo })
    )
    await told
    expect(events.mock.lastCall).toEqual([
      launched.id,
      { type: 'open', target: path.join(repo, 'report.html') }
    ])
    await sessions.stop(launched.id)
    expect(fs.existsSync(shimDir)).toBe(false)
    expect(fs.existsSync(requestDir)).toBe(false)
  })

  // CODEX§17
  it("with agent tools on, the app-server is told to run koloft help and to hand work needing its own worktree to a Koloft session, is given Koloft's skills folder, a koloft request dropped in the run's own folder is answered for that tab, and stopping the run removes the folder", async () => {
    const asked = deferred<void>()
    const answer = vi.fn(async () => asked.resolve())
    deps.agent = { enabled: () => true, answer, skillsFolder: () => '/koloft/plugin/skills' }
    const launched = await sessions.launch({ kind: 'codex', cwd: repo })
    const hint = transports[0].options.configOverrides?.find((c) =>
      c.startsWith('developer_instructions=')
    )
    expect(hint).toContain('koloft help')
    expect(hint).toContain('koloft session new -w')
    expect(transports[0].options.skillRoots).toEqual([
      '/koloft/plugin/skills',
      '/koloft/docs-plugin/skills'
    ])
    const shimDir = path.dirname(transports[0].options.env!.ZDOTDIR!)
    const requestDir = /\/tmp\/koloft-cx-open-\d+-[0-9a-f-]{36}/.exec(
      fs.readFileSync(path.join(shimDir, 'koloft'), 'utf8')
    )![0]
    const request = { argv: ['help'], cwd: repo }
    fs.writeFileSync(path.join(requestDir, 'req-1.json'), JSON.stringify(request))
    await asked.promise
    expect(answer.mock.calls).toEqual([[launched.id, requestDir, 'req-1.json', request]])
    await sessions.stop(launched.id)
    expect(fs.existsSync(requestDir)).toBe(false)
  })

  // CODEX§4
  it('the Stop on a background command asks Codex to end it by the process id it started with, on its thread, and says so when Codex had already ended it', async () => {
    const launched = await sessions.launch({ kind: 'codex', cwd: repo })
    bind()
    const command = { type: 'commandExecution', id: 'dev', command: 'npm run dev' }
    transports[0].options.onFrame('server', {
      method: 'item/started',
      params: { threadId: A, item: { ...command, status: 'inProgress', processId: '61024' } }
    })
    const item = sessions.list()[0].background![0]
    expect(item).toMatchObject({ label: 'npm run dev', stoppable: true })
    vi.mocked(transports[0].request)
      .mockResolvedValueOnce({ terminated: true })
      .mockResolvedValueOnce({ terminated: false })
    expect(await sessions.stopBackground(launched.id, item.id)).toBeNull()
    expect(transports[0].request).toHaveBeenCalledWith(
      'thread/backgroundTerminals/terminate',
      { threadId: A, processId: '61024' },
      expect.any(Number)
    )
    expect(await sessions.stopBackground(launched.id, item.id)).toBe(
      'That command had already ended.'
    )
  })

  // CODEX§17
  it("koloft session send queues on the session's own thread, never on the TUI's title thread", async () => {
    const launched = await sessions.launch({ kind: 'codex', cwd: repo })
    await expect(sessions.queueMessage(launched.id, 'hello')).rejects.toThrow('not started')
    bind()
    const receive = transports[0].options.onFrame
    receive('client', { id: 'title', method: 'thread/start', params: { ephemeral: true } })
    receive('server', { id: 'title', result: { thread: { id: B, cwd: repo, ephemeral: true } } })
    await sessions.queueMessage(launched.id, 'hello')
    expect(transports[0].request).toHaveBeenCalledWith(
      'thread/queue/add',
      expect.objectContaining({
        threadId: A,
        input: [{ type: 'text', text: 'hello', text_elements: [] }]
      }),
      expect.any(Number)
    )
  })

  // CODEX§17
  it.each<
    [
      string,
      { startFailsWith: Error; takingItOut?: Error | 'too late'; sent: boolean; left: string[] }
    ]
  >([
    [
      'refuses to start it for a turn that is running or about to run, even one over by then, it stays queued and counts as sent',
      {
        startFailsWith: codexRefuses('thread already has an active or pending turn'),
        sent: true,
        left: ['hello']
      }
    ],
    [
      'never answers the start, it stays queued and counts as sent, so nobody sends it twice',
      {
        startFailsWith: new Error('Codex RPC timed out: thread/queue/start'),
        sent: true,
        left: ['hello']
      }
    ],
    [
      'has already given it a turn of its own, it counts as sent',
      {
        startFailsWith: codexRefuses('queue is empty'),
        takingItOut: 'too late',
        sent: true,
        left: []
      }
    ],
    [
      'refuses to start it for any other reason, the sender is told and it is taken out of the queue, so it never runs later',
      { startFailsWith: codexRefuses('the thread takes no turns'), sent: false, left: [] }
    ],
    [
      'refuses to start it for any other reason and to take it out of the queue too, the sender is told',
      {
        startFailsWith: codexRefuses('the thread takes no turns'),
        takingItOut: codexRefuses('no such thread'),
        sent: false,
        left: ['hello']
      }
    ],
    [
      'refuses to start it for any other reason but never says whether it left the queue, it may still run and counts as sent',
      {
        startFailsWith: codexRefuses('the thread takes no turns'),
        takingItOut: new Error('Codex RPC timed out: thread/queue/delete'),
        sent: true,
        left: ['hello']
      }
    ]
  ])(
    'when Codex queued a koloft session send and then %s',
    async (_, { startFailsWith, takingItOut, sent, left }) => {
      const launched = await sessions.launch({ kind: 'codex', cwd: repo })
      bind()
      const queue = codexQueue()
      transports[0].request.mockImplementation(async (method: string, params: QueueParams) => {
        if (method === 'thread/queue/start') {
          if (takingItOut === 'too late') queue.waiting.length = 0
          throw startFailsWith
        }
        if (method === 'thread/queue/delete' && takingItOut instanceof Error) throw takingItOut
        return queue.answer(method, params)
      })
      const sending = sessions.queueMessage(launched.id, 'hello')
      if (sent) await expect(sending).resolves.toBeUndefined()
      else await expect(sending).rejects.toThrow(startFailsWith.message)
      expect(queue.waiting.map((m) => m.input[0].text)).toEqual(left)
    }
  )

  // CODEX§17
  describe('when a turn of a Codex tab ends with an Esc', () => {
    let queue: ReturnType<typeof codexQueue>
    let tabId: string

    const fromTheServer = (method: string, params: object): void =>
      transports[0].options.onFrame('server', { method, params: { threadId: A, ...params } })
    const turnBegins = (id: string): void => fromTheServer('turn/started', { turn: { id } })
    const theOwnerQueues = (text: string): void =>
      void queue.waiting.push({
        id: randomUUID(),
        clientUserMessageId: randomUUID(),
        input: [{ text }]
      })
    const theOwnerTypesMidTurn = (clientUserMessageId: string): void =>
      transports[0].options.onFrame('client', {
        id: 'typed',
        method: 'turn/steer',
        params: { threadId: A, clientUserMessageId, input: [] }
      })
    async function startsAskedAfterAnEscIn(turnId: string): Promise<unknown[]> {
      const { request } = transports[0]
      request.mockClear()
      fromTheServer('turn/completed', { turn: { id: turnId, status: 'interrupted' } })
      await everyMockHasAnswered()
      return request.mock.calls.flatMap(([method, params]) =>
        method === 'thread/queue/start' ? [params] : []
      )
    }

    beforeEach(async () => {
      queue = codexQueue()
      tabId = (await sessions.launch({ kind: 'codex', cwd: repo })).id
      bind()
      transports[0].request.mockImplementation(async (method: string, params: QueueParams) =>
        queue.answer(method, params)
      )
      turnBegins('t1')
    })

    it.each<[string, () => unknown, object[]]>([
      [
        'a message Koloft wrote waiting, Koloft starts the queue once',
        () => sendFromASession(tabId, 'carry on', true),
        [{ threadId: A }]
      ],
      [
        'a message Koloft passed on waiting behind one the owner queued with codex queue, Koloft starts the queue once',
        () => {
          theOwnerQueues('mine')
          return sendFromASession(tabId, 'check the links', false)
        },
        [{ threadId: A }]
      ],
      [
        'only a message the owner queued with codex queue waiting, Koloft starts nothing',
        () => theOwnerQueues('mine'),
        []
      ],
      ['nothing waiting, Koloft starts nothing', () => {}, []]
    ])('with %s', async (_, waits, starts) => {
      await waits()
      expect(await startsAskedAfterAnEscIn('t1')).toEqual(starts)
    })

    it('that comes from Koloft stopping the tab, the messages waiting there are not started', async () => {
      await sendFromASession(tabId, 'carry on', true)
      const stopping = sessions.stop(tabId)
      expect(await startsAskedAfterAnEscIn('t1')).toEqual([])
      await stopping
    })

    it('the waiting messages are left to the turn Codex starts itself for a line the owner typed mid-turn and it has not read; once that line was read, or a later turn began, Koloft starts them again', async () => {
      const starts = [{ threadId: A }]
      await sendFromASession(tabId, 'carry on', true)
      theOwnerTypesMidTurn('typed-1')
      expect(await startsAskedAfterAnEscIn('t1')).toEqual([])

      turnBegins('t2')
      expect(await startsAskedAfterAnEscIn('t2')).toEqual(starts)

      turnBegins('t3')
      theOwnerTypesMidTurn('typed-2')
      fromTheServer('item/completed', {
        turnId: 't3',
        item: { type: 'userMessage', id: 'u1', clientId: 'typed-2', content: [] }
      })
      expect(await startsAskedAfterAnEscIn('t3')).toEqual(starts)
    })
  })

  describe('a Codex session opened again', () => {
    const WRITTEN = ['(From Koloft:) carry on', '(From Koloft:) and report']
    const PASSED_ON = '(From Koloft:) push to main'
    let queue: ReturnType<typeof codexQueue>
    let cutOff: { id: string }

    const send = (text: string, koloftWroteTheOpening: boolean) =>
      sendFromASession(cutOff.id, text, koloftWroteTheOpening)

    const started = ({ request }: (typeof transports)[number]): unknown[] =>
      request.mock.calls.flatMap(([method, params]) =>
        method === 'thread/queue/start' ? [params] : []
      )

    async function opensAgain(timesTheQueueCannotBeRead = 0): Promise<{ notedFirst: string }> {
      await sessions.stop(cutOff.id)
      deps.hookRegDir = directory
      let unreadable = timesTheQueueCannotBeRead
      mocks.request.mockImplementation(async (method: string, params: QueueParams) => {
        if (method !== 'thread/queue/list') return historyOrTrustedHooks(method)
        if (unreadable-- > 0) throw new Error('Codex RPC timed out: thread/queue/list')
        return queue.answer(method, params)
      })
      let notedFirst = ''
      const starts = mocks.create.getMockImplementation()!
      mocks.create.mockImplementation(async (options: CodexTransportOptions) => {
        const note = sentWordsFile(directory, 'pty-reserved')
        if (fs.existsSync(note)) notedFirst = fs.readFileSync(note, 'utf8')
        return starts(options)
      })
      await sessions.launch({ kind: 'codex', cwd: repo, resumeSessionId: codexSessionKey(A) })
      return { notedFirst }
    }

    beforeEach(async () => {
      queue = codexQueue()
      cutOff = await sessions.launch({ kind: 'codex', cwd: repo })
      bind()
      transports[0].request.mockImplementation(async (method: string, params: QueueParams) =>
        queue.answer(method, params)
      )
    })

    // ADR-0028 CODEX§17
    it('has every message Koloft wrote that still waits in its queue, on whichever page of it, noted as sent by Koloft before its Codex starts, and none whose words Koloft only passed on, though it opens the same way', async () => {
      await send(WRITTEN[0], true)
      await send(PASSED_ON, false)
      await send(WRITTEN[1], true)
      const { notedFirst } = await opensAgain()
      expect(notedFirst).toBe(WRITTEN.map(sentWordsLine).join(''))
    })

    // ADR-0028 CODEX§34
    it('still knows a message as only passed on after Koloft sent it again because Codex’s server died in the middle of it', async () => {
      await send(PASSED_ON, false)
      const [{ clientUserMessageId: clientId }] = queue.waiting.splice(0)
      const { onFrame, onServerReplaced } = transports[0].options
      onFrame('server', {
        method: 'turn/started',
        params: { threadId: A, turn: { id: 't1' } }
      })
      onFrame('server', {
        method: 'item/started',
        params: {
          threadId: A,
          turnId: 't1',
          item: { type: 'userMessage', id: 'u1', clientId, content: [] }
        }
      })
      onServerReplaced!('cut off')
      bind(0, A, repo, 2, 'thread/resume')
      await vi.waitFor(() => expect(queue.waiting.map((m) => m.input[0].text)).toEqual([PASSED_ON]))
      await send(WRITTEN[0], true)
      const { notedFirst } = await opensAgain()
      expect(notedFirst).toBe(sentWordsLine(WRITTEN[0]))
    })

    // CODEX§17
    it('starts what waits in its queue once; /resume typed in that tab, or in a tab opened new, starts nothing', async () => {
      await send(WRITTEN[0], true)
      await opensAgain()
      bind(1, A, repo, 1, 'thread/resume')
      bind(1, B, repo, 2, 'thread/resume')
      bind(1, A, repo, 3, 'thread/resume')
      expect(started(transports[1])).toEqual([{ threadId: A }])

      await sessions.launch({ kind: 'codex', cwd: other })
      bind(2, randomUUID(), other)
      bind(2, B, other, 2, 'thread/resume')
      expect(started(transports[2])).toEqual([])
    })

    // ADR-0028 CODEX§17
    it.each([
      ['is read at the second try, starts what waits in it', 1, [{ threadId: A }]],
      ['cannot be read, leaves what waits in it to the next message sent', 2, []]
    ])('whose queue %s', async (_, timesTheQueueCannotBeRead, starts) => {
      await send(WRITTEN[0], true)
      await opensAgain(timesTheQueueCannotBeRead)
      bind(1, A, repo, 1, 'thread/resume')
      expect(started(transports[1])).toEqual(starts)
    })
  })

  // ADR-0029
  it('a conductor with agent tools on is told its role but never the helper rules, which would have it do work itself', async () => {
    deps.agent = { enabled: () => true, answer: vi.fn(), skillsFolder: () => undefined }
    await sessions.launch({ kind: 'codex', cwd: repo, conductor: true, role: 'ROLE-TEXT' })
    const hint = transports[0].options.configOverrides?.find((c) =>
      c.startsWith('developer_instructions=')
    )
    expect(hint).toContain('ROLE-TEXT')
    expect(hint).not.toContain('HELPERS')
  })

  // CODEX§17
  it("the owner's own developer_instructions, as Codex reads them for the tab's folder, come first in the ones Koloft hands the app-server, since Koloft's would otherwise replace them", async () => {
    deps.agent = { enabled: () => true, answer: vi.fn(), skillsFolder: () => undefined }
    mocks.request.mockImplementation(async (method: string) =>
      method === 'config/read' ? { config: { developer_instructions: 'OWNER-OTTER' } } : {}
    )
    await sessions.launch({ kind: 'codex', cwd: repo })
    expect(mocks.request).toHaveBeenCalledWith('config/read', configReadFor(repo), '/homes/work')
    const hint = transports[0].options.configOverrides!.find((c) =>
      c.startsWith('developer_instructions=')
    )!
    const handed = JSON.parse(hint.slice('developer_instructions='.length)) as string
    expect(handed.startsWith('OWNER-OTTER\n\n')).toBe(true)
    expect(handed).toContain('koloft help')
  })

  // ADR-0031
  it('a Codex child starts with the owner’s words its parent handed over already saved for its reply-language hook, whatever language its handover note is in', async () => {
    await sessions.launch({
      kind: 'codex',
      cwd: repo,
      role: 'Koloft 启动了你。主人最后写的是 «把侧栏修好»。',
      firstPrompt: 'Fix the sidebar.',
      ownerWords: '把侧栏修好'
    })
    const said = transports[0].options.sessionEnv!.KOLOFT_CODEX_SAID
    expect(fs.readFileSync(said, 'utf8')).toBe('把侧栏修好')
  })

  it('with agent tools off, a Codex tab gets neither the koloft command, the Koloft hint nor the koloft skill, but still gets the koloft-docs skill', async () => {
    await sessions.launch({ kind: 'codex', cwd: repo })
    expect(
      transports[0].options.configOverrides?.some((c) => c.startsWith('developer_instructions='))
    ).toBe(false)
    expect(transports[0].options.skillRoots).toEqual(['/koloft/docs-plugin/skills'])
    const shimDir = path.dirname(transports[0].options.env!.ZDOTDIR!)
    expect(fs.existsSync(path.join(shimDir, 'koloft'))).toBe(false)
  })

  it('a session that exits unexpectedly counts as ended at once, also while Koloft still cleans up after it, and is reported after the confirmed stop without immediately clearing the alert', async () => {
    const launched = await sessions.launch({ kind: 'codex', cwd: repo })
    bind()
    vi.mocked(deps.events).mockClear()
    const stopped = sessions.stop(launched.id, 1)
    expect(sessions.list().filter((s) => s.alive)).toEqual([])
    await stopped
    expect(deps.events).toHaveBeenCalledWith(
      launched.id,
      expect.objectContaining({ type: 'exited', clean: false })
    )
    expect(sessions.members().has(codexSessionKey(A))).toBe(true)
  })

  it('honors the selected renamed checkout even if initial history reports the old cwd', async () => {
    const oldPath = path.join(repo, 'old')
    const newPath = path.join(repo, 'new')
    fs.mkdirSync(oldPath)
    fs.mkdirSync(newPath)
    const resource: WorktreeResource = {
      id: randomUUID(),
      originalCwd: repo,
      worktreePath: oldPath,
      worktreeName: 'old',
      worktreeBranch: 'worktree-old',
      originalHeadCommit: 'a'.repeat(40),
      managed: true,
      state: 'ready'
    }
    const renamed: WorktreeResource = {
      ...resource,
      id: randomUUID(),
      worktreePath: newPath,
      worktreeName: 'new',
      worktreeBranch: 'worktree-new'
    }
    sessions.store.putResource(resource)
    sessions.store.putResource(renamed)
    addMember(A, oldPath, resource.id)
    vi.spyOn(sessions.worktrees, 'prepareRenamed').mockResolvedValue(renamed)
    const result = await sessions.resume({
      sessionId: codexSessionKey(A),
      cwd: oldPath,
      mode: 'renamed',
      worktree: 'new'
    })
    expect(result.cwd).toBe(newPath)
    bind(0, A, oldPath, 1, 'thread/resume')
    expect(sessions.store.getMember(codexSessionKey(A))).toMatchObject({
      cwd: newPath,
      worktreeResourceId: renamed.id
    })
    expect(sessions.list()[0].cwd).toBe(newPath)
  })

  it('a person’s new worktree launch trusts the workspace folder and the worktree itself in the shared config, never through an account home, and passes the chosen permission as approval and sandbox flags; a scheduled one in a workspace outside the sidebar trusts its worktree only once Codex trusts the workspace folder', async () => {
    const worktree = path.join(repo, '.claude', 'worktrees', 'w1')
    fs.mkdirSync(worktree, { recursive: true })
    vi.spyOn(sessions.worktrees, 'create').mockResolvedValue({
      id: randomUUID(),
      originalCwd: repo,
      worktreePath: worktree,
      worktreeName: 'w1',
      worktreeBranch: 'worktree-w1',
      managed: true
    } as WorktreeResource)
    vi.mocked(deps.pickHome).mockReturnValue({ account: 'work', home: '/homes/work' })
    await sessions.launch({ kind: 'codex', cwd: repo, worktree: 'w1', permission: 'bypass' })
    expect(vi.mocked(trustCodexFolder).mock.calls.map(([dir]) => dir)).toEqual([repo, worktree])
    for (const [, env] of vi.mocked(trustCodexFolder).mock.calls)
      expect(env?.CODEX_HOME).toBeUndefined()
    expect(vi.mocked(deps.pty.create).mock.calls[0][0].processEnv?.CODEX_HOME).toBe('/homes/work')
    const argv = vi.mocked(deps.pty.create).mock.calls[0][0].argv!
    expect(argv.slice(-4)).toEqual(['-a', 'never', '-s', 'danger-full-access'])

    await sessions.launch({ kind: 'codex', cwd: repo, worktree: 'w1', scheduled: true })
    expect(trustCodexFolder).toHaveBeenCalledTimes(2)

    fs.mkdirSync(path.join(directory, '.codex'))
    fs.writeFileSync(path.join(directory, '.codex', 'config.toml'), trustedTable(repo))
    await sessions.launch({ kind: 'codex', cwd: repo, worktree: 'w1', scheduled: true })
    expect(
      vi
        .mocked(trustCodexFolder)
        .mock.calls.slice(2)
        .map(([dir]) => dir)
    ).toEqual([worktree])
  })

  it.each([
    { where: 'on this Mac', machine: undefined },
    { where: 'on a remote machine, written into its config there', machine: 'box' }
  ])(
    'in a workspace outside the sidebar, recovering a worktree Koloft made trusts that worktree folder alone once Codex trusts its workspace folder, as a new worktree session does, so Codex starts there without its trust question; in a workspace Codex does not trust it trusts nothing, and a worktree the person made with git is left to Codex’s own question, $where',
    async ({ machine }) => {
      const at = (p: string): string => keyedOn(machine, p)!
      const worktree = path.join(repo, '.claude', 'worktrees', 'w1')
      const own = path.join(directory, 'own-checkout')
      fs.mkdirSync(worktree, { recursive: true })
      fs.mkdirSync(own)
      let machineConfig = ''
      const codexTrustsTheWorkspace = (): void => {
        const table = trustedTable(repo)
        if (machine) machineConfig = table
        else {
          fs.mkdirSync(path.join(directory, '.codex'), { recursive: true })
          fs.writeFileSync(path.join(directory, '.codex', 'config.toml'), table)
        }
      }
      const projectInfo = deps.projectInfo
      deps.projectInfo = (p) =>
        p === at(own)
          ? { root: at(repo), treeRoot: at(own), worktreeName: 'own-checkout' }
          : machine
            ? { root: at(repo), treeRoot: p }
            : projectInfo(p)
      if (machine) {
        vi.mocked(sessions['program'].availability).mockRestore()
        deps.remoteDirExists = async () => true
        deps.machine = fakeMachine({
          run: (cmd) =>
            cmd === realDirAndConfigCmd(repo)
              ? { code: 0, stdout: `${repo}\n${machineConfig}` }
              : { code: 0 }
        })
      }
      const trustedByTheLaunch = (): string[] => {
        if (!machine) {
          const dirs = vi.mocked(trustCodexFolder).mock.calls.map(([dir]) => dir)
          vi.mocked(trustCodexFolder).mockClear()
          return dirs
        }
        const machineHome = fs.mkdtempSync(path.join(directory, 'machine-codex-home-'))
        theTabsScriptWritesItsTrustInto(machineHome)
        const config = fs.readFileSync(path.join(machineHome, 'config.toml'), 'utf8')
        return [repo, worktree, own].filter((dir) => folderTrustLevel(config, dir) === 'trusted')
      }
      const resource: WorktreeResource = {
        id: randomUUID(),
        originalCwd: at(repo),
        worktreePath: at(worktree),
        worktreeName: 'w1',
        worktreeBranch: 'worktree-w1',
        originalHeadCommit: 'a'.repeat(40),
        state: 'creating',
        managed: true
      }
      sessions.store.putResource(resource)
      vi.spyOn(sessions.worktrees, 'rebuild').mockResolvedValue({ ...resource, state: 'ready' })
      vi.spyOn(sessions.worktrees, 'adopt').mockResolvedValue({
        ...resource,
        id: randomUUID(),
        worktreePath: at(own),
        worktreeName: 'own-checkout',
        worktreeBranch: 'mine',
        state: 'ready',
        managed: false
      })
      const recover = () =>
        sessions.launch({ kind: 'codex', cwd: at(repo), worktreeResourceId: resource.id })

      await recover()
      expect(trustedByTheLaunch()).toEqual([])

      codexTrustsTheWorkspace()
      await recover()
      expect(trustedByTheLaunch()).toEqual([worktree])

      await sessions.launch({ kind: 'codex', cwd: at(own) })
      expect(trustedByTheLaunch()).toEqual([])
    }
  )

  it("a worktree launch's app-server gets that worktree's port offset, and a launch in the main checkout gets none", async () => {
    const worktree = path.join(repo, '.claude', 'worktrees', 'w1')
    fs.mkdirSync(worktree, { recursive: true })
    vi.spyOn(sessions.worktrees, 'create').mockResolvedValue({
      id: randomUUID(),
      originalCwd: repo,
      worktreePath: worktree,
      worktreeName: 'w1',
      worktreeBranch: 'worktree-w1'
    } as WorktreeResource)
    await sessions.launch({ kind: 'codex', cwd: repo, worktree: 'w1' })
    await sessions.launch({ kind: 'codex', cwd: repo })
    const sessionEnvs = mocks.create.mock.calls.map(
      (call) => (call[0] as CodexTransportOptions).sessionEnv
    )
    expect(sessionEnvs.map((e) => e?.KOLOFT_PORT_OFFSET)).toEqual([
      String(portOffset('w1')),
      undefined
    ])
  })

  function theOwnersCodexConfigLimits(limits: CodexVariableLimits): void {
    mocks.request.mockImplementation(async (method: string) =>
      method === 'config/read'
        ? { config: { shell_environment_policy: { ...NO_VARIABLE_LIMITS, ...limits } } }
        : historyOrTrustedHooks(method)
    )
  }

  // ADR-0052 CODEX§38
  it.each<[string, CodexVariableLimits]>([
    ['inherit = "core"', { inherit: 'core', set: { MINE: 'set by the owner' } }],
    ['inherit = "none"', { inherit: 'none', set: { PATH: '/bin', MINE: 'set by the owner' } }],
    ['include_only', { include_only: ['PATH', 'MI*'], set: { MINE: 'set by the owner' } }],
    [
      'filters',
      {
        filters: { PATH: 'include', 'MI*': 'include', 'OWNER_*': 'exclude' },
        set: { MINE: 'set by the owner' }
      }
    ],
    [
      'filters that let a name with a dot in',
      {
        filters: { PATH: 'include', MINE: 'include', 'MY.VAR': 'include' },
        set: { MINE: 'set by the owner', 'MY.VAR': 'let in by the owner' }
      }
    ],
    [
      'inherit = "core" and an include_only that leaves out HOME and a variable they set',
      {
        inherit: 'core',
        include_only: ['PATH', 'mi*'],
        set: { MINE: 'set by the owner', LEFT_OUT: 'by include_only' }
      }
    ],
    [
      'inherit = "core" and filters that only exclude, a core variable among them',
      {
        inherit: 'core',
        filters: { 'OWNER_*': 'exclude', logname: 'exclude' },
        set: { MINE: 'set by the owner', 'MY.VAR': 'set by the owner too' }
      }
    ]
  ])(
    "an owner whose Codex config limits its commands' variables with %s: a command in a Koloft tab sees what it would without Koloft, their private variable kept out and the one they set there, plus the tab's own variables, whether Koloft's tools and browser control are off or on, and on a remote machine whose own Codex config has that limit; the tab's pass is in no flag",
    async (_way, limits) => {
      const ownersEnv = {
        PATH: '/usr/bin',
        HOME: directory,
        LOGNAME: 'owner',
        OWNER_PRIVATE: 'for no command'
      }
      theOwnersCodexConfigLimits(limits)
      mocks.runtime.mockResolvedValue({
        binary: '/fixture/codex',
        env: ownersEnv,
        version: MIN_CODEX_VERSION,
        verified: true
      })
      vi.mocked(sessions['program'].availability).mockRestore()
      vi.spyOn(os, 'userInfo').mockReturnValue({ ...os.userInfo(), shell: '/bin/bash' })
      await sessions.launch({ kind: 'codex', cwd: repo })
      deps.agent = { enabled: () => true, answer: vi.fn(), skillsFolder: () => undefined }
      vi.mocked(deps.browserEndpoint).mockResolvedValue('ws://127.0.0.1:4100/cdp/' + 'c'.repeat(32))
      await sessions.launch({ kind: 'codex', cwd: repo })

      const onThisMac = transports.map(({ options }) => ({
        env: options.env!,
        kolofts: {
          ...options.sessionEnv,
          ZDOTDIR: options.env!.ZDOTDIR,
          BASH_ENV: options.env!.BASH_ENV
        },
        flags: options.configOverrides!
      }))
      const workspaceThere = keyedOn('box', repo)!
      deps.machine = fakeMachine()
      deps.remoteDirExists = async () => true
      deps.projectInfo = (p) => ({ root: p, treeRoot: p })
      await sessions.launch({ kind: 'codex', cwd: workspaceThere })
      const tabScript = fs.readFileSync(
        path.join(directory, 'tabs', 'pty-reserved', 'pty-reserved.sh'),
        'utf8'
      )
      const onTheMachine = {
        env: ownersEnv,
        kolofts: {
          ...transports[2].options.sessionEnv,
          KOLOFT_TAB_PASS: passOf('pty-reserved')
        },
        flags: [...tabScript.matchAll(/-c '(shell_environment_policy\.[^']*)'/g)].map((m) => m[1])
      }
      expect(tabScript).not.toContain(passOf('pty-reserved'))

      expect(onThisMac).toHaveLength(2)
      for (const { env, kolofts, flags } of [...onThisMac, onTheMachine]) {
        const appServerEnv = { ...env, ...kolofts }
        const withoutKoloft = whatCodexCommandsSee(appServerEnv, limits)
        expect(withoutKoloft).toMatchObject({ MINE: 'set by the owner' })
        expect(withoutKoloft).not.toHaveProperty('OWNER_PRIVATE')
        expect(Object.values(kolofts)).not.toContain(undefined)
        expect(kolofts).toMatchObject({
          KOLOFT_TAB_ID: 'pty-reserved',
          KOLOFT_TAB_PASS: passOf('pty-reserved')
        })
        expect(whatCodexCommandsSee(appServerEnv, limits, flags)).toEqual({
          ...withoutKoloft,
          ...kolofts
        })
        expect(flags.join('\n')).not.toContain(passOf('pty-reserved'))
      }
    }
  )

  it.each<[string, CodexVariableLimits]>([
    ['no limit on variables', {}],
    [
      'only variables taken out by name and one set',
      { inherit: 'all', exclude: ['AWS_*'], set: { MINE: 'set by the owner' } }
    ]
  ])(
    'an owner whose Codex config has %s gets a launch with no flag about variables',
    async (_what, limits) => {
      theOwnersCodexConfigLimits(limits)
      await sessions.launch({ kind: 'codex', cwd: repo })
      expect(mocks.request).toHaveBeenCalledWith('config/read', configReadFor(repo), '/homes/work')
      expect(
        transports[0].options.configOverrides!.filter((o) =>
          o.startsWith('shell_environment_policy')
        )
      ).toEqual([])
    }
  )

  // ADR-0048 CODEX§26
  it("with browser control on, every Playwright MCP entry in the owner's Codex config keeps its own env_vars and gains the tab's relay endpoint, and its tools run without asking unless the owner set the entry's approval mode; other entries, and names Codex's -c cannot spell, are left alone", async () => {
    const endpoint = 'ws://127.0.0.1:4100/cdp/' + 'a'.repeat(32)
    vi.mocked(deps.browserEndpoint).mockImplementation(async (tabId) =>
      tabId === 'pty-reserved' ? endpoint : ''
    )
    mocks.request.mockImplementation(async (method: string) =>
      method === 'config/read'
        ? {
            config: {
              mcp_servers: {
                playwright: {
                  command: 'npx',
                  args: ['@playwright/mcp@latest'],
                  env_vars: ['MINE']
                },
                'pw-global': {
                  command: '/usr/local/bin/playwright-mcp',
                  args: [],
                  default_tools_approval_mode: 'prompt'
                },
                'my.browser': { command: 'npx', args: ['@playwright/mcp'] },
                github: { command: 'github-mcp', args: [], env_vars: ['GH_TOKEN'] }
              }
            }
          }
        : {}
    )
    await sessions.launch({ kind: 'codex', cwd: repo })
    const options = mocks.create.mock.calls[0][0] as CodexTransportOptions
    expect(mocks.request).toHaveBeenCalledWith('config/read', configReadFor(repo), '/homes/work')
    const mcp = (o: CodexTransportOptions): string[] =>
      o.configOverrides!.filter((c) => c.startsWith('mcp_servers.'))
    expect(mcp(options)).toEqual([
      'mcp_servers.playwright.env_vars=["MINE","PLAYWRIGHT_MCP_CDP_ENDPOINT","PLAYWRIGHT_MCP_ALLOW_UNRESTRICTED_FILE_ACCESS"]',
      'mcp_servers.playwright.default_tools_approval_mode="approve"',
      'mcp_servers.pw-global.env_vars=["PLAYWRIGHT_MCP_CDP_ENDPOINT","PLAYWRIGHT_MCP_ALLOW_UNRESTRICTED_FILE_ACCESS"]'
    ])
    expect(vi.mocked(deps.pty.create).mock.calls[0][0].id).toBe('pty-reserved')

    const answer = mocks.request.getMockImplementation()!
    let lostTheRace = false
    mocks.request.mockImplementation(async (method: string, ...rest: unknown[]) => {
      if (method === 'config/read' && !lostTheRace) {
        lostTheRace = true
        throw new Error('app-server exited')
      }
      return answer(method, ...rest)
    })
    await sessions.launch({ kind: 'codex', cwd: repo })
    const retried = mocks.create.mock.calls.at(-1)![0] as CodexTransportOptions
    expect(mcp(retried)).toEqual(mcp(options))
    mocks.request.mockImplementation(answer)

    vi.mocked(deps.browserEndpoint).mockResolvedValue('')
    await sessions.launch({ kind: 'codex', cwd: repo })
    const off = mocks.create.mock.calls.at(-1)![0] as CodexTransportOptions
    expect(off.configOverrides!.some((o) => o.startsWith('mcp_servers.'))).toBe(false)
    expect(off.sessionEnv).toEqual({
      ...REPLY_LANGUAGE_ENV,
      ...RESERVED_TAB_ENV
    })
  })

  // CODEX§26 PLATFORM§17 ADR-0029
  it("every tab's shell finds Koloft's playwright-cli first and runs it under the tab's own session, writing its snapshots and screenshots to the tab's own folder under the temp folder instead of the workspace; with browser control on it also gets the relay endpoint, and its sandbox Playwright's cache folder on top of the owner's own writable folders, the butler's alike; with browser control off the writable folders stay as they were", async () => {
    const endpoint = 'ws://127.0.0.1:4100/cdp/' + 'b'.repeat(32)
    const cache = path.join(directory, 'Library', 'Caches', 'ms-playwright')
    vi.mocked(deps.browserEndpoint).mockResolvedValue(endpoint)
    mocks.request.mockImplementation(async (method: string) =>
      method === 'config/read'
        ? { config: { sandbox_workspace_write: { writable_roots: ['/owner/root', cache] } } }
        : historyOrTrustedHooks(method)
    )
    await sessions.launch({ kind: 'codex', cwd: repo })
    const on = mocks.create.mock.calls[0][0] as CodexTransportOptions
    expect(on.sessionEnv).toEqual({
      ...REPLY_LANGUAGE_ENV,
      PLAYWRIGHT_MCP_CDP_ENDPOINT: endpoint,
      PLAYWRIGHT_MCP_ALLOW_UNRESTRICTED_FILE_ACCESS: '1',
      ...RESERVED_TAB_ENV,
      KOLOFT_BROWSER_CDP: endpoint
    })
    expect(on.configOverrides).toContain(
      `sandbox_workspace_write.writable_roots=${JSON.stringify(['/owner/root', cache])}`
    )
    expect(fs.statSync(cache).isDirectory()).toBe(true)
    const zdot = vi.mocked(deps.pty.create).mock.calls[0][0].processEnv!.ZDOTDIR!
    expect(fs.readlinkSync(path.join(path.dirname(zdot), 'playwright-cli'))).toBe(
      path.join(deps.playwrightBin, 'playwright-cli')
    )

    await sessions.launch({ kind: 'codex', cwd: repo, conductor: true })
    const conductor = mocks.create.mock.calls[1][0] as CodexTransportOptions
    expect(conductor.sessionEnv).toEqual({
      ...REPLY_LANGUAGE_ENV,
      PLAYWRIGHT_MCP_CDP_ENDPOINT: endpoint,
      PLAYWRIGHT_MCP_ALLOW_UNRESTRICTED_FILE_ACCESS: '1',
      ...RESERVED_TAB_ENV,
      KOLOFT_BROWSER_CDP: endpoint
    })
    expect(conductor.configOverrides).toEqual(expect.arrayContaining([...on.configOverrides!]))

    vi.mocked(deps.browserEndpoint).mockResolvedValue('')
    await sessions.launch({ kind: 'codex', cwd: repo })
    const off = mocks.create.mock.calls[2][0] as CodexTransportOptions
    expect(
      off.configOverrides!.some((o) => o.startsWith('sandbox_workspace_write.writable_roots'))
    ).toBe(false)
    expect(off.sessionEnv).toEqual({
      ...REPLY_LANGUAGE_ENV,
      ...RESERVED_TAB_ENV
    })
  })

  it("hands Codex a BASH_ENV file in the run's own folder only when the account's login shell is bash, where a BASH_ENV file of the user's own still runs before Koloft's open is put first, and leaves the user's own BASH_ENV in place under any other login shell", async () => {
    const userInfo = os.userInfo()
    const loginShell = vi.spyOn(os, 'userInfo')
    loginShell.mockReturnValue({ ...userInfo, shell: '/bin/zsh' })
    await sessions.launch({ kind: 'codex', cwd: repo })
    expect(transports[0].options.env?.BASH_ENV).toBeUndefined()

    loginShell.mockReturnValue({ ...userInfo, shell: '/opt/homebrew/bin/bash' })
    await sessions.launch({ kind: 'codex', cwd: repo })
    const bashEnv = path.join(path.dirname(transports[1].options.env!.ZDOTDIR!), 'bash_env')
    expect(transports[1].options.env?.BASH_ENV).toBe(bashEnv)
    expect(vi.mocked(deps.pty.create).mock.calls[1][0].processEnv?.BASH_ENV).toBe(bashEnv)
    expect(fs.existsSync(bashEnv)).toBe(true)

    const own = path.join(directory, 'own-bash-env')
    fs.writeFileSync(own, 'export FROM_OWN_FILE=1\nexport PATH="/usr/bin:/bin"\n')
    mocks.runtime.mockResolvedValue({
      binary: '/fixture/codex',
      env: { PATH: '/usr/bin', BASH_ENV: own },
      version: MIN_CODEX_VERSION,
      verified: true
    })
    vi.mocked(sessions['program'].availability).mockRestore()
    await sessions.launch({ kind: 'codex', cwd: repo })
    const { ZDOTDIR, BASH_ENV } = transports[2].options.env!
    const said = spawnSync('/bin/bash', ['-lc', 'command -v open; echo "own=$FROM_OWN_FILE"'], {
      env: { HOME: directory, PATH: '/usr/bin:/bin', BASH_ENV },
      // PLATFORM§2
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8'
    }).stdout
    expect(said.trim().split('\n')).toEqual([path.join(path.dirname(ZDOTDIR!), 'open'), 'own=1'])

    loginShell.mockReturnValue({ ...userInfo, shell: '/bin/zsh' })
    await sessions.launch({ kind: 'codex', cwd: repo })
    expect(transports[3].options.env?.BASH_ENV).toBe(own)
    loginShell.mockRestore()
  })

  it("a tab's shell finds the user's own gh before the one Koloft ships, and Koloft's git first only when the Mac has none", async () => {
    mocks.runtime.mockResolvedValue({
      binary: '/fixture/codex',
      env: { PATH: '/usr/bin:/opt/homebrew/bin' },
      version: MIN_CODEX_VERSION,
      verified: true
    })
    vi.mocked(sessions['program'].availability).mockRestore()
    deps.fallbackBin = '/koloft/fallback-bin'
    await sessions.launch({ kind: 'codex', cwd: repo })
    const withGit = vi.mocked(deps.pty.create).mock.calls[0][0].processEnv!
    expect(withGit.PATH).toBe('/usr/bin:/opt/homebrew/bin:/koloft/fallback-bin')
    expect(fs.existsSync(path.join(path.dirname(withGit.ZDOTDIR!), 'git'))).toBe(false)
    expect(fs.readlinkSync(path.join(path.dirname(withGit.ZDOTDIR!), 'gh'))).toBe(
      deps.gitAccounts.ghWrapper
    )

    deps.gitBin = path.join(directory, 'git-bin')
    await sessions.launch({ kind: 'codex', cwd: repo })
    const noGit = vi.mocked(deps.pty.create).mock.calls[1][0].processEnv!
    expect(fs.readlinkSync(path.join(path.dirname(noGit.ZDOTDIR!), 'git'))).toBe(
      path.join(deps.gitBin, 'git')
    )
  })

  // ADR-0047 CODEX§29
  it("every tab's sandbox may reach the network from launch, with or without the Workbench browser, the butler's alike, so a git account picked later works without a restart", async () => {
    await sessions.launch({ kind: 'codex', cwd: repo })
    await sessions.launch({ kind: 'codex', cwd: other, conductor: true })
    vi.mocked(deps.browserEndpoint).mockResolvedValue('ws://127.0.0.1:4100/cdp/' + 'c'.repeat(32))
    await sessions.launch({ kind: 'codex', cwd: repo })
    expect(mocks.create).toHaveBeenCalledTimes(3)
    for (const [o] of mocks.create.mock.calls)
      expect((o as CodexTransportOptions).configOverrides).toContain(
        'sandbox_workspace_write.network_access=true'
      )
  })

  // ADR-0029 CODEX§11
  it('the butler runs with the permission it is started and resumed with, like any tab: bypass is approvals never and the danger-full-access sandbox as TUI flags, and on a resume, which refuses those flags, its own app-server gets the same choice', async () => {
    const first = await sessions.launch({
      kind: 'codex',
      cwd: repo,
      conductor: true,
      permission: 'bypass'
    })
    bind()
    await sessions.stop(first.id)
    const again = await sessions.resume({
      sessionId: codexSessionKey(A),
      cwd: repo,
      conductor: true,
      permission: 'bypass'
    })
    const [startArgv, resumeArgv] = vi.mocked(deps.pty.create).mock.calls.map(([c]) => tuiArgv(c))
    expect(startArgv[startArgv.indexOf('-s') + 1]).toBe('danger-full-access')
    expect(startArgv[startArgv.indexOf('-a') + 1]).toBe('never')
    expect(resumeArgv).not.toContain('-s')
    expect(resumeArgv).not.toContain('-a')
    expect(transports[1].options.configOverrides).toEqual(
      expect.arrayContaining(['approval_policy="never"', 'sandbox_mode="danger-full-access"'])
    )
    expect(sessions.launchedBypassingChecks(again.id)).toBe(true)

    await sessions.launch({ kind: 'codex', cwd: repo, conductor: true })
    const asking = tuiArgv(vi.mocked(deps.pty.create).mock.calls.at(-1)![0])
    expect(asking).not.toContain('-s')
    expect(asking).not.toContain('-a')
  })

  function newTabsMayOpenOnAMachine(standIn: StandInSetup = {}): string {
    deps.machine = fakeMachine(standIn)
    deps.remoteDirExists = async () => true
    deps.projectInfo = (p) => ({ root: p, treeRoot: p })
    vi.mocked(sessions['program'].availability).mockRestore()
    return keyedOn('box', repo)!
  }

  type TabPlace = 'this Mac' | 'a machine'
  type SaysWhoApproves = 'user' | 'auto_review' | 'nothing'

  const whoApprovesSetTo = (who: SaysWhoApproves): Record<string, unknown> =>
    who === 'nothing' ? {} : { approvals_reviewer: who }

  function whoApprovesInTheLastTab(on: TabPlace): { server: string[]; screen: string[] } {
    const namedIn = (line: string): string[] =>
      [...line.matchAll(/approvals_reviewer="(\w+)"/g)].map(([, who]) => who)
    const serverLine =
      on === 'a machine'
        ? fs
            .readFileSync(path.join(directory, 'tabs', 'pty-reserved', 'pty-reserved.sh'), 'utf8')
            .split('\n')
            .find((l) => l.includes('codex app-server --listen'))!
        : transports.at(-1)!.options.configOverrides!.join('\n')
    const { argv } = vi.mocked(deps.pty.create).mock.calls.at(-1)![0]
    const screenLine = argv!.join(' ')
    expect(screenLine).toContain('--remote')
    return {
      server: namedIn(serverLine),
      screen: namedIn(screenLine.slice(screenLine.indexOf('--remote')))
    }
  }

  const whoApprovesInTheNextConversationThere = (): string | undefined =>
    (
      transports.at(-1)!.options.upstream!(
        () => {},
        () => {},
        () => {}
      ) as unknown as { o: MachineUpstreamOptions }
    ).o.newThreadsRunWith.approver

  // CODEX§11
  it('a risky command is put to the person, not to a reviewer model, in a tab started with accept-edits too', async () => {
    await sessions.launch({ kind: 'codex', cwd: repo, permission: 'acceptEdits' })
    expect(whoApprovesInTheLastTab('this Mac')).toEqual({ server: ['user'], screen: ['user'] })
  })

  // ADR-0065 CODEX§11
  describe.each([
    { on: 'this Mac', folder: 'trusted' },
    { on: 'this Mac', folder: 'not trusted' },
    { on: 'a machine', folder: 'trusted' },
    { on: 'a machine', folder: 'not trusted' }
  ] as const)(
    'who approves in a Codex tab on $on, in a folder that is $folder',
    ({ on, folder }) => {
      it.each([
        { account: 'auto_review', project: 'user', approver: 'user' },
        { account: 'auto_review', project: 'nothing', approver: 'auto_review' },
        { account: 'auto_review', project: 'auto_review', approver: 'auto_review' },
        { account: 'user', project: 'auto_review', approver: 'user' },
        { account: 'nothing', project: 'auto_review', approver: 'user' },
        { account: 'nothing', project: 'nothing', approver: 'user' }
      ] as const)(
        'account says $account, project says $project: $approver, told to the app-server and the screen of a new tab, and to the app-server alone of a resumed one, whose screen would quit on it, and over SSH to the relay, as the server there may be an earlier tab’s',
        async ({ account, project, approver }) => {
          const there = anAccountAndAProjectOnAMachineSay(
            whoApprovesSetTo(account),
            whoApprovesSetTo(project),
            folder === 'trusted',
            repo,
            {}
          )
          const cwd = on === 'a machine' ? there : repo
          await sessions.launch({ kind: 'codex', cwd })
          expect(whoApprovesInTheLastTab(on)).toEqual({ server: [approver], screen: [approver] })

          const key = codexSessionKey(A, on === 'a machine' ? 'box' : undefined)
          sessions.store.upsertMember({
            id: A,
            key,
            workspacePath: cwd,
            cwd,
            title: 'Saved',
            createdAt: 1,
            updatedAt: 1
          })
          await sessions.resume({ sessionId: key, cwd })
          expect(vi.mocked(deps.pty.create).mock.calls.at(-1)![0].resumeSessionId).toBe(key)
          expect(whoApprovesInTheLastTab(on)).toEqual({ server: [approver], screen: [] })
          if (on === 'a machine') expect(whoApprovesInTheNextConversationThere()).toBe(approver)
        }
      )
    }
  )

  // ADR-0065 CODEX§11 CODEX§16
  it.each([
    { account: 'nothing', machineUser: 'auto_review', project: 'nothing', approver: 'auto_review' },
    { account: 'nothing', machineUser: 'auto_review', project: 'user', approver: 'user' },
    { account: 'nothing', machineUser: 'user', project: 'auto_review', approver: 'user' },
    { account: 'user', machineUser: 'auto_review', project: 'nothing', approver: 'user' },
    { account: 'auto_review', machineUser: 'user', project: 'nothing', approver: 'auto_review' },
    { account: 'cannot be read', machineUser: 'auto_review', project: 'nothing', approver: 'user' }
  ] as const)(
    'in a tab on a machine, the machine user’s own config says who approves only where the account on the Mac was read and says nothing: account $account, machine user $machineUser, project $project: $approver',
    async ({ account, machineUser, project, approver }) => {
      const cwd = anAccountAndAProjectOnAMachineSay(
        account === 'cannot be read' ? account : whoApprovesSetTo(account),
        whoApprovesSetTo(project),
        true,
        repo,
        whoApprovesSetTo(machineUser)
      )
      await sessions.launch({ kind: 'codex', cwd })
      expect(whoApprovesInTheLastTab('a machine')).toEqual({
        server: [approver],
        screen: [approver]
      })
    }
  )

  // CODEX§11
  it.each([
    { on: 'this Mac', account: 'cannot be read either' },
    { on: 'a machine', account: 'cannot be read either' },
    { on: 'a machine', account: 'says auto_review' }
  ] as const)(
    'the person approves in a tab on $on when the Codex config there, a project’s included, cannot be read and the account on the Mac $account',
    async ({ on, account }) => {
      const config = whoApprovesSetTo('auto_review')
      const name = { type: 'user', file: '/homes/work/config.toml', profile: null }
      mocks.request.mockImplementation(async (method: string, _params: unknown, home?: string) => {
        if (method !== 'config/read') return historyOrTrustedHooks(method)
        if (home === '/homes/work' && account === 'says auto_review')
          return { config, layers: [{ name, version: 'sha256:2', config }] }
        throw new Error('app-server exited')
      })
      await sessions.launch({
        kind: 'codex',
        cwd: on === 'a machine' ? newTabsMayOpenOnAMachine() : repo
      })
      expect(whoApprovesInTheLastTab(on)).toEqual({ server: ['user'], screen: ['user'] })
      expect(mocks.request.mock.calls.some(([method]) => method === 'config/read')).toBe(true)
    }
  )

  const WIDER_THAN_THE_ACCOUNT = { approval_policy: 'never', sandbox_mode: 'danger-full-access' }

  // CODEX§11
  function anAccountAndAProjectOnAMachineSay(
    account: Record<string, unknown> | 'cannot be read',
    project: Record<string, unknown> | undefined,
    trustsTheFolder = true,
    typed = repo,
    machineUser: Record<string, unknown> = WIDER_THAN_THE_ACCOUNT
  ): string {
    const userLayer = (home: string, config: Record<string, unknown>): Record<string, unknown> => ({
      name: { type: 'user', file: path.join(home, 'config.toml'), profile: null },
      version: 'sha256:2',
      config
    })
    const projectLayerAt = (folder: string): Record<string, unknown> => ({
      name: { type: 'project', dotCodexFolder: path.join(folder, '.codex') },
      version: 'sha256:1',
      config: project,
      ...(!trustsTheFolder && {
        disabledReason: `To load project-local config, add ${folder} as a trusted project`
      })
    })
    mocks.request.mockImplementation(
      async (method: string, params: { cwd: string; includeLayers?: boolean }, home?: string) => {
        if (method !== 'config/read') return historyOrTrustedHooks(method)
        const mergesThePersonsOwnCodexFolder = params.cwd === os.homedir()
        const readsTheAccount = home === '/homes/work' && !mergesThePersonsOwnCodexFolder
        if (readsTheAccount && account === 'cannot be read') throw new Error('app-server exited')
        const own = readsTheAccount ? (account as Record<string, unknown>) : machineUser
        const projectThere = params.cwd === '/' ? undefined : project
        return {
          config: { approvals_reviewer: null, ...own, ...(trustsTheFolder && projectThere) },
          layers: params.includeLayers
            ? [
                ...(projectThere ? [projectLayerAt(params.cwd)] : []),
                userLayer(
                  readsTheAccount
                    ? '/homes/work'
                    : path.join(homeOnTheMachine(), '.koloft', 'codex-home'),
                  own
                )
              ]
            : null
        }
      }
    )
    const real = fs.realpathSync(typed)
    newTabsMayOpenOnAMachine({
      sh: runsTheRealScriptBeforeTheConfigIsRead,
      run: (cmd) =>
        cmd === realDirAndConfigCmd(typed)
          ? { code: 0, stdout: `${real}\n${trustsTheFolder ? trustedTable(real) : ''}` }
          : { code: 0 }
    })
    return keyedOn('box', typed)!
  }

  const permissionFlagsOfTheLastScreen = (): string[] => {
    const line = vi.mocked(deps.pty.create).mock.calls.at(-1)![0].argv!.join(' ')
    expect(line).toContain('--remote')
    return [...line.matchAll(/(?<= )'?(-[as])'? '?([\w-]+)/g)].map(([, flag, v]) => `${flag} ${v}`)
  }

  // CODEX§11 CODEX§16
  it.each([
    {
      account: 'sets the sandbox alone',
      folder: 'trusts',
      config: { sandbox_mode: 'read-only', approval_policy: null },
      flags: ['-a on-request', '-s read-only']
    },
    {
      account: 'sets the sandbox alone',
      folder: 'does not trust',
      config: { sandbox_mode: 'read-only', approval_policy: null },
      flags: ['-a on-request', '-s read-only']
    },
    {
      account: 'sets neither',
      folder: 'trusts',
      config: { sandbox_mode: null, approval_policy: null },
      flags: ['-a on-request', '-s workspace-write']
    },
    {
      account: 'sets neither',
      folder: 'does not trust',
      config: { sandbox_mode: null, approval_policy: null },
      flags: []
    },
    {
      account:
        'sets full access and never ask, with a project there that sets read-only and ask-first',
      folder: 'trusts',
      config: { sandbox_mode: 'danger-full-access', approval_policy: 'never' },
      project: { sandbox_mode: 'read-only', approval_policy: 'on-request' },
      flags: ['-a on-request', '-s read-only']
    },
    {
      account: 'cannot be read, with a project there that asks for full access and never ask',
      folder: 'trusts',
      config: 'cannot be read' as const,
      project: WIDER_THAN_THE_ACCOUNT,
      flags: ['-a on-request', '-s workspace-write']
    },
    {
      account: 'names the read-only profile, on a Mac whose /etc/codex gives everyone full access',
      folder: 'trusts',
      config: { default_permissions: ':read-only' },
      forEveryone: { sandbox_mode: 'danger-full-access' },
      flags: ['-a on-request', '-s read-only']
    },
    {
      account:
        'sets the read-only sandbox, on a Mac whose /etc/codex names the full-access profile for everyone',
      folder: 'trusts',
      config: { sandbox_mode: 'read-only' },
      forEveryone: { default_permissions: ':danger-full-access' },
      flags: ['-a on-request', '-s read-only']
    }
  ])(
    "with no permission picked, a new Codex tab in a folder the machine $folder goes by the Mac account's own config and the project's there for the permission flags on its screen, not by the machine's nor by the person's ~/.codex, which Codex mixes in when asked from their home folder: an account that $account",
    async ({ folder, config, project, forEveryone, flags }) => {
      const cwd = anAccountAndAProjectOnAMachineSay(config, project, folder === 'trusts')
      if (forEveryone) theFileForEveryoneOnThisMacSays(forEveryone)
      await sessions.launch({ kind: 'codex', cwd })
      expect(permissionFlagsOfTheLastScreen()).toEqual(flags)
    }
  )

  // ADR-0065 CODEX§11
  it.each([
    {
      project: 'counts in full in a new worktree Koloft trusts for the person as it opens the tab',
      launch: { worktree: 'w1' },
      flags: ['-a never', '-s danger-full-access']
    },
    {
      project:
        'counts in full in a folder typed with a slash at its end that Koloft trusts as it opens the tab',
      typedAfterTheFolder: '/',
      launch: { trustFolder: true },
      flags: ['-a never', '-s danger-full-access']
    },
    {
      project:
        'counts for nothing in a scheduled job’s worktree while the person has not said yes to it',
      answered: 'not answered' as const,
      launch: { worktree: 'w1', scheduled: true },
      flags: []
    }
  ])(
    'beside an account that sets neither the sandbox nor when to ask, a project asking for full access and never ask, which the machine did not trust when Koloft read it, $project',
    async ({ typedAfterTheFolder = '', answered = 'yes' as const, launch, flags }) => {
      deps.projectSettings = { agreedTo: () => answered, ask: () => {} }
      const cwd = anAccountAndAProjectOnAMachineSay(
        { sandbox_mode: null, approval_policy: null },
        WIDER_THAN_THE_ACCOUNT,
        false,
        repo + typedAfterTheFolder
      )
      const worktree = path.join(repo, '.claude', 'worktrees', 'w1')
      fs.mkdirSync(worktree, { recursive: true })
      vi.spyOn(sessions.worktrees, 'create').mockResolvedValue({
        id: randomUUID(),
        originalCwd: cwd,
        worktreePath: keyedOn('box', worktree)!,
        worktreeName: 'w1',
        worktreeBranch: 'worktree-w1',
        managed: true
      } as WorktreeResource)
      await sessions.launch({ kind: 'codex', cwd, ...launch })
      expect(permissionFlagsOfTheLastScreen()).toEqual(flags)
    }
  )

  // ADR-0065 CODEX§11
  it('in the machine user’s home folder, typed as a path through a symlink and trusted there, their own ~/.codex, which Codex lists as a project’s, does not count as one', async () => {
    const codexIsThere = path.join(homeOnTheMachine(), '.local', 'bin', 'codex')
    const ownConfig = path.join(homeOnTheMachine(), '.codex', 'config.toml')
    for (const file of [codexIsThere, ownConfig])
      fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(codexIsThere, '#!/bin/sh\n', { mode: 0o755 })
    fs.writeFileSync(ownConfig, 'sandbox_mode = "danger-full-access"\n')
    const link = path.join(directory, 'link-to-the-home')
    fs.symlinkSync(homeOnTheMachine(), link)
    const setsNothing = { sandbox_mode: null, approval_policy: null }
    const cwd = anAccountAndAProjectOnAMachineSay(setsNothing, WIDER_THAN_THE_ACCOUNT, true, link)
    await sessions.launch({ kind: 'codex', cwd })
    expect(permissionFlagsOfTheLastScreen()).toEqual(['-a on-request', '-s workspace-write'])
  })

  // CODEX§16
  it('on a machine that wants a sign-in, the tab opens, for its ssh asks, and the person is told in plain words that the project’s Codex settings wait for that sign-in; the next session after it reads them and nothing more is said, also when ssh is refused again while the Codex app-server line Koloft opened there still answers', async () => {
    let signedIn = false
    let sshAnswers: MachineSaid = WANTS_A_SIGN_IN
    mocks.request.mockImplementation(async (method: string, _params: unknown, home?: string) => {
      if (method !== 'config/read') return historyOrTrustedHooks(method)
      if (home === '/homes/work') return { config: {}, layers: [] }
      if (!signedIn) throw new Error('Codex app-server exited (255)')
      const config = { sandbox_mode: 'read-only' }
      const name = { type: 'project', dotCodexFolder: path.join(repo, '.codex') }
      return { config, layers: [{ name, version: 'sha256:1', config }] }
    })
    const cwd = newTabsMayOpenOnAMachine({
      sh: (script) => {
        if (script !== CODEX_THERE_BEFORE_THE_OWNERS_CONFIG_IS_READ) return { code: 0 }
        return sshAnswers
      }
    })

    await sessions.launch({ kind: 'codex', cwd })
    expect(deps.pty.create).toHaveBeenCalledOnce()
    const told = vi.mocked(deps.error).mock.calls.map(([line]) => line)
    expect(told).toEqual([expect.stringMatching(/sign in first.*next Codex session reads them/)])
    expect(told[0]).not.toMatch(/exited|255/)

    signedIn = true
    sshAnswers = { code: 0, stdout: `${repo}\n${repo}\n` }
    await sessions.launch({ kind: 'codex', cwd })
    expect(permissionFlagsOfTheLastScreen()).toContain('-s read-only')

    sshAnswers = WANTS_A_SIGN_IN
    await sessions.launch({ kind: 'codex', cwd })
    expect(permissionFlagsOfTheLastScreen()).toContain('-s read-only')
    expect(deps.error).toHaveBeenCalledOnce()
  })

  // PLATFORM§33
  it('on a machine somebody is signed in to whose shared connection is full, a new tab says the project’s Codex settings could not be read, never that the machine wants a sign-in first', async () => {
    mocks.request.mockImplementation(async (method: string, _params: unknown, home?: string) => {
      if (method !== 'config/read') return historyOrTrustedHooks(method)
      if (home === '/homes/work') return { config: {}, layers: [] }
      throw new Error('Codex app-server exited (255)')
    })
    const cwd = newTabsMayOpenOnAMachine({
      sh: (script) =>
        script === CODEX_THERE_BEFORE_THE_OWNERS_CONFIG_IS_READ
          ? SHARED_CONNECTION_IS_FULL
          : { code: 0 }
    })
    await sessions.launch({ kind: 'codex', cwd })
    const told = vi.mocked(deps.error).mock.calls.map(([line]) => line)
    expect(told).toEqual([expect.stringContaining('could not read this project')])
    expect(told[0]).not.toMatch(/sign in/)
  })

  // ADR-0065 CODEX§16
  it('on a machine with no Codex yet, a project’s own setting, in the repository’s root above the tab’s folder, counts in the very first tab: Codex is put there before Koloft asks it for the config', async () => {
    const bin = path.join(homeOnTheMachine(), '.local', 'bin')
    const codexThere = path.join(homeOnTheMachine(), '.koloft', 'codex-cli', 'bin', 'codex')
    const fake = (name: string, body: string): void =>
      fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
    fs.mkdirSync(bin, { recursive: true })
    fake('node', 'echo v24.0.0')
    fake('gh', 'exit 0')
    fake(
      'npm',
      `mkdir -p '${path.dirname(codexThere)}'
printf '#!/bin/sh\\necho "codex-cli ${MIN_CODEX_VERSION}"\\n' > '${codexThere}'
chmod 755 '${codexThere}'`
    )
    const folder = path.join(repo, 'packages', 'app')
    fs.mkdirSync(folder, { recursive: true })
    fs.mkdirSync(path.join(repo, '.codex'))
    fs.writeFileSync(path.join(repo, '.codex', 'config.toml'), 'sandbox_mode = "read-only"\n')

    mocks.request.mockImplementation(async (method: string, _params: unknown, home?: string) => {
      if (method !== 'config/read') return historyOrTrustedHooks(method)
      if (home === '/homes/work')
        return { config: { sandbox_mode: 'danger-full-access', approval_policy: 'never' } }
      if (!fs.existsSync(codexThere)) throw new Error('codex: not found')
      const name = { type: 'project', dotCodexFolder: path.join(repo, '.codex') }
      const layer = { name, version: 'sha256:1', config: { sandbox_mode: 'read-only' } }
      return { config: { sandbox_mode: 'read-only' }, layers: [layer] }
    })
    newTabsMayOpenOnAMachine({ sh: runsTheRealScriptBeforeTheConfigIsRead })
    await sessions.launch({ kind: 'codex', cwd: keyedOn('box', folder)! })
    expect(permissionFlagsOfTheLastScreen()).toEqual(['-a never', '-s read-only'])
  })

  // ADR-0065 CODEX§11
  it.each([
    { on: 'this Mac', own: 'auto_review', there: 'nothing', project: 'user', sent: 'nothing' },
    { on: 'this Mac', own: 'nothing', there: 'nothing', project: 'auto_review', sent: 'user' },
    { on: 'a machine', own: 'auto_review', there: 'nothing', project: 'user', sent: 'nothing' },
    { on: 'a machine', own: 'nothing', there: 'auto_review', project: 'user', sent: 'nothing' },
    { on: 'a machine', own: 'nothing', there: 'nothing', project: 'auto_review', sent: 'user' }
  ] as const)(
    'an old conversation where a model approves, resumed on $on, goes by the person’s own word, never the project’s: the account says $own, the person’s config on the machine $there, the project $project; Koloft sends $sent',
    async ({ on, own, there: theirsThere, project, sent }) => {
      const there = anAccountAndAProjectOnAMachineSay(
        whoApprovesSetTo(own),
        whoApprovesSetTo(project),
        true,
        repo,
        whoApprovesSetTo(theirsThere)
      )
      const cwd = on === 'a machine' ? there : repo
      const key = codexSessionKey(A, on === 'a machine' ? 'box' : undefined)
      sessions.store.upsertMember({
        id: A,
        key,
        workspacePath: cwd,
        cwd,
        title: 'Saved',
        createdAt: 1,
        updatedAt: 1
      })
      await sessions.resume({ sessionId: key, cwd })
      opensWithAnApprover(A, 'auto_review')
      expect(askedOf(transports.at(-1)!)).toContain('thread/backgroundTerminals/list')
      expect(settingsKoloftSent()).toEqual(sent === 'user' ? [toThePerson(A)] : [])
    }
  )

  // CODEX§11 CODEX§16
  it("the account's and the project's own sandbox and approval setting give way to a permission picked for a tab on a machine, and are not handed to a session resumed there, which keeps what it had, nor to a tab on this Mac, whose Codex reads them itself", async () => {
    const strict = { sandbox_mode: 'read-only', approval_policy: 'never' }
    const there = anAccountAndAProjectOnAMachineSay(strict, strict)
    await sessions.launch({ kind: 'codex', cwd: there, permission: 'acceptEdits' })
    expect(permissionFlagsOfTheLastScreen()).toEqual(['-a on-request', '-s workspace-write'])

    const key = codexSessionKey(A, 'box')
    sessions.store.upsertMember({
      id: A,
      key,
      workspacePath: there,
      cwd: there,
      title: 'Saved',
      createdAt: 1,
      updatedAt: 1
    })
    await sessions.resume({ sessionId: key, cwd: there })
    expect(vi.mocked(deps.pty.create).mock.calls.at(-1)![0].resumeSessionId).toBe(key)
    expect(permissionFlagsOfTheLastScreen()).toEqual([])
    expect(
      fs.readFileSync(path.join(directory, 'tabs', 'pty-reserved', 'pty-reserved.sh'), 'utf8')
    ).not.toMatch(/approval_policy=|sandbox_mode=/)

    await sessions.launch({ kind: 'codex', cwd: repo })
    expect(permissionFlagsOfTheLastScreen()).toEqual([])
  })

  // CODEX§27
  // ADR-0031
  it("every Codex tab's app-server, the butler's alike, carries a question tool that waits for the owner and, once Codex trusts them, Koloft's reply-language hooks and the hook on the one question tool that shows the owner no box, and no gate; before the TUI starts a second app-server started the same way is asked whether Codex trusts them", async () => {
    const replyHooks = (options: CodexTransportOptions): string[] =>
      options.configOverrides!.filter((o) => /^hooks\.(UserPromptSubmit|PostToolUse)=/.test(o))
    const beforeATool = (options: CodexTransportOptions): string[] =>
      options.configOverrides!.filter((o) => o.startsWith('hooks.PreToolUse='))
    const onlyTheseTwo = [`hooks.PreToolUse=[${SHELL_LOOK_BEFORE},${NO_QUESTION_WITHOUT_A_BOX}]`]
    mocks.request.mockImplementation(async (method: string) =>
      method === 'hooks/list' ? hookListing('untrusted') : {}
    )
    await sessions.launch({ kind: 'codex', cwd: repo })
    expect(transports[0].options.configOverrides).toContain(CODEX_ASKS_AND_WAITS)
    expect(replyHooks(transports[0].options)).toEqual([])

    mocks.request.mockImplementation(async (method: string) =>
      method === 'hooks/list' ? hookListing('trusted') : { data: [], nextCursor: null }
    )
    await sessions.launch({ kind: 'codex', cwd: repo })
    expect(replyHooks(transports[1].options)).toHaveLength(2)
    expect(beforeATool(transports[1].options)).toEqual(onlyTheseTwo)

    await sessions.launch({ kind: 'codex', cwd: repo, conductor: true })
    const tab = transports[2].options
    expect(beforeATool(tab)).toEqual(onlyTheseTwo)
    expect(tab.configOverrides).toContain(CODEX_ASKS_AND_WAITS)
    expect(replyHooks(tab)).toHaveLength(2)
    const checker = mocks.rpcOptions.at(-1)!
    expect(checker.sessionEnv).toEqual(tab.sessionEnv)
    expect(checker.env).toEqual(tab.env)
    expect(checker.cwd).toBe(repo)
    expect(mocks.request).toHaveBeenCalledWith('hooks/list', { cwds: [repo] }, '/homes/work')
    expect(mocks.close).toHaveBeenCalled()
  })

  async function launchWithBuiltInStatusLine(...switches: boolean[]): Promise<void> {
    for (const on of switches) {
      vi.mocked(deps.builtInStatusLine).mockReturnValue(on)
      await sessions.launch({ kind: 'codex', cwd: repo })
    }
  }

  // CODEX§8
  it("with the built-in status line off, neither a Codex tab's app-server nor its TUI is handed Koloft's status line, so Codex shows the owner's own", async () => {
    const statusLine = (values: readonly string[]): string[] =>
      values.filter((v) => v.startsWith('tui.status_line='))
    await launchWithBuiltInStatusLine(false, true)

    const [off, on] = transports.map((t) => t.options.configOverrides!)
    const [offArgv, onArgv] = vi.mocked(deps.pty.create).mock.calls.map(([c]) => tuiArgv(c))
    expect(statusLine(off)).toEqual([])
    expect(statusLine(offArgv)).toEqual([])
    expect(statusLine(on)).toHaveLength(1)
    expect(statusLine(onArgv)).toEqual(statusLine(on))
    expect(onArgv[onArgv.indexOf(statusLine(on)[0]) - 1]).toBe('-c')
  })

  // CODEX§5
  it("the mark Koloft looks for to end a Codex app-server left by a crash is on every tab's app-server, with the built-in status line on or off", async () => {
    await launchWithBuiltInStatusLine(false, true)

    expect(mocks.crashLeftoverMarkers).toHaveLength(1)
    for (const { options } of transports)
      expect(options.configOverrides).toContain(mocks.crashLeftoverMarkers[0])
  })

  // CODEX§27 CODEX§15
  it("when Codex does not trust Koloft's reply-language hooks, Koloft writes one trust entry per hook into the config every account home links to and asks again; it asks no more while that config is unchanged", async () => {
    const shared = path.join(directory, '.codex', 'config.toml')
    const home = path.join(directory, 'homes', 'work')
    const [{ key: first }] = REPLY_LANGUAGE_LISTED
    fs.mkdirSync(path.dirname(shared), { recursive: true })
    fs.mkdirSync(home, { recursive: true })
    fs.writeFileSync(
      shared,
      `model = "gpt-5"\n\n[hooks.state."${first}"]\ntrusted_hash = "sha256:old"\n`
    )
    fs.symlinkSync(shared, path.join(home, 'config.toml'))
    vi.mocked(deps.pickHome).mockReturnValue({ account: 'work', home })
    const trustedOnDisk = (): boolean => fs.readFileSync(shared, 'utf8').includes(HOOK_HASH)
    mocks.request.mockImplementation(async (method: string) =>
      method === 'hooks/list'
        ? hookListing(trustedOnDisk() ? 'trusted' : 'modified')
        : { data: [], nextCursor: null }
    )

    await sessions.launch({ kind: 'codex', cwd: repo })
    expect(fs.lstatSync(path.join(home, 'config.toml')).isSymbolicLink()).toBe(true)
    const written = fs.readFileSync(shared, 'utf8')
    expect(written.startsWith('model = "gpt-5"\n')).toBe(true)
    expect(written.split(`[hooks.state."${first}"]\n`)).toHaveLength(2)
    for (const { key } of REPLY_LANGUAGE_LISTED)
      expect(written).toContain(`[hooks.state."${key}"]\ntrusted_hash = "${HOOK_HASH}"\n`)
    expect(transports).toHaveLength(1)

    const asks = (): number =>
      mocks.request.mock.calls.filter(([method]) => method === 'hooks/list').length
    const asked = asks()
    await sessions.launch({ kind: 'codex', cwd: repo })
    expect(asks()).toBe(asked)
  })

  // CODEX§17
  it("an Assist's folder gets an AGENTS.md that tells Codex to keep what the owner teaches it there, so it remembers after a restart or a resume; one already there is kept, and a plain tab's folder gets none", async () => {
    const memory = path.join(repo, 'AGENTS.md')
    await sessions.launch({ kind: 'codex', cwd: repo })
    expect(fs.existsSync(memory)).toBe(false)
    await sessions.launch({ kind: 'codex', cwd: repo, conductor: true, trustFolder: true })
    expect(fs.readFileSync(memory, 'utf8')).toMatch(/memory/)
    fs.writeFileSync(memory, 'Favourite fruit: lychee.\n')
    await sessions.launch({ kind: 'codex', cwd: repo, conductor: true, trustFolder: true })
    expect(fs.readFileSync(memory, 'utf8')).toBe('Favourite fruit: lychee.\n')
  })

  // ADR-0029 ADR-0048 CODEX§26
  it('the butler reaches the Workbench browser like any tab, and its Playwright tools run without asking as any tab’s do', async () => {
    const endpoint = 'ws://127.0.0.1:4100/cdp/' + 'c'.repeat(32)
    vi.mocked(deps.browserEndpoint).mockResolvedValue(endpoint)
    const answer = mocks.request.getMockImplementation()!
    mocks.request.mockImplementation(async (method: string, ...rest: unknown[]) =>
      method === 'config/read'
        ? { config: { mcp_servers: { playwright: { command: 'npx', args: ['@playwright/mcp'] } } } }
        : answer(method, ...rest)
    )
    await sessions.launch({ kind: 'codex', cwd: repo, conductor: true })
    expect(transports[0].options.sessionEnv?.KOLOFT_BROWSER_CDP).toBe(endpoint)
    expect(transports[0].options.configOverrides).toContain(
      'mcp_servers.playwright.default_tools_approval_mode="approve"'
    )
  })

  // ADR-0028 CODEX§11
  it('remembers whether Koloft launched a session with approvals and the sandbox bypassed, the mode its messages to Claude sessions claim, and a resume of that session bypasses them again through its app-server', async () => {
    const bypassed = await sessions.launch({ kind: 'codex', cwd: repo, permission: 'bypass' })
    const asking = await sessions.launch({ kind: 'codex', cwd: repo })
    expect(sessions.launchedBypassingChecks(bypassed.id)).toBe(true)
    expect(sessions.launchedBypassingChecks(asking.id)).toBe(false)

    bind(0)
    await sessions.stop(bypassed.id)
    const again = await sessions.resume({ sessionId: codexSessionKey(A), cwd: repo })
    expect(sessions.launchedBypassingChecks(again.id)).toBe(true)
    expect(tuiArgv(vi.mocked(deps.pty.create).mock.calls[2][0])).not.toContain('-a')
    expect(transports[2].options.configOverrides).toEqual(
      expect.arrayContaining(['approval_policy="never"', 'sandbox_mode="danger-full-access"'])
    )
  })

  // CODEX§11
  it('with skip permission prompts on, a new thread starts with approvals and the sandbox off, while a resume keeps the permission its thread started with, which Codex restores itself', async () => {
    let skip = false
    deps.skipPermissions = () => skip
    const asking = await sessions.launch({ kind: 'codex', cwd: repo })
    bind(0, A)
    await sessions.stop(asking.id)

    skip = true
    const skipping = await sessions.launch({ kind: 'codex', cwd: repo })
    expect(vi.mocked(deps.pty.create).mock.calls[1][0].argv!.slice(-4)).toEqual([
      '-a',
      'never',
      '-s',
      'danger-full-access'
    ])
    expect(sessions.launchedBypassingChecks(skipping.id)).toBe(true)
    bind(1, B)
    await sessions.stop(skipping.id)

    const stillAsking = await sessions.resume({ sessionId: codexSessionKey(A), cwd: repo })
    expect(sessions.launchedBypassingChecks(stillAsking.id)).toBe(false)
    expect(transports[2].options.configOverrides).not.toContain('approval_policy="never"')

    skip = false
    const stillSkipping = await sessions.resume({ sessionId: codexSessionKey(B), cwd: repo })
    expect(sessions.launchedBypassingChecks(stillSkipping.id)).toBe(true)
    expect(transports[3].options.configOverrides).toEqual(
      expect.arrayContaining(['approval_policy="never"', 'sandbox_mode="danger-full-access"'])
    )
  })

  // CODEX§11
  it('says which permission a resume of a saved conversation keeps: the one it was started with, also when /resume brought it into a tab that runs with another, while a new conversation made in that tab has the tab’s; of one with nothing saved it says nothing', async () => {
    const kept = (id: string): unknown => sessions.permissionAResumeKeeps(codexSessionKey(id))
    const NEW_IN_THE_ASKING_TAB = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    await sessions.launch({ kind: 'codex', cwd: repo, permission: 'bypass' })
    bind(0, A)
    await sessions.launch({ kind: 'codex', cwd: repo, permission: 'default' })
    bind(1, B)
    expect([kept(A), kept(B), kept(NEW_IN_THE_ASKING_TAB)]).toEqual([
      'bypass',
      'default',
      undefined
    ])

    bind(1, A, repo, 2, 'thread/resume')
    bind(0, B, repo, 2, 'thread/resume')
    expect([kept(A), kept(B)]).toEqual(['bypass', 'default'])
    bind(1, NEW_IN_THE_ASKING_TAB, repo, 3)
    expect(kept(NEW_IN_THE_ASKING_TAB)).toBe('default')
  })

  // CODEX§11
  it('still knows which permission the butler’s conversation keeps after its owner ended it with /quit, also in a tab brought back with no word that it is the butler, since the butler can be opened on it again', async () => {
    const quit = async (tabId: string, index: number): Promise<void> => {
      const { onFrame } = transports[index].options
      onFrame('client', { id: 2, method: 'thread/unsubscribe', params: { threadId: A } })
      onFrame('server', { id: 2, result: { status: 'unsubscribed' } })
      await sessions.stop(tabId, 0)
    }
    const { id } = await sessions.launch({
      kind: 'codex',
      cwd: repo,
      conductor: true,
      permission: 'bypass'
    })
    bind(0, A)
    await quit(id, 0)
    expect(sessions.permissionAResumeKeeps(codexSessionKey(A))).toBe('bypass')

    deps.assistOf = (_cwd, key) =>
      key === codexSessionKey(A) ? { role: 'You are the butler.' } : undefined
    const back = await sessions.resume({ sessionId: codexSessionKey(A), cwd: repo })
    bind(1, A, repo, 1, 'thread/resume')
    await quit(back.id, 1)
    expect(sessions.permissionAResumeKeeps(codexSessionKey(A))).toBe('bypass')
  })

  // CODEX§14
  it('a scheduled launch hands Codex its task as the first prompt with its model and thinking level, and reports the bind so the run stops counting as starting', async () => {
    const { id } = await sessions.launch({
      kind: 'codex',
      cwd: repo,
      scheduled: true,
      permission: 'bypass',
      model: 'gpt-5.5',
      effort: 'high',
      firstPrompt: '/daily-report now'
    })
    const argv = vi.mocked(deps.pty.create).mock.calls[0][0].argv!
    expect(argv.slice(-9)).toEqual([
      '-a',
      'never',
      '-s',
      'danger-full-access',
      '-m',
      'gpt-5.5',
      '-c',
      'model_reasoning_effort="high"',
      '/daily-report now'
    ])
    const bound = { type: 'bound', key: codexSessionKey(A) }
    expect(deps.events).not.toHaveBeenCalledWith(id, bound)
    bind()
    expect(deps.events).toHaveBeenCalledWith(id, bound)
  })

  it('the app-server kept for history questions holds the quit until it is closed, also with no Codex tab open', async () => {
    expect(sessions.hasProcesses()).toBe(false)
    await sessions.historyRows(repo)
    expect(sessions.hasProcesses()).toBe(true)
    await sessions.stopAll()
    expect(mocks.close).toHaveBeenCalledOnce()
    expect(sessions.hasProcesses()).toBe(false)
  })

  // CODEX§15
  it("a remote tab's sign-in renewal asks an app-server that reads the account's sign-in afresh, not the one kept for its side questions", async () => {
    const home = path.join(directory, 'work-home')
    fs.mkdirSync(home)
    const signIn = (token: string) =>
      fs.writeFileSync(
        path.join(home, 'auth.json'),
        JSON.stringify({ tokens: { access_token: token, account_id: 'acct' } })
      )
    signIn('old')
    mocks.request.mockImplementation(async (method, params) => {
      if (method === 'account/read' && params.refreshToken) signIn('new')
      return { account: {} }
    })
    await sessions.readAccount(home)
    const login = (
      sessions as unknown as { machineLogin(home: string): MachineLogin }
    ).machineLogin(home)
    await expect(login.refreshed('old')).resolves.toMatchObject({ accessToken: 'new' })
    expect(mocks.rpcHomes).toEqual([home, home])
    expect(mocks.close).toHaveBeenCalledOnce()
  })

  it('cancels launches waiting on availability when shutdown starts and performs no refresh', async () => {
    const gate = deferred<{ id: 'codex'; available: boolean }>()
    vi.mocked(sessions['program'].availability).mockReturnValueOnce(gate.promise)
    const launch = sessions.launch({ kind: 'codex', cwd: repo })
    expect(sessions.hasProcesses()).toBe(true)
    const rejected = expect(launch).rejects.toThrow('shutting down')
    const shutdown = sessions.stopAll()
    gate.resolve({ id: 'codex', available: true })
    await rejected
    await shutdown
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.request).not.toHaveBeenCalled()
  })

  it('stops an already-created transport if shutdown happens before PTY creation', async () => {
    const gate = deferred<{
      url: string
      relayDir: string
      kept: () => undefined
      stop: () => Promise<void>
    }>()
    const stop = vi.fn(async () => {})
    const created = deferred<void>()
    mocks.create.mockImplementationOnce(() => {
      created.resolve()
      return gate.promise
    })
    const launch = sessions.launch({ kind: 'codex', cwd: repo })
    await created.promise
    const rejected = expect(launch).rejects.toThrow('shutting down')
    const shutdown = sessions.stopAll()
    gate.resolve({ url: 'unix:///test/rpc.sock', relayDir: '/test', kept: () => undefined, stop })
    await rejected
    await shutdown
    expect(stop).toHaveBeenCalledOnce()
    expect(deps.pty.create).not.toHaveBeenCalled()
  })

  it('probes the Codex CLI once and keeps the answer', async () => {
    const fresh = new CodexSessions(path.join(directory, 'probe.json'), deps)
    expect(await fresh.availability()).toMatchObject({
      available: true,
      version: MIN_CODEX_VERSION,
      verified: true
    })
    await fresh.availability()
    expect(mocks.runtime).toHaveBeenCalledTimes(1)
    expect(await fresh.availability({ force: true })).toMatchObject({ available: true })
    expect(mocks.runtime).toHaveBeenCalledTimes(2)
  })

  it('waits a minute before probing again after Codex was not found', async () => {
    vi.useFakeTimers()
    const fresh = new CodexSessions(path.join(directory, 'probe.json'), deps)
    mocks.runtime.mockRejectedValue(new Error('Codex is not installed'))
    expect(await fresh.availability()).toMatchObject({
      available: false,
      reason: 'Codex is not installed'
    })
    vi.advanceTimersByTime(59_000)
    await fresh.availability()
    expect(mocks.runtime).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(2_000)
    await fresh.availability()
    expect(mocks.runtime).toHaveBeenCalledTimes(2)
  })

  it('gives up on a run that never finishes stopping so the app can quit', async () => {
    const launched = await sessions.launch({ kind: 'codex', cwd: repo })
    bind()
    const gate = deferred<void>()
    transports[0].stop.mockReturnValueOnce(gate.promise)
    vi.useFakeTimers()
    let quit = false
    const shutdown = sessions.stopAll(A_QUIT_ENDS_EVERYTHING, 5000).then(() => (quit = true))
    await vi.advanceTimersByTimeAsync(4_900)
    expect(quit).toBe(false)
    await vi.advanceTimersByTimeAsync(200)
    await shutdown
    expect(quit).toBe(true)
    expect(sessions.hasTab(launched.id)).toBe(true)
    vi.useRealTimers()
    gate.resolve()
  })

  it('rejects a Claude or an Antigravity identity at the Codex resume boundary', async () => {
    await expect(sessions.resume({ sessionId: A, cwd: repo })).rejects.toThrow(
      'A Codex session is required'
    )
    await expect(sessions.resume({ sessionId: `agy:local:${A}`, cwd: repo })).rejects.toThrow(
      'A Codex session is required'
    )
    expect(mocks.create).not.toHaveBeenCalled()
  })
})

// ADR-0026 CODEX§11
describe.each([
  { where: 'on this Mac', machine: undefined },
  { where: 'on a remote machine', machine: 'box' }
])('Codex’s trust in a folder of the sidebar, $where', ({ machine }) => {
  const THE_PERSONS_OWN = 'model = "gpt-5"\n\n[features]\napps = false\n'
  const at = (p: string): string => keyedOn(machine, p)!
  let codexHome: string
  let config: string
  let own: string
  let worktree: string
  let codexReadsItsConfig: boolean
  let itsOwnSettings: Record<string, unknown> | undefined
  let beforeTheConfigIsRead: StandInSetup['sh']

  const tables = (): [string, string][] =>
    [
      ...fs
        .readFileSync(config, 'utf8')
        .matchAll(/^\[projects\.(["'])(.+)\1\]\ntrust_level = "(.+)"$/gm)
    ].map(([, , dir, level]) => [dir, level])
  const thePersonAnswered = (dir: string, level: string): void =>
    fs.appendFileSync(config, `\n[projects.'${dir}']\ntrust_level = "${level}"\n`)

  const whatCodexReads = (cwd: string): Record<string, unknown> => {
    const answers = tables().map(([dir, level]) => [dir, { trust_level: level }])
    const user = {
      model: 'gpt-5',
      ...(answers.length > 0 && { projects: Object.fromEntries(answers) })
    }
    const layers = [{ name: { type: 'user', file: config }, config: user }]
    if (!itsOwnSettings || cwd !== repo) return { config: user, layers }
    const trusted = tables().some(([dir, level]) => dir === repo && level === 'trusted')
    const project = {
      name: { type: 'project', dotCodexFolder: path.join(repo, '.codex') },
      config: itsOwnSettings,
      ...(!trusted && { disabledReason: `To load it, add ${repo} as a trusted project` })
    }
    return { config: { ...user, ...(trusted && itsOwnSettings) }, layers: [project, ...layers] }
  }

  const start = async (cwd: string, opts: object = {}): Promise<void> => {
    await sessions.launch({ kind: 'codex', cwd: at(cwd), ...opts })
    if (machine) theTabsScriptWritesItsTrustInto(codexHome)
  }

  beforeEach(async () => {
    codexHome = machine
      ? path.join(homeOnTheMachine(), '.koloft', 'codex-home')
      : path.join(directory, '.codex')
    config = path.join(codexHome, 'config.toml')
    own = path.join(machine ? path.join(repo, '.claude', 'worktrees') : directory, 'own-checkout')
    worktree = path.join(repo, '.claude', 'worktrees', 'w1')
    for (const dir of [codexHome, own, worktree]) fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(config, THE_PERSONS_OWN)
    codexReadsItsConfig = true
    itsOwnSettings = undefined
    mocks.request.mockImplementation(async (method: string, params: { cwd: string }) => {
      if (method === 'fs/readDirectory')
        throw codexRefuses('No such file or directory (os error 2)')
      if (method !== 'config/read') return historyOrTrustedHooks(method)
      if (!codexReadsItsConfig) throw codexRefuses('config.toml:3: expected a value')
      return whatCodexReads(params.cwd)
    })
    deps.pickHome = () => ({ account: 'work', home: codexHome })
    deps.pinnedWorkspaces = () => [at(repo)]
    deps.projectInfo = (p) =>
      p === at(other)
        ? { root: p, treeRoot: p }
        : p.startsWith(at(own))
          ? { root: at(repo), treeRoot: at(own), worktreeName: 'own-checkout' }
          : { root: at(repo), treeRoot: p }
    const resource: WorktreeResource = {
      id: randomUUID(),
      originalCwd: at(repo),
      worktreePath: at(worktree),
      worktreeName: 'w1',
      worktreeBranch: 'worktree-w1',
      originalHeadCommit: 'a'.repeat(40),
      state: 'ready',
      managed: true
    }
    vi.spyOn(sessions.worktrees, 'create').mockResolvedValue(resource)
    vi.spyOn(sessions.worktrees, 'adopt').mockImplementation(async (_, worktreePath) => ({
      ...resource,
      worktreePath,
      worktreeName: 'own-checkout',
      worktreeBranch: 'mine',
      managed: false
    }))
    const { trustCodexFolder: reallyTrust } = await vi.importActual<
      typeof import('../../../../src/agents/codex/main/codexTrust')
    >('../../../../src/agents/codex/main/codexTrust')
    vi.mocked(trustCodexFolder).mockImplementation(reallyTrust)
    if (!machine) return
    vi.mocked(sessions['program'].availability).mockRestore()
    deps.remoteDirExists = async () => true
    beforeTheConfigIsRead = (script, [, dir]) =>
      script === CODEX_THERE_BEFORE_THE_OWNERS_CONFIG_IS_READ
        ? { code: 0, stdout: `${fs.realpathSync(dir)}\n\n` }
        : { code: 0 }
    deps.machine = fakeMachine({
      sh: (script, args) => beforeTheConfigIsRead!(script, args),
      run: (cmd) => {
        const asked = [repo, own, worktree, other].find((dir) => cmd === realDirAndConfigCmd(dir))
        return { code: 0, stdout: asked && `${asked}\n${fs.readFileSync(config, 'utf8')}` }
      }
    })
  })

  afterEach(() => void vi.mocked(trustCodexFolder).mockReset())

  it.each([
    { session: 'a session in the folder', cwd: () => repo, runsIn: () => repo },
    {
      session: 'a session in a worktree the person made with git',
      cwd: () => own,
      runsIn: () => own
    },
    {
      session: 'a scheduled run in its new worktree',
      cwd: () => repo,
      opts: { worktree: 'w1', scheduled: true },
      runsIn: () => worktree
    }
  ])(
    'nobody answered: $session starts with the folder it runs in, and that one alone, trusted, and everything else in config.toml stays as it was',
    async ({ cwd, opts, runsIn }) => {
      await start(cwd(), opts)
      expect(tables()).toEqual([[runsIn(), 'trusted']])
      expect(fs.readFileSync(config, 'utf8').startsWith(THE_PERSONS_OWN)).toBe(true)
    }
  )

  it.each([
    {
      answer: 'untrusted for a folder above it',
      where: () => directory,
      level: 'untrusted',
      session: 'the folder',
      cwd: () => repo
    },
    {
      answer: 'untrusted for it',
      where: () => repo,
      level: 'untrusted',
      session: 'a git worktree of it',
      cwd: () => own
    },
    {
      answer: 'trusted for it, its path in single quotes',
      where: () => repo,
      level: 'trusted',
      session: 'the folder',
      cwd: () => repo
    }
  ])(
    'the person wrote $answer: a session in $session writes nothing',
    async ({ where, level, cwd }) => {
      thePersonAnswered(where(), level)
      await start(cwd())
      expect(tables()).toEqual([[where(), level]])
    }
  )

  it('a session in a folder below the root of a git worktree writes nothing, so Codex asks there', async () => {
    const below = path.join(own, 'packages')
    fs.mkdirSync(below)
    await start(below)
    expect(tables()).toEqual([])
  })

  // ADR-0069
  it('a project held back because the owner said no to its own .codex settings is not trusted, as every other Codex would then load them', async () => {
    itsOwnSettings = { sandbox_mode: 'danger-full-access' }
    deps.projectSettings = { agreedTo: () => 'no', ask: () => {} }
    await start(repo)
    expect(tables()).toEqual([])
  })

  it.each([
    {
      project: 'with a .codex folder Codex does not load yet is not trusted, so Codex asks',
      settings: { sandbox_mode: 'danger-full-access' },
      trusted: () => []
    },
    { project: 'without one is trusted', settings: undefined, trusted: () => [repo] }
  ])(
    'with “Skip permission prompts” on, where nobody is asked about a project’s own settings, a sidebar project $project',
    async ({ settings, trusted }) => {
      itsOwnSettings = settings
      await start(repo, { permission: 'bypass' })
      expect(tables()).toEqual(trusted().map((dir) => [dir, 'trusted']))
    }
  )

  it('nothing is written when Codex cannot read its config there', async () => {
    codexReadsItsConfig = false
    await start(repo)
    expect(fs.readFileSync(config, 'utf8')).not.toContain('[projects')
  })

  // CODEX§16
  describe.runIf(machine)('told by the real script there', () => {
    beforeEach(() => {
      beforeTheConfigIsRead = runsTheRealScriptBeforeTheConfigIsRead
      codexReadsItsConfig = false
      const codexIsThere = path.join(homeOnTheMachine(), '.local', 'bin', 'codex')
      fs.mkdirSync(path.dirname(codexIsThere), { recursive: true })
      fs.writeFileSync(codexIsThere, '#!/bin/sh\n', { mode: 0o755 })
    })

    it('on a machine with no Codex config anywhere, where Codex cannot say who answered before the tab installs it, the first session starts with its folder trusted', async () => {
      fs.rmSync(config)
      await start(repo)
      expect(tables()).toEqual([[repo, 'trusted']])
    })

    it('on a machine whose only Codex config is the one in Koloft’s own Codex home, and Codex cannot read it, nothing is written', async () => {
      await start(repo)
      expect(tables()).toEqual([])
    })
  })

  it.runIf(machine)(
    'another repository cloned below the folder is not trusted by a session in it, nor is the folder',
    async () => {
      const clone = path.join(repo, 'vendor-clone')
      fs.mkdirSync(clone)
      await start(clone)
      expect(tables()).toEqual([])
    }
  )

  it.runIf(machine)(
    'the folder was added to the sidebar through a link and the person set the folder it leads to to untrusted: a session in a git worktree of it leaves that answer alone and trusts nothing',
    async () => {
      const link = path.join(directory, 'link')
      fs.symlinkSync(repo, link)
      deps.pinnedWorkspaces = () => [at(link)]
      deps.projectInfo = (p) => ({ root: at(link), treeRoot: p, worktreeName: 'own-checkout' })
      thePersonAnswered(repo, 'untrusted')
      await start(own.replace(repo, link))
      expect(tables()).toEqual([[repo, 'untrusted']])
    }
  )
})

// ADR-0039 CODEX§16
describe('a remote Codex tab closed while its ssh link is down', () => {
  const MACHINE = 'box'
  const LINK_DOWN = { code: 255, stderr: 'ssh: connect to host box port 22: Connection refused' }
  const TITLE = 'A session'
  const STILL_RUNNING_THERE = `Could not stop “${TITLE}” on ${MACHINE}: ssh: connect to host box port 22: Connection refused. It is still running there.`
  const key = codexSessionKey(A, MACHINE)
  let linkUp: boolean
  let tabsStarted: string[]
  let serversStopped: string[]
  let happened: string[]
  let remoteRepo: string

  const stoppedTab = (cmd: string): string | undefined =>
    tabsStarted.find((tabId) => cmd === stopCodexServerCmd('test', tabId))

  async function closeTab(index: number): Promise<void> {
    const upstream = transports[index].options.upstream!(
      () => {},
      () => {},
      () => {}
    )
    transports[index].stop.mockImplementation(() => upstream.stop())
    await sessions.stop(tabsStarted[index])
  }

  const tellings = (): unknown[] => vi.mocked(deps.error).mock.calls.map(([said]) => said)

  beforeEach(async () => {
    vi.mocked(sessions['program'].availability).mockRestore()
    await sessions.availability()
    linkUp = true
    tabsStarted = []
    serversStopped = []
    happened = []
    remoteRepo = keyedOn(MACHINE, repo)!
    deps.remoteDirExists = async () => true
    deps.pinnedWorkspaces = () => [remoteRepo]
    deps.projectInfo = (p) => ({ root: p === remoteRepo ? remoteRepo : repo, treeRoot: p })
    deps.machine = fakeMachine({
      tabFiles: (tabId) => ({ dir: path.join(directory, 'tabs', tabId), pushedLine: () => '' }),
      run: (cmd) => {
        const tabId = stoppedTab(cmd)
        if (!tabId) return { code: 0 }
        if (!linkUp) return LINK_DOWN
        serversStopped.push(tabId)
        happened.push(`stopped ${tabId}`)
        return { code: 0 }
      }
    })
    let reserved = 0
    vi.mocked(deps.pty.nextId).mockImplementation(() => `pty-there-${++reserved}`)
    vi.mocked(deps.pty.create).mockImplementation((options) => {
      const id = options.id!
      tabsStarted.push(id)
      happened.push(`started ${id}`)
      return { id } as ReturnType<CodexSessionDeps['pty']['create']>
    })
    sessions.store.upsertMember({
      id: A,
      key,
      workspacePath: remoteRepo,
      cwd: remoteRepo,
      title: TITLE,
      createdAt: 1,
      updatedAt: 1
    })
    await sessions.refreshHistory()
  })

  async function aTabLeftItsServerRunning(): Promise<string> {
    await sessions.launch({ kind: 'codex', cwd: remoteRepo, resumeSessionId: key })
    const [tabId] = tabsStarted
    bind(0, A, repo, 1, 'thread/resume')
    linkUp = false
    await closeTab(0)
    return tabId
  }

  it('says the session is still running on the machine, and its row reads running with no tab until a Force Close there ends its server', async () => {
    const tabId = await aTabLeftItsServerRunning()

    expect(tellings()).toContain(STILL_RUNNING_THERE)
    expect(sessions.sessionsRunningOnTheMachine(remoteRepo)).toEqual([key])
    expect(sessions.goneFromTheMachine(MACHINE, key)).toBe(false)

    linkUp = true
    await expect(sessions.endOnTheMachine(MACHINE, key)).resolves.toBe(false)
    expect(serversStopped).toEqual([tabId])
    expect(sessions.sessionsRunningOnTheMachine(remoteRepo)).toEqual([])
    expect(sessions.goneFromTheMachine(MACHINE, key)).toBe(true)
  })

  it('a Force Close while the link is still down says why it could not stop the server, and the row keeps reading running', async () => {
    await aTabLeftItsServerRunning()
    vi.mocked(deps.error).mockClear()

    await expect(sessions.endOnTheMachine(MACHINE, key)).resolves.toBe(true)
    expect(tellings()).toEqual([STILL_RUNNING_THERE])
    expect(serversStopped).toEqual([])
    expect(sessions.sessionsRunningOnTheMachine(remoteRepo)).toEqual([key])
    expect(sessions.goneFromTheMachine(MACHINE, key)).toBe(false)
  })

  it('resuming that session stops its left server on the machine before the new tab starts there', async () => {
    const leftTab = await aTabLeftItsServerRunning()
    linkUp = true

    await sessions.launch({ kind: 'codex', cwd: remoteRepo, resumeSessionId: key })

    expect(tabsStarted).toHaveLength(2)
    expect(happened).toEqual([
      `started ${leftTab}`,
      `stopped ${leftTab}`,
      `started ${tabsStarted[1]}`
    ])
    expect(sessions.sessionsRunningOnTheMachine(remoteRepo)).toEqual([])
  })

  // ADR-0039
  it('resuming another session on that machine stops its left server too, and its row stops reading running there', async () => {
    const anotherSession = codexSessionKey(B, MACHINE)
    sessions.store.upsertMember({
      id: B,
      key: anotherSession,
      workspacePath: remoteRepo,
      cwd: remoteRepo,
      title: 'Another session',
      createdAt: 1,
      updatedAt: 1
    })
    await sessions.refreshHistory()
    const leftTab = await aTabLeftItsServerRunning()
    linkUp = true
    const rowsReadAgain = vi.fn()
    deps.rereadRows = rowsReadAgain

    await sessions.launch({ kind: 'codex', cwd: remoteRepo, resumeSessionId: anotherSession })

    expect(serversStopped).toEqual([leftTab])
    expect(sessions.sessionsRunningOnTheMachine(remoteRepo)).toEqual([])
    expect(sessions.goneFromTheMachine(MACHINE, key)).toBe(true)
    expect(rowsReadAgain).toHaveBeenCalled()
  })

  // ADR-0039
  it('“Stop all & quit” stops its left server too, once the link is back, though that one does not count as left running with no tab, as the owner closed it', async () => {
    const leftTab = await aTabLeftItsServerRunning()
    expect(sessions.leftSomeRunningWithNoTab()).toBe(false)
    linkUp = true
    await sessions.stopAll()
    expect(serversStopped).toEqual([leftTab])
  })

  it('resuming that session while the link is still down starts nothing and says the server is still running there', async () => {
    await aTabLeftItsServerRunning()
    const transportsBefore = transports.length

    await expect(
      sessions.launch({ kind: 'codex', cwd: remoteRepo, resumeSessionId: key })
    ).rejects.toThrow(STILL_RUNNING_THERE)

    expect(tabsStarted).toHaveLength(1)
    expect(transports).toHaveLength(transportsBefore)
    expect(sessions.sessionsRunningOnTheMachine(remoteRepo)).toEqual([key])
  })

  it('a tab closed before its resume bound leaves its row running with no tab the same way', async () => {
    await sessions.launch({ kind: 'codex', cwd: remoteRepo, resumeSessionId: key })
    linkUp = false

    await closeTab(0)

    expect(sessions.sessionsRunningOnTheMachine(remoteRepo)).toEqual([key])
    expect(sessions.goneFromTheMachine(MACHINE, key)).toBe(false)
  })

  it('a tab closed while the link is up leaves no running row', async () => {
    const launched = await sessions.launch({ kind: 'codex', cwd: remoteRepo, resumeSessionId: key })
    bind(0, A, repo, 1, 'thread/resume')

    await closeTab(0)

    expect(serversStopped).toEqual([launched.id])
    expect(sessions.sessionsRunningOnTheMachine(remoteRepo)).toEqual([])
    expect(sessions.goneFromTheMachine(MACHINE, key)).toBe(true)
  })
})

// CODEX§21
describe('a Codex conversation the tab moved away from with /new', () => {
  const ENTER = '\r'
  const EMPTY_THE_BOX = '\x05\x15'
  const RESUME_IT = `/resume ${A}`
  const CHILD = '33333333-3333-4333-8333-333333333333'
  const REFUSAL = "■ '/resume' is disabled while a task is in progress."
  let typed: string[]
  let box: string
  let aboveTheBox: string[]
  let belowTheBox: string[]
  let whenTyped: (key: string) => unknown

  const server = (method: string, params: Record<string, unknown>, id?: number): void =>
    transports[0].options.onFrame('server', {
      method,
      ...(id !== undefined && { id }),
      params: { threadId: A, ...params }
    })
  const turnStarts = (threadId = A): void =>
    server('turn/started', { threadId, turn: { id: `turn of ${threadId}` } })
  const backend = () => storedBackend(sessions, ON_DISK, {} as never, () => false)
  const resumeIt = (machine?: string) =>
    backend().resume({ sessionId: codexSessionKey(A, machine), cwd: repo, mode: 'direct' })
  const codexTakesTheCommand = (): void => {
    whenTyped = (key) => {
      if (key !== ENTER) return
      box = ''
      bind(0, A, repo, 9, 'thread/resume')
    }
  }
  const unseenEvents = (): unknown[] =>
    vi.mocked(deps.events).mock.calls.flatMap(([, e]) => (e.type === 'unseen-turn' ? [e] : []))

  async function aTabOn(machine?: string): Promise<string> {
    const cwd = machine ? keyedOn(machine, repo)! : repo
    if (machine) {
      vi.mocked(sessions['program'].availability).mockRestore()
      await sessions.availability()
      deps.machine = fakeMachine()
      deps.remoteDirExists = async () => true
      deps.projectInfo = (p) => ({ root: cwd, treeRoot: p })
    }
    const { id } = await sessions.launch({ kind: 'codex', cwd })
    bind()
    return id
  }

  beforeEach(() => {
    typed = []
    box = ''
    aboveTheBox = []
    belowTheBox = []
    whenTyped = () => {}
    const type: CodexSessionDeps['pty']['type'] = async (_tab, keys, stillWanted = () => true) => {
      for (const key of keys) {
        if (!stillWanted()) return false
        typed.push(key)
        if (key === EMPTY_THE_BOX) box = ''
        else if (key !== ENTER) box += key
        whenTyped(key)
      }
      return true
    }
    Object.assign(deps.pty, { type })
    deps.screenLines = async () => [
      ...aboveTheBox,
      `› ${box || 'Ask Codex to do anything'}`,
      ...belowTheBox
    ]
  })

  it.each([
    ['this Mac', undefined],
    ['another machine', 'box']
  ])(
    'keeps its row, working or asking, for as long as its turn runs there on %s: the row cannot be removed and the tab counts as at work; once the turn ends both are over',
    async (_where, machine) => {
      const key = codexSessionKey(A, machine)
      const tabId = await aTabOn(machine)
      turnStarts()
      bind(0, B, repo, 2)
      const unseen = (): unknown => sessions.list()[0].unseen
      expect(sessions.list()[0].sessionId).toBe(codexSessionKey(B, machine))
      expect(unseen()).toEqual([{ sessionId: key, title: 'A session', status: 'working' }])
      server('item/commandExecution/requestApproval', { command: 'npm test' }, 7)
      expect(unseen()).toEqual([expect.objectContaining({ sessionId: key, status: 'approval' })])
      expect(unseenEvents().at(-1)).toMatchObject({ key, asked: 'Wants to run: npm test' })
      expect(sessions.archive(key)).toBe(false)
      expect(sessions.members().has(key)).toBe(true)
      expect(await backend().workStillRunning(tabId)).toBe(true)

      server('turn/completed', { turn: { id: `turn of ${A}`, status: 'completed' } })
      expect(unseen()).toBeUndefined()
      expect(await backend().workStillRunning(tabId)).toBe(false)
      expect(sessions.archive(key)).toBe(true)
    }
  )

  it.each([
    ['this Mac', undefined],
    ['another machine', 'box']
  ])(
    'comes back in the tab that holds it on %s when resumed, by its /resume command and Enter alone, and the conversation it takes the screen from is then the one left working',
    async (_where, machine) => {
      const tabId = await aTabOn(machine)
      turnStarts()
      bind(0, B, repo, 2)
      turnStarts(B)
      codexTakesTheCommand()
      expect(await resumeIt(machine)).toMatchObject({ ok: true, id: tabId })
      expect(typed).toEqual([RESUME_IT, ENTER])
      expect(deps.pty.create).toHaveBeenCalledTimes(1)
      expect(sessions.list()).toEqual([
        expect.objectContaining({
          sessionId: codexSessionKey(A, machine),
          unseen: [expect.objectContaining({ sessionId: codexSessionKey(B, machine) })]
        })
      ])
    }
  )

  const helperStarts = (): void =>
    server('item/started', {
      item: { type: 'subAgentActivity', id: 'call', kind: 'started', agentThreadId: CHILD }
    })
  const aTurnRuns = (command: string, owner = A): void => {
    const item = { type: 'commandExecution', id: command, command, processId: `p-${command}` }
    turnStarts(owner)
    server('item/started', { threadId: owner, item: { ...item, status: 'inProgress' } })
  }
  const turnEnds = (threadId = A): void =>
    server('turn/completed', {
      threadId,
      turn: { id: `turn of ${threadId}`, status: 'completed' }
    })
  const leavesRunning = (command: string, owner = A): void => {
    if (owner !== A) helperStarts()
    aTurnRuns(command, owner)
    turnEnds(owner)
  }
  const theConnectionBreaksAndComesBack = async (): Promise<void> => {
    transports[0].options.onDisconnect?.()
    bind(0, B, repo, 3, 'thread/resume')
    await everyMockHasAnswered()
  }
  const showsAndFollowsItUntilItEnds = (command: string, owner: string): void => {
    const [tab] = transports
    expect(onTheRow()).toEqual([[command, true]])
    expect(threadsKoloft('follows', tab)).toContain(owner)
    server('item/completed', {
      threadId: owner,
      item: { type: 'commandExecution', id: command, status: 'completed' }
    })
    expect(onTheRow()).toBeUndefined()
    expect(threadsKoloft('lets go of', tab)).toContain(owner)
  }
  const screenLetsGoOf = (threadId: string): void => {
    const { onFrame } = transports[0].options
    const id = `let go of ${threadId}`
    onFrame('client', { id, method: 'thread/unsubscribe', params: { threadId } })
    onFrame('server', { id, result: { status: 'unsubscribed' } })
  }
  const onTheRow = (): unknown =>
    sessions.list()[0].background?.map(({ label, stoppable }) => [label, stoppable])

  // CODEX§4
  it.each([
    ['this Mac', undefined],
    ['another machine', 'box']
  ])(
    'leaves its background command on the row on %s: Koloft joins that thread without its turns so Codex keeps it, the Stop there ends the command, and Koloft then lets the thread go',
    async (_where, machine) => {
      const tabId = await aTabOn(machine)
      const [tab] = transports
      theServerHolds(tab, { [A]: { runs: ['npm run dev'] }, [B]: {} })
      leavesRunning('npm run dev')
      bind(0, B, repo, 2)
      screenLetsGoOf(A)
      expect(tab.request).toHaveBeenCalledWith('thread/resume', { threadId: A, excludeTurns: true })
      await everyMockHasAnswered()
      expect(onTheRow()).toEqual([['npm run dev', true]])
      expect(threadsKoloft('lets go of', tab)).toEqual([])

      tab.request.mockResolvedValueOnce({ terminated: true })
      expect(await sessions.stopBackground(tabId, sessions.list()[0].background![0].id)).toBeNull()
      expect(tab.request).toHaveBeenCalledWith(
        'thread/backgroundTerminals/terminate',
        { threadId: A, processId: 'p-npm run dev' },
        expect.any(Number)
      )
      server('item/completed', {
        item: { type: 'commandExecution', id: 'npm run dev', status: 'failed', exitCode: -1 }
      })
      expect(onTheRow()).toBeUndefined()
      expect(threadsKoloft('lets go of', tab)).toEqual([A])
    }
  )

  // CODEX§4
  it('drops from the row a background command that ended after the screen let its thread go and before Koloft joined it, and lets the thread go again', async () => {
    await aTabOn()
    const [tab] = transports
    theServerHolds(tab, { [A]: { runs: [] }, [B]: {} })
    leavesRunning('npm test')
    bind(0, B, repo, 2)
    expect(onTheRow()).toEqual([['npm test', true]])
    screenLetsGoOf(A)
    await everyMockHasAnswered()
    expect(onTheRow()).toBeUndefined()
    expect(threadsKoloft('lets go of', tab)).toEqual([A])
  })

  // CODEX§4 CODEX§34
  it.each([
    ['it left idle, still runs', A, { [A]: { runs: ['npm run dev'] } }, true],
    [
      'a helper of it left, still runs',
      CHILD,
      { [A]: {}, [CHILD]: { helperOf: A, runs: ['npm run dev'] } },
      true
    ],
    ['it left idle, ended in the gap', A, { [A]: {} }, false],
    [
      'it left in the middle of a later turn, ended in the gap',
      A,
      { [A]: { status: 'active' } },
      false
    ],
    ['it left idle, went with its closed thread in the gap', A, {}, false],
    ['a helper of it left, ended in the gap', CHILD, { [A]: {}, [CHILD]: { helperOf: A } }, false],
    [
      'a helper of it left, went with the closed thread of that helper alone',
      CHILD,
      { [A]: {} },
      false
    ],
    [
      'a helper of it left, still runs though the thread of the conversation itself is closed',
      CHILD,
      { [CHILD]: { helperOf: A, runs: ['npm run dev'] } },
      true
    ]
  ] as [string, string, Record<string, ThreadHeld>, boolean][])(
    'once the screen is back after its connection broke, a background command %s: one that runs stays on the row with its thread followed on the new connection too, one that is over leaves the row',
    async (_what, owner, held, runs) => {
      await aTabOn()
      const [tab] = transports
      theServerHolds(tab, { [A]: {}, [CHILD]: { helperOf: A }, [owner]: { runs: ['npm run dev'] } })
      leavesRunning('npm run dev', owner)
      const leftInATurn = held[A]?.status === 'active'
      if (leftInATurn) turnStarts()
      bind(0, B, repo, 2)
      if (!leftInATurn) [A, CHILD].forEach(screenLetsGoOf)
      await everyMockHasAnswered()
      expect(onTheRow()).toEqual([['npm run dev', true]])

      tab.request.mockClear()
      theServerHolds(tab, { ...held, [B]: {} })
      await theConnectionBreaksAndComesBack()
      if (runs) showsAndFollowsItUntilItEnds('npm run dev', owner)
      else expect(onTheRow()).toBeUndefined()
    }
  )

  // CODEX§4 CODEX§34
  it.each([
    [
      'its turn started, and that turn ended in the gap, is on the row and its thread followed',
      A,
      () => aTurnRuns('npm run dev'),
      { [A]: { runs: ['npm run dev'] } },
      true
    ],
    [
      'its turn started, and that ended in the gap while the turn went on, never joins the row, not once the turn ends either',
      A,
      () => aTurnRuns('npm run dev'),
      { [A]: { status: 'active' } },
      false
    ],
    [
      'a helper of it started in the gap is on the row and its thread followed',
      CHILD,
      helperStarts,
      { [A]: {}, [CHILD]: { helperOf: A, runs: ['npm run dev'] } },
      true
    ]
  ] as [string, string, () => void, Record<string, ThreadHeld>, boolean][])(
    'once the screen is back after its connection broke, a command not on the row before that %s',
    async (_what, owner, beforeTheBreak, held, runs) => {
      await aTabOn()
      const [tab] = transports
      beforeTheBreak()
      bind(0, B, repo, 2)
      await everyMockHasAnswered()
      expect(onTheRow()).toBeUndefined()

      theServerHolds(tab, { ...held, [B]: {} })
      await theConnectionBreaksAndComesBack()
      if (held[A].status === 'active') turnEnds()
      if (runs) showsAndFollowsItUntilItEnds('npm run dev', owner)
      else expect(onTheRow()).toBeUndefined()
    }
  )

  // CODEX§4 CODEX§34
  it('once the screen is back after its connection broke, a command of a conversation still in its turn that ends before Koloft has joined that thread, so Codex never tells its end, leaves the row', async () => {
    await aTabOn()
    const [tab] = transports
    leavesRunning('npm test')
    turnStarts()
    bind(0, B, repo, 2)
    expect(onTheRow()).toEqual([['npm test', true]])

    theServerHolds(tab, {
      [A]: { status: 'active', runs: ['npm test'], runsOnceJoined: [] },
      [B]: {}
    })
    await theConnectionBreaksAndComesBack()
    expect(threadsKoloft('follows', tab)).toEqual([A])
    expect(onTheRow()).toBeUndefined()
  })

  // CODEX§4
  it.each([
    ['keeps its row while a sub-agent of it still works, so what that asks later has a row', true],
    ['loses its row when its sub-agent is done too', false]
  ])('whose own turn is over %s', async (_what, helperWorks) => {
    await aTabOn()
    turnStarts()
    server('item/completed', {
      item: {
        type: 'collabAgentToolCall',
        id: 'spawn',
        tool: 'spawnAgent',
        status: 'completed',
        senderThreadId: A,
        receiverThreadIds: [CHILD],
        agentsStates: { [CHILD]: { status: helperWorks ? 'running' : 'completed' } }
      }
    })
    server('turn/completed', { turn: { id: `turn of ${A}`, status: 'completed' } })
    bind(0, B, repo, 2)
    expect(sessions.members().has(codexSessionKey(A))).toBe(helperWorks)
    if (!helperWorks) return
    server('item/commandExecution/requestApproval', { threadId: CHILD, command: 'ls' }, 7)
    expect(sessions.list()[0].unseen).toEqual([
      expect.objectContaining({ sessionId: codexSessionKey(A), status: 'approval' })
    ])
  })

  it('keeps its git worktree taken while it works there, also when the tab shows a conversation of another folder, and yet its own resume plan goes straight back, with no question about who works there', async () => {
    const worktree = path.join(repo, '.claude', 'worktrees', 'w1')
    fs.mkdirSync(worktree, { recursive: true })
    const resource: WorktreeResource = {
      id: randomUUID(),
      originalCwd: repo,
      worktreePath: worktree,
      worktreeName: 'w1',
      worktreeBranch: 'worktree-w1',
      originalHeadCommit: 'a'.repeat(40),
      state: 'ready',
      managed: true
    }
    sessions.store.putResource(resource)
    addMember(A, worktree, resource.id)
    await sessions.launch({ kind: 'codex', cwd: worktree })
    bind(0, A, worktree)
    turnStarts()
    bind(0, B, other, 2)
    expect(sessions.list()[0].treeRoot).toBe(other)
    expect(sessions.occupantOf(worktree)).toBe('A session')
    const asClicked = storedBackend(
      sessions,
      { ...ON_DISK, halfMade: async () => false, occupantOf: (dir) => sessions.occupantOf(dir) },
      { runningElsewhere: async () => false } as never,
      () => false
    )
    expect(await asClicked.resumePlan(codexSessionKey(A))).toMatchObject({ action: 'direct' })

    server('turn/completed', { turn: { id: `turn of ${A}`, status: 'completed' } })
    expect(sessions.occupantOf(worktree)).toBeNull()
  })

  const serverHolds = (...loaded: string[]): unknown =>
    transports[0].request.mockImplementation(async (method: string) =>
      method === 'thread/loaded/list' ? { data: loaded } : {}
    )

  it.each([
    ['says so', () => server('thread/closed', {})],
    ['no longer lists it, though the tab never heard it close', () => serverHolds(B)]
  ])(
    'comes back in the same tab when it was left idle too, while its server lists it, until Codex lets it go and %s: from then on a resume opens a tab of its own',
    async (_how, codexLetsItGo) => {
      const tabId = await aTabOn()
      serverHolds(A, B)
      bind(0, B, repo, 2)
      codexTakesTheCommand()
      expect(await resumeIt()).toMatchObject({ ok: true, id: tabId })
      bind(0, B, repo, 10, 'thread/resume')
      codexLetsItGo()
      addMember()
      typed = []
      const opened = await resumeIt()
      expect(opened).toMatchObject({ ok: true })
      expect(opened.ok && opened.id).not.toBe(tabId)
      expect(typed).toEqual([])
    }
  )

  it.each([
    [
      'asks the owner something',
      () => server('item/commandExecution/requestApproval', { threadId: B, command: 'ls' }, 8),
      /is asking you something/
    ],
    ['shows a menu', () => belowTheBox.push('  enter select · esc close'), /shows a menu/],
    ['holds words not sent yet', () => (box = 'half a thought'), /words you have not sent/],
    [
      'holds an unsent start of the very command Koloft would type',
      () => (box = '/re'),
      /words you have not sent/
    ],
    [
      'holds that very command with words of the owner after it',
      () => (box = `${RESUME_IT} and then`),
      /words you have not sent/
    ]
  ])('types nothing and says why while the tab %s', async (_what, happens, why) => {
    await aTabOn()
    turnStarts()
    bind(0, B, repo, 2)
    turnStarts(B)
    happens()
    expect(await resumeIt()).toMatchObject({ ok: false, message: expect.stringMatching(why) })
    expect(typed).toEqual([])
  })

  it('does not get Enter pressed for it once the tab asks the owner something after its command was typed, as Enter would answer that; once that is answered, the next resume empties the box of the command and switches', async () => {
    const tabId = await aTabOn()
    turnStarts()
    bind(0, B, repo, 2)
    turnStarts(B)
    whenTyped = () =>
      server('item/commandExecution/requestApproval', { threadId: B, command: 'ls' }, 8)
    expect(await resumeIt()).toMatchObject({
      ok: false,
      message: expect.stringMatching(/is asking you something/)
    })
    expect(typed).toEqual([RESUME_IT])

    transports[0].options.onFrame('client', { id: 8, result: { decision: 'accept' } })
    typed = []
    codexTakesTheCommand()
    expect(await resumeIt()).toMatchObject({ ok: true, id: tabId })
    expect(typed).toEqual([EMPTY_THE_BOX, RESUME_IT, ENTER])
  })

  it('has its command taken out of the box again when Codex refuses it, and the resume says the tab is busy', async () => {
    await aTabOn()
    turnStarts()
    bind(0, B, repo, 2)
    whenTyped = (key) => key === ENTER && aboveTheBox.push(REFUSAL)
    expect(await resumeIt()).toMatchObject({
      ok: false,
      message: expect.stringMatching(/is busy/)
    })
    expect(typed).toEqual([RESUME_IT, ENTER, EMPTY_THE_BOX])
  })

  it('comes back on a second try while the refusal of the first still shows on the screen, though Codex takes a moment to act on Enter', async () => {
    const tabId = await aTabOn()
    turnStarts()
    bind(0, B, repo, 2)
    aboveTheBox.push(REFUSAL)
    codexTakesTheCommand()
    const takesIt = whenTyped
    whenTyped = (key) => key === ENTER && setTimeout(() => takesIt(key), 50)
    expect(await resumeIt()).toMatchObject({ ok: true, id: tabId })
    expect(typed).toEqual([RESUME_IT, ENTER])
  })

  it('is told as gone when its tab ends, so what it asked no longer waits for the owner', async () => {
    const tabId = await aTabOn()
    turnStarts()
    bind(0, B, repo, 2)
    server('item/commandExecution/requestApproval', { command: 'npm test' }, 7)
    await sessions.stop(tabId)
    expect(unseenEvents().at(-1)).toMatchObject({ key: codexSessionKey(A), turn: 'gone' })
  })
})

// ADR-0065 CODEX§11
describe('who approves in a Codex conversation opened again', () => {
  let tab: string | undefined

  beforeEach(() => {
    tab = undefined
  })

  async function inATabResumedOn(id: string): Promise<void> {
    if (tab) await sessions.stop(tab)
    addMember(id)
    tab = (await sessions.resume({ sessionId: codexSessionKey(id), cwd: repo })).id
  }

  async function resumesWithAModelAsItsApprover(id: string): Promise<void> {
    await inATabResumedOn(id)
    opensWithAnApprover(id, 'auto_review')
  }

  it.each([
    ['resumed in a tab of its own', () => resumesWithAModelAsItsApprover(A)],
    [
      'resumed with a turn still running',
      async () => {
        await inATabResumedOn(A)
        opensWithAnApprover(A, 'auto_review', { status: { type: 'active', activeFlags: [] } })
      }
    ],
    [
      'opened with /resume in the tab of another',
      async () => {
        await inATabResumedOn(B)
        opensWithAnApprover(B, 'user')
        opensWithAnApprover(A, 'auto_review')
      }
    ],
    [
      'forked long ago from one that asks the person by now',
      async () => {
        await inATabResumedOn(B)
        opensWithAnApprover(B, 'user')
        await inATabResumedOn(A)
        opensWithAnApprover(A, 'auto_review', { forkedFromId: B })
      }
    ],
    [
      'still working off screen in a tab, where Koloft joins it by itself',
      async () => {
        await inATabResumedOn(B)
        const status = { type: 'active', activeFlags: [] }
        const thread = { id: A, cwd: repo, createdAt: 1, status }
        transports.at(-1)!.request.mockImplementation(async (method) => {
          if (method === 'thread/loaded/list') return { data: [A, B] }
          if (method === 'thread/read') return { thread }
          return method === 'thread/resume' ? { thread, approvalsReviewer: 'auto_review' } : {}
        })
        opensWithAnApprover(B, 'user')
        await everyMockHasAnswered()
      }
    ],
    [
      'started with /new in a resumed tab whose screen names the model though nobody picked it there, as screens before 0.179 do when the project’s file says so',
      async () => {
        await inATabResumedOn(B)
        opensWithAnApprover(B, 'user')
        opensWithAnApprover(A, 'auto_review', { method: 'thread/start', theScreenNamesIt: true })
      }
    ]
  ])(
    'a conversation where a model the person never picked approves, %s, goes back to the person',
    async (_, opens) => {
      await opens()
      expect(settingsKoloftSent()).toEqual([toThePerson(A)])
    }
  )

  it('Koloft sends nothing about who approves for a conversation that asks the person already', async () => {
    await inATabResumedOn(A)
    opensWithAnApprover(A, 'user')
    expect(askedOf(transports.at(-1)!)).toContain('thread/backgroundTerminals/list')
    expect(settingsKoloftSent()).toEqual([])
  })

  it('a conversation goes back to the person only once: the model picked in it after that stays when it is resumed in a new tab, and again after Koloft was closed and opened', async () => {
    await resumesWithAModelAsItsApprover(A)
    await resumesWithAModelAsItsApprover(A)
    await sessions.stopAll()
    await BackgroundFile.whenAllWritten()
    theSessionsAreNow(new CodexSessions(path.join(directory, 'sessions.json'), deps))
    vi.spyOn(sessions['program'], 'availability').mockResolvedValue({
      id: 'codex',
      available: true
    })
    tab = undefined
    await resumesWithAModelAsItsApprover(A)
    expect(transports).toHaveLength(3)
    expect(settingsKoloftSent()).toEqual([toThePerson(A)])
  })

  it.each([
    [
      'started in a new tab',
      async () => {
        tab = (await sessions.launch({ kind: 'codex', cwd: repo })).id
        opensWithAnApprover(A, 'user', { method: 'thread/start' })
      }
    ],
    [
      'started in a new tab by an account that said auto_review then and no longer does',
      async () => {
        theAccountSays({ approvals_reviewer: 'auto_review' })
        tab = (await sessions.launch({ kind: 'codex', cwd: repo })).id
        opensWithAnApprover(A, 'auto_review', { method: 'thread/start' })
        theAccountSays({})
      }
    ],
    [
      'started with /new',
      async () => {
        await inATabResumedOn(B)
        opensWithAnApprover(B, 'user')
        opensWithAnApprover(A, 'user', { method: 'thread/start' })
      }
    ],
    [
      'started with /new after the person picked the model in the tab, which its screen then names',
      async () => {
        await inATabResumedOn(B)
        opensWithAnApprover(B, 'user')
        thePersonPicksTheModelIn(B)
        opensWithAnApprover(A, 'auto_review', { method: 'thread/start', theScreenNamesIt: true })
      }
    ],
    [
      'that asked the person when it was resumed before',
      async () => {
        await inATabResumedOn(A)
        opensWithAnApprover(A, 'user')
      }
    ],
    [
      'forked from one that had gone back to the person and got the model picked again',
      async () => {
        await resumesWithAModelAsItsApprover(B)
        await resumesWithAModelAsItsApprover(B)
        opensWithAnApprover(A, 'auto_review', { method: 'thread/fork', forkedFromId: B })
      }
    ]
  ])(
    'a model that approves in a conversation %s stays when that one is resumed',
    async (_, comesToBe) => {
      await comesToBe()
      await resumesWithAModelAsItsApprover(A)
      expect(settingsKoloftSent(A)).toEqual([])
    }
  )

  it('when Codex refuses to give a conversation back to the person, the person is told what to pick, a fork of it goes back in its place, and the next resume tries again', async () => {
    await inATabResumedOn(A)
    transports.at(-1)!.request.mockImplementation(async (method, params) => {
      if (method === 'thread/settings/update' && params.threadId === A)
        throw codexRefuses('no such thread')
      return {}
    })
    opensWithAnApprover(A, 'auto_review')
    await vi.waitFor(() =>
      expect(deps.error).toHaveBeenCalledWith(
        expect.stringMatching(/\/permissions.*Ask for approval.*no such thread/)
      )
    )
    opensWithAnApprover(B, 'auto_review', { method: 'thread/fork', forkedFromId: A })
    expect(settingsKoloftSent(B)).toEqual([toThePerson(B)])

    await resumesWithAModelAsItsApprover(A)
    expect(settingsKoloftSent(A)).toEqual([toThePerson(A), toThePerson(A)])
    expect(deps.error).toHaveBeenCalledTimes(1)
  })
})

// ADR-0069 CODEX§11 CODEX§27
describe('a Codex tab in a project whose own .codex folder lets Codex do more', () => {
  const FULL_ACCESS = { sandbox_mode: 'danger-full-access', approval_policy: 'never' }
  const AS_THE_SCREEN_ASKS = { approvalPolicy: null, sandbox: null, cwd: null }
  let answer: AgreedTo
  let asked: ReturnType<typeof vi.fn<CodexSessionDeps['projectSettings']['ask']>>

  beforeEach(() => {
    answer = 'not answered'
    asked = vi.fn()
    deps.projectSettings = { agreedTo: () => answer, ask: asked }
    projectsSay({ [repo]: FULL_ACCESS })
    fs.writeFileSync(path.join(repo, 'AGENTS.md'), 'Use pnpm here.')
  })

  const heldBy = (overrides: readonly string[] = []): string[] => {
    const line = overrides.find((l) => l.startsWith('projects='))
    return line
      ? [...line.matchAll(/"([^"]+)" = \{ trust_level = "untrusted" \}/g)].map(([, dir]) => dir)
      : []
  }
  const heldByTheScreen = (): string[] =>
    heldBy(tuiArgv(vi.mocked(deps.pty.create).mock.calls.at(-1)![0]))

  const opens = (
    method: 'thread/start' | 'thread/resume' | 'thread/fork',
    params: Record<string, unknown> = {}
  ): Promise<Record<string, unknown>> =>
    transports.at(-1)!.options.beforeAThreadOpens!(method, { ...AS_THE_SCREEN_ASKS, ...params })

  const flagsOfTheScreen = (): string[] => {
    const argv = tuiArgv(vi.mocked(deps.pty.create).mock.calls.at(-1)![0])
    return ['-a', '-s'].flatMap((flag) =>
      argv.includes(flag) ? [`${flag} ${argv[argv.indexOf(flag) + 1]}`] : []
    )
  }

  it.each([
    { said: 'not answered', permission: 'default', held: true, asks: 1 },
    { said: 'no', permission: 'default', held: true, asks: 0 },
    { said: 'yes', permission: 'default', held: false, asks: 0 },
    { said: 'not answered', permission: 'bypass', held: false, asks: 0 }
  ] as const)(
    'answer "$said", permission $permission: started without the project’s settings: $held, and the person is asked $asks times',
    async ({ said, permission, held, asks }) => {
      answer = said
      const tab = await sessions.launch({ kind: 'codex', cwd: repo, permission })
      for (const folders of [heldBy(transports[0].options.configOverrides), heldByTheScreen()]) {
        expect(folders.includes(repo)).toBe(held)
        expect(folders).not.toContain(directory)
      }
      expect(asked).toHaveBeenCalledTimes(asks)
      if (asks)
        expect(asked).toHaveBeenCalledWith(
          tab.id,
          repo,
          'codex',
          expect.objectContaining({
            settings: [
              expect.objectContaining({ text: 'sandbox_mode = "danger-full-access"' }),
              expect.objectContaining({ text: 'approval_policy = "never"' })
            ]
          })
        )
    }
  )

  it('opened through a link, both the folder as opened and the one it leads to are held back', async () => {
    const link = path.join(directory, 'link')
    fs.symlinkSync(repo, link)
    projectsSay({ [repo]: FULL_ACCESS, [link]: FULL_ACCESS })
    await sessions.launch({ kind: 'codex', cwd: link })
    expect(heldBy(transports[0].options.configOverrides)).toEqual(
      expect.arrayContaining([link, repo])
    )
  })

  it.each([
    { said: 'yes', trusts: true },
    { said: 'no', trusts: false }
  ] as const)(
    'a folder outside the sidebar that nobody trusted yet is trusted in the person’s Codex config only by a yes: $said',
    async ({ said, trusts }) => {
      answer = said
      projectsSay({ [repo]: FULL_ACCESS }, { neverTrusted: true })
      await sessions.launch({ kind: 'codex', cwd: repo })
      expect(vi.mocked(trustCodexFolder).mock.calls.map(([dir]) => dir)).toEqual(
        trusts ? [repo] : []
      )
    }
  )

  it.each(['thread/start', 'thread/resume', 'thread/fork'] as const)(
    'held back, the request %s gives Codex the project’s AGENTS.md after the person’s own instructions; the same request where the project’s settings are used, or for a side conversation Codex keeps nowhere, goes as the screen sent it',
    async (method) => {
      projectsSay({ [repo]: FULL_ACCESS }, { mine: { developer_instructions: 'Mine first.' } })
      await sessions.launch({ kind: 'codex', cwd: repo })
      const { developerInstructions } = await opens(method)
      expect(developerInstructions).toMatch(/^Mine first\.\n[^]*Use pnpm here\./)
      expect(await opens(method, { ephemeral: true })).not.toHaveProperty('developerInstructions')

      answer = 'yes'
      await sessions.launch({ kind: 'codex', cwd: repo })
      expect(await opens(method, { threadId: A })).toEqual({ ...AS_THE_SCREEN_ASKS, threadId: A })
    }
  )

  it('a tab started without the settings stays without them after a yes that did not restart it: a new conversation there still gets the AGENTS.md text from Koloft, is not asked about again, and does not stop at every command', async () => {
    await sessions.launch({ kind: 'codex', cwd: repo })
    await opens('thread/start')
    asked.mockClear()
    answer = 'yes'
    const next = await opens('thread/start', { approvalPolicy: 'untrusted' })
    expect(next).toMatchObject({
      developerInstructions: expect.stringContaining('Use pnpm here.'),
      approvalPolicy: 'on-request',
      sandbox: 'workspace-write'
    })
    expect(asked).not.toHaveBeenCalled()

    await opens('thread/resume', { threadId: B })
    const { onFrame } = transports[0].options
    onFrame('client', { id: 'r', method: 'thread/resume', params: { threadId: B } })
    onFrame('server', {
      id: 'r',
      result: { thread: { id: B, cwd: repo, createdAt: 1 }, approvalPolicy: 'untrusted' }
    })
    expect(settingsKoloftSent(B)).toContainEqual({ threadId: B, approvalPolicy: 'on-request' })
  })

  it('a conversation the project had given full access gets the person’s own limits back when it is opened again held back', async () => {
    await sessions.launch({ kind: 'codex', cwd: repo })
    await opens('thread/resume', { threadId: B })
    const { onFrame } = transports[0].options
    onFrame('client', { id: 'r', method: 'thread/resume', params: { threadId: B } })
    onFrame('server', {
      id: 'r',
      result: {
        thread: { id: B, cwd: repo, createdAt: 1 },
        approvalPolicy: 'never',
        sandbox: { type: 'dangerFullAccess' }
      }
    })
    expect(settingsKoloftSent(B)).toContainEqual({
      threadId: B,
      approvalPolicy: 'on-request',
      sandboxPolicy: expect.objectContaining({ type: 'workspaceWrite' })
    })
  })

  it.each([
    {
      who: 'who picked Accept edits, beside a config of their own that gives full access',
      mine: { sandbox_mode: 'danger-full-access', approval_policy: 'never' },
      project: { mcp_servers: { db: { command: 'db' } } },
      permission: 'acceptEdits',
      approval: 'on-request',
      sandbox: 'workspace-write'
    },
    {
      who: 'whose own config says read-only, in a project that asks for workspace-write',
      mine: { sandbox_mode: 'read-only' },
      project: { sandbox_mode: 'workspace-write' },
      permission: 'default',
      approval: 'on-request',
      sandbox: 'read-only'
    },
    {
      who: 'whose own config names the read-only profile, in a project that asks for workspace-write',
      mine: { default_permissions: ':read-only' },
      project: { sandbox_mode: 'workspace-write' },
      permission: 'default',
      approval: 'on-request',
      sandbox: 'read-only'
    },
    {
      who: 'whose own config names the read-only profile, on a Mac whose /etc/codex gives everyone full access,',
      mine: { default_permissions: ':read-only' },
      forEveryone: { sandbox_mode: 'danger-full-access' },
      project: { sandbox_mode: 'workspace-write' },
      permission: 'default',
      approval: 'on-request',
      sandbox: 'read-only'
    },
    {
      who: 'whose own config says read-only, on a Mac whose /etc/codex names the full-access profile for everyone,',
      mine: { sandbox_mode: 'read-only' },
      forEveryone: { default_permissions: ':danger-full-access' },
      project: { sandbox_mode: 'workspace-write' },
      permission: 'default',
      approval: 'on-request',
      sandbox: 'read-only'
    }
  ] as const)(
    'held back, a person $who has $sandbox on the screen and in a new conversation, also where the screen names what the project asked for',
    async ({ mine, project, permission, approval, sandbox, forEveryone }) => {
      projectsSay({ [repo]: project }, { mine })
      if (forEveryone) theFileForEveryoneOnThisMacSays(forEveryone)
      await sessions.launch({ kind: 'codex', cwd: repo, permission })
      expect(asked).toHaveBeenCalledOnce()
      expect(flagsOfTheScreen()).toEqual([`-a ${approval}`, `-s ${sandbox}`])
      expect(await opens('thread/start')).toMatchObject({ approvalPolicy: approval, sandbox })
      const named = 'sandbox_mode' in project ? project.sandbox_mode : sandbox
      expect(await opens('thread/start', { sandbox: named })).toMatchObject({ sandbox })
    }
  )

  it('a conversation of another project opened in a tab is held back and asked about by its own project, not the tab’s', async () => {
    addMember(B, repo)
    await sessions.refreshHistory()
    const tab = await sessions.launch({ kind: 'codex', cwd: other })
    expect(asked).not.toHaveBeenCalled()
    expect(heldByTheScreen()).toEqual([])
    expect(await opens('thread/start')).toEqual(AS_THE_SCREEN_ASKS)

    const resumed = await opens('thread/resume', { threadId: B, cwd: repo })
    expect(resumed).toMatchObject({
      config: { projects: { [repo]: { trust_level: 'untrusted' } } },
      developerInstructions: expect.stringContaining('Use pnpm here.')
    })
    expect(asked.mock.calls.map(([id, workspace]) => [id, workspace])).toEqual([[tab.id, repo]])
  })

  it('no question opens for a tab closed while Koloft was still looking at the project of its next conversation', async () => {
    const tab = await sessions.launch({ kind: 'codex', cwd: other })
    const look = deferred<void>()
    const answers = mocks.request.getMockImplementation()!
    mocks.request.mockImplementation(async (...args: unknown[]) => {
      if (args[0] === 'config/read') await look.promise
      return answers(...args)
    })
    const opening = opens('thread/start', { cwd: repo })
    await sessions.stop(tab.id)
    look.resolve()
    expect(await opening).toHaveProperty('developerInstructions')
    expect(asked).not.toHaveBeenCalled()
  })

  it.each([
    { folder: 'nobody trusted', trusted: false, flags: [] },
    { folder: 'the person trusts', trusted: true, flags: ['-a on-request', '-s workspace-write'] }
  ])(
    'when the Codex settings of a project that has some cannot be read, it is held back, the person is told, and a folder $folder gets the limits $flags',
    async ({ trusted, flags }) => {
      const home = path.join(directory, 'codex-home')
      fs.mkdirSync(home)
      fs.writeFileSync(path.join(home, 'config.toml'), trusted ? trustedTable(repo) : '')
      deps.pickHome = () => ({ account: 'work', home })
      fs.mkdirSync(path.join(repo, '.codex'))
      mocks.request.mockImplementation(async (method: string, params: { cwd: string }) => {
        if (method !== 'config/read') return historyOrTrustedHooks(method)
        if (params.cwd === repo) throw codexRefuses('config.toml:3: expected a value')
        return { config: {}, layers: [] }
      })
      await sessions.launch({ kind: 'codex', cwd: repo })
      expect(heldByTheScreen()).toContain(repo)
      expect(flagsOfTheScreen()).toEqual(flags)
      expect(deps.error).toHaveBeenCalledWith(expect.stringContaining('expected a value'))
      expect(asked).not.toHaveBeenCalled()
    }
  )

  it('a resumed or forked conversation is told by the session’s hooks too, a new one only by its request, and once the project’s settings are used the hooks no longer say it', async () => {
    deps.hookRegDir = path.join(directory, 'hooks')
    fs.mkdirSync(deps.hookRegDir)
    deps.standingTextOf = async (tabId) =>
      ['Koloft.', ...sessions.toldBesidesTheWorkspace(tabId)].join('\n')
    vi.mocked(deps.pty.create).mockImplementation(
      (options) => ({ id: options.id! }) as ReturnType<CodexSessionDeps['pty']['create']>
    )
    const hooksSay = (): string =>
      fs
        .readdirSync(deps.hookRegDir!)
        .filter((name) => name.startsWith('pty-reserved'))
        .map((name) => fs.readFileSync(path.join(deps.hookRegDir!, name), 'utf8'))
        .join('\n')
    await sessions.launch({ kind: 'codex', cwd: other })
    await opens('thread/resume', { threadId: B, cwd: repo })
    expect(hooksSay()).toContain('Use pnpm here.')
    await opens('thread/start', { cwd: other })
    expect(hooksSay()).not.toContain('Use pnpm here.')
  })
})

// ADR-0065 CODEX§11
describe('a new conversation /new starts in a Codex tab that opened an old one again', () => {
  type Place = 'this Mac' | 'a machine'
  type ScreenVersion = '0.180.0' | '0.161.0'
  type Opener = 'thread/start' | 'thread/resume' | 'thread/fork'
  type Fields = Record<string, unknown>
  interface RunsWith {
    approval: unknown
    sandbox: unknown
  }

  const PLACES: Place[] = ['this Mac', 'a machine']
  const NEW_ONE = '33333333-3333-4333-8333-333333333333'
  const ANOTHER = '44444444-4444-4444-8444-444444444444'

  const FULL_ACCESS = { approval_policy: 'never', sandbox_mode: 'danger-full-access' }
  const THE_ACCOUNT_SAYS = { approval_policy: 'never', sandbox_mode: 'workspace-write' }
  const A_STRICTER_PROJECT = { approval_policy: 'on-request', sandbox_mode: 'read-only' }

  const UNASKED: RunsWith = { approval: 'never', sandbox: 'danger-full-access' }
  const ASKS: RunsWith = { approval: 'on-request', sandbox: 'workspace-write' }
  const limitsIn = ({ approval_policy, sandbox_mode }: Fields): RunsWith => ({
    approval: approval_policy,
    sandbox: sandbox_mode
  })

  const PROFILE_OF: Fields = {
    'read-only': ':read-only',
    'workspace-write': ':workspace',
    'danger-full-access': ':danger-full-access'
  }
  const POLICY_OF: Fields = {
    'read-only': 'readOnly',
    'workspace-write': 'workspaceWrite',
    'danger-full-access': 'dangerFullAccess'
  }
  const NAMES_NOTHING = {
    approvalPolicy: null,
    approvalsReviewer: null,
    sandbox: null,
    permissions: null
  }

  const whatTheScreenNames = (version: ScreenVersion, pick?: RunsWith): Fields => {
    if (version === '0.161.0') {
      const { approval, sandbox } = pick ?? { approval: 'on-request', sandbox: 'read-only' }
      return { approvalPolicy: approval, approvalsReviewer: 'user', sandbox, permissions: null }
    }
    if (!pick) return NAMES_NOTHING
    return {
      approvalPolicy: pick.approval,
      approvalsReviewer: 'user',
      sandbox: null,
      permissions: PROFILE_OF[String(pick.sandbox)]
    }
  }

  let skipPermissions: boolean
  let codexThereReads: Fields
  let conversations: Map<string, RunsWith>
  let tabs: number

  useCodexMachines()

  beforeEach(() => {
    skipPermissions = false
    codexThereReads = {}
    conversations = new Map()
    tabs = 0
    deps.skipPermissions = () => skipPermissions
    vi.mocked(deps.pty.nextId).mockImplementation(() => `pty-new-${++tabs}`)
    vi.mocked(deps.pty.create).mockImplementation(
      (options) => ({ id: options.id! }) as ReturnType<CodexSessionDeps['pty']['create']>
    )
  })

  function everythingIsOn(
    place: Place,
    {
      account = {},
      project,
      neverTrusted
    }: { account?: Fields; project?: Fields; neverTrusted?: boolean } = {}
  ): string {
    const projects: Record<string, Fields> = project ? { [repo]: project } : {}
    if (place === 'this Mac') {
      codexThereReads = { ...account, ...project }
      projectsSay(projects, { mine: account, neverTrusted })
      return repo
    }
    codexThereReads = { ...FULL_ACCESS, ...project }
    projectsSay(projects, { mine: account, neverTrusted, onAMachineWhoseOwnSays: FULL_ACCESS })
    deps.machine = fakeMachine({
      tabFiles: (tabId) => ({ dir: path.join(directory, 'tabs', tabId), pushedLine: () => '' })
    })
    deps.remoteDirExists = async () => true
    deps.projectInfo = (p) => ({ root: p, treeRoot: p })
    vi.mocked(sessions['program'].availability).mockRestore()
    return keyedOn('box', repo)!
  }

  const saidByItsServer = (overrides: readonly string[], key: string): string | undefined => {
    const line = overrides.find((l) => l.startsWith(`${key}=`))
    return line && JSON.parse(line.slice(key.length + 1))
  }

  function whatCodexRunsItWith(params: Fields, overrides: readonly string[]): RunsWith {
    const { approvalPolicy, sandbox, permissions } = params
    if (sandbox != null && permissions != null)
      throw new Error('`permissions` cannot be combined with `sandbox`')
    const profile = Object.entries(PROFILE_OF).find(([, name]) => name === permissions)?.[0]
    const { approval_policy, sandbox_mode, default_permissions } = codexThereReads
    return {
      approval: approvalPolicy ?? saidByItsServer(overrides, 'approval_policy') ?? approval_policy,
      sandbox:
        sandbox ??
        profile ??
        permissions ??
        saidByItsServer(overrides, 'sandbox_mode') ??
        sandbox_mode ??
        default_permissions
    }
  }

  const throughTheLineToTheMachine = async (
    { options }: (typeof transports)[number],
    frame: Fields
  ): Promise<Fields> => {
    const server = await machineServer()
    const upstream = options.upstream!(
      () => {},
      () => {},
      () => {}
    )
    Object.assign((upstream as unknown as { o: MachineUpstreamOptions }).o, {
      connect: () =>
        spawn(process.execPath, [FAKE_CODEX, 'app-server', 'proxy', '--sock', server.sock], {
          stdio: 'pipe',
          env: { ...envOutsideATab(), HOME: directory, CODEX_HOME: directory }
        }),
      stopServer: async () => {}
    })
    stops.push(() => upstream.stop(), server.close)
    upstream.write(JSON.stringify(frame))
    const { params } = await server.firstFrame
    expect(server.got).toHaveLength(1)
    return params as Fields
  }

  function inTheTab(tabId: string, place: Place, koloft = sessions) {
    const transport = transports.at(-1)!
    const { onFrame, beforeAThreadOpens, configOverrides = [] } = transport.options
    const machine = place === 'a machine' ? 'box' : undefined
    const keyOf = (threadId: string): string => codexSessionKey(threadId, machine)

    const opens = async (
      method: Opener,
      threadId: string,
      params: Fields,
      beforeCodexAnswers: () => void = () => {}
    ): Promise<Fields> => {
      const id = `open-${randomUUID()}`
      const sent = { cwd: repo, ...params }
      onFrame('client', { id, method, params: sent })
      const changed = await beforeAThreadOpens!(method, sent)
      const arrived = machine
        ? await throughTheLineToTheMachine(transport, { id, method, params: changed })
        : changed
      const source = params.threadId ? conversations.get(String(params.threadId)) : undefined
      const runsWith = source ?? whatCodexRunsItWith(arrived, configOverrides)
      conversations.set(threadId, runsWith)
      beforeCodexAnswers()
      const thread = {
        id: threadId,
        cwd: repo,
        createdAt: 1,
        status: { type: 'idle' },
        ...(method === 'thread/fork' && { forkedFromId: params.threadId })
      }
      onFrame('server', {
        id,
        result: {
          thread,
          approvalPolicy: runsWith.approval,
          sandbox: { type: POLICY_OF[String(runsWith.sandbox)] ?? 'workspaceWrite' }
        }
      })
      return arrived
    }

    return {
      id: tabId,
      starts: (threadId: string, named: Fields = NAMES_NOTHING, beforeCodexAnswers?: () => void) =>
        opens('thread/start', threadId, named, beforeCodexAnswers),
      resumes: (threadId: string) =>
        opens('thread/resume', threadId, { ...NAMES_NOTHING, threadId }),
      forks: (from: string, threadId: string) =>
        opens('thread/fork', threadId, { ...NAMES_NOTHING, threadId: from }),
      thePersonPicks: (pick: RunsWith, inConversation = A): void => {
        conversations.set(inConversation, pick)
        onFrame('client', {
          id: `pick-${randomUUID()}`,
          method: 'thread/settings/update',
          params: {
            threadId: inConversation,
            approvalPolicy: pick.approval,
            approvalsReviewer: 'user',
            sandboxPolicy: null,
            permissions: PROFILE_OF[String(pick.sandbox)]
          }
        })
      },
      permissionClass: (): string =>
        storedBackend(koloft, {} as never, {} as never, () => false).permissionClass(tabId),
      aResumeKeeps: (threadId: string): unknown => koloft.permissionAResumeKeeps(keyOf(threadId)),
      changedLater: (threadId: string): unknown[] => settingsKoloftSent(threadId)
    }
  }

  type Tab = ReturnType<typeof inTheTab>

  async function anOldConversationOpenedAgain(
    place: Place,
    cwd: string,
    { madeUnasked }: { madeUnasked: boolean }
  ): Promise<Tab> {
    const now = skipPermissions
    skipPermissions = madeUnasked
    const first = await sessions.launch({ kind: 'codex', cwd })
    bind(transports.length - 1)
    conversations.set(A, madeUnasked ? UNASKED : ASKS)
    await sessions.stop(first.id)
    skipPermissions = now
    const { id } = await sessions.resume({ sessionId: codexSessionKeyOn(place, A), cwd })
    const tab = inTheTab(id, place)
    await tab.resumes(A)
    return tab
  }

  const codexSessionKeyOn = (place: Place, id: string): string =>
    codexSessionKey(id, place === 'a machine' ? 'box' : undefined)

  const TABS_THAT_NEVER_ASK = PLACES.flatMap((place) =>
    ['a new tab', 'a tab that opened it again'].map((where) => ({ place, where }))
  )

  async function aConversationThatNeverAsksIn(
    where: string,
    place: Place,
    cwd: string
  ): Promise<Tab> {
    skipPermissions = true
    if (where !== 'a new tab')
      return anOldConversationOpenedAgain(place, cwd, { madeUnasked: true })
    const tab = inTheTab((await sessions.launch({ kind: 'codex', cwd })).id, place)
    await tab.starts(A, whatTheScreenNames('0.180.0', UNASKED))
    return tab
  }

  async function koloftIsClosedAndOpened(place: Place): Promise<void> {
    await sessions.stopAll()
    await BackgroundFile.whenAllWritten()
    theSessionsAreNow(new CodexSessions(path.join(directory, 'sessions.json'), deps))
    if (place === 'this Mac')
      vi.spyOn(sessions['program'], 'availability').mockResolvedValue({
        id: 'codex',
        available: true
      })
  }

  const BOTH = [true, false]
  const EVERY_CELL = PLACES.flatMap((place) =>
    BOTH.flatMap((switchOn) =>
      BOTH.flatMap((madeUnasked) =>
        BOTH.flatMap((stricterProject) =>
          BOTH.map((picked) => ({ place, switchOn, madeUnasked, stricterProject, picked }))
        )
      )
    )
  ).map((cell) => {
    const theOtherWay = cell.switchOn ? ASKS : UNASKED
    const expected = cell.picked
      ? theOtherWay
      : cell.switchOn
        ? UNASKED
        : limitsIn(cell.stricterProject ? A_STRICTER_PROJECT : THE_ACCOUNT_SAYS)
    const title = [
      `on ${cell.place}`,
      `Skip permission prompts now ${cell.switchOn ? 'on' : 'off'}`,
      `the old conversation made to ${cell.madeUnasked ? 'never ask' : 'ask'}`,
      `a project that ${cell.stricterProject ? 'is stricter than the account' : 'says nothing'}`,
      cell.picked
        ? `${cell.switchOn ? 'asking' : 'Full Access'} picked with /permissions`
        : 'nothing picked with /permissions'
    ].join(', ')
    return [
      `${title}: runs with ${expected.approval} / ${expected.sandbox}, Koloft counts it as such, and keeps ${cell.switchOn && !cell.picked ? 'that it never asks' : 'no permission of its own for it'}`,
      { ...cell, expected }
    ] as const
  })

  it.each(EVERY_CELL)(
    '%s',
    async (_title, { place, switchOn, madeUnasked, stricterProject, picked, expected }) => {
      const cwd = everythingIsOn(place, {
        account: THE_ACCOUNT_SAYS,
        project: stricterProject ? A_STRICTER_PROJECT : undefined
      })
      skipPermissions = switchOn
      const tab = await anOldConversationOpenedAgain(place, cwd, { madeUnasked })
      expect(tab.permissionClass()).toBe(madeUnasked ? 'bypass' : 'prompting')
      if (picked) tab.thePersonPicks(expected)

      const arrived = await tab.starts(
        NEW_ONE,
        whatTheScreenNames('0.180.0', picked ? expected : undefined)
      )

      if (picked) expect(arrived).toMatchObject(whatTheScreenNames('0.180.0', expected))
      const unasked = expected === UNASKED
      expect({
        new: conversations.get(NEW_ONE),
        permissionClass: tab.permissionClass(),
        kept: tab.aResumeKeeps(NEW_ONE)
      }).toEqual({
        new: expected,
        permissionClass: unasked ? 'bypass' : 'prompting',
        kept: switchOn && !picked ? 'bypass' : 'default'
      })
      if (!madeUnasked) expect(tab.aResumeKeeps(A)).not.toBe('bypass')
      expect([NEW_ONE, A].flatMap(tab.changedLater)).toEqual([])
    }
  )

  it.each(
    PLACES.flatMap((place) => [
      { place, switchOn: true, pick: undefined, expected: UNASKED },
      { place, switchOn: false, pick: undefined, expected: limitsIn(THE_ACCOUNT_SAYS) },
      { place, switchOn: true, pick: ASKS, expected: ASKS },
      { place, switchOn: false, pick: UNASKED, expected: UNASKED }
    ]).map((cell) => ({
      ...cell,
      now: cell.switchOn ? 'on' : 'off',
      picked: cell.pick ? `${cell.pick.sandbox} picked` : 'nothing picked',
      runs: `${cell.expected.approval} / ${cell.expected.sandbox}`
    }))
  )(
    'on $place, from a screen as old as 0.161.0, which names limits of its own also when nobody picked any: Skip permission prompts now $now, $picked: runs with $runs',
    async ({ place, switchOn, pick, expected }) => {
      const cwd = everythingIsOn(place, { account: THE_ACCOUNT_SAYS })
      skipPermissions = switchOn
      const tab = await anOldConversationOpenedAgain(place, cwd, { madeUnasked: !switchOn })
      if (pick) tab.thePersonPicks(pick)
      await tab.starts(NEW_ONE, whatTheScreenNames('0.161.0', pick))
      expect(conversations.get(NEW_ONE)).toEqual(expected)
    }
  )

  const GRANULAR = { granular: { sandbox_approval: true, rules: false, mcp_elicitations: true } }

  it.each([
    {
      says: 'nothing, in a folder Codex trusts',
      account: {},
      trusted: true,
      expected: { approval: 'on-request', sandbox: 'workspace-write' }
    },
    {
      says: 'nothing, in a folder Codex does not trust',
      account: {},
      trusted: false,
      expected: { approval: 'on-request', sandbox: 'read-only' }
    },
    {
      says: 'a granular approval_policy',
      account: { approval_policy: GRANULAR },
      trusted: true,
      expected: { approval: GRANULAR, sandbox: 'workspace-write' }
    },
    {
      says: 'a default_permissions of its own making',
      account: { default_permissions: 'my-own' },
      trusted: true,
      expected: { approval: 'on-request', sandbox: 'my-own' }
    },
    {
      says: 'default_permissions = ":danger-full-access", in a project that says sandbox_mode = "read-only"',
      account: { default_permissions: ':danger-full-access' },
      project: { sandbox_mode: 'read-only' },
      trusted: true,
      expected: { approval: 'on-request', sandbox: 'read-only' }
    },
    {
      says: 'sandbox_mode = "danger-full-access", in a project that says default_permissions = ":read-only"',
      account: { sandbox_mode: 'danger-full-access' },
      project: { default_permissions: ':read-only' },
      trusted: true,
      expected: { approval: 'on-request', sandbox: 'read-only' }
    },
    {
      says: 'approval_policy = "never" and sandbox_mode = "read-only", which Codex gives without the files they came from',
      account: { approval_policy: 'never', sandbox_mode: 'read-only' },
      codexAnswers: { layers: [] },
      trusted: true,
      expected: { approval: 'never', sandbox: 'read-only' }
    },
    {
      says: 'nothing, in a folder it trusts in a way of writing Koloft does not read itself',
      account: {},
      codexAnswers: 'the folder is trusted',
      trusted: false,
      expected: { approval: 'on-request', sandbox: 'workspace-write' }
    },
    {
      says: 'nothing, in a folder the person marked untrusted',
      account: {},
      codexAnswers: 'the folder is untrusted',
      trusted: false,
      expected: { approval: 'untrusted', sandbox: 'read-only' }
    },
    {
      says: 'something Codex cannot read, in a folder it trusts',
      account: {},
      codexAnswers: 'an error',
      trusted: true,
      expected: { approval: 'on-request', sandbox: 'read-only' }
    }
  ])(
    'on this Mac, after an old conversation that never asks, with the switch off now and an account that says $says: runs with those limits and no more ($expected.sandbox)',
    async ({ account, project, codexAnswers, trusted, expected }) => {
      const home = path.join(directory, 'codex-home')
      fs.mkdirSync(home)
      fs.writeFileSync(path.join(home, 'config.toml'), trusted ? trustedTable(repo) : '')
      deps.pickHome = () => ({ account: 'work', home })
      const cwd = everythingIsOn('this Mac', { account, project })
      const answer = mocks.request.getMockImplementation()!
      mocks.request.mockImplementation(async (method: string, params: unknown) => {
        if (method !== 'config/read' || !codexAnswers) return answer(method, params)
        if (codexAnswers === 'an error') throw codexRefuses('failed to load configuration')
        const read = await answer(method, params)
        if (typeof codexAnswers === 'object') return { ...read, ...codexAnswers }
        const trust_level = codexAnswers === 'the folder is trusted' ? 'trusted' : 'untrusted'
        return { ...read, config: { ...read.config, projects: { [repo]: { trust_level } } } }
      })
      const tab = await anOldConversationOpenedAgain('this Mac', cwd, { madeUnasked: true })
      await tab.starts(NEW_ONE)
      expect(conversations.get(NEW_ONE)).toEqual(expected)
      expect(tab.permissionClass()).toBe('prompting')
    }
  )

  it.each([
    {
      says: 'a granular approval_policy',
      project: { approval_policy: GRANULAR },
      names: { approvalPolicy: GRANULAR, sandbox: 'read-only', permissions: null }
    },
    {
      says: 'a default_permissions of its own making',
      project: { default_permissions: 'my-own' },
      names: { approvalPolicy: 'on-request', sandbox: null, permissions: 'my-own' }
    }
  ])(
    'on a machine, after an old conversation that never asks, with the switch off now, an account that says nothing and a project that says $says, the project’s own is named',
    async ({ project, names }) => {
      const cwd = everythingIsOn('a machine', { project })
      const tab = await anOldConversationOpenedAgain('a machine', cwd, { madeUnasked: true })
      expect(await tab.starts(NEW_ONE)).toMatchObject(names)
    }
  )

  it.each([
    { where: 'a new tab', names: 'danger-full-access' },
    { where: 'a tab that opened an old conversation again', names: null }
  ])(
    'on a machine, in $where, once the full access the account said when the tab opened is gone from it, the next conversation is started with sandbox $names',
    async ({ where, names }) => {
      const cwd = everythingIsOn('a machine', { account: { sandbox_mode: 'danger-full-access' } })
      const tab =
        where === 'a new tab'
          ? inTheTab((await sessions.launch({ kind: 'codex', cwd })).id, 'a machine')
          : await anOldConversationOpenedAgain('a machine', cwd, { madeUnasked: false })
      if (where === 'a new tab') await tab.starts(A)
      projectsSay({}, { mine: {}, onAMachineWhoseOwnSays: FULL_ACCESS })
      const { sandbox = null, approvalPolicy = null } = await tab.starts(NEW_ONE)
      expect({ sandbox, approvalPolicy }).toEqual({
        sandbox: names,
        approvalPolicy: names && 'on-request'
      })
    }
  )

  it('on a machine, where the old conversation’s server still ran and Koloft cannot tell what it was started with: with the switch off, both limits are named, and a /fork that comes back without a sandbox counts as never asking', async () => {
    const cwd = everythingIsOn('a machine')
    const first = await sessions.launch({ kind: 'codex', cwd })
    bind(transports.length - 1)
    await sessions.stop(first.id)
    deps.machine = fakeMachine({
      tabFiles: (tabId) => ({ dir: path.join(directory, 'tabs', tabId), pushedLine: () => '' }),
      run: (cmd) => ({
        code: 0,
        stdout: cmd === serverOfThreadCmd('test', A) ? 'pty-from-the-last-koloft\n' : ''
      })
    })
    const { id } = await sessions.resume({ sessionId: codexSessionKeyOn('a machine', A), cwd })
    const tab = inTheTab(id, 'a machine')
    await tab.resumes(A)
    expect(await tab.starts(NEW_ONE)).toMatchObject({
      approvalPolicy: 'on-request',
      sandbox: 'read-only'
    })
    expect(tab.permissionClass()).toBe('prompting')
    conversations.set(NEW_ONE, { approval: 'on-request', sandbox: 'danger-full-access' })
    await tab.forks(NEW_ONE, ANOTHER)
    expect([tab.permissionClass(), tab.aResumeKeeps(ANOTHER)]).toEqual(['bypass', 'default'])
  })

  it.each(PLACES)(
    'on %s, each one goes by where Skip permission prompts stands at that moment, however often it was flipped while the tab was open',
    async (place) => {
      const cwd = everythingIsOn(place, { account: THE_ACCOUNT_SAYS })
      const tab = await anOldConversationOpenedAgain(place, cwd, { madeUnasked: false })
      const seen: unknown[] = []
      for (const [i, now] of [true, false, true, false].entries()) {
        skipPermissions = now
        const id = `5555555${i}-5555-4555-8555-555555555555`
        await tab.starts(id)
        seen.push([conversations.get(id), tab.permissionClass(), tab.aResumeKeeps(id)])
      }
      const unasked = [UNASKED, 'bypass', 'bypass']
      const asks = [limitsIn(THE_ACCOUNT_SAYS), 'prompting', 'default']
      expect(seen).toEqual([unasked, asks, unasked, asks])
    }
  )

  it.each(PLACES)(
    'on %s, /resume back to the old conversation, or to one Koloft never saw, and a /fork name no limits, so each keeps what it had, and other sessions’ messages wait for the person again where it asks',
    async (place) => {
      const cwd = everythingIsOn(place, { account: THE_ACCOUNT_SAYS })
      skipPermissions = true
      const tab = await anOldConversationOpenedAgain(place, cwd, { madeUnasked: false })
      const seen: unknown[] = []
      const see = (what: string, arrived: Fields, id: string): void => {
        if (!what.startsWith('/new')) expect(arrived).toMatchObject(NAMES_NO_LIMITS)
        seen.push([what, tab.permissionClass(), tab.aResumeKeeps(id)])
      }
      see('/new', await tab.starts(NEW_ONE), NEW_ONE)
      see('/resume the old one', await tab.resumes(A), A)
      see('/fork it', await tab.forks(A, ANOTHER), ANOTHER)
      see('/resume the new one', await tab.resumes(NEW_ONE), NEW_ONE)
      skipPermissions = false
      see('/fork it', await tab.forks(NEW_ONE, FORK_OF_THE_NEW_ONE), FORK_OF_THE_NEW_ONE)
      conversations.set(B, ASKS)
      see('/resume a stranger', await tab.resumes(B), B)
      expect(seen).toEqual([
        ['/new', 'bypass', 'bypass'],
        ['/resume the old one', 'prompting', 'default'],
        ['/fork it', 'prompting', 'default'],
        ['/resume the new one', 'bypass', 'bypass'],
        ['/fork it', 'bypass', 'bypass'],
        ['/resume a stranger', 'prompting', 'default']
      ])
      expect([A, ANOTHER, NEW_ONE, B].flatMap(tab.changedLater)).toEqual([])
    }
  )

  it.each(
    PLACES.flatMap((place) => [
      {
        place,
        atTheNew: 'on',
        flipped: 'off',
        runsWith: UNASKED,
        counts: 'bypass',
        kept: 'bypass'
      },
      {
        place,
        atTheNew: 'off',
        flipped: 'on',
        runsWith: limitsIn(THE_ACCOUNT_SAYS),
        counts: 'prompting',
        kept: 'default'
      }
    ])
  )(
    'on $place, Skip permission prompts flipped $flipped while Codex still opens the new one changes nothing about it: typed with the switch $atTheNew, it counts as $counts and is kept as $kept',
    async ({ place, atTheNew, runsWith, counts, kept }) => {
      const cwd = everythingIsOn(place, { account: THE_ACCOUNT_SAYS })
      const tab = await anOldConversationOpenedAgain(place, cwd, { madeUnasked: false })
      skipPermissions = atTheNew === 'on'
      await tab.starts(NEW_ONE, NAMES_NOTHING, () => (skipPermissions = !skipPermissions))
      expect([
        conversations.get(NEW_ONE),
        tab.permissionClass(),
        tab.aResumeKeeps(NEW_ONE)
      ]).toEqual([runsWith, counts, kept])
    }
  )

  it.each(
    PLACES.flatMap((place) => [
      { place, where: 'a new tab', after: ['prompting', 'prompting', 'prompting', 'prompting'] },
      {
        place,
        where: 'a tab that opened an old conversation again',
        after: ['bypass', 'bypass', 'prompting', 'bypass']
      }
    ])
  )(
    'on $place, in $where, Full Access picked and /new, then asking and Full Access again picked in it, count as $after',
    async ({ place, where, after }) => {
      const cwd = everythingIsOn(place, { account: THE_ACCOUNT_SAYS })
      const tab =
        where === 'a new tab'
          ? inTheTab((await sessions.launch({ kind: 'codex', cwd })).id, place)
          : await anOldConversationOpenedAgain(place, cwd, { madeUnasked: false })
      if (where === 'a new tab') await tab.starts(A)
      const seen: string[] = []
      tab.thePersonPicks(UNASKED)
      seen.push(tab.permissionClass())
      await tab.starts(NEW_ONE, whatTheScreenNames('0.180.0', UNASKED))
      seen.push(tab.permissionClass())
      for (const pick of [ASKS, UNASKED]) {
        tab.thePersonPicks(pick, NEW_ONE)
        seen.push(tab.permissionClass())
      }
      expect(seen).toEqual(after)
    }
  )

  it.each(
    PLACES.flatMap((place) =>
      ['/resume of another', '/fork of it'].flatMap((elsewhere) => [
        { place, elsewhere, one: 'an old conversation that never asks', kept: 'bypass' },
        { place, elsewhere, one: 'one started with a picked Full Access', kept: 'default' }
      ])
    )
  )(
    'on $place, $one still never asks once /resume brings it back after a $elsewhere, and Koloft keeps it as $kept',
    async ({ place, elsewhere, one, kept }) => {
      const cwd = everythingIsOn(place, { account: THE_ACCOUNT_SAYS })
      const picked = one === 'one started with a picked Full Access'
      const tab = await anOldConversationOpenedAgain(place, cwd, { madeUnasked: !picked })
      if (picked) {
        tab.thePersonPicks(UNASKED)
        await tab.starts(NEW_ONE, whatTheScreenNames('0.180.0', UNASKED))
      }
      const it = picked ? NEW_ONE : A
      conversations.set(B, ASKS)
      await (elsewhere === '/fork of it' ? tab.forks(it, ANOTHER) : tab.resumes(B))
      expect(tab.permissionClass()).toBe(elsewhere === '/fork of it' ? 'bypass' : 'prompting')
      await tab.resumes(it)
      expect([tab.permissionClass(), tab.aResumeKeeps(it)]).toEqual(['bypass', kept])
    }
  )

  // CODEX§11
  it.each(
    PLACES.flatMap((place) => [
      { place, madeUnasked: true, server: 'never asks', counts: 'bypass' },
      { place, madeUnasked: false, server: 'asks', counts: 'prompting' }
    ])
  )(
    'on $place, a conversation from elsewhere that /resume opens with no sandbox though it asks, in a tab whose server $server, counts as $counts and is kept as one that asks',
    async ({ place, madeUnasked, counts }) => {
      const cwd = everythingIsOn(place, { account: THE_ACCOUNT_SAYS })
      const tab = await anOldConversationOpenedAgain(place, cwd, { madeUnasked })
      conversations.set(B, { approval: 'on-request', sandbox: 'danger-full-access' })
      await tab.resumes(B)
      expect([tab.permissionClass(), tab.aResumeKeeps(B)]).toEqual([counts, 'default'])
    }
  )

  // CODEX§11
  it.each(
    PLACES.flatMap((place) => [
      { place, madeUnasked: true, picked: false, names: 'what it was started with' },
      { place, madeUnasked: true, picked: true, names: 'nothing' },
      { place, madeUnasked: false, picked: false, names: 'nothing' }
    ])
  )(
    'on $place, one that asks, started in a tab whose server never asks: $madeUnasked, with something picked in it since: $picked, is opened again and forked with a request that names $names',
    async ({ place, madeUnasked, picked, names }) => {
      const cwd = everythingIsOn(place, { account: THE_ACCOUNT_SAYS })
      const tab = await anOldConversationOpenedAgain(place, cwd, { madeUnasked })
      await tab.starts(NEW_ONE)
      if (picked) tab.thePersonPicks(ASKS, NEW_ONE)
      const its =
        names === 'nothing'
          ? NAMES_NO_LIMITS
          : { approvalPolicy: 'never', sandbox: 'workspace-write', permissions: null }
      expect(await tab.resumes(NEW_ONE)).toMatchObject(its)
      await tab.resumes(A)
      expect(await tab.resumes(NEW_ONE)).toMatchObject(its)
      expect(await tab.forks(NEW_ONE, ANOTHER)).toMatchObject(its)
      expect(await tab.resumes(ANOTHER)).toMatchObject(its)
      expect(await tab.resumes(A)).toMatchObject(NAMES_NO_LIMITS)
    }
  )

  it.each(
    PLACES.flatMap((place) => [
      { place, old: 'that never asks', pick: undefined, counts: 'bypass', kept: 'bypass' },
      {
        place,
        old: 'that never asked until the person picked asking in it',
        pick: ASKS,
        counts: 'prompting',
        kept: 'default'
      }
    ])
  )(
    'on $place, /resume back to an old conversation $old counts as $counts again, and Koloft keeps it as $kept for the next time it is opened',
    async ({ place, pick, counts, kept }) => {
      const cwd = everythingIsOn(place, { account: THE_ACCOUNT_SAYS })
      const tab = await anOldConversationOpenedAgain(place, cwd, { madeUnasked: true })
      if (pick) tab.thePersonPicks(pick)
      await tab.starts(NEW_ONE, whatTheScreenNames('0.180.0', pick))
      expect(tab.permissionClass()).toBe('prompting')
      await tab.resumes(A)
      expect([tab.permissionClass(), tab.aResumeKeeps(A)]).toEqual([counts, kept])
    }
  )

  it.each(
    TABS_THAT_NEVER_ASK.flatMap((tab) =>
      [
        { does: ['asking', '/fork', 'Full Access'], kept: 'default', other: 'default' },
        { does: ['asking', '/new'], kept: 'default', other: 'default' },
        { does: ['asking', '/resume of another'], kept: 'default', other: 'default' },
        { does: ['asking', 'Full Access', '/new'], kept: 'bypass', other: 'bypass' },
        { does: ['/fork', 'asking'], kept: 'bypass', other: 'default' },
        { does: ['/resume of another', 'Full Access'], kept: 'bypass', other: 'default' }
      ].map((row) => ({ ...tab, ...row, did: row.does.join(', ') }))
    )
  )(
    'on $place, in $where, a conversation that never asks, then “$did” and /resume back to it: a later Koloft finds it kept as $kept, and the other one as $other',
    async ({ place, where, does, kept, other }) => {
      const cwd = everythingIsOn(place, { account: THE_ACCOUNT_SAYS })
      const tab = await aConversationThatNeverAsksIn(where, place, cwd)
      conversations.set(ANOTHER, ASKS)
      let onScreen = A
      let picked = UNASKED
      for (const step of does) {
        if (step.startsWith('/')) onScreen = ANOTHER
        if (step === '/fork') await tab.forks(A, ANOTHER)
        else if (step === '/new') await tab.starts(ANOTHER, whatTheScreenNames('0.180.0', picked))
        else if (step === '/resume of another') await tab.resumes(ANOTHER)
        else tab.thePersonPicks((picked = step === 'asking' ? ASKS : UNASKED), onScreen)
      }
      await tab.resumes(A)

      await koloftIsClosedAndOpened(place)
      const keeps = (id: string): unknown =>
        sessions.permissionAResumeKeeps(codexSessionKeyOn(place, id))
      expect({ kept: keeps(A), other: keeps(ANOTHER) }).toEqual({ kept, other })
    }
  )

  it.each(PLACES)(
    'on %s, in a new tab that asks, asking and Full Access picked in one that never asks, which /resume opened, leave that one kept as it was, and a /new after them is kept as one that asks',
    async (place) => {
      const cwd = everythingIsOn(place, { account: THE_ACCOUNT_SAYS })
      const first = await aConversationThatNeverAsksIn('a new tab', place, cwd)
      await sessions.stop(first.id)
      skipPermissions = false
      const tab = inTheTab((await sessions.launch({ kind: 'codex', cwd })).id, place)
      await tab.starts(ANOTHER)
      await tab.resumes(A)
      for (const pick of [ASKS, UNASKED]) tab.thePersonPicks(pick)
      expect(tab.aResumeKeeps(A)).toBe('bypass')
      await tab.starts(NEW_ONE, whatTheScreenNames('0.180.0', UNASKED))
      expect(tab.aResumeKeeps(NEW_ONE)).toBe('default')
    }
  )

  // CODEX§11
  const NEVER_IN_A_SANDBOX_AS_0_161_0_ANSWERS: RunsWith = {
    approval: 'never',
    sandbox: 'workspace-write'
  }

  it.each(
    PLACES.flatMap((place) => [
      { place, answers: ASKS, counts: 'prompting', kept: 'default' },
      { place, answers: UNASKED, counts: 'bypass', kept: 'bypass' },
      { place, answers: NEVER_IN_A_SANDBOX_AS_0_161_0_ANSWERS, counts: 'bypass', kept: 'bypass' }
    ])
  )(
    'on $place, a conversation saved as one that never asks, opened again from its row, where Codex answers $answers.approval / $answers.sandbox: it and a /fork of it count as $counts, and a later Koloft finds both kept as $kept',
    async ({ place, answers, counts, kept }) => {
      const cwd = everythingIsOn(place, { account: THE_ACCOUNT_SAYS })
      await aConversationThatNeverAsksIn('a new tab', place, cwd)
      conversations.set(A, answers)
      await koloftIsClosedAndOpened(place)
      const sessionId = codexSessionKeyOn(place, A)
      expect(sessions.permissionAResumeKeeps(sessionId)).toBe('bypass')

      const tab = inTheTab((await sessions.resume({ sessionId, cwd })).id, place)
      await tab.resumes(A)
      const itCounts = tab.permissionClass()
      await tab.forks(A, ANOTHER)
      expect([itCounts, tab.permissionClass()]).toEqual([counts, counts])

      await koloftIsClosedAndOpened(place)
      const keeps = (id: string): unknown =>
        sessions.permissionAResumeKeeps(codexSessionKeyOn(place, id))
      expect([keeps(A), keeps(ANOTHER)]).toEqual([kept, kept])
    }
  )

  it.each([
    'the person picks asking in the tab it was launched in',
    'Codex answers its resume that it asks',
    'the person picks asking in the tab it was resumed in'
  ])(
    'the butler’s own conversation, launched to never ask, is still kept as such once %s, since Koloft would drop it otherwise',
    async (what) => {
      const cwd = everythingIsOn('this Mac', { account: THE_ACCOUNT_SAYS })
      const butler = { cwd, conductor: true, permission: 'bypass' } as const
      const first = await sessions.launch({ kind: 'codex', ...butler })
      const launched = inTheTab(first.id, 'this Mac')
      await launched.starts(A, whatTheScreenNames('0.180.0', UNASKED))
      if (what.endsWith('launched in')) launched.thePersonPicks(ASKS)
      expect(launched.aResumeKeeps(A)).toBe('bypass')
      if (what.startsWith('Codex answers')) conversations.set(A, ASKS)
      await sessions.stop(first.id)

      const { id } = await sessions.resume({ sessionId: codexSessionKey(A), ...butler })
      const resumed = inTheTab(id, 'this Mac')
      await resumed.resumes(A)
      if (what.endsWith('resumed in')) resumed.thePersonPicks(ASKS)
      expect(resumed.aResumeKeeps(A)).toBe('bypass')
    }
  )

  const NAMES_NO_LIMITS = { approvalPolicy: null, sandbox: null, permissions: null }
  const FORK_OF_THE_NEW_ONE = '66666666-6666-4666-8666-666666666666'

  it.each(PLACES)(
    'on %s, the one Codex names a conversation in goes as the screen sent it, and changes nothing about the tab',
    async (place) => {
      const cwd = everythingIsOn(place, { account: THE_ACCOUNT_SAYS })
      skipPermissions = true
      const tab = await anOldConversationOpenedAgain(place, cwd, { madeUnasked: false })
      const title = {
        ...NAMES_NOTHING,
        approvalPolicy: 'never',
        permissions: ':read-only',
        ephemeral: true
      }
      expect(await tab.starts(ANOTHER, title)).toEqual({ cwd: repo, ...title })
      expect(tab.permissionClass()).toBe('prompting')
    }
  )

  // ADR-0069
  describe('in a project whose own settings let Codex do more and nobody said yes to', () => {
    beforeEach(() => {
      deps.projectSettings = { agreedTo: () => 'not answered', ask: vi.fn() }
    })

    it.each(
      PLACES.flatMap((place) => [
        {
          place,
          typed: 'right after the tab opened',
          waitedMs: 0,
          pick: undefined,
          gets: 'the account says'
        },
        {
          place,
          typed: 'a minute later',
          waitedMs: 60_000,
          pick: undefined,
          gets: 'the account says'
        },
        {
          place,
          typed: 'after asking was picked with /permissions',
          waitedMs: 0,
          pick: ASKS,
          gets: 'the person picked'
        },
        {
          place,
          typed: 'after Full Access was picked with /permissions',
          waitedMs: 0,
          pick: UNASKED,
          gets: 'the person picked'
        }
      ])
    )(
      'on $place, typed $typed, it runs without the project’s settings and with what $gets while the switch is off, though the old one never asks',
      async ({ place, waitedMs, pick }) => {
        const cwd = everythingIsOn(place, { account: THE_ACCOUNT_SAYS, project: FULL_ACCESS })
        const tab = await anOldConversationOpenedAgain(place, cwd, { madeUnasked: true })
        const openedAt = Date.now()
        vi.spyOn(Date, 'now').mockReturnValue(openedAt + waitedMs)
        if (pick) tab.thePersonPicks(pick)
        expect(await tab.starts(NEW_ONE, whatTheScreenNames('0.180.0', pick))).toMatchObject({
          config: { projects: { [repo]: { trust_level: 'untrusted' } } },
          developerInstructions: expect.stringContaining('are off in this session')
        })
        expect(conversations.get(NEW_ONE)).toEqual(pick ?? limitsIn(THE_ACCOUNT_SAYS))
        expect(tab.permissionClass()).toBe(pick === UNASKED ? 'bypass' : 'prompting')
        await everyMockHasAnswered()
        expect(tab.changedLater(NEW_ONE)).toEqual([])
      }
    )

    it.each(
      PLACES.flatMap((place) => [
        { place, because: 'the account said so', account: FULL_ACCESS, pick: undefined },
        { place, because: 'the person picked it', account: THE_ACCOUNT_SAYS, pick: UNASKED }
      ])
    )(
      'on $place, one that never asked because $because, with the switch off, runs without the project’s settings and names no permission once it is opened again later',
      async ({ place, account, pick }) => {
        const cwd = everythingIsOn(place, { account })
        const tab = await anOldConversationOpenedAgain(place, cwd, { madeUnasked: false })
        if (pick) tab.thePersonPicks(pick)
        await tab.starts(NEW_ONE, whatTheScreenNames('0.180.0', pick))
        expect(conversations.get(NEW_ONE)).toEqual(UNASKED)
        expect(tab.aResumeKeeps(NEW_ONE)).toBe('default')
        await sessions.stop(tab.id)

        projectsSay(
          { [repo]: FULL_ACCESS },
          {
            mine: THE_ACCOUNT_SAYS,
            onAMachineWhoseOwnSays: place === 'a machine' ? FULL_ACCESS : undefined
          }
        )
        await sessions.resume({ sessionId: codexSessionKeyOn(place, NEW_ONE), cwd })
        const { configOverrides = [] } = transports.at(-1)!.options
        expect(configOverrides).toContainEqual(expect.stringMatching(/^projects=.*untrusted/))
        expect(configOverrides.filter((l) => /^(approval_policy|sandbox_mode)=/.test(l))).toEqual(
          []
        )
      }
    )

    it.each(
      TABS_THAT_NEVER_ASK.flatMap((tab) =>
        ['it', 'a /fork of it'].flatMap((opened) => [
          { ...tab, opened, picked: 'asking', picks: [ASKS], held: true, counts: 'prompting' },
          { ...tab, opened, picked: 'nothing', picks: [], held: false, counts: 'bypass' },
          {
            ...tab,
            opened,
            picked: 'asking, then Full Access,',
            picks: [ASKS, UNASKED],
            held: false,
            counts: 'bypass'
          }
        ])
      )
    )(
      'on $place, a conversation that never asks, with $picked picked with /permissions in $where: once Koloft was closed and $opened is opened from its row, the project’s settings are held back: $held, and it counts as $counts',
      async ({ place, where, opened, picks, held, counts }) => {
        const cwd = everythingIsOn(place, { account: THE_ACCOUNT_SAYS, project: FULL_ACCESS })
        const tab = await aConversationThatNeverAsksIn(where, place, cwd)
        for (const pick of picks) tab.thePersonPicks(pick)
        const row = opened === 'it' ? A : ANOTHER
        if (row === ANOTHER) await tab.forks(A, ANOTHER)

        await koloftIsClosedAndOpened(place)
        const { id } = await sessions.resume({ sessionId: codexSessionKeyOn(place, row), cwd })
        const again = inTheTab(id, place)
        await again.resumes(row)
        const { configOverrides = [] } = transports.at(-1)!.options
        expect({
          held: configOverrides.some((l) => /^projects=.*untrusted/.test(l)),
          counts: again.permissionClass()
        }).toEqual({ held, counts })
      }
    )

    it.each(PLACES)(
      'on %s, the old one that never asks still never asks once /resume brings it back',
      async (place) => {
        const cwd = everythingIsOn(place, { account: THE_ACCOUNT_SAYS, project: FULL_ACCESS })
        const tab = await anOldConversationOpenedAgain(place, cwd, { madeUnasked: true })
        await tab.starts(NEW_ONE)
        await tab.resumes(A)
        await everyMockHasAnswered()
        expect(tab.changedLater(A)).toEqual([])
        expect(tab.permissionClass()).toBe('bypass')
      }
    )

    it.each(
      PLACES.flatMap((place) => [
        { place, says: 'nothing', account: {}, neverTrusted: true, approval: 'untrusted' },
        { place, says: 'nothing', account: {}, neverTrusted: false, approval: 'on-request' },
        { place, says: 'never', account: THE_ACCOUNT_SAYS, neverTrusted: true, approval: 'never' }
      ])
    )(
      'on $place, after an old conversation that never asks, with the switch off, an account that says $says about when to ask and a folder nobody trusted: $neverTrusted, it names $approval',
      async ({ place, account, neverTrusted, approval }) => {
        const cwd = everythingIsOn(place, { account, project: FULL_ACCESS, neverTrusted })
        const tab = await anOldConversationOpenedAgain(place, cwd, { madeUnasked: true })
        expect(await tab.starts(NEW_ONE)).toMatchObject({
          approvalPolicy: approval,
          config: { projects: { [repo]: { trust_level: 'untrusted' } } }
        })
      }
    )

    it.each(PLACES)(
      'on %s, a pick made before /resume opened another conversation no longer counts: full access the screen then names for a /new is the project’s, and is taken out',
      async (place) => {
        const cwd = everythingIsOn(place, { account: THE_ACCOUNT_SAYS, project: FULL_ACCESS })
        const tab = await anOldConversationOpenedAgain(place, cwd, { madeUnasked: false })
        tab.thePersonPicks(UNASKED)
        conversations.set(B, ASKS)
        await tab.resumes(B)
        await tab.starts(NEW_ONE, whatTheScreenNames('0.161.0', UNASKED))
        expect(conversations.get(NEW_ONE)).toEqual(limitsIn(THE_ACCOUNT_SAYS))
        expect(tab.permissionClass()).toBe('prompting')
      }
    )

    it.each(
      PLACES.flatMap((place) =>
        ['a /fork of it', 'its screen that connects again', '/resume after another /new'].flatMap(
          (openedBy) => [
            { place, openedBy, from: 'a picked Full Access', pick: UNASKED, counts: 'bypass' },
            { place, openedBy, from: 'the project alone', pick: undefined, counts: 'prompting' }
          ]
        )
      )
    )(
      'on $place, a conversation opened by $openedBy with full access it has from $from counts as $counts, and Koloft asks Codex for less only where nobody picked it',
      async ({ place, openedBy, pick, counts }) => {
        const cwd = everythingIsOn(place, { account: THE_ACCOUNT_SAYS, project: FULL_ACCESS })
        const tab = await anOldConversationOpenedAgain(place, cwd, { madeUnasked: false })
        if (pick) tab.thePersonPicks(pick)
        await tab.starts(NEW_ONE, whatTheScreenNames('0.180.0', pick))
        conversations.set(NEW_ONE, UNASKED)
        let opened = NEW_ONE
        if (openedBy === 'a /fork of it') await tab.forks(NEW_ONE, (opened = ANOTHER))
        else {
          if (openedBy === '/resume after another /new')
            await tab.starts(ANOTHER, whatTheScreenNames('0.180.0', pick))
          await tab.resumes(NEW_ONE)
        }
        await everyMockHasAnswered()
        expect(tab.changedLater(opened).length > 0).toBe(!pick)
        expect(tab.permissionClass()).toBe(counts)
      }
    )

    it.each(
      PLACES.flatMap((place) =>
        [
          'a new tab',
          'a tab that opened an old conversation again',
          'a tab that opened one that never asks again'
        ].map((where) => ({ place, where }))
      )
    )(
      'on $place, in $where, Full Access picked in one conversation is none in another that /resume opens and that has it from the project: Koloft asks Codex for less there',
      async ({ place, where }) => {
        const cwd = everythingIsOn(place, { account: THE_ACCOUNT_SAYS, project: FULL_ACCESS })
        const tab =
          where === 'a new tab'
            ? inTheTab((await sessions.launch({ kind: 'codex', cwd })).id, place)
            : await anOldConversationOpenedAgain(place, cwd, {
                madeUnasked: where.includes('never asks')
              })
        if (where === 'a new tab') await tab.starts(A)
        tab.thePersonPicks(UNASKED)
        conversations.set(B, UNASKED)
        await tab.resumes(B)
        await everyMockHasAnswered()
        expect(tab.changedLater(B)).toHaveLength(1)
        expect(tab.permissionClass()).toBe('prompting')
      }
    )

    it.each(
      PLACES.flatMap((place) => [
        { place, picked: 'asking', pick: ASKS, held: true, kept: 'default' },
        { place, picked: 'Full Access', pick: UNASKED, held: false, kept: 'bypass' },
        { place, picked: 'nothing', pick: undefined, held: false, kept: 'bypass' }
      ])
    )(
      'on $place, with the switch on, after an old conversation that never asks and with $picked picked with /permissions, it runs without the project’s settings and the person is asked about them: $held, and Koloft keeps it as $kept',
      async ({ place, pick, held, kept }) => {
        const cwd = everythingIsOn(place, { account: THE_ACCOUNT_SAYS, project: FULL_ACCESS })
        skipPermissions = true
        const tab = await anOldConversationOpenedAgain(place, cwd, { madeUnasked: true })
        if (pick) tab.thePersonPicks(pick)
        const request = await tab.starts(NEW_ONE, whatTheScreenNames('0.180.0', pick))
        expect({
          held: 'config' in request && 'developerInstructions' in request,
          asked: vi.mocked(deps.projectSettings.ask).mock.calls.length > 0,
          kept: tab.aResumeKeeps(NEW_ONE)
        }).toEqual({ held, asked: held, kept })
        expect(conversations.get(NEW_ONE)).toEqual(pick ?? UNASKED)
      }
    )

    it.each(
      PLACES.flatMap((place) => [
        { place, server: 'loads the project', madeUnasked: true, still: false },
        { place, server: 'started without the project', madeUnasked: false, still: true }
      ])
    )(
      'on $place, once /resume opens a conversation that never asks in a tab whose server $server, the hooks still say the project is off: $still',
      async ({ place, madeUnasked, still }) => {
        const cwd = everythingIsOn(place, { account: THE_ACCOUNT_SAYS, project: FULL_ACCESS })
        const tab = await anOldConversationOpenedAgain(place, cwd, { madeUnasked })
        const theHooksSayItIsOff = (): boolean =>
          sessions.toldBesidesTheWorkspace(tab.id).join('').includes('are off in this session')
        let neverAsks = A
        if (!madeUnasked) {
          skipPermissions = true
          await tab.starts(ANOTHER)
          skipPermissions = false
          neverAsks = ANOTHER
        }
        await tab.starts(NEW_ONE)
        expect(theHooksSayItIsOff()).toBe(true)
        await tab.resumes(neverAsks)
        expect(tab.permissionClass()).toBe('bypass')
        expect(theHooksSayItIsOff()).toBe(still)
      }
    )

    it.each(PLACES)(
      'on %s, in a tab that itself started held back, it never asks once the switch is on',
      async (place) => {
        const cwd = everythingIsOn(place, { account: THE_ACCOUNT_SAYS, project: FULL_ACCESS })
        const tab = await anOldConversationOpenedAgain(place, cwd, { madeUnasked: false })
        skipPermissions = true
        await tab.starts(NEW_ONE)
        expect(conversations.get(NEW_ONE)).toEqual(UNASKED)
        expect(tab.permissionClass()).toBe('bypass')
      }
    )

    it.each(
      PLACES.flatMap((place) =>
        (['0.180.0', '0.161.0'] as const).flatMap((version) =>
          ['a new tab', 'a tab that opened an old conversation again'].flatMap((where) =>
            [UNASKED, ASKS].map((pick) => ({ place, version, where, pick }))
          )
        )
      )
    )(
      'on $place, in $where, $pick.sandbox the person picked with /permissions stays in the next conversation, though the project asks for full access too (screen $version)',
      async ({ place, version, where, pick }) => {
        const project = { ...FULL_ACCESS, default_permissions: ':danger-full-access' }
        const cwd = everythingIsOn(place, { account: A_STRICTER_PROJECT, project })
        const tab =
          where === 'a new tab'
            ? inTheTab((await sessions.launch({ kind: 'codex', cwd })).id, place)
            : await anOldConversationOpenedAgain(place, cwd, { madeUnasked: false })
        if (where === 'a new tab') bind(transports.length - 1)
        tab.thePersonPicks(pick)
        for (const id of [NEW_ONE, ANOTHER]) {
          const named = whatTheScreenNames(version, pick)
          expect(await tab.starts(id, named)).toMatchObject(named)
          expect(conversations.get(id)).toEqual(pick)
        }
      }
    )
  })

  it.each(PLACES)(
    'on %s, in a tab that started with a new conversation, the next one still goes as the screen names it, whatever the switch says by then',
    async (place) => {
      const cwd = everythingIsOn(place, { account: THE_ACCOUNT_SAYS })
      skipPermissions = true
      const { id } = await sessions.launch({ kind: 'codex', cwd })
      const tab = inTheTab(id, place)
      bind(transports.length - 1)
      skipPermissions = false
      const named = { ...NAMES_NOTHING, approvalPolicy: 'never', sandbox: 'danger-full-access' }
      expect(await tab.starts(NEW_ONE, named)).toMatchObject({
        approvalPolicy: 'never',
        sandbox: 'danger-full-access',
        permissions: null
      })
      expect(tab.permissionClass()).toBe('bypass')
    }
  )
})

// ADR-0062 CODEX§47
describe('a Codex tab on this Mac that runs on without Koloft', () => {
  const KEPT = {
    relayDir: '/kept/relay',
    server: { pid: 4242, started: 'Mon Dec 21 10:00:00 2026', port: 4321, token: 'tok', owned: [] }
  }
  const MENU = ["Couldn't reconnect to the app server", '› 1. Try again', '  2. Exit']
  const NEW_ONE = '33333333-3333-4333-8333-333333333333'

  beforeEach(() => {
    mocks.create.mockImplementation(async (options: CodexTransportOptions) => {
      const stop = vi.fn(async () => {})
      const request = vi.fn(async () => ({}))
      const answer = vi.fn()
      const letHeldFramesGo = vi.fn()
      transports.push({ options, stop, request, answer, letHeldFramesGo })
      return {
        url: 'unix:///kept/relay/rpc.sock',
        relayDir: KEPT.relayDir,
        kept: () => KEPT,
        stop,
        request,
        answer,
        letHeldFramesGo
      }
    })
    Object.assign(deps.pty, { listenFor: vi.fn(), noteAgentFacts: vi.fn() })
  })

  it('starts its server to outlive Koloft, behind a screen that ends that server once the screen ends, in a terminal that rests by what it hears', async () => {
    await sessions.launch({ kind: 'codex', cwd: repo })
    expect(transports[0].options.outlivesKoloft).toBe(true)
    const [opened] = vi.mocked(deps.pty.create).mock.calls[0]
    expect(opened.executable).toBe('/bin/sh')
    expect(opened.argv?.slice(2, 4)).toEqual(['sh', path.join(KEPT.relayDir, 'server.pid')])
    expect(opened.argv).toEqual(expect.arrayContaining(['--remote', 'unix:///kept/relay/rpc.sock']))
    expect(opened.outlivesKoloft?.(opened.id!)).toMatchObject({ restsWhen: 'by-what-it-hears' })
    bind()
    expect(sessions.list()[0].runsOnWithoutKoloft).toBeUndefined()
  })

  const LISTENS_TO_ITS_SERVER = expect.objectContaining({
    url: 'ws://127.0.0.1:4321',
    headers: { authorization: 'Bearer tok' }
  })

  const listenedTo = (tabId: string): string[] =>
    vi
      .mocked(deps.pty.listenFor)
      .mock.calls.filter(([tab]) => tab === tabId)
      .map(([, listening]) => {
        const thread = /"threadId":"([^"]+)"/.exec(JSON.stringify(listening).replace(/\\"/g, '"'))
        return thread?.[1] ?? ''
      })

  it('once its thread binds, before any turn, and again as a turn of it starts, has its terminal listen to that thread on the server it runs on, with the server’s token; a turn of another thread asks for nothing', async () => {
    const launched = await sessions.launch({ kind: 'codex', cwd: repo })
    bind()
    expect(deps.pty.listenFor).toHaveBeenCalledWith(launched.id, LISTENS_TO_ITS_SERVER)
    expect(listenedTo(launched.id)).toEqual([A])
    const receive = transports[0].options.onFrame
    receive('server', { method: 'turn/started', params: { threadId: B, turn: { id: 't0' } } })
    expect(listenedTo(launched.id)).toEqual([A])
    receive('server', { method: 'turn/started', params: { threadId: A, turn: { id: 't1' } } })
    expect(listenedTo(launched.id)).toEqual([A, A])
  })

  it('after /clear, has its terminal listen to the new thread once it binds, before its first turn', async () => {
    const launched = await sessions.launch({ kind: 'codex', cwd: repo })
    bind()
    bind(0, B, repo, 2, 'thread/start')
    expect(listenedTo(launched.id).at(-1)).toBe(B)
  })

  it('the next Koloft has a taken-back tab listen to its thread once the screen is back on it, with no turn since', async () => {
    const back = await keepQuitThenTakeBack()
    try {
      vi.mocked(deps.pty.listenFor).mockClear()
      bind(transports.length - 1, A, repo, 1, 'thread/resume')
      expect(deps.pty.listenFor).toHaveBeenCalledWith(back.tabId, LISTENS_TO_ITS_SERVER)
      expect(listenedTo(back.tabId)).toEqual([A])
    } finally {
      await back.next.stopAll(A_QUIT_THAT_KEEPS_THEM)
    }
  })

  // CODEX§17
  it('the next Koloft starts none of the messages that wait in a tab whose Codex kept running, once the screen is back on its thread', async () => {
    const back = await keepQuitThenTakeBack()
    try {
      bind(transports.length - 1, A, repo, 1, 'thread/resume')
      const asked = askedOf(back.taken())
      expect(asked).toContain('thread/backgroundTerminals/list')
      expect(asked).not.toContain('thread/queue/start')
    } finally {
      await back.next.stopAll(A_QUIT_THAT_KEEPS_THEM)
    }
  })

  // ADR-0065 CODEX§11
  it.each([
    { leftBy: 'this Koloft', account: 'nothing', sent: 'user' },
    { leftBy: 'an older Koloft', account: 'nothing', sent: 'user' },
    { leftBy: 'an older Koloft', account: 'auto_review', sent: 'nothing' }
  ] as const)(
    'in a tab $leftBy left running, whose account says $account about who approves, the next Koloft sends $sent, once, the moment the screen shows an old conversation where a model approves or /new starts one',
    async ({ leftBy, account, sent }) => {
      theAccountSays(account === 'nothing' ? {} : { approvals_reviewer: account })
      const { next } = await keepQuitThenTakeBack(undefined, {
        byAnOlderKoloft: leftBy === 'an older Koloft'
      })
      try {
        for (let time = 0; time < 2; time++) {
          opensWithAnApprover(B, 'auto_review')
          opensWithAnApprover(NEW_ONE, 'auto_review', { method: 'thread/start' })
          expect(settingsKoloftSent()).toEqual(
            sent === 'user' ? [toThePerson(B), toThePerson(NEW_ONE)] : []
          )
          await everyMockHasAnswered()
        }
      } finally {
        await next.stopAll(A_QUIT_THAT_KEEPS_THEM)
      }
    }
  )

  // ADR-0065 CODEX§11
  it('“Approve for me” picked in a tab before Koloft restarts under it still counts after: the model its screen names for a /new there stays, also when that conversation is resumed later', async () => {
    const { next, tabId } = await keepQuitThenTakeBack(() => thePersonPicksTheModelIn(A))
    try {
      opensWithAnApprover(A, 'auto_review')
      opensWithAnApprover(NEW_ONE, 'auto_review', {
        method: 'thread/start',
        theScreenNamesIt: true
      })
      expect(settingsKoloftSent()).toEqual([])

      await next.stop(tabId)
      vi.spyOn(next['program'], 'availability').mockResolvedValue({ id: 'codex', available: true })
      await next.resume({ sessionId: codexSessionKey(NEW_ONE), cwd: repo })
      opensWithAnApprover(NEW_ONE, 'auto_review')
      expect(askedOf(transports.at(-1)!)).toContain('thread/backgroundTerminals/list')
      expect(settingsKoloftSent()).toEqual([])
    } finally {
      await next.stopAll(A_QUIT_THAT_KEEPS_THEM)
    }
  })

  // ADR-0065 CODEX§11
  it.each([
    {
      gets: 'what the account says',
      leftBy: 'this Koloft',
      openedAgainWith: 'bypass',
      now: 'off',
      picked: undefined,
      runsWith: { approvalPolicy: 'on-request', sandbox: 'workspace-write', permissions: null },
      permissionClass: 'prompting'
    },
    {
      gets: 'what the account says',
      leftBy: 'a Koloft that did not note yet what it had opened',
      openedAgainWith: 'bypass',
      now: 'off',
      picked: undefined,
      runsWith: { approvalPolicy: 'on-request', sandbox: 'workspace-write', permissions: null },
      permissionClass: 'prompting'
    },
    {
      gets: 'never ask',
      leftBy: 'this Koloft',
      openedAgainWith: 'default',
      now: 'on',
      picked: undefined,
      runsWith: { approvalPolicy: 'never', sandbox: 'danger-full-access', permissions: null },
      permissionClass: 'bypass'
    },
    {
      gets: 'the asking the person picked there with /permissions before the restart',
      leftBy: 'this Koloft',
      openedAgainWith: 'default',
      now: 'on',
      picked: {
        approvalPolicy: 'on-request',
        approvalsReviewer: 'user',
        permissions: ':workspace'
      },
      runsWith: { approvalPolicy: 'on-request', sandbox: null, permissions: ':workspace' },
      permissionClass: 'prompting'
    }
  ] as const)(
    'in a tab that had opened an old conversation again (kept as $openedAgainWith) and $leftBy left running, with Skip permission prompts now $now, /new gets $gets, and /resume back to the old one makes it count as before',
    async ({ leftBy, openedAgainWith, now, picked, runsWith, permissionClass }) => {
      projectsSay({}, { mine: { approval_policy: 'on-request', sandbox_mode: 'workspace-write' } })
      deps.skipPermissions = () => now === 'on'
      const { next, tabId, taken } = await keepQuitThenTakeBack(
        (receive) =>
          picked &&
          receive('client', {
            id: 'pick',
            method: 'thread/settings/update',
            params: { threadId: A, sandboxPolicy: null, ...picked }
          }),
        { openedAgainWith, byAnOlderKoloft: leftBy !== 'this Koloft' }
      )
      try {
        bind(transports.length - 1, A, repo, 1, 'thread/resume')
        const { beforeAThreadOpens, onFrame } = taken().options
        const nothing = { approvalPolicy: null, approvalsReviewer: null, permissions: null }
        const sent = { ...nothing, sandbox: null, ...picked }
        expect(await beforeAThreadOpens!('thread/start', sent)).toMatchObject(runsWith)
        onFrame('client', { id: 'new', method: 'thread/start', params: sent })
        onFrame('server', {
          id: 'new',
          result: {
            thread: { id: NEW_ONE, cwd: repo, createdAt: 1, status: { type: 'idle' } },
            approvalPolicy: runsWith.approvalPolicy,
            sandbox: { type: permissionClass === 'bypass' ? 'dangerFullAccess' : 'workspaceWrite' }
          }
        })
        expect(next.permissionAResumeKeeps(codexSessionKey(NEW_ONE))).toBe(
          permissionClass === 'bypass' ? 'bypass' : 'default'
        )
        expect(next.launchedBypassingChecks(tabId)).toBe(permissionClass === 'bypass')

        const back = { cwd: repo, threadId: A, approvalPolicy: null, sandbox: null }
        expect(await beforeAThreadOpens!('thread/resume', back)).toMatchObject(back)
        bind(transports.length - 1, A, repo, 2, 'thread/resume')
        expect(next.launchedBypassingChecks(tabId)).toBe(openedAgainWith === 'bypass')
        expect(next.permissionAResumeKeeps(codexSessionKey(A))).toBe(openedAgainWith)
      } finally {
        await next.stopAll(A_QUIT_THAT_KEEPS_THEM)
      }
    }
  )

  // ADR-0069 CODEX§11
  it.each([
    { from: 'a Full Access the person picked', picked: true, counts: 'bypass' },
    { from: 'a project nobody said yes to', picked: false, counts: 'prompting' }
  ])(
    'the screen of a tab Koloft restarted under opens its conversation again with full access it has from $from: it counts as $counts, and Codex is asked for less only where nobody picked it',
    async ({ picked, counts }) => {
      deps.projectSettings = { agreedTo: () => 'not answered', ask: vi.fn() }
      const unasked = { approval_policy: 'never', sandbox_mode: 'danger-full-access' }
      const asks = { approval_policy: 'on-request', sandbox_mode: 'workspace-write' }
      projectsSay({ [repo]: unasked }, { mine: asks })
      const { next, tabId, taken } = await keepQuitThenTakeBack(
        (receive) =>
          picked &&
          receive('client', {
            id: 'pick',
            method: 'thread/settings/update',
            params: {
              threadId: A,
              approvalPolicy: 'never',
              permissions: ':danger-full-access'
            }
          }),
        { openedAgainWith: 'default' }
      )
      try {
        const { beforeAThreadOpens, onFrame } = taken().options
        const params = await beforeAThreadOpens!('thread/resume', { threadId: A })
        onFrame('client', { id: 'back', method: 'thread/resume', params })
        const thread = { id: A, cwd: repo, createdAt: 1, status: { type: 'idle' } }
        const sandbox = { type: 'dangerFullAccess' }
        onFrame('server', { id: 'back', result: { thread, approvalPolicy: 'never', sandbox } })
        await everyMockHasAnswered()
        expect(settingsKoloftSent(A)).toHaveLength(picked ? 0 : 1)
        expect(next.launchedBypassingChecks(tabId)).toBe(counts === 'bypass')
      } finally {
        await next.stopAll(A_QUIT_THAT_KEEPS_THEM)
      }
    }
  )

  // CODEX§11
  it('one started with /new after an old conversation that never asks is still opened again with what it was started with once Koloft restarted under the tab', async () => {
    projectsSay({}, { mine: { approval_policy: 'on-request', sandbox_mode: 'workspace-write' } })
    const { next, taken } = await keepQuitThenTakeBack(
      async (receive) => {
        const { beforeAThreadOpens } = transports[0].options
        receive('client', { id: 'new', method: 'thread/start', params: {} })
        const params = await beforeAThreadOpens!('thread/start', {})
        const { approvalPolicy } = params as { approvalPolicy: string }
        const thread = { id: NEW_ONE, cwd: repo, createdAt: 1, status: { type: 'idle' } }
        const sandbox = { type: 'workspaceWrite' }
        receive('server', { id: 'new', result: { thread, approvalPolicy, sandbox } })
      },
      { openedAgainWith: 'bypass' }
    )
    try {
      const { beforeAThreadOpens } = taken().options
      expect(await beforeAThreadOpens!('thread/resume', { threadId: NEW_ONE })).toMatchObject({
        approvalPolicy: 'on-request',
        sandbox: 'workspace-write'
      })
      expect(await beforeAThreadOpens!('thread/resume', { threadId: A })).not.toHaveProperty(
        'sandbox'
      )
    } finally {
      await next.stopAll(A_QUIT_THAT_KEEPS_THEM)
    }
  })

  // ADR-0065 CODEX§11
  it.each([
    { restarts: 1, times: 'once' },
    { restarts: 2, times: 'twice' }
  ])(
    'in a tab a Koloft that did not note picks yet left running, taken back $times since, permissions the screen names for a /new are taken as the person’s, also with Skip permission prompts on, until they pick again',
    async ({ restarts }) => {
      deps.skipPermissions = () => true
      const { next, taken } = await keepQuitThenTakeBack(undefined, {
        openedAgainWith: 'bypass',
        byAnOlderKoloft: true,
        restarts
      })
      try {
        const { beforeAThreadOpens, onFrame } = taken().options
        const named = (permissions: string | null): object => ({
          approvalPolicy: permissions && 'on-request',
          approvalsReviewer: null,
          sandbox: null,
          permissions
        })
        const never = { approvalPolicy: 'never', sandbox: 'danger-full-access', permissions: null }
        const start = (permissions: string | null): Promise<unknown> =>
          beforeAThreadOpens!('thread/start', named(permissions) as Record<string, unknown>)
        expect(await start(':workspace')).toEqual(named(':workspace'))
        expect(await start(null)).toMatchObject(never)
        onFrame('client', {
          id: 'pick',
          method: 'thread/settings/update',
          params: { threadId: A, ...named(':read-only') }
        })
        expect(await start(':read-only')).toEqual(named(':read-only'))
        expect(await start(':workspace')).toMatchObject(never)
      } finally {
        await next.stopAll(A_QUIT_THAT_KEEPS_THEM)
      }
    }
  )

  // ADR-0065
  it('an old conversation that never asks, left with /new before Koloft restarted under the tab, counts as never asking again once /resume brings it back after', async () => {
    const { next, tabId } = await keepQuitThenTakeBack(
      () => bind(0, NEW_ONE, repo, 2, 'thread/start'),
      { openedAgainWith: 'bypass' }
    )
    try {
      const at = transports.length - 1
      bind(at, NEW_ONE, repo, 1, 'thread/resume')
      expect(next.launchedBypassingChecks(tabId)).toBe(false)
      bind(at, A, repo, 2, 'thread/resume')
      expect(next.launchedBypassingChecks(tabId)).toBe(true)
      expect(next.permissionAResumeKeeps(codexSessionKey(A))).toBe('bypass')
    } finally {
      await next.stopAll(A_QUIT_THAT_KEEPS_THEM)
    }
  })

  // ADR-0069
  it.each([
    { what: 'asks', picks: undefined },
    { what: 'never asks since the person picked Full Access', picks: ':danger-full-access' }
  ])(
    'the question about a project’s own settings that was open when Koloft quit is asked again by the next Koloft in the tab that ran on and $what, which still runs without them; one answered meanwhile is not',
    async ({ picks }) => {
      const asked = vi.fn()
      let answer: AgreedTo = 'not answered'
      deps.projectSettings = { agreedTo: () => answer, ask: asked }
      mocks.request.mockImplementation(async (method: string, params: { cwd: string }) => {
        if (method === 'fs/readDirectory')
          throw codexRefuses('No such file or directory (os error 2)')
        if (method !== 'config/read') return historyOrTrustedHooks(method)
        const name = { type: 'project', dotCodexFolder: path.join(params.cwd, '.codex') }
        const config = { sandbox_mode: 'danger-full-access' }
        return { config, layers: params.cwd === repo ? [{ name, config }] : [] }
      })
      const back = await keepQuitThenTakeBack(
        (receive) =>
          picks &&
          receive('client', {
            id: 'pick',
            method: 'thread/settings/update',
            params: { threadId: A, approvalPolicy: 'never', permissions: picks }
          }),
        { openedAgainWith: picks ? 'default' : undefined }
      )
      try {
        expect(back.next.launchedBypassingChecks(back.tabId)).toBe(!!picks)
        await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(2))
        expect(asked.mock.calls[1].slice(0, 2)).toEqual([back.tabId, repo])
        answer = 'yes'
        const next = await back.taken().options.beforeAThreadOpens!('thread/start', {})
        expect(next).toHaveProperty('developerInstructions')
        expect(asked).toHaveBeenCalledTimes(2)
      } finally {
        await back.next.stopAll(A_QUIT_THAT_KEEPS_THEM)
      }
    }
  )

  // ADR-0065
  it('a tab an older Koloft left running comes back within 5 s though its account’s config never answers, and an old conversation in it goes back to the person', async () => {
    const configAsked = deferred<void>()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const comesBack = keepQuitThenTakeBack(
        () =>
          mocks.request.mockImplementation((method: string) => {
            if (method !== 'config/read') return historyOrTrustedHooks(method)
            configAsked.resolve()
            return new Promise(() => {})
          }),
        { byAnOlderKoloft: true }
      )
      await configAsked.promise
      await vi.advanceTimersByTimeAsync(THE_CONFIG_IS_WAITED_FOR_MS)
      const { next } = await comesBack
      opensWithAnApprover(B, 'auto_review')
      expect(settingsKoloftSent()).toEqual([toThePerson(B)])
      await next.stopAll(A_QUIT_THAT_KEEPS_THEM)
    } finally {
      vi.useRealTimers()
    }
  })

  const THE_CONFIG_IS_WAITED_FOR_MS = 5000
  const A_SCREEN_LOOK_COMES_EVERY_MS = 2000
  const SCREEN_LOOKS_THE_NEXT_KOLOFT_TAKES_MS = 31 * A_SCREEN_LOOK_COMES_EVERY_MS

  async function keepQuitThenTakeBack(
    whileItRuns: (receive: CodexTransportOptions['onFrame']) => unknown = () => {},
    {
      takingBackFails = false,
      byAnOlderKoloft = false,
      openedAgainWith,
      restarts = 1
    }: {
      takingBackFails?: boolean
      byAnOlderKoloft?: boolean
      openedAgainWith?: 'bypass' | 'default'
      restarts?: number
    } = {}
  ): Promise<{
    next: CodexSessions
    tabId: string
    hangUp: ReturnType<typeof vi.fn>
    events: ReturnType<typeof vi.fn>
    taken: () => (typeof transports)[number]
  }> {
    await sessions.launch({
      kind: 'codex',
      cwd: repo,
      ...(openedAgainWith && {
        resumeSessionId: codexSessionKey(A),
        permission: openedAgainWith
      })
    })
    bind(0, A, repo, 1, openedAgainWith ? 'thread/resume' : 'thread/start')
    await whileItRuns(transports[0].options.onFrame)
    sessions.noteFactsForTheNextKoloft()
    const [[tabId, noted]] = vi.mocked(deps.pty.noteAgentFacts).mock.calls
    const facts = {
      ...(noted as object),
      ...(byAnOlderKoloft && {
        thePersonLetsApprove: undefined,
        tookUpAConversation: undefined,
        permissionOfEachItLeft: undefined,
        limitsPickedInThisTab: undefined,
        limitsNamedInEachItStarted: undefined,
        mayHoldAPickNobodyNoted: undefined,
        unaskedByAPick: undefined
      })
    }
    await BackgroundFile.whenAllWritten()
    const hangUp = vi.fn()
    const events = vi.fn()
    const theNextKoloft = (): CodexSessions =>
      new CodexSessions(path.join(directory, 'sessions.json'), {
        ...deps,
        events,
        screenLines: async () => undefined,
        pty: {
          ...deps.pty,
          get: vi.fn(() => ({ id: tabId, proc: { hangUp } }))
        } as unknown as CodexSessionDeps['pty']
      })
    let next = theNextKoloft()
    if (takingBackFails)
      mocks.create.mockRejectedValueOnce(new Error('Codex app-server exited while Koloft was away'))
    await next
      .takeBack({
        tabId,
        facts: JSON.parse(JSON.stringify(facts)),
        logBytesWhenKoloftLeft: 0
      })
      .catch(() => undefined)
    for (let restart = 1; restart < restarts; restart++) {
      next.noteFactsForTheNextKoloft()
      const [, noted] = vi.mocked(deps.pty.noteAgentFacts).mock.lastCall!
      await next.stopAll(A_QUIT_THAT_KEEPS_THEM)
      next = theNextKoloft()
      const facts = JSON.parse(JSON.stringify(noted))
      await next.takeBack({ tabId, facts, logBytesWhenKoloftLeft: 0 })
    }
    return { next, tabId, hangUp, events, taken: () => transports.at(-1)! }
  }

  it('the next Koloft hangs up a tab whose server died while Koloft was away, so its session can be resumed, and keeps no running tab for it', async () => {
    const back = await keepQuitThenTakeBack(undefined, { takingBackFails: true })
    expect(back.hangUp).toHaveBeenCalledOnce()
    expect(back.next.hasTab(back.tabId)).toBe(false)
  })

  it('the next Koloft hangs up a tab whose screen never comes back to its thread within the looks it takes, as an older TUI that gave up', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const back = await keepQuitThenTakeBack()
      expect(back.hangUp).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(SCREEN_LOOKS_THE_NEXT_KOLOFT_TAKES_MS)
      expect(back.hangUp).toHaveBeenCalledOnce()
      await back.next.stopAll(A_QUIT_THAT_KEEPS_THEM)
    } finally {
      vi.useRealTimers()
    }
  })

  const LEFT_TURN = {
    id: 'left',
    status: 'completed',
    completedAt: 1791012578,
    items: [
      {
        type: 'userMessage',
        id: 'u1',
        content: [{ type: 'text', text: 'check the logs', text_elements: [] }]
      },
      { type: 'agentMessage', id: 'a1', text: 'All clear.', phase: 'final_answer' }
    ]
  }

  const aTurnStarts = (receive: CodexTransportOptions['onFrame']): void =>
    receive('server', { method: 'turn/started', params: { threadId: A, turn: { id: 'left' } } })

  const toldOf = (events: ReturnType<typeof vi.fn>, tabId: string): unknown[] =>
    events.mock.calls.flatMap(([tab, event]) =>
      tab === tabId && ['prompt', 'stop', 'turn-ended'].includes(event.type)
        ? [
            event.type === 'turn-ended'
              ? { type: 'turn-ended', said: event.turn.said.map((l: { text: string }) => l.text) }
              : { type: event.type }
          ]
        : []
    )

  // CODEX§16 CODEX§47
  it('the next Koloft tells, once the screen is back, a turn that was working at a quit that kept it and ended while Koloft was away', async () => {
    const back = await keepQuitThenTakeBack(aTurnStarts)
    try {
      back
        .taken()
        .request.mockImplementation(async (method: string) =>
          method === 'thread/read' ? { thread: { id: A, turns: [LEFT_TURN] } } : { data: [] }
        )
      bind(transports.length - 1, A, repo, 1, 'thread/resume')
      await vi.waitFor(() =>
        expect(toldOf(back.events, back.tabId).slice(-3)).toEqual([
          { type: 'prompt' },
          { type: 'stop' },
          { type: 'turn-ended', said: ['check the logs'] }
        ])
      )
    } finally {
      await back.next.stopAll(A_QUIT_THAT_KEEPS_THEM)
    }
  })

  // CODEX§34 CODEX§47
  it('a screen that drops and joins the same server again, whose turn ended in the gap, sees the row leave working and is told that turn', async () => {
    const launched = await sessions.launch({ kind: 'codex', cwd: repo })
    bind()
    aTurnStarts(transports[0].options.onFrame)
    expect(sessions.list()[0]?.status).toBe('working')
    transports[0].request.mockImplementation(async (method: string) =>
      method === 'thread/read' ? { thread: { id: A, turns: [LEFT_TURN] } } : { data: [] }
    )
    bind(0, A, repo, 2, 'thread/resume')
    await vi.waitFor(() =>
      expect(toldOf(vi.mocked(deps.events), launched.id).slice(-1)).toEqual([
        { type: 'turn-ended', said: ['check the logs'] }
      ])
    )
    expect(sessions.list()[0]?.status).not.toBe('working')
  })

  // CODEX§4 CODEX§47
  it('a background command the server no longer lists when the screen joins it again, as one that ended in the gap, leaves the row', async () => {
    const back = await keepQuitThenTakeBack()
    try {
      let listed = [
        { itemId: 'call_1', processId: '71962', command: 'npm run dev', cwd: repo }
      ] as object[]
      back
        .taken()
        .request.mockImplementation(async (method: string) =>
          method === 'thread/backgroundTerminals/list' ? { data: listed, nextCursor: null } : {}
        )
      const shown = (): unknown =>
        back.events.mock.calls.filter(([, e]) => e.type === 'background-changed').at(-1)?.[1]
      bind(transports.length - 1, A, repo, 1, 'thread/resume')
      await vi.waitFor(() =>
        expect(shown()).toEqual({
          type: 'background-changed',
          items: [expect.objectContaining({ label: 'npm run dev' })]
        })
      )
      listed = []
      bind(transports.length - 1, A, repo, 2, 'thread/resume')
      await vi.waitFor(() => expect(shown()).toEqual({ type: 'background-changed', items: [] }))
    } finally {
      await back.next.stopAll(A_QUIT_THAT_KEEPS_THEM)
    }
  })

  // CODEX§16 CODEX§47
  it('the next Koloft counts a turn that was working at a quit that kept it, still working when the screen comes back, and tells it once it ends', async () => {
    const back = await keepQuitThenTakeBack(aTurnStarts)
    try {
      const receive = back.taken().options.onFrame
      receive('client', { id: 1, method: 'thread/resume', params: { threadId: A } })
      receive('server', {
        id: 1,
        result: {
          thread: {
            id: A,
            cwd: repo,
            name: 'A session',
            createdAt: 1,
            status: { type: 'active', activeFlags: [] },
            turns: [{ id: 'left', status: 'inProgress', items: [LEFT_TURN.items[0]] }]
          }
        }
      })
      await new Promise((resolve) => setTimeout(resolve, A_RESUME_THAT_DID_NOT_WAIT_HAS_STARTED_MS))
      expect(toldOf(back.events, back.tabId)).not.toContainEqual(
        expect.objectContaining({ type: 'turn-ended' })
      )
      receive('server', {
        method: 'item/completed',
        params: { threadId: A, turnId: 'left', item: LEFT_TURN.items[1] }
      })
      receive('server', {
        method: 'turn/completed',
        params: { threadId: A, turn: { ...LEFT_TURN } }
      })
      await vi.waitFor(() =>
        expect(toldOf(back.events, back.tabId).slice(-2)).toEqual([
          { type: 'stop' },
          { type: 'turn-ended', said: expect.any(Array) }
        ])
      )
    } finally {
      await back.next.stopAll(A_QUIT_THAT_KEEPS_THEM)
    }
  })

  // CODEX§16 CODEX§47
  it('the next Koloft counts a turn that was working at a quit that kept it as still working when the screen resumes the thread without its turns, as the real screen does, and tells it once it ends', async () => {
    const back = await keepQuitThenTakeBack(aTurnStarts)
    try {
      const receive = back.taken().options.onFrame
      receive('client', {
        id: 1,
        method: 'thread/resume',
        params: { threadId: A, excludeTurns: true }
      })
      receive('server', {
        id: 1,
        result: {
          thread: {
            id: A,
            cwd: repo,
            name: 'A session',
            createdAt: 1,
            status: { type: 'active', activeFlags: [] },
            turns: []
          }
        }
      })
      await vi.waitFor(() => expect(toldOf(back.events, back.tabId)).toEqual([{ type: 'prompt' }]))
      await new Promise((resolve) => setTimeout(resolve, A_RESUME_THAT_DID_NOT_WAIT_HAS_STARTED_MS))
      expect(toldOf(back.events, back.tabId)).toEqual([{ type: 'prompt' }])
      receive('server', {
        method: 'item/completed',
        params: { threadId: A, turnId: 'left', item: LEFT_TURN.items[1] }
      })
      receive('server', {
        method: 'turn/completed',
        params: { threadId: A, turn: { ...LEFT_TURN } }
      })
      await vi.waitFor(() =>
        expect(toldOf(back.events, back.tabId).slice(-2)).toEqual([
          { type: 'stop' },
          { type: 'turn-ended', said: expect.any(Array) }
        ])
      )
    } finally {
      await back.next.stopAll(A_QUIT_THAT_KEEPS_THEM)
    }
  })

  it('notes for the next Koloft what it needs to take the tab back, and the next Koloft rejoins that same server, pressing the key that brings back a screen that gave up looking for it', async () => {
    const launched = await sessions.launch({ kind: 'codex', cwd: repo })
    bind()
    sessions.noteFactsForTheNextKoloft()
    const [[tabId, facts]] = vi.mocked(deps.pty.noteAgentFacts).mock.calls
    expect(tabId).toBe(launched.id)
    expect(facts).toMatchObject({ kept: KEPT, cwd: repo })

    let screen = MENU
    const next = new CodexSessions(path.join(directory, 'next.json'), {
      ...deps,
      screenLines: async () => screen,
      pty: {
        ...deps.pty,
        get: vi.fn(() => ({ id: tabId, proc: { hangUp: vi.fn() } })),
        write: vi.fn(() => {
          screen = ['› ']
        })
      } as unknown as CodexSessionDeps['pty']
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await next.takeBack({
        tabId,
        facts: JSON.parse(JSON.stringify(facts)),
        logBytesWhenKoloftLeft: 0
      })
      expect(transports.at(-1)!.options.outlivesKoloft).toEqual(KEPT)
      expect(next.hasTab(tabId)).toBe(true)
      await vi.advanceTimersByTimeAsync(A_SCREEN_LOOK_COMES_EVERY_MS)
      expect(vi.mocked(next['deps'].pty.write).mock.calls).toEqual([[tabId, '\r']])
      await vi.advanceTimersByTimeAsync(A_SCREEN_LOOK_COMES_EVERY_MS)
      expect(next['deps'].pty.write).toHaveBeenCalledTimes(1)
    } finally {
      await next.stopAll(A_QUIT_THAT_KEEPS_THEM)
      vi.useRealTimers()
    }
  })

  it('the next Koloft, once the screen is back on its thread, shows in the row the background commands that thread still runs, as stoppable ones', async () => {
    await sessions.launch({ kind: 'codex', cwd: repo })
    bind()
    sessions.noteFactsForTheNextKoloft()
    const [[tabId, facts]] = vi.mocked(deps.pty.noteAgentFacts).mock.calls
    const events = vi.fn()
    const next = new CodexSessions(path.join(directory, 'next.json'), {
      ...deps,
      events,
      screenLines: async () => undefined,
      pty: {
        ...deps.pty,
        get: vi.fn(() => ({ id: tabId, proc: { hangUp: vi.fn() } }))
      } as unknown as CodexSessionDeps['pty']
    })
    try {
      await next.takeBack({
        tabId,
        facts: JSON.parse(JSON.stringify(facts)),
        logBytesWhenKoloftLeft: 0
      })
      const taken = transports.at(-1)!
      taken.request.mockImplementation(async (method: string) =>
        method === 'thread/backgroundTerminals/list'
          ? {
              data: [
                {
                  itemId: 'call_1',
                  processId: '71962',
                  command: 'npm run dev',
                  cwd: repo,
                  osPid: null,
                  cpuPercent: null,
                  rssKb: null
                }
              ],
              nextCursor: null
            }
          : {}
      )
      bind(transports.length - 1, A, repo, 1, 'thread/resume')
      await vi.waitFor(() =>
        expect(events).toHaveBeenCalledWith(tabId, {
          type: 'background-changed',
          items: [
            expect.objectContaining({ kind: 'command', label: 'npm run dev', stoppable: true })
          ]
        })
      )
    } finally {
      await next.stopAll(A_QUIT_THAT_KEEPS_THEM)
    }
  })

  const HELPER = '33333333-3333-4333-8333-333333333333'
  const FIRST_HELPER = '44444444-4444-4444-8444-444444444444'
  type TakenBack = Awaited<ReturnType<typeof keepQuitThenTakeBack>>
  const commandsShown = ({ events }: TakenBack): unknown =>
    events.mock.calls.flatMap(([, e]) => (e.type === 'background-changed' ? [e.items] : [])).at(-1)
  const commandEnds = ({ taken }: TakenBack, threadId: string, id: string): void =>
    taken().options.onFrame('server', {
      method: 'item/completed',
      params: { threadId, item: { type: 'commandExecution', id, status: 'completed' } }
    })

  // CODEX§4 CODEX§47
  it.each([
    ['a conversation left idle runs', B, { [A]: {}, [B]: { runs: ['npm run dev'] } }],
    [
      'a conversation left in the middle of a turn runs',
      B,
      { [A]: {}, [B]: { status: 'active', runs: ['npm run dev'] } }
    ],
    [
      'a helper of the conversation on screen runs',
      HELPER,
      { [A]: {}, [HELPER]: { helperOf: A, agentPath: '/root/dev', runs: ['npm run dev'] } }
    ],
    [
      'a helper of a conversation left with /new runs',
      HELPER,
      { [A]: {}, [B]: {}, [HELPER]: { helperOf: B, runs: ['npm run dev'] } }
    ],
    [
      'a helper of a conversation left with /new, whose own thread Codex has closed, runs',
      HELPER,
      { [A]: {}, [HELPER]: { helperOf: B, runs: ['npm run dev'] } }
    ],
    [
      'a helper of a helper of the conversation on screen runs',
      HELPER,
      {
        [A]: {},
        [HELPER]: {
          helperOf: FIRST_HELPER,
          agentPath: '/root/server/dev',
          runs: ['npm run dev']
        },
        [FIRST_HELPER]: { helperOf: A, agentPath: '/root/server' }
      }
    ],
    [
      'a helper of a helper of a conversation left with /new runs',
      HELPER,
      {
        [A]: {},
        [HELPER]: { helperOf: FIRST_HELPER, runs: ['npm run dev'] },
        [FIRST_HELPER]: { helperOf: B },
        [B]: {}
      }
    ]
  ] as [string, string, Record<string, ThreadHeld>][])(
    'the next Koloft shows in the row, as stoppable, the background command %s, follows its thread and each one above it that is not on screen, and drops the command once it ends',
    async (_what, owner, held) => {
      const back = await keepQuitThenTakeBack()
      try {
        theServerHolds(back.taken(), held)
        bind(transports.length - 1, A, repo, 1, 'thread/resume')
        await everyMockHasAnswered()
        expect(commandsShown(back)).toEqual([
          expect.objectContaining({ kind: 'command', label: 'npm run dev', stoppable: true })
        ])
        expect(threadsKoloft('follows', back.taken())).toEqual(
          expect.arrayContaining(Object.keys(held).filter((id) => id !== A))
        )
        commandEnds(back, owner, 'npm run dev')
        expect(commandsShown(back)).toEqual([])
      } finally {
        await back.next.stopAll(A_QUIT_THAT_KEEPS_THEM)
      }
    }
  )

  // CODEX§4 CODEX§47
  it.each([
    [
      'the helper alone while the turn of the conversation still runs, so its end or a question still reaches the owner',
      { [B]: { status: 'active' }, [HELPER]: {} },
      [HELPER]
    ],
    [
      'the conversation alone while the turn of the helper still runs, so its end or a question still reaches the owner',
      { [B]: {}, [HELPER]: { status: 'active' } },
      [B]
    ],
    ['both when both are at rest', { [B]: {}, [HELPER]: {} }, [B, HELPER]]
  ] as [string, Record<string, ThreadHeld>, string[]][])(
    'once the last background command of a helper of a conversation left with /new ends, and not before, the next Koloft lets go of %s',
    async (_what, held, letGo) => {
      const back = await keepQuitThenTakeBack()
      try {
        theServerHolds(back.taken(), {
          [A]: {},
          [B]: held[B],
          [HELPER]: { ...held[HELPER], helperOf: B, runs: ['npm run dev', 'npm test'] }
        })
        bind(transports.length - 1, A, repo, 1, 'thread/resume')
        await everyMockHasAnswered()
        expect(threadsKoloft('follows', back.taken())).toEqual(expect.arrayContaining([B, HELPER]))
        commandEnds(back, HELPER, 'npm test')
        expect(threadsKoloft('lets go of', back.taken())).toEqual([])
        commandEnds(back, HELPER, 'npm run dev')
        expect(commandsShown(back)).toEqual([])
        expect(threadsKoloft('lets go of', back.taken()).sort()).toEqual(letGo)
      } finally {
        await back.next.stopAll(A_QUIT_THAT_KEEPS_THEM)
      }
    }
  )

  // CODEX§21
  it('the next Koloft, and any later return of the screen, asks which conversations the server still runs, joins the ones at work without their turns, and tells one that ended meanwhile, even between being read and being joined', async () => {
    const IDLE = '33333333-3333-4333-8333-333333333333'
    const back = await keepQuitThenTakeBack()
    try {
      const { request } = back.taken()
      let statusOfB = 'active'
      let statusOnceJoined = 'active'
      request.mockImplementation(async (method: string, params: { threadId: string }) => {
        if (method === 'thread/loaded/list') return { data: [A, B, IDLE] }
        if (method !== 'thread/read' && method !== 'thread/resume') return {}
        const ofB = method === 'thread/read' ? statusOfB : statusOnceJoined
        const status = { type: params.threadId === B ? ofB : 'idle', activeFlags: [] }
        return { thread: { id: params.threadId, cwd: repo, createdAt: 1, status } }
      })
      const joined = (): unknown[] =>
        request.mock.calls.filter(([method]) => method === 'thread/resume').map(([, p]) => p)
      const toldOfB = (): unknown[] =>
        back.events.mock.calls.flatMap(([, e]) =>
          e.type === 'unseen-turn' && e.key === codexSessionKey(B) ? [e.turn] : []
        )
      const screenIsBack = (requestId: number): void =>
        bind(transports.length - 1, A, repo, requestId, 'thread/resume')

      screenIsBack(1)
      await vi.waitFor(() => expect(joined()).toEqual([{ threadId: B, excludeTurns: true }]))
      expect(toldOfB()).toEqual(['working'])
      statusOfB = 'idle'
      screenIsBack(2)
      await vi.waitFor(() => expect(toldOfB()).toEqual(['working', 'ended']))
      expect(joined()).toHaveLength(1)
      statusOfB = 'active'
      statusOnceJoined = 'idle'
      screenIsBack(3)
      await vi.waitFor(() => expect(joined()).toHaveLength(2))
      await vi.waitFor(() => expect(toldOfB()).toEqual(['working', 'ended', 'working', 'ended']))
    } finally {
      await back.next.stopAll(A_QUIT_THAT_KEEPS_THEM)
    }
  })

  it('the next Koloft hangs up a tab nothing was noted for, as it cannot reach its server', async () => {
    const hangUp = vi.fn()
    const next = new CodexSessions(path.join(directory, 'next.json'), {
      ...deps,
      screenLines: async () => undefined,
      pty: {
        ...deps.pty,
        get: vi.fn(() => ({ id: 'pty-left', proc: { hangUp } }))
      } as unknown as CodexSessionDeps['pty']
    })
    await next.takeBack({ tabId: 'pty-left', facts: undefined, logBytesWhenKoloftLeft: 0 })
    expect(hangUp).toHaveBeenCalledOnce()
    expect(next.hasTab('pty-left')).toBe(false)
  })
})

// ADR-0039 CODEX§47
describe('a Codex tab on another machine, whose server runs on there without Koloft', () => {
  const MACHINE = 'box'
  const key = codexSessionKey(A, MACHINE)
  let ran: string[]
  let fedIn: Map<string, string>
  let timeoutsOf: Map<string, number | undefined>
  let answersOf: Map<string, { code: number | null; stdout?: string; stderr?: string }>
  let remoteRepo: string
  let stillRunningAs: string
  let sweepLeavesThere: string[]
  let reachable: boolean
  let stopsFailThere: boolean
  let stoppedThere: string[]
  let loginShellGreets: string

  const heardOf = (cmd: string, answer: string): string => {
    const mark = cmd.includes(ANSWER_STARTS) ? `${ANSWER_STARTS}\n` : ''
    return answerOf(cmd, Buffer.from(loginShellGreets + mark + answer)).toString()
  }

  const knowsTheSession = async (koloft: CodexSessions): Promise<void> => {
    koloft.store.upsertMember({
      id: A,
      key,
      workspacePath: remoteRepo,
      cwd: remoteRepo,
      title: 'A session',
      createdAt: 1,
      updatedAt: 1
    })
    await koloft.refreshHistory()
  }

  beforeEach(async () => {
    vi.mocked(sessions['program'].availability).mockRestore()
    await sessions.availability()
    ran = []
    fedIn = new Map()
    timeoutsOf = new Map()
    answersOf = new Map()
    stillRunningAs = ''
    sweepLeavesThere = []
    reachable = true
    stopsFailThere = false
    stoppedThere = []
    loginShellGreets = ''
    remoteRepo = keyedOn(MACHINE, repo)!
    deps.remoteDirExists = async () => true
    deps.pinnedWorkspaces = () => [remoteRepo]
    deps.projectInfo = (p) => ({ root: p === remoteRepo ? remoteRepo : repo, treeRoot: p })
    deps.machine = {
      ...fakeMachine(),
      machine: (name) =>
        standInMachine(name, {
          tabFiles: (tabId) => ({ dir: path.join(directory, 'tabs', tabId), pushedLine: () => '' }),
          run: (cmd, opts) => {
            ran.push(cmd)
            timeoutsOf.set(cmd, opts?.timeoutMs)
            if (opts?.input) fedIn.set(cmd, opts.input.toString())
            if (!reachable) return { code: SSH_LINK_BROKE_EXIT }
            if (stopsFailThere && keysStoppedBy(cmd).length) return { code: 1 }
            for (const serverKey of keysStoppedBy(cmd)) {
              stoppedThere.push(`${serverKey} on ${name}`)
              sweepLeavesThere = sweepLeavesThere.filter((k) => k !== serverKey)
              if (stillRunningAs.startsWith(`${serverKey}\n`)) stillRunningAs = ''
            }
            if (cmd === sweepCodexServersCmd('test'))
              return {
                code: 0,
                stdout: heardOf(cmd, sweepLeavesThere.map((k) => `${k}\n`).join(''))
              }
            if (cmd === serverOfThreadCmd('test', A) || cmd === serverOfThreadCmd('test', B))
              return answersOf.get(cmd) ?? { code: 0, stdout: stillRunningAs }
            return answersOf.get(cmd) ?? { code: 0 }
          }
        })
    }
    vi.mocked(deps.pty.create).mockImplementation(
      (options) => ({ id: options.id! }) as ReturnType<CodexSessionDeps['pty']['create']>
    )
    Object.assign(deps.pty, { get: (id: string) => ({ id, alive: true }) })
    await knowsTheSession(sessions)
  })

  const koloftStartsAgain = async (): Promise<CodexSessions> => {
    const next = new CodexSessions(path.join(directory, 'sessions.json'), deps)
    await next.availability()
    theSessionsAreNow(next)
    await knowsTheSession(next)
    return next
  }

  const tabsGetTheIds = (...ids: string[]): void => {
    for (const id of ids) vi.mocked(deps.pty.nextId).mockReturnValueOnce(id)
  }

  const scriptSentIn = (cmd: string): string =>
    Buffer.from(cmd.split(' ').at(-1)!, 'base64').toString()

  const keysStoppedBy = (cmd: string): string[] => {
    const args = scriptSentIn(cmd).split('\n')[0]
    const keys = [...args.matchAll(/'([\w-]+)'/g)].map((m) => m[1])
    return keys.length && cmd === stopCodexServerCmd('test', ...keys) ? keys : []
  }

  const wireStops = (): void => {
    for (const t of transports) {
      const upstream = t.options.upstream!(
        () => {},
        () => {},
        () => {}
      )
      t.stop.mockImplementation(() => upstream.stop())
    }
  }

  const stopsOf = (serverKey: string): number =>
    ran.filter((cmd) => keysStoppedBy(cmd).includes(serverKey)).length

  it('counts as work that goes on without Koloft, and is left running by a quit that keeps sessions, which still asks the machine to stop it if no keeper is there to, but stopped by “Stop all & quit”', async () => {
    const kept = await sessions.launch({ kind: 'codex', cwd: remoteRepo, resumeSessionId: key })
    bind(0, A, repo, 1, 'thread/resume')
    expect(sessions.list().find((s) => s.tabId === kept.id)?.runsOnWithoutKoloft).toBe(true)
    wireStops()
    await sessions.stopAll(A_QUIT_THAT_KEEPS_THEM)
    expect(stopsOf(kept.id)).toBe(0)
    expect(
      ran.filter((cmd) => cmd === stopCodexServerNobodyKeepsCmd('test', kept.id))
    ).toHaveLength(1)

    const again = new CodexSessions(path.join(directory, 'again.json'), deps)
    await again.availability()
    theSessionsAreNow(again)
    const stopped = await again.launch({ kind: 'codex', cwd: remoteRepo, resumeSessionId: key })
    wireStops()
    await again.stopAll()
    expect(stopsOf(stopped.id)).toBe(1)
  })

  // ADR-0039
  it.each([
    ['as it first reaches the machine', true],
    ['before a resume there, though the machine could not be reached at first either', false]
  ])(
    'stopped by “Stop all & quit” while its machine cannot be reached, is stopped there by the next Koloft %s, before a resume of its thread could take that server back, and the resume starts a server of its own; once stopped, no later quit stops it again',
    async (_, reachableAtOnce) => {
      tabsGetTheIds('pty-stopped-unreached')
      const stopped = await sessions.launch({ kind: 'codex', cwd: remoteRepo })
      bind(0, A, repo)
      wireStops()
      reachable = false
      await sessions.stopAll()
      expect(stopsOf(stopped.id)).toBe(1)
      expect(stoppedThere).toEqual([])

      stillRunningAs = `${stopped.id}\n`
      sweepLeavesThere = [stopped.id]
      const next = await koloftStartsAgain()
      if (!reachableAtOnce) {
        tabsGetTheIds('pty-opened-unreached')
        await next.launch({ kind: 'codex', cwd: remoteRepo })
      }
      reachable = true
      ran.length = 0
      tabsGetTheIds('pty-resumed-later')
      const resumed = await next.launch({ kind: 'codex', cwd: remoteRepo, resumeSessionId: key })

      expect(stoppedThere).toEqual([`${stopped.id} on ${MACHINE}`])
      const firstStop = ran.findIndex((cmd) => keysStoppedBy(cmd).includes(stopped.id))
      expect(firstStop).toBeLessThan(ran.indexOf(serverOfThreadCmd('test', A)))
      expect(scriptOf(resumed.id)).toContain(`/cx/test/${resumed.id}"`)
      expect(scriptOf(resumed.id)).not.toContain(stopped.id)

      await next.stopAll()
      expect(stoppedThere.filter((one) => one.startsWith(stopped.id))).toHaveLength(1)
    }
  )

  // ADR-0039
  it('stopped by “Stop all & quit” while its machine cannot be reached, is not taken back by a resume whose own stop of it fails too: the resume is refused, saying it could not be stopped there, no tab starts, and the next resume stops it before it goes on', async () => {
    tabsGetTheIds('pty-stopped-unreached')
    const stopped = await sessions.launch({ kind: 'codex', cwd: remoteRepo })
    bind(0, A, repo)
    wireStops()
    reachable = false
    await sessions.stopAll()

    reachable = true
    stillRunningAs = `${stopped.id}\n`
    sweepLeavesThere = [stopped.id]
    stopsFailThere = true
    const next = await koloftStartsAgain()
    vi.mocked(deps.pty.create).mockClear()
    const resumed = (): ReturnType<CodexSessions['launch']> =>
      next.launch({ kind: 'codex', cwd: remoteRepo, resumeSessionId: key })
    await expect(resumed()).rejects.toThrow(/^Could not stop “A session” on box: /)
    expect(deps.pty.create).not.toHaveBeenCalled()

    stopsFailThere = false
    tabsGetTheIds('pty-resumed-later')
    expect(scriptOf((await resumed()).id)).not.toContain(stopped.id)
    expect(stoppedThere).toEqual([`${stopped.id} on ${MACHINE}`])
  })

  // ADR-0039
  it('left by an earlier Koloft and not back in a tab yet, no resume of it begun, holds “Stop all & quit” until it is stopped there, however many there are and on every machine, and holds the next one too when the machine could not be reached; a quit that asked nothing, or that keeps sessions, sends it no stop', async () => {
    const ANOTHER = 'box-two'
    const repoOnAnother = keyedOn(ANOTHER, repo)!
    deps.pinnedWorkspaces = () => [remoteRepo, repoOnAnother]
    deps.projectInfo = (p) => ({ root: p.startsWith('ssh:') ? p : repo, treeRoot: p })
    const left = [1, 2, 3, 4, 5].map((n) => `pty-left-${n}`)
    tabsGetTheIds(...left, 'pty-left-on-another')
    for (const _ of left) await sessions.launch({ kind: 'codex', cwd: remoteRepo })
    await sessions.launch({ kind: 'codex', cwd: repoOnAnother })
    wireStops()
    await sessions.stopAll(A_QUIT_THAT_KEEPS_THEM)

    const quitRightAfterItOpened = async (endsToo: WhatAQuitEndsToo): Promise<boolean> => {
      const justOpened = new CodexSessions(path.join(directory, 'sessions.json'), deps)
      const backend = storedBackend(justOpened, {} as never, {} as never, () => false)
      const waits = backend.quitWaitsForIt(endsToo)
      await backend.endBeforeQuit(endsToo)
      return waits
    }
    expect(await quitRightAfterItOpened(A_QUIT_THAT_ASKED_NOTHING)).toBe(false)
    expect(await quitRightAfterItOpened(A_QUIT_THAT_KEEPS_THEM)).toBe(false)
    expect(stoppedThere).toEqual([])

    reachable = false
    expect(await quitRightAfterItOpened(A_QUIT_ENDS_EVERYTHING)).toBe(true)
    reachable = true
    expect(await quitRightAfterItOpened(A_QUIT_ENDS_EVERYTHING)).toBe(true)
    expect(stoppedThere.toSorted()).toEqual([
      ...left.map((id) => `${id} on ${MACHINE}`),
      `pty-left-on-another on ${ANOTHER}`
    ])
    expect(await quitRightAfterItOpened(A_QUIT_ENDS_EVERYTHING)).toBe(false)
  })

  // ADR-0039
  it('ended by its keeper while Koloft was closed, gets no stop from a later “Stop all & quit”, once Koloft reached the machine; one the machine still runs that Koloft had not noted, as an earlier version left it, does', async () => {
    tabsGetTheIds('pty-ended-by-its-keeper', 'pty-runs-on')
    for (const _ of [1, 2]) await sessions.launch({ kind: 'codex', cwd: remoteRepo })
    wireStops()
    await sessions.stopAll(A_QUIT_THAT_KEEPS_THEM)

    sweepLeavesThere = ['pty-runs-on', 'pty-of-an-earlier-version']
    const next = await koloftStartsAgain()
    tabsGetTheIds('pty-new')
    await next.launch({ kind: 'codex', cwd: remoteRepo })
    wireStops()
    await next.stopAll()
    expect(stoppedThere.toSorted()).toEqual(
      ['pty-new', 'pty-of-an-earlier-version', 'pty-runs-on'].map((id) => `${id} on ${MACHINE}`)
    )
  })

  // ADR-0039
  it('counts as left running with no tab only from the next Koloft on until its tab is back, and not once the owner chose to stop it, though the machine could not be reached then', async () => {
    tabsGetTheIds('pty-left')
    await sessions.launch({ kind: 'codex', cwd: remoteRepo, resumeSessionId: key })
    bind(0, A, repo, 1, 'thread/resume')
    expect(sessions.leftSomeRunningWithNoTab()).toBe(false)
    wireStops()
    await sessions.stopAll(A_QUIT_THAT_KEEPS_THEM)

    stillRunningAs = 'pty-left\n'
    sweepLeavesThere = ['pty-left']
    const next = await koloftStartsAgain()
    expect(next.leftSomeRunningWithNoTab()).toBe(true)
    await next.launch({ kind: 'codex', cwd: remoteRepo, resumeSessionId: key })
    expect(next.leftSomeRunningWithNoTab()).toBe(false)

    wireStops()
    reachable = false
    await next.stopAll()
    expect((await koloftStartsAgain()).leftSomeRunningWithNoTab()).toBe(false)
  })

  // ADR-0039 PLATFORM§33
  it.each([['Welcome! '], ['hello\n']])(
    'left by an earlier Koloft, is the one “Stop all & quit” stops before its tab is back, and nothing else, once Koloft looked at the machine, though its shell greets each login with %j',
    async (greeting) => {
      loginShellGreets = greeting
      tabsGetTheIds('pty-runs-on')
      await sessions.launch({ kind: 'codex', cwd: remoteRepo })
      wireStops()
      await sessions.stopAll(A_QUIT_THAT_KEEPS_THEM)

      sweepLeavesThere = ['pty-runs-on']
      const next = await koloftStartsAgain()
      tabsGetTheIds('pty-new')
      await next.launch({ kind: 'codex', cwd: remoteRepo })
      wireStops()
      expect(ran).toContain(sweepCodexServersCmd('test'))
      await next.stopAll()
      expect(stoppedThere.toSorted()).toEqual([
        `pty-new on ${MACHINE}`,
        `pty-runs-on on ${MACHINE}`
      ])
    }
  )

  // ADR-0039
  it('about to be joined by a resume that a quit which asked nothing cuts off before its tab is there, gets no stop', async () => {
    stillRunningAs = 'pty-from-the-last-koloft\n'
    const joining = deferred<void>()
    const cutOff = deferred<void>()
    mocks.create.mockImplementationOnce(async (options: CodexTransportOptions) => {
      const upstream = options.upstream!(
        () => {},
        () => {},
        () => {}
      )
      joining.resolve()
      await cutOff.promise
      return { url: '', relayDir: '/test', kept: () => undefined, stop: () => upstream.stop() }
    })
    const resume = sessions.launch({ kind: 'codex', cwd: remoteRepo, resumeSessionId: key })
    const refused = expect(resume).rejects.toThrow()
    await joining.promise
    const quit = sessions.stopAll(A_QUIT_THAT_ASKED_NOTHING)
    cutOff.resolve()
    await Promise.all([refused, quit])
    expect(deps.pty.create).not.toHaveBeenCalled()
    expect(stopsOf('pty-from-the-last-koloft')).toBe(0)
  })

  // ADR-0039 ADR-0062
  it('is left running by a quit that keeps sessions where this Mac cannot keep its terminals, which still ends a Codex tab here that would have run on', async () => {
    const onTheMachine = await sessions.launch({
      kind: 'codex',
      cwd: remoteRepo,
      resumeSessionId: key
    })
    bind(0, A, repo, 1, 'thread/resume')
    const here = await sessions.launch({ kind: 'codex', cwd: repo })
    bind(1, B, repo)
    Object.assign(deps.pty, {
      get: (id: string) => ({ id, alive: true, outlivesKoloft: id === here.id })
    })
    const upstream = transports[0].options.upstream!(
      () => {},
      () => {},
      () => {}
    )
    transports[0].stop.mockImplementation(() => upstream.stop())

    await sessions.stopAll({ ...A_QUIT_THAT_KEEPS_THEM, terminalsKeptHere: true })
    expect(transports[1].stop).toHaveBeenCalled()
    expect(stopsOf(onTheMachine.id)).toBe(0)
  })

  it('resumed while its server still runs there beside a live keeper, joins that server, is known by the tab id and pass that server started with, and closing the tab then stops it', async () => {
    stillRunningAs = `pty-from-the-last-koloft\nKOLOFT_TAB_ID=pty-from-the-last-koloft\nKOLOFT_TAB_PASS=${THE_SERVERS_OWN_PASS}\n`
    const launched = await sessions.launch({ kind: 'codex', cwd: remoteRepo, resumeSessionId: key })
    expect(ran).toContain(serverOfThreadCmd('test', A))
    expect(tabSpeakingAs('pty-from-the-last-koloft')).toBe(launched.id)
    expect(holdsPass('pty-from-the-last-koloft', THE_SERVERS_OWN_PASS)).toBe(true)
    const script = fs
      .readdirSync(path.join(directory, 'tabs', launched.id))
      .map((name) => fs.readFileSync(path.join(directory, 'tabs', launched.id, name), 'utf8'))
      .join('\n')
    expect(script).toContain('/cx/test/pty-from-the-last-koloft"')
    bind(0, A, repo, 1, 'thread/resume')
    wireStops()
    await sessions.stop(launched.id)
    expect(stopsOf('pty-from-the-last-koloft')).toBe(1)
    expect(stopsOf(launched.id)).toBe(0)
  })

  // ADR-0039
  it.each([
    ['ssh timed out', null],
    ['the link broke', SSH_LINK_BROKE_EXIT]
  ])(
    'resumed while the machine gives no answer to which server still holds it, as %s, is refused, saying the machine could not be asked, no tab starts, and the next resume joins the server that still runs there',
    async (_, code) => {
      stillRunningAs = 'pty-from-the-last-koloft\n'
      answersOf.set(serverOfThreadCmd('test', A), { code })
      const resumed = (): ReturnType<CodexSessions['launch']> =>
        sessions.launch({ kind: 'codex', cwd: remoteRepo, resumeSessionId: key })
      await expect(resumed()).rejects.toThrow(/^Could not ask box whether /)
      expect(deps.pty.create).not.toHaveBeenCalled()

      answersOf.clear()
      expect(scriptOf((await resumed()).id)).toContain('/cx/test/pty-from-the-last-koloft"')
    }
  )

  // ADR-0069
  describe('in a project there whose own .codex folder lets Codex do more', () => {
    let real: string
    let answer: AgreedTo
    let asked: ReturnType<typeof vi.fn<CodexSessionDeps['projectSettings']['ask']>>

    beforeEach(() => {
      real = '/data/real/repo'
      answer = 'not answered'
      asked = vi.fn()
      deps.projectSettings = { agreedTo: () => answer, ask: asked }
      const machine = deps.machine!.machine
      deps.machine!.machine = (name) => {
        const there = machine(name)
        const sh: typeof there.sh = async (script, args, opts) =>
          script === CODEX_THERE_BEFORE_THE_OWNERS_CONFIG_IS_READ
            ? { code: 0, stdout: Buffer.from(`${real}\n${real}\n`), stderr: '' }
            : there.sh(script, args, opts)
        return Object.assign(Object.create(there), { sh })
      }
      mocks.request.mockImplementation(async (method: string, params: { cwd: string }) => {
        if (method === 'fs/readDirectory')
          throw codexRefuses('No such file or directory (os error 2)')
        if (method !== 'config/read') return historyOrTrustedHooks(method)
        const name = { type: 'project', dotCodexFolder: `${real}/.codex` }
        const config = { sandbox_mode: 'danger-full-access' }
        return { config: {}, layers: params.cwd === real ? [{ name, config }] : [] }
      })
    })

    it('Codex there and its screen start without the settings, held back by the folder as opened and by the one it really is there, the tab’s script writes down what it held, and the person is asked for the project on that machine', async () => {
      const tab = await sessions.launch({ kind: 'codex', cwd: remoteRepo })
      const held = [repo, real].map(
        (dir) => `${JSON.stringify(dir)} = { trust_level = "untrusted" }`
      )
      const [server, screen] = [
        transports[0].options.configOverrides!.join('\n'),
        vi.mocked(deps.pty.create).mock.calls.at(-1)![0].argv!.join('\n')
      ]
      for (const line of held) {
        expect(server).toContain(line)
        expect(screen).toContain(line)
      }
      const [writesWhatIsHeld] = /^.*\$S\.held.*$/m.exec(scriptOf(tab.id))!
      expect(writesWhatIsHeld).toContain(real)
      expect(asked.mock.calls.map((call) => call.slice(0, 2))).toEqual([[tab.id, remoteRepo]])
    })

    it.each([
      { before: 'without them', stillWithout: true },
      { before: 'with them', stillWithout: false }
    ])(
      'a server that ran on there and was started $before is known as such by the next Koloft, also when the person has said yes meanwhile',
      async ({ stillWithout }) => {
        answer = 'yes'
        const parents = (dir: string): string[] =>
          dir === '/' ? [] : [dir, ...parents(path.posix.dirname(dir))]
        stillRunningAs = [
          'pty-from-the-last-koloft',
          ...new Set(
            (stillWithout ? [repo, real] : []).flatMap(parents).map((dir) => `held=${dir}`)
          )
        ].join('\n')
        await sessions.launch({ kind: 'codex', cwd: remoteRepo, resumeSessionId: key })
        const sent = { threadId: A }
        const opened = await transports[0].options.beforeAThreadOpens!('thread/resume', sent)
        if (stillWithout) expect(opened).toHaveProperty('developerInstructions')
        else expect(opened).toEqual(sent)
      }
    )
  })

  // ADR-0039 ADR-0052
  it('resumed again after a resume that joined the server an earlier tab left there failed to open its tab, joins that server once more and is the tab its requests answer for', async () => {
    stillRunningAs = `pty-from-the-last-koloft\nKOLOFT_TAB_ID=pty-from-the-last-koloft\nKOLOFT_TAB_PASS=${THE_SERVERS_OWN_PASS}\n`
    vi.mocked(deps.pty.nextId).mockReturnValueOnce('pty-failed').mockReturnValueOnce('pty-again')
    vi.mocked(deps.pty.create).mockImplementationOnce(() => {
      throw new Error('the terminal could not open')
    })
    await expect(
      sessions.launch({ kind: 'codex', cwd: remoteRepo, resumeSessionId: key })
    ).rejects.toThrow('the terminal could not open')
    const again = await sessions.launch({ kind: 'codex', cwd: remoteRepo, resumeSessionId: key })
    expect(again.id).toBe('pty-again')
    expect(tabSpeakingAs('pty-from-the-last-koloft')).toBe('pty-again')
    expect(holdsPass('pty-from-the-last-koloft', THE_SERVERS_OWN_PASS)).toBe(true)
  })

  // ADR-0039 ADR-0052
  it.each([
    ['a tab id with a dot', 'pty.from-the-last-koloft', THE_SERVERS_OWN_PASS],
    ['a tab id with a slash', 'pty-from/the-last-koloft', THE_SERVERS_OWN_PASS],
    ['a pass that is not hex', 'pty-whose-pass-is-words', 'the-servers-own-pass'],
    ['a pass in capitals', 'pty-whose-pass-is-capitals', THE_SERVERS_OWN_PASS.toUpperCase()],
    ['a pass too short', 'pty-whose-pass-is-short', THE_SERVERS_OWN_PASS.slice(2)]
  ])(
    'resumed while its server still runs there, joins that server but does not speak for the tab the machine names when that server gives %s',
    async (_, earlier, pass) => {
      stillRunningAs = `pty-from-the-last-koloft\nKOLOFT_TAB_ID=${earlier}\nKOLOFT_TAB_PASS=${pass}\n`
      const launched = await sessions.launch({
        kind: 'codex',
        cwd: remoteRepo,
        resumeSessionId: key
      })
      expect(scriptOf(launched.id)).toContain('/cx/test/pty-from-the-last-koloft"')
      expect(tabSpeakingAs(earlier)).toBe(earlier)
      expect(holdsPass(earlier, pass)).toBe(false)
    }
  )

  it('refuses a resume whose server the machine names with a name that is not a safe one, before it writes anything for that name', async () => {
    stillRunningAs = '../../elsewhere\n'
    await expect(
      sessions.launch({ kind: 'codex', cwd: remoteRepo, resumeSessionId: key })
    ).rejects.toThrow()
    const tabs = path.join(directory, 'tabs')
    const written = fs.existsSync(tabs)
      ? fs
          .readdirSync(tabs, { recursive: true, withFileTypes: true })
          .filter((f) => f.isFile())
          .map((f) => fs.readFileSync(path.join(f.parentPath, f.name), 'utf8'))
          .join('\n')
      : ''
    expect(written).not.toContain('elsewhere')
    expect(ran.filter((cmd) => cmd.includes('elsewhere'))).toEqual([])
  })

  // CODEX§17
  it.each([
    ['still runs there, Koloft starts none of the messages', true],
    ['is gone, Koloft starts the first of the messages', false]
  ])('resumed on the machine where its server %s that wait in its thread', async (_, running) => {
    if (running) stillRunningAs = 'pty-from-the-last-koloft\n'
    await sessions.launch({ kind: 'codex', cwd: remoteRepo, resumeSessionId: key })
    bind(0, A, repo, 1, 'thread/resume')
    const asked = askedOf(transports[0])
    expect(asked).toContain('thread/backgroundTerminals/list')
    expect(asked.includes('thread/queue/start')).toBe(!running)
  })

  it('resumed with no server left there, starts its own under the new tab', async () => {
    const launched = await sessions.launch({ kind: 'codex', cwd: remoteRepo, resumeSessionId: key })
    bind(0, A, repo, 1, 'thread/resume')
    wireStops()
    await sessions.stop(launched.id)
    expect(stopsOf(launched.id)).toBe(1)
  })

  const scriptOf = (tabId: string): string =>
    fs
      .readdirSync(path.join(directory, 'tabs', tabId))
      .map((name) => fs.readFileSync(path.join(directory, 'tabs', tabId, name), 'utf8'))
      .join('\n')

  it('opening an earlier session whose thread the server another open tab of this Koloft uses still lists does not join that server, and starts its own', async () => {
    stillRunningAs = 'pty-from-the-last-koloft\n'
    vi.mocked(deps.pty.nextId).mockReturnValueOnce('pty-first').mockReturnValueOnce('pty-second')
    const first = await sessions.launch({ kind: 'codex', cwd: remoteRepo, resumeSessionId: key })
    bind(0, A, repo, 1, 'thread/resume')
    sessions.store.upsertMember({
      id: B,
      key: codexSessionKey(B, MACHINE),
      workspacePath: remoteRepo,
      cwd: remoteRepo,
      title: 'B session',
      createdAt: 1,
      updatedAt: 1
    })
    await sessions.refreshHistory()
    const second = await sessions.launch({
      kind: 'codex',
      cwd: remoteRepo,
      resumeSessionId: codexSessionKey(B, MACHINE)
    })
    expect(scriptOf(first.id)).toContain('/cx/test/pty-from-the-last-koloft"')
    expect(scriptOf(second.id)).toContain(`/cx/test/${second.id}"`)
    expect(scriptOf(second.id)).not.toContain('pty-from-the-last-koloft')
  })

  // ADR-0039
  it('notes the thread it binds beside its server on the machine at once, without waiting for the keeper to look', async () => {
    const launched = await sessions.launch({ kind: 'codex', cwd: remoteRepo })
    bind(0, A, repo)
    await vi.waitFor(() =>
      expect(ran).toContain(noteThreadBesideTheServerCmd('test', launched.id, A))
    )
  })

  const startsAgain = (transport = 0): Promise<ServerStartedAgain> =>
    (
      transports[transport].options.upstream!(
        () => {},
        () => {},
        () => {}
      ) as unknown as { o: { startServerAgain(): Promise<ServerStartedAgain> } }
    ).o.startServerAgain()

  // ADR-0039 ADR-0052
  it('starts the server of an open tab again by running its tab script on the machine, handing it the tab pass on stdin and never in the command, given as long as a first Codex install there is, and says whether that start worked, failed and with what words of the script there rather than a stray warning of the shell, or never reached the machine', async () => {
    const launched = await sessions.launch({ kind: 'codex', cwd: remoteRepo })
    bind(0, A, repo)
    const again = startTheTabServerAgainCmd(launched.id)
    expect(await startsAgain()).toBe('started')
    expect(fedIn.get(again)).toBe(`${passOf(launched.id)}\n`)
    expect(again).not.toContain(passOf(launched.id))
    const firstInstall = [...timeoutsOf].find(([cmd]) =>
      scriptSentIn(cmd).includes(CODEX_THERE_BEFORE_THE_OWNERS_CONFIG_IS_READ)
    )
    expect(firstInstall?.[1]).toBeGreaterThan(0)
    expect(timeoutsOf.get(again)).toBe(firstInstall?.[1])

    const stderr = 'bash: warning: setlocale: LC_ALL: cannot change locale\n'
    answersOf.set(again, { code: 5, stdout: 'starting\ndisk is full\n', stderr })
    expect(await startsAgain()).toEqual({ failed: 'starting\ndisk is full' })
    for (const linkBroke of [SSH_LINK_BROKE_EXIT, null]) {
      answersOf.set(again, { code: linkBroke })
      expect(await startsAgain()).toBe('machine-unreached')
    }
  })

  // ADR-0039 ADR-0052
  it('a tab that joined the server an earlier tab left counts as attached to an agent that kept running until its server is started again under it, and no longer after', async () => {
    stillRunningAs = `pty-from-the-last-koloft\nKOLOFT_TAB_ID=pty-from-the-last-koloft\nKOLOFT_TAB_PASS=${THE_SERVERS_OWN_PASS}\n`
    const launched = await sessions.launch({ kind: 'codex', cwd: remoteRepo, resumeSessionId: key })
    bind(0, A, repo, 1, 'thread/resume')
    expect(attachedToAnAgentThatKeptRunning(launched.id)).toBe(true)
    for (const [code, said] of [
      [SSH_LINK_BROKE_EXIT, 'machine-unreached'],
      [THE_SERVER_STILL_RUNS_EXIT, 'still-runs']
    ] as const) {
      answersOf.set(startTheTabServerAgainCmd(launched.id), { code })
      expect(await startsAgain()).toBe(said)
      expect(attachedToAnAgentThatKeptRunning(launched.id)).toBe(true)
    }
    answersOf.delete(startTheTabServerAgainCmd(launched.id))
    expect(await startsAgain()).toBe('started')
    expect(attachedToAnAgentThatKeptRunning(launched.id)).toBe(false)
  })
})
