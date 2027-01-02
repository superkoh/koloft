import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { spawn, spawnSync } from 'child_process'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-shim-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

import {
  EVERY_AGENTS_MACHINE_PACKAGE,
  everyAgentsShimScripts,
  setupShimAsKoloftDoes as setupShim
} from './helpers/agentShims'
import { UTIL_BIN_DIR } from '../../src/main/remote/paths'
import { registeredByTabRoot } from '../../src/agents/claude/main/claudeShim'
import { writeTabHookSettings } from '../../src/agents/claude/main/claudeHooks'
import { MIN_CLAUDE_VERSION } from '../../src/agents/claude/main/claudeMinimum'
import { NO_USABLE_ACCOUNT, SHIM_FOUND_NO_ACCOUNT_EXIT } from '../../src/shared/accountUsage'
import {
  claudeOfAVersion,
  LAUNCH_IN_PIECES,
  theUpdateMarkIsCaughtBetweenEmptiedAndWritten,
  type ProgramMeanwhile,
  UPDATE_CALL,
  type ClaudeOfAVersion,
  type WhatItsUpdateDoes
} from './helpers/claudeOfAVersion'
import { MAY_HAVE_THE_ID_OF_ANOTHER_TAB, NEITHER_COPY_NOR_TASK } from './helpers/backgroundJob'
import { fileNamingTheRunningKoloft } from './helpers/holderFile'
import { toldByTheStartHooks, type StartSource } from './helpers/toldAtStart'
import {
  PERL5OPT_THAT_KILLS_PERL,
  aPerlThatCannotRun,
  perlIsOn,
  perlRunsOn,
  systemToolsWithoutPerl
} from './helpers/perlOnPath'
import {
  modelTold,
  replyFrom,
  skillTurnThatCallsATool,
  turnOpenedBy,
  userRecord
} from './helpers/skillTurn'

let shimDir: string
let regDir: string
let pickDir: string
let base: string
let realBin: string
let secretsKoloftHolds: string
let gitAuthDir: string
let gitHelper: string
let ghWrapper: string
let throwawayHome: string

beforeAll(() => {
  gitAuthDir = path.join(os.tmpdir(), `koloft-shim-git-${process.pid}`)
  ;({ shimDir, regDir, pickDir, gitHelper, ghWrapper } = setupShim(
    gitAuthDir,
    '/nonexistent-butler-folder',
    everyAgentsShimScripts()
  ))
  base = path.dirname(shimDir)
  realBin = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-realbin-'))
  for (const bin of ['claude', 'codex', 'agy']) {
    fs.writeFileSync(
      path.join(realBin, bin),
      '#!/usr/bin/env bash\nprintf "%s\\n" "$@" > "$KOLOFT_ARGS_OUT"\n' +
        'if [ -n "$KOLOFT_ARGS0_OUT" ]; then : > "$KOLOFT_ARGS0_OUT"\n' +
        '  for a in "$@"; do printf "%s\\0" "$a" >> "$KOLOFT_ARGS0_OUT"; done\nfi\n' +
        '[ -n "$KOLOFT_ENV_OUT" ] && env > "$KOLOFT_ENV_OUT"\nexit 0\n',
      { mode: 0o755 }
    )
    fs.chmodSync(path.join(realBin, bin), 0o755)
  }
  throwawayHome = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-shim-home-'))
  secretsKoloftHolds = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-handed-'))
  fs.writeFileSync(path.join(realBin, 'security'), '#!/bin/sh\nexit 44\n', { mode: 0o755 })
  fs.chmodSync(path.join(realBin, 'security'), 0o755)
})

afterAll(() => {
  fs.rmSync(base, { recursive: true, force: true })
  fs.rmSync(realBin, { recursive: true, force: true })
  fs.rmSync(secretsKoloftHolds, { recursive: true, force: true })
  fs.rmSync(gitAuthDir, { recursive: true, force: true })
  fs.rmSync(throwawayHome, { recursive: true, force: true })
})

beforeEach(() => {
  for (const d of [regDir, pickDir, secretsKoloftHolds]) {
    for (const f of fs.readdirSync(d)) fs.rmSync(path.join(d, f), { force: true, recursive: true })
  }
})

interface ShimRun {
  reg: { tabId: string; sessionId: string; mode: string; cwd: string; pid?: number } | null
  pid?: number
  realArgs: string[] | null
  realArgs0: string[] | null
  realEnv: Record<string, string> | null
  stderr: string
  status: number
}

function pinnedShimEnvNeverSpreadingProcessEnv(
  cwd: string,
  argsOut: string,
  envOut: string,
  extra: Record<string, string>
): NodeJS.ProcessEnv {
  return {
    PATH: `${shimDir}:${realBin}:/usr/bin:/bin`,
    HOME: throwawayHome,
    PWD: cwd,
    KOLOFT_TAB_ID: 'tab-shim',
    KOLOFT_SESSION_DIR: regDir,
    KOLOFT_HOOK_SETTINGS: '/tmp/koloft-hooks.json',
    KOLOFT_ARGS_OUT: argsOut,
    KOLOFT_ARGS0_OUT: `${argsOut}.0`,
    KOLOFT_ENV_OUT: envOut,
    ...extra
  }
}

function collect(
  cwd: string,
  argsOut: string,
  envOut: string,
  status: number,
  stderr: string
): ShimRun {
  const regFiles = fs.readdirSync(regDir).filter((f) => f.endsWith('.json'))
  const reg = regFiles.length
    ? JSON.parse(fs.readFileSync(path.join(regDir, regFiles[0]), 'utf8'))
    : null
  const realArgs = fs.existsSync(argsOut)
    ? fs.readFileSync(argsOut, 'utf8').split('\n').filter(Boolean)
    : null
  let realArgs0: string[] | null = null
  if (fs.existsSync(`${argsOut}.0`)) {
    realArgs0 = fs.readFileSync(`${argsOut}.0`, 'utf8').split('\0')
    realArgs0.pop()
  }
  let realEnv: Record<string, string> | null = null
  if (fs.existsSync(envOut)) {
    realEnv = {}
    for (const line of fs.readFileSync(envOut, 'utf8').split('\n')) {
      const i = line.indexOf('=')
      if (i > 0) realEnv[line.slice(0, i)] = line.slice(i + 1)
    }
  }
  return { reg, realArgs, realArgs0, realEnv, stderr, status }
}

function appendedPrompts(args: string[]): string[] {
  expect(args).not.toContain('--append-system-prompt-file')
  return args.flatMap((a, i) => (args[i - 1] === '--append-system-prompt' ? [a] : []))
}

function koloftsPrompt(text: string): string {
  const file = path.join(base, 'koloft-prompt.md')
  fs.writeFileSync(file, text)
  return file
}

const startedClaude = (r: ShimRun): boolean => !!r.realArgs?.includes('--session-id')

const ACCOUNT_MAIN_ALREADY_PICKED = {
  KOLOFT_ACCOUNT_PICKED: '1',
  CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-picked-by-main'
}
const NO_ACCOUNT_PICKED_YET = { KOLOFT_ACCOUNT_PICKED: '', CLAUDE_CODE_OAUTH_TOKEN: '' }

const PICK_NEVER_GIVES_UP_BEFORE_MS = 8_000
const PICK_GIVES_UP_ON_A_SLOW_MAC_BY_MS = 14_000
const A_HUNG_SHIM_IS_KILLED_AFTER_MS = 25_000
const A_CASE_WITH_A_HUNG_SHIM_ENDS_AFTER_MS = 35_000

function runShim(
  args: string[],
  extraEnv: Record<string, string> = {},
  bin: 'claude' | 'codex' | 'agy' = 'claude',
  guardDir = shimDir
): ShimRun {
  const cwd = os.tmpdir()
  const argsOut = path.join(base, `args-${Math.random().toString(36).slice(2)}`)
  const envOut = path.join(base, `env-${Math.random().toString(36).slice(2)}`)
  const res = spawnSync(path.join(guardDir, bin), args, {
    cwd,
    env: pinnedShimEnvNeverSpreadingProcessEnv(cwd, argsOut, envOut, {
      PATH: `${guardDir}:${realBin}:/usr/bin:/bin`,
      ...ACCOUNT_MAIN_ALREADY_PICKED,
      ...extraEnv
    }),
    encoding: 'utf8',
    timeout: 15_000
  })
  return { ...collect(cwd, argsOut, envOut, res.status ?? -1, res.stderr ?? ''), pid: res.pid }
}

function runShimPick(
  args: string[],
  answer: Record<string, unknown>,
  extraEnv: Record<string, string> = {},
  bin: 'claude' | 'codex' | 'agy' = 'claude',
  itsTabClosesAfter?: () => Promise<unknown>
): Promise<ShimRun> {
  const cwd = os.tmpdir()
  const argsOut = path.join(base, `args-${Math.random().toString(36).slice(2)}`)
  const envOut = path.join(base, `env-${Math.random().toString(36).slice(2)}`)
  const env = pinnedShimEnvNeverSpreadingProcessEnv(cwd, argsOut, envOut, {
    KOLOFT_PICK_DIR: pickDir,
    KOLOFT_PID_FILE: fileNamingTheRunningKoloft(base, process.pid),
    ...extraEnv
  })
  const responder = setInterval(() => {
    const req = fs.readdirSync(pickDir).find((f) => f.startsWith('req-') && f.endsWith('.json'))
    if (!req) return
    clearInterval(responder)
    fs.rmSync(path.join(pickDir, req))
    const id = req.slice('req-'.length, -'.json'.length)
    const handed = path.join(secretsKoloftHolds, String(answer.account))
    if (fs.existsSync(handed)) fs.copyFileSync(handed, path.join(pickDir, `tok-${id}`))
    const resPath = path.join(pickDir, `res-${id}.json`)
    fs.writeFileSync(`${resPath}.tmp`, JSON.stringify(answer))
    fs.renameSync(`${resPath}.tmp`, resPath)
  }, 20)
  return new Promise((resolve) => {
    const child = spawn(path.join(shimDir, bin), args, { cwd, env, detached: !!itsTabClosesAfter })
    void itsTabClosesAfter?.().then(() => process.kill(-child.pid!, 'SIGHUP'))
    let stderr = ''
    child.stderr.on('data', (c) => (stderr += c))
    child.on('close', (status) => {
      clearInterval(responder)
      resolve(collect(cwd, argsOut, envOut, status ?? -1, stderr))
    })
  })
}

