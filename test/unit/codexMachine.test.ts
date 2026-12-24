import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import { envOutsideATab } from './helpers/envOutsideATab'
import { tempFolderGoneAfterTheTest } from './helpers/tempFolder'
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import {
  ENSURE_CODEX_FILE,
  ENSURE_CODEX_SH,
  MachineCodexUpstream,
  codexTabScript,
  stopCodexServerCmd,
  stopCodexServerNobodyKeepsCmd,
  sweepCodexServersCmd,
  type MachineUpstreamOptions,
  type ServerStartedAgain,
  machineAppServerCmd,
  ownerWordsLines,
  replyLanguageFiles,
  trustLines
} from '../../src/agents/codex/main/codexMachine'
import {
  folderTrustLevel,
  hookStateHeader,
  hookTrusted,
  projectHeader
} from '../../src/agents/codex/main/codexConfigTables.mjs'
import {
  CODEX_REPLY_LANGUAGE_ENV,
  CODEX_REPLY_LANGUAGE_SCRIPT,
  CODEX_SENT_WORDS_ENV,
  CODEX_SHELL_WROTE_ENV,
  SHELL_WROTE_SUFFIX
} from '../../src/agents/codex/main/codexHooks'
import { KEEPER_FILE, KEEPER_JS } from '../../src/agents/codex/main/codexKeeper'
import { REMOTE_HOOK_DIR } from '../../src/main/remote/paths'
import { remoteSentWordsFile, seedHandedOverOwnerWords } from '../../src/main/hookFiles'
import {
  THE_STANDING_INSTRUCTIONS_CHANGED,
  type StandingInstructions
} from '../../src/main/standingInstructions'
import { DEFAULT_MAX_FRAME } from '../../src/agents/codex/main/codexTransport'
import { processAlive } from '../e2e/helpers/processAlive'

const KEEPER_REST_MS = 30 * 60_000

