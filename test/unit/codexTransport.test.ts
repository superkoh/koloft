import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync, spawn, spawnSync } from 'child_process'
import net from 'net'
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { once } from 'events'
import WebSocket from 'ws'
import type {
  CodexFrame,
  KeptServer,
  TurnOfAReplacedServer
} from '../../src/agents/codex/main/codexTransport'
import { remoteAnswerCommand } from '../../src/main/remote/install'
import { sharedProcessTable } from '../../src/main/processTable'
import { NODE_ENDS_WITH_THIS_TEST, THIS_TEST_RUNS } from './helpers/endsWithThisTest'

const PROCESS_SAMPLE_MS = 1000
process.env.KOLOFT_CODEX_PROCESS_SAMPLE_MS = String(PROCESS_SAMPLE_MS)
const {
  CodexRpc,
  codexEnvironment,
  createCodexTransport,
  DEFAULT_MAX_FRAME,
  readFrame,
  TUI_STALLED_AFTER_MS
} = await import('../../src/agents/codex/main/codexTransport')
type CodexRpc = InstanceType<typeof CodexRpc>

let directory: string
let binary: string
const cleanups: (() => Promise<void>)[] = []
const CHILD_SIGTERM_HANDLER_INSTALL_MS = 100
const TWO_PROCESS_SAMPLES_AND_THEIR_READS_MS = 2 * PROCESS_SAMPLE_MS + 2000
const LINEAR_SLACK_FAR_BELOW_THE_SQUARE_OF_THE_RATIO = 3
const RUNS_SO_ONE_BUSY_MOMENT_CANNOT_DECIDE = 3
const PLUGIN_LIST_PAST_32_MB = 33 * 1024 * 1024

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-wire-test-'))
  binary = path.join(directory, 'codex')
  await fs.writeFile(
    binary,
    `#!${process.execPath}
const {spawn,spawnSync} = require('child_process');
const readline = require('readline');
let initialized = false;
const seen = [];
const out = obj => process.stdout.write(JSON.stringify(obj) + '\\n');
readline.createInterface({input:process.stdin}).on('line', line => {
 const f=JSON.parse(line);
 seen.push(f.params?.extraRoots ? f.method + ' ' + f.params.extraRoots.join(',') : f.method);
 if(f.method==='initialize') {out({id:f.id,result:{userAgent:'fake'}});return;}
 if(f.method==='initialized') {initialized=true;return;}
 if(f.id===991 && !f.method) {out({method:'approval/received',params:f.result});return;}
 if(!initialized) {out({id:f.id,error:{message:'Not initialized'}});return;}
 const mode=f.params?.mode;
 if(mode==='hang') return;
 if(mode==='crash') {process.kill(process.pid,'SIGKILL');return;}
 if(mode==='partial') {process.stdout.write('{');process.exit(0);return;}
 if(mode==='oversize') {process.stdout.write('x'.repeat(2000));return;}
 if(mode==='approval') {out({id:991,method:'item/commandExecution/requestApproval',params:{command:'echo ok'}});return;}
 if(mode==='question') {out({id:992,method:'item/tool/requestUserInput',params:{threadId:'t',questions:[{id:'colour',question:'Red or Green?'}],isBlocking:false,autoResolutionMs:120000}});return;}
 if(mode==='tree') {
   const child=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000);setTimeout(()=>process.exit(0),10000)"],{detached:true,stdio:'ignore'});
   child.unref();
   out({id:f.id,result:{pid:process.pid,child:child.pid}});return;
 }
 if(mode==='perl') {out({id:f.id,result:{said:spawnSync('/usr/bin/perl',['-e',f.params.script],{encoding:'utf8'}).stdout}});return;}
 if(mode==='unread') {process.stdout.write('{"id":"plugin-list-1","result":not json}\\n');out({id:f.id,result:{}});return;}
 if(mode==='burst') {for(let i=0;i<f.params.count;i++) out({method:'burst',params:{i,pad:'x'.repeat(f.params.bytes)}});return;}
 if(mode==='big') {process.stdout.write(JSON.stringify({id:f.id,result:{pad:'x'.repeat(f.params.bytes)}})+'\\n');return;}
 if(mode==='utf8') {
   const bytes=Buffer.from(JSON.stringify({id:f.id,result:{title:'会话🙂'}})+'\\n');
   const offset=bytes.indexOf(Buffer.from('会'))+1;
   process.stdout.write(bytes.subarray(0,offset));
   setTimeout(()=>process.stdout.write(bytes.subarray(offset)),15);return;
 }
 out({id:f.id,result:{data:[],params:f.params,seen,env:{home:process.env.CODEX_HOME,key:process.env.OPENAI_API_KEY,thread:process.env.CODEX_THREAD_ID,tab:process.env.KOLOFT_TAB_ID,offset:process.env.KOLOFT_PORT_OFFSET}}});
});
process.stdin.on('end',()=>process.exit(0));
`,
    { mode: 0o700 }
  )
})

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  await fs.rm(directory, { recursive: true, force: true })
})

function rpc(options: { timeoutMs?: number; maxFrameBytes?: number } = {}): CodexRpc {
  const client = new CodexRpc({ binary, cwd: directory, ...options })
  cleanups.push(() => client.close())
  return client
}

async function connect(url: string): Promise<WebSocket> {
  const socket = new WebSocket(`ws+unix://${url.slice('unix://'.length)}:/`)
  await once(socket, 'open')
  return socket
}

const DAEMON_THAT_NEVER_REAPS_ITS_CHILD = `
exit if fork;
my $child = fork;
exit unless $child;
setpgrp(0, 0);
$| = 1;
print "$$ $child";
close STDOUT;
close STDERR;
sleep 1 while kill 0, ${process.pid};
`

