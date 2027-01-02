import { describe, it, expect, afterAll, vi } from 'vitest'
import crypto from 'crypto'
import fs from 'fs'
import http from 'http'
import type { AddressInfo } from 'net'
import os from 'os'
import path from 'path'
import { spawn, spawnSync, type ChildProcess } from 'child_process'

import {
  accountEnv,
  claudeCodeGuessesWindowOf
} from '../../src/agents/claude/main/claudeAccountEnv'
import {
  buildMachinePackage,
  killSessionCmd,
  launchLine,
  LEFT_TO_ANOTHER_TAB,
  LEFT_WITH_NO_ENDING_ON_THE_MACHINE_EXIT,
  renameSessionCmd,
  sessionStartedUnderCmd,
  skillsFromMachineLine,
  tabScript,
  utilShellLine,
  writeTabPassFile,
  writeTabPackage,
  type TabSpec
} from '../../src/main/remote/launch'
import { machineHookSettings } from '../../src/agents/claude/main/backend'
import { answerOf } from '../../src/main/remote/ssh'
import { claudeTabProgram, type ClaudeTab } from '../../src/agents/claude/main/claudeLaunch'
import { TMUX_CONF, heartbeatCmd } from '../../src/main/remote/install'
import {
  bothSidesHoldThemes,
  THE_PERSONS_FOLDER_IS,
  THEMES_STAY_AS_THEY_ARE_WHEN,
  themesFoldersIn,
  themesMadeInATab,
  themesNow
} from './helpers/agyThemes'
import { everyAgentWithItsOwnToolsAndMachinePackage } from './helpers/agentShims'
import {
  claudeOfAVersion,
  theUpdateMarkIsCaughtBetweenEmptiedAndWritten,
  UPDATE_CALL,
  type ClaudeOfAVersion,
  type WhatItsUpdateDoes
} from './helpers/claudeOfAVersion'
import {
  aPerlThatCannotRun,
  perlIsOn,
  perlRunsOn,
  systemToolsWithoutPerl
} from './helpers/perlOnPath'
import { A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN } from './helpers/busyMachine'
import { NODE_ENDS_WITH_THIS_TEST } from './helpers/endsWithThisTest'
import { skillTurnThatCallsATool } from './helpers/skillTurn'
import { toldByTheStartHooks, type StartSource } from './helpers/toldAtStart'
import { MACHINE_CLAUDE } from '../../src/agents/claude/main/advisorOnFable'
import { utilTerminalGuard } from '../../src/main/utilTerminalGuard'
import { CLAUDE_UTIL_TERMINAL_REFUSAL } from '../../src/agents/claude/main/claudeShim'
import { textOfNoticeLines } from '../../src/main/hookFiles'
import { passOf } from '../../src/main/tabPass'
import { STATUS_RELAY_FILE, STATUS_RELAY_PY } from '../../src/main/remote/statusRelay'
import { BROWSER_RELAY_FILE, BROWSER_RELAY_JS } from '../../src/main/remote/browserRelay'
import { FILE_THAT_TELLS_THE_FIRST_IDLE_ENV } from '../../src/main/remote/paths'
import { addressFilesCmd } from '../../src/main/remote/browserTunnel'
import {
  MACHINE_PLAYWRIGHT_CLI,
  PLAYWRIGHT_CLI_JS_UNDER_ITS_FOLDER,
  PLAYWRIGHT_CLI_UNDER_KOLOFT_HOME
} from '../../src/main/remote/playwrightCli'
import {
  LAUNCHED_WITH_SUFFIX,
  STANDING_SUFFIX,
  standingFiles
} from '../../src/main/standingInstructions'
import {
  AGY_KEY_FROM_KOLOFT,
  AGY_SIGN_IN_FROM_KOLOFT,
  agyTab
} from '../../src/agents/agy/main/agyTab'

const PLAINEST_SHELL_THE_LINE_MUST_SURVIVE = fs.existsSync('/bin/dash') ? '/bin/dash' : '/bin/sh'
const PYTHON_WITH_PTY = spawnSync('python3', ['-c', 'import pty, termios']).status === 0
const TASKPOLICY = '/usr/sbin/taskpolicy'
const TASKPOLICY_HERE = fs.existsSync(TASKPOLICY)
const PRIO_DARWIN_ROLE = 6
const PRINT_ROLE_EVEN_WHERE_ALL_PRIORITIES_ARE_LOWERED = `/usr/bin/perl -e "print getpriority(${PRIO_DARWIN_ROLE}, shift), qq(\\n)" $$`
const tmpRoots: string[] = []
const mkroot = (tag: string): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `koloft-${tag}-`))
  tmpRoots.push(d)
  return d
}
afterAll(() => {
  for (const d of tmpRoots) fs.rmSync(d, { recursive: true, force: true })
})

interface Remote {
  dir: string
  machineHome: string
  fail(call: number, code: number): void
  greet(text: string): void
  argv(call: number): string[]
  calls(): number
  bin: string
}

const FISH_LOGIN_SHELL = `#!/bin/sh
dry=""
[ "$1" = -n ] && { dry=1; shift; }
bare=$(printf '%s' "$2" | sed "s/'[^']*'//g")
case "$bare" in *'export '*|*'{ '*|*'; }'*|*'$$'*) echo "fish: not fish syntax: $2" >&2; exit 2;; esac
[ -n "$dry" ] && exit 0
exec sh -c "$2"
`

function writeFishLoginShell(bin: string): string {
  const fish = path.join(bin, 'fish')
  fs.writeFileSync(fish, FISH_LOGIN_SHELL, { mode: 0o755 })
  return fish
}

function remote(): Remote {
  const dir = mkroot('ssh')
  fs.mkdirSync(path.join(dir, 'n'))
  fs.mkdirSync(path.join(dir, 'machine'))
  const bin = path.join(dir, 'bin')
  fs.mkdirSync(bin)
  writeFishLoginShell(bin)
  fs.writeFileSync(
    path.join(bin, 'ssh'),
    `#!/bin/sh
D=${JSON.stringify(dir)}
n=1
while ! mkdir "$D/n/$n" 2>/dev/null; do n=$((n+1)); done
last=""
for a in "$@"; do last="$a"; done
printf '%s\\n' "$@" > "$D/log.$n"
[ -f "$D/exit.$n" ] && exit "$(cat "$D/exit.$n")"
[ -f "$D/greeting" ] && cat "$D/greeting"
[ "$1" = -tt ] && exec "$D/bin/fish" -n -c "$last"
exec env HOME="$D/machine" "$D/bin/fish" -c "$last"
`,
    { mode: 0o755 }
  )
  return {
    dir,
    bin,
    machineHome: path.join(dir, 'machine'),
    fail: (call, code) => fs.writeFileSync(path.join(dir, `exit.${call}`), String(code)),
    greet: (text) => fs.writeFileSync(path.join(dir, 'greeting'), `${text}\n`),
    argv: (call) =>
      fs
        .readFileSync(path.join(dir, `log.${call}`), 'utf8')
        .trim()
        .split('\n'),
    calls: () => fs.readdirSync(path.join(dir, 'n')).length
  }
}

const SSH_LINK_BROKE_EXIT = 255
const COMMAND_NOT_FOUND_EXIT = 127

const callsReach = (r: Remote, n: number): Promise<void> =>
  vi.waitFor(() => expect(r.calls()).toBe(n), A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN)

const koloft = (r: Remote, ...rest: string[]): string =>
  path.join(r.machineHome, '.koloft', ...rest)

function typeLine(r: Remote, line: string): { status: number | null; stdout: string } {
  const script = path.join(mkroot('line'), 'line.sh')
  fs.writeFileSync(script, line + '\n')
  const res = spawnSync(PLAINEST_SHELL_THE_LINE_MUST_SURVIVE, [script], {
    encoding: 'utf8',
    env: { HOME: process.env.HOME, PATH: `${r.bin}:/usr/bin:/bin` },
    timeout: 60_000
  })
  return { status: res.status, stdout: res.stdout }
}

const RUN_IN_AN_INTERACTIVE_ZSH_ON_A_PTY = `import os, pty, sys
pid, fd = pty.fork()
if pid == 0:
    os.execv('/bin/zsh', ['/bin/zsh', '-f', '-i', '-c', sys.argv[1]])
while True:
    try:
        if not os.read(fd, 4096):
            break
    except OSError:
        break
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
`

function typeLineIntoAnInteractiveZsh(r: Remote, line: string): number | null {
  return spawnSync('python3', ['-c', RUN_IN_AN_INTERACTIVE_ZSH_ON_A_PTY, line], {
    env: { HOME: process.env.HOME, PATH: `${r.bin}:/usr/bin:/bin` },
    stdio: ['ignore', 'ignore', 'ignore'],
    timeout: 60_000
  }).status
}

function typeLineWithStdinOpen(
  r: Remote,
  line: string
): { out: () => string; done: Promise<number | null> } {
  const script = path.join(mkroot('line'), 'line.sh')
  fs.writeFileSync(script, line + '\n')
  const c = spawn(PLAINEST_SHELL_THE_LINE_MUST_SURVIVE, [script], {
    env: { HOME: process.env.HOME, PATH: `${r.bin}:/usr/bin:/bin`, TERM: 'xterm' },
    stdio: ['pipe', 'pipe', 'pipe']
  })
  let out = ''
  c.stdout.on('data', (d) => (out += String(d)))
  const done = new Promise<number | null>((resolve) => c.on('close', resolve))
  return { out: () => out, done }
}

const spec = ({
  settings = { hooks: {} },
  claudeArgs = ['--session-id', 'sess1'],
  accountLine = 'koloft: bravo',
  onAGateway,
  agentPlugin,
  docsPlugin = true,
  trustFolder,
  pictureFolder,
  workbenchBrowser,
  program,
  ...over
}: Partial<TabSpec & ClaudeTab & { firstPrompt: string }> = {}): TabSpec => {
  const tab = {
    tabId: 'T',
    tmuxName: 'k-sess1',
    machineName: 'm-0000000000000000',
    cwd: '/tmp',
    updateSwitches: {},
    ...over
  }
  return {
    ...tab,
    program:
      program ??
      claudeTabProgram(tab, {
        settings,
        accountLine,
        onAGateway,
        claudeArgs,
        agentPlugin,
        docsPlugin,
        trustFolder,
        pictureFolder,
        workbenchBrowser
      })
  }
}

function stage(r: Remote, files: Record<string, string | Buffer>, s: TabSpec) {
  const pkg = buildMachinePackage(path.join(r.dir, 'pkg'), files)
  const tabDir = path.join(r.dir, 'tabs', s.tabId)
  writeTabPackage(tabDir, { ...s, machineName: pkg.name })
  return {
    pkg,
    tabDir,
    line: (mode: 'start' | 'attach' = 'start') =>
      launchLine({
        host: 'dev.box',
        sshOptions: ['-o', 'ControlPath=/tmp/koloft-1/%C'],
        machine: pkg,
        tabDir,
        tabId: s.tabId,
        mode
      })
  }
}

describe('U-LINE-*: the launch line', () => {
  it('once the machine package is on the machine, a tab takes one ssh to push its package, one to run and one in the background once it has ended; before that the machine package goes first and the tab package after it, every ssh before the run reading a pipe and never the terminal keystrokes', async () => {
    const r = remote()
    const st = stage(r, { 'run.sh': 'echo hi\n', 'theme.json': '{}' }, spec())
    const first = typeLine(r, st.line())

    expect(first.status).toBe(0)
    await callsReach(r, 5)
    expect(r.argv(2).at(-1)).toContain(st.pkg.name)
    expect(fs.readFileSync(koloft(r, st.pkg.name, 'run.sh'), 'utf8')).toBe('echo hi\n')
    expect(r.argv(3).at(-1)).toContain('tar xmf - -C "$HOME/.koloft/tabs"')
    expect(fs.readFileSync(koloft(r, 'tabs', 'T.sh'), 'utf8')).toContain('new-session')
    expect(r.argv(4)).toContain('-tt')
    expect(r.argv(4).at(-1)).toContain(`T.sh" start`)
    expect(first.stdout).not.toContain('koloft-tab-in')
    const credentialTabPackageLeftOnThisDisk = fs.existsSync(st.tabDir)
    expect(credentialTabPackageLeftOnThisDisk).toBe(false)
    expect(
      st.line().match(/\| ssh /g)?.length,
      'every ssh before the tab script takes a tar on its input'
    ).toBe(3)

    const st2 = stage(r, { 'run.sh': 'echo hi\n', 'theme.json': '{}' }, spec({ tabId: 'T2' }))
    const again = typeLine(r, st2.line())
    expect(again.status).toBe(0)
    await callsReach(r, 8)
    expect(r.argv(6).at(-1)).toContain('tar xmf - -C "$HOME/.koloft/tabs"')
    expect(fs.existsSync(koloft(r, 'tabs', 'T2.sh'))).toBe(true)
    expect(r.argv(7)).toContain('-tt')
  })

  it('on a machine whose login shell prints a greeting, the tab still starts and the machine package goes over only once', async () => {
    const r = remote()
    r.greet('Welcome to the box')
    const st = stage(r, { 'run.sh': 'x' }, spec())
    expect(typeLine(r, st.line()).status).toBe(0)
    await callsReach(r, 5)
    const st2 = stage(r, { 'run.sh': 'x' }, spec({ tabId: 'T2' }))
    expect(typeLine(r, st2.line()).status).toBe(0)
    await callsReach(r, 8)
  })

  // PLATFORM§3
  it('pushes no macOS AppleDouble twins along with the packages, and no extended-attribute headers that GNU tar on the machine would warn about for each file', () => {
    const r = remote()
    const pushed = path.join(r.dir, 'pushed')
    fs.mkdirSync(pushed)
    fs.writeFileSync(
      path.join(r.bin, 'tar'),
      `#!/bin/sh\ncase "$1" in x*) tee "${pushed}/$$" | /usr/bin/tar "$@";; *) exec /usr/bin/tar "$@";; esac\n`,
      { mode: 0o755 }
    )
    const st = stage(r, { 'run.sh': 'echo hi\n' }, spec())
    for (const f of [path.join(st.pkg.dir, 'run.sh'), path.join(st.tabDir, 'T.json')]) {
      expect(spawnSync('/usr/bin/xattr', ['-w', 'com.apple.metadata:x', 'y', f]).status).toBe(0)
    }
    const line = st.line()
    expect(line.match(/COPYFILE_DISABLE=1 tar cz?f -/g)?.length).toBe(
      line.match(/tar cz?f -/g)?.length
    )

    expect(typeLine(r, line).status).toBe(0)
    expect(fs.readdirSync(koloft(r, st.pkg.name)).filter((n) => n.startsWith('._'))).toEqual([])
    expect(fs.readdirSync(koloft(r, 'tabs')).filter((n) => n.startsWith('._'))).toEqual([])
    const streams = fs
      .readdirSync(pushed)
      .map(
        (f) =>
          spawnSync('/usr/bin/gzip', ['-dcf'], { input: fs.readFileSync(path.join(pushed, f)) })
            .stdout
      )
    expect(streams.map((s) => ['run.sh', 'T.json'].filter((n) => s.includes(n))).sort()).toEqual([
      ['T.json'],
      ['run.sh']
    ])
    for (const s of streams) expect(s.includes('LIBARCHIVE.xattr')).toBe(false)
  })

  it('stops when a push fails — never a bare login shell dressed up as Claude, and never leaving the tab package with its credentials on a machine whose package did not arrive', () => {
    for (const failing of [2, 3]) {
      const r = remote()
      const st = stage(r, { 'run.sh': 'x' }, spec({ env: { CLAUDE_CODE_OAUTH_TOKEN: 'tok' } }))
      r.fail(failing, 1)
      const res = typeLine(r, st.line())
      expect(res.status).toBe(4)
      expect(res.stdout).toContain('[Koloft]')
      expect(r.calls()).toBe(failing)
      expect(fs.existsSync(st.tabDir)).toBe(false)
      expect(fs.existsSync(koloft(r, 'tabs', 'T.env'))).toBe(false)
    }
  })

  it("reconnects only on ssh’s own link-broke code, turning the agent's mouse, focus-report and paste modes off before the notice, so a click while it waits types nothing into the next attach, and reconnecting attaches", async () => {
    const r = remote()
    const st = stage(r, { 'run.sh': 'x' }, spec())
    r.fail(4, SSH_LINK_BROKE_EXIT)
    const res = typeLine(r, st.line())
    expect(res.status).toBe(0)
    await callsReach(r, 6)
    expect(r.argv(5).at(-1)).toContain(`T.sh" attach`)
    expect(res.stdout).toContain('\u001b[?1000l')
    expect(res.stdout).toContain('\u001b[?1004l')
    expect(res.stdout).toContain('\u001b[?2004l')
    expect(res.stdout.indexOf('\u001b[?1000l')).toBeLessThan(
      res.stdout.indexOf('connection lost, reconnecting')
    )
  }, 20_000)

  it('a Claude that exits on its own ends the line with Claude’s code and says that code; one another Koloft took over, which left no ending there, says no code', async () => {
    for (const [code, said] of [
      [7, true],
      [LEFT_WITH_NO_ENDING_ON_THE_MACHINE_EXIT, false]
    ] as const) {
      const r = remote()
      const st = stage(r, { 'run.sh': 'x' }, spec())
      r.fail(4, code)
      const res = typeLine(r, st.line())
      expect(res.status).toBe(code)
      expect(res.stdout.includes(`stopped with exit code ${code}`)).toBe(said)
      await callsReach(r, 5)
    }
  })

  // PLATFORM§77
  it.skipIf(!PYTHON_WITH_PTY || !fs.existsSync('/bin/zsh'))(
    'typed into an interactive zsh, as a tab’s shell is, the line still ends that shell with the session’s code while it clears the code from the machine in the background',
    async () => {
      const r = remote()
      const st = stage(r, { 'run.sh': 'x' }, spec())
      r.fail(4, 7)
      expect(typeLineIntoAnInteractiveZsh(r, st.line())).toBe(7)
      await callsReach(r, 5)
    },
    30_000
  )

  it.each([
    {
      ended: 'its own session',
      left: ['T.exit', 'T.screen', 'T.started-by', 'OLD.exit', 'OLD.screen'],
      gone: ['T.exit', 'T.screen']
    },
    {
      ended: 'the session of the tab it followed',
      left: ['T.started-by', 'OLD.exit', 'OLD.screen'],
      gone: ['OLD.exit', 'OLD.screen']
    },
    { ended: 'nothing, as another client took the session over', left: ['T.started-by'], gone: [] }
  ])(
    'once the line has its code, having read the ending of $ended, it removes from the machine that code and last screen alone, in the background',
    async ({ left, gone }) => {
      const r = remote()
      const st = stage(r, { 'run.sh': 'x' }, spec())
      const tabs = koloft(r, 'tabs')
      fs.mkdirSync(tabs, { recursive: true })
      for (const n of left) fs.writeFileSync(path.join(tabs, n), n === 'T.started-by' ? 'OLD' : 'x')
      r.fail(4, 3)
      expect(typeLine(r, st.line()).status).toBe(3)
      await callsReach(r, 5)
      await vi.waitFor(
        () => expect(left.filter((n) => !fs.existsSync(path.join(tabs, n)))).toEqual(gone),
        A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
      )
      expect(fs.existsSync(path.join(tabs, 'T.sh'))).toBe(true)
    }
  )

  it('a session that failed to start or ended with an error says its exit code and ends at once, waiting for no key, since Koloft keeps the tab and its screen', async () => {
    const r = remote()
    const st = stage(r, { 'run.sh': 'x' }, spec())
    r.fail(4, 7)
    const live = typeLineWithStdinOpen(r, st.line())
    expect(await live.done).toBe(7)
    expect(live.out()).toContain('stopped with exit code 7')
  }, 30_000)

  it('an account name full of quotes, with a warning on a second line, reaches the screen unharmed', () => {
    const accountLine = `koloft: it's "me" \`x\` $HOME %s\\n\nkoloft: warning`
    const res = box(spec({ accountLine })).run()
    expect(res.status).toBe(0)
    expect(res.stdout).toContain(accountLine + '\n')
  })

  it('two tabs pushing the same package at once leave one whole copy and no scraps', async () => {
    const r = remote()
    const big = crypto.randomBytes(3 * 1024 * 1024)
    const files = { 'run.sh': 'x', 'ccstatusline.js': big }
    const a = stage(r, files, spec({ tabId: 'A' }))
    const b = stage(r, files, spec({ tabId: 'B' }))
    expect(a.pkg.name).toBe(b.pkg.name)

    const both = [a, b].map((st) => {
      const script = path.join(mkroot('line'), 'line.sh')
      fs.writeFileSync(script, st.line() + '\n')
      return new Promise<number | null>((resolve) => {
        const c = spawn(PLAINEST_SHELL_THE_LINE_MUST_SURVIVE, [script], {
          env: { HOME: process.env.HOME, PATH: `${r.bin}:/usr/bin:/bin` },
          stdio: 'ignore'
        })
        c.on('close', (code) => resolve(code))
      })
    })
    expect(await Promise.all(both)).toEqual([0, 0])

    const entries = fs.readdirSync(koloft(r)).sort()
    expect(entries.filter((e) => e.startsWith('m.tmp'))).toEqual([])
    expect(entries.filter((e) => e.startsWith('m-'))).toEqual([a.pkg.name])
    expect(fs.readFileSync(koloft(r, a.pkg.name, 'ccstatusline.js')).equals(big)).toBe(true)
  }, 60_000)
})