describe('claude shim (registration — unchanged behavior)', () => {
  it('new interactive launch injects --session-id + --settings and registers mode "new"', () => {
    const { reg, realArgs } = runShim([])
    expect(reg?.mode).toBe('new')
    expect(reg?.tabId).toBe('tab-shim')
    expect(reg?.sessionId).toMatch(/^[0-9a-f-]{36}$/)
    expect(realArgs).toContain('--session-id')
    expect(realArgs).toContain(reg!.sessionId)
    expect(realArgs).toContain('--settings')
    expect(realArgs).toContain('/tmp/koloft-hooks.json')
  })

  it('--resume <id> registers mode "exact" with that id and does NOT inject --session-id', () => {
    const sid = 'abcdef01-2345-4678-8abc-def012345678'
    const { reg, realArgs } = runShim(['--resume', sid])
    expect(reg?.mode).toBe('exact')
    expect(reg?.sessionId).toBe(sid)
    expect(realArgs).not.toContain('--session-id')
    expect(realArgs).toContain('--settings')
    expect(realArgs).toContain('--resume')
  })

  it('--resume without an id registers mode "resume" with empty id', () => {
    const { reg, realArgs } = runShim(['--resume'])
    expect(reg?.mode).toBe('resume')
    expect(reg?.sessionId).toBe('')
    expect(realArgs).toContain('--settings')
  })

  it('-p (print/headless) is passed through untouched: no registration, no --settings', () => {
    const { reg, realArgs } = runShim(['-p', 'hello'])
    expect(reg).toBeNull()
    expect(realArgs).toEqual(['-p', 'hello'])
  })

  it("only the tab's own claude may register: the shim execs into claude, so its pid is the tab's root", () => {
    const { reg, pid } = runShim([])
    expect(reg?.pid).toBe(pid)
    expect(registeredByTabRoot(reg?.pid, pid)).toBe(true)
    expect(registeredByTabRoot(reg?.pid, pid! + 1)).toBe(false)
    expect(registeredByTabRoot(undefined, pid)).toBe(true)
  })

  // CC§9
  it("a claude started by the tab's own claude never takes the tab over: no registration, no --settings", () => {
    for (const args of [[], ['--resume', 'abcdef01-2345-4678-8abc-def012345678']]) {
      const { reg, realArgs } = runShim(args, { CLAUDECODE: '1' })
      expect(reg).toBeNull()
      expect(realArgs).toEqual(args)
    }
  })

  // CC§13
  it("hands claude Koloft's two skill plugins and Koloft's prompt on the tab's own launches, only the koloft-docs plugin with agent tools off, and none on -p or a claude started by the tab's claude", () => {
    const plugin = {
      KOLOFT_DOCS_PLUGIN: '/koloft/docs-plugin',
      KOLOFT_AGENT_PLUGIN: '/koloft/agent-plugin',
      KOLOFT_AGENT_PROMPT: koloftsPrompt('KOLOFT PROMPT\n')
    }
    const pluginDirs = (realArgs: string[]): string[] =>
      realArgs.flatMap((a, i) => (realArgs[i - 1] === '--plugin-dir' ? [a] : []))
    for (const args of [[], ['--resume', 'abcdef01-2345-4678-8abc-def012345678'], ['--resume']]) {
      const { realArgs, realArgs0 } = runShim(args, plugin)
      expect(pluginDirs(realArgs!), args.join(' ')).toEqual([
        '/koloft/docs-plugin',
        '/koloft/agent-plugin'
      ])
      expect(appendedPrompts(realArgs0!), args.join(' ')).toEqual(['KOLOFT PROMPT'])
    }
    const noPrompt = runShim([], { KOLOFT_AGENT_PLUGIN: '/koloft/agent-plugin' })
    expect(appendedPrompts(noPrompt.realArgs0!)).toEqual([])
    const agentToolsOff = runShim([], { KOLOFT_DOCS_PLUGIN: '/koloft/docs-plugin' })
    expect(pluginDirs(agentToolsOff.realArgs!)).toEqual(['/koloft/docs-plugin'])
    expect(appendedPrompts(agentToolsOff.realArgs0!)).toEqual([])
    expect(runShim(['-p', 'hello'], plugin).realArgs).toEqual(['-p', 'hello'])
    expect(runShim([], { ...plugin, CLAUDECODE: '1' }).realArgs).toEqual([])
  })

  // CC§5 CC§13
  it.each([
    { what: 'Koloft’s prompt alone', prompt: true, owner: false },
    { what: 'the owner’s text alone', prompt: false, owner: true },
    { what: 'Koloft’s prompt and then the owner’s text', prompt: true, owner: true }
  ])(
    'hands claude $what as one inline appended prompt, exactly as written, never as a prompt file, with which Claude Code refuses /fork, and keeps the owner’s text out of what claude’s own commands inherit',
    ({ prompt, owner }) => {
      const told = `line 'one' "two" \`three\` $HOME $(whoami) \\ %s !! 中文 😀\n\n- a list`
      const [koloftSays, ownerSays] = [`KOLOFT\n${told}`, `OWNER\n${told}`]
      const { realArgs0, realEnv } = runShim([], {
        ...(prompt && { KOLOFT_AGENT_PROMPT: koloftsPrompt(`${koloftSays}\n`) }),
        ...(owner && { KOLOFT_OWNER_TEXT: ownerSays })
      })
      expect(appendedPrompts(realArgs0!)).toEqual([
        [...(prompt ? [koloftSays] : []), ...(owner ? [ownerSays] : [])].join('\n\n')
      ])
      expect(realEnv?.KOLOFT_OWNER_TEXT).toBeUndefined()
    }
  )

  it("hides the Apple_Terminal name from the tab's own interactive claude, so it does not poll the cursor and keeps its terminal checks, and leaves -p, --version, a nested claude and any other terminal name as they were", () => {
    const APPLE = { TERM_PROGRAM: 'Apple_Terminal' }
    for (const args of [[], ['--resume'], ['--resume', 'abc-123'], ['--session-id', 'abc-123']]) {
      expect(runShim(args, APPLE).realEnv?.TERM_PROGRAM, args.join(' ')).toBeUndefined()
    }
    expect(runShim(['-p', 'hi'], APPLE).realEnv?.TERM_PROGRAM).toBe('Apple_Terminal')
    expect(runShim(['--version'], APPLE).realEnv?.TERM_PROGRAM).toBe('Apple_Terminal')
    expect(runShim([], { ...APPLE, CLAUDECODE: '1' }).realEnv?.TERM_PROGRAM).toBe('Apple_Terminal')
    expect(runShim([], { TERM_PROGRAM: 'iTerm.app' }).realEnv?.TERM_PROGRAM).toBe('iTerm.app')
  })

  it('subcommands (mcp) are passed through untouched', () => {
    const { reg, realArgs } = runShim(['mcp', 'list'])
    expect(reg).toBeNull()
    expect(realArgs).toEqual(['mcp', 'list'])
  })
})

// CC§29
describe('claude shim (the Fable advisor)', () => {
  const configDir = (settingsModel: string, transcript?: string[]): string => {
    const dir = fs.mkdtempSync(path.join(base, 'cfg-'))
    fs.writeFileSync(path.join(dir, 'settings.json'), `{\n  "model": "${settingsModel}"\n}\n`)
    if (transcript) {
      fs.mkdirSync(path.join(dir, 'projects', '-ws'), { recursive: true })
      fs.writeFileSync(path.join(dir, 'projects', '-ws', 's9.jsonl'), transcript.join('\n') + '\n')
    }
    return dir
  }
  const modelRecord = (id: string): string => JSON.stringify(modelTold(id))
  const advisorRecord = JSON.stringify({
    attachment: { type: 'advisor_tool', model: 'claude-fable-5-2' }
  })
  const advisorOff = (args: string[], cfg: string, extra: Record<string, string> = {}): string =>
    runShim(args, { CLAUDE_CONFIG_DIR: cfg, ...extra }).realEnv?.CLAUDE_CODE_DISABLE_ADVISOR_TOOL ??
    ''

  it("turns the advisor off for a Fable launch — asked by --model, by the resumed session's last model, or by Claude's own default — and leaves it on for any other, even a claude a Fable session starts", () => {
    const opus = configDir('opus')
    expect(advisorOff(['--model', 'fable'], opus)).toBe('1')
    expect(advisorOff(['--model', 'claude-fable-5-2'], opus)).toBe('1')
    expect(advisorOff([], configDir('fable'))).toBe('1')
    expect(advisorOff([], opus)).toBe('')
    expect(
      advisorOff(
        ['--resume', 's9'],
        configDir('opus', [
          modelRecord('claude-opus-5-5'),
          modelRecord('claude-fable-5-2'),
          advisorRecord
        ])
      )
    ).toBe('1')
    expect(
      advisorOff(
        ['--resume', 's9'],
        configDir('fable', [modelRecord('claude-opus-5-5'), advisorRecord])
      )
    ).toBe('')
    expect(
      advisorOff(['-p', '--model', 'opus', 'hi'], opus, {
        CLAUDECODE: '1',
        CLAUDE_CODE_DISABLE_ADVISOR_TOOL: '1',
        KOLOFT_ADVISOR_OFF: '1'
      })
    ).toBe('')
  })

  it("never turns the advisor back on for an owner who turned it off, and does not guess the model of a session `claude -c` continues from Claude's default", () => {
    expect(
      advisorOff(['--model', 'opus'], configDir('opus'), { CLAUDE_CODE_DISABLE_ADVISOR_TOOL: '1' })
    ).toBe('1')
    expect(advisorOff(['-c'], configDir('fable'))).toBe('')
    const ownersSwitchInAFableTab = runShim(['--model', 'fable'], {
      CLAUDE_CONFIG_DIR: configDir('opus'),
      CLAUDE_CODE_DISABLE_ADVISOR_TOOL: '1'
    }).realEnv
    expect(ownersSwitchInAFableTab?.CLAUDE_CODE_DISABLE_ADVISOR_TOOL).toBe('1')
    expect(ownersSwitchInAFableTab?.KOLOFT_ADVISOR_OFF).toBeUndefined()
  })

  let noPerl: string
  let brokenPerl: string
  beforeAll(() => {
    noPerl = systemToolsWithoutPerl()
    brokenPerl = aPerlThatCannotRun()
  })
  afterAll(() => {
    fs.rmSync(noPerl, { recursive: true, force: true })
    fs.rmSync(brokenPerl, { recursive: true, force: true })
  })

  const MACHINES: {
    machine: string
    tools: 'perl' | 'no perl' | 'broken perl'
    env?: Record<string, string>
    perlOn: boolean
    perlRuns: boolean
  }[] = [
    { machine: 'a Mac with perl', tools: 'perl', perlOn: true, perlRuns: true },
    { machine: 'a machine without perl', tools: 'no perl', perlOn: false, perlRuns: false },
    {
      machine: 'a machine whose perl is there but cannot run',
      tools: 'broken perl',
      perlOn: true,
      perlRuns: false
    },
    {
      machine: 'a Mac with perl and a PERL5OPT in the environment that makes perl die',
      tools: 'perl',
      env: { PERL5OPT: PERL5OPT_THAT_KILLS_PERL },
      perlOn: true,
      perlRuns: false
    }
  ]
  const resumedOn = ({
    tools,
    env = {},
    perlOn,
    perlRuns
  }: (typeof MACHINES)[number]): ((transcript: string[]) => string) => {
    const machineTools = {
      perl: '/usr/bin:/bin',
      'no perl': noPerl,
      'broken perl': `${brokenPerl}:/usr/bin:/bin`
    }
    const PATH = `${shimDir}:${realBin}:${machineTools[tools]}`
    expect([perlIsOn(PATH), perlRunsOn(PATH, env)]).toEqual([perlOn, perlRuns])
    return (transcript) =>
      advisorOff(['--resume', 's9'], configDir('opus', transcript), { PATH, ...env })
  }

  it.for(MACHINES)(
    "reads a resumed session's model from the last model record its transcript names, else from its last reply, never from an advisor's model, and turns the advisor off only when that is Fable — on $machine",
    (machine) => {
      const resumed = resumedOn(machine)
      const replies = (model: string): string => JSON.stringify(replyFrom(model))
      const fable = 'claude-fable-5-2'
      const opus = 'claude-opus-5-5'
      expect(resumed([modelRecord(opus), modelRecord(fable), advisorRecord])).toBe('1')
      expect(resumed([modelRecord(fable), modelRecord(opus), advisorRecord])).toBe('')
      expect(resumed([replies(opus), replies(fable)])).toBe('1')
      expect(resumed([replies(fable), replies(opus)])).toBe('')
      expect(resumed([modelRecord(fable), replies(opus)])).toBe('1')
      expect(resumed([replies(fable), modelRecord(opus), replies(fable)])).toBe('')
      expect(resumed([replies(opus), advisorRecord])).toBe('')
    }
  )

  // CC§3
  it.for(MACHINES)(
    'does not take the model a typed skill names for its own turn for that of the resumed session: a Fable one stays Fable, an Opus one stays Opus even when the skill started a helper, and one moved to Fable after the skill, in a turn typed or started by a schedule, is Fable — on $machine',
    (machine) => {
      const resumed = resumedOn(machine)
      const lines = (records: object[]): string[] => records.map((r) => JSON.stringify(r))
      const fable = 'claude-fable-5-2'
      const opus = 'claude-opus-5-5'
      const fableRanAnOpusSkill = skillTurnThatCallsATool({
        skillsModel: opus,
        sessionsModelToldFirst: fable
      })
      const opusRanAFableSkill = skillTurnThatCallsATool({
        skillsModel: fable,
        sessionsModelToldFirst: opus,
        helpersTask: 'Read the log.'
      })
      const opusRanAHaikuSkill = skillTurnThatCallsATool({
        skillsModel: 'claude-haiku-5-5',
        sessionsModelToldFirst: opus
      })
      expect(resumed(lines(fableRanAnOpusSkill))).toBe('1')
      expect(resumed(lines(opusRanAFableSkill))).toBe('')
      for (const nextTurn of [userRecord('go on'), turnOpenedBy('scheduled')])
        expect(resumed(lines([...opusRanAHaikuSkill, nextTurn, modelTold(fable)]))).toBe('1')
    }
  )
})

