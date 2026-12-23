import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawnSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { app } from 'electron'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-standing-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

afterAll(() => fs.rmSync(app.getPath('userData'), { recursive: true, force: true }))

vi.mock('../../src/main/cliRuntime', () => ({
  resolveCliRuntime: async (spec: {
    command: string
    environment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv
  }) => ({
    binary: `/fixture/${spec.command}`,
    env: spec.environment({ HOME: process.env.HOME, PATH: '/usr/bin:/bin' }),
    version: '999.0.0',
    verified: true
  })
}))

vi.mock('../../src/agents/codex/main/codexTransport', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/agents/codex/main/codexTransport')>()
  const { CodexRpcThatTrustsEveryHookItIsGiven } = await import('./helpers/codexRpcStub')
  return {
    ...real,
    createCodexTransport: async (options: {
      upstream?: (frame: () => void, failure: () => void) => { stop(): Promise<void> }
    }) => {
      const upstream = options.upstream?.(
        () => {},
        () => {}
      )
      return {
        url: 'unix:///test/rpc.sock',
        stop: async () => {
          await upstream?.stop()
        },
        request: async () => ({})
      }
    },
    CodexRpc: CodexRpcThatTrustsEveryHookItIsGiven
  }
})

import type { BackendId, CreateTabOptions } from '@shared/types'
import { agySessionKey } from '../../src/agents/agy/main/agySessionKey'
import { sessionStartOutput, writeAgyScripts } from '../../src/agents/agy/main/agyHooks'
import { codexSessionKey } from '../../src/agents/codex/main/codexSessionKey'
import { noticeFile } from '../../src/main/hookFiles'
import { tabPackageDir } from '../../src/main/remote/paths'
import {
  LAUNCHED_WITH_SUFFIX,
  renewStandingFile,
  STANDING_SUFFIX,
  standingFiles,
  THE_STANDING_INSTRUCTIONS_CHANGED,
  writeStandingFiles
} from '../../src/main/standingInstructions'
import {
  agySessionsIn,
  claudeBackendIn,
  codexSessionsIn,
  filesUnder,
  MACHINE,
  MACHINE_FOLDER,
  makeWorld,
  ON_THE_MACHINE,
  recordingPty,
  recordingSsh,
  standInForKoloftsPrompt,
  type TabStarted,
  type World
} from './helpers/agentTabs'
import { envOutsideATab } from './helpers/envOutsideATab'
import { setupHookScripts } from './helpers/hookScripts'

const TAB = 'pty-t1'
const C = '3f1c2b9e-0d4a-4c1e-9a7b-5e6f7a8b9c0d'
const D = '7a2d4e6f-1b3c-4d5e-8f9a-0b1c2d3e4f5a'
const CHILD = 'c4d5e6f7-a8b9-4c0d-9e1f-2a3b4c5d6e7f'
const OLD = 'Written by the owner for this workspace\nAnswer in "English".'
const NEW = 'Written by the owner for this workspace\nAnswer in Chinese.\n用 `$HOME` 和 \\ 也行。'
const TOLD_THE_NEW_TEXT = `${THE_STANDING_INSTRUCTIONS_CHANGED}\n\n${NEW}\n\n`

let world: World
let stops: (() => Promise<void>)[]

beforeEach(() => {
  world = makeWorld()
  stops = []
})

afterEach(async () => {
  try {
    for (const stop of stops) await stop()
  } finally {
    await world.gone()
  }
})

function runHook(
  argv: string[],
  input: Record<string, unknown>,
  env: Record<string, string>
): string {
  const ran = spawnSync(argv[0], argv.slice(1), {
    input: JSON.stringify(input),
    encoding: 'utf8',
    env: { ...envOutsideATab(), ...env }
  })
  if (ran.status !== 0) throw new Error(`hook exited ${ran.status}: ${ran.stderr}`)
  return ran.stdout
}

interface HooksOfOneAgent {
  turn(tab: string, conversation: string): string
  callsATool(tab: string, conversation: string): string
  subagentWorks(tab: string, itsParent: string): string
  compacts?(tab: string, conversation: string): void
}

const additionalContext = (out: string): string =>
  out ? (JSON.parse(out).hookSpecificOutput.additionalContext as string) : ''

