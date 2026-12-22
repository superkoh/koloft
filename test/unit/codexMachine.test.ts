import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import { envOutsideATab } from './helpers/envOutsideATab'
import { tempFolderGoneAfterTheTest } from './helpers/tempFolder'
import {
  execFile,
  execFileSync,
  spawn,
  spawnSync,
  type ChildProcessWithoutNullStreams
} from 'child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import {
  ENSURE_CODEX_FILE,
  MachineCodexUpstream,
  codexTabScript,
  machineAppServerCmd,
  ownerWordsLines,
  proxyCmd,
  startCodexServerAgainCmd,
  stopCodexServerCmd,
  trustLines,
  type MachineUpstreamOptions
} from '../../src/agents/codex/main/codexMachine'
import {
  folderTrustLevel,
  hookStateHeader,
  hookTrusted,
  projectHeader
} from '../../src/agents/codex/main/codexConfigTables.mjs'
import {
  CODEX_REPLY_LANGUAGE_SCRIPT,
  CODEX_SENT_WORDS_ENV,
  SHELL_WROTE_SUFFIX
} from '../../src/agents/codex/main/codexHooks'
import { remoteSentWordsFile, seedHandedOverOwnerWords } from '../../src/main/hookFiles'
import { DEFAULT_MAX_FRAME } from '../../src/agents/codex/main/codexTransport'
import { REMOTE_HOOK_DIR } from '../../src/main/remote/paths'
import type { BytesResult } from '../../src/main/remote/ssh'
import { TAB_PASS_ENV } from '../../src/main/tabPass'

const FAKE_CODEX = path.join(__dirname, '..', 'e2e', 'fixtures', 'fake-codex.js')
const PLUGIN_LIST_PAST_32_MB = 33 * 1024 * 1024
const A_WRITE_LANDS_IN_THE_STOPPED_LINE_MS = 200
const NOTICED_BY_ITSELF_WITHIN_MS = 10_000
const TYPED_AFTER_THE_NEW_LINE = { id: 99, method: 'thread/loaded/list', params: {} }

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

