import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawnSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { app } from 'electron'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-job-moves-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

afterAll(() => fs.rmSync(app.getPath('userData'), { recursive: true, force: true }))

import { shq } from '@shared/shellQuote'
import type { CreateTabOptions } from '@shared/types'
import { machineHookSettings } from '../../src/agents/claude/main/backend'
import { ClaudeDialogWatch } from '../../src/agents/claude/main/claudeDialogWatch'
import { writeTabHookSettings } from '../../src/agents/claude/main/claudeHooks'
import { aMomentLaterForAMove } from '../../src/agents/claude/main/jobMoves'
import { tabPackageDir } from '../../src/main/remote/paths'
import {
  claudeBackendIn,
  makeWorld,
  ON_THE_MACHINE,
  recordingPty,
  recordingSsh,
  type World
} from './helpers/agentTabs'
import { setupHookScripts } from './helpers/hookScripts'

const TAB = 'pty-t1'
const JOB_THAT_EDITS: Partial<CreateTabOptions> = { scheduled: true, permission: 'acceptEdits' }

interface Settings {
  hooks: Record<string, { matcher?: string; hooks: { type: string; command: string }[] }[]>
}

let world: World
beforeEach(() => {
  world = makeWorld()
})
afterEach(() => world.gone())

async function settingsHandedTo(cwd: string, spec: Partial<CreateTabOptions>): Promise<Settings> {
  const hookPaths = setupHookScripts()
  const dir = cwd === ON_THE_MACHINE ? tabPackageDir(world.userData, TAB) : hookPaths.settingsDir
  const backend = claudeBackendIn(world, recordingPty(TAB).pty, {
    machine: {
      run: recordingSsh().run,
      hookSettings: (tabId, machineDir, allowKoloft, playwrightServers, mayMoveFiles) =>
        machineHookSettings(tabId, machineDir, false, allowKoloft, playwrightServers, mayMoveFiles)
    },
    hookSettings: (tabId, allowKoloft, conductor, playwrightServers, claude) =>
      writeTabHookSettings(
        hookPaths,
        tabId,
        undefined,
        allowKoloft,
        conductor,
        playwrightServers,
        claude
      )
  })
  const made = await backend.create({ kind: 'claude', cwd, tabId: TAB, ...spec })
  if (!made.ok) throw new Error(`launch refused: ${made.code}`)
  return JSON.parse(fs.readFileSync(path.join(dir, `${TAB}.json`), 'utf8'))
}

const asksHookOf = (settings: Settings): { type: string; command: string } =>
  settings.hooks.PermissionRequest[0].hooks[0]

// CC§14
const A_RULE = (ruleContent: string): object => ({
  type: 'addRules',
  rules: [{ toolName: 'Bash', ruleContent }],
  behavior: 'allow',
  destination: 'localSettings'
})
const A_FOLDER = { type: 'addDirectories', directories: ['/Users/me/proj'], destination: 'session' }

interface Asked {
  permission_mode?: string
  tool_name?: string
  tool_input?: object
  permission_suggestions?: object[]
}

// CC§14
const askedOf = (command: string, asked: Asked = {}): string =>
  JSON.stringify({
    session_id: 'fb0c5a3e-0000-4000-8000-000000000000',
    transcript_path: '/Users/me/.claude/projects/-Users-me-proj/fb0c5a3e.jsonl',
    cwd: '/Users/me/proj',
    prompt_id: '6a1d3c1e-0000-4000-8000-000000000000',
    permission_mode: 'acceptEdits',
    effort: { level: 'high' },
    model: { id: 'claude-opus-5-6', display_name: 'Opus 5.6' },
    context_window: { used_percentage: 12 },
    hook_event_name: 'PermissionRequest',
    tool_name: 'Bash',
    tool_input: { command, description: 'Tidy up' },
    permission_suggestions: [A_RULE(command)],
    ...asked
  })