describe('the Workbench shell of a remote session', () => {
  const shellLine = (r: Remote): string => {
    const tabDir = path.join(r.dir, 'tab-W')
    writeTabPassFile(tabDir, 'W')
    return utilShellLine({
      host: 'dev.box',
      sshOptions: ['-o', 'ControlPath=/tmp/koloft-1/%C'],
      machine: buildMachinePackage(path.join(r.dir, 'pkg'), {
        'util.sh':
          'echo "shell up in $1 for $2, owned by $KOLOFT_HOLD_TAB"\nexit "$(cat "$HOME/shell-exit" 2>/dev/null || echo 0)"\n'
      }),
      tabId: 'W',
      dir: "/srv/it's here",
      tabDir
    })
  }

  it('opens with two ssh calls, one taking its pass over and one for the shell, once the machine package is there, even where the login shell prints a greeting; on a machine without it, the package goes over once and the shell opens after', () => {
    const r = remote()
    r.greet('Welcome to the box')
    const first = typeLine(r, shellLine(r))
    expect(first.status).toBe(0)
    expect(first.stdout).toContain("shell up in /srv/it's here for W")
    expect(r.calls()).toBe(4)

    const again = typeLine(r, shellLine(r))
    expect(again.status).toBe(0)
    expect(again.stdout).toContain("shell up in /srv/it's here for W")
    expect(r.calls()).toBe(6)
  })

  it('sending a tab removes a pass file a failed launch left on the machine a while ago, and keeps one just sent', () => {
    const r = remote()
    typeLine(r, shellLine(r))
    const tabs = path.join(r.machineHome, '.koloft', 'tabs')
    const left = path.join(tabs, 'failed.pass')
    const fresh = path.join(tabs, 'starting.pass')
    fs.writeFileSync(left, 'KOLOFT_TAB_PASS=x\n')
    fs.writeFileSync(fresh, 'KOLOFT_TAB_PASS=y\n')
    const aWhileAgo = new Date(Date.now() - 5 * 60_000)
    fs.utimesSync(left, aWhileAgo, aWhileAgo)
    typeLine(r, shellLine(r))
    expect(fs.existsSync(left)).toBe(false)
    expect(fs.existsSync(fresh)).toBe(true)
  })

  it('sending a tab removes the account files an older Koloft left on the machine over an hour ago, but not one a tab script of that tab still running there may read, nor one just sent', async () => {
    const r = remote()
    typeLine(r, shellLine(r))
    const tabs = path.join(r.machineHome, '.koloft', 'tabs')
    const left = (name: string, minutesAgo: number): string => {
      const file = path.join(tabs, name)
      fs.writeFileSync(file, 'ANTHROPIC_API_KEY=old\n')
      const then = new Date(Date.now() - minutesAgo * 60_000)
      fs.utimesSync(file, then, then)
      return file
    }
    const gone = [left('pty-a-1.env', 120), left('pty-a-2.auth.json', 120)]
    const kept = [left('pty-a-3.env', 120), left('pty-a-4.env', 5)]
    const runs = path.join(r.dir, 'pty-a-3-runs')
    fs.writeFileSync(path.join(tabs, 'pty-a-3.sh'), `: > ${JSON.stringify(runs)}\nsleep 30\n`)
    const stillRunning = spawn('/bin/sh', [path.join(tabs, 'pty-a-3.sh')], {
      detached: true,
      stdio: 'ignore'
    })
    try {
      await vi.waitFor(
        () => expect(fs.existsSync(runs)).toBe(true),
        A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
      )
      expect(typeLine(r, shellLine(r)).status).toBe(0)
    } finally {
      process.kill(-stillRunning.pid!)
    }
    expect(gone.filter((f) => fs.existsSync(f))).toEqual([])
    expect(kept.filter((f) => fs.existsSync(f))).toEqual(kept)
  })

  const SETTINGS_FILES_OF_A_CLAUDE_TAB = [
    '.json',
    '.interrupt.json',
    '.copy.json',
    '.copy.interrupt.json'
  ]

  const putOnTheMachinesPath = (r: Remote, programs: Record<string, string>): void => {
    const machineBin = path.join(r.machineHome, '.local', 'bin')
    fs.mkdirSync(machineBin, { recursive: true })
    for (const [name, text] of Object.entries(programs))
      fs.writeFileSync(path.join(machineBin, name), text, { mode: 0o755 })
  }

  const noteConfigFolders = (r: Remote, ...inHome: string[]): void =>
    fs.writeFileSync(
      koloft(r, 'claude-config-folders'),
      inHome.map((folder) => `${path.join(r.machineHome, folder)}\n`).join('')
    )

  const PS_LISTS_A_NAME_THAT_IS_NOT_UTF8_FIRST = `#!/bin/sh\nprintf 'caf\\351\\n'\n/bin/ps "$@"`

  it("sending a tab removes every file a remote tab that ended a week ago left on the machine, Claude Code's settings files, the owner's words and every other file of it in the hook folder too, and the settings and hook files of such a tab whose script an older Koloft already removed, but keeps a hook-folder file no tab is named by, every file of a tab a running process names, even one listed after a process whose name is not UTF-8, of a tab taken back from one still running, and of a tab whose newest file is less than a week old", async () => {
    const r = remote()
    typeLine(r, shellLine(r))
    putOnTheMachinesPath(r, { ps: `${PS_LISTS_A_NAME_THAT_IS_NOT_UTF8_FIRST}\n` })
    fs.mkdirSync(path.join(r.machineHome, '.claude'))
    noteConfigFolders(r, '.claude')
    const tabs = path.join(r.machineHome, '.koloft', 'tabs')
    const hooks = path.join(r.machineHome, '.koloft', 'hook-sessions')
    fs.mkdirSync(hooks, { recursive: true })
    const aWeekAndADayAgo = new Date(Date.now() - 8 * 24 * 60 * 60_000)
    const aDayAgo = new Date(Date.now() - 24 * 60 * 60_000)
    const noOtherProcessNamesIt = `pty-${crypto.randomBytes(4).toString('hex')}`
    const tab = (n: number): string => `${noOtherProcessNamesIt}-${n}`
    const leave = (dir: string, name: string, when = aWeekAndADayAgo): string => {
      const file = path.join(dir, name)
      fs.writeFileSync(file, name.endsWith('.started-by') ? tab(9) : 'x')
      fs.utimesSync(file, when, when)
      return file
    }
    const everyFileOf = (id: string): string[] => [
      ...[
        '.sh',
        '.exit',
        '.screen',
        '.started-by',
        '.tmux',
        '.owner.md',
        '.prompt.md',
        '.prompt.4242.md',
        '.start.4242.json',
        '.settings.json',
        '.hooks.json',
        '.onboarding.json',
        '.own-copy',
        ...SETTINGS_FILES_OF_A_CLAUDE_TAB
      ].map((suffix) => leave(tabs, `${id}${suffix}`)),
      ...[
        '.json',
        '.said',
        '.said.task-first',
        '.said.said-to-the-starter',
        '.status.jsonl',
        '.notice',
        '.notice.turn',
        '.discord-said',
        '.discord-ids',
        '.answerable',
        '.conductor',
        '.typed',
        '.shell-wrote.jsonl',
        '.agy.jsonl',
        LAUNCHED_WITH_SUFFIX,
        STANDING_SUFFIX
      ].map((suffix) => leave(hooks, `${id}${suffix}`))
    ]
    const ended = everyFileOf(tab(1))
    const running = everyFileOf(tab(2))
    const takenBackFromRunning = everyFileOf(tab(3))
    const takenBackBy = path.join(tabs, `${tab(3)}.started-by`)
    fs.writeFileSync(takenBackBy, tab(2))
    fs.utimesSync(takenBackBy, aWeekAndADayAgo, aWeekAndADayAgo)
    const endedWhileItsLinkWasDown = [
      ...everyFileOf(tab(4)),
      leave(tabs, `${tab(4)}.exit`, aDayAgo)
    ]
    const inABackgroundSession = everyFileOf(tab(5))
    const startedTheTmuxServer = everyFileOf(tab(6))
    const settingsAndHookFilesOnlyOf = (id: string): string[] => {
      const settings = SETTINGS_FILES_OF_A_CLAUDE_TAB.map((s) => path.join(tabs, `${id}${s}`))
      const stays = (f: string): boolean => path.dirname(f) === hooks || settings.includes(f)
      const files = everyFileOf(id)
      files.filter((f) => !stays(f)).forEach((f) => fs.rmSync(f))
      return files.filter(stays)
    }
    const sweptByAnOlderKoloft = settingsAndHookFilesOnlyOf(tab(7))
    const sweptByAnOlderKoloftButUsedADayAgo = [
      ...settingsAndHookFilesOnlyOf(tab(8)),
      leave(hooks, `${tab(8)}.status.jsonl`, aDayAgo)
    ]
    const sweptByAnOlderKoloftButInABackgroundSession = settingsAndHookFilesOnlyOf(tab(10))
    const notNamedByATab = [leave(hooks, 'req-1234.json')]

    const started = path.join(r.dir, 'running-started')
    const stillRunning = spawn(
      '/bin/sh',
      [
        '-c',
        `: > ${JSON.stringify(started)}; sleep 30; :`,
        path.join(tabs, `${tab(2)}.sh`),
        `--settings=${path.join(tabs, `${tab(5)}.json`)}`,
        `--settings=${path.join(tabs, `${tab(10)}.interrupt.json`)}`
      ],
      { detached: true, stdio: 'ignore' }
    )
    const serverUp = path.join(r.dir, 'tmux-server-started')
    const tmuxServer = spawn(
      '/bin/sh',
      [
        '-c',
        `: > ${JSON.stringify(serverUp)}; sleep 30; :`,
        'new-session',
        `sh ${path.join(tabs, `${tab(6)}.sh`)} run`
      ],
      { argv0: 'tmux', detached: true, stdio: 'ignore' }
    )
    try {
      await vi.waitFor(
        () => expect(fs.existsSync(started) && fs.existsSync(serverUp)).toBe(true),
        A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
      )
      expect(typeLine(r, shellLine(r)).status).toBe(0)
    } finally {
      process.kill(-stillRunning.pid!)
      process.kill(-tmuxServer.pid!)
    }
    expect(
      [...ended, ...startedTheTmuxServer, ...sweptByAnOlderKoloft].filter((f) => fs.existsSync(f))
    ).toEqual([])
    const kept = [
      ...sweptByAnOlderKoloftButUsedADayAgo,
      ...sweptByAnOlderKoloftButInABackgroundSession,
      ...notNamedByATab,
      ...running,
      ...takenBackFromRunning,
      ...endedWhileItsLinkWasDown,
      ...inABackgroundSession
    ]
    expect(kept.filter((f) => !fs.existsSync(f))).toEqual([])
  })

  const PROGRAMS_THE_CLEAN_UP_CALLS = [
    'ps',
    'sed',
    'find',
    'cat',
    'rm',
    'awk',
    'timeout',
    'tr',
    'sort'
  ]
  const anotherTabIsSentBeforeAndAfterEachCall = (idStart: string, standIns: string): string =>
    `#!/bin/sh
sent() {
  for f in "tabs/${idStart}-$1-script.sh" "tabs/${idStart}-$1-settings.json" "hook-sessions/${idStart}-$1-shell.status.jsonl"; do
    : > "$HOME/.koloft/$f"
    echo "$f" >> "$HOME/sent"
  done
}
program=\${0##*/}
sent "$program-$$-before"
PATH=${JSON.stringify(standIns)}:/usr/bin:/bin "$program" "$@"
c=$?
sent "$program-$$-after"
exit $c
`

  it.each([
    { there: 'files of ended tabs', endedTabsLeftFiles: true, calls: PROGRAMS_THE_CLEAN_UP_CALLS },
    { there: 'no file of any tab', endedTabsLeftFiles: false, calls: ['ps', 'sed', 'find'] }
  ])(
    'sending a tab to a machine that holds $there removes what ended tabs left, and never the start script of another tab, the settings file of one whose script is still on its way, or the hook files of a shell tab, sent there at any moment of that clean-up',
    ({ endedTabsLeftFiles, calls }) => {
      const r = remote()
      typeLine(r, shellLine(r))
      fs.mkdirSync(koloft(r, 'hook-sessions'), { recursive: true })
      const noProcessNamesIt = `pty-${crypto.randomBytes(4).toString('hex')}`
      const aWeekAndADayAgo = new Date(Date.now() - 8 * 24 * 60 * 60_000)
      const leftByEndedTabs = !endedTabsLeftFiles
        ? []
        : [
            `tabs/${noProcessNamesIt}-0.sh`,
            `tabs/${noProcessNamesIt}-0.json`,
            `tabs/${noProcessNamesIt}-1.json`,
            `hook-sessions/${noProcessNamesIt}-0.status.jsonl`,
            `hook-sessions/${noProcessNamesIt}-1.status.jsonl`,
            `hook-sessions/${WEEK_OLD_OF_A_GONE_SESSION}`
          ]
      for (const f of leftByEndedTabs) {
        fs.writeFileSync(koloft(r, f), 'x')
        fs.utimesSync(koloft(r, f), aWeekAndADayAgo, aWeekAndADayAgo)
      }
      leaveJob(path.join(r.machineHome, '.claude'), 'job', 'no-tab-here.json')
      noteConfigFolders(r, '.claude')
      const standIns = path.join(r.dir, 'stand-ins')
      fs.mkdirSync(standIns)
      const underneath = {
        tmux: '#!/bin/sh\necho k-other\n',
        timeout: TIMEOUT_THAT_JUST_RUNS_IT
      }
      for (const [name, text] of Object.entries(underneath))
        fs.writeFileSync(path.join(standIns, name), text, { mode: 0o755 })
      const sends = anotherTabIsSentBeforeAndAfterEachCall(noProcessNamesIt, standIns)
      putOnTheMachinesPath(r, Object.fromEntries(calls.map((program) => [program, sends])))
      expect(typeLine(r, shellLine(r)).status).toBe(0)

      const sent = fs.readFileSync(path.join(r.machineHome, 'sent'), 'utf8').trim().split('\n')
      for (const program of calls)
        expect(sent.join('\n')).toContain(`${noProcessNamesIt}-${program}-`)
      expect(sent.filter((f) => !fs.existsSync(koloft(r, f)))).toEqual([])
      expect(leftByEndedTabs.filter((f) => fs.existsSync(koloft(r, f)))).toEqual([])
    }
  )

  const machineTmuxThatSays = (says: string, exit = 1): string =>
    `#!/bin/sh\nprintf '%s\\n' ${JSON.stringify(says)} >&2\nexit ${exit}\n`
  const TIMEOUT_THAT_JUST_RUNS_IT = '#!/bin/sh\nshift\nexec "$@"\n'
  const WEEK_OLD_OF_A_GONE_SESSION = 'k-gone.agy-log'
  const WEEK_OLD_OF_A_LIVE_SESSION = 'k-live.agy-log'
  const A_DAY_OLD = 'k-fresh.agy-log'
  const EVERY_HOOK_FILE = [WEEK_OLD_OF_A_GONE_SESSION, WEEK_OLD_OF_A_LIVE_SESSION, A_DAY_OLD]

  const psThatHidesKoloftTmuxServersOfOthers = (r: Remote): string =>
    `${PS_LISTS_A_NAME_THAT_IS_NOT_UTF8_FIRST} | LC_ALL=C awk '!/^[^ ]*tmux -L koloft / || index($0, "${r.dir}/")'\n`

  const startKoloftTmuxServer = async (r: Remote): Promise<ChildProcess> => {
    const serverUp = path.join(r.dir, 'koloft-tmux-up')
    const server = spawn('/bin/sh', ['-c', `: > ${JSON.stringify(serverUp)}; sleep 30; :`], {
      argv0: 'tmux -L koloft new-session',
      detached: true,
      stdio: 'ignore'
    })
    await vi.waitFor(
      () => expect(fs.existsSync(serverUp)).toBe(true),
      A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
    )
    return server
  }

  // PLATFORM§35
  it.each([
    {
      when: 'tmux cannot be found',
      tmux: machineTmuxThatSays('sh: tmux: not found', COMMAND_NOT_FOUND_EXIT),
      left: EVERY_HOOK_FILE
    },
    {
      when: 'tmux cannot say which sessions run',
      tmux: machineTmuxThatSays('protocol version mismatch (client 8, server 7)'),
      left: EVERY_HOOK_FILE
    },
    {
      when: 'tmux lists the sessions that run',
      tmux: `#!/bin/sh\nprintf 'k-other\\nk-live\\n'\n`,
      left: [WEEK_OLD_OF_A_LIVE_SESSION, A_DAY_OLD]
    },
    {
      when: "no server, though Koloft's runs",
      tmux: machineTmuxThatSays('no server running on /tmp/tmux-1000/koloft'),
      koloftTmuxServerRuns: true,
      left: EVERY_HOOK_FILE
    },
    {
      when: 'no server, and none runs',
      tmux: machineTmuxThatSays(
        'error connecting to /tmp/tmux-1000/koloft (No such file or directory)'
      ),
      left: [A_DAY_OLD]
    }
  ])(
    'sending a tab while $when, on a machine that lists a process whose name is not UTF-8 first, keeps, of the week-old hook-folder files named for a tmux session that is gone or still runs and a day-old one, only $left',
    async ({ tmux, koloftTmuxServerRuns, left }) => {
      const r = remote()
      fs.mkdirSync(koloft(r, 'tabs'), { recursive: true })
      const hooks = path.join(r.machineHome, '.koloft', 'hook-sessions')
      fs.mkdirSync(hooks, { recursive: true })
      for (const name of EVERY_HOOK_FILE) {
        const daysAgo = name === A_DAY_OLD ? 1 : 8
        const then = new Date(Date.now() - daysAgo * 24 * 60 * 60_000)
        fs.writeFileSync(path.join(hooks, name), 'x')
        fs.utimesSync(path.join(hooks, name), then, then)
      }
      putOnTheMachinesPath(r, {
        timeout: TIMEOUT_THAT_JUST_RUNS_IT,
        tmux,
        ps: psThatHidesKoloftTmuxServersOfOthers(r)
      })
      const server = koloftTmuxServerRuns ? await startKoloftTmuxServer(r) : undefined
      try {
        expect(typeLine(r, shellLine(r)).status).toBe(0)
      } finally {
        if (server) process.kill(-server.pid!)
      }
      expect(EVERY_HOOK_FILE.filter((n) => fs.existsSync(path.join(hooks, n)))).toEqual(left)
    }
  )

  const leaveJob = (configFolder: string, job: string, settingsFile: string): string => {
    const folder = path.join(configFolder, 'jobs', job)
    fs.mkdirSync(folder, { recursive: true })
    const state = {
      state: 'stopped',
      tokens: { input: 1 },
      respawnFlags: ['--settings', settingsFile, '--plugin-dir', '/srv/plugin'],
      cwd: '/srv'
    }
    const file = path.join(folder, 'state.json')
    fs.writeFileSync(file, JSON.stringify(state, null, 2))
    return file
  }

  const leaveSettingsFilesOfTabsGoneForAWeek = (r: Remote): string[] => {
    const tabs = koloft(r, 'tabs')
    fs.mkdirSync(tabs, { recursive: true })
    const noProcessNamesIt = `pty-${crypto.randomBytes(4).toString('hex')}`
    const aWeekAndADayAgo = new Date(Date.now() - 8 * 24 * 60 * 60_000)
    const settings = [`${noProcessNamesIt}-1`, `${noProcessNamesIt}-2`].flatMap((id) =>
      SETTINGS_FILES_OF_A_CLAUDE_TAB.map((suffix) => `${id}${suffix}`)
    )
    const onlyTheFirstStillHasItsScript = `${noProcessNamesIt}-1.sh`
    for (const name of [onlyTheFirstStillHasItsScript, ...settings]) {
      fs.writeFileSync(path.join(tabs, name), '{}')
      fs.utimesSync(path.join(tabs, name), aWeekAndADayAgo, aWeekAndADayAgo)
    }
    return settings
  }

  const settingsFilesLeftOnceATabIsSent = (
    r: Remote,
    settings: string[],
    sshGives?: string
  ): string[] => {
    const given = sshGives
      ? `export CLAUDE_CONFIG_DIR=${JSON.stringify(path.join(r.machineHome, sshGives))}\n`
      : ''
    expect(typeLine(r, `${given}${shellLine(r)}`).status).toBe(0)
    return settings.filter((name) => fs.existsSync(koloft(r, 'tabs', name)))
  }

  // CC§5
  it("sending a tab removes the settings files of Claude Code tabs gone for over a week, but keeps exactly those a background job starts from, in Claude Code's own folder, in the config folder ssh gives, or in any a tab there noted, an earlier one too, also when the job writes the home folder another way", () => {
    const r = remote()
    const settings = leaveSettingsFilesOfTabsGoneForAWeek(r)
    const homeWrittenAnotherWay = path.join(r.dir, 'home-link')
    fs.symlinkSync(r.machineHome, homeWrittenAnotherWay)
    const [own, , ofEarlier, ofSsh, , ofNewest, , throughALink] = settings
    const inTabs = (name: string): string => koloft(r, 'tabs', name)
    const claudesOwn = path.join(r.machineHome, '.claude')
    leaveJob(claudesOwn, 'one', inTabs(own))
    leaveJob(claudesOwn, 'two', path.join(homeWrittenAnotherWay, '.koloft', 'tabs', throughALink))
    fs.mkdirSync(path.join(claudesOwn, 'jobs', 'a-spare-without-a-task'))
    leaveJob(path.join(r.machineHome, 'earlier'), 'three', inTabs(ofEarlier))
    leaveJob(path.join(r.machineHome, 'newest'), 'four', inTabs(ofNewest))
    leaveJob(path.join(r.machineHome, 'of-ssh'), 'five', inTabs(ofSsh))
    noteConfigFolders(r, 'earlier', 'newest')
    expect(settingsFilesLeftOnceATabIsSent(r, settings, 'of-ssh')).toEqual([
      own,
      ofEarlier,
      ofSsh,
      ofNewest,
      throughALink
    ])
  })

  // CC§5
  it.each([
    { when: 'Claude Code there has no jobs folder', itsFolder: '.claude' },
    { when: 'tabs there only ever used another folder', itsFolder: 'another' }
  ])(
    'sending a tab removes every settings file of Claude Code tabs gone for over a week when $when',
    ({ itsFolder }) => {
      const r = remote()
      const settings = leaveSettingsFilesOfTabsGoneForAWeek(r)
      fs.mkdirSync(path.join(r.machineHome, itsFolder))
      noteConfigFolders(r, itsFolder)
      expect(settingsFilesLeftOnceATabIsSent(r, settings)).toEqual([])
    }
  )

  const cutOffAfter = (text: string) => (whole: string) =>
    whole.slice(0, whole.indexOf(text) + text.length)
  const ROOT_READS_EVERYTHING = process.getuid?.() === 0

  interface CannotTell {
    when: string
    locked?: string
    damaged?: { job: string; to: (whole: string) => string }
    sshGives?: string
    noted?: string[]
    noList?: boolean
    noClaudeFolder?: boolean
  }

  // CC§5
  it.each<CannotTell>([
    ...(ROOT_READS_EVERYTHING
      ? []
      : [
          { when: 'the jobs folder cannot be read', locked: '.claude/jobs' },
          { when: 'one job folder cannot be read', locked: '.claude/jobs/b' },
          { when: 'one state.json cannot be read', locked: '.claude/jobs/b/state.json' },
          {
            when: 'the list of folders cannot be read',
            locked: '.koloft/claude-config-folders'
          }
        ]),
    { when: 'one state.json is empty', damaged: { job: 'b', to: () => '' } },
    { when: 'one state.json is only a blank line', damaged: { job: 'c', to: () => '\n' } },
    {
      when: 'the first state.json is half written',
      damaged: { job: 'a', to: cutOffAfter('"respawnFlags": [') }
    },
    {
      when: 'the last state.json is half written',
      damaged: { job: 'c', to: cutOffAfter('"respawnFlags": [') }
    },
    {
      when: 'one state.json ends after an inner part',
      damaged: { job: 'b', to: cutOffAfter('}') }
    },
    { when: 'the config folder ssh gives is missing', sshGives: 'not-there' },
    { when: 'no tab there noted its config folder', noList: true },
    { when: 'the list of config folders is empty', noted: [] },
    { when: 'a noted config folder is missing', noted: ['.claude', 'not-there'] },
    { when: 'the noted .claude folder is missing', noClaudeFolder: true }
  ])(
    'sending a tab keeps every settings file of Claude Code tabs gone for over a week when $when',
    ({ locked, damaged, sshGives, noted = ['.claude'], noList, noClaudeFolder }) => {
      const r = remote()
      const settings = leaveSettingsFilesOfTabsGoneForAWeek(r)
      for (const job of ['a', 'b', 'c']) {
        const file = leaveJob(path.join(r.machineHome, '.claude'), job, '/srv/own-settings.json')
        if (damaged?.job === job) fs.writeFileSync(file, damaged.to(fs.readFileSync(file, 'utf8')))
      }
      if (noClaudeFolder) fs.rmSync(path.join(r.machineHome, '.claude'), { recursive: true })
      if (!noList) noteConfigFolders(r, ...noted)
      const lockedPath = locked && path.join(r.machineHome, locked)
      if (lockedPath) fs.chmodSync(lockedPath, 0)
      try {
        expect(settingsFilesLeftOnceATabIsSent(r, settings, sshGives)).toEqual(settings)
      } finally {
        if (lockedPath) fs.chmodSync(lockedPath, 0o700)
      }
    }
  )

  it("hands the machine the session tab's id this Mac gave the shell, so a server started there still counts as the session's after a Koloft restart", () => {
    const r = remote()
    typeLine(r, shellLine(r))
    const res = typeLine(r, `KOLOFT_HOLD_TAB=pty-owner-1\n${shellLine(r)}`)
    expect(res.stdout).toContain('for W, owned by pty-owner-1')
  })

  it('a shell the owner ends with the same code Koloft uses for a missing package just ends, with nothing sent and no second shell', () => {
    const r = remote()
    typeLine(r, shellLine(r))
    const opened = r.calls()
    fs.writeFileSync(path.join(r.machineHome, 'shell-exit'), '97')
    const res = typeLine(r, shellLine(r))
    expect(res.status).toBe(97)
    expect(res.stdout.match(/shell up/g)).toHaveLength(1)
    expect(r.calls()).toBe(opened + 3)
  })

  it('stops with a word from Koloft when the machine package cannot be sent', () => {
    const r = remote()
    r.fail(3, 1)
    const res = typeLine(r, shellLine(r))
    expect(res.status).toBe(4)
    expect(res.stdout).toContain('[Koloft] could not connect')
    expect(r.calls()).toBe(3)
  })
})

