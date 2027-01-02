import { execFile, spawn, spawnSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { expect, vi } from 'vitest'
import { buildMachinePackage } from '../../../src/main/remote/launch'
import { machinePackageFiles } from '../../../src/main/remote/machinePackageFiles'
import { tabPackageDir } from '../../../src/main/remote/paths'
import { sudoShimFilesForTheMachine } from '../../../src/plugins/passwords/main/sudoShim'
import { everyAgentWithItsOwnToolsAndMachinePackage } from './agentShims'
import { MACHINE_PACKAGE } from './agentTabs'
import { THIS_TEST_RUNS } from './endsWithThisTest'
import { writeProgram } from './ownCopy'

export const A_DAY_MIN = 24 * 60

const REAL_TOOLS =
  'sh sed awk grep cut tr id mkdir rmdir rm mv cp ls cat chmod dirname basename shasum env perl printf find head tail sort touch ps stat wc ln tar gzip mktemp readlink'.split(
    ' '
  )

const HOMEBREW_OF_THIS_MAC = '/opt/homebrew/bin:/usr/local/bin:'
function leaveOutTheProgramsOfThisMac(script: string): void {
  const text = fs.readFileSync(script, 'utf8')
  expect(text).toContain(HOMEBREW_OF_THIS_MAC)
  fs.writeFileSync(script, text.replaceAll(HOMEBREW_OF_THIS_MAC, ''))
}

export const DISK_WITH_FREE_KB = (kb: number): string =>
  `printf 'Filesystem 1024-blocks Used Available Capacity Mounted\\n/dev/x 9999999 1 ${kb} 1%% /\\n'`

const A_TMUX_SERVER_KEEPS_THE_ENVIRONMENT_OF_ITS_FIRST_TAB = `server="$HOME/tmux-server-environment"
[ -f "$HOME/older-tabs-stay-open" ] && [ -f "$server" ] || export -p > "$server"`

const TMUX = `last=; for a in "$@"; do last="$a"; done
case " $* " in
  *" new-session "*)
    ${A_TMUX_SERVER_KEEPS_THE_ENVIRONMENT_OF_ITS_FIRST_TAB}
    env -i /bin/sh -c '. "$1"; exec sh -c "$2"' tmux-server "$server" "$last" </dev/null > "$HOME/screen" 2>&1; printf '$1\\n' ;;
  *" list-panes "*|*" show-environment "*|*" has-session "*) exit 1 ;;
esac
exit 0`

export interface CurlOfTheMachine {
  beforeTheLine: string
  copiesTheFile: string
}

const curlThat = ({ beforeTheLine, copiesTheFile }: CurlOfTheMachine): string => `out= url=
while [ $# -gt 0 ]; do
  case "$1" in -o) out="$2"; shift ;; https://*) url="$1" ;; esac
  shift
done
echo "$url" >> "$HOME/fetched"
${beforeTheLine}
[ ! -f "$HOME/curl-first" ] || . "$HOME/curl-first"
while [ -f "$HOME/line-is-slow" ] && ${THIS_TEST_RUNS}; do
  slow=$(cat "$HOME/line-is-slow" 2>/dev/null)
  [ -z "$slow" ] || [ "$(wc -l < "$HOME/seconds-waited" 2>/dev/null || echo 0)" -lt "$slow" ] || break
  /bin/sleep 0.02
done
${copiesTheFile}`

const aSecondThatEndsWithTheDownloadUnlessTheLineIsSlow = (
  copiesFolder: string
): string => `echo second >> "$HOME/seconds-waited"
looks=0
until [ -f "$HOME/line-is-slow" ] || [ "$looks" = 1000 ] || cat "$HOME"/.koloft/${copiesFolder}/.*.download | grep -qx done; do
  looks=$((looks + 1))
  /bin/sleep 0.02
done
exec /bin/sleep 0.02`

const A_SUM_TOOL_THAT_REFUSES_A_LINE_WITH_NO_SUM_AS_ON_LINUX = 'exec shasum -a 256 "$@"'

const MACOS_SCRIPT_GIVES_ITS_COMMAND_A_TERMINAL = '/usr/bin/script'

export interface SshConnection {
  loginShell: string
  environmentSetBySshd: Record<string, string>
}

interface TabRun {
  status: number | null
  onTheScreen: string
}

const minutesAgo = (minutes: number): Date => new Date(Date.now() - minutes * 60_000)

export function machineWithOwnCopies(facts: { command: string; home: () => string }) {
  const copiesFolder = `${facts.command}-cli`
  let realTools: string
  let packageOnTheMachine: string

  const inHome = (...name: string[]): string => path.join(facts.home(), ...name)
  const linesOf = (name: string): string[] =>
    fs.existsSync(inHome(name))
      ? fs.readFileSync(inHome(name), 'utf8').trim().split('\n').filter(Boolean)
      : []
  const write = (file: string, text: string): void => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
  }
  const onItsPath = (name: string): string => inHome('.local', 'bin', name)
  const give = (name: string, body: string): void =>
    writeProgram(onItsPath(name), `#!/bin/sh\n${body}\n`)
  const copies = (...name: string[]): string => inHome('.koloft', copiesFolder, ...name)
  const theMachineIs = (system: string, processor: string): void =>
    give('uname', `case "$1" in -s) echo ${system} ;; -m) echo ${processor} ;; esac`)
  const theLine = {
    isSlow: (): void => write(inHome('line-is-slow'), ''),
    isSlowForSeconds: (seconds: number): void => write(inHome('line-is-slow'), String(seconds)),
    goesOn: (): void => fs.rmSync(inHome('line-is-slow'), { force: true }),
    does: (what: string): void => write(inHome('curl-first'), what),
    works: (): void => fs.rmSync(inHome('curl-first'), { force: true })
  }
  const theDownloadIsOver = (version: string): Promise<void> =>
    vi.waitFor(
      () => expect(fs.readFileSync(copies(`.${version}.download`), 'utf8')).toBe('done\n'),
      { timeout: 15_000 }
    )

  const runToItsEnd = (
    program: string,
    args: string[],
    environmentSetBySshd: Record<string, string> = {}
  ): Promise<TabRun> =>
    new Promise((ended) => {
      const tab = spawn(program, args, {
        env: { HOME: facts.home(), PATH: realTools, ...environmentSetBySshd },
        stdio: ['ignore', 'pipe', 'pipe']
      })
      let onTheScreen = ''
      tab.stdout.on('data', (d) => (onTheScreen += String(d)))
      tab.stderr.on('data', (d) => (onTheScreen += String(d)))
      tab.on('close', (status) => ended({ status, onTheScreen }))
    })

  return {
    inHome,
    linesOf,
    write,
    onItsPath,
    give,
    copies,
    theMachineIs,
    theLine,
    theDownloadIsOver,
    realTool: (name: string): string => path.join(realTools, name),
    lastTouched: (file: string, minutes: number): void =>
      fs.utimesSync(file, minutesAgo(minutes), minutesAgo(minutes)),
    foldersOfCopies: (): string[] =>
      fs.readdirSync(copies()).filter((name) => fs.statSync(copies(name)).isDirectory()),

    makeItsToolsAndPackage: (base: string): void => {
      realTools = path.join(base, 'real-tools')
      fs.mkdirSync(realTools)
      for (const tool of REAL_TOOLS) {
        const real = spawnSync('/usr/bin/which', [tool], { encoding: 'utf8' }).stdout.trim()
        if (real) fs.symlinkSync(real, path.join(realTools, tool))
      }
      packageOnTheMachine = buildMachinePackage(
        path.join(base, 'pkg'),
        machinePackageFiles(
          everyAgentWithItsOwnToolsAndMachinePackage(),
          sudoShimFilesForTheMachine()
        )
      ).dir
      leaveOutTheProgramsOfThisMac(path.join(packageOnTheMachine, 'ensure.sh'))
    },

    setUp: (curl: CurlOfTheMachine): void => {
      fs.mkdirSync(inHome('project'), { recursive: true })
      fs.mkdirSync(inHome('.koloft', 'tabs'), { recursive: true })
      fs.symlinkSync(packageOnTheMachine, inHome('.koloft', MACHINE_PACKAGE))
      give('curl', curlThat(curl))
      give('sleep', aSecondThatEndsWithTheDownloadUnlessTheLineIsSlow(copiesFolder))
      give('tmux', TMUX)
      give('df', DISK_WITH_FREE_KB(9_000_000))
      give('bash', 'exec /bin/bash "$@"')
      give('node', 'echo v22.12.0')
      give('sha256sum', A_SUM_TOOL_THAT_REFUSES_A_LINE_WITH_NO_SUM_AS_ON_LINUX)
      for (const tool of ['rsync', 'gh']) give(tool, 'exit 0')
      theMachineIs('Linux', 'x86_64')
    },

    everyDownloadIsOver: async (): Promise<void> => {
      theLine.goesOn()
      const running = fs.existsSync(copies())
        ? fs.readdirSync(copies()).filter((name) => name.endsWith('.download'))
        : []
      for (const mark of running)
        if (Date.now() - fs.statSync(copies(mark)).mtimeMs < 60_000)
          await theDownloadIsOver(mark.slice(1, -'.download'.length))
    },

    scriptOfTheTab: (userData: string, tabId: string): string => {
      const tabs = inHome('.koloft', 'tabs')
      fs.cpSync(tabPackageDir(userData, tabId), tabs, { recursive: true })
      const script = path.join(tabs, `${tabId}.sh`)
      leaveOutTheProgramsOfThisMac(script)
      return script
    },

    olderTabsStayOpen: (): void => write(inHome('older-tabs-stay-open'), ''),
    run: (script: string): Promise<TabRun> => runToItsEnd('/bin/sh', [script]),
    runOver: (ssh: SshConnection, script: string): Promise<TabRun> =>
      runToItsEnd(
        ssh.loginShell,
        ['-c', `/usr/bin/env PATH='${realTools}' /bin/sh '${script}'`],
        ssh.environmentSetBySshd
      ),
    runAtATerminal: (script: string): Promise<TabRun> =>
      runToItsEnd(MACOS_SCRIPT_GIVES_ITS_COMMAND_A_TERMINAL, [
        '-q',
        '/dev/null',
        '/bin/sh',
        script
      ]),

    versionTypedInTheWorkbenchShell: (): Promise<string> =>
      new Promise((said) => {
        const bins = ['util-bin', 'bin'].map((dir) => inHome('.koloft', MACHINE_PACKAGE, dir))
        execFile(
          '/bin/sh',
          ['-c', `${facts.command} --version`],
          {
            env: {
              HOME: facts.home(),
              KOLOFT_UTIL: '1',
              PATH: [...bins, onItsPath(''), realTools].join(':')
            }
          },
          (_error, stdout, stderr) => said((stdout + stderr).trim())
        )
      })
  }
}
