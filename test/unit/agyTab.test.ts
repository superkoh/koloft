import fs from 'fs'
import http from 'http'
import type { AddressInfo } from 'net'
import os from 'os'
import path from 'path'
import { spawn, spawnSync } from 'child_process'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Machine } from '../../src/main/host/machine'
import {
  agyConversations,
  agyConversationTitle,
  agyPendingAsk,
  agyReply,
  agySend
} from '../../src/agents/agy/main/agyMachine'
import { pendingOf, replyToQuestions } from '../../src/agents/agy/main/agyApi'
import {
  agyTranscript,
  annotationFile,
  historyEntries,
  parseAnnotationTitle,
  summariesDb
} from '../../src/agents/agy/main/agyStore'
import type { HistoryEntry } from '../../src/agents/kit/main/storedSessions'
import {
  AGY_BRAIN_FLAGS,
  agyApiCmd,
  agyTitleCmd,
  parseAgyConfig,
  readAgyConfigCmd,
  type AgyApiAction
} from '../../src/agents/agy/main/agyTab'
import { LOOK_AT_THE_SHELL_FILES } from '../../src/main/remote/gitAccounts'
import { remoteAnswerCommand } from '../../src/main/remote/install'
import { answerOf } from '../../src/main/remote/ssh'
import { appendTranscript, writeSettings, writeSummaries } from './helpers/agyStore'
import {
  boxToRun,
  momentOf,
  neverAsked,
  toolCall,
  toRun,
  trajectoryOf,
  waitedAndRan,
  waitedAndWasRefused,
  waits
} from './helpers/agySteps'
import { standInMachine } from './helpers/standInMachine'
import {
  leaveUnread,
  NEVER_SETTLES,
  NO_MESSAGE_OF_THE_USERS_KNOWN_TO_WAIT,
  NOT_KNOWN_TO_BE_STOPPED_BY_ESC,
  startsWhatWaits,
  STOPPED_BY_ESC,
  RUNS_A_NEW_TURN,
  STILL_STOPPING,
  type AgyAnswer
} from './helpers/agyUnread'

let home: string

function onMachine(cmd: string): { code: number | null; stdout: string } {
  const r = spawnSync('/bin/sh', ['-c', cmd], {
    env: { HOME: home, PATH: '/usr/bin:/bin' }
  })
  return { code: r.status, stdout: answerOf(cmd, r.stdout).toString('utf8') }
}

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-machine-')))
})

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true })
})