const SESSIONS_THERE = 'sessions-there'
const INPUT_BOX = 'input-box'
const REFUSED_ONCE = 'refused-once'
const PANE_THE_AGENT_RUNS_IN = '%7'
const LAST_CLAUDE_WITHOUT_THE_INTERRUPT_HOOK = '2.1.334'
const SAYS_NO_VERSION_UNTIL_A_CASE_GIVES_IT_ONE = '[ "$1" = --version ] && exit 0'

interface Box {
  home: string
  tabs: string
  logs: string
  env(): Record<string, string>
  argv(): string[]
  tmux(): string[]
  ensured(): boolean
  onATerminal(): boolean
  claudeCalls(): string[][]
  envAt(n: number): Record<string, string>
  tabEnvSeenAt(n: number): boolean
  order(): string[]
  standIn(): string[]
  reachedItsInputBox(): ReachedTheBox[]
  claude: ClaudeOfAVersion
  run(...args: string[]): TabRun
  runTab(tabId: string, ...args: string[]): TabRun
  openTab(tabId: string): ChildProcess
}

interface ReachedTheBox {
  how: 'typed' | 'pasted' | 'key'
  text: string
}

interface TabRun {
  status: number | null
  stdout: string
  stderr: string
}

function leaveOutTheFoldersOfThisMacsOwnTools(tabScript: string): void {
  const text = fs.readFileSync(tabScript, 'utf8')
  const without = text.replaceAll(':/opt/homebrew/bin:/usr/local/bin:', ':')
  if (without === text) throw new Error(`no Homebrew folder on the PATH in ${tabScript}`)
  fs.writeFileSync(tabScript, without)
}

function box(
  s: TabSpec,
  opts: {
    ensureExit?: number
    claudeExit?: number
    ensureBringsNode?: boolean
    machineToolsAndNoOthers?: string
  } = {}
): Box {
  const home = mkroot('tabhome')
  const bin = path.join(home, '.local', 'bin')
  const logs = path.join(home, 'logs')
  fs.mkdirSync(bin, { recursive: true })
  fs.mkdirSync(logs)
  const inputBox = path.join(logs, INPUT_BOX)
  fs.mkdirSync(inputBox)
  const m = path.join(home, '.koloft', s.machineName)
  fs.mkdirSync(m, { recursive: true })
  fs.writeFileSync(path.join(m, 'tmux.conf'), TMUX_CONF)
  fs.writeFileSync(path.join(m, STATUS_RELAY_FILE), STATUS_RELAY_PY)
  fs.writeFileSync(
    path.join(m, BROWSER_RELAY_FILE),
    `${BROWSER_RELAY_JS}${NODE_ENDS_WITH_THIS_TEST}\n`
  )
  fs.mkdirSync(path.join(m, 'bin'))
  fs.mkdirSync(path.join(m, 'agent-plugin'))
  fs.writeFileSync(path.join(m, 'agent-plugin', 'koloft-prompt.md'), 'KOLOFT PROMPT\n')
  fs.writeFileSync(path.join(m, 'bin', 'claude'), MACHINE_CLAUDE, { mode: 0o755 })
  fs.writeFileSync(
    path.join(m, 'ensure.sh'),
    `#!/bin/sh\n: > ${JSON.stringify(path.join(logs, 'ensure'))}\nenv > ${JSON.stringify(path.join(logs, 'ensure-env'))}\nls -A "$HOME/.koloft/tabs" > ${JSON.stringify(path.join(logs, 'ensure-tab-files'))}\n${
      opts.ensureBringsNode
        ? `mkdir -p "$HOME/.koloft/node/bin" && ln -s ${JSON.stringify(process.execPath)} "$HOME/.koloft/node/bin/node"\n`
        : ''
    }exit ${opts.ensureExit ?? 0}\n`,
    { mode: 0o755 }
  )

  // PLATFORM§35
  fs.writeFileSync(
    path.join(bin, 'tmux'),
    `#!/bin/sh
printf '%s\\n' "$@" >> ${JSON.stringify(path.join(logs, 'tmux'))}
printf 'tmux %s\\n' "$*" >> ${JSON.stringify(path.join(logs, 'order'))}
conf=""; prev=""; last=""; before=""; target=""
for a in "$@"; do [ "$prev" = -f ] && conf="$a"; [ "$prev" = -t ] && target="$a"; before="$last"; last="$a"; prev="$a"; done
case " $* " in *" capture-pane "*) printf 'the last screen\\n\\n\\n'; exit 0;; esac
inputBox=${JSON.stringify(inputBox)}
next="$inputBox/$(printf '%04d' "$(ls "$inputBox" | wc -l)")"
case " $* " in
  *" load-buffer -b "*)
    how=typed; lineFeed='\\r'; prev=""; into=""; from=""
    for a in "$@"; do
      case "$a" in -p) how=pasted;; -r) lineFeed='\\n';; ';') file="$prev";; esac
      [ "$prev" = -b ] && { [ -z "$into" ] && into="$a"; from="$a"; }
      prev="$a"
    done
    [ "$into $target" = "$from ${PANE_THE_AGENT_RUNS_IN}" ] || exit 1
    [ "$next" = "$inputBox/$(cat ${JSON.stringify(path.join(logs, REFUSED_ONCE))} 2>/dev/null)" ] && { rm -f ${JSON.stringify(path.join(logs, REFUSED_ONCE))}; exit 1; }
    tr '\\n' "$lineFeed" < "$file" > "$next.$how"; exit 0;;
  *" send-keys "*) [ "$target" = '${PANE_THE_AGENT_RUNS_IN}' ] || exit 1; printf %s "$last" > "$next.key"; exit 0;;
esac
there=${JSON.stringify(path.join(logs, SESSIONS_THERE))}
named="\${target#=}"; named="\${named%:}"
panes=${JSON.stringify(path.join(logs, 'pane-start-command'))}
case " $* " in *" list-panes -a -F #{session_name} #{pane_start_command} "*)
  while read -r n; do f="$panes"; [ -f "$panes.$n" ] && f="$panes.$n"; sed "s/^/$n /" "$f"; done < "$there"; exit 0;;
esac
if [ -f "$there" ]; then
  case " $* " in
    *" list-panes "*) grep -qxF -- "$named" "$there" || exit 1;;
    *" kill-session "*) grep -qxF -- "$last" "$there" || exit 1; grep -vxF -- "$last" "$there" > "$there.new"; mv "$there.new" "$there"; exit 0;;
    *" rename-session "*) grep -qxF -- "$before" "$there" || exit 1; { grep -vxF -- "$before" "$there"; printf '%s\\n' "$last"; } > "$there.new"; mv "$there.new" "$there"; exit 0;;
  esac
fi
[ -f "$panes.$named" ] && panes="$panes.$named"
case " $* " in *" list-panes "*) cat "$panes" 2>/dev/null; exit $?;; esac
case " $* " in *" source-file "*) cat "$last" >> ${JSON.stringify(path.join(logs, 'sourced'))}; exit 0;; esac
case " $* " in *" show-environment "*) [ -f ${JSON.stringify(path.join(logs, 'keyed'))} ]; exit $?;; esac
pending=${JSON.stringify(path.join(logs, 'pane-to-start'))}
case " $* " in *" attach "*)
  ls -A "$HOME/.koloft/tabs" > ${JSON.stringify(path.join(logs, 'tab-files-while-attached'))}
  [ -f "$pending" ] || exit 0
  TMUX_PANE='${PANE_THE_AGENT_RUNS_IN}'; export TMUX_PANE
  conf=$(sed -n 1p "$pending"); cmd=$(sed -n '2,$p' "$pending"); rm -f "$pending"
  if grep -q 'default-shell /bin/sh' "$conf"; then sh -c "$cmd"; else "$SHELL" -c "$cmd"; fi
  exit 0;;
esac
case " $* " in *" new-session "*) ;; *) exit 0;; esac
[ -f ${JSON.stringify(path.join(logs, 'running'))} ] && exit 1
{ printf '%s\\n' "$conf"; printf '%s\\n' "$last"; } > "$pending"
printf '$1\\n'
exit 0
`,
    { mode: 0o755 }
  )
  writeFishLoginShell(bin)
  fs.writeFileSync(
    path.join(bin, 'script'),
    `#!/bin/sh
printf '%s\\n' "$@" > ${JSON.stringify(path.join(logs, 'script'))}
exec sh -c "$2" 2>/dev/null
`,
    { mode: 0o755 }
  )
  fs.mkdirSync(path.join(logs, 'c'))
  const claude = claudeOfAVersion(bin, logs, path.join(logs, 'order'))
  const tabs = path.join(home, '.koloft', 'tabs')
  fs.writeFileSync(
    path.join(bin, 'claude'),
    `#!/bin/sh
${claude.answersInSh}${SAYS_NO_VERSION_UNTIL_A_CASE_GIVES_IT_ONE}
L=${JSON.stringify(logs)}
n=1
while ! mkdir "$L/c/$n" 2>/dev/null; do n=$((n+1)); done
env > "$L/env.$n"
printf '%s\\n' "$@" > "$L/argv.$n"
[ -f ${JSON.stringify(path.join(tabs, `${s.tabId}.env`))} ] && : > "$L/tabenv.$n"
printf 'claude %s\\n' "$*" >> "$L/order"
env > "$L/env"
printf '%s\\n' "$@" > "$L/argv"
[ -t 0 ] && : > "$L/tty"
[ -f "$L/from-its-bash" ] && { a="$(cat "$L/from-its-bash")"; rm -f "$L/from-its-bash"; claude $a; }
exit ${opts.claudeExit ?? 0}
`,
    { mode: 0o755 }
  )

  writeTabPackage(tabs, s)
  if (opts.machineToolsAndNoOthers)
    leaveOutTheFoldersOfThisMacsOwnTools(path.join(tabs, `${s.tabId}.sh`))
  const read = (n: string): string => fs.readFileSync(path.join(logs, n), 'utf8')
  const envOf = (n: string): Record<string, string> =>
    Object.fromEntries(
      read(n)
        .split('\n')
        .filter((l) => l.includes('='))
        .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])
    )
  return {
    home,
    tabs,
    logs,
    env: () => envOf('env'),
    argv: () => read('argv').trim().split('\n'),
    claudeCalls: () =>
      fs
        .readdirSync(logs)
        .filter((n) => n.startsWith('argv.'))
        .sort()
        .map((n) => read(n).trim().split('\n')),
    envAt: (n) => envOf(`env.${n}`),
    tabEnvSeenAt: (n) => fs.existsSync(path.join(logs, `tabenv.${n}`)),
    order: () => (fs.existsSync(path.join(logs, 'order')) ? read('order').trim().split('\n') : []),
    tmux: () => (fs.existsSync(path.join(logs, 'tmux')) ? read('tmux').trim().split('\n') : []),
    ensured: () => fs.existsSync(path.join(logs, 'ensure')),
    onATerminal: () => fs.existsSync(path.join(logs, 'tty')),
    standIn: () =>
      fs.existsSync(path.join(logs, 'script')) ? read('script').trim().split('\n') : [],
    reachedItsInputBox: () =>
      fs
        .readdirSync(inputBox)
        .sort()
        .map((n) => ({
          how: n.split('.')[1] as ReachedTheBox['how'],
          text: fs.readFileSync(path.join(inputBox, n), 'utf8')
        })),
    claude,
    run: (...args) => runTab(s.tabId, ...args),
    runTab,
    openTab: (tabId) =>
      spawn('/bin/sh', [path.join(tabs, `${tabId}.sh`)], { env: tabEnv(), stdio: 'ignore' })
  }
  function tabEnv(): Record<string, string> {
    return {
      HOME: home,
      PATH: opts.machineToolsAndNoOthers ?? '/usr/bin:/bin',
      SHELL: path.join(bin, 'fish'),
      ANTHROPIC_API_KEY: 'stale-machine-key',
      ANTHROPIC_AUTH_TOKEN: 'stale-machine-token',
      GEMINI_API_KEY: 'stale-machine-key',
      AGY_ADC_AUTH: '1'
    }
  }
  function runTab(tabId: string, ...args: string[]): TabRun {
    const res = spawnSync('/bin/sh', [path.join(tabs, `${tabId}.sh`), ...args], {
      encoding: 'utf8',
      env: tabEnv(),
      timeout: 30_000
    })
    return { status: res.status, stdout: res.stdout, stderr: res.stderr }
  }
}

function settingsHandedToClaude(b: Box): string {
  const [flag, file] = b.argv()
  expect(flag).toBe('--settings')
  return file
}

const hooksNamedToClaude = (b: Box): string[] =>
  Object.keys(JSON.parse(fs.readFileSync(settingsHandedToClaude(b), 'utf8')).hooks)

function onAMachineWherePython3CannotRun(b: Box): Box {
  fs.writeFileSync(path.join(b.home, '.local', 'bin', 'python3'), '#!/bin/sh\nexit 1\n', {
    mode: 0o755
  })
  return b
}

function claudeEnvOf(s: TabSpec): Record<string, string> {
  const b = onAMachineWherePython3CannotRun(box(s))
  b.run()
  return b.env()
}

const SKILLS_IN_A_MACHINE_PACKAGE = {
  'agent-plugin/skills/koloft/SKILL.md': 'NEW',
  'docs-plugin/skills/koloft-docs/SKILL.md': 'NEW DOCS',
  'docs-plugin/skills/koloft-docs/references/core.md': 'NEW CORE'
}

function putSkillsInMachinePackage(machineDir: string): void {
  for (const [rel, text] of Object.entries(SKILLS_IN_A_MACHINE_PACKAGE)) {
    fs.mkdirSync(path.dirname(path.join(machineDir, rel)), { recursive: true })
    fs.writeFileSync(path.join(machineDir, rel), text)
  }
}