function claudeHooks(regDir: string): HooksOfOneAgent {
  const { hookScript } = setupHookScripts()
  const fire = (tab: string, event: string, input: Record<string, unknown>): string =>
    additionalContext(runHook([hookScript, regDir, tab, event], input, {}))
  const callsATool = (tab: string, session_id: string, by = {}): string =>
    fire(tab, 'tool', { session_id, ...by, hook_event_name: 'PostToolUse', tool_name: 'Read' })
  return {
    turn: (tab, session_id) =>
      fire(tab, 'prompt', { session_id, hook_event_name: 'UserPromptSubmit', prompt: 'go on' }),
    callsATool,
    subagentWorks: (tab, itsParent) => callsATool(tab, itsParent, { agent_id: 'a1' }),
    compacts: (tab, session_id) =>
      void fire(tab, 'start', { session_id, hook_event_name: 'SessionStart', source: 'compact' })
  }
}

function codexHooks(regDir: string): HooksOfOneAgent {
  const { codexReplyLanguage } = setupHookScripts()
  const fire = (tab: string, event: string, input: Record<string, unknown>): string =>
    additionalContext(
      runHook(['bash', codexReplyLanguage, event], input, {
        KOLOFT_CODEX_SAID: path.join(regDir, `${tab}.said`),
        KOLOFT_NOTICE: noticeFile(regDir, tab)
      })
    )
  const callsATool = (tab: string, session_id: string, by = {}): string =>
    fire(tab, 'tool', { session_id, ...by, hook_event_name: 'PostToolUse', tool_name: 'Bash' })
  return {
    turn: (tab, session_id) =>
      fire(tab, 'prompt', { session_id, hook_event_name: 'UserPromptSubmit', prompt: 'go on' }),
    callsATool,
    subagentWorks: (tab, itsParent) => callsATool(tab, itsParent, { agent_id: 'a1' })
  }
}

type AgyStep = { systemMessage?: { systemMessage: string }; ephemeralMessage?: string }

function agyHooks(regDir: string): HooksOfOneAgent {
  const { hook } = writeAgyScripts(path.join(world.home, 'agy-scripts'))
  const startedWith = path.join(world.home, 'agy-start.json')
  fs.writeFileSync(startedWith, sessionStartOutput(OLD))
  const transcriptOf = (conversation: string): string =>
    path.join(world.home, `${conversation}.jsonl`)
  const happens = (conversation: string, step: Record<string, unknown>): void =>
    fs.appendFileSync(transcriptOf(conversation), `${JSON.stringify(step)}\n`)
  const callsTheModel = (tab: string, conversationId: string): string => {
    const out = runHook(
      ['/bin/sh', hook, 'PreInvocation'],
      { conversationId, transcriptPath: transcriptOf(conversationId) },
      { KOLOFT_NOTICE: noticeFile(regDir, tab), KOLOFT_AGY_START: startedWith }
    )
    const steps = out ? (JSON.parse(out).injectSteps as AgyStep[]) : []
    const kept = steps.flatMap((step) => step.systemMessage?.systemMessage ?? [])
    for (const text of kept)
      happens(conversationId, {
        type: 'SYSTEM_MESSAGE',
        content: `The following system message was injected by a PreInvocation hook:\n${text}`
      })
    return kept.join('\n')
  }
  return {
    turn: callsTheModel,
    callsATool: callsTheModel,
    subagentWorks: (tab) => callsTheModel(tab, CHILD),
    compacts: (_tab, conversation) => happens(conversation, { type: 'CHECKPOINT' })
  }
}

const HOOKS: [string, (regDir: string) => HooksOfOneAgent][] = [
  ['Claude Code', claudeHooks],
  ['Codex', codexHooks],
  ['Antigravity', agyHooks]
]

