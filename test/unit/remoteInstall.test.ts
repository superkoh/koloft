import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { once } from 'events'
import { tempFolderGoneAfterTheTest } from './helpers/tempFolder'
import readline from 'readline'
import { spawn, spawnSync, type ChildProcess } from 'child_process'

import {
  ensureSh,
  HOOKS_CHANGED,
  NO_FILES_THERE,
  NODE_VERSION,
  heartbeatCmd,
  hookBellCmd,
  parseHeartbeat,
  requestOnTheBell
} from '../../src/main/remote/install'
import { answerOf } from '../../src/main/remote/ssh'
import { REMOTE_AGENT_SHIM } from '../../src/main/agentShim'
import {
  REMOTE_CLAUDE_PROJECTS,
  claudeRecordsFolder
} from '../../src/agents/claude/main/claudeMirror'
import { encodeCwd } from '../../src/shared/cwdKey'
import { AGY_VERSION_FILE, MIN_AGY_VERSION } from '../../src/agents/agy/main/agyMinimum'
import {
  CLAUDE_IS_AT_LEAST_FN,
  MIN_CLAUDE_VERSION
} from '../../src/agents/claude/main/claudeMinimum'
import {
  CLAUDE_STILL_UPDATING_FN,
  UPDATED_TO_KEEP_A_SAVED_KEY_FROM_THE_GATEWAY_FN
} from '../../src/agents/claude/main/savedKeyToGateway'
import { claudeOfAVersion, UPDATE_CALL } from './helpers/claudeOfAVersion'
import { everyAgentWithItsOwnToolsAndMachinePackage } from './helpers/agentShims'
import { envOutsideATab } from './helpers/envOutsideATab'
import { gitIn } from './helpers/halfMadeWorktree'
import { ENSURE_CODEX_SH } from '../../src/agents/codex/main/codexMachine'
import { MIN_CODEX_VERSION } from '../../src/agents/codex/shared/codexMinimum'
import { machineTmpFrom, type MachineTmp } from '../../src/agents/claude/main/machineTmp'
import {
  toolShellsSaid,
  type ToolShellOnMachine,
  type ToolShellsOnMachine
} from '../../src/agents/claude/main/machineToolShells'

const EVERY_AGENT = everyAgentWithItsOwnToolsAndMachinePackage()
const EVERY_AGENTS_ENSURE = EVERY_AGENT.ensuresOnTheMachine()
const PIECES = EVERY_AGENT.heartbeatPieces()
const claudesTmp = (parsed: ReturnType<typeof parseHeartbeat>): MachineTmp | undefined =>
  machineTmpFrom(parsed.saidByAgent.get('claude') ?? [])
const claudesToolShells = (parsed: ReturnType<typeof parseHeartbeat>): ToolShellsOnMachine | null =>
  toolShellsSaid(parsed.saidByAgent.get('claude') ?? [])
const ENSURE_SH = ensureSh(EVERY_AGENTS_ENSURE)

const HOMEBREW_OF_THIS_MAC_ON_THE_SCRIPTS_PATH = '/opt/homebrew/bin:/usr/local/bin:'
const withNoHomebrewOfThisMac = (script: string): string => {
  expect(script).toContain(HOMEBREW_OF_THIS_MAC_ON_THE_SCRIPTS_PATH)
  return script.replaceAll(HOMEBREW_OF_THIS_MAC_ON_THE_SCRIPTS_PATH, '')
}

const NO_PROCESS_ON_A_MAC_HAS_PID = 99_999

const STARTS_EACH_IN_ITS_OWN_GROUP = `
  const { spawn } = require('child_process')
  const { closeSync, openSync } = require('fs')
  const pids = JSON.parse(process.env.COMMANDS).map(({ writes, readsOnFd12, script }) => {
    const out = writes ? openSync(writes, 'a') : 'ignore'
    const stdio = ['ignore', out, out]
    if (readsOnFd12) stdio.push(...Array(9).fill('ignore'), openSync(readsOnFd12, 'r'))
    const { pid } = spawn('/bin/sh', ['-c', script], { detached: true, stdio })
    if (writes) closeSync(out)
    return pid
  })
  console.log(JSON.stringify(pids))
`

const CLAUDE_CODE_CUTS_A_FOLDER_NAME_TO_ITS_FIRST_CHARS = 200

const CLAUDE_PROJECTS_OF_API = [{ folder: REMOTE_CLAUDE_PROJECTS, subfolders: ['-home-koh-api'] }]

const REAL_TOOLS = [
  'sh',
  'sed',
  'awk',
  'grep',
  'cut',
  'tr',
  'uname',
  'id',
  'mkdir',
  'rm',
  'mv',
  'ls',
  'tar',
  'cat',
  'chmod',
  'dirname',
  'basename',
  'sleep',
  'shasum',
  'env',
  'printf',
  'find',
  'true'
]

let onlyRealUnixToolsDir: string
let fixtures: string
let nodeName: string
const ext = 'tar.gz'

function which(tool: string): string | null {
  const r = spawnSync('/usr/bin/which', [tool], { encoding: 'utf8' })
  return r.status === 0 ? r.stdout.trim() : null
}

beforeAll(() => {
  onlyRealUnixToolsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-onlyRealUnixToolsDir-'))
  for (const t of REAL_TOOLS) {
    const real = which(t)
    if (real) fs.symlinkSync(real, path.join(onlyRealUnixToolsDir, t))
  }

  fixtures = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-nodedist-'))
  const uos = spawnSync('uname', ['-s'], { encoding: 'utf8' }).stdout.trim().toLowerCase()
  const uarch = spawnSync('uname', ['-m'], { encoding: 'utf8' }).stdout.trim()
  const arch = uarch === 'x86_64' || uarch === 'amd64' ? 'x64' : 'arm64'
  nodeName = `node-v${NODE_VERSION}-${uos}-${arch}`
  buildNodeDist(fixtures, { [nodeName]: 'runs' })
})

function buildNodeDist(dist: string, builds: Record<string, 'runs' | 'will not run'>): void {
  const sums: string[] = []
  for (const [name, outcome] of Object.entries(builds)) {
    const stage = path.join(dist, 'stage', name, 'bin')
    fs.mkdirSync(stage, { recursive: true })
    const body = outcome === 'runs' ? `echo v${NODE_VERSION}` : 'exit 1'
    fs.writeFileSync(path.join(stage, 'node'), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
    const file = path.join(dist, `${name}.${ext}`)
    spawnSync('tar', ['-czf', file, '-C', path.join(dist, 'stage'), name])
    const sum = spawnSync('shasum', ['-a', '256', file], { encoding: 'utf8' }).stdout.split(' ')[0]
    sums.push(`${sum}  ${name}.${ext}`)
  }
  fs.writeFileSync(path.join(dist, 'SHASUMS256.txt'), sums.join('\n') + '\n')
}
afterAll(() => {
  fs.rmSync(onlyRealUnixToolsDir, { recursive: true, force: true })
  fs.rmSync(fixtures, { recursive: true, force: true })
})

interface Machine {
  home: string
  logs: string
  give(name: string, body: string): void
  giveLogger(name: string, code?: number): void
  calls(name: string): string[]
  run(arg?: string): { status: number | null; stdout: string; stderr: string }
}

function machine(ensure = ENSURE_SH): Machine {
  const home = tempFolderGoneAfterTheTest('koloft-ens-home-')
  const bin = path.join(home, '.local', 'bin')
  const logs = path.join(home, 'logs')
  fs.mkdirSync(bin, { recursive: true })
  fs.mkdirSync(logs)
  fs.mkdirSync(path.join(home, '.koloft'))
  const script = path.join(home, 'ensure.sh')
  fs.writeFileSync(script, withNoHomebrewOfThisMac(ensure), { mode: 0o755 })
  const give = (name: string, body: string): void =>
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  return {
    home,
    logs,
    give,
    giveLogger: (name, code = 0) =>
      give(name, `printf '%s\\n' "$*" >> "${logs}/${name}.log"\nexit ${code}`),
    calls: (name) => {
      const f = path.join(logs, `${name}.log`)
      return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean) : []
    },
    run: (arg) =>
      spawnSync('/bin/sh', [script, ...(arg ? [arg] : [])], {
        encoding: 'utf8',
        env: { HOME: home, PATH: onlyRealUnixToolsDir, FIXTURES: fixtures },
        timeout: 60_000
      })
  }
}

const CURL = (exitCode = 0) => `
printf '%s\\n' "$*" >> "$LOGS/curl.log"
[ ${exitCode} != 0 ] && exit ${exitCode}
out=""; prev=""
for a in "$@"; do [ "$prev" = "-o" ] && out="$a"; url="$a"; prev="$a"; done
name=\${url##*/}
[ -f "$FIXTURES/$name" ] || exit 22
cat "$FIXTURES/$name" > "$out"
exit 0`

const NODE = (version: string) => `[ "$1" = -v ] && echo v${version}\nexit 0`

const complete = (m: Machine, opts: { node?: string; curlExit?: number } = {}): void => {
  m.give('bash', 'exit 0')
  m.give('claude', 'exit 0')
  m.give('node', NODE(opts.node ?? '22.12.0'))
  m.give('tmux', 'exit 0')
  m.give('rsync', 'exit 0')
  m.give('gh', 'exit 0')
  m.give('curl', `LOGS=${JSON.stringify(m.logs)}\n${CURL(opts.curlExit ?? 0)}`)
  m.giveLogger('sudo', 1)
  m.giveLogger('apt-get')
}