describe.each([
  { place: 'on this Mac', cwd: () => world.repo },
  { place: 'over SSH', cwd: () => ON_THE_MACHINE }
])('Claude Code $place', ({ cwd }) => {
  it('a scheduled job that may edit files without asking is handed the settings of a tab opened by hand, but for what answers its questions', async () => {
    const byHand = await settingsHandedTo(cwd(), {})
    const job = await settingsHandedTo(cwd(), JOB_THAT_EDITS)
    expect(asksHookOf(job).command).not.toBe(asksHookOf(byHand).command)
    asksHookOf(job).command = asksHookOf(byHand).command
    expect(job).toEqual(byHand)
  })

  it.each<{ who: string; spec: Partial<CreateTabOptions> }>([
    { who: 'a tab opened by hand in accept-edits mode', spec: { permission: 'acceptEdits' } },
    {
      who: 'a job with the same permission as other sessions',
      spec: { scheduled: true, permission: 'default' }
    },
    { who: 'a job that never asks', spec: { scheduled: true, permission: 'bypass' } }
  ])('$who is handed the settings it was handed before', async ({ spec }) => {
    expect(await settingsHandedTo(cwd(), spec)).toEqual(await settingsHandedTo(cwd(), {}))
  })

  describe('a question of a scheduled job that may edit files without asking', () => {
    const DONE_WITHOUT_ASKING = 'done without asking'
    const PASSED_ON_WHOLE = "passed on whole to Koloft's own hook"
    const KOLOFTS_ANSWER = '{"said":"by Koloft\'s own hook"}'

    let jobs: World
    let command: string
    let ownHooksArguments: string
    const heard = (): string => path.join(jobs.home, 'heard')
    const sh = (line: string, input = ''): string =>
      spawnSync('/bin/sh', ['-c', line], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH, HOME: jobs.home },
        input
      }).stdout

    beforeAll(async () => {
      jobs = world = makeWorld()
      command = asksHookOf(await settingsHandedTo(cwd(), JOB_THAT_EDITS)).command
      const ownHook = asksHookOf(await settingsHandedTo(cwd(), {})).command
      const script = sh(`set -- ${ownHook}; printf %s "$1"`)
      ownHooksArguments = sh(`set -- ${ownHook}; shift; printf '<%s>' "$@"`)
      fs.mkdirSync(path.dirname(script), { recursive: true })
      fs.writeFileSync(
        script,
        `#!/bin/sh\n{ printf '<%s>' "$@"; echo; cat; } > "$HOME/heard"\nprintf %s ${shq(KOLOFTS_ANSWER)}\n`,
        { mode: 0o755 }
      )
    })
    afterAll(() => jobs.gone())

    function answerTo(asked: string): string {
      fs.rmSync(heard(), { force: true })
      const said = sh(command, asked)
      if (!fs.existsSync(heard())) {
        expect(JSON.parse(said)).toEqual({
          hookSpecificOutput: {
            hookEventName: 'PermissionRequest',
            decision: { behavior: 'allow' }
          }
        })
        return DONE_WITHOUT_ASKING
      }
      expect(said).toBe(KOLOFTS_ANSWER)
      expect(fs.readFileSync(heard(), 'utf8').trimEnd()).toBe(`${ownHooksArguments}\n${asked}`)
      return PASSED_ON_WHOLE
    }

    it.each([
      ['a rename', 'mv a.txt b.txt'],
      ['a move into a folder by full path', 'mv /Users/me/proj/a.txt src/lib/'],
      ['names in quotes with a space', `mv "My File.txt" 'Your File.txt'`],
      ['names in another script', 'mv 文件.txt "新 文件é.txt"']
    ])('one plain mv, %s, is done without asking: %s', (_, line) => {
      expect(answerTo(askedOf(line))).toBe(DONE_WITHOUT_ASKING)
    })

    it('one plain mv is done without asking whatever its description says, or with none, and with a time limit', () => {
      const command = 'mv a b'
      const description = 'Runs "mv a b" && {mv}, c:\\ }\n$HOME `d` [e] "'
      for (const tool_input of [
        { command },
        { command, description },
        { description, command },
        { command, timeout: 5000, description }
      ])
        expect(answerTo(askedOf(command, { tool_input }))).toBe(DONE_WITHOUT_ASKING)
    })

    it.each([
      ['joined with &&', 'mv a b && touch b/x'],
      ['joined with && and no spaces', 'mv a b&&ls'],
      ['joined with ;', 'mv a b;ls'],
      ['joined after another command', 'mkdir d && mv a.txt d/'],
      ['joined with |', 'mv a b|cat'],
      ['joined with a line break', 'mv a b\ntouch b/x'],
      ['sent to the background', 'mv a b&'],
      ['with a redirect', 'mv a b>log'],
      ['with three names', 'mv a b t/'],
      ['with one name', 'mv a'],
      ['with a flag', 'mv -f a'],
      ['with a flag and two names', 'mv -f a b'],
      ['with a flag last', 'mv a -f'],
      ['with a flag in single quotes', "mv '-t' a"],
      ['with a flag in double quotes', 'mv a "-f"'],
      ['with a variable', 'mv $A b'],
      ['with a variable in a quoted name', 'mv a "$B"'],
      ['with a command as a name', 'mv a `pwd`'],
      ['with a command in a quoted name', 'mv a "$(pwd)"'],
      ['with a wildcard', 'mv a/* t'],
      ['with braces', 'mv {a,b} t'],
      ['with a name partly in quotes', `mv a'b c' d`],
      ['with a backslash', 'mv a\\ b c'],
      ['with a comment', 'mv a #b'],
      ['to the folder the shell was in before', 'mv a.txt ~-/x'],
      ['to the folder the shell is in, by its short form', 'mv a.txt ~+/x'],
      ["from another user's home", 'mv ~someone/x .'],
      ['behind another command', 'timeout 5 mv a b'],
      ['handed to another shell', "sh -c 'mv a b'"]
    ])('a mv %s still goes to the person: %s', (_, line) => {
      expect(answerTo(askedOf(line))).toBe(PASSED_ON_WHOLE)
    })

    it.each<[string, string, Asked]>([
      [
        'a mv to outside the project or onto a guarded file, for which Claude Code asks for a folder',
        'mv a.txt .mcp.json',
        { permission_suggestions: [A_FOLDER] }
      ],
      [
        'a mv for which Claude Code asks for a folder beside the rule',
        'mv a.txt b.txt',
        { permission_suggestions: [A_RULE('mv a.txt b.txt'), A_FOLDER] }
      ],
      [
        'a mv Claude Code offers no way to allow for good',
        'mv a.txt b.txt',
        { permission_suggestions: undefined }
      ],
      [
        'a mv once a person has put the tab in manual mode',
        'mv a.txt b.txt',
        { permission_mode: 'default' }
      ],
      [
        "a mv that asks to run outside Claude Code's sandbox",
        'mv a.txt b.txt',
        {
          tool_input: {
            command: 'mv a.txt b.txt',
            description: 'Tidy up',
            dangerouslyDisableSandbox: true
          }
        }
      ],
      [
        "a mv that asks first of all to run outside Claude Code's sandbox",
        'mv a.txt b.txt',
        { tool_input: { dangerouslyDisableSandbox: true, command: 'mv a.txt b.txt' } }
      ],
      [
        'a mv that asks to run in the background',
        'mv a.txt b.txt',
        { tool_input: { command: 'mv a.txt b.txt', run_in_background: true } }
      ],
      ['another command', 'npm test', {}],
      [
        'another tool with a command that reads like a plain mv',
        'mv a.txt b.txt',
        { tool_name: 'Monitor' }
      ],
      [
        'a question of Claude itself',
        '',
        {
          tool_name: 'AskUserQuestion',
          tool_input: { questions: [{ question: 'mv a.txt b.txt?', options: [] }] },
          permission_suggestions: undefined
        }
      ],
      [
        "another tool that is handed a plain mv's whole question",
        '',
        {
          tool_name: 'mcp__notes__delete',
          tool_input: { note: JSON.parse(askedOf('mv a.txt b.txt')) },
          permission_suggestions: [A_RULE('mcp__notes__delete')]
        }
      ],
      [
        "another tool that is handed a plain mv's whole question, and that offers no rule",
        '',
        {
          tool_name: 'mcp__notes__delete',
          tool_input: { note: JSON.parse(askedOf('mv a.txt b.txt')) },
          permission_suggestions: undefined
        }
      ],
      [
        'another command whose description holds the text of a plain mv',
        'rm -rf a',
        {
          tool_input: {
            command: 'rm -rf a',
            description: askedOf('mv a.txt b.txt').slice(1, -1)
          }
        }
      ],
      [
        'a joined line that holds the text of a plain mv',
        `rm -rf a; echo '${askedOf('mv a.txt b.txt')}'`,
        {}
      ]
    ])('%s still goes to the person', (_, line, asked) => {
      expect(answerTo(askedOf(line, asked))).toBe(PASSED_ON_WHOLE)
    })

    it('a question with quotes, a $, a backtick, a line ASKED and other scripts in it is passed on letter for letter', () => {
      expect(answerTo(askedOf(`echo "$HOME" '\`id\`' \\n %s\nASKED\n文件 é`))).toBe(PASSED_ON_WHOLE)
    })
  })
})

