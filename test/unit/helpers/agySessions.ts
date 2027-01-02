import { expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import { EventEmitter } from 'events'
import { runWithATimeLimit } from './childWithATimeLimit'
import {
  AgySessions,
  type AgyHomePick,
  type AgySessionDeps
} from '../../../src/agents/agy/main/agySessions'
import { BackgroundFile } from '../../../src/main/backgroundFile'
import { agySessionKey } from '../../../src/agents/agy/main/agySessionKey'
import type { AgyMachineLaunch, RemoteAgyConfig } from '../../../src/agents/agy/main/agyTab'
import type { Machine } from '../../../src/main/host/machine'
import { TAB_TMUX_NAME_SH } from '../../../src/main/remote/launch'
import { SessionRuntime } from '../../../src/core/agent/sessionRuntime'
import type { SessionEvent } from '../../../src/shared/sessionEvent'
import type { ListedModel } from '../../../src/shared/modelNames'
import { SessionOwnPicks } from '../../../src/main/sessionOwnPicks'
import { NO_USABLE_ACCOUNT } from '../../../src/shared/accountUsage'
import { koloftPrompt } from '../../../src/plugins/sessions/api'
import { keepSkillsIn } from '../../../src/main/agentPlugin'
import { startToolShimAsKoloftDoes as startToolShim } from './agentShims'
import { docsWritingOn } from '../../../src/plugins/docs-writing/api'
import { ownerTyped, type StepFixture } from './agyStore'
import { worktreesOfOneAgent } from './worktreesOfOneAgent'
import { STORED_SESSIONS_UNWIRED } from './storedSessionsUnwired'
import { NO_VERSION_LIST } from './noVersionList'
import { mocks } from './cliRuntimeStandIn'

export const A = '3f1c2b9e-0d4a-4c1e-9a7b-5e6f7a8b9c0d'
export const B = '7a2d4e6f-1b3c-4d5e-8f9a-0b1c2d3e4f5a'
export const CHILD = 'c4d5e6f7-a8b9-4c0d-9e1f-2a3b4c5d6e7f'
export const ESC = '\x1b'
export const osc = (body: string): string => `${ESC}]7501;${body}${ESC}\\`
export const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64')
export const state = (s: string, extra = ''): string => osc(`state=${s}${extra}:app=antigravity`)
export const SERVICE = '/exa.language_server_pb.LanguageServerService/'
export const REAL_PATH = process.env.PATH
export const REMOTE_WS = 'ssh://devbox/home/me/proj'
export const LISTED_TITLE_READ_SETTLES_MS = 300
export const TITLE_LANDS_AFTER_THE_TURN_MS = 1500
export const STANDING_CRON = {
  name: 'schedule',
  args: { CronExpression: '0 * * * *', IsDaemon: true, Prompt: 'Check the build' }
}
export const LOTS_OF_CRON_FIRINGS = 8000
export const TIMER = { name: 'schedule', args: { DurationSeconds: 1800, Prompt: 'Look again' } }
export const killTask = (TaskId: string): Record<string, unknown> => ({
  name: 'manage_task',
  args: { Action: 'kill', TaskId }
})
export const daemon = (CommandLine: string): Record<string, unknown> => ({
  name: 'run_command',
  args: { CommandLine, IsDaemon: true, WaitMsBeforeAsync: 500, toolSummary: 'Dev server startup' }
})
export const command = (CommandLine: string): Record<string, unknown> => ({
  name: 'run_command',
  args: { CommandLine, WaitMsBeforeAsync: 500, toolSummary: 'Probe command' }
})

export let home: string
export let repo: string
export let gemini: string
export let sessions: AgySessions
export let pty: EventEmitter & Record<'write' | 'type' | 'create', ReturnType<typeof vi.fn>>
export let runtime: SessionRuntime
export let ownPicks: SessionOwnPicks
export let created: {
  id: string
  argv: string[]
  env: NodeJS.ProcessEnv
  setForTab: Record<string, string>
}[]
export const fake = { letTheTrajectoryGo: (): void => {} } as {
  agentTools: boolean
  browserEndpoint: string
  picked: AgyHomePick | undefined
  apiKey: string | undefined
  listedModels: () => Promise<ListedModel[] | undefined>
  skipPermissions: boolean
  assist: { role: string } | undefined
  apiAnswers: boolean
  trajectory: unknown
  trajectoriesOf: Record<string, unknown>
  refusesInteraction: ((stepIndex: number) => string | undefined) | undefined
  takesInteractionThenLosesItsReply: (() => 'hangs up' | 'never answers') | undefined
  screenOf: Record<string, string[]>
  cascadeStatus: string | undefined
  trajectoryHeldUntil: Promise<void> | undefined
  letTheTrajectoryGo: () => void
  interactionHeldUntil: Promise<void> | undefined
  backgroundTasks: unknown
  backgroundTasksHeldUntil: Promise<void> | undefined
  streamHandler: ((res: http.ServerResponse) => void) | undefined
}
export let machine: {
  launches: AgyMachineLaunch[]
  ended: string[]
  config: RemoteAgyConfig
  rows: unknown[]
  titles: Record<string, string | undefined>
  titleReads: number
  connected: boolean
  held: boolean
  alive: Set<string>
  attach: boolean
  tmuxThere: string | null
  sh: { script: string; args: string[] }[]
  mirrorPulledThisRun: boolean
  mirrorBeforeThisRun: Map<string, number>
}
export let mirror: string

export function koloftQuitWithTheMirrorAsItIsNow(): void {
  for (const name of fs.readdirSync(mirror)) {
    const file = path.join(mirror, name)
    machine.mirrorBeforeThisRun.set(file, fs.statSync(file).size)
  }
}

export async function koloftRelaunchedWithWhatItRemembered(): Promise<void> {
  ownPicks.flushSync()
  await BackgroundFile.whenAllWritten()
  ownPicks = new SessionOwnPicks(path.join(home, 'session-own-picks.json'))
}

export async function koloftUpdatedWhileTheTabRanOn(
  tabId: string,
  asSaved: (facts: Record<string, unknown>) => Record<string, unknown>,
  whileKoloftWasClosed = (): void => {}
): Promise<void> {
  let saved = ''
  Object.assign(pty, {
    get: (id: string) => ({ id, proc: { pid: process.pid } }),
    noteAgentFacts: (_id: string, facts: unknown) => (saved = JSON.stringify(facts))
  })
  sessions.noteFactsForTheNextKoloft()
  sessions['runs'].clear()
  pty.removeAllListeners()
  const logBytesWhenKoloftLeft = fs.statSync(tabEnv(tabId).KOLOFT_AGY_LOG!).size
  whileKoloftWasClosed()
  await koloftRelaunchedWithWhatItRemembered()
  sessions = new AgySessions(path.join(home, 'agy-sessions.json'), sessions['deps'])
  sessions.takeBack({ tabId, facts: asSaved(JSON.parse(saved)), logBytesWhenKoloftLeft })
}

export let server: http.Server
export let apiCalls: { method: string; body: unknown }[]

export const streamFrame = (value: unknown): Buffer => {
  const body = Buffer.from(JSON.stringify(value))
  const head = Buffer.alloc(5)
  head.writeUInt8(0, 0)
  head.writeUInt32BE(body.length, 1)
  return Buffer.concat([head, body])
}

export const events = (type: SessionEvent['type']): SessionEvent[] =>
  vi
    .mocked(sessions['deps'].events)
    .mock.calls.map(([, e]) => e)
    .filter((e) => e.type === type)

export const tabEnv = (tabId: string): NodeJS.ProcessEnv => {
  const c = created.find((one) => one.id === tabId)!
  return { ...c.env, ...c.setForTab }
}
export const say = (tabId: string, data: string): void => {
  pty.emit('data', { id: tabId, data })
}
export const sent = (method: string): unknown[] =>
  apiCalls.filter((c) => c.method === method).map((c) => c.body)

export function hook(tabId: string, event: string, input: Record<string, unknown> = {}): string {
  const hooks = JSON.parse(
    fs.readFileSync(path.join(fake.picked!.home, 'config', 'hooks.json'), 'utf8')
  ).koloft
  const [first] = hooks[event]
  const command: string = (first.hooks ?? [first])[0].command
  return runWithATimeLimit('/bin/sh', ['-c', command], {
    input: JSON.stringify({ conversationId: A, workspacePaths: [repo], ...input }),
    env: tabEnv(tabId)
  })
}

export const foldersReadHereWithNoAsk = (): string[] => [
  `read_file(${path.join(fs.realpathSync(os.tmpdir()), 'koloft-playwright')})`,
  `read_file(${path.join(home, 'userData', 'element-picks')})`,
  `read_file(${path.join(home, 'userData', 'palette-pictures')})`
]

export function title(tabId: string, input: Record<string, unknown>): void {
  const settings = JSON.parse(
    fs.readFileSync(path.join(fake.picked!.home, 'antigravity-cli', 'settings.json'), 'utf8')
  )
  runWithATimeLimit('/bin/sh', ['-c', settings.title.command], {
    input: JSON.stringify({ agent_state: 'idle', ...input }),
    env: tabEnv(tabId)
  })
}

export async function hooksTaken(tabId: string): Promise<void> {
  const log = tabEnv(tabId).KOLOFT_AGY_LOG!
  const size = fs.statSync(log).size
  await vi.waitFor(() => expect(sessions['runs'].get(tabId)?.log['offset']).toBe(size), {
    timeout: 2000
  })
}

export async function launch(
  extra: Partial<Parameters<AgySessions['launch']>[0]> = {}
): Promise<{ id: string }> {
  return sessions.launch({ kind: 'agy', cwd: repo, ...extra })
}

// AGY§21
export const FLASH_HIGH_AS_AGY_REPORTS_IT = {
  id: 'Gemini 3.8 Flash (High)',
  display_name: 'Gemini 3.8 Flash (High)',
  effort: 'high'
}

// AGY§21
export function callsAroundTheFlashPriceRise(model?: string): {
  lastSecondBefore: StepFixture
  atMidnight: StepFixture
  oldUsd: number
  newUsd: number
} {
  const localMidnight = new Date(2027, 0, 1).getTime()
  const callAt = (ms: number): StepFixture => ({
    type: 'PLANNER_RESPONSE',
    content: 'Done.',
    created_at: new Date(ms).toISOString().replace('.000Z', 'Z'),
    ...(model ? { model } : {}),
    input_tokens: 1000,
    output_tokens: 200,
    cache_read_tokens: 500
  })
  return {
    lastSecondBefore: callAt(localMidnight - 1000),
    atMidnight: callAt(localMidnight),
    oldUsd: (1000 * 0.75 + 200 * 3.75 + 500 * 0.075) / 1e6,
    newUsd: (1000 * 1.5 + 200 * 7.5 + 500 * 0.15) / 1e6
  }
}

// AGY§21
export function namedWithNoVersion(
  family: string,
  effort: string
): { id: string; display_name: string; effort: string } {
  const label = `Gemini ${family} (${effort[0].toUpperCase()}${effort.slice(1)})`
  return { id: label, display_name: label, effort }
}

let koloftFoundTheApi = (): void => {}

export async function boundTab(): Promise<string> {
  const found = new Promise<void>((resolve) => (koloftFoundTheApi = resolve))
  const { id } = await launch()
  title(id, {
    conversation_id: A,
    model: FLASH_HIGH_AS_AGY_REPORTS_IT,
    context_window: { used_percentage: 12 }
  })
  say(id, state('idle'))
  expect(sessions.list()[0]?.nativeSessionId).toBe(A)
  if (fake.apiAnswers) await found
  return id
}

export const encoded = (args: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(args).map(([k, v]) => [k, JSON.stringify(v)]))

export const MADE_AT_STEP = 2

export function writesBeforeTheResume(
  made: string,
  edited: string,
  missing: string
): StepFixture[] {
  const steps: StepFixture[] = [
    { type: 'USER_INPUT', content: ownerTyped('make the files') },
    {
      type: 'PLANNER_RESPONSE',
      tool_calls: [
        { name: 'write_file', args: encoded({ Path: made, Content: 'one\ntwo\n' }) },
        { name: 'edit_file', args: encoded({ Path: missing, Target: 'x', Replacement: 'y' }) }
      ]
    },
    { type: 'GENERIC', status: 'DONE', content: 'Created file.' },
    { type: 'GENERIC', status: 'ERROR', content: `${missing} does not exist` },
    {
      type: 'PLANNER_RESPONSE',
      tool_calls: [{ name: 'replace_file_content', args: encoded({ TargetFile: edited }) }]
    },
    {
      type: 'GENERIC',
      status: 'DONE',
      content: `Edited file://${edited}\n[diff_block_start]\n@@ -1,2 +1,3 @@\n-x\n+y\n+z\n w\n[diff_block_end]`
    },
    {
      type: 'PLANNER_RESPONSE',
      tool_calls: [{ name: 'read_file', args: encoded({ Path: made }) }]
    },
    { type: 'GENERIC', status: 'DONE', content: 'one\ntwo\n' },
    { type: 'PLANNER_RESPONSE', status: 'DONE', content: 'Made them.' }
  ]
  return steps.map((step, i) => ({ step_index: i, ...step }))
}

export function storedMember(id: string, permission?: 'bypass'): void {
  sessions.store.upsertMember({
    id,
    key: agySessionKey(id),
    workspacePath: repo,
    cwd: repo,
    title: 'Saved',
    createdAt: 1,
    updatedAt: 1,
    ...(permission ? { permission } : {})
  })
}

export function useAgySessions(): void {
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', async () => {
        if (!fake.apiAnswers) {
          res.writeHead(503)
          return res.end('down')
        }
        const method = req.url!.slice(SERVICE.length)
        if (method === 'StreamAgentStateUpdates') {
          koloftFoundTheApi()
          return fake.streamHandler ? fake.streamHandler(res) : res.end()
        }
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        apiCalls.push({ method, body })
        const tasksWhenAsked = JSON.stringify(fake.backgroundTasks)
        if (method === 'GetCascadeTrajectory') await fake.trajectoryHeldUntil
        if (method === 'ListBackgroundTasks') await fake.backgroundTasksHeldUntil
        if (method === 'HandleCascadeUserInteraction') {
          await fake.interactionHeldUntil
          const lostAs = fake.takesInteractionThenLosesItsReply?.()
          if (lostAs) return lostAs === 'hangs up' ? req.socket.destroy() : undefined
          const refusal = fake.refusesInteraction?.(body.interaction.stepIndex)
          if (refusal) {
            res.writeHead(500)
            return res.end(refusal)
          }
        }
        const trajectory = fake.trajectoriesOf[body.cascadeId] ?? fake.trajectory
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          method === 'GetCascadeTrajectory'
            ? JSON.stringify({ status: fake.cascadeStatus, trajectory })
            : method === 'ListBackgroundTasks'
              ? tasksWhenAsked
              : '{}'
        )
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  })
  afterAll(() => {
    server.close()
  })
  beforeEach(() => {
    vi.clearAllMocks()
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-sessions-')))
    repo = path.join(home, 'repo')
    fs.mkdirSync(repo)
    fs.mkdirSync(path.join(home, 'userData'))
    gemini = path.join(home, '.gemini')
    const tools = path.join(home, 'tools')
    fs.mkdirSync(tools)
    fs.writeFileSync(path.join(tools, 'playwright-cli'), '')
    fs.writeFileSync(path.join(tools, 'gh'), '')
    const bin = path.join(home, 'bin')
    fs.mkdirSync(bin)
    fs.writeFileSync(
      path.join(bin, 'lsof'),
      `#!/bin/sh\nif [ "$1" = "-t" ]; then cat '${path.join(home, 'lock-holders')}' 2>/dev/null; exit 0; fi\nexec /usr/sbin/lsof "$@"\n`,
      { mode: 0o755 }
    )
    process.env.PATH = `${bin}:${REAL_PATH}`
    mocks.runtime.mockResolvedValue({
      binary: '/fixture/agy',
      env: { HOME: home, PATH: '/usr/bin:/bin' },
      version: '1.4.0',
      verified: true
    })
    created = []
    fake.agentTools = false
    fake.browserEndpoint = ''
    fake.picked = { account: 'work', home: path.join(home, 'agy-homes', 'work') }
    fake.apiKey = undefined
    fake.listedModels = async () => undefined
    ownPicks = new SessionOwnPicks(path.join(home, 'session-own-picks.json'))
    fake.skipPermissions = false
    fake.assist = undefined
    fake.apiAnswers = false
    fake.trajectoryHeldUntil = undefined
    fake.interactionHeldUntil = undefined
    fake.trajectory = undefined
    fake.trajectoriesOf = {}
    fake.refusesInteraction = undefined
    fake.takesInteractionThenLosesItsReply = undefined
    fake.screenOf = {}
    fake.cascadeStatus = undefined
    fake.backgroundTasks = {}
    fake.backgroundTasksHeldUntil = undefined
    fake.streamHandler = undefined
    apiCalls = []
    machine = {
      launches: [],
      ended: [],
      config: {
        ownersSettings: {},
        ownersHooks: {},
        ownSettings: {},
        accountsSettings: [],
        home: '/home/me',
        shellFiles: '',
        ownersSkills: undefined
      },
      rows: [],
      titles: {},
      titleReads: 0,
      connected: true,
      held: false,
      alive: new Set(),
      attach: false,
      tmuxThere: null,
      sh: [],
      mirrorPulledThisRun: true,
      mirrorBeforeThisRun: new Map()
    }
    mirror = path.join(home, 'mirror-hooks')
    fs.mkdirSync(mirror)
    let tab = 0
    pty = Object.assign(new EventEmitter(), {
      nextId: vi.fn(() => `pty-${++tab}`),
      create: vi.fn(
        (args: {
          id: string
          argv: string[]
          processEnv: NodeJS.ProcessEnv
          envSetForThisTab?: Record<string, string>
        }) => {
          created.push({
            id: args.id,
            argv: args.argv,
            env: args.processEnv,
            setForTab: args.envSetForThisTab ?? {}
          })
          return { id: args.id, startedAt: Date.now(), proc: { pid: process.pid } }
        }
      ),
      write: vi.fn(),
      type: vi.fn(async () => undefined),
      wakeReady: vi.fn(),
      kill: vi.fn(),
      clearResumeIntent: vi.fn()
    })
    runtime = new SessionRuntime()
    const deps: AgySessionDeps = {
      ...STORED_SESSIONS_UNWIRED,
      pty: pty as unknown as AgySessionDeps['pty'],
      runtime,
      projectInfo: (p) => ({ root: p.startsWith('ssh://') ? REMOTE_WS : repo, treeRoot: p }),
      remoteDirExists: async () => true,
      worktreesOfEveryAgent: worktreesOfOneAgent(() => sessions.store),
      changed: vi.fn(() => ownPicks.note(sessions.list().map((s) => ({ ...s, backendId: 'agy' })))),
      pinnedWorkspaces: () => [],
      rereadRows: () => {},
      events: vi.fn((tabId, event) => sessions.observe(tabId, event)),
      error: vi.fn(),
      noAccountMessage: (backend) => NO_USABLE_ACCOUNT[backend],
      koloftPrompt,
      userData: path.join(home, 'userData'),
      testedVersions: NO_VERSION_LIST,
      openShimRoot: path.join(home, 'agy-open'),
      scriptsDir: path.join(home, 'scripts'),
      ownersGemini: () => gemini,
      accountNames: () => ['work'],
      keepSkillsIn,
      docsWritingOn,
      pickHome: () => fake.picked,
      apiKeyOf: async () => fake.apiKey,
      keptPickOf: (key) => ownPicks.of('agy', key),
      listedModels: () => fake.listedModels(),
      playwrightBin: tools,
      startToolShim,
      screenLines: async (tabId) => fake.screenOf[tabId],
      browserEndpoint: async () => fake.browserEndpoint,
      builtInStatusLine: () => undefined,
      skipPermissions: () => fake.skipPermissions,
      assistOf: () => fake.assist,
      agent: { enabled: () => fake.agentTools, answer: vi.fn() },
      gitAccounts: { configEnv: (env) => env, ghWrapper: path.join(tools, 'gh') },
      remote: {
        machine: () =>
          ({
            name: 'devbox',
            packageName: () => 'm-test',
            updateSwitches: () => async () => ({}),
            tabFiles: (tabId: string) => ({
              dir: path.join(home, 'remote', 'tabs', tabId),
              pushedLine: () => ''
            }),
            runScript: async (script: string) =>
              script === TAB_TMUX_NAME_SH ? machine.tmuxThere : null,
            sh: async (script: string, args: string[]) => {
              machine.sh.push({ script, args })
              return { code: 0, stdout: Buffer.from(''), stderr: '' }
            },
            tmux: {
              end: async (name: string) => {
                machine.ended.push(name)
                return undefined
              },
              endedByKoloft: async (id: string) => machine.ended.includes(`k-${id}`)
            }
          }) as unknown as Machine,
        saidWhenTheMachineWantsAPasswordFirst: () => 'sign in there first',
        hosts: () => ['devbox'],
        keyed: (host, p) => `ssh://${host}${p}`,
        mirrorDir: () => mirror,
        mirrorGemini: () => path.join(home, 'mirror-gemini'),
        alive: () => machine.alive,
        connected: () => machine.connected,
        nextPull: async () => undefined,
        sizeInTheMirrorBeforeThisRun: (file) => machine.mirrorBeforeThisRun.get(file) ?? 0,
        mirrorPulledThisRun: () => machine.mirrorPulledThisRun,
        setupLine: () => undefined
      }
    }
    sessions = new AgySessions(path.join(home, 'agy-sessions.json'), deps)
  })
  afterEach(async () => {
    fake.letTheTrajectoryGo()
    await sessions.stopAll()
    process.env.PATH = REAL_PATH
    await BackgroundFile.whenAllWritten()
    fs.rmSync(home, { recursive: true, force: true })
  })
}
