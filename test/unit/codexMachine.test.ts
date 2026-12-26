import fs from 'fs'
import http from 'http'
import type { Socket } from 'net'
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
  proxyCmd,
  replyLanguageFiles,
  startTheTabServerAgainCmd,
  THE_SERVER_STILL_RUNS_EXIT,
  trustLines,
  type CodexTabSpec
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
import {
  DEFAULT_MAX_FRAME,
  type TurnOfAReplacedServer
} from '../../src/agents/codex/main/codexTransport'
import type { BytesResult } from '../../src/main/remote/ssh'
import { TAB_PASS_ENV } from '../../src/main/tabPass'
import { processAlive } from '../e2e/helpers/processAlive'

const KEEPER_REST_MS = 30 * 60_000

const FAKE_CODEX = path.join(__dirname, '..', 'e2e', 'fixtures', 'fake-codex.js')
const PLUGIN_LIST_PAST_32_MB = 33 * 1024 * 1024
const A_WRITE_LANDS_IN_THE_STOPPED_LINE_MS = 200
const NOTICED_BY_ITSELF_WITHIN_MS = 10_000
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

const noServerDiesHere = (): never => {
  throw new Error('no app-server died, yet Koloft replaced one')
}

const stops: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop()
})

describe('a Codex session that another session starts on a machine', () => {
  // ADR-0031
  it.each([
    {
      language: 'Chinese',
      ownerWords: '帮我看看 "侧栏" 为什么\n变宽了 \'« » \\ 😀',
      told: 'The user writes Chinese.'
    },
    {
      language: 'English',
      ownerWords: 'why is the "sidebar"\nwider \'« » \\ 😀',
      told: 'The user wrote to the session that started you, not to you: '
    }
  ])(
    'gets the owner’s-words files a Codex session on this Mac gets, so its reply-language hook there answers the handed-over English task as one here does, whatever characters the $language words hold',
    ({ ownerWords, told }) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kcm-said-'))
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
      for (const answer of mac) expect(answer).toContain(told)
      expect(answers('machine.said')).toEqual(mac)
      fs.rmSync(dir, { recursive: true, force: true })
    }
  )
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
      knownBadVersions: [],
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
    const folder = path.join(fs.realpathSync(home), 'it "quoted" \\ ] # here')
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

  it('reads as trusted to Koloft for a folder and a hook key holding " or \\, and a folder with a ] # in its name, with one table each after two launches, the second leaving the file as it was', () => {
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

  it.each([
    ['neither header', '', ''],
    ['the first header', ' # my note', ''],
    ['the second header', '', '# my note']
  ])(
    'drops the second copy of a table an older Koloft added, so the file has that table once, with a comment after %s',
    (_, first, second) => {
      const table = `${hookStateHeader(hook.key)}${first}\r\ntrusted_hash = "sha256:old"\r\n`
      const { text } = trustOnTheMachine(
        () => `${table}\n${hookStateHeader(hook.key)}${second}\ntrusted_hash = "sha256:old2"\n`,
        hook
      )
      expect(hookTrusted(text, hook.key, hook.hash)).toBe(true)
      expect(text.split(hookStateHeader(hook.key))).toHaveLength(2)
      expect(text).not.toContain('sha256:old')
    }
  )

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

  it.each([
    ['LF', '\n'],
    ['CRLF', '\r\n']
  ])(
    'changes a table whose header the person wrote a comment after in place, keeping the comment, its other keys and the %s line ends, and a second launch leaves the file as it was',
    (_, eol) => {
      const config = (folder: string, level: string, hash: string): string =>
        [
          'model = "m"',
          `${projectHeader(folder)}# work`,
          `trust_level = "${level}"`,
          'kept = 1',
          '',
          `${hookStateHeader(hook.key)}  # my note`,
          `trusted_hash = "${hash}"`,
          'enabled = true',
          ''
        ].join(eol)
      const { text, folder, rewrites } = trustOnTheMachine(
        (folder) => config(folder, 'untrusted', 'sha256:old'),
        hook
      )
      expect(text).toBe(config(folder, 'trusted', hook.hash))
      expect(rewrites).toBe(1)
    }
  )

  it('leaves alone a table whose header only starts like its own, or has anything but a comment after the ], and adds its own', () => {
    const before = [
      `${hookStateHeader(hook.key)} junk # my note`,
      'trusted_hash = "sha256:old"',
      `${hookStateHeader(hook.key).slice(0, -1)}.more] # my note`,
      'trusted_hash = "sha256:old"',
      ''
    ].join('\n')
    const { text } = trustOnTheMachine(() => before, hook)
    expect(text.startsWith(before)).toBe(true)
    expect(text).toContain(`\n${hookStateHeader(hook.key)}\ntrusted_hash = "${hook.hash}"\n`)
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
const FOLDER_THE_OWNER_ANSWERED_NO = '/srv/owner-said-no] # y'
const FOLDER_NAMED_ALIKE_UP_TO_THE_HASH = '/srv/owner-said-no] # z'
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
    standing,
    given
  }: {
    serverKey?: string
    pathBefore?: string
    standing?: StandingInstructions
    given?: Partial<CodexTabSpec>
  } = {}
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
          knownBadVersions: [],
          cwd: m.cwd,
          trust: trust.folders,
          env: {},
          config: [],
          hookTrust: trust.hooks,
          standing,
          agentTools: false,
          browserControl: false,
          docsSkill: false,
          loginPath: '/usr/bin',
          ...given
        })
      : `exec ${machineAppServerCmd('i')}`
  const file = path.join(m.home, `start-${tab}.sh`)
  fs.writeFileSync(file, script)
  const said = fs.openSync(path.join(m.home, `start-${tab}.said`), 'w')
  const child = spawn('/bin/sh', [file], {
    env: { PATH: `${pathBefore}/usr/bin:/bin`, HOME: m.home },
    stdio: ['ignore', said, said]
  })
  fs.closeSync(said)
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

    it("on a machine an older Koloft left its own config.toml on, keeps the folders that Koloft trusted as trusted, once after two starts, keeps the owner's settings and answers as they were, and keeps the old file aside, also when a table's header has a comment after it in either file or a ] # in the folder's name", async () => {
      const m = aMachine()
      const ownersOwn = `${OWNERS_CONFIG}\n${projectHeader(FOLDER_THE_OWNER_ANSWERED_NO)} # work\ntrust_level = "untrusted"\n`
      const commentedTable = `${projectHeader(FOLDER_NAMED_ALIKE_UP_TO_THE_HASH)} # mine\ntrust_level = "trusted"\n`
      const olderKolofts = `${AN_OLDER_KOLOFTS_CONFIG}\n${projectHeader(FOLDER_THE_OWNER_ANSWERED_NO)}\ntrust_level = "trusted"\n\n${commentedTable}`
      ownerHas(m, { 'config.toml': ownersOwn })
      anOlderKoloftLeft(m, olderKolofts)
      expect(await start(m, starter)).toBe(0)
      expect(await start(m, starter)).toBe(0)
      const text = read(m.koloft, 'config.toml')
      expect(text.startsWith(ownersOwn)).toBe(true)
      expect(folderTrustLevel(text, FOLDER_AN_OLDER_KOLOFT_TRUSTED)).toBe('trusted')
      expect(text.split(projectHeader(FOLDER_AN_OLDER_KOLOFT_TRUSTED))).toHaveLength(2)
      expect(folderTrustLevel(text, FOLDER_THE_OWNER_ANSWERED_NO)).toBe('untrusted')
      expect(text.split(projectHeader(FOLDER_THE_OWNER_ANSWERED_NO))).toHaveLength(2)
      expect(text.split(commentedTable)).toHaveLength(2)
      expect(read(m.owner, 'config.toml')).toBe(text)
      expect(read(m.koloft, 'config.toml.before-shared')).toBe(olderKolofts)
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

// CODEX§16 CODEX§17
describe('the skills the machine owner keeps in ~/.codex/skills, for a Codex tab on that machine', () => {
  const KOLOFTS = { koloft: "Koloft's koloft", 'koloft-docs': "Koloft's docs" }
  const put = (skillsFolder: string, skills: Record<string, string>): void => {
    for (const [name, text] of Object.entries(skills)) {
      fs.mkdirSync(path.join(skillsFolder, name), { recursive: true })
      fs.writeFileSync(path.join(skillsFolder, name, 'SKILL.md'), text)
    }
  }
  const aMachineWithKoloftsSkills = (): Machine & { owners: string; tabs: string } => {
    const m = aMachine()
    const machinePackage = path.join(m.home, '.koloft', 'm-1')
    put(path.join(machinePackage, 'agent-plugin', 'skills'), { koloft: KOLOFTS.koloft })
    put(path.join(machinePackage, 'docs-plugin', 'skills'), {
      'koloft-docs': KOLOFTS['koloft-docs']
    })
    return { ...m, owners: path.join(m.owner, 'skills'), tabs: path.join(m.koloft, 'skills') }
  }
  const startTab = (m: Machine, tab = 'T'): Promise<number | null> =>
    start(m, 'a tab', tab, undefined, { given: { agentTools: true, docsSkill: true } })
  const skillsIn = (skillsFolder: string): Record<string, string> =>
    Object.fromEntries(
      fs.readdirSync(skillsFolder).map((name) => [name, read(skillsFolder, name, 'SKILL.md')])
    )
  const everythingUnder = (folder: string): string[] =>
    (fs.readdirSync(folder, { recursive: true }) as string[]).sort().map((name) => {
      const at = path.join(folder, name)
      return fs.lstatSync(at).isFile() ? `${name}: ${read(at)}` : name
    })

  it("are there beside Koloft's own on a machine used for the first time, one the owner linked in from elsewhere too, and an owner's folder named like a skill of Koloft's does not take its place", async () => {
    const m = aMachineWithKoloftsSkills()
    put(m.owners, { ship: "owner's ship", koloft: "owner's", 'koloft-docs': "owner's" })
    put(path.join(m.home, 'dotfiles'), { tidy: "owner's tidy" })
    fs.symlinkSync(path.join(m.home, 'dotfiles', 'tidy'), path.join(m.owners, 'tidy'))
    expect(await startTab(m)).toBe(0)
    expect(skillsIn(m.tabs)).toEqual({ ...KOLOFTS, ship: "owner's ship", tidy: "owner's tidy" })
  })

  it("are there on a machine a tab ran on before the owner added them, where a skill folder already in Koloft's Codex home stays as it was though the owner has one of that name", async () => {
    const m = aMachineWithKoloftsSkills()
    expect(await startTab(m)).toBe(0)
    expect(skillsIn(m.tabs)).toEqual(KOLOFTS)
    put(m.tabs, { placed: 'put there by hand' })
    put(m.owners, { ship: "owner's ship", placed: "owner's", koloft: "owner's" })
    expect(await startTab(m)).toBe(0)
    expect(skillsIn(m.tabs)).toEqual({
      ...KOLOFTS,
      ship: "owner's ship",
      placed: 'put there by hand'
    })
  })

  it('stay exactly as the owner left them when two tabs start at once and two more one after the other, and each of those tabs has them', async () => {
    const machines = Array.from({ length: 5 }, () => {
      const m = aMachineWithKoloftsSkills()
      put(m.owners, { ship: "owner's ship", koloft: "owner's", 'koloft-docs': "owner's" })
      return m
    })
    const before = machines.map((m) => everythingUnder(m.owner))
    const twoAtOnce = machines.flatMap((m) => [startTab(m, 'T1'), startTab(m, 'T2')])
    const codes = await Promise.all(twoAtOnce)
    for (const tab of ['T3', 'T4'])
      codes.push(...(await Promise.all(machines.map((m) => startTab(m, tab)))))
    expect(codes.every((c) => c === 0)).toBe(true)
    expect(machines.map((m) => everythingUnder(m.owner))).toEqual(before)
    for (const m of machines)
      expect(skillsIn(m.tabs)).toMatchObject({ ...KOLOFTS, ship: "owner's ship" })
  })

  it("are gone from the next tab once the owner deleted them, one skill or the whole ~/.codex, which leaves Koloft's own and makes no ~/.codex", async () => {
    const m = aMachineWithKoloftsSkills()
    put(m.owners, { ship: "owner's ship", tidy: "owner's tidy" })
    expect(await startTab(m)).toBe(0)
    fs.rmSync(path.join(m.owners, 'ship'), { recursive: true })
    expect(await startTab(m)).toBe(0)
    expect(skillsIn(m.tabs)).toEqual({ ...KOLOFTS, tidy: "owner's tidy" })
    fs.rmSync(m.owner, { recursive: true })
    expect(await startTab(m)).toBe(0)
    expect(skillsIn(m.tabs)).toEqual(KOLOFTS)
    expect(fs.existsSync(m.owner)).toBe(false)
  })

  it("stay out of Koloft's Codex home when ~/.agents/skills there has one of that name, also one added after a tab had brought the ~/.codex one in, as Codex runs neither of two skills of one name; both folders stay as the owner left them", async () => {
    const m = aMachineWithKoloftsSkills()
    const agents = path.join(m.home, '.agents')
    put(m.owners, { ship: "owner's ship", tidy: "owner's tidy" })
    put(path.join(agents, 'skills'), { ship: 'the ~/.agents ship' })
    const codexBefore = everythingUnder(m.owner)
    expect(await startTab(m)).toBe(0)
    expect(skillsIn(m.tabs)).toEqual({ ...KOLOFTS, tidy: "owner's tidy" })
    put(path.join(agents, 'skills'), { tidy: 'the ~/.agents tidy' })
    const agentsBefore = everythingUnder(agents)
    expect(await startTab(m)).toBe(0)
    expect(skillsIn(m.tabs)).toEqual(KOLOFTS)
    expect(everythingUnder(m.owner)).toEqual(codexBefore)
    expect(everythingUnder(agents)).toEqual(agentsBefore)
  })
})

// CODEX§16 ADR-0066
describe('Codex tabs that start on one machine at the same moment, where each installs its own Codex version into the one folder there', () => {
  const OLDER = '1.0.0'
  const NEWER = '2.0.0'
  const SAYS_IT_GOES_NEXT = /another Codex tab is starting on this machine/g
  const A_WAITING_TAB_LOOKED_SEVERAL_TIMES_MS = 1000
  const A_TAB_THAT_WAITS_FOR_NOBODY_IS_UP_WITHIN_MS = 10_000

  const AN_INSTALL_OF_A_VERSION = `echo "installs $1" >> "$HOME/what-happened"
while [ -e "$HOME/install-$1-hangs" ]; do sleep 0.05; done
[ -e "$HOME/install-$1-fails" ] && exit 4
bin="$HOME/.koloft/codex-cli/bin"
sed "s/VERSION/$1/" "$HOME/codex-of-a-version" > "$bin/codex.$$"
chmod 755 "$bin/codex.$$"
sleep 0.2
mv -f "$bin/codex.$$" "$bin/codex"
sleep 0.2
[ "$("$bin/codex" --version)" = "codex-cli $1" ] || { echo "another Codex took the place of $1"; exit 4; }
`
  const A_CODEX_OF_A_VERSION = `#!/bin/sh
[ "$1" = --version ] && { echo 'codex-cli VERSION'; exit 0; }
[ "$2" = --listen ] || exit 0
sleep 0.3
[ -e "$HOME/server-VERSION-dies" ] && exit 1
echo 'server up VERSION' >> "$HOME/what-happened"
echo VERSION > "\${3#unix://}.version"
exec ${JSON.stringify(process.execPath)} -e 'require("net").createServer().listen(process.argv[1])' "\${3#unix://}"
`

  interface TabStart {
    pid: number
    said(): string
    ended: Promise<number | null>
  }

  const machineOfTwoVersions = (): Machine => {
    const m = aMachine()
    fs.writeFileSync(
      path.join(m.home, '.koloft', 'm-1', ENSURE_CODEX_FILE),
      AN_INSTALL_OF_A_VERSION
    )
    fs.writeFileSync(path.join(m.home, 'codex-of-a-version'), A_CODEX_OF_A_VERSION)
    fs.mkdirSync(path.join(m.home, '.koloft', 'tabs'))
    return m
  }

  const servers = (m: Machine): string => path.join(m.home, '.koloft', 'cx', 'i')
  const turn = (m: Machine): string => path.join(m.home, '.koloft', 'codex-cli.turn')
  const mark = (m: Machine, name: string): void => fs.writeFileSync(path.join(m.home, name), '')

  const run = (m: Machine, command: string, input = ''): TabStart => {
    const child = spawn('/bin/sh', ['-c', command], {
      env: { PATH: '/usr/bin:/bin', HOME: m.home },
      detached: true
    })
    stops.unshift(() => killed(-child.pid!))
    let said = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => (said += String(d)))
    child.stdin.end(input)
    return {
      pid: child.pid!,
      said: () => said,
      ended: new Promise((resolve) => child.on('exit', resolve))
    }
  }

  const killed = (pid: number): void => {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {}
  }

  const serverPid = (m: Machine, tab: string): number => Number(read(servers(m), `${tab}.pid`))

  const tabOn = (m: Machine, tab: string, version: string): void => {
    fs.writeFileSync(
      path.join(m.home, '.koloft', 'tabs', `${tab}.sh`),
      codexTabScript({
        tabId: tab,
        serverKey: tab,
        keeperRestMs: KEEPER_REST_MS,
        instance: 'i',
        machineName: 'm-1',
        version,
        knownBadVersions: [],
        cwd: m.cwd,
        trust: [],
        env: {},
        config: [],
        hookTrust: [],
        agentTools: false,
        browserControl: false,
        docsSkill: false,
        loginPath: '/usr/bin'
      })
    )
    stops.unshift(() => {
      if (fs.existsSync(path.join(servers(m), `${tab}.pid`))) killed(serverPid(m, tab))
    })
  }

  const opens = (m: Machine, tab: string, before = ''): TabStart =>
    run(m, `${before}exec sh "$HOME/.koloft/tabs/${tab}.sh" start`)

  const happened = (m: Machine): string[] => {
    const file = path.join(m.home, 'what-happened')
    return fs.existsSync(file) ? read(file).trim().split('\n') : []
  }
  const timesItSaidItGoesNext = (tab: TabStart): number =>
    tab.said().match(SAYS_IT_GOES_NEXT)?.length ?? 0

  const runsItsOwn = (m: Machine, tab: string, version: string): void => {
    expect(processAlive(serverPid(m, tab))).toBe(true)
    expect(read(servers(m), `${tab}.sock.version`)).toBe(`${version}\n`)
  }
  const oneAfterTheOther = (first: string, second: string): string[] =>
    [first, second].flatMap((version) => [`installs ${version}`, `server up ${version}`])
  const eachRunsItsOwnAndWentInTurn = (m: Machine): void => {
    runsItsOwn(m, 'T1', OLDER)
    runsItsOwn(m, 'T2', NEWER)
    expect([oneAfterTheOther(OLDER, NEWER), oneAfterTheOther(NEWER, OLDER)]).toContainEqual(
      happened(m)
    )
  }

  const aTabThatHoldsTheOthersUp = async (
    m: Machine,
    tab: string,
    v: string
  ): Promise<TabStart> => {
    mark(m, `install-${v}-hangs`)
    const itsStart = opens(m, tab)
    await vi.waitFor(() => expect(happened(m)).toEqual([`installs ${v}`]), { timeout: 10_000 })
    return itsStart
  }
  const goesNext = (tab: TabStart): Promise<void> =>
    vi.waitFor(() => expect(timesItSaidItGoesNext(tab)).toBe(1), { timeout: 10_000 })

  it('each end up with a running server of their own version, one after the other, also when both servers are killed and both tabs start theirs again at once', async () => {
    const machines = Array.from({ length: 4 }, machineOfTwoVersions)
    for (const m of machines) {
      tabOn(m, 'T1', OLDER)
      tabOn(m, 'T2', NEWER)
    }
    const opened = machines.flatMap((m) => [opens(m, 'T1'), opens(m, 'T2')])
    expect(await Promise.all(opened.map((tab) => tab.ended))).toEqual(opened.map(() => 0))
    machines.forEach(eachRunsItsOwnAndWentInTurn)

    for (const m of machines) {
      for (const tab of ['T1', 'T2']) killed(serverPid(m, tab))
      fs.rmSync(path.join(m.home, 'what-happened'))
    }
    const again = machines.flatMap((m) =>
      ['T1', 'T2'].map((tab) => run(m, startTheTabServerAgainCmd(tab), 'pass\n'))
    )
    expect(await Promise.all(again.map((tab) => tab.ended))).toEqual(again.map(() => 0))
    machines.forEach(eachRunsItsOwnAndWentInTurn)
  }, 60_000)

  it('the second waits as long as the first one takes, and says once, in its own terminal only, that another tab is starting and it goes next', async () => {
    const m = machineOfTwoVersions()
    tabOn(m, 'T1', OLDER)
    tabOn(m, 'T2', NEWER)
    const first = await aTabThatHoldsTheOthersUp(m, 'T1', OLDER)
    const second = opens(m, 'T2')
    await goesNext(second)
    await new Promise((resolve) => setTimeout(resolve, A_WAITING_TAB_LOOKED_SEVERAL_TIMES_MS))
    expect(happened(m)).toEqual([`installs ${OLDER}`])
    fs.rmSync(path.join(m.home, `install-${OLDER}-hangs`))
    expect(await Promise.all([first.ended, second.ended])).toEqual([0, 0])
    expect(happened(m)).toEqual(oneAfterTheOther(OLDER, NEWER))
    expect([first, second].map(timesItSaidItGoesNext)).toEqual([0, 1])
  }, 30_000)

  it.each([
    ['its install fails', `install-${OLDER}-fails`, 4],
    ['its server does not come up', `server-${OLDER}-dies`, 5]
  ])(
    'the next one goes on when the start of the one before it fails because %s, and the failed one still ends with its own exit code',
    async (_, whatGoesWrong, code) => {
      const m = machineOfTwoVersions()
      tabOn(m, 'T1', OLDER)
      tabOn(m, 'T2', NEWER)
      const first = await aTabThatHoldsTheOthersUp(m, 'T1', OLDER)
      const second = opens(m, 'T2')
      await goesNext(second)
      mark(m, whatGoesWrong)
      fs.rmSync(path.join(m.home, `install-${OLDER}-hangs`))
      expect(await Promise.all([first.ended, second.ended])).toEqual([code, 0])
      runsItsOwn(m, 'T2', NEWER)
    },
    30_000
  )

  it('one that already waits goes on once the start before it is killed in the middle', async () => {
    const m = machineOfTwoVersions()
    tabOn(m, 'T1', OLDER)
    tabOn(m, 'T2', NEWER)
    const first = await aTabThatHoldsTheOthersUp(m, 'T1', OLDER)
    const second = opens(m, 'T2')
    await goesNext(second)
    killed(-first.pid)
    expect(await second.ended).toBe(0)
    runsItsOwn(m, 'T2', NEWER)
  }, 30_000)

  it.each([
    ['belongs to no program now', async () => String(await deadPid()), ''],
    [
      'now belongs to some other program',
      async () => {
        const other = spawn('/bin/sleep', ['600'], { stdio: 'ignore' })
        stops.push(() => void other.kill('SIGKILL'))
        return String(other.pid)
      },
      ''
    ],
    [
      'the machine gave, after it restarted, to the very tab that starts now',
      async () => 'nobody',
      'ln -sfn $$ "$HOME/.koloft/codex-cli.turn"; '
    ]
  ])(
    'what a start cut off by a restart left behind holds nobody up when its process number %s',
    async (_, numberLeft, asItStarts) => {
      const m = machineOfTwoVersions()
      tabOn(m, 'T1', OLDER)
      fs.symlinkSync(await numberLeft(), turn(m))
      const tab = opens(m, 'T1', asItStarts)
      await vi.waitFor(() => expect(happened(m)).toContain(`server up ${OLDER}`), {
        timeout: A_TAB_THAT_WAITS_FOR_NOBODY_IS_UP_WITHIN_MS
      })
      expect(await tab.ended).toBe(0)
      expect(timesItSaidItGoesNext(tab)).toBe(0)
      runsItsOwn(m, 'T1', OLDER)
    },
    30_000
  )

  const deadPid = async (): Promise<number> => {
    const gone = spawn('/usr/bin/true', { stdio: 'ignore' })
    await new Promise((resolve) => gone.on('exit', resolve))
    return gone.pid!
  }

  it('still go one after the other when a restart of the machine cut a start off and left its turn behind', async () => {
    const left = String(await deadPid())
    const machines = Array.from({ length: 12 }, machineOfTwoVersions)
    for (const m of machines) {
      tabOn(m, 'T1', OLDER)
      tabOn(m, 'T2', NEWER)
      fs.symlinkSync(left, turn(m))
    }
    const opened = machines.flatMap((m) => [opens(m, 'T1'), opens(m, 'T2')])
    const codes = await Promise.all(opened.map((tab) => tab.ended))
    const notInTurn = machines
      .map(happened)
      .filter((events) => events[1] !== events[0]!.replace('installs', 'server up'))
    expect(notInTurn).toEqual([])
    expect(codes).toEqual(opened.map(() => 0))
    machines.forEach(eachRunsItsOwnAndWentInTurn)
  }, 60_000)

  it('one whose server already runs does not wait for the one that is starting', async () => {
    const m = machineOfTwoVersions()
    tabOn(m, 'T1', OLDER)
    tabOn(m, 'T2', NEWER)
    expect(await opens(m, 'T2').ended).toBe(0)
    fs.rmSync(path.join(m.home, 'what-happened'))
    await aTabThatHoldsTheOthersUp(m, 'T1', OLDER)
    const joins = opens(m, 'T2')
    const startsAgain = run(m, startTheTabServerAgainCmd('T2'), 'pass\n')
    expect(await Promise.all([joins.ended, startsAgain.ended])).toEqual([
      0,
      THE_SERVER_STILL_RUNS_EXIT
    ])
    expect([joins, startsAgain].map(timesItSaidItGoesNext)).toEqual([0, 0])
    expect(happened(m)).toEqual([`installs ${OLDER}`])
  }, 30_000)

  it.each([
    ['is opened', (m: Machine) => opens(m, 'T1'), 0],
    [
      'has its server started again',
      (m: Machine) => run(m, startTheTabServerAgainCmd('T1'), 'pass\n'),
      THE_SERVER_STILL_RUNS_EXIT
    ]
  ])(
    'one that %s while a start of that very tab is still under way joins the server of that start, and one server is left running, not two',
    async (_, startsOnceMore, code) => {
      const m = machineOfTwoVersions()
      tabOn(m, 'T1', OLDER)
      const first = await aTabThatHoldsTheOthersUp(m, 'T1', OLDER)
      const second = startsOnceMore(m)
      await new Promise((resolve) => setTimeout(resolve, A_WAITING_TAB_LOOKED_SEVERAL_TIMES_MS))
      fs.rmSync(path.join(m.home, `install-${OLDER}-hangs`))
      expect(await Promise.all([first.ended, second.ended])).toEqual([0, code])
      expect(happened(m)).toEqual([`installs ${OLDER}`, `server up ${OLDER}`])
      runsItsOwn(m, 'T1', OLDER)
    },
    30_000
  )

  it.each([
    ['nothing is there yet', false],
    ['a start cut off by a restart left its turn there', true]
  ])(
    'one goes on after a moment, and its server comes up, where the turn cannot be taken because the folder cannot be written and %s',
    async (_, aTurnWasLeft) => {
      const m = machineOfTwoVersions()
      tabOn(m, 'T1', OLDER)
      tabOn(m, 'T2', NEWER)
      expect(await opens(m, 'T1').ended).toBe(0)
      if (aTurnWasLeft) fs.symlinkSync(String(await deadPid()), turn(m))
      fs.chmodSync(path.join(m.home, '.koloft'), 0o500)
      stops.unshift(() => fs.chmodSync(path.join(m.home, '.koloft'), 0o700))
      const tab = opens(m, 'T2')
      await vi.waitFor(() => expect(happened(m)).toContain(`server up ${NEWER}`), {
        timeout: A_TAB_THAT_WAITS_FOR_NOBODY_IS_UP_WITHIN_MS
      })
      expect(await tab.ended).toBe(0)
      runsItsOwn(m, 'T2', NEWER)
    },
    30_000
  )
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

  // ADR-0067
  it('a tab for which no good Codex installs, on a machine that has only one the list calls bad, opens on that one and says it has a known problem', async () => {
    const m = aMachine()
    fs.writeFileSync(path.join(m.home, '.koloft', 'm-1', ENSURE_CODEX_FILE), ENSURE_CODEX_SH)
    const BAD = '0.178.0'
    fs.writeFileSync(
      path.join(m.home, '.koloft', 'codex-cli', 'bin', 'codex'),
      `#!/bin/sh\n[ "$1" = --version ] && { echo codex-cli ${BAD}; exit 0; }\n${A_CODEX_WHOSE_TAB_SERVER_STAYS_UP}`
    )
    const bin = path.join(m.home, '.local', 'bin')
    fs.mkdirSync(bin, { recursive: true })
    const onTheMachine = { npm: 'exit 1', gh: 'exit 0', node: 'echo v22.12.0' }
    for (const [name, does] of Object.entries(onTheMachine))
      fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${does}\n`, { mode: 0o755 })
    const given = { version: '0.180.0', knownBadVersions: ['0.170.0', BAD] }
    expect(await start(m, 'a tab', 'T', undefined, { given })).toBe(0)
    expect(read(m.home, 'start-T.said')).toMatch(new RegExp(`${BAD} has a known problem`))
  })
})

const asTheScreenSentIt: MachineUpstreamOptions['beforeAThreadOpens'] = async (_method, params) =>
  params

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
        beforeAThreadOpens: asTheScreenSentIt,
        rejoined: () => {},
        stopServer: async () => {},
        startServerAgain: noServerDiesHere,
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
        threadOnScreen: () => undefined,
        newThreadsRunWith: {},
        beforeAThreadOpens: asTheScreenSentIt,
        rejoined: () => {},
        stopServer: async () => {},
        startServerAgain: noServerDiesHere,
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
        threadOnScreen: () => 'thread-1',
        newThreadsRunWith: {},
        beforeAThreadOpens: asTheScreenSentIt,
        rejoined: () => {},
        stopServer: async () => {},
        startServerAgain: noServerDiesHere,
        maxFrameBytes: 1 << 20,
        report: () => {},
        ...more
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
    expect.objectContaining({
      method: 'thread/resume',
      params: expect.objectContaining({ threadId: 'thread-1' })
    }),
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

  type AnswersAResume = (id: unknown, sayInOneChunk: (...frames: Frame[]) => void) => void

  const opened = (id: unknown, threadId: string, status: 'active' | 'idle'): Frame => ({
    id,
    result: { thread: { id: threadId, status: { type: status }, turns: [] } }
  })

  async function listenAt(
    sock: string,
    { goneAt, answersAResume }: { goneAt?: string; answersAResume?: AnswersAResume } = {}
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
    const inOneChunk =
      (ws: WebSocket, socket: Socket) =>
      (...frames: Frame[]): void => {
        socket.cork()
        for (const frame of frames) ws.send(JSON.stringify(frame))
        socket.uncork()
      }
    wss.on('connection', (ws, { socket }) =>
      ws.on('message', (data) => {
        const frame = JSON.parse(String(data)) as Frame
        got.push(frame)
        if (goneAt && frame.method === goneAt) return gone()
        if (answersAResume && frame.method === 'thread/resume')
          return answersAResume(frame.id, inOneChunk(ws, socket))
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
    replaced: TurnOfAReplacedServer[]
    toTui: Frame[]
    sock: string
    first: ListeningServer
    write(frame: Frame): void
  }

  // CODEX§34
  const pingsComeWithoutTheirWait = (): void => {
    const everyWhile = setInterval
    const stopIt = clearInterval
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const running = everyWhile(() => vi.advanceTimersByTime(NOTICED_BY_ITSELF_WITHIN_MS), 200)
    stops.push(() => {
      stopIt(running)
      vi.useRealTimers()
    })
  }

  async function aRelayToAServerOnTheMachine({
    startServerAgain = noServerDiesHere,
    screenJoined = false,
    openThreadId,
    answersAResume,
    line,
    newThreadsRunWith = {},
    beforeAThreadOpens = asTheScreenSentIt
  }: {
    startServerAgain?: (sock: string) => Promise<ServerStartedAgain>
    screenJoined?: boolean
    openThreadId?: string
    answersAResume?: AnswersAResume
    line?: (sock: string) => ChildProcessWithoutNullStreams
    newThreadsRunWith?: MachineUpstreamOptions['newThreadsRunWith']
    beforeAThreadOpens?: MachineUpstreamOptions['beforeAThreadOpens']
  } = {}): Promise<ARelay> {
    pingsComeWithoutTheirWait()
    const sock = path.join(tempFolderGoneAfterTheTest('kcm-again-'), 's.sock')
    const opensALine = line ?? aFakeCodexProxyTo(tempFolderGoneAfterTheTest('kcm-home-'))
    const first = await listenAt(sock, { answersAResume })
    const errors: Error[] = []
    const replaced: TurnOfAReplacedServer[] = []
    const toTui: Frame[] = []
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
        threadOnScreen: () => openThreadId,
        newThreadsRunWith,
        beforeAThreadOpens,
        rejoined: () => {},
        stopServer: async () => {},
        startServerAgain: () => {
          startedAgain++
          return startServerAgain(sock)
        },
        maxFrameBytes: 1 << 20,
        report: () => {}
      },
      ({ parse }) => toTui.push(parse()),
      (error) => errors.push(error),
      (itsTurn) => replaced.push(itsTurn)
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
      replaced,
      toTui,
      sock,
      first,
      write: (frame) => upstream.write(JSON.stringify(frame))
    }
  }

  async function aTabWhoseServerTheKeeperStopped(
    startServerAgain: (sock: string) => Promise<ServerStartedAgain>,
    screenJoined = false,
    openThreadId?: string,
    newThreadsRunWith?: MachineUpstreamOptions['newThreadsRunWith']
  ): Promise<ARelay> {
    const tab = await aRelayToAServerOnTheMachine({
      startServerAgain,
      screenJoined,
      openThreadId,
      newThreadsRunWith
    })
    tab.first.gone()
    return tab
  }

  const SETTLED = { approval: 'on-request', approver: 'user', sandbox: 'read-only' } as const
  const NAMES_NO_PERMISSION = {
    approvalPolicy: null,
    approvalsReviewer: null,
    sandbox: null,
    permissions: null
  }
  const AS_A_NEW_TAB = {
    approvalPolicy: 'on-request',
    approvalsReviewer: 'user',
    sandbox: 'read-only',
    permissions: null
  }
  const PICKED_WITH_PERMISSIONS = {
    approvalPolicy: 'never',
    approvalsReviewer: 'auto_review',
    sandbox: null,
    permissions: ':danger-full-access'
  }
  const NAMED_BY_AN_OLDER_SCREEN = {
    approvalPolicy: 'never',
    approvalsReviewer: 'auto_review',
    sandbox: 'danger-full-access'
  }
  const TITLE_THREAD = { ...NAMES_NO_PERMISSION, ephemeral: true }

  // ADR-0065 CODEX§11
  it.each([
    [
      'gives the approval, who answers it and the sandbox a new tab there gets to every new conversation whose thread/start names none of them, the second /new of a resumed tab too',
      [
        ['thread/start', NAMES_NO_PERMISSION],
        ['thread/start', NAMES_NO_PERMISSION]
      ],
      [AS_A_NEW_TAB, AS_A_NEW_TAB]
    ],
    [
      'leaves a new conversation the permission the person picked with /permissions, and adds no sandbox beside it, as Codex refuses the two together',
      [['thread/start', PICKED_WITH_PERMISSIONS]],
      [PICKED_WITH_PERMISSIONS]
    ],
    [
      'leaves a new conversation the approval, who answers it and the sandbox Codex’s screen names, as an older Codex always does',
      [['thread/start', NAMED_BY_AN_OLDER_SCREEN]],
      [NAMED_BY_AN_OLDER_SCREEN]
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
      newThreadsRunWith: SETTLED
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

  const slashNew = (id: string, named: Frame = NAMES_NO_PERMISSION): Frame => ({
    id,
    method: 'thread/start',
    params: named
  })
  const whatTheNextServerGetsFromATabWithANewHeldMeanwhile = async (
    ...typedThen: Frame[]
  ): Promise<Frame[]> => {
    let again: ListeningServer | undefined
    const tab: ARelay = await aTabWhoseServerTheKeeperStopped(
      async (sock) => {
        tab.write(slashNew('held'))
        again = await listenAt(sock)
        return 'started'
      },
      true,
      'thread-1',
      SETTLED
    )
    const arrived = (id: unknown): boolean => !!again?.got.some((frame) => frame.id === id)
    await vi.waitFor(() => expect(arrived('held')).toBe(true), {
      timeout: A_RECONNECT_AND_ITS_START_MS
    })
    for (const frame of [...typedThen, TYPED_AFTER_THE_NEW_LINE]) tab.write(frame)
    await vi.waitFor(() => expect(arrived(TYPED_AFTER_THE_NEW_LINE.id)).toBe(true))
    expect(tab.errors).toEqual([])
    return again!.got
  }

  // ADR-0065 CODEX§11 CODEX§34
  it('gives the approval, who answers it and the sandbox a new tab there gets to a /new typed while its server is being started again, which arrives once, and to one typed after that; one whose screen names its own keeps them', async () => {
    const got = await whatTheNextServerGetsFromATabWithANewHeldMeanwhile(
      slashNew('later'),
      slashNew('named', NAMED_BY_AN_OLDER_SCREEN)
    )
    expect(got.filter(({ method }) => method === 'thread/start')).toEqual([
      slashNew('held', AS_A_NEW_TAB),
      slashNew('later', AS_A_NEW_TAB),
      slashNew('named', NAMED_BY_AN_OLDER_SCREEN)
    ])
  }, 15_000)

  // ADR-0065 CODEX§11 CODEX§34
  it('names no permission in anything Koloft itself sends to bring the conversation on screen back on the server started again, so that conversation keeps what it had', async () => {
    const got = await whatTheNextServerGetsFromATabWithANewHeldMeanwhile()
    const koloftsOwn = got.slice(
      0,
      got.findIndex(({ id }) => id === 'held')
    )
    expect(koloftsOwn.map(({ method }) => method)).toEqual([
      'initialize',
      'initialized',
      'thread/resume'
    ])
    expect(JSON.stringify(koloftsOwn)).not.toMatch(
      /"(approvalPolicy|approvalsReviewer|sandbox|permissions)"/
    )
  }, 15_000)

  // ADR-0069 CODEX§11
  it.each([
    { comesBackTo: 'the same server', looks: 0 },
    { comesBackTo: 'a server started again', looks: 1 }
  ])(
    'when the line drops and comes back to $comesBackTo, Koloft looks at the project of the conversation on screen $looks times before it opens it there again',
    async ({ comesBackTo, looks }) => {
      const looked: string[] = []
      const held = { developerInstructions: 'held back' }
      let again: ListeningServer | undefined
      const tab = await aRelayToAServerOnTheMachine({
        screenJoined: true,
        openThreadId: 'thread-1',
        beforeAThreadOpens: async (method, params) => {
          looked.push(method)
          return { ...params, ...held }
        },
        startServerAgain: async (sock) => {
          again = await listenAt(sock)
          return 'started'
        }
      })
      if (comesBackTo === 'the same server') tab.lines()[0].kill('SIGKILL')
      else tab.first.gone()
      const resumed = (): Frame | undefined =>
        (again ?? tab.first).got.find((frame) => frame.method === 'thread/resume')
      await vi.waitFor(() => expect(resumed()).toBeDefined(), {
        timeout: A_RECONNECT_AND_ITS_START_MS
      })
      expect(looked).toEqual(Array(looks).fill('thread/resume'))
      expect(resumed()!.params).toMatchObject({ threadId: 'thread-1', ...(looks && held) })
      expect(tab.errors).toEqual([])
    },
    15_000
  )

  it('fails the tab with “Codex on the machine is no longer running” when its tab script fails to start the server again', async () => {
    const tab = await aTabWhoseServerTheKeeperStopped(async () => ({ failed: '' }))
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
    ['nothing listens there after it', undefined],
    ['the server it started goes before it answers the screen’s rejoin', 'initialize'],
    ['the server it started goes before it has the screen’s thread open', 'thread/resume']
  ])(
    'starts the server again once per lost connection: a start after which %s is not tried again, and the tab fails',
    async (_after, goneAt) => {
      const tab = await aTabWhoseServerTheKeeperStopped(
        async (sock) => {
          if (goneAt) await listenAt(sock, { goneAt })
          return 'started'
        },
        true,
        'thread-1'
      )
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

  // CODEX§17 CODEX§34
  it('says a turn was cut off when the server dies in a turn that started right behind its answer that the thread was idle, both in one chunk, as a message waiting in the thread starts one', async () => {
    const tab = await aRelayToAServerOnTheMachine({
      startServerAgain: async (sock) => {
        await listenAt(sock)
        return 'started'
      },
      screenJoined: true,
      openThreadId: 'thread-1',
      answersAResume: (id, sayInOneChunk) =>
        sayInOneChunk(opened(id, 'thread-1', 'idle'), {
          method: 'turn/started',
          params: { threadId: 'thread-1' }
        })
    })
    tab.lines()[0].kill('SIGKILL')
    await vi.waitFor(
      () => expect(tab.toTui.map((frame) => frame.method)).toContain('turn/started'),
      { timeout: A_RECONNECT_AND_ITS_START_MS }
    )
    tab.first.gone()
    await vi.waitFor(() => expect(tab.replaced).toEqual(['cut off']), {
      timeout: A_RECONNECT_AND_ITS_START_MS
    })
    expect(tab.errors).toEqual([])
  }, 20_000)

  // CODEX§34
  it('says a turn was cut off when the server dies in a turn that started before the one ahead of it on the same thread ended', async () => {
    const turn = (method: string, id: string): Frame => ({
      method,
      params: { threadId: 'thread-1', turn: { id } }
    })
    const tab = await aRelayToAServerOnTheMachine({
      startServerAgain: async (sock) => {
        await listenAt(sock)
        return 'started'
      },
      screenJoined: true,
      openThreadId: 'thread-1',
      answersAResume: (id, sayInOneChunk) =>
        sayInOneChunk(
          opened(id, 'thread-1', 'idle'),
          turn('turn/started', 'ahead'),
          turn('turn/started', 'next'),
          turn('turn/completed', 'ahead')
        )
    })
    tab.write({ id: 2, method: 'thread/resume', params: { threadId: 'thread-1' } })
    await vi.waitFor(() =>
      expect(tab.toTui.map((frame) => frame.method)).toContain('turn/completed')
    )
    tab.first.gone()
    await vi.waitFor(() => expect(tab.replaced).toEqual(['cut off']), {
      timeout: A_RECONNECT_AND_ITS_START_MS
    })
    expect(tab.errors).toEqual([])
  }, 20_000)

  // ADR-0039
  it('starts the server again once it is really gone when the first start found it still running on its way out, and has the held prompt answered once', async () => {
    let again: ListeningServer | undefined
    let asked = 0
    const tab = await aRelayToAServerOnTheMachine({
      startServerAgain: async (sock) => {
        if (++asked === 1) return 'still-runs'
        again = await listenAt(sock, {
          answersAResume: (id, sayInOneChunk) => sayInOneChunk(opened(id, 'thread-1', 'idle'))
        })
        return 'started'
      },
      screenJoined: true,
      openThreadId: 'thread-1'
    })
    tab.first.gone()
    tab.write(promptTypedIn('thread-1'))
    await vi.waitFor(() => expect(answersToThePrompt(tab)).toHaveLength(1), {
      timeout: TWO_RECONNECTS_AND_THEIR_STARTS_MS
    })
    expect(again?.got.filter((frame) => frame.method === 'turn/start')).toHaveLength(1)
    expect(tab.startedAgain()).toBe(2)
    expect(tab.errors).toEqual([])
  }, 30_000)

  // ADR-0039
  it('fails the tab with “Codex on the machine is no longer running”, and stops trying, when every start finds the server still running and yet no line reaches it', async () => {
    const tab = await aTabWhoseServerTheKeeperStopped(async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
      return 'still-runs'
    }, true)
    await vi.waitFor(() => expect(tab.errors).toHaveLength(1), {
      timeout: TWO_RECONNECTS_AND_THEIR_STARTS_MS
    })
    expect(tab.errors[0].message).toMatch(/^Codex on the machine is no longer running/)
    const lines = tab.lines().length
    vi.advanceTimersByTime(LONGER_THAN_ANY_OTHER_ANSWER_MS)
    expect(tab.lines()).toHaveLength(lines)
  }, 30_000)

  const promptTypedIn = (threadId: string): Frame => ({
    id: 'prompt',
    method: 'turn/start',
    params: {
      threadId,
      clientUserMessageId: 'typed-after',
      input: [{ type: 'text', text: 'after' }]
    }
  })
  const answersToThePrompt = (tab: ARelay): Frame[] =>
    tab.toTui.filter((frame) => frame.id === 'prompt')

  const LEFT_AT_WORK = 'thread-left-at-work'
  const ON_SCREEN = 'thread-on-screen'
  const aTabThatLeftAThreadAtWork = async (
    statusOnScreen: 'active' | 'idle',
    answeredLast: typeof LEFT_AT_WORK | typeof ON_SCREEN
  ): Promise<{ tab: ARelay; again: () => ListeningServer | undefined }> => {
    let again: ListeningServer | undefined
    const asked: unknown[] = []
    const tab = await aRelayToAServerOnTheMachine({
      startServerAgain: async (sock) => {
        again = await listenAt(sock, {
          answersAResume: (id, sayInOneChunk) => sayInOneChunk(opened(id, ON_SCREEN, 'idle'))
        })
        return 'started'
      },
      screenJoined: true,
      openThreadId: ON_SCREEN,
      answersAResume: (id, sayInOneChunk) => {
        if (asked.push(id) < 2) return
        const answers = [
          opened(asked[0], ON_SCREEN, statusOnScreen),
          opened(asked[1], LEFT_AT_WORK, 'active')
        ]
        sayInOneChunk(...(answeredLast === ON_SCREEN ? answers.reverse() : answers))
      }
    })
    tab.write({ id: 2, method: 'thread/resume', params: { threadId: ON_SCREEN } })
    tab.write({
      id: 3,
      method: 'thread/resume',
      params: { threadId: LEFT_AT_WORK, excludeTurns: true }
    })
    await vi.waitFor(() =>
      expect(tab.toTui.map((frame) => frame.id)).toEqual(expect.arrayContaining([2, 3]))
    )
    return { tab, again: () => again }
  }

  // CODEX§21 CODEX§34
  it('says no turn ran when the server dies under an idle thread on screen while one the tab left with /new was still at work, so the prompt typed then is answered once on the same screen', async () => {
    const { tab, again } = await aTabThatLeftAThreadAtWork('idle', LEFT_AT_WORK)
    tab.first.gone()
    tab.write(promptTypedIn(ON_SCREEN))
    await vi.waitFor(() => expect(answersToThePrompt(tab)).toHaveLength(1), {
      timeout: A_RECONNECT_AND_ITS_START_MS
    })
    expect(again()?.got.filter((frame) => frame.method === 'turn/start')).toHaveLength(1)
    expect(tab.replaced).toEqual(['none'])
    expect(tab.errors).toEqual([])
  }, 20_000)

  // CODEX§21 CODEX§34
  it.each([
    ['before', LEFT_AT_WORK],
    ['after', ON_SCREEN]
  ] as const)(
    'says a turn was cut off when the server dies in a turn of the thread on screen, though the screen’s answer that it runs came %s the one that a thread the tab left with /new is at work too',
    async (_when, answeredLast) => {
      const { tab } = await aTabThatLeftAThreadAtWork('active', answeredLast)
      tab.first.gone()
      await vi.waitFor(() => expect(tab.replaced).toEqual(['cut off']), {
        timeout: A_RECONNECT_AND_ITS_START_MS
      })
      expect(tab.errors).toEqual([])
    },
    20_000
  )
})

interface TabThere {
  upstream: MachineCodexUpstream
  threadId: string
  openedAs: string
  replaced: TurnOfAReplacedServer[]
  errors: string[]
  servers(): number[]
  killTheServer(): Promise<void>
  joinAScreen(): Promise<void>
  resumeOnTheScreen(): Promise<Frame>
  type(text: string): void
  turnsStarted(): number
  turnsEnded(): number
  timesItWasBackOnItsThread(): number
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
const A_KEEPER_THAT_ONLY_SAYS_IT_IS_THERE =
  "require('fs').writeFileSync(process.argv[2] + '.keeper', String(process.pid))\n"
const PASS = 'the-pass-of-this-tab'
const WORDS_KOLOFT_SENT = '(From Koloft:) the task\n'
const startThere = (m: Machine): Promise<BytesResult> =>
  runThere(m, 'sh "$HOME/.koloft/tabs/T.sh" start')
const startAgainThere = async (m: Machine): Promise<ServerStartedAgain> => {
  const { code, stdout } = await runThere(m, startTheTabServerAgainCmd('T'), `${PASS}\n`)
  if (code === THE_SERVER_STILL_RUNS_EXIT) return 'still-runs'
  return code === 0 ? 'started' : { failed: stdout.toString() }
}

function aMachineWithATab(codex = `#!/bin/sh\n${RUN_THE_FAKE}`): Machine {
  const m = aMachine()
  codexThereIs(m, codex)
  fs.writeFileSync(
    path.join(m.home, '.koloft', 'm-1', KEEPER_FILE),
    A_KEEPER_THAT_ONLY_SAYS_IT_IS_THERE
  )
  const tabs = path.join(m.home, '.koloft', 'tabs')
  fs.mkdirSync(tabs, { recursive: true })
  fs.writeFileSync(
    path.join(tabs, 'T.sh'),
    codexTabScript({
      tabId: 'T',
      serverKey: 'T',
      keeperRestMs: KEEPER_REST_MS,
      instance: 'i',
      machineName: 'm-1',
      version: '1.0.0',
      knownBadVersions: [],
      cwd: m.cwd,
      trust: [],
      env: {},
      config: [],
      hookTrust: [],
      agentTools: false,
      browserControl: false,
      docsSkill: false,
      loginPath: '/usr/bin',
      ownerWords: 'handed over as the tab started',
      sentWords: WORDS_KOLOFT_SENT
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
  options: Partial<MachineUpstreamOptions> = {},
  threadOfAServerKeptThere?: string
): Promise<TabThere> {
  if (!threadOfAServerKeptThere) expect((await startThere(m)).code).toBe(0)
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
  const replaced: TurnOfAReplacedServer[] = []
  const errors: string[] = []
  let threadId: string | undefined
  let timesRejoined = 0
  let lastId = 0
  const upstream = new MachineCodexUpstream(
    {
      connect: () => lineTo(m),
      login: { params: async () => undefined, refreshed: async () => ({}) },
      macCwd: '/Users/someone',
      machineCwd: () => m.cwd,
      threadOnScreen: () => threadId,
      newThreadsRunWith: {},
      beforeAThreadOpens: asTheScreenSentIt,
      rejoined: () => void timesRejoined++,
      startServerAgain: () => startAgainThere(m),
      stopServer,
      maxFrameBytes: 1 << 20,
      report: () => {},
      ...options
    },
    ({ parse }) => toTui.push(parse()),
    (error) => errors.push(error.message),
    (itsTurn) => replaced.push(itsTurn)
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
  const opened = await (threadOfAServerKeptThere
    ? ask('thread/resume', { threadId: threadOfAServerKeptThere, excludeTurns: true })
    : ask('thread/start', { cwd: m.cwd }))
  const { thread } = opened.result as { thread: { id: string; status: { type: string } } }
  threadId = thread.id
  const servers = (): number[] =>
    log<{ pid: number }>('fake-codex-server-calls.jsonl').map((call) => call.pid)
  return {
    upstream,
    threadId,
    openedAs: thread.status.type,
    replaced,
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
    turnsEnded: () => toTui.filter((f) => f.method === 'turn/completed').length,
    timesItWasBackOnItsThread: () => timesRejoined,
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

const NEVER_REPLACED: TurnOfAReplacedServer[] = []
const LONGER_THAN_ANY_OTHER_ANSWER_MS = 60_000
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
    await vi.waitFor(() => expect(tab.turnsEnded()).toBe(1), { timeout: 10_000 })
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
    expect(tab.replaced).toEqual(['none'])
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
    expect(tab.replaced).toEqual(['none'])
    expect(tab.errors).toEqual([])
  }, 30_000)

  it('says a turn was cut off when one was running, and the screen that then joins again finds the thread idle on the new server, which answers its next prompt', async () => {
    const { tab } = await aTabWithATurnBehindIt()
    tab.type('hold this turn')
    await vi.waitFor(() => expect(tab.turnsStarted()).toBe(2))
    await tab.killTheServer()
    passTime()
    await vi.waitFor(
      () => expect(tab.replaced).toEqual(['cut off']),
      A_REPLACED_SERVER_ANSWERS_WITHIN
    )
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

  // CODEX§47
  it('says a turn was cut off, too, when the turn ran before this screen opened the thread, as in a tab that joins a server kept from before a Koloft restart, and the screen that joins again gets its next prompt answered', async () => {
    const { m, tab: beforeTheRestart } = await aTabWithATurnBehindIt(() => ({
      stopServer: async () => {}
    }))
    beforeTheRestart.type('hold this turn')
    await vi.waitFor(() => expect(beforeTheRestart.turnsStarted()).toBe(2))
    await beforeTheRestart.upstream.stop()

    const tab = await anOpenTab(m, {}, beforeTheRestart.threadId)
    expect(tab.openedAs).toBe('active')
    expect(tab.turnsStarted()).toBe(0)
    await tab.killTheServer()
    passTime()
    await vi.waitFor(
      () => expect(tab.replaced).toEqual(['cut off']),
      A_REPLACED_SERVER_ANSWERS_WITHIN
    )
    tab.upstream.newScreen()
    await tab.joinAScreen()
    await tab.resumeOnTheScreen()
    tab.type('after')
    await vi.waitFor(() => expect(tab.answersTo('after')).toBe(1), A_REPLACED_SERVER_ANSWERS_WITHIN)
    expect(tab.errors).toEqual([])
  }, 30_000)

  const diesAndIsReplacedThreeTimes = async (tab: TabThere): Promise<void> => {
    for (let death = 1; death <= 3; death++) {
      await tab.killTheServer()
      passTime()
      await vi.waitFor(
        () => expect(tab.timesItWasBackOnItsThread()).toBe(death),
        A_REPLACED_SERVER_ANSWERS_WITHIN
      )
    }
    expect(tab.errors).toEqual([])
  }

  // ADR-0039
  it('does not count a server started again longer ago than a keeper lets one rest, so a tab whose server ended three times lives through the next night too', async () => {
    const { tab } = await aTabWithATurnBehindIt()
    await diesAndIsReplacedThreeTimes(tab)
    const now = Date.now
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + KEEPER_REST_MS)
    stops.unshift(() => clock.mockRestore())
    await tab.killTheServer()
    tab.type('after')
    await vi.waitFor(() => expect(tab.answersTo('after')).toBe(1), A_REPLACED_SERVER_ANSWERS_WITHIN)
    expect(tab.servers()).toHaveLength(5)
    expect(tab.errors).toEqual([])
  }, 60_000)

  it('replaces three servers for one tab, and at the fourth death says Codex on the machine is no longer running, with the last line the machine gave', async () => {
    const { tab } = await aTabWithATurnBehindIt()
    await diesAndIsReplacedThreeTimes(tab)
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

  it('says Codex on the machine is no longer running, with the last line Codex printed there, when the new server does not start', async () => {
    const { m, tab } = await aTabWithATurnBehindIt()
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
    expect(tab.replaced).toEqual(NEVER_REPLACED)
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
    let started: Promise<ServerStartedAgain> | undefined
    let closed: Promise<void> | undefined
    const opened = await aTabWithATurnBehindIt((m) => ({
      startServerAgain: () => {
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
    await vi.waitFor(() => expect(serversAliveOn(opened.m)).toBe(0))
    expect(tab.errors).toEqual([])
  }, 30_000)

  // PLATFORM§33
  it('tries again when the machine could not be reached for the start of the new server, and the prompt typed before that is still answered once', async () => {
    let startsTried = 0
    const { tab } = await aTabWithATurnBehindIt((m) => ({
      startServerAgain: async () => (++startsTried === 1 ? 'machine-unreached' : startAgainThere(m))
    }))
    await tab.killTheServer()
    tab.type('after')
    await vi.waitFor(() => expect(tab.answersTo('after')).toBe(1), A_REPLACED_SERVER_ANSWERS_WITHIN)
    expect(tab.timesTheMachineGot('turn/start', 'after')).toBe(1)
    expect(tab.replaced).toEqual(['none'])
    expect(tab.errors).toEqual([])
  }, 30_000)

  // PLATFORM§33
  it('says a turn was cut off, too, when the ssh line broke under the start of the new server after that server was up, so Koloft never heard that it started', async () => {
    let startsTried = 0
    const { tab } = await aTabWithATurnBehindIt((m) => ({
      startServerAgain: async () => {
        const started = await startAgainThere(m)
        return ++startsTried === 1 ? 'machine-unreached' : started
      }
    }))
    tab.type('hold this turn')
    await vi.waitFor(() => expect(tab.turnsStarted()).toBe(2))
    await tab.killTheServer()
    passTime()
    await vi.waitFor(
      () => expect(tab.timesTheMachineGot('thread/resume')).toBe(1),
      A_REPLACED_SERVER_ANSWERS_WITHIN
    )
    await vi.waitFor(() => expect(tab.replaced).toEqual(['cut off']))
    expect(tab.servers()).toHaveLength(2)
    expect(tab.errors).toEqual([])
  }, 30_000)

  const aShortTurnRunsAndEndsUnseen = async (
    { m, tab }: { m: Machine; tab: TabThere },
    asItRuns: () => void
  ): Promise<void> => {
    fs.writeFileSync(path.join(m.home, 'fake-codex-busy-ms'), '500')
    tab.type('/busy')
    await vi.waitFor(() => expect(tab.turnsStarted()).toBe(2))
    asItRuns()
    const thread = path.join(m.koloft, 'sessions', `${tab.threadId}.json`)
    await vi.waitFor(() => expect(JSON.parse(read(thread)).turns).toHaveLength(2), {
      timeout: 10_000
    })
    expect(tab.answersTo('/busy')).toBe(0)
  }

  // PLATFORM§33
  it('says a turn may have ended when the ssh line broke while it ran, as when the Mac sleeps, and the server was gone once the machine was reached again; the screen that joins again finds the thread idle and gets its next prompt answered', async () => {
    let macSleeps = false
    let line: ChildProcessWithoutNullStreams | undefined
    const opened = await aTabWithATurnBehindIt((m) => ({
      connect: () =>
        (line = macSleeps ? spawn('/bin/sh', ['-c', 'exit 255'], { stdio: 'pipe' }) : lineTo(m))
    }))
    const { tab } = opened
    await aShortTurnRunsAndEndsUnseen(opened, () => {
      macSleeps = true
      line!.kill('SIGKILL')
    })
    await tab.killTheServer()
    macSleeps = false
    await vi.waitFor(
      () => expect(tab.replaced).toEqual(['may have ended']),
      A_REPLACED_SERVER_ANSWERS_WITHIN
    )
    tab.upstream.newScreen()
    await tab.joinAScreen()
    expect(await tab.resumeOnTheScreen()).toMatchObject({
      result: { thread: { status: { type: 'idle' } } }
    })
    tab.type('after')
    await vi.waitFor(() => expect(tab.answersTo('after')).toBe(1), A_REPLACED_SERVER_ANSWERS_WITHIN)
    expect(tab.timesTheMachineGot('turn/start', '/busy')).toBe(1)
    expect(tab.errors).toEqual([])
  }, 30_000)

  it('says no turn ran when the last one ended while the screen was away, as the thread the screen then opened was idle, so the prompt typed after the server died is answered once on the same screen', async () => {
    const opened = await aTabWithATurnBehindIt()
    const { tab } = opened
    await aShortTurnRunsAndEndsUnseen(opened, () => tab.upstream.newScreen())
    await tab.joinAScreen()
    expect(await tab.resumeOnTheScreen()).toMatchObject({
      result: { thread: { status: { type: 'idle' } } }
    })
    await tab.killTheServer()
    tab.type('after')
    await vi.waitFor(() => expect(tab.answersTo('after')).toBe(1), A_REPLACED_SERVER_ANSWERS_WITHIN)
    expect(tab.replaced).toEqual(['none'])
    expect(tab.timesTheMachineGot('turn/start', 'after')).toBe(1)
    expect(tab.errors).toEqual([])
  }, 30_000)

  it('waits for a new server that takes longer to open a long thread than any other answer may, and then has the prompt typed meanwhile answered once', async () => {
    const { m, tab } = await aTabWithATurnBehindIt((m) => ({
      startServerAgain: () => {
        vi.useFakeTimers({
          toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout']
        })
        return startAgainThere(m)
      }
    }))
    fs.writeFileSync(path.join(m.home, 'fake-codex-delay'), '1500')
    await tab.killTheServer()
    tab.type('after')
    await vi.waitFor(
      () => expect(tab.timesTheMachineGot('thread/resume')).toBe(1),
      A_REPLACED_SERVER_ANSWERS_WITHIN
    )
    vi.advanceTimersByTime(LONGER_THAN_ANY_OTHER_ANSWER_MS)
    await vi.waitFor(() => expect(tab.answersTo('after')).toBe(1), A_REPLACED_SERVER_ANSWERS_WITHIN)
    expect(tab.timesTheMachineGot('turn/start', 'after')).toBe(1)
    expect(tab.errors).toEqual([])
  }, 30_000)

  // ADR-0039
  it('connects again and has the held prompt answered, with no new server and none reported, when the server it took for dead turns out to run: its script, told to start it again, says so, where a plain start of it is a success', async () => {
    let line: ChildProcessWithoutNullStreams | undefined
    let theNextLineEndsByItself = false
    const answers: ServerStartedAgain[] = []
    const { m, tab } = await aTabWithATurnBehindIt((m) => ({
      connect: () => {
        line = theNextLineEndsByItself
          ? spawn('/bin/sh', ['-c', 'exit 1'], { stdio: 'pipe' })
          : lineTo(m)
        theNextLineEndsByItself = false
        return line
      },
      startServerAgain: async () => {
        const answer = await startAgainThere(m)
        answers.push(answer)
        return answer
      }
    }))
    theNextLineEndsByItself = true
    line!.kill('SIGKILL')
    tab.type('after')
    await vi.waitFor(() => expect(tab.answersTo('after')).toBe(1), A_REPLACED_SERVER_ANSWERS_WITHIN)
    expect(answers).toEqual(['still-runs'])
    expect((await startThere(m)).code).toBe(0)
    expect(tab.servers()).toHaveLength(1)
    expect(tab.replaced).toEqual(NEVER_REPLACED)
    expect(tab.errors).toEqual([])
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
    expect(tab.replaced).toEqual(NEVER_REPLACED)
    expect(tab.errors).toEqual([])
  }, 30_000)
})

// ADR-0052
it('a server started again for a tab gets the pass the tab’s koloft command needs, and that pass is in no file on the machine, while it starts or after, and shows on no command line there', async () => {
  const got = 'pass-this-server-got'
  const filesHoldingIt = 'files-holding-the-pass-while-it-starts'
  const m = aMachineWithATab(
    `#!/bin/sh
[ "$2" = --listen ] || exit 0
ps -Awwo args= > "$HOME/command-lines-while-it-starts"
printf %s "$${TAB_PASS_ENV}" | grep -rlF -f - "$HOME" > "$HOME/${filesHoldingIt}"
printf %s "$${TAB_PASS_ENV}" > "$HOME/${got}"
: > "\${3#unix://}"
exec sleep 30
`
  )
  const bin = path.join(m.home, '.local', 'bin')
  fs.mkdirSync(bin, { recursive: true })
  fs.writeFileSync(
    path.join(bin, 'mktemp'),
    '#!/bin/sh\necho made >> "$HOME/temp-files-made"\nexec /usr/bin/mktemp "$HOME/temp.XXXXXX"\n',
    { mode: 0o755 }
  )
  expect(await startAgainThere(m)).toBe('started')
  const pid = Number(read(m.home, '.koloft', 'cx', 'i', 'T.pid'))
  stops.unshift(() => void process.kill(pid, 'SIGKILL'))
  expect(read(m.home, got)).toBe(PASS)
  expect(read(m.home, 'temp-files-made')).toBe('made\n')
  expect(fs.readdirSync(m.home).filter((name) => name.startsWith('temp.'))).toEqual([])
  expect(read(m.home, filesHoldingIt)).toBe('')
  fs.rmSync(path.join(m.home, got))
  const holdingThePass = fs
    .readdirSync(m.home, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && read(f.parentPath, f.name).includes(PASS))
  expect(holdingThePass).toEqual([])
  expect(execFileSync('ps', ['-Awwo', 'args='], { encoding: 'utf8' })).not.toContain(PASS)
})

it('a server started again for a tab keeps the list of files the tab’s shell commands wrote and the owner’s words noted since the tab started, or notes the handed-over ones again once the keeper wiped them, where the first start clears that list and notes the words handed over; what Koloft itself sent is noted once', async () => {
  const m = aMachineWithATab(A_CODEX_WHOSE_TAB_SERVER_STAYS_UP)
  const list = path.join(REMOTE_HOOK_DIR.replace('$HOME', m.home), `T${SHELL_WROTE_SUFFIX}`)
  const sent = remoteSentWordsFile('T').replace('$HOME', m.home)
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
  const handedOver = saidFiles()
  fs.writeFileSync(list, 'written.txt\n')
  for (const name of handedOver) fs.rmSync(path.join(tabFiles, name))
  fs.writeFileSync(said, 'said since\n')
  expect(await startAgainThere(m)).toBe('started')
  killItAfterTheTest()
  expect(read(list)).toBe('written.txt\n')
  expect(saidFiles()).toEqual(['T.said'])
  expect(read(said)).toBe('said since\n')

  for (const name of fs.readdirSync(tabFiles)) fs.rmSync(path.join(tabFiles, name))
  expect(await startAgainThere(m)).toBe('started')
  killItAfterTheTest()
  expect(read(list)).toBe('written.txt\n')
  expect(saidFiles()).toEqual(handedOver)
  expect(read(said)).toContain('handed over as the tab started')
  expect(read(sent)).toBe(WORDS_KOLOFT_SENT)
})
