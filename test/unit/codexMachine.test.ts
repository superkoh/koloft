import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import { envOutsideATab } from './helpers/envOutsideATab'
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import {
  MachineCodexUpstream,
  codexTabScript,
  machineAppServerCmd,
  ownerWordsLines,
  trustLines
} from '../../src/agents/codex/main/codexMachine'
import {
  folderTrustLevel,
  hookStateHeader,
  hookTrusted,
  projectHeader
} from '../../src/agents/codex/main/codexConfigTables.mjs'
import {
  CODEX_REPLY_LANGUAGE_SCRIPT,
  CODEX_SENT_WORDS_ENV
} from '../../src/agents/codex/main/codexHooks'
import { remoteSentWordsFile, seedHandedOverOwnerWords } from '../../src/main/hookFiles'
import { DEFAULT_MAX_FRAME } from '../../src/agents/codex/main/codexTransport'

const FAKE_CODEX = path.join(__dirname, '..', 'e2e', 'fixtures', 'fake-codex.js')
const PLUGIN_LIST_PAST_32_MB = 33 * 1024 * 1024

type Frame = Record<string, unknown>

async function machineServer(): Promise<{
  sock: string
  got: Frame[]
  send(frame: Frame): void
  close(): void
}> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kcm-'))
  const sock = path.join(dir, 's.sock')
  const got: Frame[] = []
  let peer: WebSocket | undefined
  const server = http.createServer()
  const wss = new WebSocketServer({ server })
  wss.on('connection', (ws) => {
    peer = ws
    ws.on('message', (data) => got.push(JSON.parse(String(data)) as Frame))
  })
  await new Promise<void>((resolve) => server.listen(sock, resolve))
  return {
    sock,
    got,
    send: (frame) => peer!.send(JSON.stringify(frame)),
    close: () => {
      wss.close()
      server.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
}

const stops: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop()
})

describe('a Codex session that another session starts on a machine', () => {
  // ADR-0031
  it('gets the owner’s-words files a Codex session on this Mac gets, so its reply-language hook there answers the handed-over English task as one here does, whatever characters the words hold', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kcm-said-'))
    const ownerWords = '帮我看看 "侧栏" 为什么\n变宽了 \'« » \\ 😀'
    const seed = path.join(dir, 'seed.sh')
    fs.writeFileSync(
      seed,
      `S=${JSON.stringify(path.join(dir, 'machine'))}\n${ownerWordsLines(ownerWords)}`
    )
    expect(spawnSync('/bin/sh', [seed]).status).toBe(0)
    seedHandedOverOwnerWords(path.join(dir, 'mac.said'), ownerWords)
    const script = path.join(dir, 'reply-language.bash')
    fs.writeFileSync(script, CODEX_REPLY_LANGUAGE_SCRIPT)
    const hook = (said: string, event: string, payload: unknown): string =>
      spawnSync('bash', [script, event], {
        input: JSON.stringify(payload),
        encoding: 'utf8',
        env: { ...envOutsideATab(), KOLOFT_CODEX_SAID: path.join(dir, said) }
      }).stdout
    const answers = (said: string): string[] => [
      hook(said, 'prompt', { prompt: 'Fix the sidebar width.' }),
      hook(said, 'tool', {})
    ]
    const mac = answers('mac.said')
    expect(mac[0]).toContain('Chinese')
    expect(answers('machine.said')).toEqual(mac)
    fs.rmSync(dir, { recursive: true, force: true })
  })
})

