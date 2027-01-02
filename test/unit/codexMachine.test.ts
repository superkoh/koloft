import fs from 'fs'
import os from 'os'
import path from 'path'
import { NODE_ENDS_WITH_THIS_TEST, THIS_TEST_RUNS } from './helpers/endsWithThisTest'
import {
  CHILD_TIME_LIMIT_MS,
  resultWithATimeLimit,
  runWithATimeLimit
} from './helpers/childWithATimeLimit'
import { envOutsideATab } from './helpers/envOutsideATab'
import { tempFolderGoneAfterTheTest } from './helpers/tempFolder'
import { spawn, spawnSync } from 'child_process'
import { describe, expect, it, vi } from 'vitest'
import {
  A_CODEX_WHOSE_TAB_SERVER_STAYS_UP,
  aMachine,
  KEEPER_REST_MS,
  read,
  stops,
  useCodexMachines,
  type Machine
} from './helpers/codexOnAMachine'
import {
  ENSURE_CODEX_FILE,
  ENSURE_CODEX_SH,
  codexTabScript,
  stopCodexServerCmd,
  stopCodexServerNobodyKeepsCmd,
  sweepCodexServersCmd,
  HAS_CODEX_HOME_CMD,
  NO_CODEX_HOME_EXIT,
  appServerWhereACodexHomeIsCmd,
  machineAppServerCmd,
  ownerWordsLines,
  READS_WITHOUT_HOLDING_CMD,
  replyLanguageFiles,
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
import { codexThreadNamesHeartbeat } from '../../src/agents/codex/main/codexMirror'
import { relistWhenSessionNamesChange } from '../../src/agents/kit/main/sessionNamesOnTheMachine'
import { MIN_CODEX_VERSION } from '../../src/agents/codex/shared/codexMinimum'
import { KEEPER_FILE, KEEPER_JS } from '../../src/agents/codex/main/codexKeeper'
import { REMOTE_HOOK_DIR } from '../../src/main/remote/paths'
import { remoteSentWordsFile, seedHandedOverOwnerWords } from '../../src/main/hookFiles'
import {
  THE_STANDING_INSTRUCTIONS_CHANGED,
  type StandingInstructions
} from '../../src/main/standingInstructions'
import { processAlive } from '../e2e/helpers/processAlive'

useCodexMachines()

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
      runWithATimeLimit('/bin/sh', [seed])
      seedHandedOverOwnerWords(path.join(dir, 'mac.said'), ownerWords)
      const script = path.join(dir, 'reply-language.bash')
      fs.writeFileSync(script, CODEX_REPLY_LANGUAGE_SCRIPT)
      const hook = (said: string, event: string, payload: unknown): string =>
        resultWithATimeLimit('bash', [script, event], {
          input: JSON.stringify(payload),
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
    const printed = resultWithATimeLimit(
      '/bin/sh',
      ['-c', `${pathLines("/opt/it's here/bin:/b")}\necho "$PATH"`],
      {
        env: { PATH: '/usr/bin:/bin' }
      }
    )
    expect(printed.stdout).toBe("/usr/bin:/bin:/opt/it's here/bin:/b\n")
    expect(tabScript(false, '/b')).not.toContain('bash -lc')
    expect(tabScript(false)).toContain('bash -lc ')
  })

  // ADR-0028
  it("tells the tab's reply-language hook where Koloft notes the words it hands that tab on the machine, so a Koloft or [Discord] message there is not flagged as forged", () => {
    const home = tempFolderGoneAfterTheTest('kcm-home-')
    const envLine = tabScript(false)
      .split('\n')
      .find((line) => line.includes(`${CODEX_SENT_WORDS_ENV}=`))!
    const printed = resultWithATimeLimit(
      '/bin/sh',
      ['-c', `${envLine}\necho "$${CODEX_SENT_WORDS_ENV}"`],
      {
        env: { PATH: '/usr/bin:/bin', HOME: home }
      }
    )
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
    runWithATimeLimit('/bin/sh', ['-c', homeLines], { env: { HOME: home } })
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
      runWithATimeLimit('/bin/sh', [script], { env: { PATH: '/usr/bin:/bin' } })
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
      `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} -e '${NODE_ENDS_WITH_THIS_TEST} setInterval(() => {}, 1000)' "$@"\n`,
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

  // CODEX§16 CODEX§47
  it('goes on running while a one-off app-server there reads the sessions from a Codex home of its own that has no lock folder, so one open elsewhere can be read, and that home is gone once Koloft hangs up, with every session still there', async () => {
    const m = aMachine()
    const rollout = path.join('sessions', 'rollout-a.jsonl')
    ownerHas(m, { 'config.toml': OWNERS_CONFIG })
    fs.mkdirSync(path.join(m.owner, 'sessions'))
    fs.writeFileSync(path.join(m.owner, rollout), 'said\n')
    fs.writeFileSync(
      path.join(m.home, '.koloft', 'codex-cli', 'bin', 'codex'),
      `#!/bin/sh
if [ "$CODEX_HOME" = "$HOME/.koloft/codex-home" ]; then : > "$HOME/side-runs"; exec sleep 30; fi
{ echo "$CODEX_HOME"; ls "$CODEX_HOME"; cat "$CODEX_HOME/${rollout}"; } > "$HOME/reader-saw"
: > "$CODEX_HOME/state.sqlite"
exec cat
`,
      { mode: 0o755 }
    )
    const env = { ...envOutsideATab(), HOME: m.home }
    const side = spawn('/bin/sh', ['-c', `exec ${machineAppServerCmd('inst')}`], {
      env,
      stdio: 'ignore'
    })
    stops.push(() => void side.kill('SIGKILL'))
    await vi.waitFor(() => expect(fs.existsSync(path.join(m.home, 'side-runs'))).toBe(true), {
      timeout: 10_000
    })
    runWithATimeLimit('/bin/sh', ['-c', READS_WITHOUT_HOLDING_CMD], { env, input: '' })
    const [itsHome, ...saw] = read(m.home, 'reader-saw').trimEnd().split('\n')
    expect(saw).toEqual(['archived_sessions', 'config.toml', 'sessions', 'said'])
    expect(fs.existsSync(itsHome)).toBe(false)
    expect(read(m.owner, rollout)).toBe('said\n')
    expect(read(m.owner, 'config.toml')).toBe(OWNERS_CONFIG)
    expect(processAlive(side.pid!)).toBe(true)
  })

  // ADR-0039 CODEX§16
  it("removes the API key an older Koloft's Codex login left in the machine's shared Codex home as it starts, and leaves the rest of that home", () => {
    const { home, codexHome } = aHomeWhereAnOlderKoloftLeftAKey()
    const bin = path.join(home, '.koloft', 'codex-cli', 'bin')
    fs.mkdirSync(bin, { recursive: true })
    fs.writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    runWithATimeLimit('/bin/sh', ['-c', `exec ${machineAppServerCmd('inst')}`], {
      env: { PATH: process.env.PATH, HOME: home }
    })
    expect(fs.existsSync(path.join(codexHome, 'auth.json'))).toBe(false)
    expect(read(codexHome, 'config.toml')).toBe('model = "m"\n')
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

const SHARED_FOLDERS = ['archived_sessions', 'generated_images', 'sessions', 'thread-writer-locks']

const OWNERS_RULES = '# Rules\nAlways answer in French.\n'
const OWNERS_CONFIG =
  'developer_instructions = "Answer like a pirate."\nmodel = "owner-model"\n\n[mcp_servers.owner]\ncommand = "owner-mcp"\n'
const FOLDER_AN_OLDER_KOLOFT_TRUSTED = '/srv/trusted-by-an-older-koloft'
const FOLDER_THE_OWNER_ANSWERED_NO = '/srv/owner-said-no] # y'
const FOLDER_NAMED_ALIKE_UP_TO_THE_HASH = '/srv/owner-said-no] # z'
const AN_OLDER_KOLOFTS_CONFIG = `model = "m"\n\n${projectHeader(FOLDER_AN_OLDER_KOLOFT_TRUSTED)}\ntrust_level = "trusted"\n`

const A_CODEX_WHOSE_TAB_SERVER_STAYS_UP_AS_AN_APP_SERVER = `#!/bin/sh\n[ "$2" = --listen ] || exit 0\n: > "\${3#unix://}"\nexec /bin/sh -c "while ${THIS_TEST_RUNS}; do sleep 1; done" codex "$@"\n`
const A_CODEX_WHOSE_TAB_SERVER_LISTENS = `#!/bin/sh\n[ "$2" = --listen ] || exit 0\nenv > "\${3#unix://}.env"\nexec node -e "${NODE_ENDS_WITH_THIS_TEST} require('net').createServer().listen(process.argv[1])" "\${3#unix://}"\n`

function ownerHas(m: Machine, files: Record<string, string>, mode = 0o600): void {
  fs.mkdirSync(m.owner, { recursive: true })
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(m.owner, name)), { recursive: true })
    fs.writeFileSync(path.join(m.owner, name), text, { mode })
  }
}

const everythingButTheSharedSessionsUnder = (folder: string): string[] =>
  (fs.readdirSync(folder, { recursive: true }) as string[])
    .filter((name) => !SHARED_FOLDERS.includes(name))
    .sort()
    .map((name) => {
      const at = path.join(folder, name)
      return fs.lstatSync(at).isFile() ? `${name}: ${read(at)}` : name
    })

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
    inAProcessGroupOfItsOwn = false,
    standing,
    given
  }: {
    serverKey?: string
    pathBefore?: string
    inAProcessGroupOfItsOwn?: boolean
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
    detached: inAProcessGroupOfItsOwn,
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

// CODEX§15 CODEX§16
describe.each(STARTERS)(
  "what Codex on a machine reads from the machine owner's own ~/.codex, as a Codex the owner starts there by hand does, when %s starts it",
  (starter) => {
    it("reads the owner's AGENTS.md and config.toml, and edits the owner makes to them later, and puts nothing into ~/.codex but the folders both share", async () => {
      const m = aMachine()
      ownerHas(m, { 'AGENTS.md': OWNERS_RULES, 'config.toml': OWNERS_CONFIG })
      expect(await start(m, starter)).toBe(0)
      expect(read(m.koloft, 'AGENTS.md')).toBe(OWNERS_RULES)
      expect(read(m.koloft, 'config.toml')).toBe(OWNERS_CONFIG)
      ownerHas(m, { 'AGENTS.md': 'edited rules\n', 'config.toml': 'model = "edited"\n' })
      expect(read(m.koloft, 'AGENTS.md')).toBe('edited rules\n')
      expect(read(m.koloft, 'config.toml')).toBe('model = "edited"\n')
      expect(fs.readdirSync(m.owner).sort()).toEqual(
        ['AGENTS.md', 'config.toml', ...SHARED_FOLDERS].sort()
      )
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

    it("on a machine with no ~/.codex, keeps Koloft's own config.toml as it was after two starts and makes a ~/.codex holding only the folders both share", async () => {
      const m = aMachine()
      anOlderKoloftLeft(m, AN_OLDER_KOLOFTS_CONFIG)
      expect(await start(m, starter)).toBe(0)
      expect(await start(m, starter)).toBe(0)
      expect(read(m.koloft, 'config.toml')).toBe(AN_OLDER_KOLOFTS_CONFIG)
      expect(fs.existsSync(path.join(m.koloft, 'config.toml.before-shared'))).toBe(false)
      expect(fs.readdirSync(m.owner).sort()).toEqual(SHARED_FOLDERS)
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
      expect(fs.readdirSync(m.owner).sort()).toEqual(SHARED_FOLDERS)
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

  it("lands in Koloft's own config.toml again once the owner deleted their ~/.codex, and writes no config.toml into ~/.codex", async () => {
    const m = aMachine()
    ownerHas(m, { 'config.toml': OWNERS_CONFIG })
    expect(await start(m, 'a tab')).toBe(0)
    fs.rmSync(m.owner, { recursive: true })
    expect(await start(m, 'a tab', 'T', { folders: [m.cwd], hooks: [hook] })).toBe(0)
    const text = read(m.koloft, 'config.toml')
    expect(folderTrustLevel(text, fs.realpathSync(m.cwd))).toBe('trusted')
    expect(hookTrusted(text, hook.key, hook.hash)).toBe(true)
    expect(fs.readdirSync(m.owner).sort()).toEqual(SHARED_FOLDERS)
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
    const before = machines.map((m) => everythingButTheSharedSessionsUnder(m.owner))
    const twoAtOnce = machines.flatMap((m) => [startTab(m, 'T1'), startTab(m, 'T2')])
    const codes = await Promise.all(twoAtOnce)
    for (const tab of ['T3', 'T4'])
      codes.push(...(await Promise.all(machines.map((m) => startTab(m, tab)))))
    expect(codes.every((c) => c === 0)).toBe(true)
    expect(machines.map((m) => everythingButTheSharedSessionsUnder(m.owner))).toEqual(before)
    for (const m of machines)
      expect(skillsIn(m.tabs)).toMatchObject({ ...KOLOFTS, ship: "owner's ship" })
  })

  it("are gone from the next tab once the owner deleted them, one skill or the whole ~/.codex, which leaves Koloft's own and puts no skill into ~/.codex", async () => {
    const m = aMachineWithKoloftsSkills()
    put(m.owners, { ship: "owner's ship", tidy: "owner's tidy" })
    expect(await startTab(m)).toBe(0)
    fs.rmSync(path.join(m.owners, 'ship'), { recursive: true })
    expect(await startTab(m)).toBe(0)
    expect(skillsIn(m.tabs)).toEqual({ ...KOLOFTS, tidy: "owner's tidy" })
    fs.rmSync(m.owner, { recursive: true })
    expect(await startTab(m)).toBe(0)
    expect(skillsIn(m.tabs)).toEqual(KOLOFTS)
    expect(fs.readdirSync(m.owner).sort()).toEqual(SHARED_FOLDERS)
  })

  it("stay out of Koloft's Codex home when ~/.agents/skills there has one of that name, also one added after a tab had brought the ~/.codex one in, as Codex runs neither of two skills of one name; both folders stay as the owner left them", async () => {
    const m = aMachineWithKoloftsSkills()
    const agents = path.join(m.home, '.agents')
    put(m.owners, { ship: "owner's ship", tidy: "owner's tidy" })
    put(path.join(agents, 'skills'), { ship: 'the ~/.agents ship' })
    const codexBefore = everythingButTheSharedSessionsUnder(m.owner)
    expect(await startTab(m)).toBe(0)
    expect(skillsIn(m.tabs)).toEqual({ ...KOLOFTS, tidy: "owner's tidy" })
    put(path.join(agents, 'skills'), { tidy: 'the ~/.agents tidy' })
    const agentsBefore = everythingButTheSharedSessionsUnder(agents)
    expect(await startTab(m)).toBe(0)
    expect(skillsIn(m.tabs)).toEqual(KOLOFTS)
    expect(everythingButTheSharedSessionsUnder(m.owner)).toEqual(codexBefore)
    expect(everythingButTheSharedSessionsUnder(agents)).toEqual(agentsBefore)
  })
})

// CODEX§17
describe('the command rules and agent roles the machine owner keeps in ~/.codex, for a Codex tab on that machine', () => {
  const rule = (command: string, decision: string): string =>
    `prefix_rule(pattern=["${command}"], decision="${decision}")\n`
  const KOLOFTS_BROWSER_RULE = rule('playwright-cli', 'allow')
  const SAVED_IN_A_TAB = rule('npm', 'allow')
  const startTab = (m: Machine, browserControl = true): Promise<number | null> =>
    start(m, 'a tab', 'T', undefined, { given: { browserControl } })
  const rulesCodexReadsAsItSkipsLinks = (m: Machine): string[] =>
    fs
      .readdirSync(path.join(m.koloft, 'rules'), { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.rules'))
      .map((entry) => read(m.koloft, 'rules', entry.name))
      .sort()
  const aMachineWhereATabSavedARule = (): Machine => {
    const m = aMachine()
    fs.mkdirSync(path.join(m.koloft, 'rules'), { recursive: true })
    fs.writeFileSync(path.join(m.koloft, 'rules', 'default.rules'), SAVED_IN_A_TAB)
    return m
  }

  it('the rules, one in a file whose name starts with a dot too, count beside Koloft\'s own and the ones "don\'t ask again" saved in a tab there, and stay as the owner left them; at the next start a changed one counts as it now is, and one the owner deleted, or made a link, which Codex skips, no longer counts', async () => {
    const m = aMachineWhereATabSavedARule()
    ownerHas(m, {
      'rules/default.rules': rule('touch', 'forbidden'),
      'rules/team.rules': rule('make', 'allow'),
      'rules/dotfiles.rules': rule('cargo', 'allow'),
      'rules/.work.rules': rule('curl', 'forbidden')
    })
    const ownersBefore = everythingButTheSharedSessionsUnder(m.owner)
    expect(await startTab(m)).toBe(0)
    expect(rulesCodexReadsAsItSkipsLinks(m)).toEqual(
      [
        rule('touch', 'forbidden'),
        rule('make', 'allow'),
        rule('cargo', 'allow'),
        rule('curl', 'forbidden'),
        KOLOFTS_BROWSER_RULE,
        SAVED_IN_A_TAB
      ].sort()
    )
    expect(everythingButTheSharedSessionsUnder(m.owner)).toEqual(ownersBefore)

    const dotfiles = path.join(m.owner, 'rules', 'dotfiles.rules')
    fs.renameSync(dotfiles, path.join(m.home, 'dotfiles.rules'))
    fs.symlinkSync(path.join(m.home, 'dotfiles.rules'), dotfiles)
    fs.rmSync(path.join(m.owner, 'rules', 'team.rules'))
    ownerHas(m, { 'rules/default.rules': rule('rm', 'forbidden') })
    expect(await startTab(m)).toBe(0)
    expect(rulesCodexReadsAsItSkipsLinks(m)).toEqual(
      [
        rule('rm', 'forbidden'),
        rule('curl', 'forbidden'),
        KOLOFTS_BROWSER_RULE,
        SAVED_IN_A_TAB
      ].sort()
    )

    fs.rmSync(m.owner, { recursive: true })
    expect(await startTab(m)).toBe(0)
    expect(rulesCodexReadsAsItSkipsLinks(m)).toEqual([KOLOFTS_BROWSER_RULE, SAVED_IN_A_TAB].sort())
    expect(fs.readdirSync(m.owner).sort()).toEqual(SHARED_FOLDERS)
  })

  it('the agent roles are there, one in a folder inside agents too, beside one made in a tab there in a folder of that name, and stay as the owner left them; one the owner deleted is gone at the next start', async () => {
    const m = aMachine()
    ownerHas(m, { 'agents/ferret.toml': 'ferret', 'agents/team/stoat.toml': 'stoat' })
    const team = path.join(m.koloft, 'agents', 'team')
    fs.mkdirSync(team, { recursive: true })
    fs.writeFileSync(path.join(team, 'made-in-a-tab.toml'), 'made in a tab')
    const ownersBefore = everythingButTheSharedSessionsUnder(m.owner)
    expect(await startTab(m)).toBe(0)
    expect(read(m.koloft, 'agents', 'ferret.toml')).toBe('ferret')
    expect(read(team, 'stoat.toml')).toBe('stoat')
    expect(everythingButTheSharedSessionsUnder(m.owner)).toEqual(ownersBefore)
    fs.rmSync(path.join(m.owner, 'agents', 'ferret.toml'))
    expect(await startTab(m)).toBe(0)
    expect(fs.readdirSync(path.join(m.koloft, 'agents'))).toEqual(['team'])
    expect(read(team, 'stoat.toml')).toBe('stoat')
    expect(read(team, 'made-in-a-tab.toml')).toBe('made in a tab')
  })

  it.each([
    ["the owner's rules and agents are files", 'owner', ['rules', 'agents']],
    ["agents in Koloft's Codex home there is a file", 'koloft', ['agents']]
  ] as const)(
    'a tab starts with the rules it has without them when %s',
    async (_, whose, inTheWay) => {
      const m = aMachineWhereATabSavedARule()
      ownerHas(m, whose === 'owner' ? {} : { 'agents/ferret.toml': 'ferret' })
      for (const name of inTheWay) fs.writeFileSync(path.join(m[whose], name), 'not a folder')
      expect(await startTab(m)).toBe(0)
      expect(rulesCodexReadsAsItSkipsLinks(m)).toEqual(
        [KOLOFTS_BROWSER_RULE, SAVED_IN_A_TAB].sort()
      )
      for (const name of inTheWay) expect(read(m[whose], name)).toBe('not a folder')
    }
  )

  it("both folders stay as the owner left them, a broken link in agents too, and the rules count, after two starts on a machine where rules and agents in Koloft's Codex home were linked to them by hand", async () => {
    const m = aMachine()
    ownerHas(m, {
      'rules/default.rules': rule('touch', 'forbidden'),
      'agents/ferret.toml': 'ferret'
    })
    fs.symlinkSync(path.join(m.home, 'gone.toml'), path.join(m.owner, 'agents', 'stoat.toml'))
    fs.mkdirSync(m.koloft, { recursive: true })
    for (const folder of ['rules', 'agents'])
      fs.symlinkSync(path.join(m.owner, folder), path.join(m.koloft, folder))
    const ownersBefore = everythingButTheSharedSessionsUnder(m.owner)
    expect(await startTab(m, false)).toBe(0)
    expect(await startTab(m, false)).toBe(0)
    expect(everythingButTheSharedSessionsUnder(m.owner)).toEqual(ownersBefore)
    expect(rulesCodexReadsAsItSkipsLinks(m)).toEqual([rule('touch', 'forbidden')])
  })

  it.each([
    ["a rules file of the owner's cannot be read", 'rules/default.rules', 0o000],
    ["the owner's whole rules folder cannot be read", 'rules', 0o000],
    ["the owner's rules folder can be listed but not entered", 'rules', 0o600],
    ["the owner's whole ~/.codex cannot be read", '', 0o000]
  ])(
    'no Codex starts once %s, and the terminal names it and says why, as a command it forbids could run; the rules an earlier start brought are still there',
    async (_, unreadable, mode) => {
      const m = aMachine()
      ownerHas(m, { 'rules/default.rules': rule('touch', 'forbidden') })
      expect(await startTab(m)).toBe(0)
      const rulesBefore = rulesCodexReadsAsItSkipsLinks(m)
      const serverOfTheFirstStart = path.join(m.home, '.koloft', 'cx', 'i', 'T.pid')
      const pidBefore = read(serverOfTheFirstStart)
      const at = path.join(m.owner, unreadable)
      const readable = fs.statSync(at).mode
      fs.chmodSync(at, mode)
      try {
        expect(await startTab(m)).toBe(3)
      } finally {
        fs.chmodSync(at, readable)
      }
      const said = read(m.home, 'start-T.said')
      expect(said).toContain('Permission denied')
      expect(said).toMatch(/^\[Koloft\] Codex was not started, .*command they forbid could run/m)
      expect(said.split('[Koloft]')[1]).toContain(`${at} `)
      expect(read(serverOfTheFirstStart)).toBe(pidBefore)
      expect(rulesCodexReadsAsItSkipsLinks(m)).toEqual(rulesBefore)
    }
  )
})

// ADR-0039 CODEX§15 CODEX§47
describe('the sessions on a machine, when the person there also runs plain codex in a terminal', () => {
  const EARLIER = new Date('2026-12-01T08:00:00Z')
  const LATER = new Date('2026-12-02T08:00:00Z')
  const HARD_LINKS_FAIL_AS_ON_ANOTHER_DISK =
    '#!/bin/sh\ncase "$1" in -s*) exec /bin/ln "$@" ;; esac\necho "ln: Cross-device link" >&2\nexit 1\n'
  const ONE_FILE_CANNOT_BE_LINKED = `#!/bin/sh
case "$1" in -s*) exec /bin/ln "$@" ;; esac
for to; do :; done
failed=0
while [ $# -gt 1 ]; do
  case "$1" in *stuck*) failed=1 ;; *) /bin/ln "$1" "$to" || failed=1 ;; esac
  shift
done
exit $failed
`
  const THE_WHOLE_START_IS_KILLED_ONCE_NO_STEP_IS_LEFT =
    '#!/bin/sh\nread -r left < "$HOME/steps-left"\n[ "$left" -gt 0 ] || kill -9 0\necho $((left - 1)) > "$HOME/steps-left"\nexec "/bin/${0##*/}" "$@"\n'
  const TOOLS_A_JOIN_MOVES_FILES_WITH = ['ln', 'mv', 'rm', 'rmdir', 'mkdir']
  const MORE_STEPS_THAN_A_START_TAKES = 1000

  const active = (name: string): string => `sessions/2026/12/01/rollout-${name}.jsonl`
  const archived = (name: string): string => `archived_sessions/rollout-${name}.jsonl`

  const has = (codexHome: string, files: Record<string, string>, writtenAt = EARLIER): void => {
    for (const [name, text] of Object.entries(files)) {
      const file = path.join(codexHome, name)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, text)
      fs.utimesSync(file, writtenAt, writtenAt)
    }
  }

  const sessionsIn = (codexHome: string): Record<string, string> =>
    Object.fromEntries(
      ['sessions', 'archived_sessions'].flatMap((folder) => {
        const at = path.join(codexHome, folder)
        if (!fs.existsSync(at)) return []
        return (fs.readdirSync(at, { recursive: true }) as string[])
          .filter((name) => /(^|\/)rollout-[^/]*\.jsonl$/.test(name))
          .map((name) => [`${folder}/${name}`, read(at, name)])
      })
    )

  const everyTextOnDisk = (m: Machine): string[] =>
    fs
      .readdirSync(m.home, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.startsWith('rollout-'))
      .map((entry) => read(entry.parentPath, entry.name))

  const setAside = (m: Machine): string[] =>
    fs.readdirSync(m.koloft).filter((name) => name.includes('.moved.'))

  const toolsFirst = (m: Machine, tools: Record<string, string>): string => {
    const bin = path.join(m.home, 'tools-first')
    fs.mkdirSync(bin, { recursive: true })
    for (const [name, script] of Object.entries(tools))
      fs.writeFileSync(path.join(bin, name), script, { mode: 0o755 })
    return `${bin}:`
  }

  const aShellThatAddsToItsPath = (m: Machine, folder: string): string => {
    const shell = path.join(m.home, 'own-shell')
    fs.writeFileSync(
      shell,
      `#!/bin/sh\ncase "$1" in -*l*i*) PATH="$PATH:${folder}" ;; esac\neval "$2"\n`,
      { mode: 0o755 }
    )
    return shell
  }

  const withNoToolsOfThisMac = (m: Machine, cmd: string, SHELL: string, input = '') => {
    const sent = Buffer.from(cmd.split(' ').at(-1)!, 'base64').toString('utf8')
    const script = sent.replace(':/opt/homebrew/bin:/usr/local/bin:', ':')
    expect(script).not.toBe(sent)
    return spawnSync('/bin/sh', ['-c', script], {
      env: { PATH: '/usr/bin:/bin', HOME: m.home, SHELL },
      input,
      timeout: CHILD_TIME_LIMIT_MS
    })
  }

  const canStillStartASession = (m: Machine): void => {
    for (const folder of [...SHARED_FOLDERS, path.dirname(active('new'))]) {
      const own = path.join(m.koloft, folder)
      fs.mkdirSync(own, { recursive: true })
      fs.writeFileSync(path.join(own, 'made-by-a-new-session'), '')
    }
  }

  const FIRST_FRAME = '{"id":1,"method":"initialize"}\n'
  const SHELL_FOUND_NO_SUCH_PROGRAM_EXIT = 127
  const OF_KOLOFT = { [active('koloft')]: 'koloft\n', [archived('koloft-old')]: 'koloft old\n' }
  const OF_PLAIN_CODEX = { [active('plain')]: 'plain\n', [archived('plain-old')]: 'plain old\n' }

  describe.each(STARTERS)('once %s started there', (starter) => {
    it('are all in Koloft’s list and in plain codex’s, active and archived, those an older Koloft started there too, with the images made in them, and so is one either starts later', async () => {
      const m = aMachine()
      const images = {
        'generated_images/koloft/a.png': 'drawn in Koloft',
        'generated_images/plain/b.png': 'drawn in a terminal'
      }
      const [ofKoloft, ofPlainCodex] = Object.entries(images).map(([file, drawn]) => ({
        [file]: drawn
      }))
      has(m.koloft, { ...OF_KOLOFT, ...ofKoloft, 'thread-writer-locks/koloft.lock': '' })
      has(m.owner, { ...OF_PLAIN_CODEX, ...ofPlainCodex })
      const lock = fs.statSync(path.join(m.koloft, 'thread-writer-locks', 'koloft.lock')).ino
      expect(await start(m, starter)).toBe(0)
      const both = { ...OF_KOLOFT, ...OF_PLAIN_CODEX }
      expect(sessionsIn(m.koloft)).toEqual(both)
      expect(sessionsIn(m.owner)).toEqual(both)
      for (const codexHome of [m.koloft, m.owner])
        for (const [file, drawn] of Object.entries(images))
          expect(read(codexHome, file)).toBe(drawn)
      expect(fs.statSync(path.join(m.owner, 'thread-writer-locks', 'koloft.lock')).ino).toBe(lock)

      has(m.owner, { [active('plain-later')]: 'later\n', 'thread-writer-locks/plain.lock': '' })
      has(m.koloft, { [active('koloft-later')]: 'later\n' })
      const withTheLater = {
        ...both,
        [active('plain-later')]: 'later\n',
        [active('koloft-later')]: 'later\n'
      }
      expect(await start(m, starter)).toBe(0)
      expect(sessionsIn(m.koloft)).toEqual(withTheLater)
      expect(sessionsIn(m.owner)).toEqual(withTheLater)
      expect(fs.readdirSync(path.join(m.koloft, 'thread-writer-locks')).sort()).toEqual([
        'koloft.lock',
        'plain.lock'
      ])
      expect(setAside(m)).toEqual([])
    })

    it('are listed on a machine where nobody ever ran plain codex, and are there for the plain codex installed later', async () => {
      const m = aMachine()
      has(m.koloft, OF_KOLOFT)
      expect(await start(m, starter)).toBe(0)
      expect(sessionsIn(m.koloft)).toEqual(OF_KOLOFT)
      expect(sessionsIn(m.owner)).toEqual(OF_KOLOFT)
      expect(fs.statSync(m.owner).mode & 0o077).toBe(0)
    })

    it('are listed on a machine where only plain codex was ever used', async () => {
      const m = aMachine()
      has(m.owner, OF_PLAIN_CODEX)
      expect(await start(m, starter)).toBe(0)
      expect(sessionsIn(m.koloft)).toEqual(OF_PLAIN_CODEX)
      expect(sessionsIn(m.owner)).toEqual(OF_PLAIN_CODEX)
    })
  })

  // CODEX§16
  it.each([
    { on: 'with the oldest Codex Koloft works with', codex: MIN_CODEX_VERSION, are: 'are' },
    { on: 'with an older Codex than Koloft works with', codex: '0.160.9', are: 'are not' },
    { on: 'whose Codex is gone', codex: undefined, are: 'are not' },
    { on: 'where Codex never kept a session', codex: MIN_CODEX_VERSION, kept: {}, are: 'are not' }
  ])(
    '$are asked for on a machine $on that no Koloft ever started Codex on, by the check alone and by the line that lists them, which makes no Codex home there when they are not',
    ({ codex, kept = OF_PLAIN_CODEX, are }) => {
      const m = aMachine()
      has(m.owner, kept)
      const binary = path.join(m.home, '.koloft', 'codex-cli', 'bin', 'codex')
      if (codex)
        fs.writeFileSync(
          binary,
          `#!/bin/sh\n[ "$1" != --version ] || exec echo "codex-cli ${codex}"\nexec cat\n`
        )
      else fs.rmSync(binary)
      const shell = aShellThatAddsToItsPath(m, '/none')
      const ran = withNoToolsOfThisMac(m, HAS_CODEX_HOME_CMD, shell)
      expect(ran.status === 0 ? 'are' : 'are not').toBe(are)
      const line = withNoToolsOfThisMac(m, appServerWhereACodexHomeIsCmd('i'), shell, FIRST_FRAME)
      expect({ status: line.status, answer: String(line.stdout) }).toEqual(
        are === 'are'
          ? { status: 0, answer: FIRST_FRAME }
          : { status: NO_CODEX_HOME_EXIT, answer: '' }
      )
      expect(fs.existsSync(m.koloft)).toBe(are === 'are')
    }
  )

  // CODEX§16
  it("a machine with Koloft's own Codex home whose Codex is gone is not taken for one with no Codex home by the line that lists its sessions", () => {
    const m = aMachine()
    has(m.koloft, OF_KOLOFT)
    fs.rmSync(path.join(m.home, '.koloft', 'codex-cli', 'bin', 'codex'))
    const shell = aShellThatAddsToItsPath(m, '/none')
    expect(withNoToolsOfThisMac(m, appServerWhereACodexHomeIsCmd('i'), shell).status).toBe(
      SHELL_FOUND_NO_SUCH_PROGRAM_EXIT
    )
  })

  // ADR-0039 CODEX§16
  describe('are looked for by each heartbeat, which', () => {
    const DAY_FOLDERS = ['sessions/2026/12/01', 'archived_sessions']

    const heartbeatOf = (m: Machine): string =>
      resultWithATimeLimit('/bin/sh', ['-c', codexThreadNamesHeartbeat.shell], {
        env: { PATH: '/usr/bin:/bin', HOME: m.home }
      }).stdout.trim()

    const saysSessionsAreThere = (answer: string): Promise<boolean> =>
      new Promise((says) =>
        relistWhenSessionNamesChange({
          heartbeat: codexThreadNamesHeartbeat,
          settleMs: 0,
          relist: async (_host, _first, namesAreThere) => {
            says(namesAreThere)
            return true
          }
        })('box', [answer])
      )

    const emptyDayFolders = (codexHome: string): void => {
      for (const folder of DAY_FOLDERS)
        fs.mkdirSync(path.join(codexHome, folder), { recursive: true })
    }

    it('finds those of plain codex, and each new one, on a machine where an older Koloft left only empty day folders', async () => {
      const m = aMachine()
      emptyDayFolders(m.koloft)
      has(m.owner, OF_PLAIN_CODEX)
      const first = heartbeatOf(m)
      expect(await saysSessionsAreThere(first)).toBe(true)
      expect(heartbeatOf(m)).toBe(first)
      has(m.owner, { [active('plain-later')]: 'later\n' })
      expect(heartbeatOf(m)).not.toBe(first)
    })

    it('counts none twice once Koloft and plain codex share them', async () => {
      const m = aMachine()
      has(m.koloft, { ...OF_KOLOFT, ...OF_PLAIN_CODEX })
      const beforeTheyShare = heartbeatOf(m)
      expect(await start(m, 'a tab')).toBe(0)
      expect(sessionsIn(m.owner)).toEqual({ ...OF_KOLOFT, ...OF_PLAIN_CODEX })
      expect(heartbeatOf(m)).toBe(beforeTheyShare)
    })

    it.each([
      { where: 'neither ever kept one', left: () => {} },
      {
        where: 'both have only empty day folders',
        left: (m: Machine) => [m.koloft, m.owner].forEach(emptyDayFolders)
      }
    ])('says there are none where $where', async ({ left }) => {
      const m = aMachine()
      left(m)
      expect(await saysSessionsAreThere(heartbeatOf(m))).toBe(false)
    })
  })

  // CODEX§16 PLATFORM§33
  it('are listed on a machine whose Codex is only on the PATH the startup file of the user’s own shell sets, as nvm does in ~/.bashrc, without waiting for a background job that file starts', () => {
    const m = aMachine()
    has(m.owner, OF_PLAIN_CODEX)
    const nvm = path.join(m.home, '.nvm', 'bin')
    fs.mkdirSync(nvm, { recursive: true })
    fs.rmSync(path.join(m.home, '.koloft', 'codex-cli', 'bin', 'codex'))
    fs.writeFileSync(
      path.join(nvm, 'codex'),
      `#!/bin/sh\n[ "$1" != --version ] || exec echo "codex-cli ${MIN_CODEX_VERSION}"\necho "$@" > "$HOME/started"\n`,
      { mode: 0o755 }
    )
    const shell = aShellThatAddsToItsPath(m, nvm)
    const itsJobIsOver = path.join(m.home, 'background-job-is-over')
    const [firstLine, ...rest] = read(shell).split('\n')
    const startsAJob = `{ sleep 5; : > "${itsJobIsOver}"; } 2>/dev/null &`
    fs.writeFileSync(shell, [firstLine, startsAJob, ...rest].join('\n'))
    expect(withNoToolsOfThisMac(m, HAS_CODEX_HOME_CMD, shell).status).toBe(0)
    expect(fs.existsSync(itsJobIsOver)).toBe(false)
    expect(withNoToolsOfThisMac(m, machineAppServerCmd('i'), shell).status).toBe(0)
    expect(read(m.home, 'started')).toMatch(/^app-server --stdio/)
    expect(sessionsIn(m.koloft)).toEqual(OF_PLAIN_CODEX)
  })

  it('can be read by nobody else with an account there, as in Koloft’s own Codex home before, though ~/.codex lets others in', async () => {
    const m = aMachine()
    has(m.koloft, OF_KOLOFT)
    has(m.owner, { ...OF_PLAIN_CODEX, 'thread-writer-locks/plain.lock': '' })
    for (const folder of ['', ...SHARED_FOLDERS]) {
      fs.mkdirSync(path.join(m.owner, folder), { recursive: true })
      fs.chmodSync(path.join(m.owner, folder), 0o755)
    }
    expect(await start(m, 'a tab')).toBe(0)
    expect(sessionsIn(m.owner)).toEqual({ ...OF_KOLOFT, ...OF_PLAIN_CODEX })
    for (const folder of SHARED_FOLDERS)
      expect(fs.statSync(path.join(m.owner, folder)).mode & 0o777, folder).toBe(0o700)
  })

  it('are all listed by both, the one a running Codex starts in the moment Koloft’s folder is moved away too', async () => {
    const m = aMachine()
    has(m.koloft, OF_KOLOFT)
    has(m.owner, OF_PLAIN_CODEX)
    const inBetween = active('started-in-between')
    const pathBefore = toolsFirst(m, {
      mv: `#!/bin/sh
/bin/mv "$@" || exit 1
case "$2" in */codex-home/sessions.moved.*) ;; *) exit 0 ;; esac
[ ! -e "$HOME/in-between" ] || exit 0
: > "$HOME/in-between"
mkdir -p "$1/2026/12/01" && echo 'in between' > "$HOME/.koloft/codex-home/${inBetween}"
`
    })
    expect(await start(m, 'a tab', 'T', undefined, { pathBefore })).toBe(0)
    expect(fs.existsSync(path.join(m.home, 'in-between'))).toBe(true)
    const all = { ...OF_KOLOFT, ...OF_PLAIN_CODEX, [inBetween]: 'in between\n' }
    expect(sessionsIn(m.koloft)).toEqual(all)
    expect(sessionsIn(m.owner)).toEqual(all)
    expect(setAside(m)).toEqual([])
  })

  it('keep every line of a session that Codex goes on writing while the folders are joined, and the lines after', async () => {
    const m = aMachine()
    has(m.koloft, { [active('runs')]: '' })
    has(m.owner, OF_PLAIN_CODEX)
    const open = fs.openSync(path.join(m.koloft, active('runs')), 'a')
    const lines: string[] = []
    const says = (): void => {
      lines.push(`line ${lines.length}\n`)
      fs.writeSync(open, lines.at(-1)!)
    }
    says()
    const goesOn = setInterval(says, 1)
    try {
      expect(await start(m, 'a tab')).toBe(0)
      expect(await start(m, 'the side app-server')).toBe(0)
    } finally {
      clearInterval(goesOn)
    }
    const whileJoining = lines.length
    says()
    fs.closeSync(open)
    expect(whileJoining).toBeGreaterThan(10)
    for (const codexHome of [m.koloft, m.owner])
      expect(sessionsIn(codexHome)).toEqual({ ...OF_PLAIN_CODEX, [active('runs')]: lines.join('') })
  })

  it('are listed in their newer version when both sides hold one of the same name, and the older one stays on the machine under a name Codex does not list', async () => {
    const m = aMachine()
    has(m.koloft, { [active('newer-in-koloft')]: 'one\ntwo\n' }, LATER)
    has(m.owner, { [active('newer-in-koloft')]: 'one\n' })
    has(m.koloft, { [archived('newer-there')]: 'three\n' })
    has(m.owner, { [archived('newer-there')]: 'three\nfour\n' }, LATER)
    expect(await start(m, 'a tab')).toBe(0)
    expect(await start(m, 'a tab')).toBe(0)
    const newest = {
      [active('newer-in-koloft')]: 'one\ntwo\n',
      [archived('newer-there')]: 'three\nfour\n'
    }
    expect(sessionsIn(m.koloft)).toEqual(newest)
    expect(sessionsIn(m.owner)).toEqual(newest)
    expect(everyTextOnDisk(m)).toEqual(expect.arrayContaining(['one\n', 'three\n']))
  })

  const IN_TWO_VERSIONS_TOO = {
    koloft: { [active('newer-in-koloft')]: 'one\ntwo\n', [active('newer-there')]: 'three\n' },
    owner: { [active('newer-in-koloft')]: 'one\n', [active('newer-there')]: 'three\nfour\n' }
  }
  const NEWEST_OF_EACH = {
    ...OF_KOLOFT,
    ...OF_PLAIN_CODEX,
    [active('newer-in-koloft')]: 'one\ntwo\n',
    [active('newer-there')]: 'three\nfour\n'
  }
  const EVERY_TEXT = [...Object.values(NEWEST_OF_EACH), 'one\n', 'three\n']
  const aMachineBothUsed = (): Machine => {
    const m = aMachine()
    has(m.koloft, { ...OF_KOLOFT, ...IN_TWO_VERSIONS_TOO.koloft })
    has(m.owner, { ...OF_PLAIN_CODEX, ...IN_TWO_VERSIONS_TOO.owner })
    fs.utimesSync(path.join(m.koloft, active('newer-in-koloft')), LATER, LATER)
    fs.utimesSync(path.join(m.owner, active('newer-there')), LATER, LATER)
    return m
  }

  it('are all still on the machine after a start that was killed at any step of joining the folders, and all listed by both after the next start', async () => {
    const startsWithSteps = (m: Machine, steps: number): Promise<number | null> => {
      fs.writeFileSync(path.join(m.home, 'steps-left'), `${steps}\n`)
      const counted = TOOLS_A_JOIN_MOVES_FILES_WITH.map((tool) => [
        tool,
        THE_WHOLE_START_IS_KILLED_ONCE_NO_STEP_IS_LEFT
      ])
      return start(m, 'the side app-server', 'T', undefined, {
        pathBefore: toolsFirst(m, Object.fromEntries(counted)),
        inAProcessGroupOfItsOwn: true
      })
    }
    const whole = aMachineBothUsed()
    expect(await startsWithSteps(whole, MORE_STEPS_THAN_A_START_TAKES)).toBe(0)
    const steps = MORE_STEPS_THAN_A_START_TAKES - Number(read(whole.home, 'steps-left'))
    expect(steps).toBeGreaterThan(10)
    await Promise.all(
      Array.from({ length: steps }, async (_, step) => {
        const m = aMachineBothUsed()
        expect(await startsWithSteps(m, step), `killed at step ${step}`).toBe(null)
        expect(everyTextOnDisk(m)).toEqual(expect.arrayContaining(EVERY_TEXT))
        expect(await start(m, 'the side app-server')).toBe(0)
        expect(sessionsIn(m.koloft), `after step ${step}`).toEqual(NEWEST_OF_EACH)
        expect(sessionsIn(m.owner), `after step ${step}`).toEqual(NEWEST_OF_EACH)
        expect(everyTextOnDisk(m)).toEqual(expect.arrayContaining(EVERY_TEXT))
        expect(setAside(m)).toEqual([])
      })
    )
  }, 120_000)

  it('leave no trial folder of a start that broke off in ~/.codex once the folders are shared either, while one of a start still at work stays', async () => {
    const m = aMachine()
    has(m.owner, OF_PLAIN_CODEX)
    expect(await start(m, 'a tab')).toBe(0)
    const trialOf = (pid: number): string => path.join(m.owner, 'sessions', `.koloft-join.${pid}`)
    const brokeOff = trialOf(spawnSync('/usr/bin/true').pid)
    const atWork = trialOf(process.pid)
    for (const trial of [brokeOff, atWork])
      fs.mkdirSync(path.join(trial, '2026'), { recursive: true })
    expect(await start(m, 'a tab')).toBe(0)
    expect(fs.existsSync(brokeOff)).toBe(false)
    expect(fs.existsSync(atWork)).toBe(true)
  })

  it('are all listed by both after two tabs and a side app-server started there at once, as with two Kolofts connected', async () => {
    const machines = Array.from({ length: 6 }, aMachineBothUsed)
    const codes = await Promise.all(
      machines.flatMap((m) => [
        start(m, 'a tab', 'T1'),
        start(m, 'a tab', 'T2'),
        start(m, 'the side app-server', 'S')
      ])
    )
    expect(codes.filter((c) => c !== 0)).toEqual([])
    for (const m of machines) {
      expect(sessionsIn(m.koloft)).toEqual(NEWEST_OF_EACH)
      expect(sessionsIn(m.owner)).toEqual(NEWEST_OF_EACH)
      expect(everyTextOnDisk(m)).toEqual(expect.arrayContaining(EVERY_TEXT))
      expect(await start(m, 'the side app-server')).toBe(0)
      expect(sessionsIn(m.koloft)).toEqual(NEWEST_OF_EACH)
      expect(setAside(m)).toEqual([])
    }
  }, 60_000)

  it('go where a ~/.codex that is a link points, and it stays that link', async () => {
    const m = aMachine()
    const elsewhere = path.join(m.home, 'dotfiles', 'codex')
    has(elsewhere, OF_PLAIN_CODEX)
    fs.symlinkSync(elsewhere, m.owner)
    has(m.koloft, OF_KOLOFT)
    expect(await start(m, 'a tab')).toBe(0)
    expect(fs.readlinkSync(m.owner)).toBe(elsewhere)
    expect(sessionsIn(m.koloft)).toEqual({ ...OF_KOLOFT, ...OF_PLAIN_CODEX })
    expect(sessionsIn(elsewhere)).toEqual({ ...OF_KOLOFT, ...OF_PLAIN_CODEX })
  })

  it.each([
    {
      which: '~/.codex is a link to Koloft’s Codex home',
      link: (m: Machine) => fs.symlinkSync(m.koloft, m.owner)
    },
    {
      which: '~/.codex/sessions alone is a link into Koloft’s Codex home',
      link: (m: Machine) => {
        fs.mkdirSync(m.owner)
        fs.symlinkSync(path.join(m.koloft, 'sessions'), path.join(m.owner, 'sessions'))
      }
    }
  ])('stay where they are, listed by both, when $which already', async ({ link }) => {
    const m = aMachine()
    has(m.koloft, OF_KOLOFT)
    link(m)
    const sessions = path.join(m.koloft, 'sessions')
    const before = fs.statSync(sessions).ino
    for (const starter of STARTERS) {
      expect(await start(m, starter)).toBe(0)
      expect(sessionsIn(m.koloft)).toEqual(OF_KOLOFT)
      expect(sessionsIn(m.owner)).toEqual(OF_KOLOFT)
    }
    expect(fs.lstatSync(sessions).isDirectory()).toBe(true)
    expect(fs.statSync(sessions).ino).toBe(before)
  })

  describe('when the folders cannot be joined', () => {
    const WHAT_PLAIN_CODEX_LEFT = { ...OF_PLAIN_CODEX, 'thread-writer-locks/plain.lock': '' }

    it('stay as they were where a file cannot get a second name, as with ~/.codex on another disk, and are joined at the next start that can', async () => {
      const m = aMachineBothUsed()
      const ofKoloft = sessionsIn(m.koloft)
      const ofPlainCodex = sessionsIn(m.owner)
      const pathBefore = toolsFirst(m, { ln: HARD_LINKS_FAIL_AS_ON_ANOTHER_DISK })
      expect(await start(m, 'a tab', 'T', undefined, { pathBefore })).toBe(0)
      expect(sessionsIn(m.koloft)).toEqual(ofKoloft)
      expect(sessionsIn(m.owner)).toEqual(ofPlainCodex)
      expect(setAside(m)).toEqual([])
      canStillStartASession(m)
      expect(await start(m, 'a tab')).toBe(0)
      expect(sessionsIn(m.koloft)).toEqual(NEWEST_OF_EACH)
      expect(sessionsIn(m.owner)).toEqual(NEWEST_OF_EACH)
    })

    it('put none of theirs into ~/.codex when only one of them cannot get a second name there, so one the person deletes does not come back at the next start', async () => {
      const m = aMachine()
      const anotherDay = 'sessions/2026/12/02/rollout-other-day.jsonl'
      const ofKoloft = { ...OF_KOLOFT, [active('stuck')]: 'stuck\n', [anotherDay]: 'other\n' }
      has(m.koloft, ofKoloft)
      has(m.owner, OF_PLAIN_CODEX)
      const inPlainCodex = (): string[] =>
        (fs.readdirSync(path.join(m.owner, 'sessions'), { recursive: true }) as string[]).sort()
      const before = inPlainCodex()
      const pathBefore = toolsFirst(m, { ln: ONE_FILE_CANNOT_BE_LINKED })
      expect(await start(m, 'a tab', 'T', undefined, { pathBefore })).toBe(0)
      expect(inPlainCodex()).toEqual(before)
      expect(sessionsIn(m.koloft)).toEqual(ofKoloft)

      fs.rmSync(path.join(m.koloft, anotherDay))
      expect(await start(m, 'a tab')).toBe(0)
      const { [anotherDay]: deleted, ...kept } = ofKoloft
      expect(deleted).toBe('other\n')
      expect(sessionsIn(m.koloft)).toEqual({ ...kept, ...OF_PLAIN_CODEX })
      expect(sessionsIn(m.owner)).toEqual({ ...kept, ...OF_PLAIN_CODEX })
    })

    it.each([
      { which: 'Koloft has sessions there and ~/.codex has none', koloft: OF_KOLOFT, owner: {} },
      { which: 'both have sessions there', koloft: OF_KOLOFT, owner: WHAT_PLAIN_CODEX_LEFT },
      { which: 'only plain codex was ever used there', koloft: {}, owner: WHAT_PLAIN_CODEX_LEFT },
      {
        which: 'only one day’s folder in it cannot, and Koloft has no sessions there',
        koloft: {},
        owner: WHAT_PLAIN_CODEX_LEFT,
        cannotBeWritten: [path.dirname(active('plain'))]
      }
    ])(
      'stay as they were where ~/.codex cannot be written, a new session can still start, and they are joined once it can, when $which',
      async ({ koloft, owner, cannotBeWritten }) => {
        const m = aMachine()
        has(m.koloft, koloft)
        has(m.owner, owner)
        fs.mkdirSync(m.koloft, { recursive: true })
        fs.mkdirSync(m.owner, { recursive: true })
        const ofPlainCodex = sessionsIn(m.owner)
        const everyFolder = (fs.readdirSync(m.owner, { recursive: true }) as string[]).filter(
          (name) => fs.statSync(path.join(m.owner, name)).isDirectory()
        )
        const foldersThere = (cannotBeWritten ?? ['', ...everyFolder]).map((name) =>
          path.join(m.owner, name)
        )
        for (const folder of foldersThere) fs.chmodSync(folder, 0o500)
        try {
          for (const starter of STARTERS) expect(await start(m, starter)).toBe(0)
          expect(sessionsIn(m.owner)).toEqual(ofPlainCodex)
          expect(sessionsIn(m.koloft)).toMatchObject(koloft)
          for (const folder of SHARED_FOLDERS)
            expect(
              fs.existsSync(path.join(m.koloft, folder)) &&
                fs.lstatSync(path.join(m.koloft, folder)).isSymbolicLink()
            ).toBe(false)
          canStillStartASession(m)
        } finally {
          for (const folder of foldersThere) fs.chmodSync(folder, 0o700)
        }
        expect(await start(m, 'a tab')).toBe(0)
        expect(sessionsIn(m.koloft)).toEqual({ ...koloft, ...ofPlainCodex })
        expect(sessionsIn(m.owner)).toEqual({ ...koloft, ...ofPlainCodex })
      }
    )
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

      runWithATimeLimit('/bin/sh', ['-c', stopCodexServerNobodyKeepsCmd('i', 'T')], {
        env: { PATH: `${NODE_DIR}/usr/bin:/bin`, HOME: m.home }
      })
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
        `: > "$HOME/script-waits"\nwhile [ ! -e "$HOME/script-goes-on" ] && ${THIS_TEST_RUNS}; do sleep 0.05; done\nexit 0\n`
      )
      const starting = start(m, 'a tab', 'T', undefined, { pathBefore: NODE_DIR })
      await expect
        .poll(() => fs.existsSync(path.join(m.home, 'script-waits')), { timeout: 10_000 })
        .toBe(true)
      for (const cmd of [
        stopCodexServerCmd('i', 'T'),
        ...(aNextKoloftLooks ? [sweepCodexServersCmd('i')] : [])
      ])
        resultWithATimeLimit('/bin/sh', ['-c', cmd], {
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
        const ran = resultWithATimeLimit('/bin/sh', [env[CODEX_REPLY_LANGUAGE_ENV], 'prompt'], {
          input: JSON.stringify({
            session_id: conversation,
            transcript_path: path.join(m.home, 'no-rollout.jsonl'),
            hook_event_name: 'UserPromptSubmit',
            prompt: 'go on'
          }),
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

    const ran = resultWithATimeLimit('/bin/sh', ['-c', ENSURE_CODEX_SH, 'sh', '9.9.9'], {
      env: { ...envOutsideATab(), HOME: home, PATH: '/usr/bin:/bin' }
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