const NOTICEABLY_LATE_MS = 1_500
const LONG_AFTER_MS = 60_000
const MOVE = 'approve Bash: mv a.txt b.txt'

function claudeInATab(itsHookMayAnswerAMove: (tabId: string) => boolean) {
  let claude: object = {}
  let waiting = false
  const everWaited: boolean[] = []
  const watch = new ClaudeDialogWatch({
    watchedProcess: () => claude,
    reply: () => {},
    dialogShown: aMomentLaterForAMove((_tabId, onScreen) => {
      waiting = onScreen
      everWaited.push(onScreen)
    }, itsHookMayAnswerAMove),
    closed: () => {},
    drawn: () => {}
  })
  const says = (body: string): void =>
    watch.data(TAB, `\x1b]7501;state=${body}:app=claude-code\x07`)
  return {
    asks: (words: string) =>
      says(`blocked:kind=permission:msg=${Buffer.from(words).toString('base64')}`),
    goesOn: () => says('working'),
    isGone: () => watch.forget(TAB),
    isReplaced: () => {
      claude = {}
      says('idle')
    },
    waits: () => waiting,
    everWaited: () => everWaited.includes(true)
  }
}

describe('the waiting mark of a tab whose Claude Code asks', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  it('never shows for a job whose mv is answered at once, also when it moves many files one after another', () => {
    const job = claudeInATab(() => true)
    for (let i = 0; i < 20; i++) {
      job.asks(MOVE)
      vi.advanceTimersByTime(200)
      job.goesOn()
      vi.advanceTimersByTime(100)
    }
    vi.advanceTimersByTime(LONG_AFTER_MS)
    expect(job.everWaited()).toBe(false)
  })

  it('shows soon for a job whose mv nobody answered, stays, and goes once the mv is answered', () => {
    const job = claudeInATab(() => true)
    job.asks(MOVE)
    vi.advanceTimersByTime(NOTICEABLY_LATE_MS)
    expect(job.waits()).toBe(true)
    vi.advanceTimersByTime(LONG_AFTER_MS)
    expect(job.waits()).toBe(true)
    job.goesOn()
    expect(job.waits()).toBe(false)
  })

  it("shows at once for a job's other question, and for a mv in a tab opened by hand", () => {
    const job = claudeInATab(() => true)
    job.asks('approve Bash: rm a.txt')
    expect(job.waits()).toBe(true)
    const byHand = claudeInATab(() => false)
    byHand.asks(MOVE)
    expect(byHand.waits()).toBe(true)
  })

  it('shows soon when another question follows straight on a mv', () => {
    const job = claudeInATab(() => true)
    job.asks(MOVE)
    job.asks('approve Bash: rm a.txt')
    vi.advanceTimersByTime(NOTICEABLY_LATE_MS)
    expect(job.waits()).toBe(true)
  })

  it.each([
    ['ends', 'isGone'],
    ['gives way to another one in its tab', 'isReplaced']
  ] as const)('never shows for a mv asked about by a Claude Code that then %s', (_, ends) => {
    const job = claudeInATab(() => true)
    job.asks(MOVE)
    job[ends]()
    vi.advanceTimersByTime(LONG_AFTER_MS)
    expect(job.everWaited()).toBe(false)
  })
})