describe("Koloft's skills a Codex or Antigravity tab keeps in its home on the machine", () => {
  it('keeps the koloft-docs skill folder the same as the machine package every time, and the koloft skill only while agent tools are on: an older copy is swapped for a whole new one with nothing left over, and a copy already the same is left in place, so a running agent never finds it gone', () => {
    const root = mkroot('skill')
    const machineDir = path.join(root, 'm-1')
    const skills = path.join(root, 'home', 'skills')
    buildMachinePackage(root, SKILLS_IN_A_MACHINE_PACKAGE)
    const pkg = fs.readdirSync(root).find((n) => n.startsWith('m-'))!
    fs.renameSync(path.join(root, pkg), machineDir)
    for (const old of ['koloft/SKILL.md', 'koloft/old.md', 'koloft-docs/references/old.md']) {
      fs.mkdirSync(path.dirname(path.join(skills, old)), { recursive: true })
      fs.writeFileSync(path.join(skills, old), 'OLD')
    }
    const run = (line: string): number | null =>
      spawnSync(PLAINEST_SHELL_THE_LINE_MUST_SURVIVE, ['-c', line]).status
    const read = (rel: string): string => fs.readFileSync(path.join(skills, rel), 'utf8')
    expect(run(skillsFromMachineLine(skills, machineDir, { docs: true, koloft: true }))).toBe(0)
    expect(read('koloft/SKILL.md')).toBe('NEW')
    expect(fs.readdirSync(path.join(skills, 'koloft'))).toEqual(['SKILL.md'])
    expect(read('koloft-docs/references/core.md')).toBe('NEW CORE')
    expect(fs.readdirSync(path.join(skills, 'koloft-docs', 'references'))).toEqual(['core.md'])
    const docsFolder = fs.statSync(path.join(skills, 'koloft-docs')).ino
    expect(run(skillsFromMachineLine(skills, machineDir, { docs: true, koloft: false }))).toBe(0)
    expect(fs.existsSync(path.join(skills, 'koloft'))).toBe(false)
    expect(read('koloft-docs/SKILL.md')).toBe('NEW DOCS')
    expect(read('koloft-docs/references/core.md')).toBe('NEW CORE')
    expect(fs.statSync(path.join(skills, 'koloft-docs')).ino).toBe(docsFolder)
    expect(fs.readdirSync(skills).sort()).toEqual(['koloft-docs'])
  })

  it('with Docs writing off, the koloft-docs skill folder is taken away and the koloft skill is kept as before', () => {
    const root = mkroot('skill-docs-off')
    const machineDir = path.join(root, 'm-1')
    const skills = path.join(root, 'home', 'skills')
    putSkillsInMachinePackage(machineDir)
    const run = (line: string): number | null =>
      spawnSync(PLAINEST_SHELL_THE_LINE_MUST_SURVIVE, ['-c', line]).status
    expect(run(skillsFromMachineLine(skills, machineDir, { docs: true, koloft: true }))).toBe(0)
    expect(run(skillsFromMachineLine(skills, machineDir, { docs: false, koloft: true }))).toBe(0)
    expect(fs.readdirSync(skills).sort()).toEqual(['koloft'])
  })
})