describe('the tab script of a Codex session on a machine', () => {
  const tabScript = (agentTools: boolean, loginPath = ''): string =>
    codexTabScript({
      tabId: 'T',
      instance: 'i',
      machineName: 'm-1',
      version: '1.0.0',
      cwd: '/w',
      trust: [],
      env: {},
      config: [],
      hookTrust: [],
      agentTools,
      browserControl: false,
      docsSkill: true,
      loginPath
    })

  // PLATFORM§33
  it("puts the folders of the user's own login shell there after the script's own PATH, whatever characters they hold, and asks bash's login shell itself only when none were found", () => {
    const pathLines = (loginPath: string): string =>
      tabScript(false, loginPath)
        .split('\n')
        .filter((line) => line.startsWith('PATH="$PATH"'))
        .join('\n')
    const printed = spawnSync(
      '/bin/sh',
      ['-c', `${pathLines("/opt/it's here/bin:/b")}\necho "$PATH"`],
      {
        env: { PATH: '/usr/bin:/bin' },
        encoding: 'utf8'
      }
    )
    expect(printed.stdout).toBe("/usr/bin:/bin:/opt/it's here/bin:/b\n")
    expect(tabScript(false, '/b')).not.toContain('bash -lc')
    expect(tabScript(false)).toContain('login_path=$(bash -lc ')
  })

  // ADR-0028
  it("tells the tab's reply-language hook where Koloft notes the words it hands that tab on the machine, so a Koloft or [Discord] message there is not flagged as forged", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kcm-home-'))
    const envLine = tabScript(false)
      .split('\n')
      .find((line) => line.includes(`${CODEX_SENT_WORDS_ENV}=`))!
    const printed = spawnSync('/bin/sh', ['-c', `${envLine}\necho "$${CODEX_SENT_WORDS_ENV}"`], {
      env: { PATH: '/usr/bin:/bin', HOME: home },
      encoding: 'utf8'
    })
    expect(printed.stdout.trim()).toBe(remoteSentWordsFile('T').replace('$HOME', home))
    fs.rmSync(home, { recursive: true, force: true })
  })

  it("copies the koloft-docs skill from the machine package into the tab's Codex home every time, and the koloft skill only with agent tools on", () => {
    const docs = 'cp -R "$M/docs-plugin/skills/koloft-docs" "$H/skills/koloft-docs.new-$$"'
    const koloft = 'cp -R "$M/agent-plugin/skills/koloft" "$H/skills/koloft.new-$$"'
    expect(tabScript(true)).toContain(docs)
    expect(tabScript(true)).toContain(koloft)
    expect(tabScript(false)).toContain(docs)
    expect(tabScript(false)).not.toContain(koloft)
  })

  // ADR-0039 CODEX§16
  it("removes the API key an older Koloft's Codex login left in the machine's shared Codex home before its server starts, and leaves the rest of that home", () => {
    const { home, codexHome } = aHomeWhereAnOlderKoloftLeftAKey()
    const homeLines = tabScript(false)
      .split('\n')
      .filter((line) => line.includes('/codex-home'))
      .join('\n')
    expect(spawnSync('/bin/sh', ['-c', homeLines], { env: { HOME: home } }).status).toBe(0)
    expect(fs.readdirSync(codexHome)).toEqual(['config.toml'])
  })
})

// CODEX§11 CODEX§27 ADR-0026
describe('the trust a Codex tab on a machine writes into its config.toml there', () => {
  const trustOnTheMachine = (
    config: (folder: string) => string,
    hook: { key: string; hash: string }
  ): { text: string; folder: string; rewrites: number } => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kcm-trust-'))
    stops.push(() => fs.rmSync(home, { recursive: true, force: true }))
    const folder = path.join(fs.realpathSync(home), 'it "quoted" \\ here')
    fs.mkdirSync(folder)
    const file = path.join(home, 'config.toml')
    fs.writeFileSync(file, config(folder))
    const script = path.join(home, 'trust.sh')
    fs.writeFileSync(script, `H=${JSON.stringify(home)}\n${trustLines([folder], [hook])}`)
    const inodes = new Set<number>()
    for (let i = 0; i < 2; i++) {
      expect(spawnSync('/bin/sh', [script], { env: { PATH: '/usr/bin:/bin' } }).status).toBe(0)
      inodes.add(fs.statSync(file).ino)
    }
    expect(fs.readdirSync(home).sort()).toEqual(['config.toml', path.basename(folder), 'trust.sh'])
    return { text: fs.readFileSync(file, 'utf8'), folder, rewrites: inodes.size }
  }
  const hook = { key: 'hooks.json:"stop"\\0', hash: 'sha256:new' }

  it('reads as trusted to Koloft for a folder and a hook key holding " or \\, with one table each after two launches, the second leaving the file as it was', () => {
    const { text, folder, rewrites } = trustOnTheMachine(() => 'model = "m"\n', hook)
    expect(folderTrustLevel(text, folder)).toBe('trusted')
    expect(hookTrusted(text, hook.key, hook.hash)).toBe(true)
    expect(text.split(projectHeader(folder))).toHaveLength(2)
    expect(text.split(hookStateHeader(hook.key))).toHaveLength(2)
    expect(rewrites).toBe(1)
  })

  it('leaves a folder the person already answered for alone, even when the answer was no', () => {
    const { text, folder } = trustOnTheMachine(
      (folder) => `${projectHeader(folder)}\ntrust_level = "untrusted"\n`,
      hook
    )
    expect(folderTrustLevel(text, folder)).toBe('untrusted')
    expect(text.split(projectHeader(folder))).toHaveLength(2)
  })

  it('drops the second copy of a table an older Koloft added, so the file has that table once', () => {
    const table = `${hookStateHeader(hook.key)}\r\ntrusted_hash = "sha256:old"\r\n`
    const { text } = trustOnTheMachine(
      () => `${table}\n${hookStateHeader(hook.key)}\ntrusted_hash = "sha256:old2"\n`,
      hook
    )
    expect(hookTrusted(text, hook.key, hook.hash)).toBe(true)
    expect(text.split(hookStateHeader(hook.key))).toHaveLength(2)
    expect(text).not.toContain('sha256:old')
  })

  it('finds its tables in a file with CRLF line ends or spaces around a header, keeps their other keys and the file’s line ends', () => {
    const before = [
      'model = "m"',
      `  ${hookStateHeader(hook.key)} `,
      'trusted_hash = "sha256:old"',
      'enabled = true',
      ''
    ].join('\r\n')
    const { text, folder } = trustOnTheMachine(() => before, hook)
    expect(hookTrusted(text, hook.key, hook.hash)).toBe(true)
    expect(folderTrustLevel(text, folder)).toBe('trusted')
    expect(text.split(hookStateHeader(hook.key))).toHaveLength(2)
    expect(text).toContain('enabled = true\r\n')
    expect(text).not.toContain('sha256:old')
    expect(text.replace(/\r\n/g, '')).not.toContain('\n')
  })
})

