import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { spawn } from 'child_process'
import {
  GIT_AUTH_WAITS_MS,
  ghWrapperScript,
  gitCredentialHelperScript,
  machineGhWrapperScript
} from '../../src/main/gitCredentialScripts'
import { GitAuthRequests, type GitAuthRequest } from '../../src/main/gitAuthRequests'
import { REMOTE_AGENT_SHIM, SHARED_FOLDER_AGENT_SHIM } from '../../src/main/agentShim'
import { ghAskOf } from '../../src/plugins/github/main/ghAsks'
import { envOfAForkCopy } from './helpers/backgroundJob'
import { fileNamingTheRunningKoloft } from './helpers/holderFile'
import { everyFileIn } from './helpers/tempFolder'
import { ASKED_COMMANDS, NEVER_ASKED_COMMANDS, THE_VALUE } from './helpers/ghHardToUndo'

let root: string
let requestDir: string
let scripts: string
let realGhDir: string
let ghLog: string
let helper: string
let butlerFolder: string
let watcher: fs.FSWatcher | null
let rejected: string[]
let asked: GitAuthRequest[]

const ERASE_RETURNS_WITHOUT_WAITING_MS = 2000
const A_LOST_WATCH_EVENT_IS_SWEPT_UP_MS = 5000
const A_LOOP_IS_KILLED_AFTER_MS = 3000
const THE_CALLER_KEEPS_THE_PIPE_OPEN_FOR_MS = 10_000
const A_SLOW_LOOK_AT_THIS_TAKES_FAR_LONGER_THAN_MS = 4000
const BOB = 'github.com/bob'
const CAROL_ON_GHES = 'ghe.example.com:8443/carol'
const DANA_ON_GHE_COM = 'acme.ghe.com/dana'
const PICKED_KEY = 'gho_bob'
const PLACES = [
  {
    where: 'this Mac',
    shell: '/bin/sh',
    wrapper: () => ghWrapperScript(requestDir, butlerFolder)
  },
  { where: 'a remote machine', shell: '/bin/dash', wrapper: machineGhWrapperScript }
]

interface Run {
  status: number | null
  stdout: string
  stderr: string
  ms: number
}

function run(
  file: string,
  args: string[],
  env: NodeJS.ProcessEnv = {},
  input = '',
  cwd = root,
  killAfterMs = 0,
  pipeStaysOpenMs = 0
): Promise<Run> {
  const started = Date.now()
  return new Promise((resolve) => {
    const child = spawn(file, args, {
      cwd,
      timeout: killAfterMs,
      killSignal: 'SIGKILL',
      env: {
        PATH: `${scripts}:${realGhDir}:/usr/bin:/bin`,
        HOME: root,
        GIT_CONFIG_NOSYSTEM: '1',
        ...env
      }
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => (stdout += d))
    child.stderr.on('data', (d) => (stderr += d))
    let closesThePipe: NodeJS.Timeout | undefined
    child.on('close', (status) => {
      clearTimeout(closesThePipe)
      resolve({ status, stdout, stderr, ms: Date.now() - started })
    })
    child.stdin.on('error', () => {})
    if (!pipeStaysOpenMs) return void child.stdin.end(input)
    child.stdin.write(input)
    closesThePipe = setTimeout(() => child.stdin.end(), pipeStaysOpenMs)
  })
}

function gitConfig(entries: [string, string][]): NodeJS.ProcessEnv {
  return Object.fromEntries([
    ['GIT_CONFIG_COUNT', String(entries.length)],
    ...entries.flatMap(([key, value], i) => [
      [`GIT_CONFIG_KEY_${i}`, key],
      [`GIT_CONFIG_VALUE_${i}`, value]
    ])
  ])
}

const pickOf = (account: string, platform: string, host: string): [string, string][] => [
  ['koloft.account', account],
  ['koloft.platform', platform],
  ['koloft.host', host]
]

const pickedFor = (...pick: Parameters<typeof pickOf>): NodeJS.ProcessEnv =>
  gitConfig(pickOf(...pick))

const inPickedRepo = pickedFor(BOB, 'github', 'github.com')

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-gitscripts-')))
  requestDir = path.join(root, 'requests')
  scripts = path.join(root, 'shim dir')
  realGhDir = path.join(root, 'real')
  ghLog = path.join(root, 'gh.log')
  for (const d of [requestDir, scripts, realGhDir]) fs.mkdirSync(d)
  helper = path.join(scripts, 'git-credential-koloft')
  fs.writeFileSync(helper, gitCredentialHelperScript(requestDir), { mode: 0o755 })
  butlerFolder = path.join(root, 'conductors', 'global')
  fs.mkdirSync(butlerFolder, { recursive: true })
  fs.writeFileSync(path.join(scripts, 'gh'), ghWrapperScript(requestDir, butlerFolder), {
    mode: 0o755
  })
  fs.writeFileSync(path.join(scripts, 'koloft'), `#!/bin/sh\necho "koloft $*" >> '${ghLog}'\n`, {
    mode: 0o755
  })
  fs.writeFileSync(
    path.join(realGhDir, 'gh'),
    `#!/bin/sh\necho "argv=$* token=$GH_TOKEN host=$GH_HOST github_token=$GITHUB_TOKEN enterprise=$GH_ENTERPRISE_TOKEN" >> '${ghLog}'\n`,
    { mode: 0o755 }
  )
  rejected = []
  asked = []
  const token = (account: string): string | null =>
    [BOB, CAROL_ON_GHES, DANA_ON_GHE_COM].includes(account) ? PICKED_KEY : null
  watcher = new GitAuthRequests({
    credential: async (req) => {
      asked.push(req)
      const t = token(req.account)
      return t ? { username: 'bob-at-server', password: t } : null
    },
    ghToken: async (account) => token(account),
    rejected: (account) => void rejected.push(account)
  }).watch(requestDir)
})