describe('U-TAB-*: the tab script on the machine', () => {
  it('falls back to the workspace root when the recorded directory is gone, so a resume into a removed worktree still opens', () => {
    const root = mkroot('root')
    const s = spec({ cwd: path.join(root, '.claude', 'worktrees', 'gone'), fallbackCwd: root })
    const b = box(s)
    expect(b.run().status).toBe(0)
    expect(b.env().PWD).toBe(root)
  })

  it('starts claude inside tmux with the picked account and, with agent tools off, only the koloft-docs skill from the machine package, and eats the credential file', () => {
    const cwd = path.join(mkroot('cwd'), "it's here")
    fs.mkdirSync(cwd, { recursive: true })
    const s = spec({
      cwd,
      env: accountEnv('oauth', 'bravo', 'sk-ant-oat01-remote')
    })
    const b = box(s)
    const res = b.run()

    expect(res.status).toBe(0)
    expect(b.tmux().join(' ')).toContain('new-session -d -P -F #{session_id} -s k-sess1')
    const env = b.env()
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-oat01-remote')
    expect(env.ANT_ACCOUNT).toBe('bravo')
    expect(env.ANTHROPIC_API_KEY).toBeUndefined()
    expect(env.PWD).toBe(cwd)
    expect(b.argv()).toEqual([
      '--settings',
      `${b.home}/.koloft/tabs/T.json`,
      '--plugin-dir',
      `${b.home}/.koloft/m-0000000000000000/docs-plugin/`,
      '--session-id',
      'sess1'
    ])
    expect(fs.existsSync(path.join(b.tabs, 'T.env'))).toBe(false)
    expect(res.stdout).toContain('koloft: bravo')
  })

  // CC§5
  it('a tab that starts claude notes on the machine the config folder claude uses there, each folder once and a different one beside those noted before, and claude still gets a variable of the person’s own named config', () => {
    const b = box(spec())
    const noted = (): string =>
      fs.readFileSync(path.join(b.home, '.koloft', 'claude-config-folders'), 'utf8')
    b.run()
    b.run()
    expect(noted()).toBe(`${b.home}/.claude\n`)
    fs.writeFileSync(path.join(b.tabs, 'T.env'), 'CLAUDE_CONFIG_DIR=/srv/claude\nconfig=mine\n')
    b.run()
    expect(b.env()).toMatchObject({ CLAUDE_CONFIG_DIR: '/srv/claude', config: 'mine' })
    expect(noted()).toBe(`${b.home}/.claude\n/srv/claude\n`)
  })

  // CC§1
  it.each([
    { version: LAST_CLAUDE_WITHOUT_THE_INTERRUPT_HOOK, named: false },
    { version: '2.1.335', named: true },
    { version: '2.2.0', named: true },
    { version: 'a build of my own', named: false }
  ])(
    "asks the machine's claude for its version, as one older than 2.1.335 stops at a warning when its settings name the Interrupt hook: $version, named: $named, every other hook as ever",
    ({ version, named }) => {
      const settings = { hooks: { Stop: [], Interrupt: [], SessionEnd: [] } }
      const b = box(spec({ settings }))
      b.claude.is(version, 'says it is up to date')
      expect(b.run().status).toBe(0)
      expect(hooksNamedToClaude(b).sort()).toEqual(
        named ? ['Interrupt', 'SessionEnd', 'Stop'] : ['SessionEnd', 'Stop']
      )
    }
  )

  // PLATFORM§76 CC§5
  it.each([
    { doing: 'starting the agent afresh', mode: 'start', endsWith: 0 },
    { doing: 'attaching again', mode: 'attach', endsWith: LEFT_WITH_NO_ENDING_ON_THE_MACHINE_EXIT }
  ])(
    '$doing under a tmux name removes the reports an agent of an earlier tab left under that name, or left as it moved to that conversation by a /clear and said nothing since, or under its old name when Claude Code then moved its conversation to this session, once no process runs that tab’s script as an agent’s pane, even while the tmux server it started or its own launch shell still names it, and keeps those of a tab still running there, those under another name or of another session, and the earlier tab’s other hook files',
    async ({ mode, endsWith }) => {
      const b = box(spec())
      const hooks = path.join(b.home, '.koloft', 'hook-sessions')
      fs.mkdirSync(hooks, { recursive: true })
      const reported = (tab: string, ...lines: string[]): string[] => {
        const files = [`${tab}.status.jsonl`, `${tab}.json`].map((n) => path.join(hooks, n))
        for (const f of files)
          fs.writeFileSync(f, lines.map((l) => `{"tabId":"${tab}",${l}}\n`).join(''))
        return files
      }
      const start = (sessionId: string, source: string): string =>
        `"event":"start","sessionId":"${sessionId}","transcriptPath":"","cwd":"/","reason":"","source":"${source}","account":"","tmux":"k-before","inStatusLog":true`
      const under = (tab: string, tmux: string): string[] =>
        reported(tab, `"event":"ask","sessionId":"sess1","tmux":"${tmux}"`)
      const clearedInto = (tab: string, sessionId: string): string[] =>
        reported(tab, start(sessionId, 'clear'))
      const movedInto = (tab: string, sessionId: string): string[] =>
        reported(
          tab,
          start('before', 'startup'),
          `"event":"prompt","sessionId":"${sessionId}","message":"","tmux":""`
        )
      const gone = [
        ...under('pty-dead-1', 'k-sess1'),
        ...clearedInto('pty-dead-2', 'sess1'),
        ...movedInto('pty-dead-3', 'sess1')
      ]
      const said = path.join(hooks, 'pty-dead-1.said')
      fs.writeFileSync(said, 'owner words\n')
      const kept = [
        ...under('pty-live-1', 'k-sess1'),
        ...clearedInto('pty-live-2', 'sess1'),
        ...movedInto('pty-live-3', 'sess1'),
        ...under('pty-else-1', 'k-other'),
        ...clearedInto('pty-else-2', 'sess2'),
        ...movedInto('pty-else-3', 'sess2'),
        said
      ]
      const script = (tab: string): string => path.join(b.tabs, `${tab}.sh`)
      const showing = [
        `sh ${script('pty-live-1')} run`,
        `sh ${script('pty-live-2')} run`,
        `sh ${script('pty-live-3')} run`,
        `tmux -L koloft new-session -d -s k-sess1 sh ${script('pty-dead-1')} run`,
        `sh ${script('pty-dead-1')} start 80 24`
      ]
      const running = showing.map((args) =>
        spawn('/bin/bash', ['-c', `exec -a ${JSON.stringify(args)} sleep 30`], {
          detached: true,
          stdio: 'ignore'
        })
      )
      try {
        await vi.waitFor(() => {
          const listed = spawnSync('ps', ['-A', '-o', 'args='], { encoding: 'utf8' }).stdout
          expect(showing.filter((args) => !listed.includes(args))).toEqual([])
        }, A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN)
        expect(b.run(mode).status).toBe(endsWith)
      } finally {
        for (const p of running) {
          try {
            process.kill(-p.pid!)
          } catch {}
        }
      }
      expect(gone.filter((f) => fs.existsSync(f))).toEqual([])
      expect(kept.filter((f) => fs.existsSync(f))).toEqual(kept)
    }
  )

  // CC§12 AGY§29 PLATFORM§35
  it.skipIf(!PYTHON_WITH_PTY).each([
    { agent: 'claude', boxed: (): Box => box(spec()), arg: [0, '--settings'] as const },
    {
      agent: 'agy',
      boxed: (): Box => {
        const b = box(
          spec({
            program: agyTab({
              tabId: 'T',
              account: 'a',
              args: [],
              apiToken: 'x',
              settings: '{}',
              hooks: '{}',
              koloftSkill: false,
              docsSkill: true
            })
          })
        )
        fs.writeFileSync(
          path.join(b.home, '.local', 'bin', 'agy'),
          `#!/bin/sh\nprintf '%s\\n' "$@" > ${JSON.stringify(path.join(b.logs, 'argv'))}\n[ -t 0 ] && : > ${JSON.stringify(path.join(b.logs, 'tty'))}\nexit 0\n`,
          { mode: 0o755 }
        )
        return b
      },
      arg: [1, '--csrf_token=x'] as const
    }
  ])(
    "$agent runs on a terminal of the status relay's, and where python3 cannot run (macOS's stub without the developer tools) it starts on its own instead",
    ({ boxed, arg: [at, expected] }) => {
      const relayed = boxed()
      expect(relayed.run().status).toBe(0)
      expect(relayed.onATerminal()).toBe(true)
      expect(relayed.argv()[at]).toBe(expected)

      const stub = onAMachineWherePython3CannotRun(boxed())
      expect(stub.run().status).toBe(0)
      expect(stub.onATerminal()).toBe(false)
      expect(stub.argv()[at]).toBe(expected)
    }
  )

  // ADR-0042 PLATFORM§59 PLATFORM§72
  it.for([
    { through: 'through the status relay', relayed: true, runs: PYTHON_WITH_PTY },
    { through: 'started on its own', relayed: false, runs: true }
  ])(
    'on a Mac machine the agent sits above the tools it starts, as taskpolicy -a puts a program there, $through',
    ({ relayed, runs }, ctx) => {
      if (!runs || !TASKPOLICY_HERE) ctx.skip()
      const printRole = PRINT_ROLE_EVEN_WHERE_ALL_PRIORITIES_ARE_LOWERED
      const asTaskpolicyLiftsHere = spawnSync(
        TASKPOLICY,
        ['-a', '/bin/sh', '-c', `${printRole}; /bin/sh -c '${printRole}; :'`],
        { encoding: 'utf8' }
      )
        .stdout.trim()
        .split(/\s+/)
      if (asTaskpolicyLiftsHere[0] === asTaskpolicyLiftsHere[1]) ctx.skip()
      const b = box(spec())
      if (!relayed) onAMachineWherePython3CannotRun(b)
      fs.writeFileSync(
        path.join(b.home, '.local', 'bin', 'claude'),
        `#!/bin/sh\n${printRole} > ${JSON.stringify(path.join(b.logs, 'agent'))}\n/bin/sh -c '${printRole} > ${JSON.stringify(path.join(b.logs, 'tool'))}; :'\n`,
        { mode: 0o755 }
      )
      expect(b.run().status).toBe(0)
      expect(
        ['agent', 'tool'].map((n) => fs.readFileSync(path.join(b.logs, n), 'utf8').trim())
      ).toEqual(asTaskpolicyLiftsHere)
    }
  )

  it("hands claude the -w name and the worktree's port offset for a worktree session, and no offset to any other", () => {
    const b = box(
      spec({ claudeArgs: ['--session-id', 'sess1', '-w', 'my.feature-1'], portOffset: 42 })
    )
    expect(b.run().status).toBe(0)
    expect(b.argv().slice(-3)).toEqual(['sess1', '-w', 'my.feature-1'])
    expect(b.env().KOLOFT_PORT_OFFSET).toBe('42')
    expect(claudeEnvOf(spec()).KOLOFT_PORT_OFFSET).toBeUndefined()
  })

  const OPUS_DEFAULT = { '.claude/settings.json': '{\n  "model": "opus"\n}\n' }
  const FABLE_DEFAULT = { '.claude/settings.json': '{"theme":"dark","model":"fable[1m]"}' }
  const RESUMED_LAST_ON_FABLE = {
    ...OPUS_DEFAULT,
    '.claude/projects/-w/s9.jsonl': [
      '{"attachment":{"type":"model","identity":{"modelId":"claude-opus-5-5"}}}',
      '{"attachment":{"type":"model","identity":{"modelId":"claude-fable-5-2"}}}',
      '{"attachment":{"type":"advisor_tool","model":"claude-fable-5-2"}}'
    ].join('\n')
  }
  const RESUMED_LAST_ON_OPUS = {
    ...FABLE_DEFAULT,
    '.claude/projects/-w/s9.jsonl':
      '{"attachment":{"type":"model","identity":{"modelId":"claude-opus-5-5"}}}\n{"attachment":{"type":"advisor_tool","model":"claude-fable-5-2"}}\n'
  }
  // CC§3
  const lastTurnASkill = (sessionsModel: string, skillsModel: string): Record<string, string> => ({
    '.claude/projects/-w/s9.jsonl': skillTurnThatCallsATool({
      skillsModel,
      sessionsModelToldFirst: sessionsModel
    })
      .map((record) => `${JSON.stringify(record)}\n`)
      .join('')
  })
  const RESUMED_ON_FABLE_AFTER_AN_OPUS_SKILL = {
    ...OPUS_DEFAULT,
    ...lastTurnASkill('claude-fable-5-2', 'claude-opus-5-5')
  }
  const RESUMED_ON_OPUS_AFTER_A_FABLE_SKILL = {
    ...FABLE_DEFAULT,
    ...lastTurnASkill('claude-opus-5-5', 'claude-fable-5-2')
  }

  // CC§29
  it.for([
    {
      asked: '--model fable, through the relay',
      claudeArgs: ['--session-id', 's1', '--model', 'fable'],
      files: OPUS_DEFAULT,
      off: '1',
      throughTheStatusRelay: true
    },
    {
      asked: 'a Fable default',
      claudeArgs: ['--session-id', 's1'],
      files: FABLE_DEFAULT,
      off: '1'
    },
    { asked: 'an Opus default', claudeArgs: ['--session-id', 's1'], files: OPUS_DEFAULT, off: '' },
    {
      asked: 'resumed, last on Fable',
      claudeArgs: ['--resume', 's9'],
      files: RESUMED_LAST_ON_FABLE,
      off: '1'
    },
    {
      asked: 'resumed, last on Opus',
      claudeArgs: ['--resume', 's9'],
      files: RESUMED_LAST_ON_OPUS,
      off: ''
    },
    {
      asked: 'resumed, last on Fable, on a machine without perl',
      claudeArgs: ['--resume', 's9'],
      files: RESUMED_LAST_ON_FABLE,
      off: '1',
      perl: 'missing'
    },
    {
      asked: 'resumed, last on Opus, on a machine without perl',
      claudeArgs: ['--resume', 's9'],
      files: RESUMED_LAST_ON_OPUS,
      off: '',
      perl: 'missing'
    },
    {
      asked: 'resumed, last on Fable, on a machine whose perl is there but cannot run',
      claudeArgs: ['--resume', 's9'],
      files: RESUMED_LAST_ON_FABLE,
      off: '1',
      perl: 'cannot run'
    },
    {
      asked: 'resumed, on Fable, its last turn a skill that names Opus',
      claudeArgs: ['--resume', 's9'],
      files: RESUMED_ON_FABLE_AFTER_AN_OPUS_SKILL,
      off: '1'
    },
    {
      asked: 'resumed, on Fable, its last turn a skill that names Opus, on a machine without perl',
      claudeArgs: ['--resume', 's9'],
      files: RESUMED_ON_FABLE_AFTER_AN_OPUS_SKILL,
      off: '1',
      perl: 'missing'
    },
    {
      asked: 'resumed, on Opus, its last turn a skill that names Fable',
      claudeArgs: ['--resume', 's9'],
      files: RESUMED_ON_OPUS_AFTER_A_FABLE_SKILL,
      off: ''
    },
    {
      asked: '--model opus over a Fable default',
      claudeArgs: ['--session-id', 's1', '--model', 'opus'],
      files: FABLE_DEFAULT,
      off: ''
    }
  ])(
    "turns the advisor off for a Fable claude on the machine — asked by --model, by the resumed session's last model, or by the machine's own Claude default — and leaves it on for any other: $asked",
    ({ claudeArgs, files, off, throughTheStatusRelay = false, perl = 'runs' }, ctx) => {
      if (throughTheStatusRelay && !PYTHON_WITH_PTY) ctx.skip()
      const perlDir =
        perl === 'missing'
          ? systemToolsWithoutPerl()
          : perl === 'cannot run'
            ? aPerlThatCannotRun()
            : undefined
      const machineToolsAndNoOthers = perl === 'cannot run' ? `${perlDir}:/usr/bin:/bin` : perlDir
      try {
        const b = box(spec({ claudeArgs }), { machineToolsAndNoOthers })
        if (!throughTheStatusRelay) onAMachineWherePython3CannotRun(b)
        for (const [rel, text] of Object.entries(files)) {
          fs.mkdirSync(path.dirname(path.join(b.home, rel)), { recursive: true })
          fs.writeFileSync(path.join(b.home, rel), text)
        }
        expect(b.run().status).toBe(0)
        expect(b.onATerminal()).toBe(throughTheStatusRelay)
        expect([perlIsOn(b.env().PATH), perlRunsOn(b.env().PATH)]).toEqual([
          perl !== 'missing',
          perl === 'runs'
        ])
        expect(b.env().CLAUDE_CODE_DISABLE_ADVISOR_TOOL ?? '').toBe(off)
      } finally {
        if (perlDir) fs.rmSync(perlDir, { recursive: true, force: true })
      }
    }
  )

  // CC§29
  it.for([
    { tabModel: 'fable', itsBashRuns: '--model opus', off: '', throughTheStatusRelay: true },
    { tabModel: 'fable', itsBashRuns: '-p --model claude-sonnet-5-5 hi', off: '' },
    { tabModel: 'fable', itsBashRuns: '--model fable', off: '1' },
    { tabModel: 'opus', itsBashRuns: '--model fable', off: '1' }
  ])(
    "gives back the advisor to an Opus claude that a Fable tab's Bash starts on the machine, as the claude shim does on the Mac, and turns it off for a nested Fable one: a $tabModel tab's Bash runs claude $itsBashRuns",
    ({ tabModel, itsBashRuns, off, throughTheStatusRelay = false }, ctx) => {
      if (throughTheStatusRelay && !PYTHON_WITH_PTY) ctx.skip()
      const b = box(spec({ claudeArgs: ['--model', tabModel] }))
      if (!throughTheStatusRelay) onAMachineWherePython3CannotRun(b)
      fs.writeFileSync(path.join(b.logs, 'from-its-bash'), itsBashRuns)
      expect(b.run().status).toBe(0)
      expect(b.onATerminal()).toBe(throughTheStatusRelay)
      expect(b.claudeCalls()).toHaveLength(2)
      const env = b.envAt(2)
      expect([env.CLAUDE_CODE_DISABLE_ADVISOR_TOOL ?? '', env.KOLOFT_ADVISOR_OFF ?? '']).toEqual([
        off,
        off
      ])
    }
  )

  it("the machine's claude wrapper hands over to the real claude past any Koloft wrapper on PATH — an older package's, its own spelled with //, or the Workbench shell's guard in front of it or after it, however many times the package's folders repeat — and says not found when there is none", () => {
    const root = mkroot('wrappers')
    const dir = (n: string, text: string): string => {
      fs.mkdirSync(path.join(root, n), { recursive: true })
      fs.writeFileSync(path.join(root, n, 'claude'), text, { mode: 0o755 })
      return path.join(root, n)
    }
    const guard = utilTerminalGuard('claude', CLAUDE_UTIL_TERMINAL_REFUSAL)
    const [util, fresh, oldUtil, old, real] = [
      dir('util', guard),
      dir('new', MACHINE_CLAUDE),
      dir('old-util', guard.replace(': koloft util guard\n', '')),
      dir('old', MACHINE_CLAUDE),
      dir('real', '#!/bin/sh\necho "real $*"\n')
    ]
    fs.mkdirSync(path.join(real, 'claude-dir', 'claude'), { recursive: true })
    const run = (first: string, PATH: string[]): { status: number | null; out: string } => {
      const r = spawnSync(path.join(first, 'claude'), ['-p', '--model', 'opus'], {
        encoding: 'utf8',
        env: { PATH: [...PATH, '/usr/bin:/bin'].join(':'), KOLOFT_UTIL: '1' },
        timeout: 5_000
      })
      return { status: r.status, out: r.stdout + r.stderr }
    }
    const ranTheReal = { status: 0, out: 'real -p --model opus\n' }
    expect(run(fresh, [`${root}//new/`, old, fresh, path.join(real, 'claude-dir'), real])).toEqual(
      ranTheReal
    )
    expect(run(util, [util, fresh, real])).toEqual(ranTheReal)
    expect(run(util, [util, fresh, util, fresh, real])).toEqual(ranTheReal)
    expect(run(util, [util, fresh, oldUtil, old, real])).toEqual(ranTheReal)
    expect(run(util, [util, fresh, util, fresh])).toEqual({
      status: 127,
      out: 'claude: not found\n'
    })
  })

  it("with agent tools on, claude gets Koloft's skill from the machine package next to the koloft-docs skill it always gets, and finds the machine's playwright-cli, then its koloft, first on its PATH, told which tab it runs in", () => {
    const b = box(spec({ agentPlugin: true }))
    expect(b.run().status).toBe(0)
    const m = `${b.home}/.koloft/m-0000000000000000`
    expect(b.argv().slice(0, 6)).toEqual([
      '--settings',
      `${b.home}/.koloft/tabs/T.json`,
      '--plugin-dir',
      `${m}/docs-plugin/`,
      '--plugin-dir',
      `${m}/agent-plugin/`
    ])
    expect(b.env().PATH.split(':').slice(0, 2)).toEqual([`${m}/browser-bin/`, `${m}/bin/`])
    expect(b.env().KOLOFT_TAB_ID).toBe('T')
  })

  // CC§5 CC§13
  it.each([
    { what: 'Koloft’s prompt alone', agentPlugin: true, owner: false },
    { what: 'the owner’s text alone', agentPlugin: false, owner: true },
    { what: 'Koloft’s prompt and then the owner’s text', agentPlugin: true, owner: true }
  ])(
    'hands claude on the machine $what as one inline appended prompt, exactly as written, never as a prompt file, with which Claude Code refuses /fork',
    ({ agentPlugin, owner }) => {
      const told = `line 'one' "two" \`three\` $HOME $(whoami) \\ %s !! 中文 😀\n\n- a list`
      const [koloftSays, ownerSays] = [`KOLOFT\n${told}`, `OWNER\n${told}`]
      const b = box(
        spec({
          program: claudeTabProgram(
            { tabId: 'T', tmuxName: 'k-sess1', cwd: '/tmp', updateSwitches: {} },
            {
              settings: { hooks: {} },
              agentPlugin,
              ownerText: owner ? ownerSays : undefined,
              claudeArgs: ['--session-id', 'sess1']
            }
          )
        })
      )
      const plugin = path.join(b.home, '.koloft', 'm-0000000000000000', 'agent-plugin')
      fs.writeFileSync(path.join(plugin, 'koloft-prompt.md'), `${koloftSays}\n`)
      const got = path.join(b.logs, 'args-whole')
      fs.writeFileSync(
        path.join(b.home, '.local', 'bin', 'claude'),
        `#!/bin/sh\n[ "$1" = --version ] || printf '%s\\0' "$@" > ${JSON.stringify(got)}\n`,
        { mode: 0o755 }
      )

      expect(b.run().status).toBe(0)

      const args = fs.readFileSync(got, 'utf8').split('\0')
      expect(args).not.toContain('--append-system-prompt-file')
      expect(args.filter((_, i) => args[i - 1] === '--append-system-prompt')).toEqual([
        [...(agentPlugin ? [koloftSays] : []), ...(owner ? [ownerSays] : [])].join('\n\n')
      ])
    }
  )

  // ADR-0064
  it('with browser control on, claude gets in its environment an address on the machine for a Playwright MCP server it starts, whose key is on no command line and in no file there, and a folder outside the project for what that server saves; with it off, claude gets no address', () => {
    const b = box(spec({ workbenchBrowser: true }), { ensureBringsNode: true })
    try {
      expect(b.run().status).toBe(0)
      const env = b.env()
      const key = /^ws:\/\/127\.0\.0\.1:\d+\/\?([0-9a-f]{32})$/.exec(
        env.PLAYWRIGHT_MCP_CDP_ENDPOINT
      )?.[1]
      expect(key).toBeTruthy()
      expect(env.PLAYWRIGHT_MCP_OUTPUT_DIR).toBe(`${b.home}/.koloft/playwright-output/T`)
      const commandLines = spawnSync('ps', ['-axo', 'args='], { encoding: 'utf8' }).stdout
      expect(commandLines).toContain(`${b.home}/.koloft/m-0000000000000000/${BROWSER_RELAY_FILE}`)
      expect(commandLines).not.toContain(key)
      expect(b.argv().join(' ')).not.toContain(key)
      expect(
        spawnSync('grep', ['-rl', key!, path.join(b.home, '.koloft')], { encoding: 'utf8' }).stdout
      ).toBe('')
    } finally {
      spawnSync('pkill', ['-f', `${b.home}/.koloft/m-0000000000000000/${BROWSER_RELAY_FILE}`])
    }

    expect(claudeEnvOf(spec())).not.toHaveProperty('PLAYWRIGHT_MCP_CDP_ENDPOINT')
  })

  it('without the koloft-docs skill, claude on the machine gets no --plugin-dir for it, and still gets Koloft’s own', () => {
    const b = box(spec({ agentPlugin: true, docsPlugin: false }))
    expect(b.run().status).toBe(0)
    const m = `${b.home}/.koloft/m-0000000000000000`
    expect(b.argv()).not.toContain(`${m}/docs-plugin/`)
    expect(b.argv()).toContain(`${m}/agent-plugin/`)
  })

  // PLATFORM§33
  it("runs the agent with the machine's login-shell PATH after every folder Koloft puts on it, so a program only the user's rc file puts on PATH is found while Koloft's own still come first", () => {
    const b = box(spec({ agentPlugin: true, loginPath: "/opt/rc only/bin:/home/u/it's/bin" }))
    expect(b.run().status).toBe(0)
    const m = `${b.home}/.koloft/m-0000000000000000`
    const handed = b.env().PATH.split(':')
    expect(handed.slice(0, 2)).toEqual([`${m}/browser-bin/`, `${m}/bin/`])
    expect(handed.slice(-2)).toEqual(['/opt/rc only/bin', "/home/u/it's/bin"])
  })

  // AGY§6
  it("an Antigravity tab puts Koloft's settings, hooks and carried sign-in into its account's folder on the machine, links the machine user's own conversations there, runs agy with Koloft's API key and never the machine's own key or its switch to Application Default Credentials, which would replace the account, with its status frames off since no one on the Mac reads them, and a reconnect attaches by the name agy's title script gave the tmux session", () => {
    const tabFiles = {
      'T.settings.json': '{"koloft":1}',
      'T.hooks.json': '{"hooks":{}}'
    }
    const s = spec({
      tmuxName: 'm-T-t',
      env: { [AGY_KEY_FROM_KOLOFT]: 'koloft-key', [AGY_SIGN_IN_FROM_KOLOFT]: "{'oauth-token'}\n" },
      program: agyTab({
        tabId: 'T',
        account: "o'brien",
        args: ['say hi'],
        apiToken: 'x',
        settings: tabFiles['T.settings.json'],
        hooks: tabFiles['T.hooks.json'],
        koloftSkill: false,
        docsSkill: true
      })
    })
    const b = box(s)
    fs.writeFileSync(
      path.join(b.home, '.local', 'bin', 'agy'),
      `#!/bin/sh\nenv > ${JSON.stringify(path.join(b.logs, 'env'))}\nprintf '%s\\n' "$@" > ${JSON.stringify(path.join(b.logs, 'argv'))}\n`,
      { mode: 0o755 }
    )
    expect(b.run().status).toBe(0)
    expect(b.tmux().join(' ')).toContain('new-session -d -P -F #{session_id} -s m-T-t')
    const account = path.join(b.home, '.koloft', 'agy', "o'brien")
    expect(b.argv()).toEqual([`--gemini_dir=${account}`, '--csrf_token=x', 'say hi'])
    expect(b.env().GEMINI_API_KEY).toBe('koloft-key')
    expect(b.env().AGY_ADC_AUTH).toBeUndefined()
    expect(b.env()[AGY_KEY_FROM_KOLOFT]).toBeUndefined()
    expect(b.env()[AGY_SIGN_IN_FROM_KOLOFT]).toBeUndefined()
    expect(b.env().AGY_CLI_OSC7501).toBe('off')
    expect(b.env().KOLOFT_AGY_LOG).toBe(`${b.home}/.koloft/hook-sessions/T.agy.jsonl`)
    const app = path.join(account, 'antigravity-cli')
    expect(fs.readFileSync(path.join(app, 'settings.json'), 'utf8')).toBe('{"koloft":1}')
    expect(fs.readFileSync(path.join(account, 'config', 'hooks.json'), 'utf8')).toBe('{"hooks":{}}')
    const signIn = path.join(app, 'antigravity-oauth-token')
    expect(fs.readFileSync(signIn, 'utf8')).toBe("{'oauth-token'}\n")
    expect(fs.statSync(signIn).mode & 0o777).toBe(0o600)
    expect(fs.readdirSync(b.tabs).filter((n) => /\.(json|env)$/.test(n))).toEqual([])
    expect(fs.readlinkSync(path.join(app, 'conversations'))).toBe(
      `${b.home}/.gemini/antigravity-cli/conversations`
    )
    fs.writeFileSync(path.join(b.tabs, 'T.tmux'), 'k-sess9')
    b.run('attach')
    expect(b.tmux().slice(-7)).toEqual(['-L', 'koloft', '-u', 'attach', '-d', '-t', 'k-sess9'])
  })

  const machineWithAnAgyThatCountsItsStarts = () => {
    const b = box(
      spec({
        program: agyTab({
          tabId: 'T',
          account: "o'brien",
          args: [],
          apiToken: 'x',
          settings: '{}',
          hooks: '{}',
          koloftSkill: false,
          docsSkill: true
        })
      })
    )
    const agyRan = path.join(b.logs, 'agy-ran')
    fs.writeFileSync(
      path.join(b.home, '.local', 'bin', 'agy'),
      `#!/bin/sh\necho ran >> ${JSON.stringify(agyRan)}\n`,
      { mode: 0o755 }
    )
    return {
      themes: themesFoldersIn(
        path.join(b.home, '.koloft', 'agy', "o'brien"),
        path.join(b.home, '.gemini'),
        path.join(b.home, 'dotfiles')
      ),
      start: () => b.run(),
      timesAgyRan: () => fs.readFileSync(agyRan, 'utf8').trim().split('\n').length
    }
  }

  // AGY§4
  it.each(THE_PERSONS_FOLDER_IS)(
    "an Antigravity tab copies the color themes its account's folder on the machine already holds to the person's own there (%s), a linked one as the file it leads to, where one of the same name stays as it is; keeps the whole old folder as themes.before-shared; and a later start changes nothing more",
    (_, isALink) => {
      const { themes, start, timesAgyRan } = machineWithAnAgyThatCountsItsStarts()
      const shared = bothSidesHoldThemes(themes, isALink)
      for (const starts of [1, 2]) {
        start()
        expect(timesAgyRan()).toBe(starts)
        expect(themesNow(themes)).toEqual(shared)
      }
    }
  )

  // AGY§4
  it.each(THEMES_STAY_AS_THEY_ARE_WHEN)(
    "an Antigravity tab starts with the color themes of its account's folder on the machine and the person's own there left as they were when %s",
    (_, inTheWay) => {
      const { themes, start, timesAgyRan } = machineWithAnAgyThatCountsItsStarts()
      themesMadeInATab(themes)
      inTheWay(themes)
      const before = themesNow(themes)
      start()
      expect(timesAgyRan()).toBe(1)
      expect(themesNow(themes)).toEqual(before)
    }
  )

  // AGY§6
  it("an Antigravity tab started without an API key runs agy without the machine's own key or its switch to Application Default Credentials", () => {
    const b = box(
      spec({
        program: agyTab({
          tabId: 'T',
          account: 'a',
          args: [],
          apiToken: 'x',
          settings: '{}',
          hooks: '{}',
          koloftSkill: false,
          docsSkill: true
        })
      })
    )
    fs.writeFileSync(
      path.join(b.home, '.local', 'bin', 'agy'),
      `#!/bin/sh\nenv > ${JSON.stringify(path.join(b.logs, 'env'))}\n`,
      { mode: 0o755 }
    )
    expect(b.run().status).toBe(0)
    expect(b.env().GEMINI_API_KEY).toBeUndefined()
    expect(b.env().AGY_ADC_AUTH).toBeUndefined()
  })

  // AGY§16
  it.each([
    { version: '1.5.10', inEnv: true },
    { version: '1.5.9', inEnv: false },
    { version: undefined, inEnv: false }
  ])(
    "an Antigravity tab hands agy its API token in its environment, out of the machine's process list, when the machine's agy measured $version is new enough to take it, and on the command line otherwise",
    ({ version, inEnv }) => {
      const s = spec({
        program: agyTab({
          tabId: 'T',
          account: 'a',
          args: [],
          apiToken: 'x',
          settings: '{}',
          hooks: '{}',
          koloftSkill: false,
          docsSkill: true
        })
      })
      const b = box(s)
      if (version)
        fs.writeFileSync(path.join(b.home, '.koloft', s.machineName, 'agy.version'), version)
      fs.writeFileSync(
        path.join(b.home, '.local', 'bin', 'agy'),
        `#!/bin/sh\nenv > ${JSON.stringify(path.join(b.logs, 'env'))}\nprintf '%s\\n' "$@" > ${JSON.stringify(path.join(b.logs, 'argv'))}\n`,
        { mode: 0o755 }
      )
      expect(b.run().status).toBe(0)
      expect(b.env().ANTIGRAVITY_SERVER_CSRF_TOKEN).toBe(inEnv ? 'x' : undefined)
      expect(b.argv().includes('--csrf_token=x')).toBe(!inEnv)
    }
  )

  // AGY§25
  it("agy on the machine finds the machine's playwright-cli, then its koloft, first on its PATH, told which tab it runs in", () => {
    const b = box(
      spec({
        program: agyTab({
          tabId: 'T',
          account: 'a',
          args: [],
          apiToken: 'x',
          settings: '{}',
          hooks: '{}',
          koloftSkill: false,
          docsSkill: true
        })
      })
    )
    fs.writeFileSync(
      path.join(b.home, '.local', 'bin', 'agy'),
      `#!/bin/sh\nenv > ${JSON.stringify(path.join(b.logs, 'env'))}\n`,
      { mode: 0o755 }
    )
    expect(b.run().status).toBe(0)
    const m = `${b.home}/.koloft/m-0000000000000000`
    expect(b.env().PATH.split(':').slice(0, 2)).toEqual([`${m}/browser-bin/`, `${m}/bin/`])
    expect(b.env().KOLOFT_TAB_ID).toBe('T')
  })

  // AGY§12 AGY§17
  it.each([
    { how: 'exits on its own', hangsUp: false },
    { how: 'is hung up on, as when Koloft ends its tmux session', hangsUp: true }
  ])(
    "an Antigravity tab's start instructions stay readable on the machine for as long as agy runs, and are gone once it $how, with no exit code written for it",
    ({ hangsUp }) => {
      const b = onAMachineWherePython3CannotRun(
        box(
          spec({
            program: agyTab({
              tabId: 'T',
              account: 'a',
              args: [],
              apiToken: 'x',
              settings: '{}',
              hooks: '{}',
              start: 'START TEXT',
              koloftSkill: false,
              docsSkill: true
            })
          })
        )
      )
      fs.writeFileSync(
        path.join(b.home, '.local', 'bin', 'agy'),
        `#!/bin/sh\ncat "$KOLOFT_AGY_START" > ${JSON.stringify(path.join(b.logs, 'start'))}\n${hangsUp ? 'kill -HUP $PPID\nsleep 1\n' : ''}cat "$KOLOFT_AGY_START" >> ${JSON.stringify(path.join(b.logs, 'start'))}\n`,
        { mode: 0o755 }
      )
      b.run()
      expect(fs.readFileSync(path.join(b.logs, 'start'), 'utf8')).toBe('START TEXTSTART TEXT')
      expect(fs.readdirSync(b.tabs).filter((n) => n.includes('.start.'))).toEqual([])
      expect(fs.existsSync(path.join(b.tabs, 'T.exit'))).toBe(!hangsUp)
    }
  )

  const claudeTabWithOwnerText = (): TabSpec =>
    spec({
      program: claudeTabProgram(
        { tabId: 'T', tmuxName: 'k-sess1', cwd: '/tmp', updateSwitches: {} },
        {
          settings: { hooks: {} },
          agentPlugin: true,
          ownerText: 'OWNER WORDS',
          claudeArgs: ['--session-id', 'sess1']
        }
      )
    })

  const claudeKeepingItsOwnerText = (b: Box, meanwhile: string): void => {
    onAMachineWherePython3CannotRun(b)
    fs.writeFileSync(
      path.join(b.home, '.local', 'bin', 'claude'),
      `#!/bin/sh
L=${JSON.stringify(b.logs)}
ls -A "$HOME/.koloft/tabs" > "$L/while-running"
o=""; prev=""
for a in "$@"; do
  [ "$prev" = --append-system-prompt ] && o="$a"
  prev="$a"
done
printf '%s' "$o" > "$L/owner"
${meanwhile}
`,
      { mode: 0o755 }
    )
  }

  // CC§5 CC§23
  it.each([
    { how: 'exits on its own', hangsUp: false },
    { how: 'is hung up on, as when Koloft ends its tmux session', hangsUp: true }
  ])(
    "a Claude Code tab's owner text is gone from the machine once claude has it, no prompt file of the tab's own is pushed, and its settings stay after claude $how, for a session claude moves to the background",
    ({ hangsUp }) => {
      const b = box(claudeTabWithOwnerText())
      claudeKeepingItsOwnerText(b, hangsUp ? 'kill -HUP $PPID\nsleep 1' : '')
      b.run()
      expect(fs.readFileSync(path.join(b.logs, 'owner'), 'utf8')).toBe(
        'KOLOFT PROMPT\n\nOWNER WORDS'
      )
      const whileRunning = fs.readFileSync(path.join(b.logs, 'while-running'), 'utf8').split('\n')
      expect(whileRunning).toContain('T.json')
      expect(whileRunning.filter((n) => /prompt|owner/.test(n))).toEqual([])
      expect(fs.readdirSync(b.tabs).filter((n) => /prompt|owner/.test(n))).toEqual([])
      expect(fs.existsSync(path.join(b.tabs, 'T.json'))).toBe(true)
      expect(fs.existsSync(path.join(b.tabs, 'T.exit'))).toBe(!hangsUp)
    }
  )

  // CC§17
  it('what goes beside a Claude Code tab’s first prompt is in the machine’s hook folder, where the prompt hook looks for it, before claude starts, and no longer among the tab’s files', () => {
    const b = onAMachineWherePython3CannotRun(
      box(
        spec({
          program: claudeTabProgram(
            {
              tabId: 'T',
              tmuxName: 'k-sess1',
              cwd: '/tmp',
              updateSwitches: {},
              besideFirstPrompt: 'THE "HANDOVER"\nof $HOME'
            },
            { settings: { hooks: {} }, claudeArgs: ['--', '/review the sidebar'] }
          )
        })
      )
    )
    const seen = path.join(b.logs, 'beside-when-claude-starts')
    fs.writeFileSync(
      path.join(b.home, '.local', 'bin', 'claude'),
      `#!/bin/sh\ncat "$HOME/.koloft/hook-sessions/T.beside-first" > ${JSON.stringify(seen)}\n`,
      { mode: 0o755 }
    )
    expect(b.run().status).toBe(0)
    expect(textOfNoticeLines(fs.readFileSync(seen, 'utf8'))).toBe('THE "HANDOVER"\nof $HOME\n\n')
    expect(fs.readdirSync(b.tabs).filter((n) => n.includes('beside'))).toEqual([])
  })

  it("when the same Claude Code tab starts again while its old claude still runs, the old one's end leaves the new launch's owner text in place", () => {
    const b = box(claudeTabWithOwnerText())
    const tabs = JSON.stringify(path.join(b.home, '.koloft', 'tabs'))
    claudeKeepingItsOwnerText(b, `printf 'NEW WORDS' > ${tabs}/T.owner.md`)
    b.run()
    expect(fs.readFileSync(path.join(b.logs, 'owner'), 'utf8')).toBe('KOLOFT PROMPT\n\nOWNER WORDS')
    expect(fs.readFileSync(path.join(b.tabs, 'T.owner.md'), 'utf8')).toBe('NEW WORDS')
  })

  it('the tab ends with the code the agent exited with inside tmux, though tmux itself always exits 0, and shows the screen the agent left when that code is not 0; one that left while its agent runs on there, as when another Koloft took the session over, ends with a code of its own that no agent’s end gives', () => {
    const failed = box(spec(), { claudeExit: 3 }).run()
    expect(failed.status).toBe(3)
    expect(failed.stdout).toMatch(/the last screen\n$/)
    const clean = box(spec()).run()
    expect(clean.status).toBe(0)
    expect(clean.stdout).not.toContain('the last screen')
    const left = box(spec()).run('attach')
    expect(left.status).toBe(LEFT_WITH_NO_ENDING_ON_THE_MACHINE_EXIT)
    expect(left.stdout).not.toContain('the last screen')
  })

  const PANES_OF_A_SESSION_TAB_OLD_STARTED =
    '"less \\$HOME/.koloft/tabs/X.shell"\n"claude --agent-id teammate"\n"sh \\"\\$HOME/.koloft/tabs/OLD.sh\\" run"\n'
  const startedByOld = (b: Box): void => {
    fs.writeFileSync(path.join(b.logs, 'pane-start-command'), PANES_OF_A_SESSION_TAB_OLD_STARTED)
    writeTabPackage(b.tabs, spec({ tabId: 'NEW' }))
  }
  const sessionGone = (b: Box): void => fs.rmSync(path.join(b.logs, 'pane-start-command'))

  // PLATFORM§35
  it('a tab that attaches, under a new tab id after a Koloft restart, to a session another tab started ends with the code and shows the screen the agent left there, read from the tab that started it, and the same again on a reconnect, as a tab that started it reads its own', () => {
    const b = box(spec({ tabId: 'OLD' }), { claudeExit: 3 })
    expect(b.run().status).toBe(3)
    startedByOld(b)
    const attached = b.runTab('NEW', 'attach')
    expect(attached.status).toBe(3)
    expect(attached.stdout).toMatch(/the last screen\n$/)
    sessionGone(b)
    const reconnected = b.runTab('NEW', 'attach')
    expect(reconnected.status).toBe(3)
    expect(reconnected.stdout).toMatch(/the last screen\n$/)
  })

  // ADR-0063
  it('a tab taken back after a Koloft restart puts the newest instructions where the hooks of the agent still running there read them, under the tab that started it, with what that agent was started with left as it was; an agent started with no such files, as a tab with a text of its own is, gets none; nothing is left beside the scripts either way', () => {
    const hooksOf = (b: Box): string => path.join(b.home, '.koloft', 'hook-sessions')
    const there = (b: Box): Record<string, string> =>
      Object.fromEntries(
        fs
          .readdirSync(hooksOf(b))
          .map((name) => [name, fs.readFileSync(path.join(hooksOf(b), name), 'utf8')])
      )
    const leftBesideTheScripts = (b: Box): string[] =>
      fs
        .readdirSync(b.tabs)
        .filter((n) => n.endsWith(LAUNCHED_WITH_SUFFIX) || n.endsWith(STANDING_SUFFIX))
    const takenBackWith = (b: Box, text: string): void => {
      startedByOld(b)
      writeTabPackage(b.tabs, spec({ tabId: 'NEW', standing: { text, resumes: 'sess1' } }))
      expect(b.runTab('NEW', 'attach').status).toBe(0)
    }
    const before = standingFiles({ text: 'the old text' })
    const now = standingFiles({ text: 'the new text' })

    const told = box(spec({ tabId: 'OLD', standing: { text: 'the old text' } }))
    expect(told.run().status).toBe(0)
    expect(there(told)).toEqual({
      [`OLD${LAUNCHED_WITH_SUFFIX}`]: before[LAUNCHED_WITH_SUFFIX],
      [`OLD${STANDING_SUFFIX}`]: before[STANDING_SUFFIX]
    })
    takenBackWith(told, 'the new text')
    expect(there(told)).toEqual({
      [`OLD${LAUNCHED_WITH_SUFFIX}`]: before[LAUNCHED_WITH_SUFFIX],
      [`OLD${STANDING_SUFFIX}`]: now[STANDING_SUFFIX]
    })
    expect(leftBesideTheScripts(told)).toEqual([])

    const ownText = box(spec({ tabId: 'OLD' }))
    fs.mkdirSync(hooksOf(ownText), { recursive: true })
    expect(ownText.run().status).toBe(0)
    takenBackWith(ownText, 'the new text')
    expect(there(ownText)).toEqual({})
    expect(leftBesideTheScripts(ownText)).toEqual([])
  })

  const liveThere = (b: Box, ...names: string[]): void =>
    fs.writeFileSync(path.join(b.logs, SESSIONS_THERE), names.map((n) => `${n}\n`).join(''))
  const agentRenames = (b: Box, to: string): void => {
    fs.writeFileSync(path.join(b.tabs, 'OLD.tmux'), to)
    liveThere(b, to)
  }
  const onTheMachine = (b: Box, cmd: string): number | null =>
    spawnSync('/bin/sh', ['-c', cmd], { env: { HOME: b.home, PATH: '/usr/bin:/bin' } }).status

  const NO_BROWSER = 'none'
  const browserNamed = async (name: string): Promise<{ address: string; server: http.Server }> => {
    const server = http.createServer()
    server.on('upgrade', (_, socket) =>
      socket.end(`HTTP/1.1 400 ${name}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
    )
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    return { address: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/${name}`, server }
  }
  const browserAt = (mcpAddress: string): Promise<string> =>
    new Promise((resolve, reject) => {
      const { port, pathname, search } = new URL(mcpAddress)
      const headers = { Connection: 'Upgrade', Upgrade: 'websocket' }
      http
        .get({ host: '127.0.0.1', port, path: pathname + search, headers }, (res) => {
          res.resume()
          resolve(res.statusCode === 503 ? NO_BROWSER : res.statusMessage!)
        })
        .on('error', reject)
    })
  const browserOfPlaywrightCli = (b: Box, startedByTab: string): string => {
    const bin = mkroot('cli')
    fs.writeFileSync(
      path.join(bin, 'node'),
      `#!/bin/sh\necho "\${PLAYWRIGHT_MCP_CDP_ENDPOINT:-/${NO_BROWSER}}"\n`,
      { mode: 0o755 }
    )
    const cliJs = path.join(
      b.home,
      '.koloft',
      PLAYWRIGHT_CLI_UNDER_KOLOFT_HOME,
      PLAYWRIGHT_CLI_JS_UNDER_ITS_FOLDER
    )
    fs.mkdirSync(path.dirname(cliJs), { recursive: true })
    fs.writeFileSync(cliJs, '')
    const said = spawnSync(
      '/bin/sh',
      ['-c', MACHINE_PLAYWRIGHT_CLI, 'playwright-cli', 'snapshot'],
      {
        encoding: 'utf8',
        env: {
          HOME: b.home,
          PATH: `${bin}:/usr/bin:/bin`,
          KOLOFT_TAB_ID: startedByTab,
          KOLOFT_TEST_PROC_NET_TCP: path.join(bin, 'no-such-table')
        }
      }
    ).stdout
    return path.basename(said.trim())
  }

  // ADR-0064
  it('the Playwright MCP and playwright-cli of a session find the Workbench browser of the tab that has the session now: the tab that started it, the new tab that took it over after a Koloft restart, the first tab again once it took it back; and a tab that lost its session to another and starts a fresh one never reaches the other tab’s browser', async () => {
    const b = box(spec({ tabId: 'OLD' }))
    const ofOld = await browserNamed('of-OLD')
    const ofNew = await browserNamed('of-NEW')
    const ofNewLater = await browserNamed('of-NEW-after-ssh-came-back')
    const write = (...files: [string, string][]): void =>
      expect(onTheMachine(b, addressFilesCmd(files))).toBe(0)
    const relay = spawn(
      process.execPath,
      [path.join(b.home, '.koloft', 'm-0000000000000000', BROWSER_RELAY_FILE), b.tabs, 'OLD'],
      { stdio: ['ignore', 'pipe', 'ignore'] }
    )
    try {
      const mcpAddress = await new Promise<string>((resolve) =>
        relay.stdout.once('data', (said) => resolve(String(said).trim()))
      )
      const found = async (): Promise<string[]> => [
        await browserAt(mcpAddress),
        browserOfPlaywrightCli(b, 'OLD')
      ]
      const both = (name: string): string[] => [name, name]

      expect(b.run().status).toBe(0)
      write(['OLD', ofOld.address])
      expect(await found()).toEqual(both('of-OLD'))

      startedByOld(b)
      b.runTab('NEW', 'attach')
      write(['NEW', ofNew.address], ['OLD', ''])
      expect(await found()).toEqual(both('of-NEW'))
      write(['NEW', ofNewLater.address])
      expect(await found()).toEqual(both('of-NEW-after-ssh-came-back'))

      b.runTab('OLD', 'attach')
      write(['OLD', ofOld.address])
      expect(await found()).toEqual(both('of-OLD'))

      b.runTab('NEW', 'attach')
      expect(await found()).toEqual(both('of-NEW-after-ssh-came-back'))
      sessionGone(b)
      write(['OLD', ''])
      expect(b.run().status).toBe(0)
      expect(await found()).toEqual(both(NO_BROWSER))
      write(['OLD', ofOld.address])
      expect(await found()).toEqual(both('of-OLD'))
    } finally {
      relay.kill('SIGKILL')
      for (const { server } of [ofOld, ofNew, ofNewLater]) server.close()
    }
  })

  const RENAMES = {
    '/clear': (b: Box, _from: string, to: string) => agentRenames(b, to),
    '/background move': (b: Box, from: string, to: string) =>
      expect(onTheMachine(b, renameSessionCmd('NEW', from, to))).toBe(0)
  }
  const ORDERS: (keyof typeof RENAMES)[][] = [
    ['/clear'],
    ['/background move'],
    ['/clear', '/background move'],
    ['/background move', '/clear']
  ]
  // PLATFORM§35 ADR-0044
  for (const renames of ORDERS)
    it(`a tab taken back after a Koloft restart reconnects, after ${renames.join(' then ')}, to the tmux session its agent runs in, whichever tab's name file the last rename wrote`, () => {
      const b = box(spec({ tabId: 'OLD' }))
      startedByOld(b)
      liveThere(b, 'k-sess1')
      expect(b.runTab('NEW', 'attach').status).toBe(LEFT_WITH_NO_ENDING_ON_THE_MACHINE_EXIT)
      renames.forEach((rename, i) => RENAMES[rename](b, `k-sess${i + 1}`, `k-sess${i + 2}`))
      b.runTab('NEW', 'attach')
      expect(b.tmux().slice(-1)).toEqual([`k-sess${renames.length + 1}`])
    })

  const resumedInTabX = (b: Box, name: string): void => {
    fs.appendFileSync(path.join(b.logs, SESSIONS_THERE), `${name}\n`)
    fs.writeFileSync(
      path.join(b.logs, `pane-start-command.${name}`),
      '"sh \\"\\$HOME/.koloft/tabs/X.sh\\" run"\n'
    )
  }
  const killThere = (
    b: Box,
    trackerName: string,
    agentStartedUnder?: string
  ): ReturnType<typeof spawnSync> =>
    spawnSync('/bin/sh', ['-c', killSessionCmd(trackerName, undefined, 'NEW', agentStartedUnder)], {
      encoding: 'utf8',
      env: { HOME: b.home, PATH: '/usr/bin:/bin' }
    })
  const sessionsLeft = (b: Box): string[] =>
    fs.readFileSync(path.join(b.logs, SESSIONS_THERE), 'utf8').split('\n').filter(Boolean)

  // ADR-0044
  it('a tab taken back after a Koloft restart never reconnects to, nor on its close ends, another tab’s session that now has the name one of its name files still holds from before a rename', () => {
    const b = box(spec({ tabId: 'OLD' }))
    startedByOld(b)
    liveThere(b, 'k-sess1')
    expect(b.runTab('NEW', 'attach').status).toBe(LEFT_WITH_NO_ENDING_ON_THE_MACHINE_EXIT)
    RENAMES['/clear'](b, 'k-sess1', 'k-sess2')
    RENAMES['/background move'](b, 'k-sess2', 'k-sess3')
    resumedInTabX(b, 'k-sess2')
    b.runTab('NEW', 'attach')
    expect(b.tmux().slice(-1)).toEqual(['k-sess3'])
    expect(killThere(b, 'k-sess1').status).toBe(0)
    expect(sessionsLeft(b)).toEqual(['k-sess2'])
  })

  // ADR-0044
  it('asked which session the agent of a tab runs in, the machine names that session under the name it has now, not the one another tab started that took its old name, and none once it ended', () => {
    const b = box(spec({ tabId: 'OLD' }))
    startedByOld(b)
    agentRenames(b, 'k-sess2')
    resumedInTabX(b, 'k-sess1')
    const startedUnder = (tabId: string): string => {
      const env = { HOME: b.home, PATH: '/usr/bin:/bin' }
      const cmd = sessionStartedUnderCmd(tabId)
      return answerOf(cmd, spawnSync('/bin/sh', ['-c', cmd], { env }).stdout)
        .toString()
        .trim()
    }
    expect(startedUnder('OLD')).toBe('sess2')
    expect(startedUnder('X')).toBe('sess1')
    fs.writeFileSync(path.join(b.logs, SESSIONS_THERE), 'k-sess1\n')
    expect(startedUnder('OLD')).toBe('')
  })

  // ADR-0044
  it('a tab that had to ask for the password first, so Koloft could not ask the machine, attaches to the session its agent moved to, also on a reconnect, and starts none; with no agent of that tab there it starts its own', () => {
    const b = box(spec({ tabId: 'OLD' }))
    startedByOld(b)
    writeTabPackage(b.tabs, spec({ tabId: 'NEW', agentStartedUnder: 'OLD' }))
    agentRenames(b, 'k-sess2')
    for (const verb of ['start', 'attach']) {
      expect(b.runTab('NEW', verb).status).toBe(LEFT_WITH_NO_ENDING_ON_THE_MACHINE_EXIT)
      expect(b.tmux().slice(-4)).toEqual(['attach', '-d', '-t', 'k-sess2'])
    }
    expect(b.tmux()).not.toContain('new-session')
    liveThere(b)
    b.runTab('NEW', 'start')
    expect(b.tmux()).toContain('new-session')
  })

  // ADR-0044
  it('a tab taken back after a Koloft restart whose agent ended while its link was down, and whose name another tab’s session took since, does not reconnect to that session but ends with its own agent’s code', () => {
    const b = box(spec({ tabId: 'OLD' }), { claudeExit: 3 })
    startedByOld(b)
    liveThere(b, 'k-sess1')
    expect(b.runTab('NEW', 'attach').status).toBe(LEFT_WITH_NO_ENDING_ON_THE_MACHINE_EXIT)
    expect(b.run().status).toBe(3)
    liveThere(b)
    resumedInTabX(b, 'k-sess1')
    const attaches = (): number => b.tmux().filter((a) => a === 'attach').length
    const attachedBefore = attaches()
    const reconnected = b.runTab('NEW', 'attach')
    expect(reconnected.status).toBe(3)
    expect(attaches()).toBe(attachedBefore)
  })

  // ADR-0044
  it.each([
    { how: 'exited on its own', killed: false },
    { how: 'was killed before it could write its code, as by a reboot', killed: true }
  ])(
    'a tab never taken back whose agent $how while its link was down, and whose name another tab’s session took since, does not reconnect to that session, and its close leaves that session running',
    ({ killed }) => {
      const b = box(spec(), { claudeExit: 3 })
      expect(b.run().status).toBe(3)
      if (killed) fs.rmSync(path.join(b.tabs, 'T.exit'))
      liveThere(b)
      resumedInTabX(b, 'k-sess1')
      const attaches = (): number => b.tmux().filter((a) => a === 'attach').length
      const attachedBefore = attaches()
      const reconnected = b.run('attach')
      if (!killed) expect(reconnected.status).toBe(3)
      expect(attaches()).toBe(attachedBefore)
      const kill = spawnSync('/bin/sh', ['-c', killSessionCmd('k-sess1', undefined, 'T')], {
        encoding: 'utf8',
        env: { HOME: b.home, PATH: '/usr/bin:/bin' }
      })
      expect(kill.stdout).toMatch(new RegExp(`\\n${LEFT_TO_ANOTHER_TAB}k-sess1\\n$`))
      expect(sessionsLeft(b)).toEqual(['k-sess1'])
    }
  )

  // ADR-0044
  it('closing a tab, after its agent renamed its tmux session and before Koloft learned the new name, ends that session even where tmux does not say which tab started it', () => {
    const b = box(spec())
    liveThere(b, 'k-sess2')
    fs.writeFileSync(path.join(b.tabs, 'T.tmux'), 'k-sess2')
    const kill = spawnSync('/bin/sh', ['-c', killSessionCmd('k-sess1', undefined, 'T')], {
      encoding: 'utf8',
      env: { HOME: b.home, PATH: '/usr/bin:/bin' }
    })
    expect(kill.status).toBe(0)
    expect(sessionsLeft(b)).toEqual([])
  })

  // ADR-0044
  it('closing a tab taken back after a Koloft restart, after its agent renamed its tmux session and before Koloft learned the new name, ends that session under the name the agent wrote', () => {
    const b = box(spec({ tabId: 'OLD' }))
    startedByOld(b)
    liveThere(b, 'k-sess1')
    expect(b.runTab('NEW', 'attach').status).toBe(LEFT_WITH_NO_ENDING_ON_THE_MACHINE_EXIT)
    agentRenames(b, 'k-sess2')
    const kill = killThere(b, 'k-sess1')
    expect(kill.status).toBe(0)
    expect(kill.stdout).toMatch(/k-sess2$/)
    expect(sessionsLeft(b)).toEqual([])
  })

  // ADR-0044
  it('closing a tab taken back after a Koloft restart before it ever reconnected ends its own agent, but neither another tab’s session that took its name nor the conversation its old agent went on to, which may be open in another tab', () => {
    const b = box(spec({ tabId: 'OLD' }))
    startedByOld(b)
    liveThere(b, 'k-sess1')
    const underItsOwnName = killThere(b, 'k-sess1', 'OLD')
    expect(underItsOwnName.status).toBe(0)
    expect(underItsOwnName.stdout).toMatch(/k-sess1$/)
    expect(sessionsLeft(b)).toEqual([])

    agentRenames(b, 'k-sess2')
    resumedInTabX(b, 'k-sess1')
    expect(killThere(b, 'k-sess1', 'OLD').stdout).toMatch(
      new RegExp(`\\n${LEFT_TO_ANOTHER_TAB}k-sess1\\n$`)
    )
    expect(sessionsLeft(b)).toEqual(['k-sess2', 'k-sess1'])
  })

  // ADR-0044
  it('closing a tab taken back after a Koloft restart that found its old agent gone and started a new one leaves a session its old tab id started, as the machine says the tab has its own', () => {
    const b = box(spec({ tabId: 'OLD' }))
    startedByOld(b)
    liveThere(b)
    b.runTab('NEW', 'start')
    expect(b.tmux()).toContain('new-session')
    liveThere(b, 'k-sess1')
    expect(killThere(b, 'k-sess1', 'OLD').stdout).toMatch(
      new RegExp(`\\n${LEFT_TO_ANOTHER_TAB}k-sess1\\n$`)
    )
    expect(sessionsLeft(b)).toEqual(['k-sess1'])
  })

  // ADR-0044
  it('closing a tab whose tracker still holds the name its agent left, which another tab’s session has taken since, ends its own agent’s session and leaves the other tab’s', () => {
    const b = box(spec({ tabId: 'OLD' }))
    startedByOld(b)
    liveThere(b, 'k-sess1')
    expect(b.runTab('NEW', 'attach').status).toBe(LEFT_WITH_NO_ENDING_ON_THE_MACHINE_EXIT)
    agentRenames(b, 'k-sess2')
    resumedInTabX(b, 'k-sess1')
    const kill = killThere(b, 'k-sess1')
    expect(kill.status).toBe(0)
    expect(kill.stdout).toMatch(/k-sess2$/)
    expect(sessionsLeft(b)).toEqual(['k-sess1'])
  })

  // ADR-0044
  it('closing a tab whose tracker still holds the name its agent left, which another tab’s session has taken since, ends the session under the name the agent wrote and says which name it left to the other tab', () => {
    const b = box(spec())
    liveThere(b, 'k-sess2')
    fs.writeFileSync(path.join(b.tabs, 'T.tmux'), 'k-sess2')
    resumedInTabX(b, 'k-sess1')
    const kill = spawnSync('/bin/sh', ['-c', killSessionCmd('k-sess1', undefined, 'T')], {
      encoding: 'utf8',
      env: { HOME: b.home, PATH: '/usr/bin:/bin' }
    })
    expect(kill.status).toBe(0)
    expect(kill.stdout).toMatch(new RegExp(`\\n${LEFT_TO_ANOTHER_TAB}k-sess1\\nk-sess2$`))
    expect(sessionsLeft(b)).toEqual(['k-sess1'])
  })

  // PLATFORM§35 ADR-0044 AGY§11
  it('an Antigravity tab taken back after a Koloft restart, whose agent then moved to a new conversation, reconnects to the tmux session its agent runs in', () => {
    const agyTabOf = (tabId: string, tmuxName: string): TabSpec => {
      const program = agyTab({
        tabId,
        account: 'a',
        args: [],
        apiToken: 'x',
        settings: '{}',
        hooks: '{}',
        koloftSkill: false,
        docsSkill: true
      })
      return spec({ tabId, tmuxName, program: { ...program, files: {} } })
    }
    const b = box(agyTabOf('OLD', 'k-conv1'))
    fs.writeFileSync(path.join(b.logs, 'pane-start-command'), PANES_OF_A_SESSION_TAB_OLD_STARTED)
    writeTabPackage(b.tabs, agyTabOf('NEW', 'k-conv1'))
    liveThere(b, 'k-conv1')
    expect(b.runTab('NEW', 'attach').status).toBe(LEFT_WITH_NO_ENDING_ON_THE_MACHINE_EXIT)
    agentRenames(b, 'k-conv2')
    b.runTab('NEW', 'attach')
    expect(b.tmux().slice(-1)).toEqual(['k-conv2'])
  })

  // PLATFORM§35 PLATFORM§75
  it('a tab taken back after a Koloft restart whose link drops while its agent ends still ends, once it reconnects, with that agent’s code and screen, though its tmux session is gone by then', () => {
    const b = box(spec({ tabId: 'OLD' }), { claudeExit: 3 })
    startedByOld(b)
    expect(b.runTab('NEW', 'attach').status).toBe(LEFT_WITH_NO_ENDING_ON_THE_MACHINE_EXIT)
    expect(b.run().status).toBe(3)
    sessionGone(b)
    const reconnected = b.runTab('NEW', 'attach')
    expect(reconnected.status).toBe(3)
    expect(reconnected.stdout).toMatch(/the last screen\n$/)
  })

  // PLATFORM§35
  it('a start that lands on a session another tab started, still running there, ends with that agent’s code and screen', () => {
    const b = box(spec({ tabId: 'OLD' }), { claudeExit: 3 })
    expect(b.run().status).toBe(3)
    startedByOld(b)
    fs.writeFileSync(path.join(b.logs, 'running'), '')
    const started = b.runTab('NEW')
    expect(started.status).toBe(3)
    expect(started.stdout).toMatch(/the last screen\n$/)
  })

  it('a start that found the session another tab started, which then ended before tmux ran this tab’s own agent, ends with its own agent’s code and no earlier screen', () => {
    const b = box(spec({ tabId: 'OLD' }), { claudeExit: 3 })
    expect(b.run().status).toBe(3)
    startedByOld(b)
    fs.writeFileSync(path.join(b.home, '.local', 'bin', 'claude'), '#!/bin/sh\nexit 0\n')
    const started = b.runTab('NEW')
    expect(started.status).toBe(0)
    expect(started.stdout).not.toContain('the last screen')
  })

  it('a tab started again in place, after it followed another tab’s session and left it before that agent ended, never takes that agent’s ending as its own', () => {
    const b = box(spec({ tabId: 'OLD' }), { claudeExit: 3 })
    startedByOld(b)
    expect(b.runTab('NEW', 'attach').status).toBe(LEFT_WITH_NO_ENDING_ON_THE_MACHINE_EXIT)
    expect(b.run().status).toBe(3)
    sessionGone(b)
    fs.writeFileSync(path.join(b.logs, 'running'), '')
    const again = b.runTab('NEW')
    expect(again.status).toBe(LEFT_WITH_NO_ENDING_ON_THE_MACHINE_EXIT)
    expect(again.stdout).not.toContain('the last screen')
  })

  it('an agent that exits 255 ends the tab with 254, since 255 from ssh means the link broke and the tab would reconnect', () => {
    expect(box(spec(), { claudeExit: 255 }).run().status).toBe(254)
  })

  // CC§4 PLATFORM§35
  it("a reconnect turns on the pane title and the agent's status passthrough for a tmux started by an older Koloft, attaches to the running session and installs nothing", () => {
    const b = box(spec())
    const res = b.run('attach')
    expect(res.status).toBe(LEFT_WITH_NO_ENDING_ON_THE_MACHINE_EXIT)
    expect(b.tmux()).toEqual([
      ...['-L', 'koloft', 'list-panes', '-s', '-t', '=k-sess1:', '-F', '#{pane_start_command}'],
      ...['-L', 'koloft', 'show-environment', '-t', 'k-sess1', 'KOLOFT_TAB_PASS'],
      ...['-L', 'koloft', 'set', '-gq', 'set-titles', 'on', ';'],
      ...['set', '-gq', 'set-titles-string', '#{pane_title}', ';'],
      ...['set', '-gq', 'allow-passthrough', 'on'],
      ...['-L', 'koloft', '-u', 'attach', '-d', '-t', 'k-sess1']
    ])
    expect(b.ensured()).toBe(false)
  })

  const sourced = (b: Box): string => fs.readFileSync(path.join(b.logs, 'sourced'), 'utf8')
  const passFilesLeft = (b: Box): string[] =>
    fs.readdirSync(b.tabs).filter((n) => /\.(pass|keys)$/.test(n))
  const keyedAs = (id: string): string =>
    `set-environment -t k-sess1 KOLOFT_TAB_ID ${id}\nset-environment -t k-sess1 KOLOFT_TAB_PASS ${passOf(id)}\n`
  const holdingAPass = (b: Box): void => fs.writeFileSync(path.join(b.logs, 'keyed'), '')

  it("a start puts the tab's id and KOLOFT_TAB_PASS into the agent's environment and its new tmux session's, through a file that is gone afterwards; a start or reconnect that lands on a running tmux session holding a pass hands it the new ones the same way", () => {
    const started = box(spec())
    expect(started.run().status).toBe(0)
    expect(sourced(started)).toBe(keyedAs('T'))
    expect(started.env().KOLOFT_TAB_PASS).toBe(passOf('T'))
    expect(passFilesLeft(started)).toEqual([])
    for (const [mode, endsWith] of [
      ['attach', LEFT_WITH_NO_ENDING_ON_THE_MACHINE_EXIT],
      ['start', 0]
    ] as const) {
      const running = box(spec())
      holdingAPass(running)
      expect(running.run(mode).status).toBe(endsWith)
      expect(sourced(running)).toContain(keyedAs('T'))
      expect(passFilesLeft(running)).toEqual([])
    }
  })

  it('a start still hands the agent its pass when, while its tool was being set up, another tab sent to the machine swept every pass file away', () => {
    const s = spec()
    const b = box({
      ...s,
      program: {
        ...s.program,
        beforeTmux: `rm -f "$HOME/.koloft/tabs/"*.pass\n${s.program.beforeTmux}`
      }
    })
    expect(b.run().status).toBe(0)
    expect(b.env().KOLOFT_TAB_PASS).toBe(passOf('T'))
  })

  it('a reconnect to a running tmux session that holds no pass, as one an older Koloft started, gives it none, so it is still that old session the next time Koloft asks', () => {
    const b = box(spec())
    expect(b.run('attach').status).toBe(LEFT_WITH_NO_ENDING_ON_THE_MACHINE_EXIT)
    expect(fs.existsSync(path.join(b.logs, 'sourced'))).toBe(false)
    expect(passFilesLeft(b)).toEqual([])
  })

  const withAccount = (over: Parameters<typeof spec>[0] = {}): TabSpec =>
    spec({ env: accountEnv('oauth', 'bravo', 'sk-ant-oat01-held'), ...over })
  const accountFileLeft = (b: Box): boolean => fs.existsSync(path.join(b.tabs, 'T.env'))

  it('a start that stops before tmux, as when its tool cannot be set up or its folder is gone, leaves no pass file, no account file and no file of its first message on the machine', () => {
    const firstMessageFilesLeft = (b: Box): string[] =>
      fs.readdirSync(b.tabs).filter((n) => n.includes('first'))
    const noTool = box(withAccount({ firstPrompt: 'fix it' }), { ensureExit: 7 })
    expect(firstMessageFilesLeft(noTool)).toHaveLength(1)
    expect(noTool.run().status).toBe(7)
    expect(passFilesLeft(noTool)).toEqual([])
    expect(accountFileLeft(noTool)).toBe(false)
    expect(firstMessageFilesLeft(noTool)).toEqual([])
    const gone = path.join(mkroot('gone'), 'gone')
    const noFolder = box(withAccount({ cwd: gone, firstPrompt: 'fix it' }))
    expect(noFolder.run().status).toBe(3)
    expect(accountFileLeft(noFolder)).toBe(false)
    expect(firstMessageFilesLeft(noFolder)).toEqual([])
  })

  it("a start keeps the account's key out of every file, and out of the environment of the machine's setup it runs before tmux, so a link cut meanwhile leaves it nowhere; the agent inside tmux still gets it, through a stand-in terminal too", () => {
    for (const args of [[], ['start', '120', '40']]) {
      const b = box(withAccount())
      expect(b.run(...args).status).toBe(0)
      expect(fs.readFileSync(path.join(b.logs, 'ensure-env'), 'utf8')).not.toContain(
        'sk-ant-oat01-held'
      )
      expect(fs.readFileSync(path.join(b.logs, 'ensure-tab-files'), 'utf8')).not.toContain('T.env')
      expect(b.env().CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-oat01-held')
      expect(accountFileLeft(b)).toBe(false)
    }
  })

  it('a reconnect leaves the account file of a start whose tmux script has not read it yet in place for that script; a start that lands on a tmux session already running, whose script will never read it, leaves no account file there while attached', () => {
    const reconnect = box(withAccount())
    expect(reconnect.run('attach').status).toBe(LEFT_WITH_NO_ENDING_ON_THE_MACHINE_EXIT)
    expect(
      fs.readFileSync(path.join(reconnect.logs, 'tab-files-while-attached'), 'utf8')
    ).toContain('T.env')
    const landed = box(withAccount())
    fs.writeFileSync(path.join(landed.logs, 'running'), '')
    expect(landed.run().status).toBe(LEFT_WITH_NO_ENDING_ON_THE_MACHINE_EXIT)
    const whileAttached = fs.readFileSync(
      path.join(landed.logs, 'tab-files-while-attached'),
      'utf8'
    )
    expect(whileAttached).not.toContain('T.env')
    expect(whileAttached).not.toContain('T.pass')
    expect(accountFileLeft(landed)).toBe(false)
  })

  it('a tab that names a tool for the machine to set up first hands that name to ensure.sh, and refuses a name that would not stay one plain word on that script line', () => {
    const s = spec()
    const naming = (ensureTool: string): TabSpec => ({
      ...s,
      program: { ...s.program, ensureTool }
    })
    expect(tabScript(naming('some-tool'))).toContain('sh "$M/ensure.sh" some-tool || exit $?')
    expect(() => tabScript(naming('some-tool; rm -rf "$HOME"'))).toThrow('unsafe')
  })

  it("on a machine whose ssh gives the command no terminal, a start and a reconnect each run inside a stand-in terminal of the tab's size, where tmux can open", () => {
    const b = box(spec())
    expect(b.run('start', '120', '40').status).toBe(0)
    expect(b.standIn().join(' ')).toContain('stty cols 120 rows 40')
    expect(b.tmux().join(' ')).toContain('new-session -d -P -F #{session_id} -s k-sess1')
    expect(b.env().TERM).toBe('xterm-256color')

    b.run('attach', '90', '30')
    expect(b.standIn().join(' ')).toContain('stty cols 90 rows 30')
    expect(b.tmux().slice(-7)).toEqual(['-L', 'koloft', '-u', 'attach', '-d', '-t', 'k-sess1'])
  })

  it("clears the tab's leftover hook reports, the level its status line last showed and its tmux name before starting, since tab ids are reused across Koloft runs and a close ends the session that name file names, but not on a reconnect", () => {
    const b = box(spec())
    const hooks = path.join(b.home, '.koloft', 'hook-sessions')
    fs.mkdirSync(hooks, { recursive: true })
    fs.mkdirSync(path.join(b.home, '.koloft', 'tabs'), { recursive: true })
    const stale = [
      path.join(hooks, 'T.json'),
      path.join(hooks, 'T.status.jsonl'),
      path.join(hooks, 'T.level'),
      path.join(b.home, '.koloft', 'tabs', 'T.tmux')
    ]
    for (const f of stale) fs.writeFileSync(f, '{"event":"end"}\n')
    expect(b.run().status).toBe(0)
    expect(stale.filter((f) => fs.existsSync(f))).toEqual([])

    for (const f of stale) fs.writeFileSync(f, '{"event":"start"}\n')
    b.run('attach')
    expect(stale.filter((f) => !fs.existsSync(f))).toEqual([])
  })

  // CC§10
  it("skips claude's first-run login page when Koloft brought the login", () => {
    const withLogin = (): TabSpec => spec({ env: accountEnv('oauth', 'bravo', 'sk-ant-oat01-x') })
    const cj = (b: Box): string => path.join(b.home, '.claude.json')

    const fresh = box(withLogin())
    expect(fresh.run().status).toBe(0)
    expect(JSON.parse(fs.readFileSync(cj(fresh), 'utf8'))).toEqual({ hasCompletedOnboarding: true })

    const used = box(withLogin())
    fs.writeFileSync(cj(used), '{\n  "numStartups": 3,\n  "userID": "u1"\n}\n')
    expect(used.run().status).toBe(0)
    expect(JSON.parse(fs.readFileSync(cj(used), 'utf8'))).toEqual({
      hasCompletedOnboarding: true,
      numStartups: 3,
      userID: 'u1'
    })
    expect(fs.existsSync(cj(used) + '.koloft-bak')).toBe(false)

    const own = box(spec())
    expect(own.run().status).toBe(0)
    expect(fs.existsSync(cj(own))).toBe(false)
  })

  // CC§9 ADR-0026
  it('a tab told to trust its folder writes the trust under the real path with the node ensure.sh brought, keeping what .claude.json had, even for a repo inside a trusted folder, since trust stops at the repo top; a tab not told to leaves it alone', () => {
    const parent = mkroot('trust')
    const repo = path.join(parent, 'repo')
    fs.mkdirSync(path.join(repo, '.git'), { recursive: true })
    const real = fs.realpathSync(repo)
    const seeded = JSON.stringify({
      numStartups: 3,
      projects: { [path.dirname(real)]: { hasTrustDialogAccepted: true } }
    })
    const cj = (b: Box): string => path.join(b.home, '.claude.json')
    const trusting = box(spec({ cwd: repo, trustFolder: true }), { ensureBringsNode: true })
    fs.writeFileSync(cj(trusting), seeded)
    expect(trusting.run().status).toBe(0)
    expect(JSON.parse(fs.readFileSync(cj(trusting), 'utf8'))).toEqual({
      numStartups: 3,
      projects: {
        [path.dirname(real)]: { hasTrustDialogAccepted: true },
        [real]: { hasTrustDialogAccepted: true }
      }
    })
    expect(trusting.claudeCalls()).toHaveLength(1)

    const plain = box(spec({ cwd: repo }), { ensureBringsNode: true })
    fs.writeFileSync(cj(plain), seeded)
    expect(plain.run().status).toBe(0)
    expect(fs.readFileSync(cj(plain), 'utf8')).toBe(seeded)
  })

  // CC§18 ADR-0026
  it('a tab that hands claude a picture folder trusts that very folder under its real path; a tab that hands none leaves .claude.json alone', () => {
    const pictures = path.join(mkroot('pictures'), 'element-picks')
    fs.mkdirSync(pictures)
    const claudeJsonAfter = (pictureFolder?: string): string => {
      const b = box(spec({ pictureFolder }), { ensureBringsNode: true })
      expect(b.run().status).toBe(0)
      const cj = path.join(b.home, '.claude.json')
      return fs.existsSync(cj) ? fs.readFileSync(cj, 'utf8') : ''
    }

    expect(claudeJsonAfter()).toBe('')
    expect(JSON.parse(claudeJsonAfter(pictures))).toEqual({
      projects: { [fs.realpathSync(pictures)]: { hasTrustDialogAccepted: true } }
    })
  })

  // CC§10
  // CC§7
  it("warms claude's server-side settings once, with the account and never the machine's own key, which claude would take over the account's, and with the account's key in no file meanwhile, on a machine that has never run it", () => {
    const b = box(spec({ env: accountEnv('oauth', 'bravo', 'sk-ant-oat01-warm') }))
    const res = b.run()

    expect(res.status).toBe(0)
    expect(res.stdout).toContain('first run on this machine')
    expect(b.claudeCalls()[0]).toEqual(['-p', 'ok', '--max-turns', '1'])
    expect(b.claudeCalls()).toHaveLength(2)
    expect(b.order()[0]).toMatch(/^claude /)
    expect(b.order().find((l) => l.includes('new-session'))).toBeTruthy()
    expect(b.order().findIndex((l) => l.startsWith('claude '))).toBeLessThan(
      b.order().findIndex((l) => l.includes('new-session'))
    )
    expect(b.envAt(1).CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-oat01-warm')
    expect(b.envAt(1).ANTHROPIC_API_KEY).toBeUndefined()
    expect(b.envAt(1).ANTHROPIC_AUTH_TOKEN).toBeUndefined()
    expect(b.tabEnvSeenAt(1)).toBe(false)
    expect(b.envAt(2).CLAUDE_CODE_OAUTH_TOKEN).toBe('sk-ant-oat01-warm')
    expect(fs.existsSync(path.join(b.tabs, 'T.env'))).toBe(false)
  })

  it('does not warm settings a second time on a machine that already has them', () => {
    const b = box(spec({ env: accountEnv('oauth', 'bravo', 'sk-ant-oat01-warm') }))
    fs.writeFileSync(
      path.join(b.home, '.claude.json'),
      '{"hasCompletedOnboarding":true,"cachedGrowthBookFeatures":{}}\n'
    )
    const res = b.run()
    expect(res.status).toBe(0)
    expect(res.stdout).not.toContain('first run on this machine')
    expect(b.claudeCalls()).toHaveLength(1)
    expect(b.claudeCalls()[0]).toContain('--settings')
  })

  it('with the balancer off there is no account to warm settings with', () => {
    const b = box(spec())
    const res = b.run()
    expect(res.status).toBe(0)
    expect(res.stdout).not.toContain('first run on this machine')
    expect(b.claudeCalls()).toHaveLength(1)
  })

  // CC§7
  describe('keeps an Anthropic key saved by /login on the machine from a custom gateway account', () => {
    const LAST_THAT_SENDS_THE_SAVED_KEY = '2.1.352'
    const FIRST_THAT_KEEPS_IT = '2.1.353'
    const GATEWAY_KEY = 'gateway-key-fixture'
    const GATEWAY_URL = 'https://gateway.test/api'

    const onTheGateway = (tabId: string): TabSpec =>
      spec({
        tabId,
        onAGateway: true,
        env: accountEnv('custom', 'glm', GATEWAY_KEY, { baseUrl: GATEWAY_URL }),
        settings: machineHookSettings(tabId, '$HOME/.koloft/m-0000000000000000', false, false)
      })

    const machineWith = (version: string, update: WhatItsUpdateDoes): Box => {
      const b = box(onTheGateway('T'))
      fs.writeFileSync(
        path.join(b.home, '.koloft', 'm-0000000000000000', 'hook.sh'),
        '#!/bin/sh\nexit 0\n',
        { mode: 0o755 }
      )
      b.claude.is(version, update)
      return b
    }

    const claudeRanOn = (b: Box): string[] =>
      b
        .order()
        .filter((line) => line.startsWith('claude '))
        .map((line) => (line.includes('--settings') ? 'the session' : line))

    const start = (
      version: string,
      update: WhatItsUpdateDoes
    ): { b: Box; res: TabRun; claudeRan: string[] } => {
      const b = machineWith(version, update)
      const res = b.run()
      return { b, res, claudeRan: claudeRanOn(b) }
    }
    const WARM_UP = 'claude -p ok --max-turns 1'
    const told = (b: Box, source: StartSource): Promise<string[]> =>
      toldByTheStartHooks(settingsHandedToClaude(b), source, b.env())

    it('an older Claude Code there is updated before the first-run warm-up and the session, saying why and without the gateway’s address or token, and then the session gets the settings for the new one, which name the Interrupt hook, and there is nothing more to tell', async () => {
      const { b, res, claudeRan } = start(LAST_CLAUDE_WITHOUT_THE_INTERRUPT_HOOK, {
        liftsItTo: FIRST_THAT_KEEPS_IT
      })
      expect(claudeRan).toEqual([UPDATE_CALL, WARM_UP, 'the session'])
      expect(hooksNamedToClaude(b)).toContain('Interrupt')
      expect(res.stderr).toMatch(/gateway.*Anthropic key.*updating/i)
      expect(b.claude.envOfItsUpdate()).toContain('PATH=')
      expect(b.claude.envOfItsUpdate()).not.toContain(GATEWAY_KEY)
      expect(b.claude.envOfItsUpdate()).not.toContain(GATEWAY_URL)
      expect(b.env().ANTHROPIC_AUTH_TOKEN).toBe(GATEWAY_KEY)
      expect(await told(b, 'startup')).toEqual([])
    })

    it('when that update fails, the session starts all the same, with settings that do not name the Interrupt hook this old one lacks, and as it starts or resumes, not after /clear, Claude shows once that the saved key goes out too and how to stop it', async () => {
      const { b, res, claudeRan } = start(LAST_CLAUDE_WITHOUT_THE_INTERRUPT_HOOK, 'fails')
      expect(res.status).toBe(0)
      expect(hooksNamedToClaude(b)).not.toContain('Interrupt')
      expect(claudeRan).toEqual([UPDATE_CALL, WARM_UP, 'the session'])
      expect(b.env().ANTHROPIC_AUTH_TOKEN).toBe(GATEWAY_KEY)
      for (const source of ['startup', 'resume'] as const) {
        const said = await told(b, source)
        expect(said).toHaveLength(1)
        expect(said[0]).toMatch(/gateway.*Anthropic key.*claude auth logout.*restart/i)
      }
      expect(await told(b, 'clear')).toEqual([])
    })

    it('a tab that looks just as the mark of another tab’s running update is being written waits for that update, and starts on the new one with no second update and nothing to tell', async () => {
      const b = machineWith(LAST_THAT_SENDS_THE_SAVED_KEY, {
        liftsItTo: FIRST_THAT_KEEPS_IT,
        afterStartsWaiting: 2
      })
      writeTabPackage(b.tabs, onTheGateway('OTHER'))
      const other = b.openTab('OTHER')
      const otherIsClosed = new Promise((resolve) => other.on('close', resolve))
      await vi.waitFor(() => expect(b.claude.startsThatWaited()).toBe(1), 10_000)
      other.kill('SIGKILL')
      await otherIsClosed
      theUpdateMarkIsCaughtBetweenEmptiedAndWritten(b.home)

      expect(b.run().status).toBe(0)
      expect(claudeRanOn(b)).toEqual([UPDATE_CALL, WARM_UP, 'the session'])
      expect(await told(b, 'startup')).toEqual([])
    }, 60_000)
  })

  // CC§1
  it("tells the hook to rename the tmux session after claude's own id, which an in-TUI /clear changes", () => {
    expect(claudeEnvOf(spec()).KOLOFT_TMUX_FOLLOW).toBe('1')
  })

  it('a machine that could not be prepared never reaches tmux', () => {
    const b = box(spec(), { ensureExit: 4 })
    const res = b.run()
    expect(res.status).toBe(4)
    expect(b.tmux()).toEqual([])
  })

  it('with the balancer off nothing about an account is sent', () => {
    const b = box(spec({ accountLine: 'koloft: this machine’s own login' }))
    const res = b.run()
    expect(res.status).toBe(0)
    expect(res.stdout).toContain('own login')
    const env = b.env()
    for (const k of Object.keys(env)) expect(k).not.toMatch(/^ANTHROPIC_|^CLAUDE_CODE_OAUTH/)
    expect(env.ANT_ACCOUNT).toBeUndefined()
    expect(fs.existsSync(path.join(b.tabs, 'T.env'))).toBe(false)
  })

  // CC§9
  it("hands claude a job's name word for word, quotes and shell syntax included, and refuses a session name the shell could read as syntax", () => {
    const args = ['--session-id', 'sess1', '--name', "Bob's nightly; echo $HOME"]
    const b = box(spec({ claudeArgs: args }))
    expect(b.run().status).toBe(0)
    expect(b.argv().slice(-args.length)).toEqual(args)
    expect(() => tabScript(spec({ tmuxName: "k-'; id #" }))).toThrow()
  })

  // ADR-0071
  describe('types the first message of a session into the agent there', () => {
    const agyWithFirstMessage = (firstMessage: string): TabSpec =>
      spec({
        tmuxName: 'm-T-t',
        program: agyTab({
          tabId: 'T',
          account: 'work',
          args: [],
          firstMessage,
          apiToken: 'x',
          settings: '{}',
          hooks: '{}',
          koloftSkill: false,
          docsSkill: true
        })
      })
    const AGY_LOG = '.koloft/hook-sessions/T.agy.jsonl'
    const agyTitle = (agentState: string): string =>
      `echo '{"conversation_id":"","agent_state":"${agentState}"}' >> "$HOME/${AGY_LOG}"`
    const reports = (state: string): string =>
      `printf '\\033]7501;state=${state}:app=claude-code\\007'`
    const AGENTS = {
      claude: {
        program: 'claude',
        relayed: false,
        tab: (firstPrompt: string) => spec({ firstPrompt }),
        asksSomethingFirst: ':',
        showsItsBox: `echo '{"event":"start"}' > "$HOME/.koloft/hook-sessions/T.json"`
      },
      'claude where a company turned its hooks off': {
        program: 'claude',
        relayed: true,
        tab: (firstPrompt: string) => spec({ firstPrompt }),
        asksSomethingFirst: reports('blocked'),
        showsItsBox: reports('idle')
      },
      agy: {
        program: 'agy',
        relayed: false,
        tab: agyWithFirstMessage,
        asksSomethingFirst: `${agyTitle('initializing')}; ${agyTitle('authenticating')}`,
        showsItsBox: agyTitle('idle')
      }
    }

    const AGENTS_THIS_MAC_CAN_RUN = (Object.keys(AGENTS) as (keyof typeof AGENTS)[]).filter(
      (name) => PYTHON_WITH_PTY || !AGENTS[name].relayed
    )

    interface Started {
      b: Box
      reachedItBeforeItsBoxShowed: string[]
      tabFilesOnceSent: string[]
    }
    const WATCHER_LOOKED_IN_VAIN_TIMES = 3
    const QUITS = 'quits'
    const IS_HUNG_UP_ON = 'is hung up on, as when its tab is closed,'
    const WHAT_HAPPENS_AT_THE_QUESTION: Record<string, string> = {
      [QUITS]: 'exit 0',
      [IS_HUNG_UP_ON]: `kill -HUP $(ps -A -o pid=,ppid= | awk -v p=$PPID -v me=$$ '$2 == p && $1 != me { print $1 }') $PPID; exit 0`
    }
    const AGENT_LOOKS_AGAIN_TIMES = 300

    function startAnAgentThatAsksSomethingFirst(
      name: keyof typeof AGENTS,
      message: string,
      { atTheQuestion = 'is answered', tmuxRefusesOnce = '' } = {}
    ): Started {
      const agent = AGENTS[name]
      const b = box(agent.tab(message))
      if (!agent.relayed) onAMachineWherePython3CannotRun(b)
      if (tmuxRefusesOnce) fs.writeFileSync(path.join(b.logs, REFUSED_ONCE), tmuxRefusesOnce)
      const bin = path.join(b.home, '.local', 'bin')
      if (atTheQuestion === IS_HUNG_UP_ON)
        fs.symlinkSync(PLAINEST_SHELL_THE_LINE_MUST_SURVIVE, path.join(bin, 'sh'))
      const write = (program: string, script: string): void =>
        fs.writeFileSync(path.join(bin, program), `#!/bin/sh\n${script}`, { mode: 0o755 })
      write('sleep', `echo "$1" >> ${JSON.stringify(b.logs)}/slept\nexec /bin/sleep "$1"\n`)
      write(
        agent.program,
        `[ "$1" = --version ] && exit 0
cd ${JSON.stringify(b.logs)}
env > env
printf '%s\\n' "$@" > argv
mkdir -p "$HOME/.koloft/hook-sessions"
${agent.asksSomethingFirst}
: >> slept
looks=$(wc -l < slept)
waits_until() { n=0; until eval "$1"; do n=$((n + 1)); [ $n -lt ${AGENT_LOOKS_AGAIN_TIMES} ] || exit 1; /bin/sleep 0.05; done; }
waits_until '[ "$(wc -l < slept)" -ge $((looks + ${WATCHER_LOOKED_IN_VAIN_TIMES})) ] || [ -n "$(ls ${INPUT_BOX})" ]'
ls ${INPUT_BOX} > before-its-box-showed
${WHAT_HAPPENS_AT_THE_QUESTION[atTheQuestion] ?? agent.showsItsBox}
waits_until 'grep -qx Enter ${INPUT_BOX}/*.key 2>/dev/null'
ls -A "$HOME/.koloft/tabs" > tab-files-once-sent
`
      )
      const { status } = b.run()
      if (atTheQuestion !== IS_HUNG_UP_ON) expect(status).toBe(0)
      const names = (file: string): string[] => {
        const at = path.join(b.logs, file)
        return fs.existsSync(at) ? fs.readFileSync(at, 'utf8').split('\n').filter(Boolean) : []
      }
      return {
        b,
        reachedItBeforeItsBoxShowed: names('before-its-box-showed'),
        tabFilesOnceSent: names('tab-files-once-sent')
      }
    }
    const firstMessageFiles = (names: string[]): string[] => names.filter((n) => /first/.test(n))
    const wordsOf = (b: Box): string =>
      b
        .reachedItsInputBox()
        .flatMap(({ how, text }) => (how === 'key' ? [] : [text]))
        .join('')
    const keysOf = (b: Box): string[] =>
      b.reachedItsInputBox().flatMap(({ how, text }) => (how === 'key' ? [text] : []))

    const LONG = Array.from(
      { length: 30 },
      (_, i) => `${i}. 把侧栏的宽度改好 "quoted" $HOME \`id\` 🙂\n`
    ).join('')

    it.each(AGENTS_THIS_MAC_CAN_RUN)(
      '%s gets it once, only after a sign of its own that its input box is there, and then Enter; its words are in no command line of the agent or of tmux, nor in the agent’s environment or the start script, and their files are gone by the time it is sent',
      async (name) => {
        const SECRET = 'do not show this to others'
        const { b, reachedItBeforeItsBoxShowed, tabFilesOnceSent } =
          startAnAgentThatAsksSomethingFirst(name, SECRET)
        expect(reachedItBeforeItsBoxShowed).toEqual([])
        expect(wordsOf(b).trimEnd()).toBe(SECRET)
        expect(b.reachedItsInputBox().at(-1)).toEqual({ how: 'key', text: 'Enter' })
        expect(keysOf(b)).toEqual(['Enter'])
        expect(tabFilesOnceSent).toContain('T.sh')
        expect(firstMessageFiles(tabFilesOnceSent)).toEqual([])
        for (const seen of [
          b.argv().join(' '),
          b.tmux().join(' '),
          JSON.stringify(b.env()),
          fs.readFileSync(path.join(b.tabs, 'T.sh'), 'utf8')
        ])
          expect(seen).not.toContain(SECRET)
        if (AGENTS[name].relayed)
          expect(Object.keys(b.env())).not.toContain(FILE_THAT_TELLS_THE_FIRST_IDLE_ENV)
        await vi.waitFor(
          () => expect(fs.readdirSync(b.tabs)).not.toContain('T.idle'),
          A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
        )
      }
    )

    it.each([
      ...AGENTS_THIS_MAC_CAN_RUN.map((name) => ({ name, atTheQuestion: QUITS })),
      ...(['claude', 'agy'] as const).map((name) => ({ name, atTheQuestion: IS_HUNG_UP_ON }))
    ])(
      '$name that $atTheQuestion at a question it asks before its input box is there gets none of it, and the files of the message go',
      async ({ name, atTheQuestion }) => {
        const { b } = startAnAgentThatAsksSomethingFirst(name, 'fix it', { atTheQuestion })
        await vi.waitFor(
          () => expect(firstMessageFiles(fs.readdirSync(b.tabs))).toEqual([]),
          A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
        )
        expect(b.reachedItsInputBox()).toEqual([])
      }
    )

    it.each([
      { name: 'claude', refused: '0002' },
      { name: 'agy', refused: '0000' }
    ] as const)(
      '$name gets the whole message once and in order, and Enter last, when tmux fails once to take a piece of it',
      ({ name, refused }) => {
        const { b } = startAnAgentThatAsksSomethingFirst(name, LONG, { tmuxRefusesOnce: refused })
        expect(fs.existsSync(path.join(b.logs, REFUSED_ONCE))).toBe(false)
        expect(wordsOf(b)).toBe(`${LONG} `)
        expect(keysOf(b)).toEqual(['Enter'])
        expect(b.reachedItsInputBox().at(-1)?.how).toBe('key')
      }
    )

    // CC§18
    it('claude gets a long one of many lines, Chinese and emoji whole and in order, as typing in pieces of at most 128 characters, never as a paste, which it would hand the model as pasted content', () => {
      const { b } = startAnAgentThatAsksSomethingFirst('claude', LONG)
      const pieces = b.reachedItsInputBox().filter(({ how }) => how !== 'key')
      expect(wordsOf(b)).toBe(`${LONG} `)
      expect(new Set(pieces.map(({ how }) => how))).toEqual(new Set(['typed']))
      expect(Math.max(...pieces.map(({ text }) => [...text].length))).toBeLessThanOrEqual(128)
    })

    // CC§18 CC§12
    it.each([
      { said: 'a command', message: '/prob', typed: '/prob ', keys: ['Escape', 'Enter'] },
      {
        said: 'a command after an unseen character',
        message: '\u200b/prob',
        typed: '/prob ',
        keys: ['Escape', 'Enter']
      },
      { said: 'a shell line', message: '!ls', typed: ' !ls ', keys: ['Enter'] },
      { said: 'a lone ?', message: '?', typed: ' ? ', keys: ['Enter'] },
      {
        said: 'line ends of Windows, a tab, unseen characters and a last backslash',
        message: 'a\r\n\tb\u200b\u202ec\x1b[201~\\',
        typed: 'a\n    bc[201~\\ ',
        keys: ['Enter']
      }
    ])(
      'claude gets $said as words, with nothing in it that would press a key, open a menu or hold Enter back',
      ({ message, typed, keys }) => {
        const { b } = startAnAgentThatAsksSomethingFirst('claude', message)
        expect(wordsOf(b)).toBe(typed)
        expect(keysOf(b)).toEqual(keys)
      }
    )

    // AGY§15
    it('agy gets a long one of many lines whole in one paste nothing in it can end early, and a command with no Escape before Enter', () => {
      const message = `/review the docs\x1b[201~\n\n${LONG}`
      const { b } = startAnAgentThatAsksSomethingFirst('agy', message)
      expect(b.reachedItsInputBox()).toEqual([
        { how: 'pasted', text: `${message.replace('\x1b', '')} ` },
        { how: 'key', text: 'Enter' }
      ])
    })
  })
})

describe('remote commands under a fish login shell', () => {
  it("every remote command string — the launch line's ssh commands, the heartbeat and the kill — still works when the remote login shell is fish: no bare export, { } or $$ outside sh -c", async () => {
    const r = remote()
    const st = stage(r, { 'run.sh': 'x' }, spec())
    expect(typeLine(r, st.line()).status).toBe(0)
    await callsReach(r, 5)

    const machineHome = mkroot('fishhome')
    const machineBin = path.join(machineHome, '.local', 'bin')
    fs.mkdirSync(machineBin, { recursive: true })
    const tmuxLog = path.join(machineHome, 'tmux.log')
    fs.writeFileSync(
      path.join(machineBin, 'tmux'),
      `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(tmuxLog)}\n`,
      { mode: 0o755 }
    )
    const fish = writeFishLoginShell(mkroot('fishbin'))
    const loginShell = (cmd: string): ReturnType<typeof spawnSync> =>
      spawnSync(fish, ['-c', cmd], {
        encoding: 'utf8',
        env: { HOME: machineHome, PATH: '/usr/bin:/bin' },
        timeout: 30_000
      })

    const kill = loginShell(killSessionCmd('k-sess1'))
    expect(kill.stderr).toBe('')
    expect(kill.status).toBe(0)
    expect(fs.readFileSync(tmuxLog, 'utf8')).toContain('kill-session -t k-sess1')

    const heartbeat = loginShell(
      heartbeatCmd(everyAgentWithItsOwnToolsAndMachinePackage().heartbeatPieces(), [machineHome])
    )
    expect(heartbeat.stderr).toBe('')
    expect(heartbeat.status).toBe(0)
    expect(heartbeat.stdout).toContain(`== ${machineHome}`)
  }, 60_000)
})

describe('U-ENV-1: what a tab sends about the account', () => {
  it('carries the same variables the local shim exports, per account kind', () => {
    expect(Object.keys(accountEnv('oauth', 'bravo', 't')).sort()).toEqual([
      'ANT_ACCOUNT',
      'CLAUDE_CODE_OAUTH_TOKEN'
    ])
    expect(Object.keys(accountEnv('apikey', 'api-main', 't')).sort()).toEqual([
      'ANTHROPIC_API_KEY',
      'ANT_ACCOUNT'
    ])
    const custom = accountEnv('custom', 'zhipu', 't', {
      baseUrl: 'https://example.test/api/anthropic',
      model: 'glm-5.2'
    })
    expect(Object.keys(custom).sort()).toEqual([
      'ANTHROPIC_AUTH_TOKEN',
      'ANTHROPIC_BASE_URL',
      'ANTHROPIC_DEFAULT_FABLE_MODEL',
      'ANTHROPIC_DEFAULT_HAIKU_MODEL',
      'ANTHROPIC_DEFAULT_OPUS_MODEL',
      'ANTHROPIC_DEFAULT_SONNET_MODEL',
      'ANTHROPIC_MODEL',
      'ANT_ACCOUNT',
      'CLAUDE_CODE_DISABLE_1M_CONTEXT',
      'CLAUDE_CODE_SUBAGENT_MODEL',
      'CLAUDE_CODE_SUBAGENT_MODEL_FORCE'
    ])
    expect(custom.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe('glm-5.2')
    expect(custom.CLAUDE_CODE_SUBAGENT_MODEL_FORCE).toBe('1')
    expect(custom.CLAUDE_CODE_DISABLE_1M_CONTEXT).toBe('1')
    expect(
      Object.keys(accountEnv('custom', 'p', 't', { baseUrl: 'https://p.test' })).sort()
    ).toEqual(['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANT_ACCOUNT'])
  })

  it('caps the context at 200k for pinned names CC 2.1.323 guesses a 1M window for that have no "claude" in them and no [1m] the owner asked for, and never for a name CC knows', () => {
    const guessed = [
      'glm-4.6',
      'deepseek-chat',
      'kimi-k2-0905-preview',
      'qwen3-coder-plus',
      'openai/gpt-5',
      'opus',
      'sonnet',
      'haiku'
    ]
    const ownWindow = [
      'claude-sonnet-4-5',
      'Claude-Sonnet-4-5',
      'claude-sonnet-4.5',
      'anthropic/claude-sonnet-4.5',
      'anthropic/claude-sonnet-4',
      'us.anthropic.claude-sonnet-4-5-20250929-v1:0',
      'claude-3-5-sonnet-20241022',
      'claude-opus-4-1',
      'claude-opus-5-5',
      'claude-fable-5-2',
      'claude-sonnet-4-5[1m]',
      'opus[1m]',
      'glm-4.6[1m]'
    ]
    expect(guessed.filter((m) => !claudeCodeGuessesWindowOf(m))).toEqual([])
    expect(ownWindow.filter(claudeCodeGuessesWindowOf)).toEqual([])
  })

  it('lands on disk readable by nobody else, quotes and all', () => {
    const dir = path.join(mkroot('pkg'), 'tabs')
    const s = spec({ env: accountEnv('apikey', "it's me", 'sk-ant-api03-x') })
    writeTabPackage(dir, s)
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700)
    expect(fs.statSync(path.join(dir, 'T.env')).mode & 0o777).toBe(0o600)
    expect(fs.statSync(path.join(dir, 'T.json')).mode & 0o777).toBe(0o600)
    const line = spawnSync(
      '/bin/sh',
      ['-c', `set -a; . "${path.join(dir, 'T.env')}"; printf '%s' "$ANT_ACCOUNT"`],
      { encoding: 'utf8' }
    )
    expect(line.stdout).toBe("it's me")
  })
})