describe('the side app-server on a machine', () => {
  // CODEX§16
  it('ends the one a dropped ssh line left running there before it starts, so a machine keeps at most one per Koloft', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kcm-side-'))
    const bin = path.join(home, '.koloft', 'codex-cli', 'bin')
    fs.mkdirSync(bin, { recursive: true })
    fs.writeFileSync(
      path.join(bin, 'codex'),
      `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} -e 'setInterval(() => {}, 1000)' "$@"\n`,
      { mode: 0o755 }
    )
    const pidFile = path.join(home, '.koloft', 'cx', 'inst', 'side.pid')
    const start = async (): Promise<number> => {
      const child = spawn('/bin/sh', ['-c', `exec ${machineAppServerCmd('inst')}`], {
        env: { ...envOutsideATab(), HOME: home },
        stdio: 'ignore'
      })
      stops.push(() => void child.kill('SIGKILL'))
      await vi.waitFor(
        () =>
          expect(fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8')).toBe(`${child.pid}\n`),
        { timeout: 10_000 }
      )
      return child.pid!
    }
    const left = await start()
    const next = await start()
    await vi.waitFor(() => expect(() => process.kill(left, 0)).toThrow())
    expect(() => process.kill(next, 0)).not.toThrow()
    fs.rmSync(home, { recursive: true, force: true })
  })

  // ADR-0039 CODEX§16
  it("removes the API key an older Koloft's Codex login left in the machine's shared Codex home as it starts, and leaves the rest of that home", () => {
    const { home, codexHome } = aHomeWhereAnOlderKoloftLeftAKey()
    const bin = path.join(home, '.koloft', 'codex-cli', 'bin')
    fs.mkdirSync(bin, { recursive: true })
    fs.writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    const started = spawnSync('/bin/sh', ['-c', `exec ${machineAppServerCmd('inst')}`], {
      env: { PATH: process.env.PATH, HOME: home }
    })
    expect(started.status).toBe(0)
    expect(fs.readdirSync(codexHome)).toEqual(['config.toml'])
  })
})

function aHomeWhereAnOlderKoloftLeftAKey(): { home: string; codexHome: string } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kcm-left-'))
  stops.push(() => fs.rmSync(home, { recursive: true, force: true }))
  const codexHome = path.join(home, '.koloft', 'codex-home')
  fs.mkdirSync(codexHome, { recursive: true })
  fs.writeFileSync(
    path.join(codexHome, 'auth.json'),
    JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'sk-left-by-an-older-koloft' })
  )
  fs.writeFileSync(path.join(codexHome, 'config.toml'), 'model = "m"\n')
  return { home, codexHome }
}