describe('claude shim (multi-account pick section — U5)', () => {
  const token = (name: string, tok: string): void => {
    fs.writeFileSync(path.join(secretsKoloftHolds, name), tok)
  }

  // ADR-0030
  it('a token a login shell exported is dropped before the pick, so it never stands in for a Koloft account', async () => {
    token('bravo', 'sk-ant-oat01-bravo-fixture')
    const r = await runShimPick(
      [],
      { account: 'bravo', kind: 'oauth', banner: 'koloft: → bravo' },
      {
        CLAUDE_CODE_OAUTH_TOKEN: 'from-a-profile',
        ANTHROPIC_API_KEY: 'from-a-profile',
        ANTHROPIC_AUTH_TOKEN: 'from-a-profile'
      }
    )
    expect(r.realEnv?.CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-oat01-bravo-fixture')
    expect(r.realEnv?.ANTHROPIC_API_KEY).toBeUndefined()
    expect(r.realEnv?.ANTHROPIC_AUTH_TOKEN).toBeUndefined()
  })

  // ADR-0030
  it("a token Koloft's own process already picked is used as it is, with no second pick", () => {
    const r = runShim([], {
      KOLOFT_PICK_DIR: pickDir,
      KOLOFT_PID_FILE: fileNamingTheRunningKoloft(base, process.pid)
    })
    expect(fs.readdirSync(pickDir)).toHaveLength(0)
    expect(r.realEnv?.CLAUDE_CODE_OAUTH_TOKEN).toBe(
      ACCOUNT_MAIN_ALREADY_PICKED.CLAUDE_CODE_OAUTH_TOKEN
    )
  })

  // ADR-0030
  it('outside a Koloft tab (no pick watcher) claude does not start, rather than run on the login this Mac has', () => {
    const r = runShim([], NO_ACCOUNT_PICKED_YET)
    expect(r.status).toBe(SHIM_FOUND_NO_ACCOUNT_EXIT)
    expect(startedClaude(r)).toBe(false)
    expect(r.stderr).toContain('only inside a Koloft tab')
  })

  it('no Koloft there (it crashed, and its pid is still in the file) → refused at once, no 3s wait', () => {
    const t0 = Date.now()
    const r = runShim([], {
      ...NO_ACCOUNT_PICKED_YET,
      KOLOFT_PICK_DIR: pickDir,
      KOLOFT_PID_FILE: fileNamingTheRunningKoloft(base, 999999)
    })
    expect(Date.now() - t0).toBeLessThan(2500)
    expect(fs.readdirSync(pickDir)).toHaveLength(0)
    expect(r.status).toBe(SHIM_FOUND_NO_ACCOUNT_EXIT)
    expect(startedClaude(r)).toBe(false)
  })

  it('normal oauth injection: env + the ANT_ACCOUNT tag the statusline reads + banner format + flag BEFORE user args + cleanup', async () => {
    token('bravo', 'sk-ant-oat01-bravo-fixture')
    const r = await runShimPick(['--verbose'], {
      account: 'bravo',
      kind: 'oauth',
      banner: 'koloft: → bravo · 5h 33% · 7d 52% · fable 34%',
      skipFlag: true
    })
    expect(r.realEnv?.CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-oat01-bravo-fixture')
    expect(r.realEnv?.ANTHROPIC_API_KEY).toBeUndefined()
    expect(r.stderr).toContain('koloft: → bravo · 5h 33% · 7d 52% · fable 34%')
    expect(r.realEnv?.ANT_ACCOUNT).toBe('bravo')
    const args = r.realArgs ?? []
    expect(args.indexOf('--dangerously-skip-permissions')).toBeLessThan(args.indexOf('--verbose'))
    expect(fs.readdirSync(pickDir)).toHaveLength(0)
  })

  it('the fable-exhausted warning prints as its OWN stderr line, never a literal \\n at the end of the banner', async () => {
    token('alpha', 'sk-ant-oat01-alpha-fixture')
    const r = await runShimPick([], {
      account: 'alpha',
      kind: 'oauth',
      banner: 'koloft: → alpha · 5h 20% · 7d 61%',
      warning:
        'koloft: every account is out of fable — running fable now counts against usage credits'
    })
    const lines = r.stderr.split('\n').filter((l) => l.startsWith('koloft:'))
    expect(lines).toContain('koloft: → alpha · 5h 20% · 7d 61%')
    expect(lines).toContain(
      'koloft: every account is out of fable — running fable now counts against usage credits'
    )
    expect(r.stderr).not.toContain('\\n')
  })

  it('no warning key → no second line (fable route stays a one-liner)', async () => {
    token('bravo', 'sk-ant-oat01-bravo-fixture')
    const r = await runShimPick([], {
      account: 'bravo',
      kind: 'oauth',
      banner: 'koloft: → bravo · 5h 33% · 7d 52% · fable 34%'
    })
    expect(r.stderr.split('\n').filter((l) => l.startsWith('koloft:'))).toHaveLength(1)
  })

  it('apikey injection exports ANTHROPIC_API_KEY and unsets the oauth var', async () => {
    token('api-main', 'sk-ant-api03-fixture')
    const r = await runShimPick([], {
      account: 'api-main',
      kind: 'apikey',
      banner: 'koloft: → api-main (API key, metered)'
    })
    expect(r.realEnv?.ANTHROPIC_API_KEY).toBe('sk-ant-api03-fixture')
    expect(r.realEnv?.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
    expect(r.realEnv?.ANT_ACCOUNT).toBe('api-main')
    expect(r.stderr).toContain('metered')
  })

  it("custom endpoint injects BASE_URL + AUTH_TOKEN, pins every model slot to the endpoint's model, caps the context at 200k when Koloft says CC would guess its window, and clears the native credentials", async () => {
    token('glm', 'endpoint-key-fixture')
    const r = await runShimPick([], {
      account: 'glm',
      kind: 'custom',
      banner: 'koloft: → glm (custom endpoint · glm-5.2)',
      baseUrl: 'https://example.test/api/anthropic',
      model: 'glm-5.2',
      disable1mContext: true
    })
    expect(r.realEnv?.CLAUDE_CODE_DISABLE_1M_CONTEXT).toBe('1')
    expect(r.realEnv?.ANTHROPIC_AUTH_TOKEN).toBe('endpoint-key-fixture')
    expect(r.realEnv?.ANTHROPIC_BASE_URL).toBe('https://example.test/api/anthropic')
    expect(r.realEnv?.ANTHROPIC_MODEL).toBe('glm-5.2')
    expect(r.realEnv?.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe('glm-5.2')
    expect(r.realEnv?.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe('glm-5.2')
    expect(r.realEnv?.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe('glm-5.2')
    expect(r.realEnv?.ANTHROPIC_DEFAULT_FABLE_MODEL).toBe('glm-5.2')
    expect(r.realEnv?.CLAUDE_CODE_SUBAGENT_MODEL).toBe('glm-5.2')
    expect(r.realEnv?.CLAUDE_CODE_SUBAGENT_MODEL_FORCE).toBe('1')
    expect(r.realEnv?.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
    expect(r.realEnv?.ANTHROPIC_API_KEY).toBeUndefined()
  })

  it('custom endpoint without a model override leaves the model slots alone', async () => {
    token('proxy', 'proxy-key')
    const r = await runShimPick([], {
      account: 'proxy',
      kind: 'custom',
      banner: 'koloft: → proxy (custom endpoint)',
      baseUrl: 'https://proxy.test'
    })
    expect(r.realEnv?.ANTHROPIC_BASE_URL).toBe('https://proxy.test')
    expect(r.realEnv?.ANTHROPIC_MODEL).toBeUndefined()
    expect(r.realEnv?.CLAUDE_CODE_SUBAGENT_MODEL_FORCE).toBeUndefined()
    expect(r.realEnv?.CLAUDE_CODE_DISABLE_1M_CONTEXT).toBeUndefined()
  })

  it('a --model Koloft put on the line (a scheduled job, koloft session new) yields to a custom endpoint that pins its own model, and stays for one that does not', async () => {
    token('glm', 'endpoint-key-fixture')
    const pinned = await runShimPick(['-w', 'job-1', '--model', 'opus', '--effort', 'high'], {
      account: 'glm',
      kind: 'custom',
      banner: 'koloft: → glm (custom endpoint · glm-5.2)',
      baseUrl: 'https://example.test/api/anthropic',
      model: 'glm-5.2'
    })
    expect(pinned.realArgs).not.toContain('--model')
    expect(pinned.realArgs).not.toContain('opus')
    expect(pinned.realArgs).toEqual(expect.arrayContaining(['-w', 'job-1', '--effort', 'high']))

    token('proxy', 'proxy-key')
    const open = await runShimPick(['--model', 'opus'], {
      account: 'proxy',
      kind: 'custom',
      banner: 'koloft: → proxy (custom endpoint)',
      baseUrl: 'https://proxy.test'
    })
    expect(open.realArgs).toEqual(expect.arrayContaining(['--model', 'opus']))
  })

  it('-p gets the token but NEVER the flag, and still does not register', async () => {
    token('bravo', 'tok-bravo')
    const r = await runShimPick(['-p', 'hi'], {
      account: 'bravo',
      kind: 'oauth',
      banner: '',
      skipFlag: true
    })
    expect(r.reg).toBeNull()
    expect(r.realEnv?.CLAUDE_CODE_OAUTH_TOKEN).toBe('tok-bravo')
    expect(r.realArgs).toEqual(['-p', 'hi'])
  })

  it.each<{
    what: string
    args: string[]
    passedOn?: string[]
    as: string
    itsEnv?: Record<string, string>
  }>([
    { what: 'setup-token (the login flow)', args: ['setup-token'], as: 'as typed' },
    {
      what: 'attach typed in a tab, which opens a session that runs in the background',
      args: ['attach', '1a2b3c4d'],
      passedOn: ['--settings', '/tmp/koloft-hooks.json', 'attach', '1a2b3c4d'],
      as: 'with the settings of that tab, so a task typed in its list ← names the tab'
    },
    {
      what: 'attach run by an agent',
      args: ['attach', '1a2b3c4d'],
      as: 'as typed',
      itsEnv: { CLAUDECODE: '1' }
    },
    {
      what: 'attach with no settings of a tab',
      args: ['attach', '1a2b3c4d'],
      as: 'as typed',
      itsEnv: { KOLOFT_HOOK_SETTINGS: '' }
    },
    { what: 'stop, which ends one', args: ['stop', '1a2b3c4d'], as: 'as typed' },
    ...[
      ['accept-program'],
      ['auto-mode', 'config'],
      ['auto-mode', 'defaults'],
      ['auto-mode', 'reset'],
      ['gateway'],
      ['kill', '1a2b3c4d'],
      ['logs', '1a2b3c4d'],
      ['plugin', 'list'],
      ['plugins', 'list'],
      ['purge'],
      ['rm', '1a2b3c4d'],
      ['stop', '1a2b3c4d'],
      ['upgrade']
    ].map((args) => ({
      what: `${args.join(' ')} in a Koloft terminal, which never reaches the model,`,
      args,
      as: 'as typed',
      itsEnv: { KOLOFT_UTIL: '1' }
    }))
  ])('$what is NEVER injected, never asks for a pick and is passed on $as', (typed) => {
    const { args, passedOn = args, itsEnv = {} } = typed
    token('bravo', 'tok-bravo')
    const r = runShim(args, {
      ...NO_ACCOUNT_PICKED_YET,
      KOLOFT_PICK_DIR: pickDir,
      KOLOFT_PID_FILE: fileNamingTheRunningKoloft(base, process.pid),
      ...itsEnv
    })
    expect(fs.readdirSync(pickDir)).toHaveLength(0)
    expect(r.realEnv?.CLAUDE_CODE_OAUTH_TOKEN || undefined).toBeUndefined()
    expect(r.realArgs).toEqual(passedOn)
    expect(r.reg).toBeNull()
  })

  const claudePInASession = async (itsEnv: Record<string, string>): Promise<ShimRun> => {
    token('bravo', 'tok-bravo')
    const answer = { account: 'bravo', kind: 'oauth', banner: 'koloft: → bravo' }
    return runShimPick(['-p', 'hi'], answer, { CLAUDECODE: '1', ...itsEnv })
  }

  // CC§5 ADR-0052
  it.each(MAY_HAVE_THE_ID_OF_ANOTHER_TAB)(
    'claude -p run by $who asks for no account, which would be noted for the tab of another session, starts nothing and says why',
    async ({ itsEnv }) => {
      const r = await claudePInASession(itsEnv())
      expect(r.status).toBe(SHIM_FOUND_NO_ACCOUNT_EXIT)
      expect(r.realArgs).toBeNull()
      expect(r.stderr).toMatch(
        /^koloft: claude did not start: this session runs in the background\b/
      )
      expect(fs.readdirSync(pickDir)).toEqual([])
    }
  )

  it.each(NEITHER_COPY_NOR_TASK)(
    'claude -p run by $who runs on the account Koloft picks',
    async ({ itsEnv }) => {
      const r = await claudePInASession(itsEnv())
      expect(r.realEnv?.CLAUDE_CODE_OAUTH_TOKEN).toBe('tok-bravo')
      expect(r.realArgs).toEqual(expect.arrayContaining(['-p', 'hi']))
    }
  )

  it('explicit --permission-mode wins: token injected, flag NOT appended', async () => {
    token('bravo', 'tok-bravo')
    const r = await runShimPick(['--permission-mode', 'plan'], {
      account: 'bravo',
      kind: 'oauth',
      banner: 'koloft: → bravo',
      skipFlag: true
    })
    expect(r.realEnv?.CLAUDE_CODE_OAUTH_TOKEN).toBe('tok-bravo')
    expect(r.realArgs).not.toContain('--dangerously-skip-permissions')
    expect(r.realArgs).toContain('plan')
  })

  it('skipFlag absent (setting off) → token injected without the flag', async () => {
    token('bravo', 'tok-bravo')
    const r = await runShimPick([], { account: 'bravo', kind: 'oauth', banner: 'koloft: → bravo' })
    expect(r.realEnv?.CLAUDE_CODE_OAUTH_TOKEN).toBe('tok-bravo')
    expect(r.realArgs).not.toContain('--dangerously-skip-permissions')
  })

  type UnansweredRun = ShimRun & { elapsed: number; reqsLeft: string[] }

  const unanswered = (
    fakesFirst: string,
    bin: 'claude' | 'codex' | 'agy',
    args: string[],
    extra: Record<string, string>
  ): Promise<UnansweredRun> => {
    const cwd = os.tmpdir()
    const ownPickDir = fs.mkdtempSync(path.join(base, `pick-${bin}-`))
    const argsOut = path.join(base, `args-${bin}-unanswered`)
    const envOut = path.join(base, `env-${bin}-unanswered`)
    const env = pinnedShimEnvNeverSpreadingProcessEnv(cwd, argsOut, envOut, {
      PATH: `${shimDir}:${fakesFirst}:${realBin}:/usr/bin:/bin`,
      KOLOFT_PICK_DIR: ownPickDir,
      KOLOFT_PID_FILE: fileNamingTheRunningKoloft(base, process.pid),
      ...extra
    })
    const t0 = Date.now()
    const child = spawn(path.join(shimDir, bin), args, { cwd, env })
    const hung = setTimeout(() => child.kill('SIGKILL'), A_HUNG_SHIM_IS_KILLED_AFTER_MS)
    let stderr = ''
    child.stderr.on('data', (c) => (stderr += c))
    return new Promise((resolve) => {
      child.on('close', (status) => {
        clearTimeout(hung)
        const elapsed = Date.now() - t0
        const reqsLeft = fs.readdirSync(ownPickDir).filter((f) => f.startsWith('req-'))
        fs.rmSync(ownPickDir, { recursive: true, force: true })
        resolve({ ...collect(cwd, argsOut, envOut, status ?? -1, stderr), elapsed, reqsLeft })
      })
    })
  }

  const everyAgentUnansweredWith = async (
    fakes: Record<string, string>
  ): Promise<Record<'claude' | 'codex' | 'agy', UnansweredRun>> => {
    const fakesFirst = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-fakes-first-'))
    for (const [name, text] of Object.entries(fakes)) {
      fs.writeFileSync(path.join(fakesFirst, name), text, { mode: 0o755 })
    }
    try {
      const [claude, codex, agy] = await Promise.all([
        unanswered(fakesFirst, 'claude', [], NO_ACCOUNT_PICKED_YET),
        unanswered(fakesFirst, 'codex', ['exec', 'say hi'], { KOLOFT_UTIL: '1' }),
        unanswered(fakesFirst, 'agy', ['-p', 'say hi'], { KOLOFT_UTIL: '1' })
      ])
      return { claude, codex, agy }
    } finally {
      fs.rmSync(fakesFirst, { recursive: true, force: true })
    }
  }

  const refusedAsTooLongWithoutStarting = (
    runs: Record<'claude' | 'codex' | 'agy', UnansweredRun>
  ): void => {
    for (const r of Object.values(runs)) {
      expect(r.status).toBe(SHIM_FOUND_NO_ACCOUNT_EXIT)
      expect(r.stderr).toContain('picking an account took too long')
      expect(r.reqsLeft).toHaveLength(0)
    }
    expect(startedClaude(runs.claude)).toBe(false)
    expect(runs.codex.realArgs).toBeNull()
    expect(runs.agy.realArgs).toBeNull()
  }

  // ADR-0030
  it(
    'Koloft never answers → claude, codex and agy each wait about 8 s of real time, never less, even on a Mac where every sleep step takes twice as long, then refuse with the reason rather than hanging, and the req best-effort removed',
    async () => {
      const runs = await everyAgentUnansweredWith({
        sleep: '#!/bin/sh\n/bin/sleep "$@"\nexec /bin/sleep "$@"\n'
      })
      for (const r of Object.values(runs)) {
        expect(r.elapsed).toBeGreaterThanOrEqual(PICK_NEVER_GIVES_UP_BEFORE_MS)
        expect(r.elapsed).toBeLessThan(PICK_GIVES_UP_ON_A_SLOW_MAC_BY_MS)
      }
      refusedAsTooLongWithoutStarting(runs)
    },
    A_CASE_WITH_A_HUNG_SHIM_ENDS_AFTER_MS
  )

  // ADR-0030
  it(
    'the Mac clock set back an hour while claude, codex and agy wait for Koloft → the wait does not stretch by the hour; each still refuses as taking too long, no later than an unanswered wait',
    async () => {
      const runs = await everyAgentUnansweredWith({
        date:
          '#!/bin/sh\n' +
          'for req in "$KOLOFT_PICK_DIR"/req-*.json; do\n' +
          '  if [ -f "$req" ] && [ "$*" = "+%s" ]; then echo $(( $(/bin/date +%s) - 3600 )); exit 0; fi\n' +
          'done\n' +
          'exec /bin/date "$@"\n'
      })
      for (const r of Object.values(runs)) {
        expect(r.elapsed).toBeLessThan(PICK_GIVES_UP_ON_A_SLOW_MAC_BY_MS)
      }
      refusedAsTooLongWithoutStarting(runs)
    },
    A_CASE_WITH_A_HUNG_SHIM_ENDS_AFTER_MS
  )

  // ADR-0030
  it('missing keychain entry → refused with the reason, claude never starts', async () => {
    const r = await runShimPick([], { account: 'ghost', kind: 'oauth', banner: 'koloft: → ghost' })
    expect(r.status).toBe(SHIM_FOUND_NO_ACCOUNT_EXIT)
    expect(startedClaude(r)).toBe(false)
    expect(r.stderr).toContain('could not open the sign-in of ghost')
  })

  // ADR-0030
  it('no usable account → refused with a pointer to Settings ▸ Accounts', async () => {
    const r = await runShimPick([], { account: null, reason: 'no-accounts' })
    expect(r.status).toBe(SHIM_FOUND_NO_ACCOUNT_EXIT)
    expect(startedClaude(r)).toBe(false)
    expect(r.stderr).toContain(NO_USABLE_ACCOUNT.claude)
  })

  // ADR-0052
  it('a start Koloft refuses for its tab pass says so, not that no account is usable', async () => {
    const r = await runShimPick([], { refused: 'the tab pass is not this tab’s' })
    expect(r.status).toBe(SHIM_FOUND_NO_ACCOUNT_EXIT)
    expect(startedClaude(r)).toBe(false)
    expect(r.stderr).toContain('the tab pass is not this tab’s')
    expect(r.stderr).not.toContain(NO_USABLE_ACCOUNT.claude)
  })

  it('hostile account name in the res: quoted everywhere, no side effects, never starts', async () => {
    const pwned = path.join(base, 'pwned-marker')
    const r = await runShimPick([], {
      account: `x;touch ${pwned}`,
      kind: 'oauth',
      banner: 'koloft: → x'
    })
    expect(fs.existsSync(pwned)).toBe(false)
    expect(startedClaude(r)).toBe(false)
  })

  it('LEAK ASSERTION: the token never appears on the shim stdio (banner only)', async () => {
    token('bravo', 'sk-ant-oat01-NEVER-ON-STDIO')
    const r = await runShimPick([], {
      account: 'bravo',
      kind: 'oauth',
      banner: 'koloft: → bravo · 5h 1% · 7d 2%'
    })
    expect(r.realEnv?.CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-oat01-NEVER-ON-STDIO')
    expect(r.stderr).not.toContain('NEVER-ON-STDIO')
  })
})

describe('claude shim (Koloft terminal hard block — a product funnel, not a security boundary)', () => {
  const UTIL = { KOLOFT_UTIL: '1' }

  it("T-BLK-01 interactive launch → exit 1, funnel banner, real claude never exec'd", () => {
    const r = runShim([], UTIL)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('⛔ Koloft — this is a Koloft terminal, not an agent surface.')
    expect(r.stderr).toContain("Start interactive Claude from the sidebar's ＋ (⌘N).")
    expect(r.stderr).toContain('Non-interactive use is fine: claude -p · --help · doctor · mcp · …')
    expect(r.realArgs).toBeNull()
    expect(r.reg).toBeNull()
  })

  it("the retired KOLOFT_AUX flag no longer blocks anything — a stale export must not block a session's own claude", () => {
    const r = runShim([], { KOLOFT_AUX: '1', KOLOFT_AUX_TITLE: 'somebody else’s session' })
    expect(r.status).toBe(0)
    expect(r.stderr).not.toContain('⛔')
    expect(r.reg?.mode).toBe('new')
  })

  it.each([
    [['--resume', 'abcdef01-2345-4678-8abc-def012345678']],
    [['-r']],
    [['explain this repo']],
    [['attach', '1a2b3c4d']],
    [['respawn', '1a2b3c4d']],
    [['ultrareview']]
  ])('T-BLK-01 interactive form %j is blocked, though it skips registration', (args) => {
    const r = runShim(args, UTIL)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('⛔ Koloft')
    expect(r.realArgs).toBeNull()
  })

  it.each([
    [['-p', 'hi']],
    [['--print', 'hi']],
    [['-h']],
    [['--help']],
    [['--help-all']],
    [['-v']],
    [['--version']],
    [['doctor']],
    [['mcp', 'list']],
    [['config', 'get', 'theme']],
    [['auth']],
    [['setup-token']],
    [['agents']],
    [['project', 'purge']],
    [['update']],
    [['install']],
    [['plugin', 'list']],
    [['import']]
  ])('T-BLK-02 allow-list %j passes through untouched', (args) => {
    const r = runShim(args, UTIL)
    expect(r.status).toBe(0)
    expect(r.stderr).not.toContain('⛔')
    expect(r.realArgs).toEqual(args)
  })

  it('an allow-listed launch that would otherwise register writes nothing — a utility shell binds to no session', () => {
    const r = runShim(['--debug', 'agents'], UTIL)
    expect(r.status).toBe(0)
    expect(r.realArgs).toContain('agents')
    expect(r.reg).toBeNull()
    expect(fs.readdirSync(regDir).filter((f) => f.endsWith('.json'))).toEqual([])
  })

  it('T-BLK-03 (unit half) no KOLOFT_UTIL → nothing is intercepted', () => {
    const r = runShim([])
    expect(r.status).toBe(0)
    expect(r.stderr).not.toContain('⛔')
    expect(r.reg?.mode).toBe('new')
  })

  it('T-BLK-04 blocks BEFORE the account pick: no req file, no 3s wait', () => {
    const t0 = Date.now()
    const r = runShim([], {
      ...UTIL,
      KOLOFT_PICK_DIR: pickDir,
      KOLOFT_PID_FILE: fileNamingTheRunningKoloft(base, process.pid)
    })
    expect(r.status).toBe(1)
    expect(Date.now() - t0).toBeLessThan(2500)
    expect(fs.readdirSync(pickDir)).toHaveLength(0)
    expect(r.stderr).not.toContain('timed out')
  })

  it.each([
    [['-p', 'hi']],
    [['auto-mode', 'critique']],
    [['plugin', 'eval']],
    [['plugins', 'eval']],
    [['plugin', 'details', 'some-plugin']]
  ])(
    'an allow-listed %j, which can use the model, still gets a balanced account injected and no flag it was not typed with',
    async (args) => {
      fs.writeFileSync(path.join(secretsKoloftHolds, 'bravo'), 'sk-ant-oat01-UTIL-P')
      const r = await runShimPick(
        args,
        { account: 'bravo', kind: 'oauth', banner: 'koloft: → bravo', skipFlag: true },
        UTIL
      )
      expect(r.status).toBe(0)
      expect(r.realArgs).toEqual(args)
      expect(r.realEnv?.CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-oat01-UTIL-P')
    },
    30_000
  )
})

describe('codex guard (Koloft terminal hard block — the same funnel as claude, CODEX§18)', () => {
  const runCodex = (args: string[], extraEnv: Record<string, string> = {}): ShimRun =>
    runShim(args, extraEnv, 'codex')
  const UTIL = { KOLOFT_UTIL: '1' }

  it.each([
    [[]],
    [['explain this repo']],
    [['-m', 'gpt-5', 'fix the bug']],
    [['-C', 'exec']],
    [['--env', 'exec']],
    [['resume', '--last']],
    [['fork']],
    [['agents']],
    [['cloud']]
  ])(
    'an interactive form %j in a Koloft terminal is refused before the real codex runs',
    (args) => {
      const r = runCodex(args, UTIL)
      expect(r.status).toBe(1)
      expect(r.stderr).toContain('⛔ Koloft — this is a Koloft terminal, not an agent surface.')
      expect(r.stderr).toContain("Start interactive Codex from the sidebar's ＋ (⌘N).")
      expect(r.realArgs).toBeNull()
    }
  )

  it.each([
    [['login']],
    [['logout']],
    [['mcp', 'list']],
    [['migrate-nfs-db', '--staging-dir', '/tmp/codex-db']],
    [['resume', '--help']],
    [['--version']],
    [['-h']]
  ])('a form that opens no TUI %j passes through untouched', (args) => {
    const r = runCodex(args, UTIL)
    expect(r.status).toBe(0)
    expect(r.stderr).not.toContain('⛔')
    expect(r.realArgs).toEqual(args)
  })

  it.each([[[]], [['exec', 'say hi']]])(
    "outside a Koloft terminal (a session's own shell) codex %j passes through with no account pick",
    (args) => {
      const r = runCodex(args)
      expect(r.status).toBe(0)
      expect(r.stderr).not.toContain('⛔')
      expect(r.realArgs).toEqual(args)
      expect(r.realEnv?.CODEX_HOME).toBeUndefined()
    }
  )
})

// ADR-0030
describe('codex and agy in a Koloft terminal run on an account from Settings ▸ Accounts, never on the Mac’s own login', () => {
  const UTIL = { KOLOFT_UTIL: '1' }

  it.each([
    [['exec', 'say hi']],
    [['-m', 'gpt-5', 'exec', 'say hi']],
    [['--env', 'env_1', 'exec', 'say hi']],
    [['e', 'say hi']],
    [['review', '--uncommitted']],
    [['mcp-server']]
  ])(
    'codex %j gets the picked account’s CODEX_HOME, not a key the shell exported, and shows its line',
    async (args) => {
      const r = await runShimPick(
        args,
        { account: 'cx1', home: '/koloft/codex-homes/cx1', banner: 'koloft: → cx1 · 7d 12%' },
        { ...UTIL, CODEX_API_KEY: 'from-a-profile', OPENAI_API_KEY: 'from-a-profile' },
        'codex'
      )
      expect(r.status).toBe(0)
      expect(r.realArgs).toEqual(args)
      expect(r.realEnv?.CODEX_HOME).toBe('/koloft/codex-homes/cx1')
      expect(r.realEnv?.CODEX_API_KEY).toBeUndefined()
      expect(r.realEnv?.OPENAI_API_KEY).toBeUndefined()
      expect(r.stderr).toContain('koloft: → cx1 · 7d 12%')
      expect(fs.readdirSync(pickDir)).toHaveLength(0)
    }
  )

  it.each([
    ['codex', ['exec', '--help']],
    ['agy', ['-p', '--help']],
    ['agy', ['mcp', 'add', 'srv', '--', 'npx', 'tool', '-p', '3000']],
    ['agy', ['--model', '-p', 'mcp', 'list']],
    ['agy', ['--hub-port', '-p', 'mcp', 'list']],
    ['agy', ['-r', 'acp', 'models']],
    ['agy', ['acp', '--login']]
  ] as const)(
    '%s %j never reaches the model, so it asks for no account and runs as it is',
    (bin, args) => {
      const r = runShim([...args], UTIL, bin)
      expect(r.status).toBe(0)
      expect(r.realArgs).toEqual(args)
    }
  )

  it('codex: the all-accounts-limited notice prints as its own line', async () => {
    const r = await runShimPick(
      ['exec', 'say hi'],
      {
        account: 'cx1',
        home: '/h/cx1',
        banner: 'koloft: → cx1',
        warning: 'every one is at its limit'
      },
      UTIL,
      'codex'
    )
    expect(r.stderr.split('\n')).toContain('every one is at its limit')
  })

  it.each([
    ['codex', ['exec', 'say hi']],
    ['agy', ['-p', 'say hi']],
    ['agy', ['acp']]
  ] as const)('%s %j with no usable account is refused and never starts', async (bin, args) => {
    const r = await runShimPick([...args], { account: null }, UTIL, bin)
    expect(r.status).toBe(SHIM_FOUND_NO_ACCOUNT_EXIT)
    expect(r.stderr).toContain(NO_USABLE_ACCOUNT[bin])
    expect(r.realArgs).toBeNull()
  })

  it('codex outside a Koloft tab (no pick watcher) is refused rather than run on this Mac’s login', () => {
    const r = runShim(['exec', 'say hi'], UTIL, 'codex')
    expect(r.status).toBe(SHIM_FOUND_NO_ACCOUNT_EXIT)
    expect(r.stderr).toContain('codex runs here only inside a Koloft tab')
    expect(r.realArgs).toBeNull()
  })

  // AGY§6
  it.each([
    [['--model', 'x', '-p', 'say hi']],
    [['--resume', 'usage', '-p', 'say hi']],
    [['--settings', 'login', 'acp']],
    [['-p', 'usage']],
    [['--prompt', 'login']],
    [['acp']]
  ])(
    'agy %j on a Google account runs in that account’s folder, with the sign-in kept in it and no key, not even one the shell exported, nor the shell’s switch to Application Default Credentials',
    async (args) => {
      const r = await runShimPick(
        args,
        { account: 'g1', home: '/koloft/agy-homes/g1', banner: 'koloft: → g1' },
        { ...UTIL, GEMINI_API_KEY: 'from-a-profile', AGY_ADC_AUTH: '1' },
        'agy'
      )
      expect(r.status).toBe(0)
      expect(r.realArgs0).toEqual(['--gemini_dir=/koloft/agy-homes/g1', ...args])
      expect(r.realEnv?.WSL_INTEROP).toBe('koloft')
      expect(r.realEnv?.GEMINI_API_KEY).toBeUndefined()
      expect(r.realEnv?.AGY_ADC_AUTH).toBeUndefined()
    }
  )

  it.each([[['-p', 'say hi']], [['acp']]])(
    'agy %j on a key account gets the key Koloft hands over, never on stdio',
    async (args) => {
      fs.writeFileSync(path.join(secretsKoloftHolds, 'k1'), 'AIza-NEVER-ON-STDIO')
      const r = await runShimPick(
        args,
        { account: 'k1', home: '/koloft/agy-homes/k1', banner: 'koloft: → k1', kind: 'apikey' },
        UTIL,
        'agy'
      )
      expect(r.status).toBe(0)
      expect(r.realEnv?.GEMINI_API_KEY).toBe('AIza-NEVER-ON-STDIO')
      expect(r.stderr).not.toContain('NEVER-ON-STDIO')
    }
  )

  it('agy -p on a key account whose key is missing is refused', async () => {
    const r = await runShimPick(
      ['-p', 'say hi'],
      { account: 'ghost', home: '/h/ghost', kind: 'apikey' },
      UTIL,
      'agy'
    )
    expect(r.status).toBe(SHIM_FOUND_NO_ACCOUNT_EXIT)
    expect(r.stderr).toContain('could not open the key of ghost')
    expect(r.realArgs).toBeNull()
  })
})

describe.each(['on this Mac', 'over SSH'])(
  'agy guard %s (Koloft terminal hard block — the same funnel as claude and codex, AGY§1)',
  (where) => {
    const UTIL = { KOLOFT_UTIL: '1' }
    let guardDir: string

    beforeAll(() => {
      guardDir = shimDir
      if (where === 'on this Mac') return
      guardDir = path.join(base, UTIL_BIN_DIR)
      fs.mkdirSync(guardDir)
      const guard =
        EVERY_AGENTS_MACHINE_PACKAGE.agy.filesForTheMachinePackage()[`${UTIL_BIN_DIR}agy`]
      fs.writeFileSync(path.join(guardDir, 'agy'), guard, { mode: 0o755 })
    })

    it.each([
      [[]],
      [['-i', 'fix the bug']],
      [['--model', 'models', '-c']],
      [['--conversation', 'abc']],
      [['--resume', 'login']],
      [['agentview']]
    ])(
      'an interactive form %j in a Koloft terminal is refused before the real agy runs',
      (args) => {
        const r = runShim(args, UTIL, 'agy', guardDir)
        expect(r.status).toBe(1)
        expect(r.stderr).toContain("Start interactive Antigravity from the sidebar's ＋ (⌘N).")
        expect(r.realArgs).toBeNull()
      }
    )

    it.each([
      [['login']],
      [['logout']],
      [['usage']],
      [['conversations', 'list']],
      [['server', 'status']],
      [['mcp', 'list']],
      [['update']],
      [['--settings', 's.json', 'models']],
      [['--hub-port', '7000', 'mcp', 'list']],
      [['-r', 'abc', 'usage']],
      [['--resume', 'abc', 'conversations', 'list']],
      [['--version']]
    ])('a form that opens no TUI %j passes through untouched', (args) => {
      const r = runShim(args, UTIL, 'agy', guardDir)
      expect(r.status).toBe(0)
      expect(r.realArgs).toEqual(args)
    })
  }
)

describe('claude shim (scheduled jobs: first prompt + session name ride env vars, never the typed command line — BB-E19 / §4.6)', () => {
  const TASK = 'say "hi" $HOME \'there\'\nsecond line'
  const NAME = 'Nightly report'
  const CRON = { KOLOFT_FIRST_PROMPT: TASK, KOLOFT_SESSION_NAME: NAME }

  const norm = (r: ShimRun): string[] =>
    (r.realArgs0 ?? []).map((a) => (a === r.reg?.sessionId ? '<sid>' : a))

  it('BB-E19 the task text and name reach claude byte for byte, at the END of argv', () => {
    const r = runShim(['-w', 'n1'], CRON)
    expect(r.reg?.mode).toBe('new')
    expect(norm(r)).toEqual([
      '--settings',
      '/tmp/koloft-hooks.json',
      '--session-id',
      '<sid>',
      '-w',
      'n1',
      '--name',
      NAME,
      '--',
      TASK
    ])
    expect(r.realArgs0?.[r.realArgs0.length - 1]).toBe(TASK)
  })

  it('a first prompt that names a pasted picture also hands claude the picture’s folder with --add-dir, just before the prompt, and that variable does not reach claude either', () => {
    const folder = '/Users/me/Library/Application Support/Koloft/palette-pictures'
    const r = runShim(['-w', 'n1'], { ...CRON, KOLOFT_PICTURE_FOLDER: folder })
    expect(norm(r).slice(-6)).toEqual(['--name', NAME, '--add-dir', folder, '--', TASK])
    expect(r.realEnv?.KOLOFT_PICTURE_FOLDER).toBeUndefined()
  })

  it('BB-E19 neither variable reaches the launched claude', () => {
    const r = runShim(['-w', 'n1'], CRON)
    expect(r.realEnv?.KOLOFT_FIRST_PROMPT).toBeUndefined()
    expect(r.realEnv?.KOLOFT_SESSION_NAME).toBeUndefined()
    expect(r.realArgs0).toContain(NAME)
  })

  it('BB-E19 `-w update` is a worktree name, not the `update` subcommand', () => {
    const r = runShim(['-w', 'update'], CRON)
    expect(r.reg?.mode).toBe('new')
    expect(norm(r)).toEqual([
      '--settings',
      '/tmp/koloft-hooks.json',
      '--session-id',
      '<sid>',
      '-w',
      'update',
      '--name',
      NAME,
      '--',
      TASK
    ])
  })

  // CC§9
  it('BB-E19 `-n update` is a session name, not the `update` subcommand', () => {
    const r = runShim(['-n', 'update'])
    expect(r.reg?.mode).toBe('new')
    expect(norm(r)).toEqual([
      '--settings',
      '/tmp/koloft-hooks.json',
      '--session-id',
      '<sid>',
      '-n',
      'update'
    ])
  })

  // CC§9
  it('`--append-system-prompt update` is a prompt text, not the `update` subcommand', () => {
    const r = runShim(['--append-system-prompt', 'update'])
    expect(r.reg?.mode).toBe('new')
    expect(norm(r)).toEqual([
      '--settings',
      '/tmp/koloft-hooks.json',
      '--session-id',
      '<sid>',
      '--append-system-prompt',
      'update'
    ])
  })

  it('BB-E19 with both variables unset the argv is byte-identical to a plain launch', () => {
    const r = runShim(['-w', 'n1'])
    expect(norm(r)).toEqual([
      '--settings',
      '/tmp/koloft-hooks.json',
      '--session-id',
      '<sid>',
      '-w',
      'n1'
    ])
    expect(r.realArgs0).not.toContain('')
  })

  it('BB-E19 a resume carries neither `--` nor `--name`, and still registers "exact"', () => {
    const sid = 'abcdef01-2345-4678-8abc-def012345678'
    const r = runShim(['--resume', sid], CRON)
    expect(r.reg?.mode).toBe('exact')
    expect(r.reg?.sessionId).toBe(sid)
    expect(r.realArgs0).toEqual(['--settings', '/tmp/koloft-hooks.json', '--resume', sid])
    expect(r.realEnv?.KOLOFT_FIRST_PROMPT).toBeUndefined()
  })

  it('BB-E19 a print launch carries neither `--` nor `--name`', () => {
    const r = runShim(['-p', 'x'], CRON)
    expect(r.reg).toBeNull()
    expect(r.realArgs0).toEqual(['-p', 'x'])
    expect(r.realEnv?.KOLOFT_SESSION_NAME).toBeUndefined()
  })

  it("BB-E19 a `--model` value before the shim's tokens does not disturb registration", () => {
    const r = runShim(['--model', 'sonnet', '-w', 'n1'], CRON)
    expect(r.reg?.mode).toBe('new')
    expect(norm(r).slice(0, 6)).toEqual([
      '--settings',
      '/tmp/koloft-hooks.json',
      '--session-id',
      '<sid>',
      '--model',
      'sonnet'
    ])
  })

  it('BB-E19 `-w install` still gets an account injected (the value is not `install`)', async () => {
    fs.writeFileSync(path.join(secretsKoloftHolds, 'bravo'), 'sk-ant-oat01-VALUE-SKIP')
    const r = await runShimPick(
      ['-w', 'install'],
      { account: 'bravo', kind: 'oauth', banner: 'koloft: → bravo' },
      CRON
    )
    expect(r.realEnv?.CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-oat01-VALUE-SKIP')
    expect(r.reg?.mode).toBe('new')
  }, 30_000)

  it('BB-E19 an explicit --permission-mode still suppresses the injected skip flag', async () => {
    fs.writeFileSync(path.join(secretsKoloftHolds, 'bravo'), 'tok-bravo')
    const r = await runShimPick(
      ['--permission-mode', 'acceptEdits', '-w', 'n1'],
      { account: 'bravo', kind: 'oauth', banner: 'koloft: → bravo', skipFlag: true },
      CRON
    )
    expect(r.realEnv?.CLAUDE_CODE_OAUTH_TOKEN).toBe('tok-bravo')
    expect(r.realArgs0).not.toContain('--dangerously-skip-permissions')
    expect(r.realArgs0).toContain('acceptEdits')
  }, 30_000)

  it('BB-E19 `-w update` in the utility terminal is still blocked', () => {
    const r = runShim(['-w', 'update'], { ...CRON, KOLOFT_UTIL: '1' })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('⛔ Koloft')
    expect(r.realArgs0).toBeNull()
  })
})

describe('claude shim (a Claude Code too old for what the session needs)', () => {
  const OLDER_YET_LATER_AS_TEXT = '2.1.99'
  const LAST_WITHOUT_THE_INTERRUPT_HOOK = '2.1.334'
  const FIRST_WITH_IT = '2.1.335'
  let versionedBin: string
  let calls: string
  let claude: ClaudeOfAVersion

  const aClaudeIn = (dir: string): ClaudeOfAVersion => {
    const itsVersion = claudeOfAVersion(dir, dir, calls)
    fs.writeFileSync(
      path.join(dir, 'claude'),
      `#!/bin/sh\n${itsVersion.answersInSh}echo "claude $*" >> ${calls}\nexec ${realBin}/claude "$@"\n`,
      { mode: 0o755 }
    )
    return itsVersion
  }

  beforeAll(() => {
    versionedBin = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-versioned-'))
    calls = path.join(versionedBin, 'calls')
    claude = aClaudeIn(versionedBin)
  })

  beforeEach(() => fs.rmSync(calls, { force: true }))

  afterEach(() => claude.stopsAHungUpdate())

  afterAll(() => fs.rmSync(versionedBin, { recursive: true, force: true }))

  const onPath = (): string => `${shimDir}:${versionedBin}:/usr/bin:/bin`

  const called = (): string[] =>
    (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n') : []).map((line) =>
      line === UPDATE_CALL ? 'update' : line === LAUNCH_IN_PIECES ? line : 'launch'
    )

  const settingsForItsTab = (): string =>
    writeTabHookSettings(
      {
        hookScript: '/usr/bin/true',
        settingsDir: versionedBin,
        regDir: versionedBin,
        userData: versionedBin
      },
      'tab-shim'
    )

  const settingsHandedTo = ({ realArgs }: ShimRun): string | undefined =>
    realArgs?.includes('--settings') ? realArgs[realArgs.indexOf('--settings') + 1] : undefined

  const hooksNamedTo = (r: ShimRun): string[] =>
    Object.keys(JSON.parse(fs.readFileSync(settingsHandedTo(r)!, 'utf8')).hooks)

  describe('holds Claude Code to the minimum this Koloft supports', () => {
    const launch = (
      version: string,
      args: string[],
      update: WhatItsUpdateDoes = 'says it is up to date'
    ): ShimRun & { calls: string[] } => {
      claude.is(version, update)
      return { ...runShim(args, { PATH: onPath() }), calls: called() }
    }

    it('an older one is updated, then the session starts on the new one', () => {
      const r = launch(OLDER_YET_LATER_AS_TEXT, [], { liftsItTo: '99.0.0' })
      expect(r.calls).toEqual(['update', 'launch'])
      expect(r.stderr).toContain(`older than ${MIN_CLAUDE_VERSION}`)
    })

    it('one the update cannot lift never starts: the shim exits 1 and says to run claude update', () => {
      const r = launch(OLDER_YET_LATER_AS_TEXT, [])
      expect(r.status).toBe(1)
      expect(r.calls).toEqual(['update'])
      expect(r.stderr).toContain('Run "claude update" yourself')
    })

    it('one at exactly the minimum starts with no update', () => {
      expect(launch(MIN_CLAUDE_VERSION, [], { liftsItTo: '99.0.0' }).calls).toEqual(['launch'])
    })

    it('a launch the shim passes straight through (claude -p) is never checked', () => {
      expect(launch(OLDER_YET_LATER_AS_TEXT, ['-p', 'hi'], { liftsItTo: '99.0.0' }).calls).toEqual([
        'launch'
      ])
    })
  })

  // CC§1
  it.each<{
    starts: string
    onPath: string
    update?: WhatItsUpdateDoes
    koloftsCopy?: string
    named: boolean
  }>([
    {
      starts: LAST_WITHOUT_THE_INTERRUPT_HOOK,
      onPath: LAST_WITHOUT_THE_INTERRUPT_HOOK,
      named: false
    },
    { starts: FIRST_WITH_IT, onPath: FIRST_WITH_IT, named: true },
    { starts: '2.2.0', onPath: '2.2.0', named: true },
    { starts: 'one whose version cannot be read', onPath: 'a build of my own', named: false },
    {
      starts: `${FIRST_WITH_IT}, which its update just brought`,
      onPath: OLDER_YET_LATER_AS_TEXT,
      update: { liftsItTo: FIRST_WITH_IT },
      named: true
    },
    {
      starts: `Koloft's own ${FIRST_WITH_IT}`,
      onPath: LAST_WITHOUT_THE_INTERRUPT_HOOK,
      koloftsCopy: FIRST_WITH_IT,
      named: true
    },
    {
      starts: `Koloft's own ${LAST_WITHOUT_THE_INTERRUPT_HOOK}`,
      onPath: FIRST_WITH_IT,
      koloftsCopy: LAST_WITHOUT_THE_INTERRUPT_HOOK,
      named: false
    }
  ])(
    'a claude older than 2.1.335 stops at a warning when its settings name the Interrupt hook, so they name it only for a claude known to have it, with every other hook as ever: starting $starts while PATH has $onPath, named: $named',
    ({ onPath: version, update = 'says it is up to date', koloftsCopy, named }) => {
      claude.is(version, update)
      const env: Record<string, string> = {
        PATH: onPath(),
        KOLOFT_HOOK_SETTINGS: settingsForItsTab()
      }
      if (koloftsCopy) {
        const dir = fs.mkdtempSync(path.join(versionedBin, 'kolofts-own-'))
        aClaudeIn(dir).is(koloftsCopy, 'fails')
        env.KOLOFT_CLAUDE_PROGRAM = path.join(dir, 'claude')
      }
      const hooks = hooksNamedTo(runShim([], env))
      expect(hooks.includes('Interrupt')).toBe(named)
      expect(hooks).toEqual(
        expect.arrayContaining(['SessionStart', 'UserPromptSubmit', 'Stop', 'SessionEnd'])
      )
    }
  )

  // CC§7
  describe('keeps an Anthropic key saved by /login from a custom gateway account', () => {
    const LAST_THAT_SENDS_THE_SAVED_KEY = '2.1.352'
    const FIRST_THAT_KEEPS_IT = '2.1.353'
    const HOLDS_A_START_AT_MOST_S = 15
    const A_RESUMED_TAB_HAS_S = 30
    const TABS_KOLOFT_RESUMES_AT_ONCE = 4
    const A_FIND_WHOSE_ANSWER_IS_OLD_ONCE_READ =
      '#!/bin/sh\n/usr/bin/find "$@"\nfound=$?\n/bin/sleep 0.3\nexit $found\n'
    const SOME_MINUTES_MS = 10 * 60_000
    const MORE_THAN_A_DAY_MS = 25 * 60 * 60_000
    const GATEWAY_KEY = 'gateway-key-fixture'
    type Picked = {
      account: string
      kind: 'custom' | 'oauth' | 'apikey'
      banner: string
      baseUrl: string
    }
    const GATEWAY: Picked = {
      account: 'glm',
      kind: 'custom',
      banner: 'koloft: → glm (custom endpoint)',
      baseUrl: 'https://gateway.test/api'
    }

    interface Started extends ShimRun {
      calls: string[]
      told(source: StartSource): Promise<string[]>
    }

    interface Asked {
      args?: string[]
      answer?: Picked
      env?: Record<string, string>
      itsTabClosesAfter?: () => Promise<unknown>
    }

    let home: string
    const homes: string[] = []
    const onAFreshHome = (): void => {
      home = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-gateway-home-'))
      homes.push(home)
    }

    beforeEach(onAFreshHome)

    afterEach(() => {
      for (const dir of homes.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    const filesKoloftKeepsAtHome = (): string[] => {
      const dir = path.join(home, '.koloft')
      if (!fs.existsSync(dir)) return []
      return fs
        .readdirSync(dir, { recursive: true, encoding: 'utf8' })
        .map((name) => path.join(dir, name))
    }

    const itsMarkIsAsOldAs = (ms: number): void => {
      const then = new Date(Date.now() - ms)
      for (const file of filesKoloftKeepsAtHome()) fs.utimesSync(file, then, then)
    }

    const openATab = async ({
      args = [],
      answer = GATEWAY,
      env = {},
      itsTabClosesAfter
    }: Asked = {}): Promise<Started> => {
      fs.writeFileSync(path.join(secretsKoloftHolds, answer.account), GATEWAY_KEY)
      const inIt = { PATH: onPath(), KOLOFT_HOOK_SETTINGS: settingsForItsTab(), ...env, HOME: home }
      const r = await runShimPick(args, answer, inIt, 'claude', itsTabClosesAfter)
      const handed = settingsHandedTo(r)
      return {
        ...r,
        calls: called(),
        told: async (source) => (handed ? toldByTheStartHooks(handed, source, r.realEnv!) : [])
      }
    }

    const start = (version: string, update: WhatItsUpdateDoes, asked?: Asked): Promise<Started> => {
      claude.is(version, update)
      fs.rmSync(calls, { force: true })
      return openATab(asked)
    }

    const isToldTheKeyGoesOutToo = async (r: Started, source: StartSource): Promise<void> => {
      const told = await r.told(source)
      expect(told).toHaveLength(1)
      expect(told[0]).toMatch(/gateway.*Anthropic key.*claude auth logout.*restart/i)
    }

    it.each([
      ['new', []],
      ['resumed', ['--resume', '11111111-1111-4111-8111-111111111111']]
    ])(
      'a %s session on an older Claude Code first says why and updates it, without handing the update the gateway’s address or token, then starts on the new one with the settings for the new one, which name the Interrupt hook, and nothing more to tell',
      async (_, args) => {
        const r = await start(
          LAST_WITHOUT_THE_INTERRUPT_HOOK,
          { liftsItTo: FIRST_THAT_KEEPS_IT },
          { args }
        )
        expect(r.calls).toEqual(['update', 'launch'])
        expect(hooksNamedTo(r)).toContain('Interrupt')
        expect(r.stderr).toMatch(/gateway.*Anthropic key.*updating/i)
        expect(claude.envOfItsUpdate()).toContain('PATH=')
        expect(claude.envOfItsUpdate()).not.toContain(GATEWAY_KEY)
        expect(claude.envOfItsUpdate()).not.toContain(GATEWAY.baseUrl)
        expect(r.realEnv?.ANTHROPIC_AUTH_TOKEN).toBe(GATEWAY_KEY)
        expect(await r.told('startup')).toEqual([])
        expect(await r.told('resume')).toEqual([])
      }
    )

    it.each([
      'says it is up to date',
      'fails',
      'never comes back',
      'leaves it with no version to read'
    ] as const)(
      'when that update %s, the session starts all the same, before text typed into the tab would be dropped, with settings that do not name the Interrupt hook this old one lacks, and as it starts or resumes, not after /clear, Claude shows once that the saved key goes out too and how to stop it',
      async (update) => {
        const r = await start(LAST_WITHOUT_THE_INTERRUPT_HOOK, update)
        expect(r.calls).toEqual(['update', 'launch'])
        expect(hooksNamedTo(r)).not.toContain('Interrupt')
        expect(claude.secondsWaited()).toBeLessThanOrEqual(HOLDS_A_START_AT_MOST_S)
        expect(r.realEnv?.ANTHROPIC_AUTH_TOKEN).toBe(GATEWAY_KEY)
        await isToldTheKeyGoesOutToo(r, 'startup')
        await isToldTheKeyGoesOutToo(r, 'resume')
        expect(await r.told('clear')).toEqual([])
      }
    )

    it('within a day of an update that did not help, a start shows that at once with no second update; once a day has passed, the update is tried again', async () => {
      await start(LAST_THAT_SENDS_THE_SAVED_KEY, 'fails')
      const sameDay = await start(LAST_THAT_SENDS_THE_SAVED_KEY, {
        liftsItTo: FIRST_THAT_KEEPS_IT
      })
      expect(sameDay.calls).toEqual(['launch'])
      expect(claude.secondsWaited()).toBe(0)
      await isToldTheKeyGoesOutToo(sameDay, 'startup')

      itsMarkIsAsOldAs(MORE_THAN_A_DAY_MS)
      const nextDay = await start(LAST_THAT_SENDS_THE_SAVED_KEY, { liftsItTo: FIRST_THAT_KEEPS_IT })
      expect(nextDay.calls).toEqual(['update', 'launch'])
      expect(await nextDay.told('startup')).toEqual([])
    })

    it.each([
      {
        update: 'still marked as running after some minutes',
        happens: () => itsMarkIsAsOldAs(SOME_MINUTES_MS)
      },
      {
        update: 'killed halfway',
        happens: () => claude.itsHungUpdateIsKilledWithTheShellThatRunsIt()
      }
    ])(
      'an update $update is not believed any more: a start is not held for it',
      async ({ happens }) => {
        await start(LAST_THAT_SENDS_THE_SAVED_KEY, 'never comes back')
        const waitedByThatStart = claude.secondsWaited()
        happens()
        const later = await openATab()
        expect(later.calls).toEqual(['update', 'launch', 'launch'])
        expect(claude.secondsWaited()).toBe(waitedByThatStart)
        await isToldTheKeyGoesOutToo(later, 'startup')
      }
    )

    it(
      'tabs that start at the same moment run one update between them, and all start on the new one with nothing to tell, one that looks just as the mark of that update is being written too',
      async () => {
        fs.writeFileSync(path.join(home, 'find'), A_FIND_WHOSE_ANSWER_IS_OLD_ONCE_READ, {
          mode: 0o755
        })
        const asked: Asked = { env: { PATH: `${home}:${onPath()}` } }
        const first = start(
          LAST_THAT_SENDS_THE_SAVED_KEY,
          { liftsItTo: FIRST_THAT_KEEPS_IT, afterStartsWaiting: TABS_KOLOFT_RESUMES_AT_ONCE },
          asked
        )
        const atThatMoment = [
          first,
          ...Array.from({ length: TABS_KOLOFT_RESUMES_AT_ONCE - 2 }, () => openATab(asked))
        ]
        await vi.waitFor(
          () => expect(claude.startsThatWaited()).toBe(atThatMoment.length),
          A_HUNG_SHIM_IS_KILLED_AFTER_MS
        )
        theUpdateMarkIsCaughtBetweenEmptiedAndWritten(home)
        const all = await Promise.all([...atThatMoment, openATab(asked)])
        expect(called()).toEqual(['update', ...all.map(() => 'launch')])
        for (const r of all) expect(await r.told('startup')).toEqual([])
      },
      A_CASE_WITH_A_HUNG_SHIM_ENDS_AFTER_MS
    )

    it('with no claude on PATH and no update running, a tab ends at once and says so', async () => {
      const r = await openATab({ env: { PATH: `${shimDir}:/usr/bin:/bin` } })
      expect(r.status).toBe(127)
      expect(r.stderr).toContain("real 'claude' not found on PATH")
    })

    const ON_A_SUBSCRIPTION: Asked = { answer: { ...GATEWAY, kind: 'oauth' } }

    it.each<{ who: string; meanwhile: ProgramMeanwhile; asked?: Asked }>([
      { who: 'a tab', meanwhile: 'answers' },
      { who: 'a tab', meanwhile: 'in pieces' },
      { who: 'a tab on a subscription', meanwhile: 'off its path', asked: ON_A_SUBSCRIPTION }
    ])(
      '$who that starts while another tab’s update runs, the program meanwhile “$meanwhile”, waits for that update, and both start on the new one with its settings, which name the Interrupt hook, and nothing to tell',
      async ({ meanwhile, asked }) => {
        const first = start(LAST_THAT_SENDS_THE_SAVED_KEY, {
          liftsItTo: FIRST_THAT_KEEPS_IT,
          afterStartsWaiting: 2,
          programMeanwhile: meanwhile
        })
        await vi.waitFor(() => {
          expect(called()).toEqual(['update'])
          expect(claude.programNow()).toBe(meanwhile)
          expect(filesKoloftKeepsAtHome().some((file) => fs.statSync(file).size > 0)).toBe(true)
        }, A_HUNG_SHIM_IS_KILLED_AFTER_MS)
        const both = await Promise.all([first, openATab(asked)])
        expect(called()).toEqual(['update', 'launch', 'launch'])
        for (const r of both) {
          expect(hooksNamedTo(r)).toContain('Interrupt')
          expect(await r.told('startup')).toEqual([])
        }
      },
      A_CASE_WITH_A_HUNG_SHIM_ENDS_AFTER_MS
    )

    it(
      'closing the tab while its update runs does not stop the update: the next tab waits for that one and starts on the new version',
      async () => {
        const itWaits = (): Promise<void> =>
          vi.waitFor(
            () => expect(claude.secondsWaited()).toBeGreaterThan(0),
            A_HUNG_SHIM_IS_KILLED_AFTER_MS
          )
        const closed = await start(
          LAST_THAT_SENDS_THE_SAVED_KEY,
          { liftsItTo: FIRST_THAT_KEEPS_IT, afterStartsWaiting: 2 },
          { itsTabClosesAfter: itWaits }
        )
        expect(closed.calls).toEqual(['update'])
        const next = await openATab()
        expect(next.calls).toEqual(['update', 'launch'])
        expect(await next.told('startup')).toEqual([])
      },
      A_CASE_WITH_A_HUNG_SHIM_ENDS_AFTER_MS
    )

    it('an update that has the program in pieces when the time is up is waited for until the program answers again, and a program in pieces is never launched', async () => {
      const r = await start(LAST_THAT_SENDS_THE_SAVED_KEY, {
        liftsItTo: FIRST_THAT_KEEPS_IT,
        afterSecondsWaited: A_RESUMED_TAB_HAS_S,
        programMeanwhile: 'in pieces'
      })
      expect(r.calls).toEqual(['update', 'launch'])
      expect(await r.told('startup')).toEqual([])
    })

    it.each<{ who: string; version?: string; asked?: Asked }>([
      { who: `Claude Code ${FIRST_THAT_KEEPS_IT}`, version: FIRST_THAT_KEEPS_IT },
      { who: 'an older one on a subscription', asked: ON_A_SUBSCRIPTION },
      {
        who: 'an older one on an Anthropic API key',
        asked: { answer: { ...GATEWAY, kind: 'apikey' } }
      },
      { who: 'an older one run as claude -p', asked: { args: ['-p', 'hi'] } }
    ])(
      '$who starts with no update and nothing to tell, even in a Koloft started from inside a session that was told',
      async ({ version = LAST_THAT_SENDS_THE_SAVED_KEY, asked }) => {
        const outer = await start(LAST_THAT_SENDS_THE_SAVED_KEY, 'fails')
        const inherited = Object.fromEntries(
          Object.entries(outer.realEnv!).filter(([, text]) => text.includes('claude auth logout'))
        )
        expect(inherited).not.toEqual({})
        onAFreshHome()
        const r = await start(version, { liftsItTo: '99.0.0' }, { ...asked, env: inherited })
        expect(r.calls).toEqual(['launch'])
        expect(await r.told('startup')).toEqual([])
      }
    )

    it('a tab that runs Koloft’s own copy of Claude Code never updates the person’s own older one', async () => {
      const r = await start(
        LAST_THAT_SENDS_THE_SAVED_KEY,
        { liftsItTo: '99.0.0' },
        { env: { KOLOFT_CLAUDE_PROGRAM: path.join(realBin, 'claude') } }
      )
      expect(startedClaude(r)).toBe(true)
      expect(r.calls).toEqual([])
    })
  })
})

describe('claude shim (nested Koloft instances)', () => {
  it("skips another Koloft instance's claude shim on PATH, found by the marker on its line 2, instead of the two shims exec'ing each other forever", () => {
    const peerShimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-peer-shim-'))
    try {
      fs.copyFileSync(path.join(shimDir, 'claude'), path.join(peerShimDir, 'claude'))
      fs.chmodSync(path.join(peerShimDir, 'claude'), 0o755)
      const r = runShim(['--version'], {
        PATH: `${shimDir}:${peerShimDir}:${realBin}:/usr/bin:/bin`
      })
      expect(r.status).toBe(0)
      expect(r.realArgs).toEqual(['--version'])
    } finally {
      fs.rmSync(peerShimDir, { recursive: true, force: true })
    }
  }, 30_000)
})

describe('codex and agy guards (nested Koloft instances)', () => {
  const GUARD_THAT_SKIPS_ONLY_ITS_OWN_FOLDER = (bin: string): string => `#!/bin/sh
if [ "$KOLOFT_UTIL" = "1" ]; then
  :
fi
self=$(cd "$(dirname "$0")" && pwd)
IFS=:
set -f
for d in $PATH; do
  [ "$d" = "$self" ] && continue
  [ -x "$d/${bin}" ] && exec "$d/${bin}" "$@"
done
echo "${bin}: not found" >&2
exit 127
`

  function withPeerFolder(bin: string, text: string, run: (peer: string) => void): void {
    const peer = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-peer-shim-'))
    try {
      fs.writeFileSync(path.join(peer, bin), text, { mode: 0o755 })
      fs.chmodSync(path.join(peer, bin), 0o755)
      run(peer)
    } finally {
      fs.rmSync(peer, { recursive: true, force: true })
    }
  }

  const runFrom = (dir: string, bin: 'codex' | 'agy', PATH: string): ShimRun => {
    const cwd = os.tmpdir()
    const argsOut = path.join(base, `args-${Math.random().toString(36).slice(2)}`)
    const envOut = path.join(base, `env-${Math.random().toString(36).slice(2)}`)
    const res = spawnSync(path.join(dir, bin), ['--version'], {
      cwd,
      env: pinnedShimEnvNeverSpreadingProcessEnv(cwd, argsOut, envOut, { PATH }),
      encoding: 'utf8',
      timeout: 10_000
    })
    return collect(cwd, argsOut, envOut, res.status ?? -1, res.stderr ?? '')
  }

  it.each(['codex', 'agy'] as const)(
    "%s skips another Koloft's guard on PATH, one like it or one that skips only its own folder, whichever comes first, and runs the real program instead of the two guards exec'ing each other forever",
    (bin) => {
      for (const peerText of [
        fs.readFileSync(path.join(shimDir, bin), 'utf8'),
        GUARD_THAT_SKIPS_ONLY_ITS_OWN_FOLDER(bin)
      ]) {
        withPeerFolder(bin, peerText, (peer) => {
          for (const [first, second] of [
            [shimDir, peer],
            [peer, shimDir]
          ]) {
            const r = runFrom(first, bin, `${first}:${second}:${realBin}:/usr/bin:/bin`)
            expect(r.status).toBe(0)
            expect(r.realArgs).toEqual(['--version'])
          }
        })
      }
    },
    60_000
  )

  it.each(['codex', 'agy'] as const)(
    '%s with two Koloft guards on PATH and no real program says it is not found and ends at once',
    (bin) => {
      withPeerFolder(bin, fs.readFileSync(path.join(shimDir, bin), 'utf8'), (peer) => {
        const r = runFrom(shimDir, bin, `${shimDir}:${peer}:/usr/bin:/bin`)
        expect(r.status).toBe(127)
        expect(r.stderr).toBe(`${bin}: not found\n`)
      })
    },
    30_000
  )
})

describe('every program the shim folder stands in for, with a folder of the same name ahead of the real one on PATH', () => {
  it.each(['claude', 'codex', 'agy', 'sudo', 'open', 'gh'] as const)(
    '%s passes the folder by and runs the real program after it',
    (bin) => {
      const decoys = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-decoy-folders-'))
      const real = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-real-after-'))
      try {
        fs.mkdirSync(path.join(decoys, bin))
        fs.copyFileSync(path.join(realBin, 'claude'), path.join(real, bin))
        fs.chmodSync(path.join(real, bin), 0o755)
        const cwd = os.tmpdir()
        const argsOut = path.join(base, `args-${Math.random().toString(36).slice(2)}`)
        const envOut = path.join(base, `env-${Math.random().toString(36).slice(2)}`)
        const res = spawnSync(path.join(shimDir, bin), ['--version'], {
          cwd,
          env: pinnedShimEnvNeverSpreadingProcessEnv(cwd, argsOut, envOut, {
            ...ACCOUNT_MAIN_ALREADY_PICKED,
            SUDO_ASKPASS: '/nonexistent-askpass',
            PATH: `${shimDir}:${decoys}:${real}:/usr/bin:/bin`
          }),
          encoding: 'utf8',
          timeout: 15_000
        })
        const r = collect(cwd, argsOut, envOut, res.status ?? -1, res.stderr ?? '')
        expect(r.stderr).toBe('')
        expect(r.status).toBe(0)
        expect(r.realArgs).toEqual(['--version'])
      } finally {
        fs.rmSync(decoys, { recursive: true, force: true })
        fs.rmSync(real, { recursive: true, force: true })
      }
    },
    30_000
  )
})

describe('git credential helper and gh wrapper', () => {
  it("are written next to the claude shim, so the shim dir puts Koloft's gh first on a session's PATH, and both reach Koloft through this launch's git request dir", () => {
    expect(ghWrapper).toBe(path.join(shimDir, 'gh'))
    expect(path.dirname(gitHelper)).toBe(shimDir)
    for (const f of [ghWrapper, gitHelper]) expect(fs.statSync(f).mode & 0o111).toBe(0o111)
    fs.mkdirSync(gitAuthDir, { recursive: true })
    const r = spawnSync(gitHelper, ['github.com/bob', 'erase'], {
      input: 'protocol=https\nhost=github.com\n\n'
    })
    expect(r.status).toBe(0)
    const drops = fs.readdirSync(gitAuthDir)
    expect(drops).toHaveLength(1)
    expect(JSON.parse(fs.readFileSync(path.join(gitAuthDir, drops[0]), 'utf8'))).toEqual({
      kind: 'rejected',
      account: 'github.com/bob',
      protocol: 'https',
      host: 'github.com'
    })
  })
})

describe('claude shim (Koloft browser endpoint)', () => {
  const endpointAt = (port: number): string => `ws://127.0.0.1:${port}/cdp/${'a'.repeat(32)}`

  it('exports the browser endpoint to the launched claude even with the account balancer off, re-reads the per-tab file on every launch so a changed port reaches an already-open tab, names the playwright-cli session after the tab so two tabs never share one cli daemon, sends its snapshots and screenshots to a folder of the tab under the temp folder instead of the workspace, and gives none of it to a utility shell', () => {
    const cdpDir = fs.mkdtempSync(path.join(base, 'cdp-'))
    const cdpEnv = { KOLOFT_CDP_DIR: cdpDir, TMPDIR: '/tmp-of-the-mac/' }

    const beforeEndpoint = runShim([], cdpEnv)
    expect(beforeEndpoint.realEnv?.PLAYWRIGHT_CLI_SESSION).toBe('koloft-tab-shim')
    expect(beforeEndpoint.realEnv?.PLAYWRIGHT_MCP_OUTPUT_DIR).toBe(
      '/tmp-of-the-mac/koloft-playwright/tab-shim'
    )

    fs.writeFileSync(path.join(cdpDir, 'tab-shim'), endpointAt(1111))
    const first = runShim([], cdpEnv)
    expect(first.realEnv?.KOLOFT_BROWSER_CDP).toBe(endpointAt(1111))
    expect(first.realEnv?.PLAYWRIGHT_MCP_CDP_ENDPOINT).toBe(endpointAt(1111))
    expect(first.realEnv?.PLAYWRIGHT_CLI_SESSION).toBe('koloft-tab-shim')
    expect(first.realEnv?.PLAYWRIGHT_MCP_ALLOW_UNRESTRICTED_FILE_ACCESS).toBe('1')

    fs.writeFileSync(path.join(cdpDir, 'tab-shim'), endpointAt(2222))
    const afterPortChange = runShim([], cdpEnv)
    expect(afterPortChange.realEnv?.KOLOFT_BROWSER_CDP).toBe(endpointAt(2222))
    expect(afterPortChange.realEnv?.PLAYWRIGHT_MCP_CDP_ENDPOINT).toBe(endpointAt(2222))

    const utilityShell = runShim(['--version'], { ...cdpEnv, KOLOFT_UTIL: '1' })
    expect(utilityShell.realArgs).toEqual(['--version'])
    expect(utilityShell.realEnv?.KOLOFT_BROWSER_CDP).toBeUndefined()
    expect(utilityShell.realEnv?.PLAYWRIGHT_MCP_CDP_ENDPOINT).toBeUndefined()
    expect(utilityShell.realEnv?.PLAYWRIGHT_CLI_SESSION).toBeUndefined()
    expect(utilityShell.realEnv?.PLAYWRIGHT_MCP_ALLOW_UNRESTRICTED_FILE_ACCESS).toBeUndefined()
    expect(utilityShell.realEnv?.PLAYWRIGHT_MCP_OUTPUT_DIR).toBeUndefined()
  })

  it('removes a retired muse guard left in the shim folder from an earlier Koloft', () => {
    const retired = path.join(shimDir, 'muse')
    fs.writeFileSync(retired, '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    setupShim(gitAuthDir, '/nonexistent-butler-folder', everyAgentsShimScripts())
    expect(fs.existsSync(retired)).toBe(false)
  })
})