describe('the waiting mark of a tab on another machine whose Claude Code asks for a mv', () => {
  const STILL_RUNNING_THERE = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
  afterEach(() => void vi.useRealTimers())

  async function claudeOverSsh(spec: Partial<CreateTabOptions>) {
    const backend = claudeBackendIn(world, recordingPty(TAB).pty, {
      machine: { run: recordingSsh().run, alive: () => new Set([STILL_RUNNING_THERE]) }
    })
    const made = await backend.create({ kind: 'claude', cwd: ON_THE_MACHINE, tabId: TAB, ...spec })
    if (!made.ok) throw new Error(`launch refused: ${made.code}`)
    vi.useFakeTimers()
    return claudeInATab((tabId) => backend.itsHookMayAnswerAMove(tabId))
  }

  it.each<{ who: string; spec: Partial<CreateTabOptions> }>([
    { who: 'a new run of a job that may edit files', spec: JOB_THAT_EDITS },
    {
      who: 'a run still going on there that Koloft, opened again, attaches to',
      spec: { resumeSessionId: STILL_RUNNING_THERE }
    }
  ])(
    '$who: never shows for a mv answered at once, soon for one nobody answered, and at once for another question',
    async ({ spec }) => {
      const run = await claudeOverSsh(spec)
      run.asks(MOVE)
      vi.advanceTimersByTime(200)
      run.goesOn()
      vi.advanceTimersByTime(LONG_AFTER_MS)
      expect(run.everWaited()).toBe(false)

      run.asks(MOVE)
      vi.advanceTimersByTime(NOTICEABLY_LATE_MS)
      expect(run.waits()).toBe(true)
      run.goesOn()
      run.asks('approve Bash: rm a.txt')
      expect(run.waits()).toBe(true)
    }
  )

  it.each<{ who: string; spec: Partial<CreateTabOptions> }>([
    { who: 'a session started there by hand', spec: { permission: 'acceptEdits' } },
    {
      who: 'a session that had ended there and is resumed by hand',
      spec: { resumeSessionId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' }
    }
  ])('$who: shows at once', async ({ spec }) => {
    const session = await claudeOverSsh(spec)
    session.asks(MOVE)
    expect(session.waits()).toBe(true)
  })
})

describe('the waiting mark of a tab on this Mac whose Claude Code ran on while Koloft was closed, once it asks for a mv', () => {
  afterEach(() => void vi.useRealTimers())

  async function claudeTakenBack(spec: Partial<CreateTabOptions>) {
    let noted = ''
    const pty = {
      ...(recordingPty(TAB).pty as object),
      get: () => ({ kind: 'claude', cwd: world.repo }),
      list: () => [{ id: TAB, kind: 'claude', outlivesKoloft: true }],
      noteAgentFacts: (_tabId: string, facts: unknown) => void (noted = JSON.stringify(facts))
    }
    const oneRunOfKoloft = () =>
      claudeBackendIn(world, pty, {
        machine: { run: recordingSsh().run },
        tracker: { itRanWithoutKoloft: () => {} }
      })
    const before = oneRunOfKoloft()
    const made = await before.create({ kind: 'claude', cwd: world.repo, tabId: TAB, ...spec })
    if (!made.ok) throw new Error(`launch refused: ${made.code}`)
    before.noteFactsForTheNextKoloft()
    const after = oneRunOfKoloft()
    after.watchLocalHooks(world.regDir)
    await after.takeBack({ tabId: TAB, facts: JSON.parse(noted), logBytesWhenKoloftLeft: 0 })
    vi.useFakeTimers()
    return claudeInATab((tabId) => after.itsHookMayAnswerAMove(tabId))
  }

  it('never shows for a job that may edit files when the mv is answered at once', async () => {
    const job = await claudeTakenBack(JOB_THAT_EDITS)
    job.asks(MOVE)
    vi.advanceTimersByTime(200)
    job.goesOn()
    vi.advanceTimersByTime(LONG_AFTER_MS)
    expect(job.everWaited()).toBe(false)
  })

  it('shows at once for a tab opened by hand', async () => {
    const byHand = await claudeTakenBack({ permission: 'acceptEdits' })
    byHand.asks(MOVE)
    expect(byHand.waits()).toBe(true)
  })
})