const takeAway = (m: Machine, ...tools: string[]): void => {
  for (const tool of tools) fs.rmSync(path.join(m.home, '.local', 'bin', tool))
}

const NOT_ROOT = 'echo 501'
const ROOT = 'echo 0'

const aptWithEmptyListsThatHas = (m: Machine, bodies: Record<string, string>): void => {
  const inThePackages = path.join(m.home, 'packages')
  fs.mkdirSync(inThePackages)
  for (const [name, body] of Object.entries(bodies))
    fs.writeFileSync(path.join(inThePackages, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  m.give(
    'apt-get',
    `printf '%s\\n' "$*" >> ${JSON.stringify(path.join(m.logs, 'apt-get.log'))}
cd ${JSON.stringify(inThePackages)} || exit 1
[ "$1" = update ] && { : > lists; exit 0; }
[ -f lists ] || { echo "E: Unable to locate package"; exit 100; }
shift 2
for p in "$@"; do cat "$p" > "$HOME/.local/bin/$p" && chmod +x "$HOME/.local/bin/$p" || exit 100; done`
  )
}

const PRINTS_THE_CLAUDE_INSTALLER = `case "$*" in *claude.ai*)
  printf '%s\\n' "$*" >> "$LOGS/curl.log"
  printf '%s\\n' 'printf "#!/bin/sh\\necho 99.0.0\\n" > "$HOME/.local/bin/claude"; chmod +x "$HOME/.local/bin/claude"'
  exit 0 ;;
esac`

const everythingABareMachineLacks = (m: Machine): Record<string, string> => ({
  bash: 'exec /bin/bash "$@"',
  tmux: 'exit 0',
  rsync: 'exit 0',
  curl: `LOGS=${JSON.stringify(m.logs)}\n${PRINTS_THE_CLAUDE_INSTALLER}\n${CURL()}`
})

const sudoAsksForItsPasswordOnce = (m: Machine): void =>
  m.give(
    'sudo',
    `typed="$HOME/password-typed"
if [ "$1" = -n ]; then [ -f "$typed" ] || exit 1; shift
elif [ ! -f "$typed" ]; then printf '%s\\n' "$2" >> ${JSON.stringify(path.join(m.logs, 'asked.log'))}; : > "$typed"; fi
[ "$1" = -p ] && shift 2
while [ $# -gt 0 ]; do case "$1" in env|*=*) shift ;; *) break ;; esac; done
exec "$@"`
  )

const runAsPastedByRoot = (m: Machine, command: string): number | null =>
  spawnSync('/bin/sh', ['-c', command], {
    env: { HOME: m.home, PATH: `${path.join(m.home, '.local', 'bin')}:${onlyRealUnixToolsDir}` }
  }).status

describe('U-ENS-1..4: ensure.sh on a remote machine never sits on a hidden password prompt nor blocks a session over the statusline node', () => {
  it('a machine that already has everything installs nothing', () => {
    const m = machine()
    complete(m)
    const res = m.run()
    expect(res.status).toBe(0)
    expect(m.calls('curl')).toEqual([])
    expect(m.calls('sudo')).toEqual([])
    expect(m.calls('apt-get')).toEqual([])
  })

  it('an old node is replaced by a verified official build under ~/.koloft/node', () => {
    const m = machine()
    complete(m, { node: '18.20.4' })
    const res = m.run()
    expect(res.status).toBe(0)
    const node = path.join(m.home, '.koloft', 'node', 'bin', 'node')
    expect(fs.existsSync(node)).toBe(true)
    expect(m.calls('curl').join('\n')).toContain(
      `https://nodejs.org/dist/v${NODE_VERSION}/${nodeName}.${ext}`
    )
    expect(m.calls('curl').join('\n')).toContain('SHASUMS256.txt')
    expect(
      fs.readdirSync(path.join(m.home, '.koloft')).filter((n) => n.startsWith('node.tmp'))
    ).toEqual([])
  })

  it('a tampered download is thrown away, and the session still starts', () => {
    const m = machine()
    complete(m, { node: '18.20.4' })
    const bad = path.join(m.home, 'dist')
    fs.mkdirSync(bad)
    for (const f of fs.readdirSync(fixtures)) {
      if (f === 'stage') continue
      fs.copyFileSync(path.join(fixtures, f), path.join(bad, f))
    }
    const sums = path.join(bad, 'SHASUMS256.txt')
    const alwaysDifferentHexDigit = (c: string): string => (c === '9' ? '0' : '9')
    fs.writeFileSync(
      sums,
      fs.readFileSync(sums, 'utf8').replace(/^[0-9a-f]/gm, alwaysDifferentHexDigit)
    )
    m.give('curl', `LOGS=${JSON.stringify(m.logs)}\nFIXTURES=${JSON.stringify(bad)}\n${CURL()}`)
    const res = m.run()
    expect(res.status).toBe(0)
    expect(fs.existsSync(path.join(m.home, '.koloft', 'node'))).toBe(false)
    expect(res.stdout).toContain('checksum')
    expect(res.stdout).toContain('no statusline')
  })

  it('a node download that never arrives costs the statusline, not the session', () => {
    const m = machine()
    complete(m, { node: '18.20.4', curlExit: 22 })
    const res = m.run()
    expect(res.status).toBe(0)
    expect(fs.existsSync(path.join(m.home, '.koloft', 'node'))).toBe(false)
    expect(res.stdout).toContain('no statusline')
  })

  function serveNodeBuilds(m: Machine, builds: Record<string, 'runs' | 'will not run'>): void {
    const dist = path.join(m.home, 'dist')
    buildNodeDist(dist, builds)
    m.give('curl', `LOGS=${JSON.stringify(m.logs)}\nFIXTURES=${JSON.stringify(dist)}\n${CURL()}`)
  }

  const onLinuxX64 = (m: Machine): void =>
    m.give('uname', '[ "$1" = -s ] && echo Linux\n[ "$1" = -m ] && echo x86_64\nexit 0')

  // PLATFORM§37
  it('on a Linux too old for the official node build, the build for older Linux is fetched, checked and kept', () => {
    const m = machine()
    complete(m, { node: '18.20.4' })
    onLinuxX64(m)
    serveNodeBuilds(m, {
      [`node-v${NODE_VERSION}-linux-x64`]: 'will not run',
      [`node-v${NODE_VERSION}-linux-x64-glibc-217`]: 'runs'
    })

    const res = m.run()
    expect(res.status).toBe(0)
    expect(res.stdout).not.toContain('no statusline')
    expect(m.calls('curl').join('\n')).toContain(
      `https://unofficial-builds.nodejs.org/download/release/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64-glibc-217.${ext}`
    )
    const node = path.join(m.home, '.koloft', 'node', 'bin', 'node')
    expect(spawnSync(node, ['-v'], { encoding: 'utf8' }).stdout.trim()).toBe(`v${NODE_VERSION}`)
    expect(
      fs.readdirSync(path.join(m.home, '.koloft')).filter((n) => n.startsWith('node.tmp'))
    ).toEqual([])
  })

  it('a machine where no node build runs is told once, keeps no node, and never fetches again', () => {
    const m = machine()
    complete(m, { node: '18.20.4' })
    onLinuxX64(m)
    serveNodeBuilds(m, {
      [`node-v${NODE_VERSION}-linux-x64`]: 'will not run',
      [`node-v${NODE_VERSION}-linux-x64-glibc-217`]: 'will not run'
    })

    const first = m.run()
    expect(first.status).toBe(0)
    expect(first.stdout).toContain('does not run on this machine')
    expect(fs.existsSync(path.join(m.home, '.koloft', 'node'))).toBe(false)
    const fetches = m.calls('curl').length

    const second = m.run()
    expect(second.status).toBe(0)
    expect(second.stdout).not.toContain('installing node')
    expect(m.calls('curl')).toHaveLength(fetches)
  })

  it('refreshes apt\u2019s package lists once, right before the first install: a bare Debian/Ubuntu container has none', () => {
    const m = machine()
    complete(m)
    takeAway(m, 'tmux', 'rsync')
    m.give('id', ROOT)
    m.run()
    expect(m.calls('apt-get')).toEqual(['update', 'install -y tmux rsync'])
    expect(m.calls('sudo')).toEqual([])
  })

  it('asks for the lists through the same passwordless sudo as the install', () => {
    const m = machine()
    complete(m)
    takeAway(m, 'rsync')
    m.giveLogger('sudo', 0)
    m.run()
    expect(m.calls('sudo')).toEqual([
      '-n true',
      '-n apt-get update',
      '-n env DEBIAN_FRONTEND=noninteractive apt-get install -y rsync'
    ])
  })

  it('with no passwordless sudo the password is asked for in the tab, once for everything missing, and curl, node and gh follow on it with no second question', () => {
    const m = machine()
    complete(m)
    takeAway(m, 'tmux', 'rsync', 'curl', 'node', 'gh')
    m.give('id', NOT_ROOT)
    aptWithEmptyListsThatHas(m, everythingABareMachineLacks(m))
    sudoAsksForItsPasswordOnce(m)
    const res = m.run()
    expect(res.status).toBe(0)
    expect(m.calls('asked')).toHaveLength(1)
    expect(m.calls('asked')[0]).toContain('sudo password')
    expect(m.calls('apt-get')).toEqual(['update', 'install -y tmux rsync', 'install -y curl'])
    expect(res.stdout.split('type it below')).toHaveLength(2)
    expect(res.stdout).not.toContain('Run this on the machine')
    expect(fs.existsSync(path.join(m.home, '.koloft', 'node', 'bin', 'node'))).toBe(true)
    expect(m.calls('curl').join('\n')).toContain('https://github.com/cli/cli/releases/')
  })

  it.each([
    {
      claude: 'has claude',
      bare: ['tmux', 'rsync', 'curl', 'node', 'gh'],
      cannotDoWithout: ['tmux', 'rsync']
    },
    {
      claude: 'has no claude either, which curl fetches,',
      bare: ['bash', 'tmux', 'rsync', 'curl', 'node', 'gh', 'claude'],
      cannotDoWithout: ['bash', 'tmux', 'rsync', 'curl']
    }
  ])(
    'a machine with no sudo at all that $claude is told once what is missing, with no word of a password and nothing downloaded, and the one command it prints, run as root on empty package lists, is all the next start needs',
    ({ bare, cannotDoWithout }) => {
      const m = machine()
      complete(m)
      takeAway(m, ...bare, 'sudo')
      m.give('id', NOT_ROOT)
      aptWithEmptyListsThatHas(m, everythingABareMachineLacks(m))

      const told = m.run()
      expect(told.status).toBe(4)
      const said = told.stdout.split('\n').filter((line) => line.includes('missing'))
      expect(said).toHaveLength(1)
      for (const word of [...cannotDoWithout, 'no sudo']) expect(said[0]).toContain(word)
      expect(told.stdout).not.toMatch(/password/i)
      expect(m.calls('apt-get')).toEqual([])
      expect(fs.existsSync(path.join(m.home, '.koloft', 'node'))).toBe(false)

      const commands = told.stdout.split('\n').filter((line) => line.startsWith('  '))
      expect(commands).toHaveLength(1)
      expect(runAsPastedByRoot(m, commands[0])).toBe(0)
      expect(m.run().status).toBe(0)
    }
  )

  it('with nothing to download with and no install without a question, a machine that has tmux and rsync starts with one line each on node and gh, asks for no password, and gets gh on the first start after curl appears', () => {
    const m = machine()
    complete(m)
    const curl = fs.readFileSync(path.join(m.home, '.local', 'bin', 'curl'), 'utf8')
    takeAway(m, 'curl', 'node', 'gh')
    m.give('id', NOT_ROOT)
    const res = m.run()
    expect(res.status).toBe(0)
    expect(res.stdout).not.toMatch(/password/i)
    const said = res.stdout.split('\n').filter(Boolean)
    expect(said).toHaveLength(2)
    expect(said[0]).toMatch(/no curl or wget.*node/)
    expect(said[1]).toMatch(/no curl or wget.*gh/)

    m.give('curl', curl)
    expect(m.run().status).toBe(0)
    expect(m.calls('curl').join('\n')).toContain('https://github.com/cli/cli/releases/')
  })

  it('a curl Koloft could not install is tried once in a start and not again the next, both of which still say why node and gh are not there, and gh comes on the first start after curl is there by other means', () => {
    const m = machine()
    complete(m)
    const curl = fs.readFileSync(path.join(m.home, '.local', 'bin', 'curl'), 'utf8')
    takeAway(m, 'curl', 'node', 'gh')
    m.give('id', ROOT)
    m.giveLogger('apt-get', 100)
    for (const start of ['first', 'second']) {
      const res = m.run()
      expect(res.status, start).toBe(0)
      expect(res.stdout, start).toMatch(/no curl or wget.*node/)
      expect(res.stdout, start).toMatch(/no curl or wget.*gh/)
      expect(m.calls('apt-get'), start).toEqual(['update', 'install -y curl'])
    }

    m.give('curl', curl)
    expect(m.run().status).toBe(0)
    expect(m.calls('curl').join('\n')).toContain('https://github.com/cli/cli/releases/')
  })

  it('only when the password sudo fails too is the command handed over', () => {
    const m = machine()
    complete(m)
    takeAway(m, 'rsync')
    const res = m.run()
    expect(res.status).not.toBe(0)
    expect(res.stdout).toContain('type it below')
    const printed = res.stdout.split('\n').find((l) => l.startsWith('  sudo '))
    expect(printed).toBe('  sudo apt-get install -y rsync')
    expect(m.calls('apt-get')).toEqual([])
  })
})

describe.each([
  {
    product: 'Claude Code',
    tool: 'claude',
    tab: undefined,
    min: MIN_CLAUDE_VERSION,
    older: '2.1.99',
    versionLine: '%s (Claude Code)'
  },
  {
    product: 'Antigravity CLI',
    tool: 'agy',
    tab: 'agy',
    min: MIN_AGY_VERSION,
    older: '1.3.6',
    versionLine: '%s'
  }
])('ensure.sh holds a remote $product to the minimum this Koloft supports', (t) => {
  const toolAt = (m: Machine, version: string, updatesTo?: string): void => {
    const file = path.join(m.home, `${t.tool}-version`)
    fs.writeFileSync(file, version)
    const bump = updatesTo ? `printf '%s' ${updatesTo} > ${JSON.stringify(file)}` : ':'
    m.give(
      t.tool,
      `case "$1" in
--version) printf '${t.versionLine}\\n' "$(cat ${JSON.stringify(file)})" ;;
update) printf 'update\\n' >> ${JSON.stringify(path.join(m.logs, `${t.tool}.log`))}; ${bump} ;;
esac
exit 0`
    )
  }

  it('an older one is updated before the session starts', () => {
    const m = machine()
    complete(m)
    toolAt(m, t.older, '99.0.0')
    const res = m.run(t.tab)
    expect(res.status).toBe(0)
    expect(m.calls(t.tool)).toEqual(['update'])
    expect(res.stderr).toContain(`older than ${t.min}`)
  })

  it(`one the update cannot lift stops the session and says to run ${t.tool} update`, () => {
    const m = machine()
    complete(m)
    toolAt(m, t.older)
    const res = m.run(t.tab)
    expect(res.status).toBe(4)
    expect(m.calls(t.tool)).toEqual(['update'])
    expect(res.stderr).toContain(`Run "${t.tool} update"`)
  })
})

// CC§16
describe('ensure.sh for a remote Claude Code tab while another tab there updates Claude Code', () => {
  it('waits for the claude that update has off its path, and installs no second one', async () => {
    const m = machine()
    complete(m)
    const bin = path.join(m.home, '.local', 'bin')
    const calls = path.join(m.logs, 'claude.log')
    const claude = claudeOfAVersion(bin, m.home, calls)
    m.give('claude', claude.answersInSh)
    claude.is('2.1.352', {
      liftsItTo: '2.1.353',
      afterStartsWaiting: 2,
      programMeanwhile: 'off its path'
    })
    const otherTab = spawn(
      '/bin/sh',
      [
        '-c',
        `${CLAUDE_IS_AT_LEAST_FN}
${CLAUDE_STILL_UPDATING_FN}
${UPDATED_TO_KEEP_A_SAVED_KEY_FROM_THE_GATEWAY_FN}
updated_to_keep_a_saved_key_from_the_gateway claude`
      ],
      { env: { HOME: m.home, PATH: `${bin}:/usr/bin:/bin` }, stdio: 'ignore' }
    )
    const otherTabEnds = new Promise((resolve) => otherTab.on('close', resolve))
    await vi.waitFor(() => {
      expect(claude.programNow()).toBe('off its path')
      expect(claude.secondsWaited()).toBeGreaterThan(0)
    }, 10_000)
    const res = m.run()
    expect(res.status).toBe(0)
    expect(m.calls('curl')).toEqual([])
    expect(await otherTabEnds).toBe(0)
    expect(m.calls('claude')).toEqual([UPDATE_CALL])
  }, 60_000)
})

describe('ensure.sh for a remote Antigravity tab', () => {
  it('keeps the version of agy it measured on this start beside itself, the one an update reached, for the tab to read', () => {
    const m = machine()
    complete(m)
    const file = path.join(m.home, 'agy-version')
    fs.writeFileSync(file, '1.3.6')
    m.give(
      'agy',
      `case "$1" in
--version) cat ${JSON.stringify(file)}; echo ;;
update) printf 1.5.23 > ${JSON.stringify(file)} ;;
esac
exit 0`
    )
    expect(m.run('agy').status).toBe(0)
    expect(fs.readFileSync(path.join(m.home, AGY_VERSION_FILE), 'utf8')).toBe('1.5.23\n')
  })
})

describe('the agents ensure.sh installs', () => {
  it("at most one agent's tab passes ensure.sh no word, as that agent's arm is the one taken when none is passed", () => {
    expect(EVERY_AGENTS_ENSURE.filter((ensure) => ensure.word === undefined).length).toBeLessThan(2)
  })
})

describe('ensure.sh when neither curl nor wget is present', () => {
  it('on a machine as bare as a container, with no claude either, everything the session cannot do without, curl included, is installed in one go before the installer of claude runs', () => {
    const m = machine()
    complete(m)
    takeAway(m, 'bash', 'tmux', 'rsync', 'curl', 'claude')
    m.give('id', ROOT)
    aptWithEmptyListsThatHas(m, everythingABareMachineLacks(m))
    const res = m.run()
    expect(res.status).toBe(0)
    expect(m.calls('apt-get')).toEqual(['update', 'install -y bash tmux rsync curl'])
    expect(m.calls('curl')).toEqual(['-fsSL https://claude.ai/install.sh'])
  })
})

describe('ensure-codex.sh on a machine without rsync, which carries every koloft command from there to Koloft', () => {
  it.each([
    { where: 'sudo wants a password', without: ['rsync'] },
    { where: 'there is no sudo', without: ['rsync', 'sudo'] }
  ])(
    'where $where, the Codex session starts all the same, asking for nothing, and one line in its tab says rsync is missing and a koloft command there gets no answer',
    ({ without }) => {
      const m = machine(ENSURE_CODEX_SH)
      complete(m)
      takeAway(m, ...without)
      m.give('id', NOT_ROOT)
      m.give('codex', 'echo codex-cli 1.2.3')
      const res = m.run('1.2.3')
      expect(res.status).toBe(0)
      const said = res.stdout.split('\n').filter(Boolean)
      expect(said).toHaveLength(1)
      expect(said[0]).toMatch(/no rsync.*koloft command.*no answer/)
      expect(m.calls('sudo').filter((call) => call !== '-n true')).toEqual([])
    }
  )
})

// CODEX§16
describe('ensure-codex.sh on a machine that has the right Codex, but no node and nothing to download it with', () => {
  it.each([
    { where: 'sudo wants a password', without: ['node', 'curl'] },
    { where: 'there is no sudo', without: ['node', 'curl', 'sudo'] }
  ])(
    'where $where, the Codex session starts all the same, asking for no password and installing no Codex, and one line in its tab says why node is not there',
    ({ without }) => {
      const m = machine(ENSURE_CODEX_SH)
      complete(m)
      takeAway(m, ...without)
      m.give('id', NOT_ROOT)
      m.give('codex', 'echo codex-cli 1.2.3')
      const res = m.run('1.2.3')
      expect(res.status).toBe(0)
      const said = res.stdout.split('\n').filter(Boolean)
      expect(said).toHaveLength(1)
      expect(said[0]).toMatch(/no curl or wget.*node/)
      expect(said[0]).not.toMatch(/password/i)
      expect(m.calls('sudo').filter((call) => call !== '-n true')).toEqual([])
      expect(m.calls('apt-get')).toEqual([])
    }
  )
})

// CODEX§16
describe('ensure-codex.sh on a machine with no bash, no CA certificates, and nothing to download Codex with', () => {
  const CERTIFICATES = 'etc/ssl/certs/ca-certificates.crt'
  const ALL_CODEX_CANNOT_DO_WITHOUT = 'install -y bash ca-certificates curl'

  function bareMachine(): Machine {
    const m = machine(ENSURE_CODEX_SH.replaceAll('/etc/ssl/', '$HOME/etc/ssl/'))
    complete(m)
    takeAway(m, 'bash', 'curl', 'node', 'gh')
    return m
  }

  const aptHasItAll = (m: Machine): void => {
    aptWithEmptyListsThatHas(m, { ...everythingABareMachineLacks(m), 'ca-certificates': 'exit 0' })
    const apt = path.join(m.home, '.local', 'bin', 'apt-get')
    const putsTheCertificatesInPlace = `case " $* " in *" ca-certificates "*) mkdir -p "$HOME/etc/ssl/certs" && echo pem > "$HOME/${CERTIFICATES}" ;; esac`
    fs.appendFileSync(apt, `${putsTheCertificatesInPlace}\n`)
  }

  const gotNode = (m: Machine): boolean =>
    fs.existsSync(path.join(m.home, '.koloft', 'node', 'bin', 'node'))

  const anEarlierStartCouldNotInstallCurl = (m: Machine): void =>
    fs.writeFileSync(path.join(m.home, '.koloft', 'curl.failed'), '')

  it('as root, all of it is installed in one go before node is downloaded, though an earlier start could not install curl', () => {
    const m = bareMachine()
    m.give('id', ROOT)
    aptHasItAll(m)
    anEarlierStartCouldNotInstallCurl(m)
    m.run('1.2.3')
    expect(m.calls('apt-get')).toEqual(['update', ALL_CODEX_CANNOT_DO_WITHOUT])
    expect(gotNode(m)).toBe(true)
  })

  it('where sudo wants a password, it is asked for once for all of it, though an earlier start could not install curl', () => {
    const m = bareMachine()
    m.give('id', NOT_ROOT)
    aptHasItAll(m)
    sudoAsksForItsPasswordOnce(m)
    anEarlierStartCouldNotInstallCurl(m)
    m.run('1.2.3')
    expect(m.calls('asked')).toHaveLength(1)
    expect(m.calls('apt-get')).toEqual(['update', ALL_CODEX_CANNOT_DO_WITHOUT])
    expect(gotNode(m)).toBe(true)
  })

  it('where there is no sudo, all of it is named in one message with one command, next to what missing certificates mean for Codex, and that command run as root is all the next start needs', () => {
    const m = bareMachine()
    takeAway(m, 'sudo')
    m.give('id', NOT_ROOT)
    aptHasItAll(m)
    const told = m.run('1.2.3')
    expect(told.status).toBe(4)
    const said = told.stdout.split('\n').filter((line) => line.includes('missing'))
    expect(said).toHaveLength(1)
    for (const word of ['bash', 'ca-certificates', 'curl', 'no sudo'])
      expect(said[0]).toContain(word)
    expect(told.stdout).toMatch(/no CA certificates.*Codex cannot reach OpenAI/)
    expect(told.stdout).not.toMatch(/password/i)
    expect(m.calls('apt-get')).toEqual([])

    const commands = told.stdout.split('\n').filter((line) => line.startsWith('  '))
    expect(commands).toHaveLength(1)
    expect(runAsPastedByRoot(m, commands[0])).toBe(0)
    m.run('1.2.3')
    expect(gotNode(m)).toBe(true)
  })

  it('every start tries once more for what an earlier one could not install, and says what the missing certificates mean each time', () => {
    const m = bareMachine()
    m.give('id', ROOT)
    m.giveLogger('apt-get', 100)
    for (const start of [1, 2]) {
      const res = m.run('1.2.3')
      expect(res.status).toBe(4)
      expect(res.stdout).toMatch(/no CA certificates.*Codex cannot reach OpenAI/)
      expect(
        m.calls('apt-get').filter((call) => call === ALL_CODEX_CANNOT_DO_WITHOUT)
      ).toHaveLength(start)
    }
  })
})

// ADR-0067 CODEX§22
describe('ensure-codex.sh on a machine that has another Codex than the wanted one, or none', () => {
  const WANTED = '9.5.3'
  const AT_THE_MINIMUM = MIN_CODEX_VERSION
  const BELOW_THE_MINIMUM = '0.99.0'
  const KOLOFTS_CODEX = '.koloft/codex-cli/bin/codex'
  const THE_MACHINES_OWN_CODEX = '.local/bin/codex'
  const RUNS_ON_THE_ONE_THERE = /so this session runs the Codex/

  const codexOf = (version: string): string => `#!/bin/sh\necho codex-cli ${version}\n`

  function aMachineThatHas(there: { version: string; at?: string } | null, npm?: string): Machine {
    const m = machine(ENSURE_CODEX_SH)
    complete(m)
    if (there) {
      const program = path.join(m.home, there.at ?? KOLOFTS_CODEX)
      fs.mkdirSync(path.dirname(program), { recursive: true })
      fs.writeFileSync(program, codexOf(there.version), { mode: 0o755 })
    }
    if (npm !== undefined)
      m.give(
        'npm',
        `while [ $# -gt 0 ]; do [ "$1" = --prefix ] && into="$2"; wanted="\${1##*@}"; shift; done
puts_a_codex_that() {
  mkdir -p "$into/bin"
  printf '#!/bin/sh\\n%s\\n' "$1" > "$into/bin/codex"
  chmod 755 "$into/bin/codex"
}
${npm}`
      )
    return m
  }

  const NPM_WORKS = 'puts_a_codex_that "echo codex-cli $wanted"'
  const NPM_FAILS = 'echo "npm error 503 Service Unavailable" >&2; exit 1'
  const NPM_LEAVES_A_BROKEN_CODEX = 'puts_a_codex_that "exit 1"; exit 0'

  const versionAt = (m: Machine, at = KOLOFTS_CODEX): string =>
    spawnSync(path.join(m.home, at), ['--version'], { encoding: 'utf8' }).stdout.trim()
  const foldersOfCodex = (m: Machine): string[] =>
    fs.readdirSync(path.join(m.home, '.koloft')).filter((name) => name.startsWith('codex-cli'))

  it.each([
    { there: 'an older one Koloft put there', has: { version: AT_THE_MINIMUM } },
    {
      there: "the machine owner's own older one",
      has: { version: AT_THE_MINIMUM, at: THE_MACHINES_OWN_CODEX }
    },
    { there: 'none', has: null }
  ])(
    'installs the wanted one, which runs from then on, with no other copy left behind, where there is $there',
    ({ has }) => {
      const m = aMachineThatHas(has, NPM_WORKS)
      const res = m.run(WANTED)
      expect(res.status).toBe(0)
      expect(res.stdout).not.toMatch(/did not install/)
      expect(versionAt(m)).toBe(`codex-cli ${WANTED}`)
      expect(foldersOfCodex(m)).toEqual(['codex-cli'])
    }
  )

  it('leaves the one there running while npm installs the wanted one', () => {
    const m = aMachineThatHas(
      { version: AT_THE_MINIMUM },
      `${NPM_WORKS}\n"$HOME/${KOLOFTS_CODEX}" --version > "$HOME/ran-meanwhile"`
    )
    expect(m.run(WANTED).status).toBe(0)
    expect(fs.readFileSync(path.join(m.home, 'ran-meanwhile'), 'utf8')).toBe(
      `codex-cli ${AT_THE_MINIMUM}\n`
    )
  })

  const WAYS_IT_DOES_NOT_INSTALL = [
    { why: 'npm fails', npm: NPM_FAILS, says: /did not install/ },
    {
      why: 'npm says it worked and leaves a Codex that does not run',
      npm: NPM_LEAVES_A_BROKEN_CODEX,
      says: /did not install/
    },
    { why: 'there is no npm', npm: undefined, says: /this machine has none: install Node\.js/ }
  ]

  it.each(WAYS_IT_DOES_NOT_INSTALL)(
    'the session opens on the Codex there, which still runs, and one line says so, when $why',
    ({ npm }) => {
      const m = aMachineThatHas({ version: AT_THE_MINIMUM }, npm)
      const res = m.run(WANTED)
      expect(res.status).toBe(0)
      expect(res.stdout).toContain(
        `Codex ${WANTED} did not install on this machine, so this session runs the Codex ${AT_THE_MINIMUM} it has`
      )
      expect(res.stdout).not.toMatch(/known problem/)
      expect(versionAt(m)).toBe(`codex-cli ${AT_THE_MINIMUM}`)
      expect(foldersOfCodex(m)).toEqual(['codex-cli'])
    }
  )

  it.each(WAYS_IT_DOES_NOT_INSTALL)(
    'no session opens with a Codex below the oldest Koloft supports, nor with none, and the tab says why, and which version there is, when $why',
    ({ npm, says }) => {
      const tooOld = aMachineThatHas({ version: BELOW_THE_MINIMUM }, npm).run(WANTED)
      expect(tooOld.status).toBe(4)
      expect(tooOld.stdout).toMatch(says)
      expect(tooOld.stdout).toContain(
        `Koloft needs Codex ${MIN_CODEX_VERSION} or newer, and this machine has ${BELOW_THE_MINIMUM}`
      )
      const none = aMachineThatHas(null, npm).run(WANTED)
      expect(none.status).toBe(4)
      expect(none.stdout).toMatch(says)
      expect(none.stdout).not.toMatch(/Koloft needs Codex/)
      for (const { stdout } of [tooOld, none]) {
        expect(stdout).not.toMatch(RUNS_ON_THE_ONE_THERE)
        if (npm === NPM_FAILS) expect(stdout).toContain('503 Service Unavailable')
      }
    }
  )

  it.each([
    { how: 'stops with EINTEGRITY', npm: 'echo "npm error code EINTEGRITY" >&2; exit 1' },
    {
      how: 'only warns that a file seems to be corrupted',
      npm: `echo "npm warn tarball data for @openai/codex seems to be corrupted. Trying again." >&2; ${NPM_LEAVES_A_BROKEN_CODEX}`
    }
  ])(
    'a download that does not match its checksum starts no session, not even on the good Codex there, which stays; what came is deleted and the tab says why, when npm $how',
    ({ npm }) => {
      const m = aMachineThatHas({ version: AT_THE_MINIMUM }, npm)
      const res = m.run(WANTED)
      expect(res.status).toBe(4)
      expect(res.stdout).toMatch(/does not match its checksum/)
      expect(res.stdout).not.toMatch(RUNS_ON_THE_ONE_THERE)
      expect(foldersOfCodex(m)).toEqual(['codex-cli'])
      expect(versionAt(m)).toBe(`codex-cli ${AT_THE_MINIMUM}`)
    }
  )
})

describe('the hook bell on the machine', () => {
  const SEVERAL_LOOKS_AT_THE_FOLDER_MS = 1500
  const A_FEW_LOOKS_EVEN_ON_A_BUSY_MAC_MS = 3000
  let home = ''
  let hookDir = ''
  let log = ''
  let bell: ChildProcess | undefined

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-bell-'))
    hookDir = path.join(home, '.koloft', 'hook-sessions')
    log = path.join(hookDir, 't1.status.jsonl')
    fs.mkdirSync(hookDir, { recursive: true })
    fs.writeFileSync(log, '{"event":"prompt"}\n')
  })

  afterEach(() => {
    bell?.kill()
    fs.rmSync(home, { recursive: true, force: true })
  })

  function linesOfTheBell(shell = '/bin/sh'): string[] {
    const bin = path.join(home, 'bin')
    fs.mkdirSync(bin)
    fs.symlinkSync(shell, path.join(bin, 'sh'))
    const env = envOutsideATab()
    const lines: string[] = []
    bell = spawn(shell, ['-c', hookBellCmd()], {
      env: { ...env, HOME: home, PATH: `${bin}:${env.PATH}` }
    })
    readline.createInterface({ input: bell.stdout! }).on('line', (line) => lines.push(line))
    return lines
  }

  function koloftLeavesARequest(tabId: string, words: string): string {
    const before = new Set(fs.readdirSync(hookDir))
    const koloft = path.join(home, 'koloft')
    fs.writeFileSync(koloft, REMOTE_AGENT_SHIM, { mode: 0o755 })
    const ran = spawnSync(koloft, ['note', words], {
      cwd: home,
      env: {
        HOME: home,
        PATH: '/usr/bin:/bin',
        KOLOFT_TAB_ID: tabId,
        KOLOFT_TAB_PASS: 'p1',
        KOLOFT_NO_REPLY: '1'
      }
    })
    expect(ran.status).toBe(0)
    return fs.readdirSync(hookDir).find((name) => !before.has(name))!
  }

  it.each(['/bin/sh', '/bin/dash'].filter((shell) => fs.existsSync(shell)))(
    'run by %s, says each request waiting on the machine once, on one line and whole, with the session note and the owner’s last words its hooks left under the tab that started its session, whether it was there before the line opened or landed after, however often the folder changes then; says once when one is gone; and still rings for each change',
    async (shell) => {
      const spacesAndBackslashes = 'two  spaces, a \\n that is no line end, C:\\temp\\ and 50% %s'
      const quotesAndLineEnds = 'say "hi" to 中文 ✓\n\tthen\u2028it\'s\u2029$HOME `done`'
      const note = '{"tabId":"pty-first","event":"start","sessionId":"sid-1","cwd":"/w  中文"}\n'
      const ownerWords = 'line one\nline "two"\u2028中文\n'
      const tabsDir = path.join(home, '.koloft', 'tabs')
      fs.mkdirSync(tabsDir)
      fs.writeFileSync(path.join(tabsDir, 'pty-a.started-by'), 'pty-first')
      fs.writeFileSync(path.join(hookDir, 'pty-first.json'), note)
      fs.writeFileSync(path.join(hookDir, 'pty-first.said'), ownerWords)
      const there = koloftLeavesARequest('pty-a', spacesAndBackslashes)

      const lines = linesOfTheBell(shell)
      const rings = (): number => lines.filter((line) => line === HOOKS_CHANGED).length
      const ringsAgain = async <T>(change: () => T): Promise<T> => {
        const already = rings()
        const changed = change()
        await expect.poll(rings, { timeout: 5000 }).toBeGreaterThan(already)
        return changed
      }
      const hookAppends = (): void => fs.appendFileSync(log, '{"event":"stop"}\n')
      await expect.poll(rings, { timeout: 5000 }).toBe(1)
      const landed = await ringsAgain(() => koloftLeavesARequest('pty-cx', quotesAndLineEnds))
      await ringsAgain(hookAppends)
      await ringsAgain(() => fs.rmSync(path.join(hookDir, there)))
      await ringsAgain(hookAppends)
      await ringsAgain(hookAppends)

      const said = lines.flatMap((line) => requestOnTheBell(line) ?? [])
      expect(said.map(({ name, takenBack }) => [name, takenBack])).toEqual([
        [there, false],
        [landed, false],
        [there, true]
      ])
      expect(said[0]).toMatchObject({ hooksWriteAs: 'pty-first', sessionNote: note, ownerWords })
      expect(JSON.parse(said[0].request)).toMatchObject({
        tabId: 'pty-a',
        argv: ['note', spacesAndBackslashes]
      })
      expect(said[1].hooksWriteAs).toBe('pty-cx')
      expect(said[1].sessionNote).toBeUndefined()
      expect(said[1].ownerWords).toBeUndefined()
      expect(JSON.parse(said[1].request)).toMatchObject({
        tabId: 'pty-cx',
        argv: ['note', quotesAndLineEnds]
      })
    },
    30_000
  )

  it('rings once as it starts, so a hook that landed before it looked is not missed, then soon after a hook appends a line, and never while the folder stays as it was, with no word of requests as there are none', async () => {
    const lines = linesOfTheBell()
    await expect.poll(() => lines.includes(HOOKS_CHANGED), { timeout: 5000 }).toBe(true)
    expect(lines).toEqual([HOOKS_CHANGED])
    lines.length = 0
    await new Promise((r) => setTimeout(r, SEVERAL_LOOKS_AT_THE_FOLDER_MS))
    expect(lines).not.toContain(HOOKS_CHANGED)

    fs.appendFileSync(log, '{"event":"stop"}\n')
    const appendedAt = Date.now()
    await expect.poll(() => lines.includes(HOOKS_CHANGED), { timeout: 5000 }).toBe(true)
    expect(Date.now() - appendedAt).toBeLessThan(A_FEW_LOOKS_EVEN_ON_A_BUSY_MAC_MS)
  }, 20_000)
})