describe('the command Koloft runs on a remote machine to list its Antigravity conversations (AGY§8)', () => {
  const nodeOfKoloftThere = (): void => {
    const bin = path.join(home, '.koloft', 'node', 'bin')
    fs.mkdirSync(bin, { recursive: true })
    fs.symlinkSync(process.execPath, path.join(bin, 'node'))
  }
  const listed = async (): Promise<HistoryEntry[]> => {
    const rows = await agyConversations(standInMachine('devbox', { run: onMachine }), ['work'])
    return historyEntries(rows).filter((entry) => !entry.leftOutOfLists)
  }

  it("lists the machine's conversations with nothing of Koloft's there but its Node, leaving out one whose own db was deleted, and fails while that Node is missing, so a machine not ready yet never reads as one with no conversations", async () => {
    await expect(listed()).rejects.toThrow()
    nodeOfKoloftThere()
    writeSummaries(path.join(home, '.gemini'), [
      {
        conversation_id: 'c1',
        title: 'On the box',
        workspace_uris: JSON.stringify(['file:///home/me/proj']),
        step_count: 3
      },
      { conversation_id: 'c2', title: 'Never used', step_count: 0 },
      {
        conversation_id: 'c3',
        title: 'Deleted',
        workspace_uris: JSON.stringify(['file:///home/me/proj']),
        dbRemoved: true
      },
      {
        conversation_id: 'c4',
        workspace_uris: JSON.stringify(['file:///home/me/proj']),
        step_count: 0
      },
      {
        conversation_id: 'c5',
        workspace_uris: JSON.stringify(['file:///home/me/proj']),
        step_count: 0
      }
    ])
    const gemini = path.join(home, '.gemini')
    appendTranscript(agyTranscript(gemini, 'c5'), [])
    const c4 = agyTranscript(gemini, 'c4')
    appendTranscript(c4, [{ type: 'USER_INPUT' }])
    const usedAt = new Date(Date.UTC(2026, 10, 20, 7, 48, 48))
    fs.utimesSync(c4, usedAt, usedAt)
    fs.mkdirSync(path.dirname(annotationFile(gemini, 'c4')), { recursive: true })
    fs.writeFileSync(annotationFile(gemini, 'c4'), 'title:"Caught up by hand"\n')
    expect(await listed()).toEqual([
      expect.objectContaining({ id: 'c1', name: 'On the box', cwd: '/home/me/proj' }),
      expect.objectContaining({
        id: 'c4',
        name: 'Caught up by hand',
        cwd: '/home/me/proj',
        updatedAt: usedAt.getTime() / 1000
      })
    ])
  })

  it("leaves out the runs a script started there with agy -p once the machine user's own settings or those of an account Koloft still has turn them off, still lists the machine when one of those files holds no settings, and lists them all on an agy before 1.6.4, which does not say which those are", async () => {
    nodeOfKoloftThere()
    const gemini = path.join(home, '.gemini')
    const inProj = { workspace_uris: JSON.stringify(['file:///home/me/proj']) }
    const ids = async (): Promise<string[]> => (await listed()).map((entry) => entry.id).sort()
    writeSummaries(gemini, [
      { conversation_id: 'scripted', ...inProj, non_top_level: 1 },
      { conversation_id: 'typed', ...inProj, non_top_level: 0 }
    ])
    const accountFolder = (name: string): string => path.join(home, '.koloft', 'agy', name)
    writeSettings(accountFolder('removed-from-koloft'), { showHeadlessSessions: false })
    writeSettings(accountFolder('work'), null)
    writeSettings(gemini, null)
    expect(await ids()).toEqual(['scripted', 'typed'])
    writeSettings(accountFolder('work'), { showHeadlessSessions: false })
    expect(await ids()).toEqual(['typed'])
    writeSettings(gemini, { showHeadlessSessions: true })
    expect(await ids()).toEqual(['scripted', 'typed'])
    writeSettings(gemini, { showHeadlessSessions: false })
    expect(await ids()).toEqual(['typed'])

    fs.rmSync(summariesDb(gemini))
    writeSummaries(gemini, [
      { conversation_id: 'scripted', ...inProj },
      { conversation_id: 'typed', ...inProj }
    ])
    expect(await ids()).toEqual(['scripted', 'typed'])
  })

  it('reads one conversation title on the remote machine even when step_count is 0, falling back to its annotations pbtxt', () => {
    nodeOfKoloftThere()
    const remoteGemini = path.join(home, '.gemini')
    writeSummaries(remoteGemini, [
      { conversation_id: 'c-zero', title: 'Zero step title', step_count: 0 },
      { conversation_id: 'c-ann', title: '', step_count: 0 }
    ])
    const ann = annotationFile(remoteGemini, 'c-ann')
    fs.mkdirSync(path.dirname(ann), { recursive: true })
    fs.writeFileSync(ann, 'title:"Remote annotation title"\n')

    const readTitle = (id: string): string | undefined => {
      const parsed = JSON.parse(onMachine(agyTitleCmd(id)).stdout) as {
        title?: string
        pbtxt?: string
      }
      return parsed.title || (parsed.pbtxt ? parseAnnotationTitle(parsed.pbtxt) : undefined)
    }
    expect(readTitle('c-zero')).toBe('Zero step title')
    expect(readTitle('c-ann')).toBe('Remote annotation title')
    expect(readTitle('c-missing')).toBeUndefined()
  })
})

it("the read of a machine's agy settings brings every Koloft account's trust list there, so a resume on another account can carry it (AGY§5)", () => {
  const cmd = readAgyConfigCmd('work')
  expect(parseAgyConfig(onMachine(cmd).stdout).accountsSettings).toEqual([])
  for (const [account, trusted] of [
    ['work', []],
    ['spent', ['/home/me/proj']]
  ] as const) {
    const dir = path.join(home, '.koloft', 'agy', account, 'antigravity-cli')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'settings.json'),
      JSON.stringify({ trustedWorkspaces: trusted })
    )
  }
  const config = parseAgyConfig(onMachine(cmd).stdout)
  expect(config.ownSettings).toEqual({ trustedWorkspaces: [] })
  expect(config.accountsSettings).toHaveLength(2)
  expect(config.accountsSettings).toContainEqual({ trustedWorkspaces: ['/home/me/proj'] })
})