// ADR-0063
describe.each(HOOKS)(
  "what %s's own hooks tell a conversation when the text from Koloft and the owner is no longer the one it was told",
  (_agent, hooksOf) => {
    let hooks: HooksOfOneAgent
    let nothingExtra: string

    const opens = (tab: string, text: string, resumes?: string): void =>
      writeStandingFiles(world.regDir, tab, { text, resumes })

    beforeEach(() => {
      hooks = hooksOf(world.regDir)
      nothingExtra = hooks.turn('a-tab-with-no-such-files', C)
      expect(nothingExtra).not.toContain(THE_STANDING_INSTRUCTIONS_CHANGED)
    })

    it('opened again after the text changed, it is told the new text whole at its next turn and never again; a tab closed before any turn uses that up for nobody; opened again with nothing changed, it is sent what it always was', () => {
      opens('first', OLD)
      expect(hooks.turn('first', C)).toBe(nothingExtra)
      opens('unchanged', OLD, C)
      expect(hooks.turn('unchanged', C)).toBe(nothingExtra)

      opens('closed-before-a-turn', NEW, C)
      opens('changed', NEW, C)
      expect(hooks.turn('changed', C)).toBe(TOLD_THE_NEW_TEXT + nothingExtra)
      expect(hooks.turn('changed', C)).toBe(nothingExtra)
      expect(hooks.callsATool('changed', C)).toBe(nothingExtra)

      opens('unchanged-since', NEW, C)
      expect(hooks.turn('unchanged-since', C)).toBe(nothingExtra)
    })

    it('one Koloft kept no note about is told once when it is opened again, also in the middle of a turn; a subagent, a conversation begun by /clear in that tab and one in a new tab are told nothing', () => {
      opens('opened-again', NEW, C)
      expect(hooks.subagentWorks('opened-again', C)).not.toContain(
        THE_STANDING_INSTRUCTIONS_CHANGED
      )
      expect(hooks.callsATool('opened-again', C)).toContain(TOLD_THE_NEW_TEXT)
      expect(hooks.turn('opened-again', C)).toBe(nothingExtra)
      expect(hooks.turn('opened-again', D)).toBe(nothingExtra)

      opens('new', NEW)
      expect(hooks.turn('new', '9b8c7d6e-5f4a-4b3c-8d2e-1f0a9b8c7d6e')).toBe(nothingExtra)
    })
  }
)

// ADR-0062 ADR-0063
describe.each(HOOKS.filter(([agent]) => agent !== 'Codex'))(
  'a %s process that ran on without Koloft, started with the text of that time',
  (_agent, hooksOf) => {
    it('taken back after the text changed, its conversation is told the new text once, and once more after each compaction, which brings the old text back; so is one begun there by /clear; taken back with nothing changed, neither is told anything', () => {
      const hooks = hooksOf(world.regDir)
      writeStandingFiles(world.regDir, TAB, { text: OLD })
      const hears = (conversation: string): number =>
        hooks.turn(TAB, conversation).split(TOLD_THE_NEW_TEXT).length - 1
      expect(hears(C)).toBe(0)

      renewStandingFile(world.regDir, TAB, OLD)
      expect(hooks.turn(TAB, C)).not.toContain(THE_STANDING_INSTRUCTIONS_CHANGED)
      hooks.compacts!(TAB, C)
      expect(hooks.turn(TAB, C)).not.toContain(THE_STANDING_INSTRUCTIONS_CHANGED)

      renewStandingFile(world.regDir, TAB, NEW)
      expect([hears(C), hears(C)]).toEqual([1, 0])
      for (const _compaction of [1, 2]) {
        hooks.compacts!(TAB, C)
        const next = hooks.turn(TAB, C)
        expect(next).toContain(TOLD_THE_NEW_TEXT)
        expect(next.lastIndexOf(NEW)).toBeGreaterThan(next.lastIndexOf(OLD))
        expect(hears(C)).toBe(0)
      }
      expect([hears(D), hears(D)]).toEqual([1, 0])
    })
  }
)

interface Launched {
  files: string
  started: TabStarted[]
}

type Launch = (opts: Partial<CreateTabOptions>, workspace?: string) => Promise<Launched>

const filesOfTheTab = (cwd: string): string =>
  filesUnder(cwd.startsWith('ssh://') ? tabPackageDir(world.userData, TAB) : world.regDir)