const noServerDiesHere = (): never => {
  throw new Error('no app-server died, yet Koloft replaced one')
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
  '#!/bin/sh\n[ "$2" = --listen ] || exit 0\n: > "${3#unix://}"\nexec sleep 30\n'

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
  trust: { folders: string[]; hooks: { key: string; hash: string }[] } = { folders: [], hooks: [] }
): Promise<number | null> {
  const script =
    starter === 'a tab'
      ? codexTabScript({
          tabId: tab,
          instance: 'i',
          machineName: 'm-1',
          version: '1.0.0',
          cwd: m.cwd,
          trust: trust.folders,
          env: {},
          config: [],
          hookTrust: trust.hooks,
          agentTools: false,
          browserControl: false,
          docsSkill: false,
          loginPath: '/usr/bin'
        })
      : `exec ${machineAppServerCmd('i')}`
  const file = path.join(m.home, `start-${tab}.sh`)
  fs.writeFileSync(file, script)
  const child = spawn('/bin/sh', [file], {
    env: { PATH: '/usr/bin:/bin', HOME: m.home },
    stdio: 'ignore'
  })
  return new Promise((resolve) =>
    child.on('exit', (code) => {
      const pidFile = path.join(m.home, '.koloft', 'cx', 'i', `${tab}.pid`)
      if (starter === 'a tab' && fs.existsSync(pidFile)) {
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
        openThreadId: () => undefined,
        startServer: noServerDiesHere,
        stopServer: async () => {},
        maxFrameBytes: 1 << 20,
        report: () => {}
      },
      ({ parse }) => toTui.push(parse()),
      (error) => {
        throw error
      },
      noServerDiesHere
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
        openThreadId: () => undefined,
        startServer: noServerDiesHere,
        stopServer: async () => {},
        maxFrameBytes: DEFAULT_MAX_FRAME,
        report: () => {}
      },
      ({ parse }) => toTui.push(parse()),
      (error) => errors.push(error),
      noServerDiesHere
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
    typed: string[]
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
        openThreadId: () => 'thread-1',
        startServer: noServerDiesHere,
        stopServer: async () => {},
        maxFrameBytes: 1 << 20,
        report: () => {}
      },
      () => {},
      (error) => {
        throw error
      },
      noServerDiesHere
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
    expect.objectContaining({ method: 'thread/resume', params: { threadId: 'thread-1' } }),
    ...frames,
    TYPED_AFTER_THE_NEW_LINE
  ]

  // CODEX§16
  it('sends again, over the new line and before what the screen typed after it, a prompt typed while the old ssh line was dying, and not one the resumed thread already holds', async () => {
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
})

interface TabThere {
  upstream: MachineCodexUpstream
  threadId: string
  cutOffs: boolean[]
  errors: string[]
  servers(): number[]
  killTheServer(): Promise<void>
  joinAScreen(): Promise<void>
  resumeOnTheScreen(): Promise<Frame>
  type(text: string): void
  turnsStarted(): number
  answersTo(text: string): number
  timesTheMachineGot(method: string, text?: string): number
}

const runThere = (m: Machine, command: string, input = ''): Promise<BytesResult> =>
  new Promise((resolve) => {
    execFile(
      '/bin/sh',
      ['-c', command],
      { env: { PATH: '/usr/bin:/bin', HOME: m.home }, encoding: 'buffer' },
      (error, stdout, stderr) =>
        resolve({
          code: error ? (typeof error.code === 'number' ? error.code : null) : 0,
          stdout,
          stderr: stderr.toString()
        })
    ).stdin!.end(input)
  })

function codexThereIs(m: Machine, script: string): void {
  fs.writeFileSync(path.join(m.home, '.koloft', 'codex-cli', 'bin', 'codex'), script, {
    mode: 0o755
  })
}

const RUN_THE_FAKE = `exec ${JSON.stringify(process.execPath)} ${JSON.stringify(FAKE_CODEX)} "$@"\n`
const PASS = 'the-pass-of-this-tab'
const startThere = (m: Machine): Promise<BytesResult> =>
  runThere(m, 'sh "$HOME/.koloft/tabs/T.sh" start')
const startAgainThere = (m: Machine): Promise<BytesResult> =>
  runThere(m, startCodexServerAgainCmd('i', 'T'), `${TAB_PASS_ENV}=${PASS}\n`)

function aMachineWithATab(codex = `#!/bin/sh\n${RUN_THE_FAKE}`): Machine {
  const m = aMachine()
  codexThereIs(m, codex)
  const tabs = path.join(m.home, '.koloft', 'tabs')
  fs.mkdirSync(tabs, { recursive: true })
  fs.writeFileSync(
    path.join(tabs, 'T.sh'),
    codexTabScript({
      tabId: 'T',
      instance: 'i',
      machineName: 'm-1',
      version: '1.0.0',
      cwd: m.cwd,
      trust: [],
      env: {},
      config: [],
      hookTrust: [],
      agentTools: false,
      browserControl: false,
      docsSkill: false,
      loginPath: '/usr/bin',
      ownerWords: 'handed over as the tab started'
    })
  )
  return m
}

const serversAliveOn = (m: Machine): number =>
  execFileSync('ps', ['-Awwo', 'args='], { encoding: 'utf8' })
    .split('\n')
    .filter((line) => line.includes('--listen') && line.includes(m.home)).length

async function anOpenTab(
  m: Machine,
  options: Partial<MachineUpstreamOptions> = {}
): Promise<TabThere> {
  expect((await startThere(m)).code).toBe(0)
  const log = <T>(name: string): T[] => {
    const file = path.join(m.home, name)
    if (!fs.existsSync(file)) return []
    return read(file)
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as T)
  }
  const socketOfTheFake = fs.realpathSync(path.join(m.home, '.koloft', 'cx', 'i', 'T.sock'))
  const stopServer = async (): Promise<void> =>
    void (await runThere(m, stopCodexServerCmd('i', 'T')))
  const toTui: Frame[] = []
  const cutOffs: boolean[] = []
  const errors: string[] = []
  let threadId: string | undefined
  let lastId = 0
  const upstream = new MachineCodexUpstream(
    {
      connect: () => lineTo(m),
      login: { params: async () => undefined, refreshed: async () => ({}) },
      macCwd: '/Users/someone',
      machineCwd: () => m.cwd,
      openThreadId: () => threadId,
      startServer: () => startAgainThere(m),
      stopServer,
      maxFrameBytes: 1 << 20,
      report: () => {},
      ...options
    },
    ({ parse }) => toTui.push(parse()),
    (error) => errors.push(error.message),
    (itsTurnWasCutOff) => cutOffs.push(itsTurnWasCutOff)
  )
  stops.unshift(async () => {
    vi.useRealTimers()
    await upstream.stop()
    await stopServer()
    fs.rmSync(socketOfTheFake, { force: true })
  })
  const send = (method: string, params: Frame): number => {
    upstream.write(JSON.stringify({ id: ++lastId, method, params }))
    return lastId
  }
  const ask = async (method: string, params: Frame): Promise<Frame> => {
    const id = send(method, params)
    const answer = (): Frame | undefined => toTui.find((f) => f.id === id && !f.method)
    await vi.waitFor(() => expect(answer()).toBeDefined(), { timeout: 10_000 })
    return answer()!
  }
  const joinAScreen = async (): Promise<void> => {
    await ask('initialize', {})
    upstream.write(JSON.stringify({ method: 'initialized' }))
  }
  await joinAScreen()
  const started = await ask('thread/start', { cwd: m.cwd })
  threadId = (started.result as { thread: { id: string } }).thread.id
  const servers = (): number[] =>
    log<{ pid: number }>('fake-codex-server-calls.jsonl').map((call) => call.pid)
  return {
    upstream,
    threadId,
    cutOffs,
    errors,
    servers,
    killTheServer: async () => {
      const pid = servers().at(-1)!
      process.kill(pid, 'SIGKILL')
      await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow())
    },
    joinAScreen,
    resumeOnTheScreen: () => ask('thread/resume', { threadId, excludeTurns: true }),
    type: (text) =>
      void send('turn/start', {
        threadId,
        clientUserMessageId: `typed-${text}`,
        input: [{ type: 'text', text }]
      }),
    turnsStarted: () => toTui.filter((f) => f.method === 'turn/started').length,
    answersTo: (text) =>
      toTui
        .filter((f) => JSON.stringify(f).includes(`"Codex fixture answered: ${text}"`))
        .filter((f) => f.method === 'item/completed').length,
    timesTheMachineGot: (method, text = '') =>
      log<{ direction: string; frame: Frame }>('fake-codex-wire.jsonl').filter(
        ({ direction, frame }) =>
          direction === 'client' &&
          frame.method === method &&
          JSON.stringify(frame.params).includes(text)
      ).length
  }
}