it("the read of a machine's agy settings brings that machine's home folder, for the rule that lets agy read page snapshots there, since agy takes no ~ in it (AGY§26)", () => {
  expect(parseAgyConfig(onMachine(readAgyConfigCmd('work')).stdout).home).toBe(home)
})

it("the read of a machine's agy settings says of its shell files, byte for byte, what the look that a Claude Code tab takes says, so that tabs of both there never take each other's look for a changed file (AGY§3)", () => {
  fs.writeFileSync(path.join(home, '.profile'), 'export AGY_CLI_DISABLE_AUTO_UPDATE=true\n')
  const lookOfAClaudeTab = onMachine(remoteAnswerCommand(LOOK_AT_THE_SHELL_FILES, [])).stdout
  expect(lookOfAClaudeTab).toContain('.profile')
  expect(parseAgyConfig(onMachine(readAgyConfigCmd('work')).stdout).shellFiles).toBe(
    lookOfAClaudeTab
  )
})

it("the read of a machine's agy settings brings the real folder of the machine user's ~/.gemini/config/skills, of each skill folder in it linked from elsewhere, and of each SKILL.md linked from elsewhere — that file alone, never the folder it sits in — but nothing for a linked folder that holds no skill, as agy asks before reading outside those (AGY§26 AGY§31)", () => {
  const cmd = readAgyConfigCmd('work')
  expect(parseAgyConfig(onMachine(cmd).stdout).ownersSkills).toBeUndefined()
  const dotfiles = path.join(home, 'dotfiles', 'skills')
  const elsewhere = path.join(home, 'elsewhere', 'linked')
  const stowed = path.join(home, 'stow', 'stowed')
  const bigFolder = path.join(home, 'big')
  for (const dir of [
    path.join(dotfiles, 'plain'),
    path.join(dotfiles, 'stowed'),
    elsewhere,
    stowed,
    bigFolder
  ])
    fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dotfiles, 'plain', 'SKILL.md'), '---\nname: plain\n---\n')
  fs.writeFileSync(path.join(elsewhere, 'SKILL.md'), '---\nname: linked\n---\n')
  fs.writeFileSync(path.join(stowed, 'SKILL.md'), '---\nname: stowed\n---\n')
  fs.symlinkSync(path.join(stowed, 'SKILL.md'), path.join(dotfiles, 'stowed', 'SKILL.md'))
  fs.symlinkSync(elsewhere, path.join(dotfiles, 'linked'))
  fs.symlinkSync(bigFolder, path.join(dotfiles, 'big'))
  fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true })
  fs.symlinkSync(dotfiles, path.join(home, '.gemini', 'config', 'skills'))
  const { ownersSkills } = parseAgyConfig(onMachine(cmd).stdout)
  expect(ownersSkills?.folder).toBe(dotfiles)
  expect(ownersSkills?.elsewhere.sort()).toEqual([elsewhere, path.join(stowed, 'SKILL.md')].sort())
})

const AGY_TOKEN = 'from-the-environment'

interface MachineWithAgy {
  port: number
  asKoloftReachesIt: Machine
  run(
    action: AgyApiAction,
    stdin: string,
    env?: NodeJS.ProcessEnv
  ): Promise<{ code: number | null; stderr: string }>
  close(): void
}

