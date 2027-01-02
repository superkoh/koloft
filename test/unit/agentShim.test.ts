import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { spawn, spawnSync } from 'child_process'

import {
  SHARED_FOLDER_AGENT_SHIM,
  REMOTE_AGENT_SHIM,
  buildRemoteAgentShim,
  buildSharedFolderAgentShim,
  folderAgentShim,
  verbsWaitingForOwner,
  writeAgentShim
} from '../../src/main/agentShim'
import { PLUGIN_FORMAT_VERSION, type PluginManifest } from '../../src/core/plugin'
import { CANNOT_WRITE_THE_REQUEST } from './helpers/agentShims'
import {
  MAY_HAVE_THE_ID_OF_ANOTHER_TAB,
  NEITHER_COPY_NOR_TASK,
  REFUSED_IN_THE_BACKGROUND
} from './helpers/backgroundJob'
import { writeAgentToolsSudoShims } from '../../src/plugins/passwords/main/sudoShim'
import {
  A_CLOSE_IS_ANSWERED_WITHIN_MS,
  AGENT_SHIM_WAITS_MS,
  answered,
  refused
} from '../../src/core/command'
import { CONNECTOR_WRITE_ASK_WAIT_MS } from '../../src/core/connector'
import { AgentRequests, replyJson, REQUEST_NAME } from '../../src/main/agentRequests'
import { passOf } from '../../src/main/tabPass'
import { fileNamingTheRunningKoloft } from './helpers/holderFile'
import { LIVE_PID_NOT_OURS_TO_SIGNAL } from './helpers/pidNotOursToSignal'
import { everyFileIn } from './helpers/tempFolder'
import { testCommands } from './helpers/testCommands'
import { A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN } from './helpers/busyMachine'
import { oncePerName, watchAndSweepJsonDrops, watchJsonDrops } from '../../src/main/jsonDrops'
import type { SessionInfo } from '../../src/shared/types'
import { agentGuide } from '../../src/shared/agentGuide'

const TAB = `pty-${process.pid.toString(36)}-1`
const AWKWARD = 'say "hi" to C:\\temp\\n\tand\n50% of 日本 ✓\n'

let base: string
let shimDir: string
let agentDir: string
let received: { argv: string[]; tabId: string }[]
let watcher: fs.FSWatcher | null

const commands = testCommands({
  echo: (args, caller) => {
    received.push({ argv: args, tabId: caller.tabId })
    return answered(args[0] ?? '')
  },
  fail: () => refused('it broke: "x"', 3),
  session: async () => {
    await new Promise((r) => setTimeout(r, AGENT_SHIM_WAITS_MS + 500))
    return answered('Answered Fix login.')
  }
})

const session = (tabId: string): SessionInfo => ({
  tabId,
  backendId: 'claude',
  host: 'local',
  sessionId: 's1',
  title: 'Fix login',
  cwd: '/w',
  treeRoot: '/w',
  alive: true,
  updatedAt: 1
})

const koloftsSide = (): AgentRequests =>
  new AgentRequests({
    commands,
    tab: () => ({ util: false }),
    session,
    enabled: () => true,
    alive: () => true
  })

function listen(dir: string): void {
  watcher = koloftsSide().watch(dir)
}

function run(
  script: string,
  args: string[],
  env: Record<string, string>
): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(script, args, {
      cwd: base,
      env: { PATH: '/usr/bin:/bin', PWD: base, ...env }
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (c) => (stdout += c))
    child.stderr.on('data', (c) => (stderr += c))
    child.on('close', (status) => resolve({ status: status ?? -1, stdout, stderr }))
  })
}

function answerEveryRequest(hookDir: string, raws: unknown[]): void {
  watcher = watchAndSweepJsonDrops(
    hookDir,
    oncePerName((name) => {
      const id = REQUEST_NAME.exec(name)?.[1]
      return id
        ? (raw): void => {
            raws.push(raw)
            fs.writeFileSync(path.join(hookDir, `res-${id}.json`), replyJson(answered('hi')))
            fs.rmSync(path.join(hookDir, name))
          }
        : null
    })
  )
}

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-agent-shim-')))
  shimDir = path.join(base, 'shim')
  agentDir = path.join(base, 'agent')
  fs.mkdirSync(shimDir)
  fs.mkdirSync(agentDir)
  fs.writeFileSync(path.join(shimDir, 'koloft'), SHARED_FOLDER_AGENT_SHIM, { mode: 0o755 })
  received = []
  watcher = null
})