afterAll(() => {
  watcher?.close()
  fs.rmSync(root, { recursive: true, force: true })
})

beforeEach(() => {
  fs.rmSync(ghLog, { force: true })
  asked = []
})

describe('git credential helper', () => {
  it('get prints the username and token Koloft hands over, and leaves no request or reply behind', async () => {
    const r = await run(helper, [BOB, 'get'], {}, 'protocol=https\nhost=github.com\n\n')
    expect(r.status).toBe(0)
    expect(r.stdout).toBe('username=bob-at-server\npassword=gho_bob\n')
    expect(everyFileIn(requestDir)).toEqual([])
  })

  // CC§5
  it('hands the token to the git of a background copy too', async () => {
    const question = 'protocol=https\nhost=github.com\n\n'
    const r = await run(helper, [BOB, 'get'], envOfAForkCopy(), question)
    expect(r.stdout).toBe('username=bob-at-server\npassword=gho_bob\n')
  })

  it('hands Koloft the account and the protocol and host (port included) git asked about', async () => {
    await run(
      helper,
      ['127.0.0.1:3000/dev', 'get'],
      {},
      'protocol=http\nhost=127.0.0.1:3000\npath=acme/app.git\n\n'
    )
    expect(asked).toEqual([
      {
        kind: 'credential',
        account: '127.0.0.1:3000/dev',
        protocol: 'http',
        host: '127.0.0.1:3000'
      }
    ])
  })

  it('get for an account Koloft has no token for prints nothing, so git goes on without it', async () => {
    const r = await run(helper, ['github.com/eve', 'get'], {}, 'protocol=https\n\n')
    expect(r.status).toBe(0)
    expect(r.stdout).toBe('')
  })

  it('erase tells Koloft the token was turned down and returns without waiting for an answer', async () => {
    const r = await run(helper, ['github.com/carol', 'erase'], {}, 'protocol=https\n\n')
    expect(r.status).toBe(0)
    expect(r.ms).toBeLessThan(ERASE_RETURNS_WITHOUT_WAITING_MS)
    await expect
      .poll(() => rejected, { timeout: A_LOST_WATCH_EVENT_IS_SWEPT_UP_MS })
      .toEqual(['github.com/carol'])
  })

  it('store is swallowed: Koloft keeps the token, git never writes it anywhere', async () => {
    const r = await run(helper, [BOB, 'store'], {}, 'protocol=https\nusername=bob\npassword=x\n\n')
    expect(r.status).toBe(0)
    expect(r.stdout).toBe('')
  })

  it('with Koloft gone it fails with one line, at once when the request folder is missing', async () => {
    const lonely = path.join(root, 'lonely')
    fs.writeFileSync(lonely, gitCredentialHelperScript(path.join(root, 'no-such-dir')), {
      mode: 0o755
    })
    const r = await run(lonely, [BOB, 'get'], {}, 'protocol=https\n\n')
    expect(r.status).toBe(1)
    expect(r.stderr).toBe('koloft: could not reach Koloft for git credentials.\n')
  })

  it(
    'with nobody answering it gives up after its wait with the same line, and takes its request back',
    async () => {
      const silentDir = path.join(root, 'silent')
      fs.mkdirSync(silentDir)
      const silent = path.join(root, 'silent-helper')
      fs.writeFileSync(silent, gitCredentialHelperScript(silentDir), { mode: 0o755 })
      const r = await run(silent, [BOB, 'get'], {}, 'protocol=https\n\n')
      expect(r.status).toBe(1)
      expect(r.stderr).toBe('koloft: could not reach Koloft for git credentials.\n')
      expect(fs.readdirSync(silentDir)).toEqual([])
    },
    GIT_AUTH_WAITS_MS + 5000
  )
})