async function machineWithAgy(
  answer: (method: string, body: unknown) => { status: number; body: unknown } | 'no answer',
  agyInTheTab = true,
  envThere: NodeJS.ProcessEnv = {}
): Promise<MachineWithAgy> {
  const pane = '4194301'
  const agy = '4194302'
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => {
      if (req.headers['x-codeium-csrf-token'] !== AGY_TOKEN) return void res.writeHead(401).end()
      const method = req.url!.slice(req.url!.lastIndexOf('/') + 1)
      const r = answer(method, JSON.parse(body))
      if (r === 'no answer') return
      res
        .writeHead(r.status, { 'content-type': 'application/json' })
        .end(typeof r.body === 'string' ? r.body : JSON.stringify(r.body))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as AddressInfo).port
  const bin = path.join(home, '.local', 'bin')
  fs.mkdirSync(bin, { recursive: true })
  const fake = (name: string, script: string): void =>
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 })
  const real = 'PATH=/usr/sbin:/usr/bin:/bin exec'
  const prompt = 'say --csrf_token=typed ANTIGRAVITY_SERVER_CSRF_TOKEN=typed'
  const agyLine = agyInTheTab ? ` " ${agy} ${pane} agy --gemini_dir=/x -i ${prompt}"` : ''
  const agyEnvLine = agyInTheTab
    ? ` " ${agy} agy --gemini_dir=/x -i ${prompt} HOME=/h ANTIGRAVITY_SERVER_CSRF_TOKEN=${AGY_TOKEN} TERM=x"`
    : ''
  fake('tmux', `case "$1 $2" in "-L koloft") echo ${pane} ;; *) ${real} tmux "$@" ;; esac`)
  fake(
    'ps',
    `case "$*" in
"-A -ww -o pid=,ppid=,args=") printf '%s\\n' " ${pane} 1 sh tab.sh run"${agyLine} ;;
"e -A -ww -o pid=,args=") printf '%s\\n' " ${pane} sh tab.sh run HOME=/h"${agyEnvLine} ;;
*) ${real} ps "$@" ;;
esac`
  )
  fake(
    'lsof',
    `case "$*" in *" -p ${agy} "*) printf 'p${agy}\\nn127.0.0.1:${port}\\n' ;; *) ${real} lsof "$@" ;; esac`
  )
  const nodeBin = path.join(home, '.koloft', 'node', 'bin')
  fs.mkdirSync(nodeBin, { recursive: true })
  fs.symlinkSync(process.execPath, path.join(nodeBin, 'node'))
  const runs = async (
    cmd: string,
    stdin: string | Buffer,
    env?: NodeJS.ProcessEnv
  ): Promise<{ code: number | null; stdout: string; stderr: string }> => {
    const child = spawn('/bin/sh', ['-c', cmd], {
      env: { HOME: home, PATH: '/usr/bin:/bin', ...envThere, ...env }
    })
    const stdout: Buffer[] = []
    let stderr = ''
    child.stdout.on('data', (d) => stdout.push(d))
    child.stderr.on('data', (d) => (stderr += d))
    child.stdin.end(stdin)
    const code = await new Promise<number | null>((r) => child.on('close', r))
    return { code, stdout: answerOf(cmd, Buffer.concat(stdout)).toString('utf8'), stderr }
  }
  return {
    port,
    asKoloftReachesIt: standInMachine('devbox', {
      run: (cmd, options) => runs(cmd, options?.input ?? '')
    }),
    run: async (action, stdin, env) => {
      const { code, stderr } = await runs(agyApiCmd('k-tab', 'c1', action), stdin, env)
      return { code, stderr }
    },
    close: () => {
      server.closeAllConnections()
      server.close()
    }
  }
}

it("a rename on a machine where /proc cannot give agy's environment, as on macOS, reads the API token agy took from its environment through ps, not the same words in its prompt, and renames the conversation with it (AGY§16)", async () => {
  const renamed: string[] = []
  const machine = await machineWithAgy((method, body) => {
    if (method === 'UpdateConversationAnnotations')
      renamed.push((body as { annotations: { title: string } }).annotations.title)
    return { status: 200, body: {} }
  })
  try {
    expect((await machine.run('rename', 'A new name')).code).toBe(0)
    expect(renamed).toEqual(['A new name'])
  } finally {
    machine.close()
  }
})

