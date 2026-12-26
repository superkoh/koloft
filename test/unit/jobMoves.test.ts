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

import type { CreateTabOptions } from '@shared/types'
import { machineHookSettings } from '../../src/agents/claude/main/backend'
import { writeTabHookSettings } from '../../src/agents/claude/main/claudeHooks'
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

interface Check {
  matcher: string
  hooks: { type: string; command: string; onFailure?: string }[]
}
interface Settings {
  permissions: { allow: string[] }
  hooks: { PreToolUse: Check[] }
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
      hookSettings: (tabId, machineDir, allowKoloft) =>
        machineHookSettings(tabId, machineDir, false, allowKoloft)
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

describe.each([
  { place: 'on this Mac', cwd: () => world.repo },
  { place: 'over SSH', cwd: () => ON_THE_MACHINE }
])('Claude Code $place', ({ cwd }) => {
  // CC§9 CC§15
  it('a scheduled job that may edit files without asking is handed leave to run mv and one check that stops the command when the check fails, and nothing else a tab opened by hand is not', async () => {
    const byHand = await settingsHandedTo(cwd(), {})
    const job = await settingsHandedTo(cwd(), JOB_THAT_EDITS)
    expect(job).toEqual({
      ...byHand,
      permissions: { allow: [...byHand.permissions.allow, 'Bash(mv *)'] },
      hooks: {
        ...byHand.hooks,
        PreToolUse: [
          ...byHand.hooks.PreToolUse,
          {
            matcher: 'Bash',
            hooks: [{ type: 'command', command: expect.any(String), onFailure: 'block' }]
          }
        ]
      }
    })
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
})

describe('what a scheduled job that may edit files is told about a command', () => {
  const ASKED = 'asked about'
  const LEFT_TO_CLAUDE_CODE = "left to Claude Code's own rules"
  const STOPPED = 'stopped, as the check failed'

  let check: string
  let checkOverSsh: string
  beforeAll(async () => {
    world = makeWorld()
    try {
      const checkHandedTo = async (cwd: string): Promise<string> =>
        (await settingsHandedTo(cwd, JOB_THAT_EDITS)).hooks.PreToolUse.at(-1)!.hooks[0].command
      check = await checkHandedTo(world.repo)
      checkOverSsh = await checkHandedTo(ON_THE_MACHINE)
    } finally {
      await world.gone()
    }
  })

  function verdict(
    command: string,
    { description = 'Tidy up', permission_mode = 'acceptEdits', PATH = process.env.PATH } = {}
  ): string {
    const ran = spawnSync('/bin/sh', ['-c', check], {
      encoding: 'utf8',
      env: { PATH },
      input: JSON.stringify({
        session_id: 'fb0c5a3e-0000-4000-8000-000000000000',
        cwd: '/Users/me/proj',
        permission_mode,
        hook_event_name: 'PreToolUse',
        tool_name: 'Bash',
        tool_input: { command, description },
        tool_use_id: 'toolu_01'
      })
    })
    if (ran.status !== 0) return STOPPED
    if (ran.stdout === '') return LEFT_TO_CLAUDE_CODE
    return JSON.parse(ran.stdout).hookSpecificOutput.permissionDecision === 'ask'
      ? ASKED
      : ran.stdout
  }

  it('is the same over SSH as on this Mac', () => {
    expect(checkOverSsh).toBe(check)
  })

  it.each([
    ['a plain rename', 'mv a.txt b.txt'],
    ['a plain move by full path', 'mv /Users/me/proj/a.txt src/lib/'],
    ['names in quotes with a space', `mv "My File.txt" 'Your File.txt'`],
    ['names in Chinese letters', 'mv 文件.txt "新 文件.txt"'],
    ['a path outside the project, which Claude Code checks', 'mv a.txt ../out/a.txt'],
    ['a command with no mv', 'mkdir -p d && touch d/x; rm -f y | cat'],
    ['a longer word that starts or ends with mv', 'mvn package && ls mv_old rmv'],
    ['a file whose name starts with mv', 'cat src/mvp.ts > out.txt'],
    ['git mv', 'git mv a b'],
    ['a commit message with mv in it', 'git add . && git commit -m "mv helper"'],
    ['a grep for mv', 'ls | grep mv'],
    ['an rg for mv on a second line', 'ls\nrg mv src'],
    ['a text with mv in it', 'echo "use mv here" > notes.txt'],
    ['a commit message with mv after ( )', 'git commit -m "fix(jobs): mv helper"'],
    ['a text with mv after a >', 'echo "a -> mv b" > n.txt'],
    ['a text with mv after a ; and on a new line', "echo 'one; mv two\nmv three'"]
  ])('%s is not asked about by Koloft: %s', (_, command) => {
    expect(verdict(command)).toBe(LEFT_TO_CLAUDE_CODE)
  })

  it('a command with no mv is not asked about when its description tells of one', () => {
    const description = 'Runs "mv a b" && mv c d'
    expect(verdict('touch x', { description })).toBe(LEFT_TO_CLAUDE_CODE)
  })

  it.each([
    ['joined with &&', 'mv deep d2 && touch d2/l/x'],
    ['joined with && and no spaces', 'mv a b&&ls'],
    ['joined with ;', 'mv a b;ls'],
    ['joined after ;', 'ls;mv a b'],
    ['joined with |', 'mv a b|cat'],
    ['sent to the background', 'mv a b&'],
    ['joined with a line break', 'mv deep d2\ntouch d2/l/x'],
    ['on a second line', 'ls\nmv a b'],
    ['with a redirect', 'mv a b>log'],
    ['with a flag', 'mv -f a b'],
    ['with a flag in single quotes', "mv '-t' a"],
    ['with a flag in double quotes', 'mv a "-f"'],
    ['with a flag last', 'mv a -f'],
    ['with more than two names', 'mv deep t/deep/l/secret t/'],
    ['with a variable', 'mv $A b'],
    ['with a command as a name', 'mv a `pwd`'],
    ['with a variable in a quoted name', 'mv a "$B"'],
    ['with a command in a quoted name', 'mv a "`pwd`"'],
    ['with a * wildcard', 'mv deep/* t/'],
    ['with a ? wildcard', 'mv a? t/'],
    ['with a [ ] wildcard', 'mv [ab] t/'],
    ['with braces', 'mv {deep,deep/l/secret} t/'],
    ['with a tab for a space', 'mv\ta b'],
    ['written with quotes inside', "m''v deep d2"],
    ['written with a backslash', '\\mv deep d2'],
    ['written in quotes', '"mv" deep d2'],
    ['behind timeout', 'timeout 5 mv deep d2'],
    ['in a subshell', '(mv deep d2)'],
    ['in a $( ) of an echo', 'echo $(mv deep d2)'],
    ['in backticks of an echo', 'echo `mv deep d2`'],
    ['in a <( ) of a grep', 'grep x <(mv deep d2)'],
    ['after a git command', 'git status; mv a b'],
    ['on the line after the word git', 'ls git\nmv a b'],
    ['fed by a grep', 'grep -l x * | xargs mv'],
    ['after the word git in one command', 'find git -exec mv a b +'],
    ['after a quoted name with ;git in it', "2>'x;git y' mv deep 'd2' && touch d2/l/x"],
    ['between two comments with a quote each', "git status # '\nmv deep d2 && touch d2/l/x # '"],
    ['after a text with one quote of the other kind', `echo "it's"\nmv a b # '`],
    ['handed to another shell', `sh -c 'mv deep d2'`]
  ])('mv %s is asked about: %s', (_, command) => {
    expect(verdict(command)).toBe(ASKED)
  })

  it('a joined mv is asked about when its description looks like one plain mv', () => {
    const description = '"command":"mv a b"'
    expect(verdict('mv deep d2 && touch d2/l/x', { description })).toBe(ASKED)
  })

  it.each(['default', 'plan'])(
    'once the owner has put the tab in %s mode, one plain mv is asked about again and a command with no mv is still not',
    (permission_mode) => {
      expect(verdict('mv a.txt b.txt', { permission_mode })).toBe(ASKED)
      expect(verdict('touch x', { permission_mode })).toBe(LEFT_TO_CLAUDE_CODE)
    }
  )

  const TOOLS = ['cat', 'sed', 'grep']
  it.each(TOOLS)(
    'a joined mv does not get through when the check cannot run because %s is missing',
    (missing) => {
      const PATH = path.join(world.home, 'too-few-tools')
      fs.mkdirSync(PATH)
      for (const tool of TOOLS) {
        const real = ['/bin', '/usr/bin'].map((dir) => path.join(dir, tool)).find(fs.existsSync)!
        if (tool !== missing) fs.symlinkSync(real, path.join(PATH, tool))
      }
      expect([ASKED, STOPPED]).toContain(verdict('mv deep d2 && touch d2/l/x', { PATH }))
    }
  )
})