describe('MachineCodexUpstream: the relay between a Codex TUI on this Mac and its app-server on a machine', () => {
  // ADR-0039 CODEX§16
  it("signs the server in with the Mac account's token once the TUI says initialized, holds the TUI's frames until that login completes, answers a token refresh itself, and runs the TUI's command in the machine's folder", async () => {
    const machine = await machineServer()
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kcm-home-'))
    const toTui: Frame[] = []
    const upstream = new MachineCodexUpstream(
      {
        connect: () =>
          spawn(process.execPath, [FAKE_CODEX, 'app-server', 'proxy', '--sock', machine.sock], {
            stdio: 'pipe',
            env: { ...envOutsideATab(), HOME: home, CODEX_HOME: home }
          }),
        login: {
          params: async () => ({
            type: 'chatgptAuthTokens',
            accessToken: 'mac-token-1',
            chatgptAccountId: 'acct'
          }),
          refreshed: async (stale) => ({
            accessToken: stale === 'mac-token-1' ? 'mac-token-2' : 'wrong',
            chatgptAccountId: 'acct',
            chatgptPlanType: null
          })
        },
        macCwd: '/Users/someone',
        machineCwd: () => '/home/someone/proj',
        stopServer: async () => {},
        maxFrameBytes: 1 << 20,
        report: () => {}
      },
      ({ parse }) => toTui.push(parse()),
      (error) => {
        throw error
      }
    )
    stops.push(() => upstream.stop(), machine.close)
    const methodsGot = (): unknown[] => machine.got.map((f) => f.method ?? f.id)

    upstream.write(JSON.stringify({ id: 1, method: 'initialize', params: {} }))
    await vi.waitFor(() => expect(methodsGot()).toEqual(['initialize']))
    upstream.write(JSON.stringify({ method: 'initialized' }))
    upstream.write(JSON.stringify({ id: 2, method: 'thread/start', params: {} }))
    await vi.waitFor(() =>
      expect(machine.got.at(-1)).toMatchObject({
        method: 'account/login/start',
        params: { type: 'chatgptAuthTokens', accessToken: 'mac-token-1', chatgptAccountId: 'acct' }
      })
    )
    const loginId = machine.got.at(-1)!.id
    machine.send({ id: loginId, result: {} })
    await new Promise((r) => setTimeout(r, 200))
    expect(methodsGot()).toEqual(['initialize', 'initialized', 'account/login/start'])

    machine.send({ method: 'account/login/completed', params: { success: true } })
    await vi.waitFor(() => expect(methodsGot().at(-1)).toBe('thread/start'))
    expect(toTui.map((f) => f.method ?? f.id)).toEqual(['account/login/completed'])

    machine.send({ id: 7, method: 'account/chatgptAuthTokens/refresh', params: {} })
    await vi.waitFor(() =>
      expect(machine.got.at(-1)).toEqual({
        id: 7,
        result: { accessToken: 'mac-token-2', chatgptAccountId: 'acct', chatgptPlanType: null }
      })
    )

    upstream.write(
      JSON.stringify({
        id: 3,
        method: 'command/exec',
        params: { command: ['git', 'branch', '--show-current'], cwd: '/Users/someone' }
      })
    )
    await vi.waitFor(() =>
      expect(machine.got.at(-1)).toMatchObject({
        method: 'command/exec',
        params: { cwd: '/home/someone/proj' }
      })
    )
    expect(toTui.map((f) => f.method ?? f.id)).toEqual(['account/login/completed'])
  })

  // CODEX§1
  it('hands the TUI a reply past 32 MB from the machine whole, as the plugin list a signed-in TUI asks for (24 MB and growing) would be, without dropping the line', async () => {
    const machine = await machineServer()
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kcm-home-'))
    const toTui: Frame[] = []
    const errors: Error[] = []
    let lines = 0
    const upstream = new MachineCodexUpstream(
      {
        connect: () => {
          lines++
          return spawn(
            process.execPath,
            [FAKE_CODEX, 'app-server', 'proxy', '--sock', machine.sock],
            {
              stdio: 'pipe',
              env: { ...envOutsideATab(), HOME: home, CODEX_HOME: home }
            }
          )
        },
        login: { params: async () => undefined, refreshed: async () => ({}) },
        macCwd: '/Users/someone',
        machineCwd: () => '/home/someone/proj',
        stopServer: async () => {},
        maxFrameBytes: DEFAULT_MAX_FRAME,
        report: () => {}
      },
      ({ parse }) => toTui.push(parse()),
      (error) => errors.push(error)
    )
    stops.push(() => upstream.stop(), machine.close)

    upstream.write(JSON.stringify({ id: 1, method: 'initialize', params: {} }))
    await vi.waitFor(() => expect(machine.got.map((f) => f.method)).toEqual(['initialize']))
    machine.send({ id: 1, result: { pad: 'x'.repeat(PLUGIN_LIST_PAST_32_MB) } })
    await vi.waitFor(() => expect(toTui).toHaveLength(1), { timeout: 20_000 })
    expect((toTui[0].result as { pad: string }).pad).toHaveLength(PLUGIN_LIST_PAST_32_MB)
    expect(lines).toBe(1)
    expect(errors).toEqual([])
  }, 30_000)

  // CODEX§16
  it('sends again, over the new line, a prompt the screen typed while the old ssh line was dying, and not one the resumed thread already holds', async () => {
    const machine = await machineServer()
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kcm-home-'))
    let line: ChildProcessWithoutNullStreams | undefined
    const upstream = new MachineCodexUpstream(
      {
        connect: () =>
          (line = spawn(
            process.execPath,
            [FAKE_CODEX, 'app-server', 'proxy', '--sock', machine.sock],
            {
              stdio: 'pipe',
              env: { ...envOutsideATab(), HOME: home, CODEX_HOME: home }
            }
          )),
        login: { params: async () => undefined, refreshed: async () => ({}) },
        macCwd: '/Users/someone',
        machineCwd: () => '/home/someone/proj',
        stopServer: async () => {},
        maxFrameBytes: 1 << 20,
        report: () => {}
      },
      () => {},
      (error) => {
        throw error
      }
    )
    stops.push(
      () => upstream.stop(),
      machine.close,
      () => void line?.kill('SIGKILL')
    )
    const typed = (id: number, method: string, clientUserMessageId: string): string =>
      JSON.stringify({
        id,
        method,
        params: {
          threadId: 'thread-1',
          clientUserMessageId,
          input: [{ type: 'text', text: clientUserMessageId, text_elements: [] }],
          ...(method === 'turn/steer' ? { expectedTurnId: 'turn-1' } : {})
        }
      })
    const lastGot = (): Frame | undefined => machine.got.at(-1)

    upstream.write(JSON.stringify({ id: 1, method: 'initialize', params: {} }))
    await vi.waitFor(() => expect(lastGot()?.method).toBe('initialize'))
    upstream.write(JSON.stringify({ method: 'initialized' }))
    upstream.write(JSON.stringify({ id: 2, method: 'thread/start', params: {} }))
    await vi.waitFor(() => expect(lastGot()?.method).toBe('thread/start'))
    machine.send({ method: 'thread/started', params: { thread: { id: 'thread-1' } } })
    upstream.write(typed(3, 'turn/start', 'reached-the-machine'))
    await vi.waitFor(() => expect(lastGot()?.id).toBe(3))

    process.kill(line!.pid!, 'SIGSTOP')
    upstream.write(typed(4, 'turn/steer', 'typed-into-the-dying-line'))
    await new Promise((r) => setTimeout(r, 200))
    const sentBeforeTheDrop = machine.got.length
    process.kill(line!.pid!, 'SIGKILL')

    await vi.waitFor(() => expect(lastGot()?.method).toBe('initialize'), { timeout: 5000 })
    machine.send({ id: lastGot()!.id, result: {} })
    await vi.waitFor(() => expect(lastGot()?.method).toBe('thread/resume'))
    machine.send({
      id: lastGot()!.id,
      result: {
        thread: {
          id: 'thread-1',
          status: { type: 'active', activeFlags: [] },
          turns: [
            {
              id: 'turn-1',
              status: 'inProgress',
              items: [
                {
                  type: 'userMessage',
                  id: 'item-1',
                  clientId: 'reached-the-machine',
                  content: [{ type: 'text', text: 'reached-the-machine', text_elements: [] }]
                }
              ]
            }
          ]
        }
      }
    })
    upstream.write(JSON.stringify({ id: 5, method: 'thread/loaded/list', params: {} }))
    await vi.waitFor(() => expect(lastGot()?.id).toBe(5))
    expect(machine.got.slice(sentBeforeTheDrop).map((f) => f.method ?? f.id)).toEqual([
      'initialize',
      'initialized',
      'thread/resume',
      'turn/steer',
      'thread/loaded/list'
    ])
    expect(machine.got.at(-2)).toEqual(
      JSON.parse(typed(4, 'turn/steer', 'typed-into-the-dying-line'))
    )
  }, 15_000)
})