describe('the script that hands a message to agy on a remote machine says on stderr why it did not, never the message or the API token (AGY§16)', () => {
  const SETTINGS = { plannerConfig: { planModel: 'M36' } }
  const trajectory = { trajectory: { steps: [{ userInput: { userConfig: SETTINGS } }] } }

  it('names the tmux session when no agy with an API token runs in it', async () => {
    const machine = await machineWithAgy(() => ({ status: 200, body: {} }), false)
    try {
      const { code, stderr } = await machine.run('send', 'the private words')
      expect(code).not.toBe(0)
      expect(stderr).toMatch(/\bk-tab\b/)
      expect(stderr).not.toContain('the private words')
    } finally {
      machine.close()
    }
  })

  it.each([
    {
      refuses: 'the first call',
      answer: (method: string) =>
        method === 'GetStatus'
          ? { status: 503, body: 'warming up' }
          : { status: 200, body: trajectory },
      says: (m: MachineWithAgy) => [String(m.port), '503', 'warming up']
    },
    {
      refuses: 'the send',
      answer: (method: string) =>
        method === 'SendUserCascadeMessage'
          ? { status: 500, body: 'quota exceeded' }
          : { status: 200, body: method === 'GetCascadeTrajectory' ? trajectory : {} },
      says: () => ['500', 'quota exceeded']
    }
  ])("gives agy's own answer when its API refuses $refuses", async ({ answer, says }) => {
    const machine = await machineWithAgy(answer)
    try {
      const { code, stderr } = await machine.run('send', 'the private words')
      expect(code).not.toBe(0)
      for (const fact of says(machine)) expect(stderr).toContain(fact)
      expect(stderr).not.toContain('the private words')
      expect(stderr).not.toContain(AGY_TOKEN)
    } finally {
      machine.close()
    }
  })
})

it('the script that hands a message to agy on a remote machine counts a message agy took but did not answer in time as sent: it posts it once and exits 0, so Koloft does not type it too (AGY§16)', async () => {
  const SETTINGS = { plannerConfig: { planModel: 'M36' } }
  const posted: unknown[] = []
  const machine = await machineWithAgy((method, body) => {
    if (method !== 'SendUserCascadeMessage')
      return {
        status: 200,
        body:
          method === 'GetCascadeTrajectory'
            ? { trajectory: { steps: [{ userInput: { userConfig: SETTINGS } }] } }
            : {}
      }
    posted.push(body)
    return 'no answer'
  })
  try {
    expect((await machine.run('send', 'the words')).code).toBe(0)
    expect(posted).toEqual([
      { cascadeId: 'c1', items: [{ text: 'the words' }], cascadeConfig: SETTINGS }
    ])
  } finally {
    machine.close()
  }
})