const lineTo = (m: Machine): ChildProcessWithoutNullStreams =>
  spawn('/bin/sh', ['-c', proxyCmd('i', 'T')], {
    stdio: 'pipe',
    env: { PATH: '/usr/bin:/bin', HOME: m.home }
  })

const LONGER_THAN_ANY_WAIT_BEFORE_A_NEW_LINE_MS = 60_000
const NEVER_REPLACED: boolean[] = []
const A_REPLACED_SERVER_ANSWERS_WITHIN = { timeout: 15_000 }

// CODEX§34 ADR-0039
describe('when the app-server on the machine dies under an open tab, the relay', () => {
  const passTime = (): void => void vi.advanceTimersByTime(NOTICED_BY_ITSELF_WITHIN_MS)
  const aTabWithATurnBehindIt = async (
    options?: (m: Machine) => Partial<MachineUpstreamOptions>
  ): Promise<{ m: Machine; tab: TabThere }> => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const m = aMachineWithATab()
    const tab = await anOpenTab(m, options?.(m))
    tab.type('before')
    await vi.waitFor(() => expect(tab.answersTo('before')).toBe(1), { timeout: 10_000 })
    return { m, tab }
  }

  it('gets the prompt typed next answered, once, by a new server there, on the thread and the screen the tab had', async () => {
    const { m, tab } = await aTabWithATurnBehindIt()
    await tab.killTheServer()
    tab.type('after')
    await vi.waitFor(() => expect(tab.answersTo('after')).toBe(1), A_REPLACED_SERVER_ANSWERS_WITHIN)
    expect(tab.timesTheMachineGot('turn/start', 'after')).toBe(1)
    expect(tab.servers()).toHaveLength(2)
    expect(serversAliveOn(m)).toBe(1)
    expect(tab.cutOffs).toEqual([false])
    expect(tab.errors).toEqual([])
  }, 30_000)

  it('starts a new server there and has the thread open on it within about 10 s, though nobody types anything', async () => {
    const { tab } = await aTabWithATurnBehindIt()
    await tab.killTheServer()
    passTime()
    await vi.waitFor(
      () => expect(tab.timesTheMachineGot('thread/resume', tab.threadId)).toBe(1),
      A_REPLACED_SERVER_ANSWERS_WITHIN
    )
    expect(tab.servers()).toHaveLength(2)
    expect(tab.cutOffs).toEqual([false])
    expect(tab.errors).toEqual([])
  }, 30_000)

  it('says a turn was cut off when one was running, and the screen that then joins again finds the thread idle on the new server, which answers its next prompt', async () => {
    const { tab } = await aTabWithATurnBehindIt()
    tab.type('hold this turn')
    await vi.waitFor(() => expect(tab.turnsStarted()).toBe(2))
    await tab.killTheServer()
    passTime()
    await vi.waitFor(() => expect(tab.cutOffs).toEqual([true]), A_REPLACED_SERVER_ANSWERS_WITHIN)
    tab.upstream.newScreen()
    await tab.joinAScreen()
    expect(await tab.resumeOnTheScreen()).toMatchObject({
      result: { thread: { id: tab.threadId, status: { type: 'idle' } } }
    })
    tab.type('after')
    await vi.waitFor(() => expect(tab.answersTo('after')).toBe(1), A_REPLACED_SERVER_ANSWERS_WITHIN)
    expect(tab.timesTheMachineGot('turn/start', 'hold')).toBe(1)
    expect(tab.servers()).toHaveLength(2)
    expect(tab.errors).toEqual([])
  }, 30_000)

  it('replaces three servers for one tab, and at the fourth death says Codex on the machine is no longer running, with the last line the machine gave', async () => {
    const { tab } = await aTabWithATurnBehindIt()
    for (let death = 1; death <= 3; death++) {
      await tab.killTheServer()
      passTime()
      await vi.waitFor(
        () => expect(tab.timesTheMachineGot('thread/resume')).toBe(death),
        A_REPLACED_SERVER_ANSWERS_WITHIN
      )
    }
    expect(tab.errors).toEqual([])
    await tab.killTheServer()
    passTime()
    await vi.waitFor(
      () =>
        expect(tab.errors).toEqual([
          'Codex on the machine is no longer running: Connection refused (os error 61)'
        ]),
      A_REPLACED_SERVER_ANSWERS_WITHIN
    )
    expect(tab.servers()).toHaveLength(4)
  }, 60_000)

  it('says Codex on the machine is no longer running, with the last line Codex printed there and not a stray warning of the shell, when the new server does not start', async () => {
    const { m, tab } = await aTabWithATurnBehindIt((m) => ({
      startServer: async () => ({
        ...(await startAgainThere(m)),
        stderr: 'bash: warning: setlocale: LC_ALL: cannot change locale\n'
      })
    }))
    codexThereIs(
      m,
      `#!/bin/sh\n[ "$2" = proxy ] || { echo "starting"; echo "disk is full"; exit 1; } >&2\n${RUN_THE_FAKE}`
    )
    await tab.killTheServer()
    tab.type('after')
    await vi.waitFor(
      () => expect(tab.errors).toEqual(['Codex on the machine is no longer running: disk is full']),
      A_REPLACED_SERVER_ANSWERS_WITHIN
    )
  }, 30_000)

  // CODEX§16
  it('says Codex on the machine is no longer running when the thread never had a turn, as no server can open it again', async () => {
    const tab = await anOpenTab(aMachineWithATab())
    await tab.killTheServer()
    tab.type('the first prompt')
    await vi.waitFor(
      () =>
        expect(tab.errors).toEqual([
          expect.stringMatching(/^Codex on the machine is no longer running/)
        ]),
      A_REPLACED_SERVER_ANSWERS_WITHIN
    )
    expect(tab.answersTo('the first prompt')).toBe(0)
  }, 30_000)

  it('says Codex on the machine is no longer running when the new server cannot open the thread for any other reason, instead of dropping the prompt in silence', async () => {
    const { m, tab } = await aTabWithATurnBehindIt()
    await tab.killTheServer()
    fs.rmSync(path.join(m.koloft, 'sessions', `${tab.threadId}.json`))
    tab.type('after')
    await vi.waitFor(
      () =>
        expect(tab.errors).toEqual([
          expect.stringMatching(/^Codex on the machine is no longer running/)
        ]),
      A_REPLACED_SERVER_ANSWERS_WITHIN
    )
  }, 30_000)

  it('leaves no server on the machine when the tab is closed while the new one is being started', async () => {
    let tab: TabThere | undefined
    let started: Promise<BytesResult> | undefined
    let closed: Promise<void> | undefined
    const opened = await aTabWithATurnBehindIt((m) => ({
      startServer: () => {
        started = startAgainThere(m)
        setImmediate(() => (closed = tab!.upstream.stop()))
        return started
      }
    }))
    tab = opened.tab
    await tab.killTheServer()
    tab.type('after')
    await vi.waitFor(() => expect(closed).toBeDefined(), A_REPLACED_SERVER_ANSWERS_WITHIN)
    await Promise.all([closed, started])
    expect(serversAliveOn(opened.m)).toBe(0)
    expect(tab.errors).toEqual([])
  }, 30_000)

  // PLATFORM§33
  it('tries again when the ssh line breaks under the start of the new server, and the prompt is still answered once', async () => {
    let startsTried = 0
    const { tab } = await aTabWithATurnBehindIt((m) => ({
      startServer: async () =>
        ++startsTried === 1
          ? { code: 255, stdout: Buffer.alloc(0), stderr: 'Connection closed' }
          : startAgainThere(m)
    }))
    await tab.killTheServer()
    tab.type('after')
    await vi.waitFor(() => expect(tab.answersTo('after')).toBe(1), A_REPLACED_SERVER_ANSWERS_WITHIN)
    expect(tab.timesTheMachineGot('turn/start', 'after')).toBe(1)
    expect(tab.errors).toEqual([])
  }, 30_000)

  // PLATFORM§33
  it('counts a start that never answers in time as one of the three, so it gives up instead of trying for ever', async () => {
    let startsTried = 0
    let line: ChildProcessWithoutNullStreams | undefined
    const { tab } = await aTabWithATurnBehindIt((m) => ({
      connect: () => (line = lineTo(m)),
      startServer: async () => {
        startsTried++
        return { code: null, stdout: Buffer.alloc(0), stderr: '' }
      }
    }))
    await tab.killTheServer()
    line!.kill('SIGKILL')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await vi.waitFor(() => {
      vi.advanceTimersByTime(LONGER_THAN_ANY_WAIT_BEFORE_A_NEW_LINE_MS)
      expect(tab.errors).toEqual([
        'Codex on the machine is no longer running: Connection refused (os error 61)'
      ])
    }, A_REPLACED_SERVER_ANSWERS_WITHIN)
    expect(startsTried).toBe(3)
  }, 30_000)

  // PLATFORM§33
  it('starts none when only the ssh line broke, however often a new line ends with ssh’s 255 or with no exit code: the server that never died answers the next prompt', async () => {
    const brokenLines = ['exit 255', 'kill -9 $$']
    let line: ChildProcessWithoutNullStreams | undefined
    const { tab } = await aTabWithATurnBehindIt((m) => ({
      connect: () => {
        const broken = line && brokenLines.shift()
        line = broken ? spawn('/bin/sh', ['-c', broken], { stdio: 'pipe' }) : lineTo(m)
        return line
      }
    }))
    line!.kill('SIGKILL')
    tab.type('after')
    await vi.waitFor(() => expect(tab.answersTo('after')).toBe(1), A_REPLACED_SERVER_ANSWERS_WITHIN)
    expect(brokenLines).toEqual([])
    expect(tab.servers()).toHaveLength(1)
    expect(tab.cutOffs).toEqual(NEVER_REPLACED)
    expect(tab.errors).toEqual([])
  }, 30_000)
})