describe('gh wrapper', () => {
  const gh = (): string => path.join(scripts, 'gh')

  it('outside a picked repository it is the next gh, gh auth login included', async () => {
    const r = await run(gh(), ['auth', 'login'], { GITHUB_TOKEN: 'mine' })
    expect(r.status).toBe(0)
    expect(fs.readFileSync(ghLog, 'utf8')).toBe(
      'argv=auth login token= host= github_token=mine enterprise=\n'
    )
  })

  it("inside a picked repository it refuses gh's own sign-in commands", async () => {
    const r = await run(gh(), ['auth', 'login'], inPickedRepo)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('Koloft git account github.com/bob')
    expect(r.stderr).toContain('Settings ▸ Connectors')
    expect(fs.existsSync(ghLog)).toBe(false)
  })

  it('a repository picked for a GitLab account leaves gh alone: no request, no refused sign-in', async () => {
    const r = await run(gh(), ['auth', 'login'], {
      ...pickedFor('gitlab.com/dev', 'gitlab', 'gitlab.com'),
      GH_TOKEN: 'mine'
    })
    expect(r.status).toBe(0)
    expect(fs.readFileSync(ghLog, 'utf8')).toBe(
      'argv=auth login token=mine host= github_token= enterprise=\n'
    )
    expect(asked).toEqual([])
  })

  it('a picked account Koloft has no token for stops gh with a pointer to Settings', async () => {
    const r = await run(gh(), ['pr', 'view'], {
      ...inPickedRepo,
      GIT_CONFIG_VALUE_0: 'github.com/eve'
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('did not hand over the token for github.com/eve')
    expect(r.stderr).toContain('Settings ▸ Connectors')
    expect(fs.existsSync(ghLog)).toBe(false)
  })

  it("in the butler's folder, and below it, gh is koloft gh with the same words, so Koloft's process signs it in; a folder whose name only starts the same is not the butler's", async () => {
    const below = path.join(butlerFolder, 'notes')
    const lookalike = `${butlerFolder}-old`
    for (const d of [below, lookalike]) fs.mkdirSync(d, { recursive: true })
    await run(gh(), ['pr', 'view', '389', '--repo', 'acme/app'], {}, '', butlerFolder)
    await run(gh(), ['issue', 'list', '-R', 'acme/app'], {}, '', below)
    await run(gh(), ['pr', 'list'], {}, '', lookalike)
    expect(fs.readFileSync(ghLog, 'utf8')).toBe(
      'koloft gh pr view 389 --repo acme/app\nkoloft gh issue list -R acme/app\n' +
        'argv=pr list token= host= github_token= enterprise=\n'
    )
  })

  it("in the butler's folder a Codex tab's linked copy runs the koloft of that tab's own shim folder", async () => {
    const tabShim = path.join(root, 'butler tab shim')
    fs.mkdirSync(tabShim)
    fs.symlinkSync(gh(), path.join(tabShim, 'gh'))
    fs.writeFileSync(
      path.join(tabShim, 'koloft'),
      `#!/bin/sh\necho "tab koloft $*" >> '${ghLog}'\n`,
      { mode: 0o755 }
    )
    await run(path.join(tabShim, 'gh'), ['pr', 'list'], {}, '', butlerFolder)
    expect(fs.readFileSync(ghLog, 'utf8')).toBe('tab koloft gh pr list\n')
  })

  it('skips another copy of itself on PATH, as a Codex tab links it into its own shim folder', async () => {
    const tabShim = path.join(root, 'tab shim')
    fs.mkdirSync(tabShim)
    fs.symlinkSync(gh(), path.join(tabShim, 'gh'))
    const r = await run(path.join(tabShim, 'gh'), ['pr', 'list'], {
      PATH: `${tabShim}:${scripts}:${realGhDir}:/usr/bin:/bin`
    })
    expect(r.status).toBe(0)
    expect(fs.readFileSync(ghLog, 'utf8')).toBe(
      'argv=pr list token= host= github_token= enterprise=\n'
    )
  })

  it("stops with the other gh's path when the next gh on PATH is someone else's wrapper that execs this one again", async () => {
    const otherWrapperDir = path.join(root, 'other wrapper')
    fs.mkdirSync(otherWrapperDir)
    const otherGh = path.join(otherWrapperDir, 'gh')
    fs.writeFileSync(otherGh, `#!/bin/sh\nexec '${gh()}' "$@"\n`, { mode: 0o755 })
    const r = await run(
      gh(),
      ['auth', 'status'],
      { PATH: `${scripts}:${otherWrapperDir}:${realGhDir}:/usr/bin:/bin` },
      '',
      root,
      A_LOOP_IS_KILLED_AFTER_MS
    )
    expect(r.status).toBe(1)
    expect(r.stderr).toContain(otherGh)
    expect(fs.existsSync(ghLog)).toBe(false)
  })

  it('a wrapper that takes itself off PATH and execs gh comes back once and then reaches the real gh', async () => {
    const politeDir = path.join(root, 'polite wrapper')
    fs.mkdirSync(politeDir)
    fs.writeFileSync(
      path.join(politeDir, 'gh'),
      `#!/bin/sh\nPATH='${scripts}:${realGhDir}:/usr/bin:/bin' exec gh "$@"\n`,
      { mode: 0o755 }
    )
    const r = await run(
      gh(),
      ['pr', 'list'],
      { PATH: `${scripts}:${politeDir}:${realGhDir}:/usr/bin:/bin` },
      '',
      root,
      A_LOOP_IS_KILLED_AFTER_MS
    )
    expect(r.status).toBe(0)
    expect(fs.readFileSync(ghLog, 'utf8')).toBe(
      'argv=pr list token= host= github_token= enterprise=\n'
    )
  })

  it('a gh the next gh starts as its own process, as an extension or alias does, still runs', async () => {
    const extDir = path.join(root, 'gh with extension')
    fs.mkdirSync(extDir)
    fs.writeFileSync(
      path.join(extDir, 'gh'),
      `#!/bin/sh\nif [ "$1" = ext ]; then gh pr list; exit $?; fi\nexec '${path.join(realGhDir, 'gh')}' "$@"\n`,
      { mode: 0o755 }
    )
    const r = await run(
      gh(),
      ['ext'],
      { PATH: `${scripts}:${extDir}:/usr/bin:/bin` },
      '',
      root,
      A_LOOP_IS_KILLED_AFTER_MS
    )
    expect(r.status).toBe(0)
    expect(fs.readFileSync(ghLog, 'utf8')).toBe(
      'argv=pr list token= host= github_token= enterprise=\n'
    )
  })
})

describe("whose sign-in a session's gh uses, server by server", () => {
  const PICKS = [
    { account: BOB, platform: 'github', host: 'github.com' },
    { account: CAROL_ON_GHES, platform: 'ghes', host: 'ghe.example.com:8443' },
    { account: DANA_ON_GHE_COM, platform: 'ghes', host: 'acme.ghe.com' }
  ]
  const SERVERS = PICKS.map(({ host }) => host)
  const NAMES_IN_A_QUESTION = [
    ...SERVERS.map((server) => ({ name: server, server })),
    { name: 'gist.github.com', server: 'github.com' },
    { name: 'GitHub.com', server: 'github.com' }
  ]
  const A_KEY_IN_THE_ENVIRONMENT = Object.fromEntries(
    ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN'].map((name) => [
      name,
      'key-in-the-environment'
    ])
  )
  const computersKeyFor = (server: string): string => `computers-key-for-${server}`

  // PLATFORM§49
  const hostnameFlagTakesNoPort = (server: string): string => server.split(':')[0]

  // PLATFORM§49
  const GH_SENDS_ITS_KEY_FOR_THE_SERVER = `#!/bin/sh
if [ "$1 $2" = "pr checkout" ]; then git credential fill; exit; fi
host="$GH_HOST"
[ "$3" = --hostname ] && host="$4"
if [ "$1 $2 $3" = "auth git-credential get" ]; then
  host="$(sed -n '/^$/q;s/^host=//p' | tr A-Z a-z)"
  host="\${host#gist.}"
fi
case "\${host:=github.com}" in
  github.com|*.ghe.com) key="\${GH_TOKEN:-$GITHUB_TOKEN}" ;;
  *) key="\${GH_ENTERPRISE_TOKEN:-$GITHUB_ENTERPRISE_TOKEN}" ;;
esac
[ -n "$key" ] || key="${computersKeyFor('$host')}"
printf 'host=%s\\nusername=someone\\npassword=%s\\n' "$host" "$key"
`

  let helperOnTheMachine: string
  let ghDir: string

  beforeAll(() => {
    ghDir = path.join(root, 'gh that sends a key')
    fs.mkdirSync(ghDir)
    fs.writeFileSync(path.join(ghDir, 'gh'), GH_SENDS_ITS_KEY_FOR_THE_SERVER, { mode: 0o755 })
    helperOnTheMachine = path.join(root, 'helper on the machine')
    fs.writeFileSync(
      helperOnTheMachine,
      `#!/bin/sh\n[ "$2" = get ] && printf 'username=x\\npassword=${PICKED_KEY}\\n'\n`
    )
  })

  type Who = 'the picked account' | 'the computer' | 'nobody'

  function serverSees(sent: string, pickedFor?: string): Who {
    const server = /^host=(.*)$/m.exec(sent)?.[1] ?? ''
    const key = /^password=(.*)$/m.exec(sent)?.[1]
    if (key === PICKED_KEY && server === pickedFor) return 'the picked account'
    return key === computersKeyFor(server) ? 'the computer' : 'nobody'
  }

  describe.each(PLACES)('on $where', ({ where, shell, wrapper }) => {
    let gh: string

    beforeAll(() => {
      const dir = path.join(root, `signs in on ${where}`)
      fs.mkdirSync(dir)
      gh = path.join(dir, 'gh')
      fs.writeFileSync(gh, wrapper(), { mode: 0o755 })
    })

    const inRepo = (pick: [string, string][]): NodeJS.ProcessEnv => ({
      PATH: `${path.dirname(gh)}:${ghDir}:/usr/bin:/bin`,
      ...gitConfig([
        ...pick,
        ['koloft.helper', helperOnTheMachine],
        ['credential.helper', ''],
        ['credential.helper', `!${shell} '${gh}' auth git-credential`]
      ])
    })

    const plainGhSends = async (env: NodeJS.ProcessEnv, named: string[] = []): Promise<string> =>
      (await run(shell, [gh, 'api', 'user', ...named], env)).stdout

    const naming = (server: string): string[] => ['--hostname', hostnameFlagTakesNoPort(server)]

    const passwordQuestion = (server: string): string => `protocol=https\nhost=${server}\n\n`

    it.each(PICKS)(
      'with $account picked, gh is that account on its own server, and signed in as nobody on every other one',
      async ({ account, platform, host }) => {
        const env = { ...inRepo(pickOf(account, platform, host)), ...A_KEY_IN_THE_ENVIRONMENT }
        expect(serverSees(await plainGhSends(env), host)).toBe('the picked account')
        for (const server of SERVERS.filter((s) => s !== host))
          expect(serverSees(await plainGhSends(env, naming(server)), host), server).toBe('nobody')
      }
    )

    it.each(PICKS)(
      'with $account picked, a git set up to ask gh for passwords gets that account’s for its own server, the gists of github.com and a name in capital letters too, and the computer’s own for every other one',
      async ({ account, platform, host }) => {
        const env = inRepo(pickOf(account, platform, host))
        for (const { name, server } of NAMES_IN_A_QUESTION) {
          const r = await run('git', ['credential', 'fill'], env, passwordQuestion(name))
          expect(serverSees(r.stdout, host), name).toBe(
            server === host ? 'the picked account' : 'the computer'
          )
        }
      }
    )

    it('a caller that keeps the pipe open gets its password at the blank line that ends the question, and the help with no question at all', async () => {
      const onAnOpenPipe = (word: string, input: string): Promise<Run> =>
        run(
          shell,
          [gh, 'auth', 'git-credential', word],
          inRepo(pickOf(BOB, 'github', 'github.com')),
          input,
          root,
          0,
          THE_CALLER_KEEPS_THE_PIPE_OPEN_FOR_MS
        )
      const password = await onAnOpenPipe('get', passwordQuestion('github.com'))
      expect(serverSees(password.stdout, 'github.com')).toBe('the picked account')
      expect(password.ms).toBeLessThan(THE_CALLER_KEEPS_THE_PIPE_OPEN_FOR_MS)
      const help = await onAnOpenPipe('--help', '')
      expect(help.stdout, 'the real gh ran').not.toBe('')
      expect(help.ms).toBeLessThan(THE_CALLER_KEEPS_THE_PIPE_OPEN_FOR_MS)
    })

    it('a git that gh itself starts, as gh pr checkout does, gets the computer’s own password for another server too, not what gh was given', async () => {
      const env = inRepo(pickOf(BOB, 'github', 'github.com'))
      const words = [gh, 'pr', 'checkout', '1', '--recurse-submodules']
      for (const server of SERVERS.filter((s) => s !== 'github.com')) {
        const r = await run(shell, words, env, passwordQuestion(server))
        expect(serverSees(r.stdout, 'github.com'), server).toBe('the computer')
      }
    })

    it.each([
      { picked: 'no account', pick: [] },
      { picked: 'a GitLab account', pick: pickOf('gitlab.com/dev', 'gitlab', 'gitlab.com') }
    ])('with $picked picked, gh is the computer’s own sign-in everywhere', async ({ pick }) => {
      for (const server of SERVERS)
        expect(serverSees(await plainGhSends(inRepo(pick), naming(server))), server).toBe(
          'the computer'
        )
    })
  })
})