// AGY§16 AGY§29
describe('the script that reads and answers what an agy on a remote machine asks', () => {
  type Trajectory = ReturnType<typeof trajectoryOf>
  const REFUSAL = 'input not registered for step 4'
  async function agyAsks(
    trajectories: Record<string, Trajectory>,
    refusal?: string,
    envThere?: NodeJS.ProcessEnv
  ): Promise<{ machine: Machine; replies: unknown[] }> {
    const replies: unknown[] = []
    const there = await machineWithAgy(
      (method, body) => {
        if (method === 'HandleCascadeUserInteraction') {
          replies.push(body)
          return refusal ? { status: 500, body: refusal } : { status: 200, body: {} }
        }
        if (method !== 'GetCascadeTrajectory') return { status: 200, body: {} }
        const trajectory = trajectories[(body as { cascadeId: string }).cascadeId]
        return trajectory
          ? { status: 200, body: { trajectory } }
          : { status: 500, body: 'no such conversation' }
      },
      true,
      envThere
    )
    onTestFinished(() => there.close())
    return { machine: there.asKoloftReachesIt, replies }
  }
  const [ONE, TWO, THREE] = [toRun('one'), toRun('two'), toRun('three')]
  function clockAheadBy(ms: number): NodeJS.ProcessEnv {
    const preload = path.join(home, 'clock-ahead.cjs')
    fs.writeFileSync(preload, `const { now } = Date\nDate.now = () => now() + ${ms}\n`)
    return { NODE_OPTIONS: `--require "${preload}"` }
  }

  it.each([
    {
      asks: 'several commands at once, none answered yet',
      steps: [neverAsked(), waits('10.3', ONE), waits('10.1', TWO)],
      named: { command: 'two', stepIndex: 3 }
    },
    {
      asks: 'several commands at once while the box on the screen shows another one than the first to wait',
      steps: [neverAsked(), waits('10.3', ONE), waits('10.1', TWO)],
      screen: boxToRun('one'),
      named: { command: 'one', stepIndex: 2 }
    },
    {
      asks: 'the commands left once one ran and one was declined',
      steps: [
        waitedAndRan('10.1', '20', ONE),
        waitedAndWasRefused('10.2', '21', TWO),
        waits('10.4', toRun('café “ü”')),
        waits('10.3', THREE)
      ],
      named: { command: 'café “ü”', stepIndex: 3 }
    },
    {
      asks: 'to use an MCP tool',
      steps: [
        waits(
          '10',
          { permission: { resource: { action: 'mcp', target: 'probe/ping' } } },
          toolCall('call_mcp_tool', {
            ServerName: 'probe',
            ToolName: 'ping',
            Arguments: { host: 'example.com' }
          })
        )
      ],
      named: {
        mcp: {
          target: 'probe/ping',
          call: { ServerName: 'probe', ToolName: 'ping', Arguments: { host: 'example.com' } }
        },
        stepIndex: 1
      }
    },
    {
      asks: 'a question',
      steps: [
        waits('10', {
          askQuestion: {
            questions: [{ question: 'Which fruit?', options: [{ id: 'a', text: 'Kiwi' }] }]
          }
        })
      ],
      named: {
        questions: [{ question: 'Which fruit?', options: [{ id: 'a', text: 'Kiwi' }] }],
        stepIndex: 1
      }
    }
  ])(
    'names the very ask a local tab would name when agy asks $asks',
    async ({ steps, screen, named }) => {
      const trajectory = trajectoryOf('t9', ...steps)
      const { machine } = await agyAsks({ c1: trajectory })
      const readScreen = async (): Promise<string[] | undefined> => screen
      const ask = await agyPendingAsk(machine, 'k-tab', 'c1', [], readScreen)
      expect(ask).toMatchObject({ conversationId: 'c1', trajectoryId: 't9', ...named })
      const asked = await pendingOf('c1', trajectory, readScreen)
      expect(ask).toEqual({ ...asked, shownAt: expect.any(Number) })
    }
  )

  it.each([
    { clock: 'agrees with this one', aheadMinutes: 0 },
    { clock: 'is ten minutes ahead of this one', aheadMinutes: 10 },
    { clock: 'is ten minutes behind this one', aheadMinutes: -10 }
  ])(
    "tells when an ask began to wait by this Mac's clock, when that machine's $clock",
    async ({ aheadMinutes }) => {
      const A_MINUTE = 60_000
      const ahead = aheadMinutes * A_MINUTE
      const steps = [waits('10', ONE)]
      const { machine } = await agyAsks(
        { c1: trajectoryOf('t9', ...steps) },
        undefined,
        clockAheadBy(ahead)
      )
      const ask = await agyPendingAsk(machine, 'k-tab', 'c1', [], async () => undefined)
      const missesBy = Math.abs(ask!.shownAt - (momentOf('10') - ahead))
      expect(missesBy).toBeLessThan(A_MINUTE)
    }
  )

  it("names a subagent's ask only while the main conversation has none, passing over a subagent agy there cannot read; a main conversation it cannot read is a failed read, not no ask", async () => {
    const trajectories: Record<string, Trajectory> = {
      c1: trajectoryOf('t9', waits('30', ONE)),
      child: trajectoryOf('t-child', waits('10', TWO))
    }
    const { machine } = await agyAsks(trajectories)
    const read = () =>
      agyPendingAsk(machine, 'k-tab', 'c1', ['unknown-to-agy', 'child'], async () => undefined)
    expect(await read()).toMatchObject({ conversationId: 'c1', command: 'one' })
    trajectories.c1 = trajectoryOf('t9', neverAsked())
    expect(await read()).toMatchObject({
      conversationId: 'child',
      trajectoryId: 't-child',
      stepIndex: 1,
      command: 'two'
    })
    trajectories.child = trajectoryOf('t-child', neverAsked())
    expect(await read()).toBeUndefined()
    delete trajectories.c1
    await expect(read()).rejects.toThrow('no such conversation')
  })

  it('hands agy there the exact answer for the exact step of the conversation that asked, also words with quotes and line breaks', async () => {
    const { machine, replies } = await agyAsks({})
    const ask = {
      conversationId: 'child',
      trajectoryId: 't-child',
      stepIndex: 4,
      waitingSince: '',
      shownAt: 0
    }
    const words = 'use "pnpm" instead,\nit\'s $HOME `faster` “ü”'
    await agyReply(machine, 'k-tab', ask, { permission: { allow: true } })
    await agyReply(machine, 'k-tab', ask, {
      permission: { allow: false, userDenyInstruction: words }
    })
    const questions = [{ question: 'Which fruit?', options: [{ id: 'a', text: 'Kiwi' }] }]
    const picked = replyToQuestions({ ...ask, questions }, [{ pick: 1 }])
    await agyReply(machine, 'k-tab', ask, picked)
    const step = { trajectoryId: 't-child', stepIndex: 4 }
    expect(replies).toEqual([
      { cascadeId: 'child', interaction: { ...step, permission: { allow: true } } },
      {
        cascadeId: 'child',
        interaction: { ...step, permission: { allow: false, userDenyInstruction: words } }
      },
      {
        cascadeId: 'child',
        interaction: {
          ...step,
          askQuestion: {
            responses: [{ question: 'Which fruit?', selectedOptionIds: ['a'] }]
          }
        }
      }
    ])
  })

  it('an answer agy there refuses, as the step waits no more, fails with its own words and is sent once', async () => {
    const { machine, replies } = await agyAsks({}, REFUSAL)
    const ask = {
      conversationId: 'c1',
      trajectoryId: 't9',
      stepIndex: 4,
      waitingSince: '',
      shownAt: 0
    }
    await expect(agyReply(machine, 'k-tab', ask, { permission: { allow: true } })).rejects.toThrow(
      REFUSAL
    )
    expect(replies).toHaveLength(1)
  })
})