// ADR-0052
it('a server started again for a tab gets the pass the tab’s koloft command needs, and that pass is left in no file on the machine and shows on no command line there', async () => {
  const got = 'pass-this-server-got'
  const m = aMachineWithATab(
    `#!/bin/sh\n[ "$2" = --listen ] || exit 0\nprintf %s "$${TAB_PASS_ENV}" > "$HOME/${got}"\n: > "\${3#unix://}"\nexec sleep 30\n`
  )
  expect((await startAgainThere(m)).code).toBe(0)
  const pid = Number(read(m.home, '.koloft', 'cx', 'i', 'T.pid'))
  stops.unshift(() => void process.kill(pid, 'SIGKILL'))
  expect(read(m.home, got)).toBe(PASS)
  fs.rmSync(path.join(m.home, got))
  const holdingThePass = fs
    .readdirSync(m.home, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && read(f.parentPath, f.name).includes(PASS))
  expect(holdingThePass).toEqual([])
  expect(execFileSync('ps', ['-Awwo', 'args='], { encoding: 'utf8' })).not.toContain(PASS)
})

it('a server started again for a tab keeps the list of files the tab’s shell commands wrote and the owner’s words noted since the tab started, where the first start clears that list and notes the words handed over', async () => {
  const m = aMachineWithATab(A_CODEX_WHOSE_TAB_SERVER_STAYS_UP)
  const list = path.join(REMOTE_HOOK_DIR.replace('$HOME', m.home), `T${SHELL_WROTE_SUFFIX}`)
  const tabFiles = path.join(m.home, '.koloft', 'cx', 'i')
  const pidFile = path.join(tabFiles, 'T.pid')
  const said = path.join(tabFiles, 'T.said')
  const saidFiles = (): string[] =>
    fs.readdirSync(tabFiles).filter((name) => name.startsWith('T.said'))
  const killItAfterTheTest = (): void => {
    const pid = Number(read(pidFile))
    stops.unshift(() => void process.kill(pid, 'SIGKILL'))
  }
  fs.mkdirSync(path.dirname(list), { recursive: true })
  fs.writeFileSync(list, 'left by an earlier run\n')
  expect((await startThere(m)).code).toBe(0)
  killItAfterTheTest()
  expect(fs.existsSync(list)).toBe(false)
  expect(read(said)).toContain('handed over as the tab started')
  fs.writeFileSync(list, 'written.txt\n')
  for (const name of saidFiles()) fs.rmSync(path.join(tabFiles, name))
  fs.writeFileSync(said, 'said since\n')
  expect((await startAgainThere(m)).code).toBe(0)
  killItAfterTheTest()
  expect(read(list)).toBe('written.txt\n')
  expect(saidFiles()).toEqual(['T.said'])
  expect(read(said)).toBe('said since\n')
})