afterEach(() => {
  watcher?.close()
  fs.rmSync(base, { recursive: true, force: true })
})

const claudeEnv = (): Record<string, string> => ({
  KOLOFT_AGENT_DIR: agentDir,
  KOLOFT_TAB_ID: TAB,
  KOLOFT_TAB_PASS: passOf(TAB),
  KOLOFT_PID_FILE: fileNamingTheRunningKoloft(base, process.pid)
})

describe('koloft command while Koloft is away and its tab goes on', () => {
  // ADR-0062
  it('says at once that Koloft is not running, in a tab with a folder of its own or the shared one, leaving no request behind, and works again once the next Koloft is there, one the sandbox lets it send no signal to included', async () => {
    const pidFile = path.join(base, 'the-koloft-there-is')
    const itsOwn = path.join(shimDir, 'koloft-own')
    const itsText = folderAgentShim('codex', agentDir, '/tmp/guide.txt', 'cannot write', pidFile)
    fs.writeFileSync(itsOwn, itsText, { mode: 0o755 })
    const shims = [itsOwn, path.join(shimDir, 'koloft')]
    const env = { ...claudeEnv(), KOLOFT_PID_FILE: pidFile }
    const ended = spawnSync('true').pid
    for (const left of [undefined, '', ended]) {
      if (left !== undefined) fs.writeFileSync(pidFile, String(left))
      for (const shim of shims) {
        const from = Date.now()
        expect(await run(shim, ['echo', 'hi'], env)).toEqual({
          status: 1,
          stdout: '',
          stderr: 'koloft: Koloft is not running.\n'
        })
        expect(Date.now() - from).toBeLessThan(AGENT_SHIM_WAITS_MS)
        expect(fs.readdirSync(agentDir)).toEqual([])
      }
    }

    watcher = watchJsonDrops(agentDir, (name) =>
      name.startsWith('req-')
        ? (raw): void => void koloftsSide().answerFor(TAB, agentDir, name, raw)
        : null
    )
    for (const there of [process.pid, LIVE_PID_NOT_OURS_TO_SIGNAL]) {
      fs.writeFileSync(pidFile, String(there))
      for (const shim of shims)
        expect(await run(shim, ['echo', 'hi'], env)).toEqual({
          status: 0,
          stdout: 'hi\n',
          stderr: ''
        })
    }
  })
})

describe('koloft command still waiting for an answer when Koloft leaves', () => {
  // ADR-0062
  it.each(['quits', 'restarts'])(
    'ends at once and says so when Koloft %s, in a tab with a folder of its own or the shared one',
    async (how) => {
      const pidFile = path.join(base, 'the-koloft-there-is')
      const itsOwn = path.join(shimDir, 'koloft-own')
      const itsText = folderAgentShim('agy', agentDir, '/tmp/guide.txt', 'cannot write', pidFile)
      fs.writeFileSync(itsOwn, itsText, { mode: 0o755 })
      for (const shim of [itsOwn, path.join(shimDir, 'koloft')]) {
        fs.writeFileSync(pidFile, String(process.pid))
        const asked = run(shim, ['session', 'answer'], { ...claudeEnv(), KOLOFT_PID_FILE: pidFile })
        await vi.waitUntil(
          () => fs.readdirSync(agentDir).length,
          A_STARTED_PROCESS_ACTS_ON_A_BUSY_MACHINE_WITHIN
        )
        const from = Date.now()
        if (how === 'quits') fs.rmSync(pidFile)
        else fs.writeFileSync(pidFile, String(process.ppid))
        expect(await asked).toEqual({
          status: 1,
          stdout: '',
          stderr: 'koloft: Koloft quit before it answered. Ask again once it is open.\n'
        })
        expect(Date.now() - from).toBeLessThan(AGENT_SHIM_WAITS_MS)
        for (const left of fs.readdirSync(agentDir)) fs.rmSync(path.join(agentDir, left))
      }
    }
  )
})