describe('the script that starts what an Esc left unread in an agy on a remote machine (AGY§16)', () => {
  async function afterAnEsc(
    answers: AgyAnswer[],
    env?: NodeJS.ProcessEnv
  ): Promise<{ posted: unknown[]; asked: number }> {
    const posted: unknown[] = []
    let asked = 0
    const machine = await machineWithAgy((method, body) => {
      if (method === 'SendUserCascadeMessage') posted.push(body)
      if (method !== 'GetCascadeTrajectory') return { status: 200, body: {} }
      const { code, answer } = answers[asked++] ?? { answer: STOPPED_BY_ESC }
      return { status: code ?? 200, body: JSON.stringify(answer) }
    })
    try {
      await machine.run('carry-on', '', env)
      return { posted, asked }
    } finally {
      machine.close()
    }
  }
  const geminiThere = (): string => path.join(home, '.gemini')

  function waitsPassAtOnce(): NodeJS.ProcessEnv {
    const preload = path.join(home, 'waits-pass-at-once.cjs')
    fs.writeFileSync(
      preload,
      `const { now } = Date
const wait = setTimeout
let skipped = 0
Date.now = () => now() + skipped
globalThis.setTimeout = (done, ms, ...args) => {
  skipped += ms
  return wait(done, 0, ...args)
}`
    )
    return { NODE_OPTIONS: `--require "${preload}"` }
  }

  it("starts messages of the user's still unread there by one empty send with the conversation's latest settings, a subagent's message among them or not", async () => {
    leaveUnread(geminiThere(), 'c1', 'm1', 'the-subagent')
    leaveUnread(geminiThere(), 'c1', 'm2')
    leaveUnread(geminiThere(), 'c1', 'm3')
    expect(await afterAnEsc([{ answer: STOPPED_BY_ESC }])).toEqual({
      posted: [startsWhatWaits('c1')],
      asked: 1
    })
  })

  it('while agy there still stops the turn after an Esc, looks again and starts the message once agy has settled', async () => {
    leaveUnread(geminiThere(), 'c1', 'm1')
    const { posted } = await afterAnEsc([{ answer: STILL_STOPPING }, { answer: STILL_STOPPING }])
    expect(posted).toEqual([startsWhatWaits('c1')])
  })

  it('gives up looking there, and starts nothing, when agy never settles after an Esc', async () => {
    leaveUnread(geminiThere(), 'c1', 'm1')
    const { posted, asked } = await afterAnEsc(NEVER_SETTLES, waitsPassAtOnce())
    expect(posted).toEqual([])
    expect(asked).toBeGreaterThan(1)
    expect(asked).toBeLessThan(NEVER_SETTLES.length)
  })

  it('stops looking there, and starts nothing, once a new turn runs, also when that one is stopped a moment later', async () => {
    leaveUnread(geminiThere(), 'c1', 'm1')
    expect(await afterAnEsc([{ answer: STILL_STOPPING }, { answer: RUNS_A_NEW_TURN }])).toEqual({
      posted: [],
      asked: 2
    })
  })

  it.each(NOT_KNOWN_TO_BE_STOPPED_BY_ESC)(
    'starts nothing there, though a message waits, when $fact',
    async (answered) => {
      leaveUnread(geminiThere(), 'c1', 'm1')
      expect(await afterAnEsc([answered])).toEqual({ posted: [], asked: 1 })
    }
  )

  it.each(NO_MESSAGE_OF_THE_USERS_KNOWN_TO_WAIT)(
    'starts nothing there after an Esc, so the stopped turn never runs again, when $fact',
    async ({ leave }) => {
      leave(geminiThere(), 'c1')
      expect(await afterAnEsc([{ answer: STOPPED_BY_ESC }])).toEqual({ posted: [], asked: 1 })
    }
  )
})