const LAUNCH: Record<BackendId, (cwd: string) => Launch> = {
  claude: (cwd) => async (opts, workspace) => {
    const { pty, started } = recordingPty(TAB)
    const backend = claudeBackendIn(world, pty, {
      machine: { run: recordingSsh().run },
      workspaceOfEverySession: workspace
    })
    const made = await backend.create({ kind: 'claude', cwd, tabId: TAB, ...opts })
    if (!made.ok) throw new Error(`launch refused: ${made.code}`)
    return { files: filesOfTheTab(cwd), started }
  },
  codex: (cwd) => async (opts) => {
    const { pty, started } = recordingPty(TAB)
    const sessions = codexSessionsIn(world, pty, {
      ranOnTheMachine: [],
      run: () => ({ code: 1, stdout: '', stderr: '' })
    })
    stops.push(() => sessions.stopAll())
    await sessions.launch({ kind: 'codex', cwd, tabId: TAB, ...opts })
    return { files: filesOfTheTab(cwd), started }
  },
  agy: (cwd) => async (opts) => {
    const { pty, started } = recordingPty(TAB)
    const sessions = agySessionsIn(world, pty, {
      machine: { run: recordingSsh().run },
      apiKey: 'api-key-of-the-koloft-account',
      agentTools: true
    })
    stops.push(() => sessions.stopAll())
    await sessions.launch({ kind: 'agy', cwd, tabId: TAB, trustFolder: true, ...opts })
    return { files: filesOfTheTab(cwd), started }
  }
}

const KEY_OF: Record<BackendId, (id: string, machine?: string) => string> = {
  claude: (id) => id,
  codex: codexSessionKey,
  agy: agySessionKey
}

const SIX_KINDS = (['claude', 'codex', 'agy'] as const).flatMap((agent) =>
  [undefined, MACHINE].map((machine) => ({ agent, machine, where: machine ?? 'this Mac' }))
)

const OWNERS = ['For every workspace: be brief.', 'For this one: answer in Chinese.']

describe.each(SIX_KINDS)('a $agent session on $where', ({ agent, machine }) => {
  const launch: Launch = (opts) => LAUNCH[agent](machine ? ON_THE_MACHINE : world.repo)(opts)

  it("leaves for its hooks the version of Koloft's prompt and the owner's instructions it starts with and, opened again, which conversation that is, by the agent's own id; a new session names none", async () => {
    world.instructionsOf = () => OWNERS
    const text = [standInForKoloftsPrompt(agent), ...OWNERS].join('\n\n')
    const launchedWith = (resumes?: string): string =>
      standingFiles({ text, resumes })[LAUNCHED_WITH_SUFFIX]

    expect((await launch({})).files).toContain(launchedWith())
    expect((await launch({ resumeSessionId: KEY_OF[agent](C, machine) })).files).toContain(
      launchedWith(C)
    )
  })

  it('launched with a text of its own, as the guided connector setup is, leaves its hooks nothing', async () => {
    world.instructionsOf = () => OWNERS
    const { files, started } = await launch({ ownerText: 'SET UP THE CONNECTOR' })
    expect(started).toHaveLength(1)
    for (const suffix of [LAUNCHED_WITH_SUFFIX, STANDING_SUFFIX])
      expect(files).not.toContain(TAB + suffix)
  })

  it.runIf(!machine)('launched as the butler, leaves its hooks nothing', async () => {
    world.instructionsOf = () => OWNERS
    const { files, started } = await launch({ conductor: true, role: 'ROLE' })
    expect(started).toHaveLength(1)
    for (const suffix of [LAUNCHED_WITH_SUFFIX, STANDING_SUFFIX])
      expect(files).not.toContain(TAB + suffix)
  })
})

// ADR-0063
it('a tab launched with no such files, as the butler is, is given none when Koloft takes it back', () => {
  renewStandingFile(world.regDir, TAB, NEW)
  expect(fs.readdirSync(world.regDir)).toEqual([])
})

it('a Claude Code session opened again in a worktree, on this Mac and on another machine, gets the instructions of its workspace, not of the worktree folder', async () => {
  const worktree = (folder: string): string => `${folder}/.claude/worktrees/wt`
  fs.mkdirSync(worktree(world.repo), { recursive: true })
  const places = [
    [world.repo, worktree(world.repo)],
    [ON_THE_MACHINE, `ssh://${MACHINE}${worktree(MACHINE_FOLDER)}`]
  ]
  for (const [workspace, cwd] of places) {
    world.instructionsOf = (asked) => [`Instructions of ${asked}.`]
    const { files, started } = await LAUNCH.claude(cwd)({ resumeSessionId: C }, workspace)
    const handed = JSON.stringify(started[0].extraEnv) + files
    expect(handed).toContain(`Instructions of ${workspace}.`)
    expect(handed).not.toContain(`Instructions of ${cwd}.`)
  }
})