const FAKE_CODEX = path.join(__dirname, '..', 'e2e', 'fixtures', 'fake-codex.js')
const PLUGIN_LIST_PAST_32_MB = 33 * 1024 * 1024
const A_WRITE_LANDS_IN_THE_STOPPED_LINE_MS = 200
const TYPED_AFTER_THE_NEW_LINE = { id: 99, method: 'thread/loaded/list', params: {} }
const A_LINE_THAT_ENDS_A_WHILE_AFTER_ITS_SOCKET = `const net = require('net')
const fs = require('fs')
const [sock, lingerMs] = process.argv.slice(1)
const s = net.connect(sock)
process.stdin.on('data', (d) => { if (!s.destroyed) s.write(d) })
s.on('data', (d) => fs.writeSync(1, d))
s.on('error', () => {})
s.on('close', () => {
  fs.closeSync(1)
  setTimeout(() => process.exit(0), Number(lingerMs))
})`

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
      serverKey: 'T',
      keeperRestMs: KEEPER_REST_MS,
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
    const home = tempFolderGoneAfterTheTest('kcm-home-')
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

  it('trusts a folder the person once answered no for, as Koloft trusting it on this Mac does, keeping that table once with its other keys', () => {
    const { text, folder } = trustOnTheMachine(
      (folder) => `${projectHeader(folder)}\ntrust_level = "untrusted"\nkept = 1\n`,
      hook
    )
    expect(folderTrustLevel(text, folder)).toBe('trusted')
    expect(text.split(projectHeader(folder))).toHaveLength(2)
    expect(text).not.toContain('untrusted')
    expect(text).toContain('kept = 1')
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

const OWNERS_RULES = '# Rules\nAlways answer in French.\n'
const OWNERS_CONFIG =
  'developer_instructions = "Answer like a pirate."\nmodel = "owner-model"\n\n[mcp_servers.owner]\ncommand = "owner-mcp"\n'
const FOLDER_AN_OLDER_KOLOFT_TRUSTED = '/srv/trusted-by-an-older-koloft'
const FOLDER_THE_OWNER_ANSWERED_NO = '/srv/owner-said-no'
const AN_OLDER_KOLOFTS_CONFIG = `model = "m"\n\n${projectHeader(FOLDER_AN_OLDER_KOLOFT_TRUSTED)}\ntrust_level = "trusted"\n`
const A_CODEX_WHOSE_TAB_SERVER_STAYS_UP =
  '#!/bin/sh\n[ "$2" = --listen ] || exit 0\nenv > "${3#unix://}.env"\n: > "${3#unix://}"\nexec sleep 30\n'
const A_CODEX_WHOSE_TAB_SERVER_STAYS_UP_AS_AN_APP_SERVER =
  '#!/bin/sh\n[ "$2" = --listen ] || exit 0\n: > "${3#unix://}"\nexec /bin/sh -c "sleep 600; :" codex "$@"\n'
const A_CODEX_WHOSE_TAB_SERVER_LISTENS =
  '#!/bin/sh\n[ "$2" = --listen ] || exit 0\nenv > "${3#unix://}.env"\nexec node -e "require(\'net\').createServer().listen(process.argv[1])" "${3#unix://}"\n'

interface Machine {
  home: string
  owner: string
  koloft: string
  cwd: string
}

function aMachine(): Machine {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kcm-own-'))
  stops.push(() => fs.rmSync(home, { recursive: true, force: true }))
  const bin = path.join(home, '.koloft', 'codex-cli', 'bin')
  fs.mkdirSync(bin, { recursive: true })
  fs.writeFileSync(path.join(bin, 'codex'), A_CODEX_WHOSE_TAB_SERVER_STAYS_UP, { mode: 0o755 })
  const machinePackage = path.join(home, '.koloft', 'm-1')
  fs.mkdirSync(machinePackage, { recursive: true })
  fs.writeFileSync(path.join(machinePackage, ENSURE_CODEX_FILE), 'exit 0\n')
  const cwd = path.join(home, 'proj')
  fs.mkdirSync(cwd)
  return {
    home,
    owner: path.join(home, '.codex'),
    koloft: path.join(home, '.koloft', 'codex-home'),
    cwd
  }
}

function ownerHas(m: Machine, files: Record<string, string>, mode = 0o600): void {
  fs.mkdirSync(m.owner, { recursive: true })
  for (const [name, text] of Object.entries(files))
    fs.writeFileSync(path.join(m.owner, name), text, { mode })
}

function anOlderKoloftLeft(m: Machine, config: string): void {
  fs.mkdirSync(m.koloft, { recursive: true })
  fs.writeFileSync(path.join(m.koloft, 'config.toml'), config)
}

const STARTERS = ['a tab', 'the side app-server'] as const
type Starter = (typeof STARTERS)[number]

function start(
  m: Machine,
  starter: Starter,
  tab = 'T',
  trust: { folders: string[]; hooks: { key: string; hash: string }[] } = { folders: [], hooks: [] },
  {
    serverKey = tab,
    pathBefore = '',
    standing
  }: { serverKey?: string; pathBefore?: string; standing?: StandingInstructions } = {}
): Promise<number | null> {
  const script =
    starter === 'a tab'
      ? codexTabScript({
          tabId: tab,
          serverKey,
          keeperRestMs: KEEPER_REST_MS,
          instance: 'i',
          machineName: 'm-1',
          version: '1.0.0',
          cwd: m.cwd,
          trust: trust.folders,
          env: {},
          config: [],
          hookTrust: trust.hooks,
          standing,
          agentTools: false,
          browserControl: false,
          docsSkill: false,
          loginPath: '/usr/bin'
        })
      : `exec ${machineAppServerCmd('i')}`
  const file = path.join(m.home, `start-${tab}.sh`)
  fs.writeFileSync(file, script)
  const child = spawn('/bin/sh', [file], {
    env: { PATH: `${pathBefore}/usr/bin:/bin`, HOME: m.home },
    stdio: 'ignore'
  })
  return new Promise((resolve) =>
    child.on('exit', (code) => {
      for (const end of ['pid', 'keeper']) {
        const pidFile = path.join(m.home, '.koloft', 'cx', 'i', `${serverKey}.${end}`)
        if (starter !== 'a tab' || !fs.existsSync(pidFile)) continue
        const pid = Number(fs.readFileSync(pidFile, 'utf8'))
        stops.push(() => {
          try {
            process.kill(pid, 'SIGKILL')
          } catch {}
        })
      }
      resolve(code)
    })
  )
}

const read = (...at: string[]): string => fs.readFileSync(path.join(...at), 'utf8')

// CODEX§15 CODEX§16
describe.each(STARTERS)(
  "what Codex on a machine reads from the machine owner's own ~/.codex, as a Codex the owner starts there by hand does, when %s starts it",
  (starter) => {
    it("reads the owner's AGENTS.md and config.toml, and edits the owner makes to them later, and leaves ~/.codex holding only the owner's files", async () => {
      const m = aMachine()
      ownerHas(m, { 'AGENTS.md': OWNERS_RULES, 'config.toml': OWNERS_CONFIG })
      expect(await start(m, starter)).toBe(0)
      expect(read(m.koloft, 'AGENTS.md')).toBe(OWNERS_RULES)
      expect(read(m.koloft, 'config.toml')).toBe(OWNERS_CONFIG)
      ownerHas(m, { 'AGENTS.md': 'edited rules\n', 'config.toml': 'model = "edited"\n' })
      expect(read(m.koloft, 'AGENTS.md')).toBe('edited rules\n')
      expect(read(m.koloft, 'config.toml')).toBe('model = "edited"\n')
      expect(fs.readdirSync(m.owner).sort()).toEqual(['AGENTS.md', 'config.toml'])
    })

    it("on a machine an older Koloft left its own config.toml on, keeps the folders that Koloft trusted as trusted, once after two starts, keeps the owner's settings and answers as they were, and keeps the old file aside", async () => {
      const m = aMachine()
      const ownersOwn = `${OWNERS_CONFIG}\n${projectHeader(FOLDER_THE_OWNER_ANSWERED_NO)}\ntrust_level = "untrusted"\n`
      ownerHas(m, { 'config.toml': ownersOwn })
      anOlderKoloftLeft(m, AN_OLDER_KOLOFTS_CONFIG)
      expect(await start(m, starter)).toBe(0)
      expect(await start(m, starter)).toBe(0)
      const text = read(m.koloft, 'config.toml')
      expect(text.startsWith(ownersOwn)).toBe(true)
      expect(folderTrustLevel(text, FOLDER_AN_OLDER_KOLOFT_TRUSTED)).toBe('trusted')
      expect(text.split(projectHeader(FOLDER_AN_OLDER_KOLOFT_TRUSTED))).toHaveLength(2)
      expect(folderTrustLevel(text, FOLDER_THE_OWNER_ANSWERED_NO)).toBe('untrusted')
      expect(read(m.owner, 'config.toml')).toBe(text)
      expect(read(m.koloft, 'config.toml.before-shared')).toBe(AN_OLDER_KOLOFTS_CONFIG)
    })

    it('keeps the folders an older Koloft trusted as trusted when the owner’s config.toml is empty', async () => {
      const m = aMachine()
      ownerHas(m, { 'config.toml': '' })
      anOlderKoloftLeft(m, AN_OLDER_KOLOFTS_CONFIG)
      expect(await start(m, starter)).toBe(0)
      const text = read(m.koloft, 'config.toml')
      expect(folderTrustLevel(text, FOLDER_AN_OLDER_KOLOFT_TRUSTED)).toBe('trusted')
      expect(read(m.owner, 'config.toml')).toBe(text)
    })

    it("on a machine with no ~/.codex, keeps Koloft's own config.toml as it was and makes no ~/.codex", async () => {
      const m = aMachine()
      anOlderKoloftLeft(m, AN_OLDER_KOLOFTS_CONFIG)
      expect(await start(m, starter)).toBe(0)
      expect(read(m.koloft, 'config.toml')).toBe(AN_OLDER_KOLOFTS_CONFIG)
      expect(fs.existsSync(path.join(m.koloft, 'config.toml.before-shared'))).toBe(false)
      expect(fs.existsSync(m.owner)).toBe(false)
    })

    it("when the owner's config.toml is read-only, keeps Koloft's own config.toml as it was and leaves the owner's file alone", async () => {
      const m = aMachine()
      ownerHas(m, { 'config.toml': OWNERS_CONFIG }, 0o400)
      anOlderKoloftLeft(m, AN_OLDER_KOLOFTS_CONFIG)
      expect(await start(m, starter)).toBe(0)
      expect(read(m.koloft, 'config.toml')).toBe(AN_OLDER_KOLOFTS_CONFIG)
      expect(read(m.owner, 'config.toml')).toBe(OWNERS_CONFIG)
    })

    it("when the owner's ~/.codex folder is read-only, keeps Koloft's own config.toml as it was", async () => {
      const m = aMachine()
      ownerHas(m, { 'config.toml': OWNERS_CONFIG })
      anOlderKoloftLeft(m, AN_OLDER_KOLOFTS_CONFIG)
      fs.chmodSync(m.owner, 0o500)
      try {
        expect(await start(m, starter)).toBe(0)
      } finally {
        fs.chmodSync(m.owner, 0o700)
      }
      expect(read(m.koloft, 'config.toml')).toBe(AN_OLDER_KOLOFTS_CONFIG)
      expect(read(m.owner, 'config.toml')).toBe(OWNERS_CONFIG)
    })

    it('after the owner deletes their ~/.codex files, the next start leaves nothing in Koloft’s Codex home pointing at them', async () => {
      const m = aMachine()
      ownerHas(m, { 'AGENTS.md': OWNERS_RULES, 'config.toml': OWNERS_CONFIG })
      expect(await start(m, starter)).toBe(0)
      fs.rmSync(m.owner, { recursive: true })
      expect(await start(m, starter)).toBe(0)
      const pointingAtNothing = fs
        .readdirSync(m.koloft)
        .filter((name) => !fs.existsSync(path.join(m.koloft, name)))
      expect(pointingAtNothing).toEqual([])
      expect(fs.existsSync(m.owner)).toBe(false)
    })
  }
)

// CODEX§11 CODEX§16 CODEX§27
describe('the trust a Codex tab on a machine writes, when the machine owner has their own ~/.codex/config.toml', () => {
  const hook = { key: 'hooks.json:"stop"\\0', hash: 'sha256:new' }

  it("lands in the owner's config.toml, once each after two starts, which stays private to the owner and stays what the tab's Codex reads", async () => {
    const m = aMachine()
    ownerHas(m, { 'config.toml': OWNERS_CONFIG })
    const trust = { folders: [m.cwd], hooks: [hook] }
    expect(await start(m, 'a tab', 'T', trust)).toBe(0)
    expect(await start(m, 'a tab', 'T', trust)).toBe(0)
    const text = read(m.owner, 'config.toml')
    const folder = fs.realpathSync(m.cwd)
    expect(text.startsWith(OWNERS_CONFIG)).toBe(true)
    expect(folderTrustLevel(text, folder)).toBe('trusted')
    expect(hookTrusted(text, hook.key, hook.hash)).toBe(true)
    expect(text.split(projectHeader(folder))).toHaveLength(2)
    expect(text.split(hookStateHeader(hook.key))).toHaveLength(2)
    expect(fs.statSync(path.join(m.owner, 'config.toml')).mode & 0o777).toBe(0o600)
    expect(read(m.koloft, 'config.toml')).toBe(text)
  })

  it("lands in Koloft's own config.toml when the owner's is read-only, and leaves the owner's file alone", async () => {
    const m = aMachine()
    ownerHas(m, { 'config.toml': OWNERS_CONFIG }, 0o400)
    expect(await start(m, 'a tab', 'T', { folders: [m.cwd], hooks: [hook] })).toBe(0)
    const text = read(m.koloft, 'config.toml')
    expect(folderTrustLevel(text, fs.realpathSync(m.cwd))).toBe('trusted')
    expect(hookTrusted(text, hook.key, hook.hash)).toBe(true)
    expect(read(m.owner, 'config.toml')).toBe(OWNERS_CONFIG)
  })

  it("lands in Koloft's own config.toml again once the owner deleted their ~/.codex, and makes no ~/.codex", async () => {
    const m = aMachine()
    ownerHas(m, { 'config.toml': OWNERS_CONFIG })
    expect(await start(m, 'a tab')).toBe(0)
    fs.rmSync(m.owner, { recursive: true })
    expect(await start(m, 'a tab', 'T', { folders: [m.cwd], hooks: [hook] })).toBe(0)
    const text = read(m.koloft, 'config.toml')
    expect(folderTrustLevel(text, fs.realpathSync(m.cwd))).toBe('trusted')
    expect(hookTrusted(text, hook.key, hook.hash)).toBe(true)
    expect(fs.existsSync(m.owner)).toBe(false)
  })

  it("leaves, when two tabs start at once on a machine an older Koloft left its config.toml on, the owner's config.toml holding that Koloft's trusted folder once, what both tabs read, and the old file kept aside", async () => {
    const machines = Array.from({ length: 5 }, () => {
      const m = aMachine()
      ownerHas(m, { 'config.toml': OWNERS_CONFIG })
      anOlderKoloftLeft(m, AN_OLDER_KOLOFTS_CONFIG)
      return m
    })
    const codes = await Promise.all(
      machines.flatMap((m) => [start(m, 'a tab', 'T1'), start(m, 'a tab', 'T2')])
    )
    expect(codes.every((c) => c === 0)).toBe(true)
    for (const m of machines) {
      const text = read(m.owner, 'config.toml')
      expect(text.startsWith(OWNERS_CONFIG)).toBe(true)
      expect(text.split(projectHeader(FOLDER_AN_OLDER_KOLOFT_TRUSTED))).toHaveLength(2)
      expect(read(m.koloft, 'config.toml')).toBe(text)
      expect(
        fs
          .readdirSync(m.koloft)
          .filter((n) => n.startsWith('config.toml'))
          .sort()
      ).toEqual(['config.toml', 'config.toml.before-shared'])
      expect(read(m.koloft, 'config.toml.before-shared')).toBe(AN_OLDER_KOLOFTS_CONFIG)
    }
  })
})

// ADR-0039 CODEX§47
describe('the Codex server a tab starts on a machine, which runs on there without Koloft', () => {
  const NODE_DIR = `${path.dirname(process.execPath)}:`
  const A_SIGNAL_HAS_ENDED_ITS_PROCESS_MS = 1000
  const A_SETSID_THAT_SAYS_IT_RAN = '#!/bin/sh\necho "$*" >> "$HOME/setsid-ran"\nexec "$@"\n'

  const withTheKeeper = (m: Machine): void =>
    fs.writeFileSync(path.join(m.home, '.koloft', 'm-1', KEEPER_FILE), KEEPER_JS)

  const keeperOf = (m: Machine, key: string): number => {
    const file = path.join(m.home, '.koloft', 'cx', 'i', `${key}.keeper`)
    return fs.existsSync(file) ? Number(fs.readFileSync(file, 'utf8')) : 0
  }

  it('starts its keeper beside the server on a machine with no setsid, as a Mac has none', async () => {
    const m = aMachine()
    withTheKeeper(m)
    expect(await start(m, 'a tab', 'T', undefined, { pathBefore: NODE_DIR })).toBe(0)
    expect(keeperOf(m, 'T')).toBeGreaterThan(0)
  })

  // PLATFORM§102
  it('starts a keeper that a hangup, as the login that started it ends, does not end, on a machine with no setsid', async () => {
    const m = aMachine()
    withTheKeeper(m)
    expect(await start(m, 'a tab', 'T', undefined, { pathBefore: NODE_DIR })).toBe(0)
    const keeper = keeperOf(m, 'T')
    expect(processAlive(keeper)).toBe(true)
    process.kill(keeper, 'SIGHUP')
    await new Promise((resolve) => setTimeout(resolve, A_SIGNAL_HAS_ENDED_ITS_PROCESS_MS))
    expect(processAlive(keeper)).toBe(true)
  })

  it('starts its keeper beside the server through setsid where the machine has it', async () => {
    const m = aMachine()
    withTheKeeper(m)
    const bin = path.join(m.home, 'with-setsid')
    fs.mkdirSync(bin)
    fs.writeFileSync(path.join(bin, 'setsid'), A_SETSID_THAT_SAYS_IT_RAN, { mode: 0o755 })
    expect(await start(m, 'a tab', 'T', undefined, { pathBefore: `${bin}:${NODE_DIR}` })).toBe(0)
    expect(keeperOf(m, 'T')).toBeGreaterThan(0)
    expect(read(m.home, 'setsid-ran')).toContain(KEEPER_FILE)
  })

  // ADR-0039
  it.each([
    ['no keeper runs beside it', false, false],
    ['its keeper runs beside it', true, true]
  ])(
    'is stopped by a quit that keeps sessions when %s, and left running otherwise',
    async (_, keeperRuns, leftRunning) => {
      const m = aMachine()
      fs.writeFileSync(
        path.join(m.home, '.koloft', 'codex-cli', 'bin', 'codex'),
        A_CODEX_WHOSE_TAB_SERVER_STAYS_UP_AS_AN_APP_SERVER,
        { mode: 0o755 }
      )
      if (keeperRuns) withTheKeeper(m)
      expect(await start(m, 'a tab', 'T', undefined, { pathBefore: NODE_DIR })).toBe(0)
      const servers = path.join(m.home, '.koloft', 'cx', 'i')
      const server = Number(read(servers, 'T.pid'))
      expect(processAlive(server)).toBe(true)
      expect(keeperOf(m, 'T') > 0).toBe(keeperRuns)

      const quit = spawnSync('/bin/sh', ['-c', stopCodexServerNobodyKeepsCmd('i', 'T')], {
        env: { PATH: `${NODE_DIR}/usr/bin:/bin`, HOME: m.home },
        encoding: 'utf8'
      })
      expect(quit.status).toBe(0)
      expect(processAlive(server)).toBe(leftRunning)
      expect(fs.existsSync(path.join(servers, 'T.pid'))).toBe(leftRunning)
    }
  )

  // ADR-0039
  it.each([
    ['', false],
    [', and the first look of a next Koloft at that machine comes in between', true]
  ])(
    'is never started when Koloft stops it while the tab’s script is still on its way to starting it%s',
    async (_, aNextKoloftLooks) => {
      const m = aMachine()
      withTheKeeper(m)
      fs.writeFileSync(
        path.join(m.home, '.koloft', 'codex-cli', 'bin', 'codex'),
        A_CODEX_WHOSE_TAB_SERVER_STAYS_UP_AS_AN_APP_SERVER,
        { mode: 0o755 }
      )
      fs.writeFileSync(
        path.join(m.home, '.koloft', 'm-1', ENSURE_CODEX_FILE),
        ': > "$HOME/script-waits"\nwhile [ ! -e "$HOME/script-goes-on" ]; do sleep 0.05; done\nexit 0\n'
      )
      const starting = start(m, 'a tab', 'T', undefined, { pathBefore: NODE_DIR })
      await expect
        .poll(() => fs.existsSync(path.join(m.home, 'script-waits')), { timeout: 10_000 })
        .toBe(true)
      for (const cmd of [
        stopCodexServerCmd('i', 'T'),
        ...(aNextKoloftLooks ? [sweepCodexServersCmd('i')] : [])
      ])
        spawnSync('/bin/sh', ['-c', cmd], {
          env: { PATH: `${NODE_DIR}/usr/bin:/bin`, HOME: m.home }
        })
      fs.writeFileSync(path.join(m.home, 'script-goes-on'), '')

      expect(await starting).not.toBe(0)
      const itsFiles = fs
        .readdirSync(path.join(m.home, '.koloft', 'cx', 'i'))
        .filter((name) => name.startsWith('T.'))
      expect(itsFiles).toEqual([])
    }
  )

  // ADR-0039
  it('run again while its server still listens, as a rejoin that failed runs it, leaves that server as it was and ends at once, before it would see to Codex being installed there', async () => {
    const m = aMachine()
    withTheKeeper(m)
    fs.writeFileSync(
      path.join(m.home, '.koloft', 'codex-cli', 'bin', 'codex'),
      A_CODEX_WHOSE_TAB_SERVER_LISTENS,
      { mode: 0o755 }
    )
    const ensureCodex = path.join(m.home, '.koloft', 'm-1', ENSURE_CODEX_FILE)
    fs.writeFileSync(ensureCodex, 'echo seen >> "$HOME/codex-seen-to"\nexit 0\n')
    expect(await start(m, 'a tab', 'T', undefined, { pathBefore: NODE_DIR })).toBe(0)
    const servers = path.join(m.home, '.koloft', 'cx', 'i')
    const server = Number(read(servers, 'T.pid'))
    const itsFiles = fs.readdirSync(servers).sort()
    expect(read(m.home, 'codex-seen-to')).toBe('seen\n')

    fs.writeFileSync(ensureCodex, 'echo seen >> "$HOME/codex-seen-to"\nexit 7\n')
    expect(await start(m, 'a tab', 'T', undefined, { pathBefore: NODE_DIR })).toBe(0)
    expect(read(m.home, 'codex-seen-to')).toBe('seen\n')
    expect(Number(read(servers, 'T.pid'))).toBe(server)
    expect(() => process.kill(server, 0)).not.toThrow()
    expect(fs.readdirSync(servers).sort()).toEqual(itsFiles)
  })

  it('has the server write what its shell wrote into the file named by the server key, the one Koloft watches, when a tab starts a server under an earlier tab’s key', async () => {
    const m = aMachine()
    expect(await start(m, 'a tab', 'pty-new', undefined, { serverKey: 'pty-earlier' })).toBe(0)
    const env = read(m.home, '.koloft', 'cx', 'i', 'pty-earlier.sock.env')
    const wrote = env
      .split('\n')
      .find((line) => line.startsWith(`${CODEX_SHELL_WROTE_ENV}=`))
      ?.slice(CODEX_SHELL_WROTE_ENV.length + 1)
    expect(wrote).toBe(
      `${REMOTE_HOOK_DIR.replace('$HOME', m.home)}/pty-earlier${SHELL_WROTE_SUFFIX}`
    )
  })

  // ADR-0063
  describe('when a tab of a later Koloft joins it to go on with a conversation there', () => {
    const SERVER = 'pty-first'
    const C = '3f1c2b9e-0d4a-4c1e-9a7b-5e6f7a8b9c0d'
    const BEGUN_THERE_LATER = '7a2d4e6f-1b3c-4d5e-8f9a-0b1c2d3e4f5a'
    const OLD = 'Written by the owner\nAnswer in English.'
    const NEWER = 'Written by the owner\nAnswer in "French".'
    const NEWEST = "Written by the owner\n用 `$HOME` 和 \\ 也行，it's fine."

    function aMachineWhoseServerListens(): {
      server(): number
      opens(tab: string, text: string, resumes?: string): Promise<void>
      told(conversation: string): string[]
    } {
      const m = aMachine()
      withTheKeeper(m)
      const files = {
        'codex-cli/bin/codex': A_CODEX_WHOSE_TAB_SERVER_LISTENS,
        ...Object.fromEntries(
          Object.entries(replyLanguageFiles(CODEX_REPLY_LANGUAGE_SCRIPT)).map(([name, text]) => [
            `m-1/${name}`,
            text
          ])
        )
      }
      for (const [name, text] of Object.entries(files))
        fs.writeFileSync(path.join(m.home, '.koloft', name), text, { mode: 0o755 })
      const servers = path.join(m.home, '.koloft', 'cx', 'i')
      const envOfItsHooks = (): Record<string, string> =>
        Object.fromEntries(
          read(servers, `${SERVER}.sock.env`)
            .split('\n')
            .filter((line) => line.startsWith('KOLOFT_'))
            .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)])
        )
      const nextTurn = (conversation: string): string => {
        const env = envOfItsHooks()
        const ran = spawnSync('/bin/sh', [env[CODEX_REPLY_LANGUAGE_ENV], 'prompt'], {
          input: JSON.stringify({
            session_id: conversation,
            transcript_path: path.join(m.home, 'no-rollout.jsonl'),
            hook_event_name: 'UserPromptSubmit',
            prompt: 'go on'
          }),
          encoding: 'utf8',
          env: { ...envOutsideATab(), HOME: m.home, ...env }
        })
        expect([ran.status, ran.stderr]).toEqual([0, ''])
        return JSON.parse(ran.stdout).hookSpecificOutput.additionalContext as string
      }
      return {
        server: () => Number(read(servers, `${SERVER}.pid`)),
        opens: async (tab, text, resumes) => {
          const standing = { text, resumes }
          const opts = { serverKey: SERVER, pathBefore: NODE_DIR, standing }
          expect(await start(m, 'a tab', tab, undefined, opts)).toBe(0)
        },
        told: (conversation) =>
          [1, 2, 3]
            .map(() => nextTurn(conversation).split(THE_STANDING_INSTRUCTIONS_CHANGED)[1] ?? '')
            .map((text) => text.trim())
      }
    }

    it('the conversation is told the instructions that stand now at its next turn, whole and once, and nothing when they are the ones it has; one begun on that server afterwards is told them too, as the server still has the ones it was started with', async () => {
      const { server, opens, told } = aMachineWhoseServerListens()
      await opens(SERVER, OLD)
      const started = server()
      expect(told(C)).toEqual(['', '', ''])

      await opens('pty-second', OLD, C)
      expect(told(C)).toEqual(['', '', ''])

      await opens('pty-third', NEWEST, C)
      expect(told(C)).toEqual([NEWEST, '', ''])
      expect(told(BEGUN_THERE_LATER)).toEqual([NEWEST, '', ''])
      expect(server()).toBe(started)
      expect(processAlive(started)).toBe(true)
    })

    it('and that server is one a second tab started under the same name after the first one died, the conversation is told what the third tab brings, and a new one there is told nothing when that is what the second tab started it with', async () => {
      const { server, opens, told } = aMachineWhoseServerListens()
      await opens(SERVER, OLD)
      expect(told(C)).toEqual(['', '', ''])
      const died = server()
      process.kill(died, 'SIGKILL')
      await vi.waitFor(() => expect(processAlive(died)).toBe(false))

      await opens('pty-second', NEWER, C)
      const started = server()
      expect(started).not.toBe(died)
      expect(told(C)).toEqual([NEWER, '', ''])

      await opens('pty-third', NEWER, C)
      expect(told(BEGUN_THERE_LATER)).toEqual(['', '', ''])
      await opens('pty-fourth', NEWEST, C)
      expect(told(C)).toEqual([NEWEST, '', ''])
      expect(server()).toBe(started)
    })
  })
})