describe('how long koloft waits while Koloft is still at work on the answer', () => {
  const A_MACHINE_MIRROR_CARRIES_THE_ASK_AND_THE_ANSWER_WITHIN_MS = 10_000
  const TWO_SSH_CALLS_TO_A_SILENT_MACHINE_ARE_STOPPED_WITHIN_MS = 20_000
  const USUAL_MS = { shared: 10_000, own: 10_000, machine: 60_000 }

  async function waitedMs(words: string[]): Promise<typeof USUAL_MS> {
    const pidFile = fileNamingTheRunningKoloft(base, process.pid)
    const itsOwn = folderAgentShim('codex', agentDir, '/tmp/guide.txt', 'cannot write', pidFile)
    const waitedBy = async (script: string): Promise<number> => {
      const bin = fs.mkdtempSync(path.join(base, 'bin-'))
      const slept = path.join(bin, 'slept')
      const sleepsWithoutStartingAProgram = path.join(bin, 'bash-env')
      fs.writeFileSync(path.join(bin, 'koloft'), script, { mode: 0o755 })
      fs.writeFileSync(sleepsWithoutStartingAProgram, `sleep() { echo "$1" >> '${slept}'; }\n`)
      const r = await run(path.join(bin, 'koloft'), words, {
        ...claudeEnv(),
        HOME: base,
        BASH_ENV: sleepsWithoutStartingAProgram
      })
      expect(r.status).not.toBe(0)
      const naps = fs.readFileSync(slept, 'utf8').trim().split('\n')
      return naps.reduce((ms, seconds) => ms + Math.round(Number(seconds) * 1000), 0)
    }
    const [shared, own, machine] = await Promise.all(
      [SHARED_FOLDER_AGENT_SHIM, itsOwn, REMOTE_AGENT_SHIM].map(waitedBy)
    )
    return { shared, own, machine }
  }

  it('koloft session close waits longer than Koloft takes at most to answer a close, with room for the way there and back, in a session on this Mac and on another machine', async () => {
    for (const waited of Object.values(await waitedMs(['session', 'close', 'Fix login'])))
      expect(waited).toBeGreaterThanOrEqual(
        A_CLOSE_IS_ANSWERED_WITHIN_MS + A_MACHINE_MIRROR_CARRIES_THE_ASK_AND_THE_ANSWER_WITHIN_MS
      )
  })

  it('koloft todo waits the usual time and, on top of it, as long as two ssh calls to a machine that stays silent take, while another command waits the usual time', async () => {
    expect(await waitedMs(['note'])).toEqual(USUAL_MS)
    for (const words of [['todo'], ['todo', 'file', 'app', 'AGENTS.md']]) {
      const waited = await waitedMs(words)
      for (const where of ['shared', 'own', 'machine'] as const)
        expect(waited[where], `${words.join(' ')}, ${where}`).toBeGreaterThanOrEqual(
          USUAL_MS[where] + TWO_SSH_CALLS_TO_A_SILENT_MACHINE_ARE_STOPPED_WITHIN_MS
        )
    }
  })
})