describe('the heartbeat question', () => {
  let dir = ''
  let repo = ''
  let wt = ''

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-hb-'))
    repo = path.join(dir, 'api')
    wt = path.join(dir, 'wt-feature')
    const git = (cwd: string, ...args: string[]): void => {
      const r = spawnSync('git', args, { cwd, encoding: 'utf8' })
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    }
    fs.mkdirSync(repo)
    git(repo, 'init', '-q')
    git(repo, 'config', 'user.email', 'a@b.c')
    git(repo, 'config', 'user.name', 'a')
    fs.writeFileSync(path.join(repo, 'f'), 'x')
    git(repo, 'add', 'f')
    git(repo, 'commit', '-qm', 'one')
    git(repo, 'worktree', 'add', '-q', wt, '-b', 'feature')
  })

  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  const ask = (
    paths: string[],
    watched: string[] = [],
    env: NodeJS.ProcessEnv = {}
  ): ReturnType<typeof parseHeartbeat> => {
    const cmd = heartbeatCmd(PIECES, paths, watched)
    const res = spawnSync('sh', ['-c', cmd], {
      encoding: 'utf8',
      env: { ...envOutsideATab(), HOME: dir, ...env }
    })
    expect(res.status).toBe(0)
    return parseHeartbeat(res.stdout, PIECES)
  }

  it('answers a git checkout with its worktrees, and a plain folder with neither', () => {
    const plain = path.join(dir, 'plain')
    fs.mkdirSync(plain)
    const info = ask([repo, plain])
    expect(info.git.get(repo)?.isGit).toBe(true)
    expect(
      info.git
        .get(repo)
        ?.worktrees.map((w) => w.dir)
        .sort()
    ).toEqual([fs.realpathSync(repo), fs.realpathSync(wt)].sort())
    expect(info.git.get(repo)?.worktrees.find((w) => w.dir.endsWith('wt-feature'))?.branch).toBe(
      'feature'
    )
    expect(info.git.get(plain)).toEqual({
      isGit: false,
      worktrees: [],
      real: fs.realpathSync(plain)
    })
  })

  // PLATFORM§30
  it('marks a worktree whose folder was deleted while git holds it locked as gone, and not a locked one that is there', () => {
    const home = path.join(dir, 'locked trees')
    fs.mkdirSync(home)
    gitIn(home, 'init', '-q', '-b', 'main')
    gitIn(home, 'commit', '-q', '--allow-empty', '-m', 'one')
    for (const name of ['killed', 'running']) {
      gitIn(home, 'worktree', 'add', '-q', '-b', `worktree-${name}`, `trees/${name}`)
      gitIn(home, 'worktree', 'lock', `trees/${name}`)
    }
    fs.rmSync(path.join(home, 'trees', 'killed'), { recursive: true })
    const real = fs.realpathSync(home)
    expect(ask([home]).git.get(home)?.worktrees).toEqual([
      { dir: real, branch: 'main' },
      { dir: path.join(real, 'trees', 'killed'), branch: 'worktree-killed', gone: true },
      { dir: path.join(real, 'trees', 'running'), branch: 'worktree-running' }
    ])
  })

  // CC§2
  it('resolves a folder reached through a symlink, and says nothing for one that is gone', () => {
    const link = path.join(dir, 'api-link')
    fs.symlinkSync(repo, link)
    expect(ask([link]).git.get(link)?.real).toBe(fs.realpathSync(repo))
    const gone = path.join(dir, 'not-here')
    expect(ask([gone]).git.get(gone)?.real).toBeUndefined()
  })

  it('reaches a folder whose path carries quotes, spaces and a dollar', () => {
    const nasty = path.join(dir, "it's $here")
    fs.mkdirSync(path.join(nasty, '.git'), { recursive: true })
    expect(ask([nasty]).git.get(nasty)?.isGit).toBe(true)
  })

  it('leaves the time of each look on the machine, over the last one, even while the rest of that look is stuck', async () => {
    const home = fs.mkdtempSync(path.join(dir, 'looked-at-home-'))
    const mark = path.join(home, '.koloft', 'last-look')
    fs.mkdirSync(path.dirname(mark))
    fs.writeFileSync(mark, '1000\n')
    const startedAt = Math.floor(Date.now() / 1000)
    const stuck = {
      id: 'claude' as const,
      shell: 'exec sleep 60',
      shellAfterTheShellTabs: ':',
      linesStartWith: []
    }
    const look = spawn('sh', ['-c', heartbeatCmd([stuck], [])], {
      env: { ...envOutsideATab(), HOME: home },
      stdio: 'ignore',
      detached: true
    })
    try {
      await expect
        .poll(() => Number(fs.readFileSync(mark, 'utf8')), { timeout: 5000 })
        .toBeGreaterThanOrEqual(startedAt)
      expect(Number(fs.readFileSync(mark, 'utf8')) * 1000).toBeLessThanOrEqual(Date.now())
      expect(look.exitCode).toBeNull()
    } finally {
      process.kill(-look.pid!, 'SIGKILL')
    }
  }, 15_000)

  // PLATFORM§37
  it('passes on no folder for a Workbench shell whose folder was removed under it on Linux', () => {
    const [shell] = parseHeartbeat('shell pty-1\tbash\t/home/u/build (deleted)\n', PIECES).shells
    expect(shell).toEqual({ tabId: 'pty-1', name: 'bash', cwd: '' })
  })

  // CC§2
  it("tells the machine's resolved /tmp and its user id, where claude keeps each session's scratchpad", () => {
    expect(claudesTmp(ask([]))).toEqual({
      tmpRoot: fs.realpathSync('/tmp'),
      uid: process.getuid!()
    })
  })

  it("on Linux claude's scratchpad base follows CLAUDE_CODE_TMPDIR, then TMPDIR, as the Linux build reads os.tmpdir()", () => {
    const fakeBin = path.join(dir, 'linux-bin')
    fs.mkdirSync(fakeBin)
    fs.writeFileSync(path.join(fakeBin, 'uname'), '#!/bin/sh\necho Linux\n', { mode: 0o755 })
    const tmpdir = path.join(dir, 'tmpdir')
    const ccTmp = path.join(dir, 'cc-tmp')
    fs.mkdirSync(tmpdir)
    fs.mkdirSync(ccTmp)
    const onLinux = (env: Record<string, string>): string | undefined => {
      const res = spawnSync('sh', ['-c', heartbeatCmd(PIECES, [])], {
        encoding: 'utf8',
        env: { ...envOutsideATab(), PATH: `${fakeBin}:${process.env.PATH}`, ...env }
      })
      return claudesTmp(parseHeartbeat(res.stdout, PIECES))?.tmpRoot
    }
    expect(onLinux({ TMPDIR: tmpdir })).toBe(fs.realpathSync(tmpdir))
    expect(onLinux({ TMPDIR: tmpdir, CLAUDE_CODE_TMPDIR: ccTmp })).toBe(fs.realpathSync(ccTmp))
  })

  it('stamps every watched file and folder in the order asked, a missing one with an empty stamp, and still answers the folders', () => {
    const file = path.join(dir, 'watched.txt')
    fs.writeFileSync(file, 'abc')
    const info = ask([repo], [file, path.join(dir, 'gone.txt'), repo])
    expect(info.stamps).toHaveLength(3)
    expect(info.stamps[0]).toMatch(/^\d+\.\d+ 3$/)
    expect(info.stamps[1]).toBe('')
    expect(info.stamps[2]).toMatch(/^\d+\.\d+ \d+$/)
    expect(info.git.get(repo)?.isGit).toBe(true)
  })

  // PLATFORM§34 PLATFORM§37
  it("stamps the workspace's transcripts and the hook folder as wholes: an append, a same-size rewrite within one second, a new or a removed file each change the stamp, another project's files never do", () => {
    const home = path.join(dir, 'home')
    const projects = path.join(home, '.claude', 'projects')
    const hookDir = path.join(home, '.koloft', 'hook-sessions')
    const mine = path.join(projects, '-home-koh-api')
    const other = path.join(projects, '-srv-www')
    for (const d of [path.join(mine, 's1', 'subagents'), other, hookDir])
      fs.mkdirSync(d, { recursive: true })
    fs.writeFileSync(path.join(mine, 's1.jsonl'), 'a\n')
    fs.writeFileSync(path.join(mine, 's1', 'subagents', 'x.jsonl'), 'a\n')
    fs.writeFileSync(path.join(other, 's3.jsonl'), 'a\n')
    fs.writeFileSync(path.join(hookDir, 't1.json'), '{"event":"stop"}')
    const mirrors = (): ReturnType<typeof parseHeartbeat>['mirrors'] => {
      const res = spawnSync('sh', ['-c', heartbeatCmd(PIECES, [], [], CLAUDE_PROJECTS_OF_API)], {
        encoding: 'utf8',
        env: { ...envOutsideATab(), HOME: home }
      })
      expect(res.status).toBe(0)
      return parseHeartbeat(res.stdout, PIECES).mirrors
    }
    const hook = path.join(hookDir, 't1.json')
    fs.utimesSync(hook, 1_700_000_000.25, 1_700_000_000.25)
    const first = mirrors()
    expect(first.byWorkspace[0]).toMatch(/^\d+ \d+$/)
    expect(first.hooks).toMatch(/^\d+ \d+$/)

    fs.appendFileSync(path.join(other, 's3.jsonl'), 'b\n')
    fs.writeFileSync(path.join(projects, 'stray.jsonl'), 'a\n')
    expect(mirrors()).toEqual(first)

    fs.appendFileSync(path.join(mine, 's1', 'subagents', 'x.jsonl'), 'b\n')
    const appended = mirrors()
    expect(appended.byWorkspace[0]).not.toBe(first.byWorkspace[0])
    expect(appended.hooks).toBe(first.hooks)

    fs.writeFileSync(hook, '{"event":"ask"}X')
    fs.utimesSync(hook, 1_700_000_000.5, 1_700_000_000.5)
    const rewritten = mirrors()
    expect(rewritten.hooks).not.toBe(appended.hooks)
    expect(rewritten.byWorkspace[0]).toBe(appended.byWorkspace[0])

    fs.writeFileSync(path.join(hookDir, 't2.status.jsonl'), 'x\n')
    const added = mirrors()
    expect(added.hooks).not.toBe(rewritten.hooks)
    fs.rmSync(path.join(hookDir, 't2.status.jsonl'))
    expect(mirrors().hooks).not.toBe(added.hooks)
  }, 120_000)

  // CC§2 PLATFORM§37
  it("stamps the transcripts of a workspace whose Claude Code folder name was cut to its first 200 characters plus a suffix, so a line added there after the first copy is copied too, and another project's files never move the stamp", () => {
    const longWorkspace = `/home/koh/${'a-very-long-folder-name-'.repeat(9)}api`
    const cutTo = CLAUDE_CODE_CUTS_A_FOLDER_NAME_TO_ITS_FIRST_CHARS
    expect(encodeCwd(longWorkspace).length).toBeGreaterThan(cutTo)
    const home = fs.mkdtempSync(path.join(dir, 'long-home-'))
    const projects = path.join(home, '.claude', 'projects')
    const mine = path.join(projects, `${encodeCwd(longWorkspace).slice(0, cutTo)}-ezjn6r`)
    const other = path.join(projects, '-srv-www')
    for (const d of [mine, other]) fs.mkdirSync(d, { recursive: true })
    fs.writeFileSync(path.join(mine, 's1.jsonl'), 'a\n')
    fs.writeFileSync(path.join(other, 's3.jsonl'), 'a\n')
    const records = claudeRecordsFolder('/ud/remote/devbox')
    const stamp = (): string | undefined => {
      const cmd = heartbeatCmd(
        PIECES,
        [],
        [],
        [{ folder: records.from, subfolders: [records.subfolderOf(longWorkspace)] }]
      )
      const res = spawnSync('sh', ['-c', cmd], {
        encoding: 'utf8',
        env: { ...envOutsideATab(), HOME: home }
      })
      expect(res.status).toBe(0)
      return parseHeartbeat(res.stdout, PIECES).mirrors.byWorkspace[0]
    }
    const first = stamp()
    expect(first).toMatch(/^\d+ \d+$/)
    fs.appendFileSync(path.join(other, 's3.jsonl'), 'b\n')
    expect(stamp()).toBe(first)
    fs.appendFileSync(
      path.join(mine, 's1.jsonl'),
      '{"type":"ai-title","aiTitle":"Fix the login"}\n'
    )
    expect(stamp()).not.toBe(first)
  })

  it('stamps each extra folder it is asked to mirror under the home, one line apiece in the order asked, one that is a link to another folder too, so a change in one leaves the others and the workspace folders as they were', () => {
    const home = path.join(dir, 'home')
    const brain = path.join(home, '.gemini', 'antigravity', 'brain', 'c1')
    const other = path.join(home, 'elsewhere')
    const workspace = path.join(home, 'api')
    for (const d of [brain, other, workspace]) fs.mkdirSync(d, { recursive: true })
    fs.symlinkSync(other, path.join(home, 'other'))
    fs.writeFileSync(path.join(brain, 'transcript.jsonl'), 'a\n')
    fs.writeFileSync(path.join(other, 'x'), 'a\n')
    const beat = (): ReturnType<typeof parseHeartbeat> => {
      const cmd = heartbeatCmd(
        PIECES,
        [workspace],
        [],
        [],
        ['.gemini/antigravity/brain', 'other', 'gone']
      )
      const res = spawnSync('sh', ['-c', cmd], { env: { ...envOutsideATab(), HOME: home } })
      expect(res.status).toBe(0)
      return parseHeartbeat(answerOf(cmd, res.stdout).toString('utf8'), PIECES)
    }
    const first = beat()
    expect(first.mirrors.extras).toHaveLength(3)
    expect(first.mirrors.extras[2]).toBe(NO_FILES_THERE)
    expect(first.alive).toEqual([])
    expect([...first.git.keys()]).toEqual([workspace])

    fs.appendFileSync(path.join(brain, 'transcript.jsonl'), 'b\n')
    const after = beat().mirrors.extras
    expect(after[0]).not.toBe(first.mirrors.extras[0])
    expect(after.slice(1)).toEqual(first.mirrors.extras.slice(1))

    fs.appendFileSync(path.join(other, 'x'), 'b\n')
    const afterTheLinked = beat().mirrors.extras
    expect(afterTheLinked[1]).not.toBe(after[1])
    expect(afterTheLinked[0]).toBe(after[0])
  }, 120_000)

  it('says "no files there" for the transcripts of a machine that never ran a Claude Code session, so they are not copied, while Koloft’s own hook folder is made and always stamped, so its copy still shows a shell that breaks rsync', () => {
    const home = fs.mkdtempSync(path.join(dir, 'bare-home-'))
    const res = spawnSync('sh', ['-c', heartbeatCmd(PIECES, [], [], CLAUDE_PROJECTS_OF_API)], {
      encoding: 'utf8',
      env: { ...envOutsideATab(), HOME: home }
    })
    expect(res.status).toBe(0)
    const mirrors = parseHeartbeat(res.stdout, PIECES).mirrors
    expect(mirrors.byWorkspace[0]).toBe(NO_FILES_THERE)
    expect(mirrors.hooks).toMatch(/^\d+ \d+$/)
    expect(fs.existsSync(path.join(home, '.koloft', 'hook-sessions'))).toBe(true)
  })

  it('still stamps transcripts once the folder is there but every transcript was deleted, so the copy with --delete drops them here too', () => {
    const home = fs.mkdtempSync(path.join(dir, 'emptied-home-'))
    fs.mkdirSync(path.join(home, '.claude', 'projects', '-home-koh-api'), { recursive: true })
    const res = spawnSync(
      'sh',
      ['-c', heartbeatCmd(PIECES, [], [], CLAUDE_PROJECTS_OF_API, ['brain'])],
      { encoding: 'utf8', env: { ...envOutsideATab(), HOME: home } }
    )
    expect(res.status).toBe(0)
    const mirrors = parseHeartbeat(res.stdout, PIECES).mirrors
    expect(mirrors.byWorkspace[0]).toMatch(/^\d+ \d+$/)
    expect(mirrors.extras).toEqual([NO_FILES_THERE])
  })

  const TWO_ROLLOUTS = {
    first: path.join('2026', '12', '10', 'rollout-a.jsonl'),
    second: path.join('2026', '12', '11', 'rollout-b.jsonl'),
    notASession: null
  }

  // AGY§8 CODEX§15
  it.each<{
    agent: 'agy' | 'codex'
    where: string
    store: string
    linkedFrom?: string
    first: string
    second: string
    notASession: string | null
  }>([
    {
      agent: 'agy',
      where: 'its store',
      store: path.join('.gemini', 'antigravity-cli', 'conversations'),
      first: 'c1.db',
      second: 'c2.db',
      notASession: path.join('c1', 'nested.db')
    },
    {
      agent: 'codex',
      where: 'Koloft’s Codex home',
      store: path.join('.koloft', 'codex-home', 'sessions'),
      ...TWO_ROLLOUTS
    },
    {
      agent: 'codex',
      where: 'the ~/.codex that Koloft’s Codex home links to',
      store: path.join('.codex', 'sessions'),
      linkedFrom: path.join('.koloft', 'codex-home', 'sessions'),
      ...TWO_ROLLOUTS
    },
    {
      agent: 'codex',
      where: 'the ~/.codex of a machine Koloft never started Codex on',
      store: path.join('.codex', 'sessions'),
      ...TWO_ROLLOUTS
    }
  ])(
    "$agent's line on the machine changes when a session file appears in $where or leaves it, never when one grows",
    ({ agent, store, linkedFrom, first, second, notASession }) => {
      const home = fs.mkdtempSync(path.join(dir, `${agent}-home-`))
      if (linkedFrom) {
        fs.mkdirSync(path.join(home, store), { recursive: true })
        fs.mkdirSync(path.dirname(path.join(home, linkedFrom)), { recursive: true })
        fs.symlinkSync(path.join(home, store), path.join(home, linkedFrom))
      }
      const said = (): string[] => {
        const cmd = heartbeatCmd(PIECES, [])
        const res = spawnSync('sh', ['-c', cmd], { env: { ...envOutsideATab(), HOME: home } })
        expect(res.status).toBe(0)
        const parsed = parseHeartbeat(answerOf(cmd, res.stdout).toString('utf8'), PIECES)
        expect(parsed.alive).toEqual([])
        return parsed.saidByAgent.get(agent) ?? []
      }
      const put = (rel: string, text: string): void => {
        fs.mkdirSync(path.dirname(path.join(home, store, rel)), { recursive: true })
        fs.appendFileSync(path.join(home, store, rel), text)
      }
      const none = said()
      expect(none).toHaveLength(1)
      put(first, 'a')
      const one = said()
      expect(one).not.toEqual(none)
      put(first, 'a turn later')
      expect(said()).toEqual(one)
      if (notASession) {
        put(notASession, 'x')
        expect(said()).toEqual(one)
      }
      put(second, 'b')
      const two = said()
      expect(two).not.toEqual(one)
      fs.rmSync(path.join(home, store, second))
      expect(said()).toEqual(one)
    }
  )

  it('reads the lines before the first folder as tmux session names, never a stamp line', () => {
    const parsed = parseHeartbeat(
      'stamp 1.5 3\nstamp \nk-aaa\nk-bbb\n== /home/koh/api\ngit\nworktree /home/koh/api\n\n',
      PIECES
    )
    expect(parsed.stamps).toEqual(['1.5 3', ''])
    expect(parsed.alive).toEqual(['k-aaa', 'k-bbb'])
    expect(parsed.git.get('/home/koh/api')?.worktrees).toEqual([{ dir: '/home/koh/api' }])
  })

  // CC§8
  it('reads a claude tool call in flight from its toolshell, toolsize, toolproc and toollisten lines, in the time formats of Linux and macOS ps, never as a tmux session name', () => {
    const output = '/tmp/claude-1000/-home-node-proj/5110b36f/tasks/b356 kj9de.output'
    const parsed = parseHeartbeat(
      [
        'k-aaa',
        'toolscan',
        `toolshell 4242 ${output}`,
        `toolsize ${output}:1764750000.123456789:120`,
        'toolproc 4242 4242 1-02:03:04 00:00:05',
        'toolproc 4242 4250 01:05 1:02.25',
        'toollisten 4250',
        'toolps',
        ''
      ].join('\n'),
      PIECES
    )
    expect(claudesToolShells(parsed)).toEqual({
      outputs: [output],
      shells: [
        {
          output,
          pid: 4242,
          ageMs: ((26 * 60 + 3) * 60 + 4) * 1000,
          outputBytes: 120,
          listening: true,
          cpuMsByPid: new Map([
            [4242, 5000],
            [4250, 62_250]
          ])
        }
      ]
    })
    expect(parsed.alive).toEqual(['k-aaa'])
  })

  it('a heartbeat whose scan for tool calls did not run says nothing about them; one that found shells but could not list programs (no ps) names the shells and says nothing of their programs; a shell gone before ps ran is left out; one that found none says there are none', () => {
    const output = '/t/tasks/b1.output'
    const toolShells = (stdout: string): ToolShellsOnMachine | null =>
      claudesToolShells(parseHeartbeat(stdout, PIECES))
    expect(toolShells('k-aaa\n')).toBeNull()
    expect(toolShells(`toolscan\ntoolshell 4242 ${output}\n`)).toEqual({
      outputs: [output],
      shells: null
    })
    expect(toolShells(`toolscan\ntoolshell 4242 ${output}\ntoolps\n`)).toEqual({
      outputs: [output],
      shells: []
    })
    expect(toolShells('k-aaa\ntoolscan\n')).toEqual({
      outputs: [],
      shells: []
    })
  })

  // CC§8
  it('lists each command a claude runs, by the tasks file it writes, with its programs and whether one listens: one that replaced its shell and sends only its stdout elsewhere (`exec cmd > log`) too, one whose command sends its own output elsewhere (`for …; done < other > log 2>&1`) once, by its own output; never its child, a subshell it forked, a process that only reads such a file, a program left behind by a tool shell that ended, the child it detached, nor a process no claude started that writes one; and whatever bytes another command line holds', async () => {
    const tasks = path.join(fs.realpathSync(dir), 'sess-1', 'tasks')
    fs.mkdirSync(tasks, { recursive: true })
    const outputOf = (task: string): string => path.join(tasks, `${task}.output`)
    const log = path.join(fs.realpathSync(dir), 'elsewhere.log')
    fs.writeFileSync(outputOf('bshell'), 'twelve bytes')
    const leftBehind = path.join(dir, '.claude', 'worktrees', 'w', 'detaches.pl')
    fs.mkdirSync(path.dirname(leftBehind), { recursive: true })
    fs.writeFileSync(leftBehind, 'if (!fork) { setpgrp(0, 0); $| = 1; print $$ } sleep 60;')
    const parents: ChildProcess[] = []
    const groups: number[] = []
    const startedBy = async (
      parentName: string,
      commands: { writes?: string; readsOnFd12?: string; script: string }[]
    ): Promise<number[]> => {
      const parent = spawn(process.execPath, ['-e', STARTS_EACH_IN_ITS_OWN_GROUP, parentName], {
        stdio: ['ignore', 'pipe', 'ignore'],
        env: { ...envOutsideATab(), LC_ALL: 'C', COMMANDS: JSON.stringify(commands) }
      })
      parents.push(parent)
      const [said] = await once(readline.createInterface({ input: parent.stdout }), 'line')
      const pids: number[] = JSON.parse(said)
      groups.push(...pids)
      return pids
    }
    const runsItsProgram = (group: number): boolean =>
      spawnSync('pgrep', ['-g', String(group), '[Pp]erl|[Pp]ython']).status === 0
    const mine = (): ToolShellOnMachine[] =>
      (claudesToolShells(ask([], [], { LC_ALL: 'en_US.UTF-8' }))?.shells ?? [])
        .filter((s) => s.output.startsWith(tasks))
        .sort((a, b) => a.output.localeCompare(b.output))
    try {
      await startedBy('no agent', [{ writes: outputOf('bstray'), script: 'perl -e "sleep 60"; :' }])
      const [execd, loop, , shell] = await startedBy('claude', [
        { writes: outputOf('bexec'), script: `exec perl -e "sleep 60" > '${log}'` },
        {
          writes: outputOf('bloop'),
          script: `snap=shell-snapshots; for i in 1; do (perl -e "sleep 60"; :); done < '${outputOf('bstray')}' > '${log}' 2>&1; :`
        },
        {
          writes: outputOf('bserver'),
          script: 'snap=shell-snapshots; python3 -m http.server 0 --bind 127.0.0.1 2>/dev/null; :'
        },
        { writes: outputOf('bshell'), script: 'snap=shell-snapshots; perl -e "sleep 60"; :' },
        { writes: outputOf('bleft'), script: `snap=shell-snapshots; perl '${leftBehind}' & :` },
        { readsOnFd12: outputOf('bshell'), script: 'perl -e "sleep 60"; :' },
        { script: `perl -e "sleep 60" "$(printf '\\377 is not UTF-8')"; :` }
      ])
      await expect.poll(() => groups.every(runsItsProgram), { timeout: 10_000 }).toBe(true)
      await expect
        .poll(() => fs.readFileSync(outputOf('bleft'), 'utf8'), { timeout: 10_000 })
        .toMatch(/^\d+$/)
      groups.push(Number(fs.readFileSync(outputOf('bleft'), 'utf8')))
      await expect
        .poll(() => mine().map((s) => [s.output, s.listening]), { timeout: 10_000 })
        .toEqual([
          [outputOf('bexec'), false],
          [outputOf('bloop'), false],
          [outputOf('bserver'), true],
          [outputOf('bshell'), false]
        ])
      const [execdSeen, loopSeen, , shellSeen] = mine()
      expect([...execdSeen.cpuMsByPid.keys()]).toEqual([execd])
      expect(loopSeen.pid).toBe(loop)
      expect(shellSeen.pid).toBe(shell)
      expect(shellSeen.outputBytes).toBe(12)
      const perl = spawnSync('pgrep', ['-P', String(shell)], { encoding: 'utf8' })
      expect([...shellSeen.cpuMsByPid.keys()].sort()).toEqual(
        [shell, Number(perl.stdout.trim())].sort()
      )
    } finally {
      for (const group of groups) spawnSync('kill', ['--', `-${group}`])
      for (const parent of parents) parent.kill()
    }
  }, 30_000)

  it.runIf(process.platform === 'darwin')(
    'says nothing runs on a remote Mac when all a claude ran had ended by the time lsof looked',
    () => {
      const bin = path.join(dir, 'bin')
      fs.mkdirSync(bin)
      fs.writeFileSync(
        path.join(bin, 'ps'),
        `#!/bin/sh
case "$*" in
-axww*) printf '%s\\n' '4242 1 4242 claude' '${NO_PROCESS_ON_A_MAC_HAS_PID} 4242 ${NO_PROCESS_ON_A_MAC_HAS_PID} sh hook.sh' ;;
*) exec /bin/ps "$@" ;;
esac
`,
        { mode: 0o755 }
      )
      const heard = ask([], [], { PATH: `${bin}:${process.env.PATH}` })
      expect(claudesToolShells(heard)).toEqual({ outputs: [], shells: [] })
    }
  )
})