describe('plain gh in a session asks the owner before one of the few hard-to-undo commands', () => {
  const TAB = { KOLOFT_TAB_ID: 'tab-1' }
  const ALLOWED = 0
  const NOT_ALLOWED = 3
  const DELETE_REPO = ['repo', 'delete', 'o/r', '--yes']
  const WHERE = PLACES.map((place) => ({ ...place, folder: `asks on ${place.where}` }))
  type Place = (typeof WHERE)[number]
  let askingGhDir: string
  let runs = 0

  const RECORDS_ITS_WORDS = (name: string): string =>
    `{ for a in "$@"; do printf '%s\\0' "$a"; done; printf '\\n\\0'; } >> "$RUN/${name}"
cat > "$RUN/${name}-stdin"`

  beforeAll(() => {
    for (const { folder, wrapper } of WHERE) {
      const dir = path.join(root, folder)
      fs.mkdirSync(dir)
      fs.writeFileSync(path.join(dir, 'gh'), wrapper(), { mode: 0o755 })
      fs.writeFileSync(
        path.join(dir, 'koloft'),
        `#!/bin/sh\n${RECORDS_ITS_WORDS('koloft')}\n[ "$OWNER" = 0 ] || echo "Koloft's own words" >&2\nexit "$OWNER"\n`,
        { mode: 0o755 }
      )
    }
    askingGhDir = path.join(root, 'the real gh')
    fs.mkdirSync(askingGhDir)
    fs.writeFileSync(
      path.join(askingGhDir, 'gh'),
      `#!/bin/sh\n${RECORDS_ITS_WORDS('gh')}\necho "$GH_TOKEN" > "$RUN/gh-token"\n`,
      { mode: 0o755 }
    )
  })

  interface PlainGh extends Run {
    askedWith: string[][]
    ghRanWith: string[][]
    ghRead: string
    koloftRead: string
    ghToken: string
  }

  async function plainGh(
    { folder, shell }: Place,
    words: string[],
    opts: { owner?: number; env?: NodeJS.ProcessEnv; input?: string; cwd?: string } = {}
  ): Promise<PlainGh> {
    const dir = path.join(root, `run-${++runs}`)
    fs.mkdirSync(dir)
    const read = (name: string): string => {
      const file = path.join(dir, name)
      return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
    }
    const callsOf = (name: string): string[][] =>
      read(name)
        .split('\n\0')
        .slice(0, -1)
        .map((call) => call.split('\0').slice(0, -1))
    const r = await run(
      shell,
      [path.join(root, folder, 'gh'), ...words],
      {
        PATH: `${path.join(root, folder)}:${askingGhDir}:/usr/bin:/bin`,
        RUN: dir,
        OWNER: String(opts.owner ?? ALLOWED),
        ...TAB,
        ...opts.env
      },
      opts.input,
      opts.cwd
    )
    return {
      ...r,
      askedWith: callsOf('koloft'),
      ghRanWith: callsOf('gh'),
      ghRead: read('gh-stdin'),
      koloftRead: read('koloft-stdin'),
      ghToken: read('gh-token').trim()
    }
  }

  describe.each(WHERE)('on $where', (place) => {
    it.concurrent.each(ASKED_COMMANDS.map(({ words }) => ({ words, typed: words.join(' ') })))(
      'gh $typed: Koloft is asked once, with words that show the owner the same dialog and hold no value, and the real gh then gets every word',
      async ({ words }) => {
        const r = await plainGh(place, words)
        expect(r.askedWith).toHaveLength(1)
        const [[verb, ...sent]] = r.askedWith
        expect(verb).toBe('gh-ask')
        expect(ghAskOf(sent)).toEqual(ghAskOf(words))
        expect(sent.join('\n')).not.toContain(THE_VALUE)
        expect(r.ghRanWith).toEqual([words])
      }
    )

    it.concurrent.each(NEVER_ASKED_COMMANDS.map((words) => ({ words, typed: words.join(' ') })))(
      'gh $typed: runs without a word to Koloft',
      async ({ words }) => {
        const r = await plainGh(place, words)
        expect(r.askedWith).toEqual([])
        expect(r.ghRanWith).toEqual([words])
      }
    )

    it.each([
      [['secret', 'set', 'NPM_TOKEN', '--body', THE_VALUE]],
      [['secret', 'set', 'NPM_TOKEN', `--body=${THE_VALUE}`]],
      [['secret', 'set', 'NPM_TOKEN', '-b', THE_VALUE]],
      [['secret', 'set', 'NPM_TOKEN', `-b${THE_VALUE}`]],
      [['secret', 'set', 'NPM_TOKEN', `-b=${THE_VALUE}`]],
      [['secret', 'set', 'NPM_TOKEN', '-ub', THE_VALUE]],
      [['secret', 'set', 'NPM_TOKEN', `-ub${THE_VALUE}`]],
      [['secret', '-R', 'o/r', 'set', 'NPM_TOKEN', '-b', `line one\n${THE_VALUE}`]],
      [['-R', 'o/r', 'variable', 'set', 'REGION', '-b', THE_VALUE]],
      [['secret', '--body', THE_VALUE, 'set', 'NPM_TOKEN']],
      [['variable', 'set', `REGION=${THE_VALUE}`]],
      ...[
        ['-f', `value=${THE_VALUE}`],
        [`-fvalue=${THE_VALUE}`],
        [`-F=value=${THE_VALUE}`],
        ['--field', `value=${THE_VALUE}`],
        [`--raw-field=value=${THE_VALUE}`],
        ['-if', `value=${THE_VALUE}`],
        [`-iFvalue=${THE_VALUE}`],
        ['-H', `Authorization: token ${THE_VALUE}`],
        [`-HAuthorization: token ${THE_VALUE}`],
        ['--header', `Authorization: token ${THE_VALUE}`],
        [`--header=Authorization: token ${THE_VALUE}`],
        ['-iH', `Authorization: token ${THE_VALUE}`]
      ].map((field) => [['api', 'repos/o/r/actions/variables', '-f', 'name=REGION', ...field]])
    ])('the value in %j never reaches Koloft, and gh still gets it', async (words) => {
      const r = await plainGh(place, words)
      expect(r.askedWith).toHaveLength(1)
      expect(r.askedWith[0].join('\n')).not.toContain(THE_VALUE)
      expect(ghAskOf(r.askedWith[0].slice(1))).toEqual(ghAskOf(words))
      expect(r.ghRanWith).toEqual([words])
    })

    it('a value piped in reaches the real gh byte for byte, and Koloft never sees it', async () => {
      const piped = `${THE_VALUE}\n\n  two\n`
      const r = await plainGh(place, ['secret', 'set', 'NPM_TOKEN'], { input: piped })
      expect(r.askedWith).toHaveLength(1)
      expect(r.koloftRead).toBe('')
      expect(r.ghRead).toBe(piped)
    })

    it('when the owner does not allow it nothing runs, and the session hears only what Koloft said', async () => {
      const r = await plainGh(place, DELETE_REPO, { owner: NOT_ALLOWED })
      expect(r).toMatchObject({ status: 1, stderr: "Koloft's own words\n", ghRanWith: [] })
    })

    it.each([1, 2, 127, 143])(
      'when Koloft cannot be asked (its command ends with %i) nothing runs, and it says so',
      async (owner) => {
        const r = await plainGh(place, DELETE_REPO, { owner })
        expect(r.status).not.toBe(0)
        expect(r.stderr).toContain('could not be asked')
        expect(r.ghRanWith).toEqual([])
      }
    )

    it.each([
      ['the owner types it in a Workbench shell', { KOLOFT_UTIL: '1' }],
      ['it runs outside a Koloft tab', { KOLOFT_TAB_ID: '' }]
    ])('when %s, it runs without asking', async (_who, env) => {
      const r = await plainGh(place, DELETE_REPO, { env, owner: NOT_ALLOWED })
      expect(r.askedWith).toEqual([])
      expect(r.ghRanWith).toEqual([DELETE_REPO])
    })

    it('with no koloft next to the wrapper it runs without asking', async () => {
      const folder = `${place.folder}, no koloft`
      fs.mkdirSync(path.join(root, folder))
      fs.copyFileSync(path.join(root, place.folder, 'gh'), path.join(root, folder, 'gh'))
      const r = await plainGh({ ...place, folder }, DELETE_REPO, { owner: NOT_ALLOWED })
      expect(r.askedWith).toEqual([])
      expect(r.ghRanWith).toEqual([DELETE_REPO])
    })

    // PLATFORM§32
    it('a repository named in GH_REPO is the one the owner sees, unless the command names another', async () => {
      const seen = async (words: string[]): Promise<unknown> => {
        const r = await plainGh(place, words, { env: { GH_REPO: 'from/env' } })
        expect(r.ghRanWith).toEqual([words])
        return ghAskOf(r.askedWith[0].slice(1))
      }
      expect(await seen(['secret', 'set', 'NPM_TOKEN'])).toMatchObject({ target: 'from/env' })
      expect(await seen(['secret', 'set', 'NPM_TOKEN', '-R', 'o/r'])).toMatchObject({
        target: 'o/r'
      })
      for (const words of [
        ['repo', 'delete'],
        ['repo', 'edit', '--visibility', 'private']
      ])
        expect(await seen(words), 'gh repo does not read GH_REPO').toEqual(ghAskOf(words))
    })

    it('a gh of someone else’s that takes itself off PATH and runs gh again does not make it ask twice', async () => {
      const polite = path.join(root, `${place.folder}, polite`)
      fs.mkdirSync(polite)
      const ours = path.join(root, place.folder)
      fs.writeFileSync(
        path.join(polite, 'gh'),
        `#!/bin/sh\nPATH='${ours}:${askingGhDir}:/usr/bin:/bin' exec gh "$@"\n`,
        { mode: 0o755 }
      )
      const r = await plainGh(place, DELETE_REPO, {
        env: { PATH: `${ours}:${polite}:${askingGhDir}:/usr/bin:/bin` }
      })
      expect(r.askedWith).toHaveLength(1)
      expect(r.ghRanWith).toEqual([DELETE_REPO])
    })
  })

  it('a gh api call with text close to the most a command line takes is not held up', async () => {
    const paragraph = 'delete the keys '.repeat(7500)
    const words = ['api', 'repos/o/r/issues/5/comments']
    for (const field of ['a', 'b', 'c', 'd', 'e']) words.push(`-f${field}=${paragraph}`)
    const r = await run(
      '/bin/sh',
      [path.join(root, WHERE[0].folder, 'gh'), ...words],
      {
        PATH: `${path.join(root, WHERE[0].folder)}:${realGhDir}:/usr/bin:/bin`,
        LANG: 'en_US.UTF-8',
        ...TAB
      },
      '',
      root,
      A_SLOW_LOOK_AT_THIS_TAKES_FAR_LONGER_THAN_MS
    )
    expect(r.status).toBe(0)
  })

  it('after Allow in a picked repository the real gh still runs on the account’s token', async () => {
    const r = await plainGh(WHERE[0], DELETE_REPO, { env: inPickedRepo })
    expect(r.askedWith).toHaveLength(1)
    expect(r.ghToken).toBe('gho_bob')
  })

  it('in the butler’s folder it is handed to koloft gh, which asks, and is not asked about twice', async () => {
    const r = await plainGh(WHERE[0], DELETE_REPO, { cwd: butlerFolder })
    expect(r.askedWith).toEqual([['gh', ...DELETE_REPO]])
    expect(r.ghRanWith).toEqual([])
  })

  // CC§5 ADR-0052
  it.each([
    { place: WHERE[0], koloft: SHARED_FOLDER_AGENT_SHIM },
    { place: WHERE[1], koloft: REMOTE_AGENT_SHIM }
  ])(
    'in a background copy on $place.where gh pr create runs, and a hard-to-undo command does not, as Koloft would ask in the name of another session',
    async ({ place, koloft }) => {
      const folder = `${place.folder}, in a copy`
      const dir = path.join(root, folder)
      fs.mkdirSync(dir)
      fs.copyFileSync(path.join(root, place.folder, 'gh'), path.join(dir, 'gh'))
      fs.writeFileSync(path.join(dir, 'koloft'), koloft, { mode: 0o755 })
      const env = {
        KOLOFT_AGENT_DIR: requestDir,
        KOLOFT_PID_FILE: fileNamingTheRunningKoloft(root, process.pid),
        ...envOfAForkCopy()
      }
      const CREATE_PR = ['pr', 'create', '--fill']
      expect((await plainGh({ ...place, folder }, CREATE_PR, { env })).ghRanWith).toEqual([
        CREATE_PR
      ])
      const r = await plainGh({ ...place, folder }, DELETE_REPO, { env })
      expect(r.status).not.toBe(0)
      expect(r.stderr).toContain('this session runs in the background')
      expect(r.ghRanWith).toEqual([])
    }
  )

  it('while Koloft is not running, everyday commands and gh api calls still run, and only the hard-to-undo ones do not', async () => {
    const folder = 'koloft is not running'
    const dir = path.join(root, folder)
    fs.mkdirSync(dir)
    fs.copyFileSync(path.join(root, WHERE[0].folder, 'gh'), path.join(dir, 'gh'))
    fs.writeFileSync(path.join(dir, 'koloft'), SHARED_FOLDER_AGENT_SHIM, { mode: 0o755 })
    const env = { KOLOFT_AGENT_DIR: requestDir, KOLOFT_PID_FILE: path.join(root, 'no-pid-file') }
    for (const words of [
      ['pr', 'list'],
      ['api', 'repos/o/r'],
      ['api', 'repos/o/r/issues/5/comments', '-f', 'body=hi']
    ])
      expect((await plainGh({ ...WHERE[0], folder }, words, { env })).ghRanWith).toEqual([words])
    const r = await plainGh({ ...WHERE[0], folder }, DELETE_REPO, { env })
    expect(r.ghRanWith).toEqual([])
    expect(r.stderr).toContain('could not be asked')
  })
})