describe('koloft command in a Claude session', () => {
  it('carries every argument to Koloft byte for byte and prints the answer byte for byte', async () => {
    listen(agentDir)
    const r = await run(path.join(shimDir, 'koloft'), ['echo', AWKWARD, ''], claudeEnv())
    expect(received).toEqual([{ argv: [AWKWARD, ''], tabId: TAB }])
    expect(r.stdout).toBe(`${AWKWARD}\n`)
    expect(r.status).toBe(0)
    expect(everyFileIn(agentDir)).toEqual([])
  })

  it('koloft session answer waits past the usual wait, while Koloft watches the session take the answer', async () => {
    listen(agentDir)
    const r = await run(
      path.join(shimDir, 'koloft'),
      ['session', 'answer', 'x', 'yes'],
      claudeEnv()
    )
    expect(r.stdout).toBe('Answered Fix login.\n')
    expect(r.status).toBe(0)
  }, 30_000)

  it('prints a refusal on stderr and exits with the code Koloft gave', async () => {
    listen(agentDir)
    const r = await run(path.join(shimDir, 'koloft'), ['fail'], claudeEnv())
    expect(r.stdout).toBe('')
    expect(r.stderr).toBe('it broke: "x"\n')
    expect(r.status).toBe(3)
  })

  it('an answer for a koloft command that already went away is never written, so a secret meant for it does not stay on disk', async () => {
    const requests = new AgentRequests({
      commands,
      tab: () => ({ util: false }),
      session,
      enabled: () => true,
      alive: (pid) => pid !== 4242
    })
    await requests.answer(agentDir, 'req-gone.json', {
      tabId: TAB,
      pass: passOf(TAB),
      argv: ['echo', 'hunter2'],
      cwd: base,
      pid: 4242
    })
    await requests.answer(agentDir, 'req-here.json', {
      tabId: TAB,
      pass: passOf(TAB),
      argv: ['echo', 'hi'],
      cwd: base,
      pid: 4243
    })
    expect(everyFileIn(agentDir)).toEqual(['res-here.json'])
  })

  it('outside a live Koloft session it says so and exits 1 without writing a request', async () => {
    const r = await run(path.join(shimDir, 'koloft'), ['help'], {
      ...claudeEnv(),
      KOLOFT_AGENT_DIR: ''
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/^koloft: /)
    expect(fs.readdirSync(agentDir)).toEqual([])
  })
})

// CC§5 ADR-0052
describe.each([
  {
    where: 'on this Mac',
    script: SHARED_FOLDER_AGENT_SHIM,
    requestsGoTo: () => agentDir,
    itsTab: claudeEnv
  },
  {
    where: 'on another machine',
    script: REMOTE_AGENT_SHIM,
    requestsGoTo: () => path.join(base, '.koloft', 'hook-sessions'),
    itsTab: () => ({ HOME: base, KOLOFT_TAB_ID: TAB, KOLOFT_TAB_PASS: passOf(TAB) })
  }
])(
  'koloft command $where in a background copy or task, which has the tab id and pass of another session',
  ({ script, requestsGoTo, itsTab }) => {
    async function koloft(args: string[], jobEnv: Record<string, string>) {
      const shim = path.join(base, 'koloft-under-test')
      fs.writeFileSync(shim, script, { mode: 0o755 })
      fs.mkdirSync(requestsGoTo(), { recursive: true })
      const requests: unknown[] = []
      answerEveryRequest(requestsGoTo(), requests)
      return { ...(await run(shim, args, { ...itsTab(), ...jobEnv })), requests }
    }

    it.each(['koloft session close', 'koloft open https://a.example/', 'koloft help', 'koloft'])(
      '%s asks Koloft nothing, and says that it runs in the background and nothing was done',
      async (typed) => {
        for (const { who, itsEnv } of MAY_HAVE_THE_ID_OF_ANOTHER_TAB)
          expect(await koloft(typed.split(' ').slice(1), itsEnv()), who).toEqual({
            status: 1,
            stdout: '',
            stderr: expect.stringMatching(REFUSED_IN_THE_BACKGROUND),
            requests: []
          })
        expect(fs.readdirSync(requestsGoTo())).toEqual([])
      }
    )

    it.each(NEITHER_COPY_NOR_TASK)(
      '$who is not taken for one: its request goes out as its tab',
      async ({ itsEnv }) => {
        expect(await koloft(['session', 'close'], itsEnv())).toEqual({
          status: 0,
          stdout: 'hi\n',
          stderr: '',
          requests: [
            expect.objectContaining({ tabId: TAB, pass: passOf(TAB), argv: ['session', 'close'] })
          ]
        })
      }
    )
  }
)

describe('koloft command in a Claude session on a remote machine', () => {
  function runOnTheMachine(
    sessionEnvOfMine: string,
    env: Record<string, string>
  ): Promise<{ status: number; stdout: string; raws: unknown[]; hookDir: string }> {
    const hookDir = path.join(base, '.koloft', 'hook-sessions')
    const remoteShim = path.join(base, 'machine-bin', 'koloft')
    fs.mkdirSync(path.dirname(remoteShim))
    fs.writeFileSync(remoteShim, REMOTE_AGENT_SHIM, { mode: 0o755 })
    fs.writeFileSync(
      path.join(shimDir, 'tmux'),
      `#!/bin/sh
case "$1" in
  list-panes) printf '%s k-mine\\n99999 k-other\\n' ${process.pid} ;;
  display-message) if [ "$4" = %3 ]; then echo k-other; else echo k-mine; fi ;;
  show-environment) [ "$3" = k-mine ] && printf '%b' "${sessionEnvOfMine}" | grep "^$4="; [ "$3" = k-other ] && echo "$4=other-$4" ;;
esac
exit 0
`,
      { mode: 0o755 }
    )
    fs.mkdirSync(hookDir, { recursive: true })
    const raws: unknown[] = []
    answerEveryRequest(hookDir, raws)
    return run(remoteShim, ['echo', 'hi'], {
      HOME: base,
      PATH: `${shimDir}:/usr/bin:/bin`,
      KOLOFT_TAB_ID: TAB,
      TMUX: '/tmp/tmux-1/koloft,1,0',
      TMUX_PANE: '%0',
      ...env
    }).then((r) => ({ ...r, raws, hookDir }))
  }

  it('inside a tmux session whose own environment Koloft gave a tab id and pass, as it does when it attaches after a restart, sends those, not the ones the process started with', async () => {
    const r = await runOnTheMachine('KOLOFT_TAB_ID=now-id\\nKOLOFT_TAB_PASS=now-pass\\n', {
      KOLOFT_TAB_PASS: 'from-the-start'
    })
    expect(r.stdout).toBe('hi\n')
    expect(r.raws).toEqual([
      expect.objectContaining({ tabId: 'now-id', pass: 'now-pass', tmux: 'k-mine' })
    ])
  })

  // ADR-0039 ADR-0052
  it('run by a Codex server an earlier tab started, outside tmux, sends the tab id and pass that server started with', async () => {
    const r = await runOnTheMachine('', {
      KOLOFT_TAB_ID: 'first-tab',
      KOLOFT_TAB_PASS: 'first-pass',
      TMUX: '',
      TMUX_PANE: ''
    })
    expect(r.stdout).toBe('hi\n')
    expect(r.raws).toEqual([
      expect.objectContaining({ tabId: 'first-tab', pass: 'first-pass', tmux: '' })
    ])
  })

  it('finds its tmux session by the processes it runs under, so a TMUX_PANE naming another tab’s pane does not hand it that tab’s pass', async () => {
    const r = await runOnTheMachine('', { KOLOFT_TAB_PASS: 'mine', TMUX_PANE: '%3' })
    expect(r.raws).toEqual([expect.objectContaining({ tabId: TAB, pass: 'mine', tmux: 'k-mine' })])
  })

  it('writes its request, naming its tab, its pass and its tmux session, into the folder the mirror brings back, and prints the answer Koloft writes beside it', async () => {
    const { raws, hookDir, ...r } = await runOnTheMachine('', { KOLOFT_TAB_PASS: 'p1' })
    expect(r.stdout).toBe('hi\n')
    expect(raws).toEqual([
      {
        tabId: TAB,
        tmux: 'k-mine',
        pass: 'p1',
        argv: ['echo', 'hi'],
        cwd: base,
        pid: expect.any(Number)
      }
    ])
    expect(fs.readdirSync(hookDir)).toEqual([])
  })

  const ONLY_NO_ANSWER = /^koloft: Koloft did not answer\.\n$/
  it.each([
    {
      when: 'Koloft last reached that machine 7 minutes ago, it says so and that its computer is asleep or offline or Koloft is closed',
      lastLookMinutesAgo: 7,
      said: /^koloft: Koloft did not answer\. .*\b7 minutes ago\b.*asleep or offline.*Koloft is closed.*\n$/
    },
    {
      when: 'Koloft reached that machine moments ago, it says only that Koloft did not answer',
      lastLookMinutesAgo: 0,
      said: ONLY_NO_ANSWER
    },
    {
      when: 'Koloft never left a mark on that machine, it says only that Koloft did not answer',
      lastLookMinutesAgo: undefined,
      said: ONLY_NO_ANSWER
    }
  ])(
    'when nobody answers and $when, exits 1 and takes its request back',
    async ({ lastLookMinutesAgo, said }) => {
      const hookDir = path.join(base, '.koloft', 'hook-sessions')
      fs.mkdirSync(hookDir, { recursive: true })
      if (lastLookMinutesAgo !== undefined) {
        const lookedAt = Math.floor(Date.now() / 1000) - lastLookMinutesAgo * 60
        fs.writeFileSync(path.join(base, '.koloft', 'last-look'), `${lookedAt}\n`)
      }
      const remoteShim = path.join(base, 'koloft-on-the-machine')
      fs.writeFileSync(remoteShim, REMOTE_AGENT_SHIM, { mode: 0o755 })
      const sleepThatTakesNoTime = path.join(shimDir, 'sleep')
      fs.writeFileSync(sleepThatTakesNoTime, '#!/bin/sh\nexit 0\n', { mode: 0o755 })

      const r = await run(remoteShim, ['session', 'list'], {
        HOME: base,
        PATH: `${shimDir}:/usr/bin:/bin`,
        KOLOFT_TAB_ID: TAB
      })
      expect(r.status).toBe(1)
      expect(r.stdout).toBe('')
      expect(r.stderr).toMatch(said)
      expect(fs.readdirSync(hookDir)).toEqual([])
    },
    30_000
  )

  it('killed while it waits, it takes its request back, so no answer is ever written for nobody', async () => {
    const hookDir = path.join(base, '.koloft', 'hook-sessions')
    const remoteShim = path.join(base, 'machine-bin', 'koloft')
    fs.mkdirSync(path.dirname(remoteShim))
    fs.mkdirSync(hookDir, { recursive: true })
    fs.writeFileSync(remoteShim, REMOTE_AGENT_SHIM, { mode: 0o755 })
    const child = spawn(remoteShim, ['secret', 'sudo', 'Password:', 'x'], {
      env: { HOME: base, PATH: '/usr/bin:/bin', KOLOFT_TAB_ID: TAB }
    })
    const closed = new Promise((resolve) => child.on('close', resolve))
    while (!fs.readdirSync(hookDir).some((n) => REQUEST_NAME.test(n)))
      await new Promise((r) => setTimeout(r, 20))
    child.kill('SIGTERM')
    await closed
    expect(fs.readdirSync(hookDir)).toEqual([])
  })
})

describe('koloft command in a Codex session', () => {
  let requestDir: string

  beforeEach(() => {
    requestDir = path.join(base, 'codex-requests')
    fs.mkdirSync(requestDir)
    writeAgentShim(
      shimDir,
      requestDir,
      'codex',
      CANNOT_WRITE_THE_REQUEST.codex,
      writeAgentToolsSudoShims
    )
  })

  afterEach(() => {
    fs.chmodSync(requestDir, 0o700)
    fs.rmSync(requestDir, { recursive: true, force: true })
  })

  it('names no tab, as its request folder is written into the script, and carries the pass the tab was given', async () => {
    const tab = new AgentRequests({
      commands,
      tab: () => undefined,
      session,
      enabled: () => true,
      alive: () => true
    })
    const raws: unknown[] = []
    watcher = watchJsonDrops(requestDir, (name) =>
      name.startsWith('req-')
        ? (raw): void => {
            raws.push(raw)
            void tab.answerFor(TAB, requestDir, name, raw)
          }
        : null
    )
    const r = await run(path.join(shimDir, 'koloft'), ['echo', 'hi'], {
      KOLOFT_TAB_PASS: passOf(TAB)
    })
    expect(r.stdout).toBe('hi\n')
    expect(received).toEqual([{ argv: ['hi'], tabId: TAB }])
    expect(raws[0]).not.toHaveProperty('tabId')
  })

  it('in a read-only sandbox it still prints its guide', async () => {
    fs.chmodSync(requestDir, 0o555)
    for (const args of [['help'], [], ['--help']]) {
      const guide = await run(path.join(shimDir, 'koloft'), args, {})
      expect(guide.status).toBe(0)
      expect(guide.stdout).toBe(agentGuide() + '\n')
    }
  })
})

describe('koloft command in a Codex or Antigravity session says which agent it runs in, and what stops it', () => {
  it.each([
    ['codex', 'Codex'],
    ['agy', 'Antigravity']
  ] as const)(
    'once Koloft lets go of it, a %s session says it is a %s session no longer linked to Koloft, and exits 1',
    async (backend, label) => {
      writeAgentShim(
        shimDir,
        path.join(base, `${backend}-requests`),
        backend,
        CANNOT_WRITE_THE_REQUEST[backend],
        writeAgentToolsSudoShims
      )
      const r = await run(path.join(shimDir, 'koloft'), ['note'], {})
      expect(r.status).toBe(1)
      expect(r.stderr).toBe(`koloft: this ${label} session is no longer linked to Koloft.\n`)
    }
  )

  it.each([
    ['codex', 'koloft: this sandbox is read-only, so koloft cannot run here.'],
    ['agy', 'koloft: could not reach Koloft.']
  ] as const)(
    'a %s session that cannot write its request prints only "%s", and exits 1',
    async (backend, said) => {
      const requestDir = path.join(base, `${backend}-requests`)
      fs.mkdirSync(requestDir, { mode: 0o555 })
      writeAgentShim(
        shimDir,
        requestDir,
        backend,
        CANNOT_WRITE_THE_REQUEST[backend],
        writeAgentToolsSudoShims
      )
      try {
        const r = await run(path.join(shimDir, 'koloft'), ['note'], {})
        expect(r.status).toBe(1)
        expect(r.stderr).toBe(`${said}\n`)
      } finally {
        fs.chmodSync(requestDir, 0o700)
      }
    }
  )
})

describe('koloft connector-setup in a Codex session whose sandbox is read-only', () => {
  it.each([['capture'], ['oauth'], ['ask-paste']])(
    'connector-setup %s fails at once with the plain read-only line instead of waiting for the owner',
    async (sub) => {
      const requestDir = path.join(base, 'codex-read-only-requests')
      fs.mkdirSync(requestDir, { mode: 0o555 })
      writeAgentShim(
        shimDir,
        requestDir,
        'codex',
        CANNOT_WRITE_THE_REQUEST.codex,
        writeAgentToolsSudoShims
      )
      try {
        const began = Date.now()
        const r = await run(path.join(shimDir, 'koloft'), ['connector-setup', sub], {})
        expect(r.status).toBe(1)
        expect(r.stderr).toBe(`${CANNOT_WRITE_THE_REQUEST.codex}\n`)
        expect(Date.now() - began).toBeLessThan(AGENT_SHIM_WAITS_MS)
        expect(fs.readdirSync(requestDir)).toEqual([])
      } finally {
        fs.chmodSync(requestDir, 0o700)
      }
    }
  )
})

describe('dynamic waitsForOwner long-wait branches in local and remote shims', () => {
  const samplePlugins: PluginManifest[] = [
    {
      formatVersion: PLUGIN_FORMAT_VERSION,
      id: 'service-a',
      name: 'Service A',
      does: 'Test connector A',
      mandatory: false,
      needs: [],
      kind: 'connector',
      commands: [{ verb: 'mail', waitsForOwner: true }, { verb: 'plain' }]
    },
    {
      formatVersion: PLUGIN_FORMAT_VERSION,
      id: 'service-b',
      name: 'Service B',
      does: 'Test connector B',
      mandatory: false,
      needs: [],
      kind: 'connector',
      commands: [{ verb: 'chat', waitsForOwner: true }]
    }
  ]

  it('collects waitsForOwner verbs without duplicates and rejects unsafe shell characters', () => {
    expect(verbsWaitingForOwner(samplePlugins)).toEqual(['mail', 'chat'])
    expect(() =>
      verbsWaitingForOwner([
        {
          formatVersion: PLUGIN_FORMAT_VERSION,
          id: 'bad',
          name: 'Bad',
          does: 'Bad',
          mandatory: false,
          needs: [],
          commands: [{ verb: 'bad;rm', waitsForOwner: true }]
        }
      ])
    ).toThrow(/Unsafe verb/)
  })

  it('emits an 11-minute wait limit in shared, folder, and remote shims for waitsForOwner commands and executes cleanly', async () => {
    const sharedScript = buildSharedFolderAgentShim(samplePlugins)
    const remoteScript = buildRemoteAgentShim(samplePlugins)
    const folderScript = folderAgentShim(
      'codex',
      agentDir,
      '/tmp/guide.txt',
      'cannot write',
      undefined,
      samplePlugins
    )

    expect(sharedScript).toContain('case "$1" in mail|chat) limit=13200 ;; esac')
    expect(folderScript).toContain('case "$1" in mail|chat) limit=13200 ;; esac')
    expect(remoteScript).toContain('case "$1" in mail|chat) limit=2640 ;; esac')

    const localShim = path.join(shimDir, 'koloft-long-wait')
    fs.writeFileSync(localShim, sharedScript, { mode: 0o755 })
    const localCommands = testCommands({
      mail: (args) => answered(`mail:${args.join(' ')}`)
    })
    watcher = new AgentRequests({
      commands: localCommands,
      tab: () => ({ util: false }),
      session,
      enabled: () => true,
      alive: () => true
    }).watch(agentDir)
    const r = await run(localShim, ['mail', 'send'], claudeEnv())
    expect(r.status).toBe(0)
    expect(r.stdout).toBe('mail:send\n')
  })
})

describe('how long koloft waits for an answer to a gh command', () => {
  const ON_THE_LIST = ['gh', 'repo', 'delete', 'o/r']
  const OTHERS_ON_THE_LIST = [
    ['gh-ask', 'repo', 'delete', 'o/r'],
    ['gh', 'api', '-XDELETE', 'repos/o/r/keys/7'],
    ['gh', '--account', 'bob', 'repo', 'delete', 'o/r'],
    ['gh', 'repo', '--account=bob', 'delete', 'o/r'],
    ['gh', 'repo', 'delete', 'o/r', '--account', 'bob'],
    ['gh', 'api', '--account', 'bob', '-XDELETE', 'repos/o/r/keys/7'],
    ['gh', '--account=bob', 'api', 'repos/o/r/keys/7', '-X', 'DELETE']
  ]
  const EVERYDAY = [
    ['gh', '--account', 'bob', 'pr', 'view', '5'],
    ['gh', 'pr', 'view', '5'],
    ['gh', 'issue', 'comment', '5', '--body', 'delete the keys']
  ]
  const GIVES_UP = { status: 1, stdout: '', stderr: 'koloft: Koloft did not answer.\n' }
  const THE_OWNER_HAS_S = CONNECTOR_WRITE_ASK_WAIT_MS / 1000

  async function waits(
    shim: string,
    words: string[],
    env: Record<string, string>,
    requestsIn: string,
    answerAfterS = Infinity
  ): Promise<{ status: number; stdout: string; stderr: string; seconds: number }> {
    const slept = path.join(base, 'slept')
    const sleepThatStartsNoProcess = path.join(base, 'sleep-that-starts-no-process')
    const answer = replyJson(answered('allowed'))
    fs.writeFileSync(
      sleepThatStartsNoProcess,
      `exec 9>'${slept}'
slept_ms=0
sleep() {
  local s req
  printf -v s %.3f "$1"
  slept_ms=$((slept_ms + 10#\${s/./}))
  echo "$slept_ms" >&9
  [ "$slept_ms" = ${answerAfterS * 1000} ] || return 0
  for req in '${requestsIn}'/req-*.json; do
    printf %s '${answer}' > '${requestsIn}'/res-"\${req##*/req-}"
  done
}
`
    )
    const r = await run(shim, words, { ...env, BASH_ENV: sleepThatStartsNoProcess })
    const seconds = Number(fs.readFileSync(slept, 'utf8').trim().split('\n').at(-1)) / 1000
    return { ...r, seconds }
  }

  async function expectWaits(
    shim: string,
    env: Record<string, string>,
    requestsIn: string,
    everydayS: number
  ): Promise<void> {
    for (const words of EVERYDAY)
      expect(await waits(shim, words, env, requestsIn), words.join(' ')).toEqual({
        ...GIVES_UP,
        seconds: everydayS
      })

    const answeredLate: [string[], number][] = [
      [ON_THE_LIST, THE_OWNER_HAS_S + 1],
      ...OTHERS_ON_THE_LIST.map((words): [string[], number] => [words, 2 * everydayS])
    ]
    for (const [words, late] of answeredLate)
      expect(await waits(shim, words, env, requestsIn, late), words.join(' ')).toEqual({
        status: 0,
        stdout: 'allowed\n',
        stderr: '',
        seconds: late
      })
  }

  it('on this Mac the usual 10 seconds for an everyday one, while one the owner is asked about still takes an answer that comes after the 10 minutes the owner has', async () => {
    await expectWaits(path.join(shimDir, 'koloft'), claudeEnv(), agentDir, 10)
  })

  it('on a remote machine 60 seconds for an everyday one, while one the owner is asked about still takes an answer that comes after the 10 minutes the owner has, and gives up soon after', async () => {
    const shim = path.join(base, 'koloft-on-the-machine')
    fs.writeFileSync(shim, REMOTE_AGENT_SHIM, { mode: 0o755 })
    const requestsIn = path.join(base, '.koloft', 'hook-sessions')
    const env = { HOME: base, KOLOFT_TAB_ID: TAB }
    await expectWaits(shim, env, requestsIn, 60)

    const { seconds, ...unanswered } = await waits(shim, ON_THE_LIST, env, requestsIn)
    expect(unanswered).toEqual(GIVES_UP)
    expect(seconds).toBeGreaterThan(THE_OWNER_HAS_S)
    expect(seconds).toBeLessThan(THE_OWNER_HAS_S + 120)
  })
})