const groupAndStateOf = (pid: number): string =>
  spawnSync('ps', ['-o', 'pgid=,stat=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim()

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function aProcessSampleSees(pid: number): Promise<void> {
  const takeRound = sharedProcessTable.eachRound
  return new Promise((resolve) => {
    const sampling = vi
      .spyOn(sharedProcessTable, 'eachRound')
      .mockImplementation(async (periodMs) => {
        const table = await takeRound(periodMs)
        if (table?.byPid.has(pid)) {
          sampling.mockRestore()
          setTimeout(resolve)
        }
        return table
      })
    cleanups.push(async () => sampling.mockRestore())
  })
}

async function aSampleWhosePsIsHeld(): Promise<{
  otherReadsWaitForIt(): Promise<void>
  nextReadFailsWhenTold(): Promise<() => Promise<void>>
  land(): Promise<void>
}> {
  const bin = path.join(directory, 'ps-of-a-busy-mac')
  const held = path.join(bin, 'held')
  const goesFirst = path.join(bin, 'goes-first')
  await fs.mkdir(bin)
  await fs.writeFile(
    path.join(bin, 'ps'),
    `#!/bin/sh
cd "$(dirname "$0")"
if mkdir first-read 2>/dev/null; then
  /bin/ps "$@" > rows
  : > held
  while [ -e held ] && ${THIS_TEST_RUNS}; do sleep 0.02; done
  cat rows
  rm -f goes-first
  exit 0
fi
if rm next-read-fails 2>/dev/null; then
  while [ ! -e told-to-fail ] && ${THIS_TEST_RUNS}; do sleep 0.02; done
  exit 1
fi
while [ -e goes-first ] && ${THIS_TEST_RUNS}; do sleep 0.02; done
exec /bin/ps "$@"
`,
    { mode: 0o755 }
  )
  const pathBefore = process.env.PATH
  process.env.PATH = `${bin}:${pathBefore}`
  cleanups.push(async () => void (process.env.PATH = pathBefore))
  await vi.waitFor(() => fs.access(held), {
    timeout: TWO_PROCESS_SAMPLES_AND_THEIR_READS_MS,
    interval: 20
  })
  return {
    otherReadsWaitForIt: () => fs.writeFile(goesFirst, ''),
    nextReadFailsWhenTold: async () => {
      await fs.writeFile(path.join(bin, 'next-read-fails'), '')
      return () => fs.writeFile(path.join(bin, 'told-to-fail'), '')
    },
    land: () => fs.rm(held, { force: true })
  }
}

function nextFrame(socket: WebSocket): Promise<CodexFrame> {
  return once(socket, 'message').then(([bytes]) => JSON.parse(bytes.toString()) as CodexFrame)
}

async function handshake(socket: WebSocket): Promise<void> {
  const reply = nextFrame(socket)
  socket.send(
    JSON.stringify({
      id: 1,
      method: 'initialize',
      params: { clientInfo: { name: 'test', version: '1' } }
    })
  )
  await reply
  socket.send(JSON.stringify({ method: 'initialized' }))
}

describe('Codex stdio reads', () => {
  it('initializes before reads, keeps concurrent IDs separate, and decodes split UTF-8', async () => {
    const client = rpc()
    const [first, regular] = await Promise.all([
      client.request<{ params: unknown }>('thread/read', { threadId: 'first' }),
      client.request<{ params: unknown }>('thread/list', { cursor: 'next' })
    ])
    const unicode = await client.request<{ title: string }>('thread/read', { mode: 'utf8' })
    expect(first.params).toEqual({ threadId: 'first' })
    expect(unicode.title).toBe('会话🙂')
    expect(regular.params).toEqual({ cursor: 'next' })
    await expect(client.request('turn/start', {})).rejects.toThrow('does not allow')
  })

  // CODEX§15
  it('a side connection resumes a thread only to load it into its home, never through a plain request, which the long-lived side connections send', async () => {
    const client = rpc()
    await expect(client.request('thread/resume', { threadId: 't' })).rejects.toThrow(
      'does not allow thread/resume'
    )
    await client.loadThreadIntoThisHome('t', {})
    const after = await client.request<{ seen: string[] }>('thread/list')
    expect(after.seen.slice(-2)).toEqual(['thread/resume', 'thread/list'])
  })

  // CODEX§24
  it('lets a side connection ask the two checks a search makes of each thread: which of its own words hold the term, and whether Codex indexed it', async () => {
    const client = rpc()
    const occurrences = await client.request<{ params: unknown }>('thread/searchOccurrences', {
      threadId: 't',
      searchTerm: 'zsh',
      limit: 1
    })
    const turns = await client.request<{ params: unknown }>('thread/turns/list', {
      threadId: 't',
      limit: 1
    })
    expect(occurrences.params).toEqual({ threadId: 't', searchTerm: 'zsh', limit: 1 })
    expect(turns.params).toEqual({ threadId: 't', limit: 1 })
  })

  it('reads a frame spanning many pipe reads in time that grows with its size, not its square (catches O(n²), never pins speed)', async () => {
    const SMALL_BYTES = 12 * 1024 * 1024
    const SIZE_RATIO = 8
    const JSON_ENVELOPE_ROOM_BYTES = 1024
    const client = rpc({
      maxFrameBytes: SIZE_RATIO * SMALL_BYTES + JSON_ENVELOPE_ROOM_BYTES,
      timeoutMs: 120_000
    })
    await client.request('thread/read', { mode: 'big', bytes: 1024 })
    const readMs = async (bytes: number): Promise<number> => {
      const started = performance.now()
      const reply = await client.request<{ pad: string }>('thread/read', { mode: 'big', bytes })
      expect(reply.pad.length).toBe(bytes)
      return performance.now() - started
    }
    const fastestMs = async (bytes: number): Promise<number> => {
      let best = Infinity
      for (let i = 0; i < RUNS_SO_ONE_BUSY_MOMENT_CANNOT_DECIDE; i++) {
        best = Math.min(best, await readMs(bytes))
      }
      return best
    }
    const small = await readMs(SMALL_BYTES)
    const big = await fastestMs(SIZE_RATIO * SMALL_BYTES)
    expect(big / small, `${Math.round(small)}ms then ${Math.round(big)}ms`).toBeLessThan(
      SIZE_RATIO * LINEAR_SLACK_FAR_BELOW_THE_SQUARE_OF_THE_RATIO
    )
  }, 180_000)

  it('rejects stalled requests and rejects pending reads when closed', async () => {
    const client = rpc({ timeoutMs: 1000 })
    await expect(client.request('thread/read', { mode: 'hang' })).rejects.toThrow('timed out')
    const pending = client.request('thread/read', { mode: 'hang' })
    const rejected = expect(pending).rejects.toThrow('closed')
    await client.close()
    await rejected
  })

  it('rejects missing binaries, incomplete JSONL and oversized frames', async () => {
    const missing = new CodexRpc({ binary: path.join(directory, 'missing'), cwd: directory })
    cleanups.push(() => missing.close())
    await expect(missing.request('thread/list')).rejects.toThrow()
    await expect(rpc().request('thread/read', { mode: 'partial' })).rejects.toThrow(
      /incomplete|exited/
    )
    await expect(
      rpc({ maxFrameBytes: 1024 }).request('thread/read', { mode: 'oversize' })
    ).rejects.toThrow('size limit')
  })

  // CODEX§28
  it('a read whose app-server exits as it starts, as one does beside another starting in a home no app-server has used yet, is answered by a second app-server', async () => {
    const diedOnce = path.join(directory, 'died-once')
    const diesOnFirstStart = path.join(directory, 'codex-dies-once')
    await fs.writeFile(
      diesOnFirstStart,
      `#!${process.execPath}
const fs = require('fs');
if (!fs.existsSync(${JSON.stringify(diedOnce)})) { fs.writeFileSync(${JSON.stringify(diedOnce)}, ''); process.exit(1); }
require(${JSON.stringify(binary)});
`,
      { mode: 0o700 }
    )
    const client = new CodexRpc({ binary: diesOnFirstStart, cwd: directory })
    cleanups.push(() => client.close())
    const reply = await client.request<{ params: unknown }>('thread/list', { cursor: 'next' })
    expect(reply.params).toEqual({ cursor: 'next' })
  })

  // PLATFORM§33
  it('a side server on a machine whose shell prints a greeting at login answers: the greeting before the answer mark never reaches the frame reader', async () => {
    const client = new CodexRpc({
      binary: '/bin/sh',
      args: ['-c', `echo 'Welcome to the box'; ${remoteAnswerCommand('exec "$1"', [binary])}`],
      cwd: directory
    })
    cleanups.push(() => client.close())
    const reply = await client.request<{ params: unknown }>('thread/list', { cursor: 'next' })
    expect(reply.params).toEqual({ cursor: 'next' })
  })

  it("preserves user auth/config, another agent's sign-in key included, but removes enclosing session markers", async () => {
    const client = new CodexRpc({
      binary,
      cwd: directory,
      env: {
        CODEX_HOME: directory,
        OPENAI_API_KEY: 'test-key',
        CODEX_THREAD_ID: 'other-run',
        KOLOFT_TAB_ID: 'other-tab'
      }
    })
    cleanups.push(() => client.close())
    const result = await client.request<{ env: unknown }>('thread/list')
    expect(result.env).toEqual({ home: directory, key: 'test-key' })
    const config = codexEnvironment({
      CODEX_CUSTOM_CONFIG: 'keep',
      CLAUDE_CODE_OAUTH_TOKEN: 'remove',
      ANTIGRAVITY_CONVERSATION_ID: 'remove',
      GEMINI_API_KEY: 'keep'
    })
    expect(config.CODEX_CUSTOM_CONFIG).toBe('keep')
    expect(config.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
    expect(config.ANTIGRAVITY_CONVERSATION_ID).toBeUndefined()
    expect(config.GEMINI_API_KEY).toBe('keep')
  })

  it("runs the app-server, where Codex runs its commands, with the session's own port offset and never an inherited one", async () => {
    const inherited = { CODEX_HOME: directory, KOLOFT_PORT_OFFSET: '7' }
    const own = new CodexRpc({
      binary,
      cwd: directory,
      env: inherited,
      sessionEnv: { KOLOFT_PORT_OFFSET: '42' }
    })
    const plain = new CodexRpc({ binary, cwd: directory, env: inherited })
    cleanups.push(
      () => own.close(),
      () => plain.close()
    )
    const offsetOf = async (client: CodexRpc): Promise<unknown> =>
      (await client.request<{ env: { offset?: string } }>('thread/list')).env.offset
    expect(await offsetOf(own)).toBe('42')
    expect(await offsetOf(plain)).toBeUndefined()
  })

  // CODEX§5
  it('remembers a detached tool child that a process sample saw, after the app-server is killed', async () => {
    const client = rpc()
    const tree = await client.request<{ pid: number; child: number }>('thread/read', {
      mode: 'tree'
    })
    await Promise.all([
      aProcessSampleSees(tree.child),
      new Promise((resolve) => setTimeout(resolve, CHILD_SIGTERM_HANDLER_INSTALL_MS))
    ])
    await expect(client.request('thread/read', { mode: 'crash' })).rejects.toThrow('exited')
    expect(processAlive(tree.child)).toBe(true)
    await client.close()
    expect(() => process.kill(tree.child, 0)).toThrow()
  })

  it('can retry a failed stop without forgetting owned tool processes', async () => {
    const client = rpc()
    const tree = await client.request<{ pid: number; child: number }>('thread/read', {
      mode: 'tree'
    })
    const realKill = process.kill.bind(process)
    const killing = vi.spyOn(process, 'kill').mockImplementation((pid, sig) => {
      if (sig === 'SIGTERM')
        throw Object.assign(new Error('temporary signal failure'), { code: 'EPERM' })
      return realKill(pid, sig)
    })
    try {
      await expect(client.close()).rejects.toThrow('temporary signal failure')
    } finally {
      killing.mockRestore()
    }
    await client.close()
    expect(() => process.kill(tree.child, 0)).toThrow()
  })

  // CODEX§5
  it('a stop whose every read of the process list fails, as one past the five-second limit of ps does, ends the app-server and succeeds; the detached tool child an older sample saw gets no signal until a later sample confirms it is still that process, and then ends', async () => {
    const client = rpc()
    const tree = await client.request<{ pid: number; child: number }>('thread/read', {
      mode: 'tree'
    })
    await Promise.all([
      aProcessSampleSees(tree.child),
      new Promise((resolve) => setTimeout(resolve, CHILD_SIGTERM_HANDLER_INSTALL_MS))
    ])
    const psThatFails = path.join(directory, 'ps-that-fails')
    await fs.mkdir(psThatFails)
    await fs.writeFile(path.join(psThatFails, 'ps'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    const pathBefore = process.env.PATH
    const psAnswersAgain = (): void => {
      process.env.PATH = pathBefore
    }
    process.env.PATH = `${psThatFails}:${pathBefore}`
    cleanups.push(async () => psAnswersAgain())
    expect(await sharedProcessTable.fresh()).toBeNull()
    const signalsToTheChild: (string | number | undefined)[] = []
    const realKill = process.kill.bind(process)
    const killing = vi.spyOn(process, 'kill').mockImplementation((pid, sig) => {
      if (pid === tree.child && sig !== 0) signalsToTheChild.push(sig)
      return realKill(pid, sig)
    })
    try {
      await client.close()
    } finally {
      killing.mockRestore()
    }
    expect(processAlive(tree.pid)).toBe(false)
    expect(signalsToTheChild).toEqual([])
    psAnswersAgain()
    await vi.waitFor(() => expect(processAlive(tree.child)).toBe(false), {
      timeout: TWO_PROCESS_SAMPLES_AND_THEIR_READS_MS,
      interval: 100
    })
  })

  it('a stop ends the app-server where ps cannot even be started, as in a macOS sandbox that forbids it: there the call that starts ps throws', async () => {
    let appServer!: number
    const client = new CodexRpc({
      binary,
      cwd: directory,
      started: (child) => (appServer = child.pid!)
    })
    cleanups.push(() => client.close())
    await client.request('thread/list')
    const psThatCannotStart = path.join(directory, 'ps-that-cannot-start')
    await fs.mkdir(psThatCannotStart)
    await fs.symlink('ps', path.join(psThatCannotStart, 'ps'))
    const pathBefore = process.env.PATH
    process.env.PATH = `${psThatCannotStart}:${pathBefore}`
    cleanups.push(async () => void (process.env.PATH = pathBefore))
    expect(() => spawn('ps')).toThrow('spawn ELOOP')
    await Promise.allSettled([client.close()])
    expect(processAlive(appServer)).toBe(false)
  })

  it('a stop of an app-server whose processes all stay in its own group reads the process list once, so a slow ps delays it by one read, not one per check that it ended', async () => {
    const client = rpc()
    await client.request('thread/list')
    const readFromNow = sharedProcessTable.fresh
    const readStartedNow = sharedProcessTable.startedNow
    const reads = [
      vi.spyOn(sharedProcessTable, 'fresh').mockImplementation(() => readFromNow()),
      vi.spyOn(sharedProcessTable, 'startedNow').mockImplementation(() => readStartedNow())
    ]
    cleanups.push(async () => reads.forEach((read) => read.mockRestore()))
    await client.close()
    expect(reads.reduce((sum, read) => sum + read.mock.calls.length, 0)).toBe(1)
  })

  // PLATFORM§91
  it.skipIf(process.platform !== 'darwin')(
    'a stop succeeds though a daemon a tool left never reaps its own child, so that the group of the app-server still has that ended child in it',
    async () => {
      let appServer!: number
      const client = new CodexRpc({
        binary,
        cwd: directory,
        started: (child) => (appServer = child.pid!)
      })
      cleanups.push(() => client.close())
      await client.request('thread/list')
      await aProcessSampleSees(appServer)
      const { said } = await client.request<{ said: string }>('thread/read', {
        mode: 'perl',
        script: DAEMON_THAT_NEVER_REAPS_ITS_CHILD
      })
      const [daemon, endedChild] = said.split(' ').map(Number)
      cleanups.push(async () => void process.kill(daemon, 'SIGKILL'))
      const endedInTheGroup = new RegExp(`^${appServer}\\s+Z`)
      await vi.waitFor(() => expect(groupAndStateOf(endedChild)).toMatch(endedInTheGroup))
      await client.close()
      expect(processAlive(appServer)).toBe(false)
      expect(groupAndStateOf(endedChild)).toMatch(endedInTheGroup)
    }
  )

  // CODEX§5
  it.each([
    ['before the stop’s own read does', true],
    ['in the middle of the stop, after the stop’s own read', false]
  ])(
    'a stop on a busy Mac ends the detached tool child too, though a read of the process list that began before the child did is still under way as the stop begins and comes back %s',
    async (_when, landsFirst) => {
      const client = rpc()
      await client.request('thread/list')
      const oldRead = await aSampleWhosePsIsHeld()
      const tree = await client.request<{ pid: number; child: number }>('thread/read', {
        mode: 'tree'
      })
      await new Promise((resolve) => setTimeout(resolve, CHILD_SIGTERM_HANDLER_INSTALL_MS))
      if (landsFirst) {
        await oldRead.otherReadsWaitForIt()
        const closing = client.close()
        await oldRead.land()
        await closing
      } else {
        const realKill = process.kill.bind(process)
        const killing = vi.spyOn(process, 'kill').mockImplementation((pid, sig) => {
          if (pid === tree.child && sig === 'SIGTERM') void oldRead.land()
          return realKill(pid, sig)
        })
        cleanups.push(async () => killing.mockRestore())
        await client.close()
      }
      expect([tree.pid, tree.child].filter((pid) => processAlive(pid))).toEqual([])
    }
  )

  // CODEX§5
  it('a stop whose own read of the process list fails still ends the detached tool child, when a sample that lists the child was under way as the stop began and lands before that failure', async () => {
    const client = rpc()
    const tree = await client.request<{ pid: number; child: number }>('thread/read', {
      mode: 'tree'
    })
    const sampleLanded = aProcessSampleSees(tree.child)
    const sample = await aSampleWhosePsIsHeld()
    await new Promise((resolve) => setTimeout(resolve, CHILD_SIGTERM_HANDLER_INSTALL_MS))
    const theStopsReadFails = await sample.nextReadFailsWhenTold()
    const closing = client.close()
    await sample.land()
    await sampleLanded
    await theStopsReadFails()
    await closing
    expect([tree.pid, tree.child].filter((pid) => processAlive(pid))).toEqual([])
  })
})

describe('Codex TUI transport', () => {
  it('keeps approval requests on the TUI connection and observes both directions', async () => {
    const observed: { direction: string; frame: CodexFrame }[] = []
    const transport = await createCodexTransport({
      binary,
      cwd: directory,
      onFrame: (direction, frame) => observed.push({ direction, frame })
    })
    cleanups.push(() => transport.stop())
    const socketPath = transport.url.slice('unix://'.length)
    expect((await fs.stat(path.dirname(socketPath))).mode & 0o777).toBe(0o700)
    expect((await fs.stat(socketPath)).mode & 0o777).toBe(0o600)
    const socket = await connect(transport.url)
    await handshake(socket)
    let reply = nextFrame(socket)
    socket.send(
      JSON.stringify(
        { id: 'tui-approval', method: 'thread/read', params: { mode: 'approval' } },
        null,
        2
      )
    )
    expect(await reply).toMatchObject({ id: 991, method: 'item/commandExecution/requestApproval' })
    reply = nextFrame(socket)
    socket.send(JSON.stringify({ id: 991, result: { decision: 'accept' } }))
    expect(await reply).toMatchObject({
      method: 'approval/received',
      params: { decision: 'accept' }
    })
    expect(observed).toContainEqual({
      direction: 'client',
      frame: { id: 991, result: { decision: 'accept' } }
    })
    expect(observed.some((e) => e.direction === 'server' && e.frame.id === 991)).toBe(true)
    const extra = new WebSocket(`ws+unix://${socketPath}:/`)
    await expect(once(extra, 'open')).rejects.toThrow('409')
    await transport.stop()
    await expect(fs.stat(socketPath)).rejects.toThrow()
  })

  // CODEX§34
  it('a TUI that drops and connects again gets a new app-server, started only once the old one and its detached tool child have ended, which takes its initialize', async () => {
    let disconnected!: () => void
    const done = new Promise<void>((resolve) => {
      disconnected = resolve
    })
    const errors: Error[] = []
    let replaced = 0
    const transport = await createCodexTransport({
      binary,
      cwd: directory,
      onFrame: () => {},
      onDisconnect: disconnected,
      onServerReplaced: () => replaced++,
      onError: (e) => errors.push(e)
    })
    cleanups.push(() => transport.stop())
    const socket = await connect(transport.url)
    await handshake(socket)
    let reply = nextFrame(socket)
    socket.send(JSON.stringify({ id: 2, method: 'thread/read', params: { mode: 'tree' } }))
    const { result } = (await reply) as { result: { pid: number; child: number } }
    await new Promise((resolve) => setTimeout(resolve, CHILD_SIGTERM_HANDLER_INSTALL_MS))
    socket.close()
    await done
    const again = await connect(transport.url)
    expect([result.pid, result.child].filter((pid) => processAlive(pid))).toEqual([])
    await handshake(again)
    reply = nextFrame(again)
    again.send(JSON.stringify({ id: 3, method: 'thread/read', params: {} }))
    expect(await reply).toMatchObject({
      id: 3,
      result: { seen: ['initialize', 'initialized', 'thread/read'] }
    })
    expect(replaced).toBe(1)
    expect(errors).toEqual([])
  })

  // CODEX§34
  it('an app-server that dies after it served the TUI drops the TUI without an error notice, says a turn may have been cut off, and the TUI that connects again gets a new app-server', async () => {
    const errors: Error[] = []
    const replaced: TurnOfAReplacedServer[] = []
    const transport = await createCodexTransport({
      binary,
      cwd: directory,
      onFrame: () => {},
      onServerReplaced: (itsTurn) => replaced.push(itsTurn),
      onError: (e) => errors.push(e)
    })
    cleanups.push(() => transport.stop())
    const socket = await connect(transport.url)
    await handshake(socket)
    const dropped = once(socket, 'close')
    socket.send(JSON.stringify({ id: 2, method: 'thread/read', params: { mode: 'crash' } }))
    await dropped
    const again = await connect(transport.url)
    await handshake(again)
    const reply = nextFrame(again)
    again.send(JSON.stringify({ id: 3, method: 'thread/read', params: {} }))
    expect(await reply).toMatchObject({
      id: 3,
      result: { seen: ['initialize', 'initialized', 'thread/read'] }
    })
    expect(replaced).toEqual(['cut off'])
    expect(errors).toEqual([])
  })

  // CODEX§34
  it('an app-server that keeps dying is replaced three times, and the fourth death ends the connection', async () => {
    const errors: Error[] = []
    let replaced = 0
    const transport = await createCodexTransport({
      binary,
      cwd: directory,
      onFrame: () => {},
      onServerReplaced: () => replaced++,
      onError: (e) => errors.push(e)
    })
    cleanups.push(() => transport.stop())
    for (let death = 1; death <= 4; death++) {
      const socket = await connect(transport.url)
      await handshake(socket)
      const dropped = once(socket, 'close')
      socket.send(JSON.stringify({ id: 2, method: 'thread/read', params: { mode: 'crash' } }))
      await dropped
    }
    expect(replaced).toBe(3)
    await expect(connect(transport.url)).rejects.toThrow()
    expect(errors.map((e) => e.message)).toEqual([expect.stringContaining('app-server exited')])
  })

  const aRemoteAppServer = async () => {
    const told: TurnOfAReplacedServer[] = []
    const errors: Error[] = []
    const count = { lines: 0, upstreams: 0 }
    let failure!: (error: Error) => void
    let serverReplaced!: (itsTurn: TurnOfAReplacedServer) => void
    const transport = await createCodexTransport({
      binary,
      cwd: directory,
      onFrame: () => {},
      onServerReplaced: (itsTurn) => told.push(itsTurn),
      onError: (e) => errors.push(e),
      upstream: (frame, failed, replaced) => {
        failure = failed
        serverReplaced = replaced
        count.upstreams++
        return {
          ready: Promise.resolve(),
          limit: DEFAULT_MAX_FRAME,
          write: (raw) => {
            const f = JSON.parse(raw.toString()) as CodexFrame
            if (f.id !== undefined)
              frame(readFrame(Buffer.from(JSON.stringify({ id: f.id, result: {} })))!)
          },
          stop: () => Promise.resolve(),
          newScreen: () => count.lines++
        }
      }
    })
    cleanups.push(() => transport.stop())
    return { transport, told, errors, count, failure, serverReplaced }
  }

  // CODEX§34
  it('a remote screen that connects again gets a new line to the same app-server on the machine, and a remote app-server that is gone for good ends the connection and says why', async () => {
    const { transport, errors, count, failure } = await aRemoteAppServer()
    const socket = await connect(transport.url)
    await handshake(socket)
    const closed = once(socket, 'close')
    socket.close()
    await closed
    const again = await connect(transport.url)
    await handshake(again)
    expect(count).toEqual({ lines: 1, upstreams: 1 })
    const dropped = once(again, 'close')
    const goneForGood = new Error('Codex on the machine is no longer running')
    failure(goneForGood)
    await dropped
    expect(errors).toEqual([goneForGood])
    await expect(connect(transport.url)).rejects.toThrow()
  })

  // CODEX§34
  it('a remote app-server replaced with no turn running leaves the screen connected, since a screen that is cut off never sends the prompt it was typed; one replaced in the middle of a turn, or of one that may have ended unseen, has the screen connect again, since only that takes the turn off it', async () => {
    const { transport, told, errors, count, serverReplaced } = await aRemoteAppServer()
    let socket = await connect(transport.url)
    await handshake(socket)

    serverReplaced('none')
    const reply = nextFrame(socket)
    socket.send(JSON.stringify({ id: 2, method: 'thread/read', params: {} }))
    expect(await reply).toEqual({ id: 2, result: {} })
    expect(count.lines).toBe(0)

    for (const itsTurn of ['cut off', 'may have ended'] as const) {
      const dropped = once(socket, 'close')
      serverReplaced(itsTurn)
      await dropped
      socket = await connect(transport.url)
      await handshake(socket)
    }
    expect(count).toEqual({ lines: 2, upstreams: 1 })
    expect(told).toEqual(['none', 'cut off', 'may have ended'])
    expect(errors).toEqual([])
  })

  it('an app-server that dies before it ever answered the TUI ends the connection', async () => {
    const errors: Error[] = []
    const transport = await createCodexTransport({
      binary,
      cwd: directory,
      onFrame: () => {},
      onError: (e) => errors.push(e)
    })
    cleanups.push(() => transport.stop())
    const socket = await connect(transport.url)
    const dropped = once(socket, 'close')
    socket.send(JSON.stringify({ id: 1, method: 'thread/read', params: {} }))
    socket.send(JSON.stringify({ method: 'initialized' }))
    socket.send(JSON.stringify({ id: 2, method: 'thread/read', params: { mode: 'crash' } }))
    await dropped
    await expect(connect(transport.url)).rejects.toThrow()
    expect(errors.map((e) => e.message)).toEqual([expect.stringContaining('app-server exited')])
  })

  it('a reply the observer does not want reaches the TUI as Codex wrote it, without being read, while one it wants is read', async () => {
    const observed: CodexFrame[] = []
    const errors: Error[] = []
    const transport = await createCodexTransport({
      binary,
      cwd: directory,
      onFrame: (direction, frame) => {
        if (direction === 'server') observed.push(frame)
      },
      observes: (_direction, head) => head.replyTo !== 'plugin-list-1',
      onError: (error) => errors.push(error)
    })
    cleanups.push(() => transport.stop())
    const socket = await connect(transport.url)
    await handshake(socket)
    const raw: string[] = []
    const both = new Promise<void>((resolve) =>
      socket.on('message', (bytes) => {
        if (raw.push(bytes.toString()) === 2) resolve()
      })
    )
    socket.send(JSON.stringify({ id: 'mine', method: 'thread/read', params: { mode: 'unread' } }))
    await both
    expect(raw).toEqual(['{"id":"plugin-list-1","result":not json}', '{"id":"mine","result":{}}'])
    expect(observed).toContainEqual({ id: 'mine', result: {} })
    expect(observed.some((frame) => frame.id === 'plugin-list-1')).toBe(false)
    expect(errors).toEqual([])
  })

  // CODEX§1
  it('a reply past 32 MB, as the plugin list a signed-in TUI asks for (24 MB and growing) would be, reaches the TUI whole and keeps the connection', async () => {
    const errors: Error[] = []
    const transport = await createCodexTransport({
      binary,
      cwd: directory,
      onFrame: () => {},
      onError: (error) => errors.push(error)
    })
    cleanups.push(() => transport.stop())
    const socket = await connect(transport.url)
    await handshake(socket)
    const reply = nextFrame(socket)
    socket.send(
      JSON.stringify({
        id: 'plugin-list-1',
        method: 'thread/read',
        params: { mode: 'big', bytes: PLUGIN_LIST_PAST_32_MB }
      })
    )
    const dropped = once(socket, 'close').then(() => 'the TUI lost its connection')
    const got = await Promise.race([reply, dropped])
    expect(got).toMatchObject({ id: 'plugin-list-1' })
    expect((got as { result: { pad: string } }).result.pad).toHaveLength(PLUGIN_LIST_PAST_32_MB)
    expect(errors).toEqual([])
  }, 30_000)

  // CODEX§20
  it('a question Codex would let the TUI give up on after two minutes reaches the TUI as one that waits for the owner with no timer, while the observer sees what Codex sent', async () => {
    const observed: CodexFrame[] = []
    const transport = await createCodexTransport({
      binary,
      cwd: directory,
      onFrame: (direction, frame) => {
        if (direction === 'server') observed.push(frame)
      }
    })
    cleanups.push(() => transport.stop())
    const socket = await connect(transport.url)
    await handshake(socket)
    const question = nextFrame(socket)
    socket.send(JSON.stringify({ id: 2, method: 'thread/read', params: { mode: 'question' } }))
    expect(await question).toEqual({
      id: 992,
      method: 'item/tool/requestUserInput',
      params: {
        threadId: 't',
        questions: [{ id: 'colour', question: 'Red or Green?' }],
        isBlocking: true,
        autoResolutionMs: null
      }
    })
    expect(observed).toContainEqual(
      expect.objectContaining({ id: 992, params: expect.objectContaining({ isBlocking: false }) })
    )
  })

  // CODEX§49
  it('an ask Koloft lets go while the TUI and Codex are silent reaches the TUI at once, without another frame', async () => {
    const held: Buffer[] = []
    const letGo: Buffer[] = []
    const transport = await createCodexTransport({
      binary,
      cwd: directory,
      onFrame: () => {},
      holdBack: ({ head }, forTheScreen) =>
        head.method === 'item/tool/requestUserInput' && !!held.push(forTheScreen),
      takeHeldFrames: () => letGo.splice(0)
    })
    cleanups.push(() => transport.stop())
    const socket = await connect(transport.url)
    await handshake(socket)
    const got: CodexFrame[] = []
    socket.on('message', (bytes) => got.push(JSON.parse(bytes.toString())))
    socket.send(JSON.stringify({ id: 2, method: 'thread/read', params: { mode: 'question' } }))
    await vi.waitFor(() => expect(held).toHaveLength(1))
    letGo.push(...held)
    await transport.request('thread/read', {})
    expect(got).toEqual([])
    transport.letHeldFramesGo()
    await vi.waitFor(() => expect(got.map(({ id }) => id)).toEqual([992]))
  })

  // CODEX§49
  it('an ask Koloft holds back reaches the TUI only once Koloft lets it go, right after what the TUI or Codex says next, as the TUI would have got it; an answer Koloft gives by id reaches Codex', async () => {
    const held: Buffer[] = []
    let letGo = false
    const transport = await createCodexTransport({
      binary,
      cwd: directory,
      onFrame: () => {},
      holdBack: ({ head }, forTheScreen) => {
        const holds = head.method === 'item/tool/requestUserInput' && !letGo
        if (holds) held.push(forTheScreen)
        return holds
      },
      takeHeldFrames: () => (letGo ? held.splice(0) : [])
    })
    cleanups.push(() => transport.stop())
    const socket = await connect(transport.url)
    await handshake(socket)
    const got: CodexFrame[] = []
    socket.on('message', (bytes) => got.push(JSON.parse(bytes.toString())))
    const says = (id: number, mode?: string): void =>
      socket.send(JSON.stringify({ id, method: 'thread/read', params: { mode } }))
    says(2, 'question')
    says(3)
    await vi.waitFor(() => expect(got.map(({ id }) => id)).toEqual([3]))
    expect(held).toHaveLength(1)
    letGo = true
    says(4, 'hang')
    await vi.waitFor(() => expect(got.map(({ id }) => id)).toEqual([3, 992]))
    expect(got[1].params).toMatchObject({ isBlocking: true, autoResolutionMs: null })

    transport.answer(991, { decision: 'accept' })
    await vi.waitFor(() =>
      expect(got.at(-1)).toEqual({ method: 'approval/received', params: { decision: 'accept' } })
    )
  })

  it('an observer cannot rewrite TUI requests or stop their delivery by throwing', async () => {
    const errors: Error[] = []
    const transport = await createCodexTransport({
      binary,
      cwd: directory,
      onFrame: (_direction, frame) => {
        if (frame.method === 'thread/read') {
          frame.params = { changed: true }
          throw new Error('observer failed')
        }
      },
      onError: (error) => errors.push(error)
    })
    cleanups.push(() => transport.stop())
    const socket = await connect(transport.url)
    await handshake(socket)
    const reply = nextFrame(socket)
    socket.send(JSON.stringify({ id: 2, method: 'thread/read', params: { threadId: 'original' } }))
    expect(await reply).toMatchObject({ id: 2, result: { params: { threadId: 'original' } } })
    expect(errors.map((e) => e.message)).toEqual(['observer failed'])
  })

  // ADR-0069
  it('a request that opens a conversation waits until Koloft has looked at its project and reaches Codex as Koloft changed it; what the TUI sends meanwhile, one more such request too, arrives after it in the order typed, and no other request is looked at', async () => {
    const looks: { method: string; go(): void }[] = []
    const transport = await createCodexTransport({
      binary,
      cwd: directory,
      onFrame: () => {},
      beforeAThreadOpens: (method, params) =>
        new Promise((resolve) =>
          looks.push({ method, go: () => resolve({ ...params, looked: looks.length }) })
        )
    })
    cleanups.push(() => transport.stop())
    const socket = await connect(transport.url)
    await handshake(socket)
    const answers: CodexFrame[] = []
    socket.on('message', (bytes) => answers.push(JSON.parse(bytes.toString()) as CodexFrame))
    const typed = [
      ['a', 'thread/read'],
      ['b', 'thread/start'],
      ['c', 'turn/start'],
      ['d', 'thread/fork'],
      ['e', 'turn/interrupt']
    ]
    for (const [id, method] of typed)
      socket.send(JSON.stringify({ id, method, params: { threadId: id } }))
    await vi.waitFor(() => expect(looks).toHaveLength(1))
    expect(answers.map(({ id }) => id)).not.toContain('b')
    looks[0].go()
    await vi.waitFor(() => expect(looks).toHaveLength(2))
    looks[1].go()
    await vi.waitFor(() => expect(answers).toHaveLength(typed.length))
    expect(looks.map(({ method }) => method)).toEqual(['thread/start', 'thread/fork'])
    expect(answers.map(({ id, result }) => [id, (result as { params: object }).params])).toEqual([
      ['a', { threadId: 'a' }],
      ['b', { threadId: 'b', looked: 1 }],
      ['c', { threadId: 'c' }],
      ['d', { threadId: 'd', looked: 2 }],
      ['e', { threadId: 'e' }]
    ])
  })

  // CODEX§1
  it("answers Koloft's own requests without showing them to the TUI, whose ids include 0", async () => {
    const transport = await createCodexTransport({ binary, cwd: directory, onFrame: () => {} })
    cleanups.push(() => transport.stop())
    const socket = await connect(transport.url)
    await handshake(socket)
    const seen: CodexFrame[] = []
    socket.on('message', (bytes) => seen.push(JSON.parse(bytes.toString()) as CodexFrame))
    const tuiRead = async (id: string | number): Promise<void> => {
      const reply = nextFrame(socket)
      socket.send(JSON.stringify({ id, method: 'thread/read', params: { threadId: 'main' } }))
      expect(await reply).toMatchObject({ id })
    }
    await tuiRead(0)
    await expect(
      transport.request('thread/queue/add', { threadId: 'main' }, 5000)
    ).resolves.toMatchObject({ params: { threadId: 'main' } })
    await tuiRead('after')
    expect(seen.map((f) => f.id)).toEqual([0, 'after'])
  })

  // CODEX§17
  it("Koloft's skills folder reaches the app-server right after the TUI's initialized, ahead of the thread the TUI starts next, and its answer never reaches the TUI", async () => {
    const transport = await createCodexTransport({
      binary,
      cwd: directory,
      onFrame: () => {},
      skillRoots: ['/koloft/plugin/skills']
    })
    cleanups.push(() => transport.stop())
    const socket = await connect(transport.url)
    await handshake(socket)
    const reply = nextFrame(socket)
    socket.send(JSON.stringify({ id: 2, method: 'thread/start', params: {} }))
    expect(await reply).toMatchObject({
      id: 2,
      result: {
        seen: [
          'initialize',
          'initialized',
          'skills/extraRoots/set /koloft/plugin/skills',
          'thread/start'
        ]
      }
    })
  })

  it("an error answer fails Koloft's request and is not saved up for a TUI that connects later", async () => {
    const transport = await createCodexTransport({ binary, cwd: directory, onFrame: () => {} })
    cleanups.push(() => transport.stop())
    await expect(transport.request('thread/queue/add', {}, 5000)).rejects.toThrow('Not initialized')
    const socket = await connect(transport.url)
    const first = nextFrame(socket)
    socket.send(JSON.stringify({ id: 'start', method: 'initialize', params: {} }))
    expect(await first).toMatchObject({ id: 'start' })
  })

  const BURST_FRAME_LIMIT = 256 * 1024
  const BURST_REPLY_BYTES = 200 * 1024
  const BURST_REPLIES = 8

  async function tuiThatStopsReading(): Promise<{
    socket: WebSocket
    errors: Error[]
    burst(id: number, count: number): void
    burstReachedKoloft(): number
  }> {
    const errors: Error[] = []
    let reached = 0
    const transport = await createCodexTransport({
      binary,
      cwd: directory,
      maxFrameBytes: BURST_FRAME_LIMIT,
      onFrame: (direction, frame) => {
        if (direction === 'server' && frame.method === 'burst') reached++
      },
      onError: (error) => errors.push(error)
    })
    cleanups.push(() => transport.stop())
    const socket = await connect(transport.url)
    await handshake(socket)
    socket.pause()
    return {
      socket,
      errors,
      burst: (id, count) =>
        socket.send(
          JSON.stringify({
            id,
            method: 'thread/read',
            params: { mode: 'burst', count, bytes: BURST_REPLY_BYTES }
          })
        ),
      burstReachedKoloft: () => reached
    }
  }

  // CODEX§1
  it('a TUI that reads slower than a burst of replies far over the size limit together, as the Codex TUI asking for its plugin list several times at once, keeps its connection and gets every reply', async () => {
    const { socket, errors, burst, burstReachedKoloft } = await tuiThatStopsReading()
    const seen: number[] = []
    socket.on('message', (bytes) =>
      seen.push(((JSON.parse(bytes.toString()) as CodexFrame).params as { i: number }).i)
    )
    burst(2, BURST_REPLIES)
    await vi.waitFor(() =>
      expect(burstReachedKoloft() === BURST_REPLIES || errors.length > 0).toBe(true)
    )
    expect(errors).toEqual([])
    socket.resume()
    await vi.waitFor(() => expect(seen).toHaveLength(BURST_REPLIES))
    expect(seen).toEqual([...Array(BURST_REPLIES).keys()])
    expect(errors).toEqual([])
  })

  it('a TUI that has taken nothing for 30 s while far behind loses its connection when Codex sends it more', async () => {
    const { errors, burst, burstReachedKoloft } = await tuiThatStopsReading()
    burst(2, BURST_REPLIES)
    await vi.waitFor(() => expect(burstReachedKoloft()).toBe(BURST_REPLIES))
    const now = performance.now()
    const later = vi.spyOn(performance, 'now').mockReturnValue(now + TUI_STALLED_AFTER_MS + 1000)
    try {
      burst(3, 1)
      await vi.waitFor(() => expect(errors.map((e) => e.message).join()).toMatch(/took none/))
    } finally {
      later.mockRestore()
    }
  })

  it('rejects oversized peer input by dropping that connection instead of hanging on a partial write', async () => {
    const errors: Error[] = []
    const transport = await createCodexTransport({
      binary,
      cwd: directory,
      maxFrameBytes: 1024,
      onFrame: () => {},
      onError: (error) => errors.push(error)
    })
    cleanups.push(() => transport.stop())
    const socket = await connect(transport.url)
    const closed = once(socket, 'close')
    socket.send('x'.repeat(2000))
    await closed
    await transport.stop()
    expect(errors.some((error) => /payload|size/i.test(error.message))).toBe(true)
  })

  it('allows native confirmation to outlast the RPC deadline and cleans up on explicit stop', async () => {
    const errors: Error[] = []
    const transport = await createCodexTransport({
      binary,
      cwd: directory,
      timeoutMs: 50,
      onFrame: () => {},
      onError: (error) => errors.push(error)
    })
    cleanups.push(() => transport.stop())
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(errors).toEqual([])
    const socket = await connect(transport.url)
    await handshake(socket)
    await transport.stop()
    await expect(fs.stat(transport.url.slice('unix://'.length))).rejects.toThrow()
  })

  it('can retry endpoint cleanup after a filesystem failure', async () => {
    const transport = await createCodexTransport({ binary, cwd: directory, onFrame: () => {} })
    cleanups.push(() => transport.stop())
    const removing = vi
      .spyOn(fs, 'rm')
      .mockRejectedValueOnce(new Error('temporary filesystem failure'))
    try {
      await expect(transport.stop()).rejects.toThrow('temporary filesystem failure')
    } finally {
      removing.mockRestore()
    }
    await transport.stop()
    await expect(fs.stat(transport.url.slice('unix://'.length))).rejects.toThrow()
  })
})

// ADR-0062 CODEX§47
describe('the Codex server of a tab that outlives Koloft', () => {
  const FAKE_CODEX = path.join(__dirname, '..', 'e2e', 'fixtures', 'fake-codex.js')
  let fakeCodexThatStartsAsTheRealOne: string
  beforeEach(async () => {
    fakeCodexThatStartsAsTheRealOne = path.join(directory, 'fake-codex.js')
    await fs.writeFile(
      fakeCodexThatStartsAsTheRealOne,
      `#!/usr/bin/env node\n${NODE_ENDS_WITH_THIS_TEST}\nrequire(${JSON.stringify(FAKE_CODEX)})\n`,
      { mode: 0o755 }
    )
  })
  const A_SERVER_STARTS_WITHIN_MS = 10_000

  const keptTransport = (outlivesKoloft: true | KeptServer, ownersEnv: NodeJS.ProcessEnv = {}) =>
    createCodexTransport({
      binary: fakeCodexThatStartsAsTheRealOne,
      cwd: directory,
      env: { HOME: directory, CODEX_HOME: path.join(directory, '.codex'), ...ownersEnv },
      outlivesKoloft,
      onFrame: () => {}
    })

  const argsOf = (pid: number): string =>
    execFileSync('ps', ['-o', 'args=', '-p', String(pid)], { encoding: 'utf8' })

  async function reaches(url: string, headers: Record<string, string>): Promise<boolean> {
    const socket = new WebSocket(url, { headers })
    cleanups.push(async () => socket.terminate())
    return once(socket, 'open').then(
      () => true,
      () => false
    )
  }

  it(
    'starts as a server of its own on a port only its token opens, which the screen reaches through Koloft; the token is in no process list, and the server stops with the tab',
    async () => {
      const transport = await keptTransport(true)
      cleanups.push(() => transport.stop())
      const kept = transport.kept()!
      expect(processAlive(kept.server.pid)).toBe(true)
      expect(Number(await fs.readFile(path.join(kept.relayDir, 'server.pid'), 'utf8'))).toBe(
        kept.server.pid
      )
      const where = `ws://127.0.0.1:${kept.server.port}`
      expect(await reaches(where, {})).toBe(false)
      expect(await reaches(where, { authorization: 'Bearer nope' })).toBe(false)
      expect(await reaches(where, { authorization: `Bearer ${kept.server.token}` })).toBe(true)
      expect(argsOf(kept.server.pid)).not.toContain(kept.server.token)

      const screen = await connect(transport.url)
      await handshake(screen)
      const started = nextFrame(screen)
      screen.send(JSON.stringify({ id: 2, method: 'thread/start', params: { cwd: directory } }))
      expect(await started).toMatchObject({ id: 2, result: { thread: { cwd: directory } } })

      await transport.stop()
      await expect.poll(() => processAlive(kept.server.pid)).toBe(false)
    },
    A_SERVER_STARTS_WITHIN_MS * 2
  )

  it.each(['FORCE_COLOR', 'CLICOLOR_FORCE'])(
    'starts and answers the screen when the owner has %s=1 set, which makes Codex write its address in colour',
    async (forcesColour) => {
      const transport = await keptTransport(true, { [forcesColour]: '1' })
      cleanups.push(() => transport.stop())
      await handshake(await connect(transport.url))
    },
    A_SERVER_STARTS_WITHIN_MS * 2
  )

  it(
    'is taken back by the next Koloft, whose screen joins the same server and finds its thread there, and no second server starts',
    async () => {
      const first = await keptTransport(true)
      cleanups.push(() => first.stop())
      const kept = first.kept()!
      const screen = await connect(first.url)
      await handshake(screen)
      const started = nextFrame(screen)
      screen.send(JSON.stringify({ id: 2, method: 'thread/start', params: { cwd: directory } }))
      const threadId = ((await started) as { result: { thread: { id: string } } }).result.thread.id
      const itsTurnEnded = new Promise<void>((ended) =>
        screen.on('message', (raw) => {
          if (JSON.parse(raw.toString()).method === 'turn/completed') ended()
        })
      )
      const input = [{ type: 'text', text: 'before the restart' }]
      screen.send(JSON.stringify({ id: 3, method: 'turn/start', params: { threadId, input } }))
      await itsTurnEnded
      screen.terminate()

      const next = await keptTransport(JSON.parse(JSON.stringify(kept)))
      cleanups.push(() => next.stop())
      expect(next.url).toBe(first.url)
      const again = await connect(next.url)
      await handshake(again)
      const resumed = nextFrame(again)
      again.send(
        JSON.stringify({ id: 2, method: 'thread/resume', params: { threadId, excludeTurns: true } })
      )
      expect(await resumed).toMatchObject({ id: 2, result: { thread: { id: threadId } } })
      expect(next.kept()?.server.pid).toBe(kept.server.pid)
      const servers = (
        await fs.readFile(path.join(directory, 'fake-codex-server-calls.jsonl'), 'utf8')
      )
        .split('\n')
        .filter(Boolean)
      expect(servers).toHaveLength(1)

      await next.stop()
      await expect.poll(() => processAlive(kept.server.pid)).toBe(false)
    },
    A_SERVER_STARTS_WITHIN_MS * 2
  )

  // CODEX§34
  it(
    'a server that dies after the screen joined it drops the screen, and the screen that connects again reaches the server started in its place with its first message',
    async () => {
      const errors: Error[] = []
      let replaced = 0
      const transport = await createCodexTransport({
        binary: fakeCodexThatStartsAsTheRealOne,
        cwd: directory,
        env: { HOME: directory, CODEX_HOME: path.join(directory, '.codex') },
        outlivesKoloft: true,
        onFrame: () => {},
        onServerReplaced: () => replaced++,
        onError: (e) => errors.push(e)
      })
      cleanups.push(() => transport.stop())
      const crashed = transport.kept()!.server.pid
      const screen = await connect(transport.url)
      await handshake(screen)
      const dropped = once(screen, 'close')
      process.kill(crashed, 'SIGKILL')
      await dropped
      const again = await connect(transport.url)
      const answered = nextFrame(again)
      again.send(
        JSON.stringify({
          id: 1,
          method: 'initialize',
          params: { clientInfo: { name: 'test', version: '1' } }
        })
      )
      expect(await answered).toMatchObject({ id: 1, result: expect.anything() })
      expect(transport.kept()!.server.pid).not.toBe(crashed)
      expect(replaced).toBe(1)
      expect(errors).toEqual([])
    },
    A_SERVER_STARTS_WITHIN_MS * 2
  )

  const A_START_TIME_OF_ANOTHER_PROCESS = 'Mon Jan  1 00:00:00 2001'

  async function aPortThatCountsWhoComes(): Promise<{ port: number; came: () => number }> {
    let came = 0
    const listener = net.createServer((socket) => {
      came++
      socket.destroy()
    })
    await new Promise<void>((listening) => listener.listen(0, '127.0.0.1', listening))
    cleanups.push(() => new Promise<void>((closed) => listener.close(() => closed())))
    return { port: (listener.address() as net.AddressInfo).port, came: () => came }
  }

  function aProcessWithAChildInItsGroup(): { pid: number; group: () => number[] } {
    const leader = spawn(
      process.execPath,
      [
        '-e',
        "require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 600000)'], { stdio: 'ignore' }); setTimeout(() => {}, 600000)"
      ],
      { detached: true, stdio: 'ignore' }
    )
    const pid = leader.pid!
    cleanups.push(async () => {
      try {
        process.kill(-pid, 'SIGKILL')
      } catch {}
    })
    const group = (): number[] =>
      execFileSync('ps', ['-axo', 'pid=,pgid='], { encoding: 'utf8' })
        .split('\n')
        .map((line) => line.trim().split(/\s+/).map(Number))
        .filter(([, pgid]) => pgid === pid)
        .map(([member]) => member)
    return { pid, group }
  }

  const STOPPING_A_RUN_GIVES_UP_WITHIN_MS = 15_000

  async function takenBackFrom(server: KeptServer['server']): Promise<string[]> {
    const errors: Error[] = []
    const relayDir = await fs.mkdtemp(path.join(directory, 'relay-'))
    const made = await createCodexTransport({
      binary: fakeCodexThatStartsAsTheRealOne,
      cwd: directory,
      env: { HOME: directory, CODEX_HOME: path.join(directory, '.codex') },
      outlivesKoloft: { relayDir, server },
      onFrame: () => {},
      onError: (error) => void errors.push(error)
    }).catch((error: Error) => {
      errors.push(error)
      return undefined
    })
    if (made) cleanups.push(() => made.stop().catch(() => {}))
    await expect.poll(() => errors.length).toBeGreaterThan(0)
    await expect
      .poll(
        () =>
          fs.stat(relayDir).then(
            () => true,
            () => false
          ),
        { timeout: STOPPING_A_RUN_GIVES_UP_WITHIN_MS }
      )
      .toBe(false)
    return errors.map((error) => error.message)
  }

  it(
    'after a restart, a remembered server whose pid is now another process, started at another time, counts as gone: taking it back fails, and Koloft neither reaches its port nor signals that process or its group',
    async () => {
      const someoneElse = aProcessWithAChildInItsGroup()
      await expect.poll(() => someoneElse.group()).toHaveLength(2)
      const port = await aPortThatCountsWhoComes()
      const errors = await takenBackFrom({
        pid: someoneElse.pid,
        started: A_START_TIME_OF_ANOTHER_PROCESS,
        port: port.port,
        token: 'tok',
        owned: [[someoneElse.pid, A_START_TIME_OF_ANOTHER_PROCESS]]
      })
      await new Promise((settled) => setTimeout(settled, TWO_PROCESS_SAMPLES_AND_THEIR_READS_MS))
      expect(someoneElse.group()).toHaveLength(2)
      expect(port.came()).toBe(0)
      expect(errors).toContain('Codex app-server exited while Koloft was away')
    },
    A_SERVER_STARTS_WITHIN_MS +
      STOPPING_A_RUN_GIVES_UP_WITHIN_MS +
      TWO_PROCESS_SAMPLES_AND_THEIR_READS_MS
  )

  it(
    'after a restart, a remembered server whose pid is gone counts as gone: taking it back fails, and Koloft does not reach its port',
    async () => {
      const port = await aPortThatCountsWhoComes()
      const gone = spawnSync('/usr/bin/true').pid
      const errors = await takenBackFrom({
        pid: gone,
        started: A_START_TIME_OF_ANOTHER_PROCESS,
        port: port.port,
        token: 'tok',
        owned: []
      })
      await new Promise((settled) => setTimeout(settled, TWO_PROCESS_SAMPLES_AND_THEIR_READS_MS))
      expect(port.came()).toBe(0)
      expect(errors).toContain('Codex app-server exited while Koloft was away')
    },
    A_SERVER_STARTS_WITHIN_MS +
      STOPPING_A_RUN_GIVES_UP_WITHIN_MS +
      TWO_PROCESS_SAMPLES_AND_THEIR_READS_MS
  )
})