it("a message the machine's agy API script does not take fails naming the machine and ssh's last words, never the message, and leaves the one line in Koloft's log to the tab that sent it (AGY§16)", async () => {
  const answers = [
    { code: 0, stdout: Buffer.from(''), stderr: '' },
    {
      code: 255,
      stdout: Buffer.from(''),
      stderr: 'Warning: added host key\nssh: connect to host 10.0.0.9 port 22: Connection refused\n'
    }
  ]
  const labBox = { name: 'lab-box', run: async () => answers.shift()! } as unknown as Machine
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    await agySend(labBox, 'k-tab', 'c1', 'the private words')
    const said = await agySend(labBox, 'k-tab', 'c1', 'the private words').then(
      () => 'taken',
      (error: Error) => error.message
    )
    expect(said).toMatch(/\blab-box\b/)
    expect(said).toMatch(/Connection refused/)
    expect(said).not.toContain('the private words')
    expect(spy).not.toHaveBeenCalled()
  } finally {
    spy.mockRestore()
  }
})

it('a title read the ssh link cut short fails, so it is not taken for a conversation with no title, which reads as none (AGY§8)', async () => {
  const answering = (code: number | null, stderr: string): Machine =>
    standInMachine('lab-box', { run: () => ({ code, stdout: '', stderr }) })
  await expect(
    agyConversationTitle(answering(255, 'ssh: connect to host: Connection refused'), 'c1')
  ).rejects.toThrow(/Connection refused/)
  await expect(agyConversationTitle(answering(null, ''), 'c1')).rejects.toThrow()
  await expect(agyConversationTitle(answering(0, ''), 'c1')).resolves.toBeUndefined()
})

it('the pull of a machine’s agy brain brings each conversation’s artifacts, their sidecars and its transcript, and nothing else, so a plan waiting for review can be read on the Mac (AGY§8 AGY§19)', () => {
  const src = path.join(home, 'brain')
  for (const f of [
    'c1/implementation_plan.md',
    'c1/implementation_plan.md.metadata.json',
    'c1/.system_generated/logs/transcript.jsonl',
    'c1/.system_generated/logs/transcript_full.jsonl',
    'c1/.system_generated/steps/3/output.txt',
    'c1/scratch/run.md',
    'c1/notes.txt'
  ]) {
    fs.mkdirSync(path.dirname(path.join(src, f)), { recursive: true })
    fs.writeFileSync(path.join(src, f), 'x')
  }
  const dst = path.join(home, 'mirror')
  const r = spawnSync('rsync', ['-a', ...AGY_BRAIN_FLAGS, `${src}/`, `${dst}/`], {
    encoding: 'utf8'
  })
  expect(r.stderr).toBe('')
  const mirrored = fs
    .readdirSync(dst, { recursive: true, encoding: 'utf8' })
    .filter((f) => fs.statSync(path.join(dst, f)).isFile())
    .sort()
  expect(mirrored).toEqual([
    'c1/.system_generated/logs/transcript.jsonl',
    'c1/implementation_plan.md',
    'c1/implementation_plan.md.metadata.json'
  ])
})
