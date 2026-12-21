import fs from 'fs'
import http from 'http'
import type { AddressInfo } from 'net'
import os from 'os'
import path from 'path'
import { spawn, spawnSync } from 'child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Machine } from '../../src/main/host/machine'
import { agySend } from '../../src/agents/agy/main/agyMachine'
import {
  AGY_LIST_JS,
  agyTranscript,
  annotationFile,
  historyEntries,
  parseAnnotationTitle,
  type SummaryRow
} from '../../src/agents/agy/main/agyStore'
import {
  AGY_BRAIN_FLAGS,
  AGY_LIST_FILE,
  agyApiCmd,
  agyTitleCmd,
  listAgyCmd,
  parseAgyConfig,
  readAgyConfigCmd,
  type AgyApiAction
} from '../../src/agents/agy/main/agyTab'
import { answerOf } from '../../src/main/remote/ssh'
import { appendTranscript, writeSummaries } from './helpers/agyStore'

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
  it("lists the machine's conversations with its own Node once Koloft's files are there, leaving out one whose own db was deleted, and fails before, so a machine not ready yet never reads as one with no conversations", () => {
    const cmd = listAgyCmd('m-test')
    expect(onMachine(cmd).code).not.toBe(0)
    const bin = path.join(home, '.koloft', 'node', 'bin')
    fs.mkdirSync(bin, { recursive: true })
    fs.symlinkSync(process.execPath, path.join(bin, 'node'))
    fs.mkdirSync(path.join(home, '.koloft', 'm-test'))
    fs.writeFileSync(path.join(home, '.koloft', 'm-test', AGY_LIST_FILE), AGY_LIST_JS)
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
    const rows = JSON.parse(onMachine(cmd).stdout) as SummaryRow[]
    expect(historyEntries(rows)).toEqual([
      expect.objectContaining({ id: 'c1', name: 'On the box', cwd: '/home/me/proj' }),
      expect.objectContaining({
        id: 'c4',
        name: 'Caught up by hand',
        cwd: '/home/me/proj',
        updatedAt: usedAt.getTime() / 1000
      })
    ])
  })

  it('reads one conversation title on the remote machine even when step_count is 0, falling back to its annotations pbtxt', () => {
    const bin = path.join(home, '.koloft', 'node', 'bin')
    fs.mkdirSync(bin, { recursive: true })
    fs.symlinkSync(process.execPath, path.join(bin, 'node'))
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
  run(action: AgyApiAction, stdin: string): Promise<{ code: number | null; stderr: string }>
  close(): void
}

async function machineWithAgy(
  answer: (method: string, body: unknown) => { status: number; body: unknown } | 'no answer',
  agyInTheTab = true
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
  return {
    port,
    run: async (action, stdin) => {
      const child = spawn('/bin/sh', ['-c', agyApiCmd('k-tab', 'c1', action)], {
        env: { HOME: home, PATH: '/usr/bin:/bin' }
      })
      let stderr = ''
      child.stderr.on('data', (d) => (stderr += d))
      child.stdin.end(stdin)
      const code = await new Promise<number | null>((r) => child.on('close', r))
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