describe('seeing to Codex on a machine', () => {
  // CODEX§16
  it('on a machine that already has that very Codex, still installs the node its keeper needs when the machine has none that runs it', () => {
    const home = tempFolderGoneAfterTheTest('kcm-ensure-')
    const bin = path.join(home, '.local', 'bin')
    const codexBin = path.join(home, '.koloft', 'codex-cli', 'bin')
    fs.mkdirSync(bin, { recursive: true })
    fs.mkdirSync(codexBin, { recursive: true })
    fs.writeFileSync(path.join(codexBin, 'codex'), '#!/bin/sh\necho "codex-cli 9.9.9"\n', {
      mode: 0o755
    })
    fs.writeFileSync(path.join(bin, 'node'), '#!/bin/sh\necho v18.20.0\n', { mode: 0o755 })
    fs.writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    fs.writeFileSync(
      path.join(bin, 'curl'),
      '#!/bin/sh\nprintf "%s\\n" "$*" >> "$HOME/curl-asked"\nexit 22\n',
      { mode: 0o755 }
    )

    const ran = spawnSync('/bin/sh', ['-c', ENSURE_CODEX_SH, 'sh', '9.9.9'], {
      env: { ...envOutsideATab(), HOME: home, PATH: '/usr/bin:/bin' },
      encoding: 'utf8'
    })

    expect(ran.status).toBe(0)
    expect(ran.stdout).toContain('installing node')
    expect(read(home, 'curl-asked')).toMatch(/https:\/\/nodejs\.org\/dist\//)
  })
})

describe('MachineCodexUpstream: the relay between a Codex TUI on this Mac and its app-server on a machine', () => {
  // ADR-0039 CODEX§16
  it("signs the server in with the Mac account's token once the TUI says initialized, holds the TUI's frames until that login completes, answers a token refresh itself, and runs the TUI's command in the machine's folder", async () => {
    const machine = await machineServer()
    const home = tempFolderGoneAfterTheTest('kcm-home-')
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
        threadOnScreen: () => undefined,
        newThreadsRunWith: {},
        rejoined: () => {},
        stopServer: async () => {},
        startServerAgain: async () => 'failed',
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
    const home = tempFolderGoneAfterTheTest('kcm-home-')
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
        threadOnScreen: () => undefined,
        newThreadsRunWith: {},
        rejoined: () => {},
        stopServer: async () => {},
        startServerAgain: async () => 'failed',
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

  async function typeWhileTheLineDies(
    reached: string[],
    typed: string[],
    more: Partial<MachineUpstreamOptions> = {}
  ): Promise<{
    answerResumeThenType(reply: Frame): void
    afterTheDrop(): Frame[]
    prompt(clientId: string): Frame
    machineSends(frame: Frame): void
  }> {
    const machine = await machineServer()
    const home = tempFolderGoneAfterTheTest('kcm-home-')
    let line: ChildProcessWithoutNullStreams | undefined
    const upstream = new MachineCodexUpstream(
      {
        connect: () =>
          (line = spawn(
            process.execPath,
            [FAKE_CODEX, 'app-server', 'proxy', '--sock', machine.sock],
            { stdio: 'pipe', env: { ...envOutsideATab(), HOME: home, CODEX_HOME: home } }
          )),
        login: { params: async () => undefined, refreshed: async () => ({}) },
        macCwd: '/Users/someone',
        machineCwd: () => '/home/someone/proj',
        threadOnScreen: () => undefined,
        newThreadsRunWith: {},
        rejoined: () => {},
        stopServer: async () => {},
        startServerAgain: async () => 'failed',
        maxFrameBytes: 1 << 20,
        report: () => {},
        ...more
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
    const prompts = new Map<string, Frame>()
    const write = (clientId: string): void => {
      const frame = {
        id: prompts.size + 2,
        method: prompts.size ? 'turn/steer' : 'turn/start',
        params: { threadId: 'thread-1', clientUserMessageId: clientId, input: [] }
      }
      prompts.set(clientId, frame)
      upstream.write(JSON.stringify(frame))
    }
    const lastGot = (): Frame | undefined => machine.got.at(-1)

    upstream.write(JSON.stringify({ id: 1, method: 'initialize', params: {} }))
    await vi.waitFor(() => expect(lastGot()?.method).toBe('initialize'))
    upstream.write(JSON.stringify({ method: 'initialized' }))
    machine.send({ method: 'thread/started', params: { thread: { id: 'thread-1' } } })
    machine.send({
      method: 'thread/started',
      params: { thread: { id: 'title-thread', ephemeral: true } }
    })
    reached.forEach(write)
    await vi.waitFor(() => expect(machine.got).toHaveLength(2 + reached.length))

    process.kill(line!.pid!, 'SIGSTOP')
    typed.forEach(write)
    await new Promise((r) => setTimeout(r, A_WRITE_LANDS_IN_THE_STOPPED_LINE_MS))
    const sentBeforeTheDrop = machine.got.length
    process.kill(line!.pid!, 'SIGKILL')

    await vi.waitFor(() => expect(lastGot()?.method).toBe('initialize'), { timeout: 5000 })
    machine.send({ id: lastGot()!.id, result: {} })
    await vi.waitFor(() => expect(lastGot()?.method).toBe('thread/resume'))
    const resumeId = lastGot()!.id
    return {
      answerResumeThenType: (reply) => {
        machine.send({ id: resumeId, ...reply })
        upstream.write(JSON.stringify(TYPED_AFTER_THE_NEW_LINE))
      },
      afterTheDrop: () => machine.got.slice(sentBeforeTheDrop),
      prompt: (clientId) => prompts.get(clientId)!,
      machineSends: (frame) => machine.send(frame)
    }
  }

  const rejoinedThen = (...frames: Frame[]): unknown[] => [
    expect.objectContaining({ method: 'initialize' }),
    { method: 'initialized' },
    expect.objectContaining({
      method: 'thread/resume',
      params: expect.objectContaining({ threadId: 'thread-1' })
    }),
    ...frames,
    TYPED_AFTER_THE_NEW_LINE
  ]

  // CODEX§16
  it("sends again, over the new line and before what the screen typed after it, a prompt typed while the old ssh line was dying, and not one the resumed thread already holds; the thread resumed is the person's, not the TUI's title thread", async () => {
    const drop = await typeWhileTheLineDies(['reached-the-machine'], ['typed-into-the-dying-line'])
    drop.answerResumeThenType({
      result: { thread: { turns: [{ items: [{ clientId: 'reached-the-machine' }] }] } }
    })
    await vi.waitFor(() => expect(drop.afterTheDrop()).toHaveLength(5))
    expect(drop.afterTheDrop()).toEqual(rejoinedThen(drop.prompt('typed-into-the-dying-line')))
  }, 15_000)

  // CODEX§16
  it('sends again a prompt typed into a dying line on a thread with no turn yet, whose resume the machine refuses for having no rollout, and resumes the thread once that turn starts, so its frames reach the screen', async () => {
    const drop = await typeWhileTheLineDies([], ['first-prompt'])
    drop.answerResumeThenType({
      error: { code: -32600, message: 'no rollout found for thread id thread-1' }
    })
    await vi.waitFor(() => expect(drop.afterTheDrop()).toHaveLength(5))
    expect(drop.afterTheDrop()).toEqual(rejoinedThen(drop.prompt('first-prompt')))
    drop.machineSends({ id: drop.prompt('first-prompt').id, result: { turn: {} } })
    await vi.waitFor(() => expect(drop.afterTheDrop()).toHaveLength(6))
    expect(drop.afterTheDrop()[5]).toMatchObject({
      method: 'thread/resume',
      params: { threadId: 'thread-1' }
    })
  }, 15_000)

  // CODEX§16
  it('does not send again a prompt the machine answered, though the resumed thread does not hold it', async () => {
    const drop = await typeWhileTheLineDies(['answered-before-the-drop'], [])
    drop.machineSends({ id: drop.prompt('answered-before-the-drop').id, result: { turn: {} } })
    drop.answerResumeThenType({ result: { thread: { turns: [] } } })
    await vi.waitFor(() => expect(drop.afterTheDrop()).toHaveLength(4))
    expect(drop.afterTheDrop()).toEqual(rejoinedThen())
  }, 15_000)

  // CODEX§16
  it('does not send a prompt again when the resume fails for any other reason, as the machine may already hold it', async () => {
    const drop = await typeWhileTheLineDies([], ['maybe-arrived'])
    drop.answerResumeThenType({ error: { code: -32603, message: 'internal error' } })
    await vi.waitFor(() => expect(drop.afterTheDrop()).toHaveLength(4))
    expect(drop.afterTheDrop()).toEqual(rejoinedThen())
  }, 15_000)

  // CODEX§21
  it('resumes the conversation on screen, not the one the machine started last, and only then says the line is back, so what else runs there is looked for after it', async () => {
    let askedBeforeItSaidSo: Frame[] | undefined
    const drop = await typeWhileTheLineDies([], [], {
      threadOnScreen: () => 'gone-back-to',
      rejoined: () => (askedBeforeItSaidSo = drop.afterTheDrop())
    })
    expect(drop.afterTheDrop().at(-1)).toMatchObject({
      method: 'thread/resume',
      params: { threadId: 'gone-back-to' }
    })
    expect(askedBeforeItSaidSo).toBeUndefined()
    drop.answerResumeThenType({ result: { thread: { turns: [] } } })
    await vi.waitFor(() => expect(askedBeforeItSaidSo).toBeDefined())
  }, 15_000)

  // CODEX§16 CODEX§17 CODEX§20
  it("asks, when it resumes the person's chat by itself after the line dropped, for the skills' descriptions and the model's question tool, as a new app-server gives the chat only the features that request carries", async () => {
    const drop = await typeWhileTheLineDies([], [])
    expect(drop.afterTheDrop().at(-1)).toMatchObject({
      method: 'thread/resume',
      params: {
        threadId: 'thread-1',
        config: {
          features: { omit_skill_descriptions: false, default_mode_request_user_input: true }
        }
      }
    })
  }, 15_000)

  interface ListeningServer {
    got: Frame[]
    dropsItsClients(): void
    gone(): void
  }

  async function listenAt(
    sock: string,
    { goneAtTheFirstWord = false }: { goneAtTheFirstWord?: boolean } = {}
  ): Promise<ListeningServer> {
    const got: Frame[] = []
    const server = http.createServer()
    const wss = new WebSocketServer({ server })
    const dropsItsClients = (): void => {
      for (const client of wss.clients) client.terminate()
    }
    const gone = (): void => {
      dropsItsClients()
      wss.close()
      server.close()
      fs.rmSync(sock, { force: true })
    }
    wss.on('connection', (ws) =>
      ws.on('message', (data) => {
        const frame = JSON.parse(String(data)) as Frame
        got.push(frame)
        if (goneAtTheFirstWord) return gone()
        if (frame.id !== undefined && frame.method)
          ws.send(JSON.stringify({ id: frame.id, result: {} }))
      })
    )
    await new Promise<void>((resolve) => server.listen(sock, resolve))
    stops.push(gone)
    return { got, dropsItsClients, gone }
  }

  const aFakeCodexProxyTo =
    (home: string) =>
    (sock: string): ChildProcessWithoutNullStreams =>
      spawn(process.execPath, [FAKE_CODEX, 'app-server', 'proxy', '--sock', sock], {
        stdio: 'pipe',
        env: { ...envOutsideATab(), HOME: home, CODEX_HOME: home }
      })

  interface ARelay {
    startedAgain: () => number
    lines: () => ChildProcessWithoutNullStreams[]
    errors: Error[]
    sock: string
    first: ListeningServer
    write(frame: Frame): void
  }

  async function aRelayToAServerOnTheMachine({
    startServerAgain = async () => 'failed',
    screenJoined = false,
    line,
    newThreadsRunWith = {}
  }: {
    startServerAgain?: (sock: string) => Promise<ServerStartedAgain>
    screenJoined?: boolean
    line?: (sock: string) => ChildProcessWithoutNullStreams
    newThreadsRunWith?: MachineUpstreamOptions['newThreadsRunWith']
  } = {}): Promise<ARelay> {
    const sock = path.join(tempFolderGoneAfterTheTest('kcm-again-'), 's.sock')
    const opensALine = line ?? aFakeCodexProxyTo(tempFolderGoneAfterTheTest('kcm-home-'))
    const first = await listenAt(sock)
    const errors: Error[] = []
    const lines: ChildProcessWithoutNullStreams[] = []
    let startedAgain = 0
    const upstream = new MachineCodexUpstream(
      {
        connect: () => {
          const opened = opensALine(sock)
          lines.push(opened)
          stops.push(() => void opened.kill('SIGKILL'))
          return opened
        },
        login: { params: async () => undefined, refreshed: async () => ({}) },
        macCwd: '/Users/someone',
        machineCwd: () => '/home/someone/proj',
        threadOnScreen: () => undefined,
        newThreadsRunWith,
        rejoined: () => {},
        stopServer: async () => {},
        startServerAgain: () => {
          startedAgain++
          return startServerAgain(sock)
        },
        maxFrameBytes: 1 << 20,
        report: () => {}
      },
      () => {},
      (error) => errors.push(error)
    )
    stops.push(() => upstream.stop())
    const handshake = screenJoined ? ['initialize', 'initialized'] : ['initialize']
    upstream.write(JSON.stringify({ id: 1, method: 'initialize', params: {} }))
    if (screenJoined) upstream.write(JSON.stringify({ method: 'initialized' }))
    await vi.waitFor(() => expect(first.got.map((f) => f.method)).toEqual(handshake))
    return {
      startedAgain: () => startedAgain,
      lines: () => lines,
      errors,
      sock,
      first,
      write: (frame) => upstream.write(JSON.stringify(frame))
    }
  }

  async function aTabWhoseServerTheKeeperStopped(
    startServerAgain: (sock: string) => Promise<ServerStartedAgain>,
    screenJoined = false
  ): Promise<ARelay> {
    const tab = await aRelayToAServerOnTheMachine({ startServerAgain, screenJoined })
    tab.first.gone()
    return tab
  }

  const NAMES_NO_PERMISSION = { approvalPolicy: null, sandbox: null, permissions: null }
  const TITLE_THREAD = { ...NAMES_NO_PERMISSION, ephemeral: true }

  // ADR-0065 CODEX§11
  it.each([
    [
      'gives the approval and the sandbox a new tab there gets to every new conversation whose thread/start names neither, the second /new of a resumed tab too',
      [
        ['thread/start', NAMES_NO_PERMISSION],
        ['thread/start', NAMES_NO_PERMISSION]
      ],
      [
        { approvalPolicy: 'on-request', sandbox: 'read-only', permissions: null },
        { approvalPolicy: 'on-request', sandbox: 'read-only', permissions: null }
      ]
    ],
    [
      'leaves a new conversation the permission the person picked with /permissions, and adds no sandbox beside it, as Codex refuses the two together',
      [
        [
          'thread/start',
          { approvalPolicy: 'never', sandbox: null, permissions: ':danger-full-access' }
        ]
      ],
      [{ approvalPolicy: 'never', sandbox: null, permissions: ':danger-full-access' }]
    ],
    [
      'leaves a new conversation the approval and the sandbox Codex’s screen names, as an older Codex always does',
      [['thread/start', { approvalPolicy: 'never', sandbox: 'danger-full-access' }]],
      [{ approvalPolicy: 'never', sandbox: 'danger-full-access' }]
    ],
    [
      'passes on the thread Codex names a conversation in, and a resumed conversation, as Codex’s screen sent them',
      [
        ['thread/start', TITLE_THREAD],
        ['thread/resume', { threadId: 'thread-1', ...NAMES_NO_PERMISSION }]
      ],
      [TITLE_THREAD, { threadId: 'thread-1', ...NAMES_NO_PERMISSION }]
    ]
  ] as [string, [string, Frame][], Frame[]][])('%s', async (_rule, typed, arrives) => {
    const tab = await aRelayToAServerOnTheMachine({
      newThreadsRunWith: { approval: 'on-request', sandbox: 'read-only' }
    })
    const handshake = tab.first.got.length
    typed.forEach(([method, params], i) => tab.write({ id: i + 2, method, params }))
    await vi.waitFor(() => expect(tab.first.got).toHaveLength(handshake + typed.length))
    expect(tab.first.got.slice(handshake).map(({ params }) => params)).toEqual(arrives)
  })

  const sawTyped = (server: { got: Frame[] } | undefined): boolean =>
    !!server?.got.some((f) => f.id === TYPED_AFTER_THE_NEW_LINE.id)

  const A_RECONNECT_AND_ITS_START_MS = 8000
  const TWO_RECONNECTS_AND_THEIR_STARTS_MS = 15_000
  const A_SECOND_LINE_WOULD_HAVE_OPENED_MS = 1500
  const THE_SOCKET_CLOSE_REACHES_THE_MAC_MS = 400
  const THE_LINE_ENDS_AFTER_MS = 1500
  const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

  // ADR-0039
  it.each([
    ['had joined it', true],
    ['had not joined it yet, and says initialize again as it reconnects', false]
  ])(
    'a tab whose line to its server was open once, and whose server on the machine is gone when it reconnects, as when its keeper stopped it while the Mac slept, starts that server again, and the same screen, which %s, goes on talking to it',
    async (_screen, joined) => {
      let again: { got: Frame[] } | undefined
      const tab = await aTabWhoseServerTheKeeperStopped(async (sock) => {
        again = await listenAt(sock)
        return 'started'
      }, joined)
      await vi.waitFor(() => expect(tab.startedAgain()).toBe(1), {
        timeout: A_RECONNECT_AND_ITS_START_MS
      })
      if (!joined) tab.write({ id: 2, method: 'initialize', params: {} })
      tab.write(TYPED_AFTER_THE_NEW_LINE)
      await vi.waitFor(
        () =>
          expect(again?.got).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ method: 'initialize' }),
              TYPED_AFTER_THE_NEW_LINE
            ])
          ),
        { timeout: A_RECONNECT_AND_ITS_START_MS }
      )
      expect(tab.startedAgain()).toBe(1)
      expect(tab.errors).toEqual([])
    },
    15_000
  )

  // ADR-0039
  it('while its server is being started again, holds what the screen types and sends it over the one new line once that is up, opening no other line meanwhile', async () => {
    let bringItUp = async (): Promise<void> => {}
    let again: ListeningServer | undefined
    const tab = await aTabWhoseServerTheKeeperStopped(
      (sock) =>
        new Promise((started) => {
          bringItUp = async () => {
            again = await listenAt(sock)
            started('started')
          }
        }),
      true
    )
    await vi.waitFor(() => expect(tab.startedAgain()).toBe(1), {
      timeout: A_RECONNECT_AND_ITS_START_MS
    })
    const linesWhileItStarts = tab.lines().length
    expect(() => tab.write(TYPED_AFTER_THE_NEW_LINE)).not.toThrow()
    await pause(A_SECOND_LINE_WOULD_HAVE_OPENED_MS)
    expect(tab.lines()).toHaveLength(linesWhileItStarts)
    expect(tab.errors).toEqual([])

    await bringItUp()
    await vi.waitFor(() => expect(sawTyped(again)).toBe(true), {
      timeout: A_RECONNECT_AND_ITS_START_MS
    })
    expect(tab.lines()).toHaveLength(linesWhileItStarts + 1)
    expect(tab.startedAgain()).toBe(1)
    expect(tab.errors).toEqual([])
  }, 20_000)

  it('fails the tab with “Codex on the machine is no longer running” when its tab script fails to start the server again', async () => {
    const tab = await aTabWhoseServerTheKeeperStopped(async () => 'failed')
    await vi.waitFor(() => expect(tab.errors).toHaveLength(1), {
      timeout: A_RECONNECT_AND_ITS_START_MS
    })
    expect(tab.errors[0].message).toBe('Codex on the machine is no longer running')
    expect(tab.startedAgain()).toBe(1)
  }, 15_000)

  // ADR-0039
  it('when the machine could not be reached to start the server again, connects again later rather than failing the tab, and starts it then', async () => {
    let again: ListeningServer | undefined
    let asked = 0
    const tab = await aTabWhoseServerTheKeeperStopped(async (sock) => {
      if (++asked === 1) return 'machine-unreached'
      again = await listenAt(sock)
      return 'started'
    }, true)
    await vi.waitFor(() => expect(tab.startedAgain()).toBe(2), {
      timeout: TWO_RECONNECTS_AND_THEIR_STARTS_MS
    })
    expect(tab.errors).toEqual([])
    tab.write(TYPED_AFTER_THE_NEW_LINE)
    await vi.waitFor(() => expect(sawTyped(again)).toBe(true), {
      timeout: A_RECONNECT_AND_ITS_START_MS
    })
    expect(tab.errors).toEqual([])
  }, 30_000)

  it.each([
    ['nothing listens there after it', false],
    ['the server it started goes before it answers the screen’s rejoin', true]
  ])(
    'starts the server again once per lost connection: a start after which %s is not tried again, and the tab fails',
    async (_after, aServerListens) => {
      const tab = await aTabWhoseServerTheKeeperStopped(async (sock) => {
        if (aServerListens) await listenAt(sock, { goneAtTheFirstWord: true })
        return 'started'
      }, true)
      await vi.waitFor(() => expect(tab.errors).toHaveLength(1), {
        timeout: TWO_RECONNECTS_AND_THEIR_STARTS_MS
      })
      expect(tab.errors[0].message).toMatch(/^Codex on the machine is no longer running/)
      expect(tab.startedAgain()).toBe(1)
    },
    30_000
  )

  // ADR-0039
  it('starts the server again a second time when it is gone again after the screen rejoined the one started before', async () => {
    const servers: ListeningServer[] = []
    const tab = await aTabWhoseServerTheKeeperStopped(async (sock) => {
      servers.push(await listenAt(sock))
      return 'started'
    }, true)
    await vi.waitFor(() => expect(tab.startedAgain()).toBe(1), {
      timeout: A_RECONNECT_AND_ITS_START_MS
    })
    tab.write(TYPED_AFTER_THE_NEW_LINE)
    await vi.waitFor(() => expect(sawTyped(servers[0])).toBe(true), {
      timeout: A_RECONNECT_AND_ITS_START_MS
    })

    servers[0].gone()
    await vi.waitFor(() => expect(tab.startedAgain()).toBe(2), {
      timeout: A_RECONNECT_AND_ITS_START_MS
    })
    tab.write(TYPED_AFTER_THE_NEW_LINE)
    await vi.waitFor(() => expect(sawTyped(servers[1])).toBe(true), {
      timeout: A_RECONNECT_AND_ITS_START_MS
    })
    expect(tab.errors).toEqual([])
  }, 30_000)

  // ADR-0039
  it('holds what the screen types between its socket closing and its ssh line ending, without an error, and sends it over the next line', async () => {
    const tab = await aRelayToAServerOnTheMachine({
      line: (sock) =>
        spawn(
          process.execPath,
          ['-e', A_LINE_THAT_ENDS_A_WHILE_AFTER_ITS_SOCKET, sock, String(THE_LINE_ENDS_AFTER_MS)],
          { stdio: 'pipe' }
        )
    })
    tab.first.dropsItsClients()
    await pause(THE_SOCKET_CLOSE_REACHES_THE_MAC_MS)
    expect(tab.lines()[0].exitCode).toBeNull()
    expect(() => tab.write(TYPED_AFTER_THE_NEW_LINE)).not.toThrow()
    expect(tab.lines()).toHaveLength(1)

    await vi.waitFor(() => expect(sawTyped(tab.first)).toBe(true), {
      timeout: A_RECONNECT_AND_ITS_START_MS
    })
    expect(tab.lines()).toHaveLength(2)
    expect(tab.errors).toEqual([])
  }, 20_000)

  // ADR-0039
  it('connects again on its own when its ssh line was ended by a signal while its socket was open, and goes on talking over the new line', async () => {
    const tab = await aRelayToAServerOnTheMachine()
    tab.lines()[0].kill('SIGKILL')
    await vi.waitFor(() => expect(tab.lines()).toHaveLength(2), {
      timeout: A_RECONNECT_AND_ITS_START_MS
    })
    tab.write(TYPED_AFTER_THE_NEW_LINE)
    await vi.waitFor(() => expect(sawTyped(tab.first)).toBe(true), {
      timeout: A_RECONNECT_AND_ITS_START_MS
    })
    expect(tab.errors).toEqual([])
  }, 20_000)
})
