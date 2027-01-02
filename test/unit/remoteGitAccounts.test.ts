import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import fs from 'fs'
import http from 'http'
import type { AddressInfo } from 'net'
import os from 'os'
import path from 'path'
import { spawn, spawnSync } from 'child_process'
import { ENV_NAMES_THAT_SWITCH_UPDATES } from '../../src/core/agent/registry'
import { REMOTE_ENV_LINES, remoteShCommand } from '../../src/main/remote/install'
import { formatRemoteKey } from '../../src/shared/remoteKey'
import {
  ASK_THE_LOGIN_SHELL,
  CLUE_ALL,
  RECEIVE_FILES,
  SYNC_FILES,
  fileLines,
  machineHelperScript,
  machinePaths,
  parseClueAll,
  parsePreflight,
  type UpdateSwitches
} from '../../src/main/remote/gitAccounts'
import {
  GitMachineAccounts,
  throughTempStore,
  type MachineClues
} from '../../src/main/gitMachineAccounts'
import { machineGhWrapperScript } from '../../src/main/gitCredentialScripts'
import { GITHUB_URL, credentialUrlOf, fileNameOf } from '../../src/main/gitConfigFile'
import { suggestFor } from '../../src/main/gitAccountSuggest'
import type { PushAccess } from '../../src/main/githubApi'
import { REMOTE_URLS } from '../../src/main/gitSshRemotes'
import type { RunResult } from '../../src/main/remote/ssh'
import type { GitAccount, GitAccountSuggestion, GitPlatform } from '../../src/shared/types'

let home: string

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-remote-git-')))
})

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true })
})

function sh(
  script: string,
  opts: { env?: NodeJS.ProcessEnv; input?: string; args?: string[] } = {}
): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync('sh', ['-c', script, 'sh', ...(opts.args ?? [])], {
    env: { PATH: '/usr/bin:/bin', HOME: home, GIT_CONFIG_NOSYSTEM: '1', ...opts.env },
    input: opts.input ?? '',
    encoding: 'utf8',
    cwd: home
  })
  return { status: r.status, stdout: r.stdout, stderr: r.stderr }
}

function onMachine(script: string, args: string[] = [], input = ''): ReturnType<typeof sh> {
  return sh(remoteShCommand(script, args), { input })
}

const bob: GitAccount = {
  id: 'git.example.com/bob',
  platform: 'other',
  url: 'https://git.example.com',
  host: 'git.example.com',
  login: 'bob',
  default: true,
  status: 'ok',
  addedAt: 1
}

describe('the environment every remote shell gets', () => {
  const INCLUDE_ONLY = 'printf %s "$GIT_CONFIG_PARAMETERS"'

  it('appends the Koloft include in the old one-quote form, once, after what was already there', () => {
    const fresh = sh(`${REMOTE_ENV_LINES}\n${REMOTE_ENV_LINES}\n${INCLUDE_ONLY}`)
    expect(fresh.stdout).toBe(`'include.path=${home}/.koloft/git-accounts/config'`)
    const kept = sh(`${REMOTE_ENV_LINES}\n${INCLUDE_ONLY}`, {
      env: { GIT_CONFIG_PARAMETERS: "'core.x'='1'" }
    })
    expect(kept.stdout).toBe(`'core.x'='1' 'include.path=${home}/.koloft/git-accounts/config'`)
  })

  it("lets git read the included file and the user's own entry together", () => {
    fs.mkdirSync(path.join(home, '.koloft/git-accounts'), { recursive: true })
    fs.writeFileSync(path.join(home, '.koloft/git-accounts/config'), '[koloft]\n\tprobe = yes\n')
    const r = sh(`${REMOTE_ENV_LINES}\ngit config --get koloft.probe; git config --get core.x`, {
      env: { GIT_CONFIG_PARAMETERS: "'core.x'='1'" }
    })
    expect(r.stdout).toBe('yes\n1\n')
  })

  // PLATFORM§37
  it('gives programs a UTF-8 locale the machine has (C.UTF-8, then en_US.UTF-8, then any) only when they would run in ASCII and no LC_ALL or LC_CTYPE was chosen: as LC_CTYPE beside no LANG or LANG=C, in place of a LANG the machine lacks', () => {
    const bin = path.join(home, '.local/bin')
    fs.mkdirSync(bin, { recursive: true })
    fs.writeFileSync(
      path.join(bin, 'locale'),
      '#!/bin/sh\n[ "$1" = -a ] && exec cat "$HOME/locales"\ncat "$HOME/charmap"\n',
      { mode: 0o755 }
    )
    const ASCII = 'ANSI_X3.4-1968\n'
    const after = (charmap: string, locales: string[], env: NodeJS.ProcessEnv = {}): string => {
      fs.writeFileSync(path.join(home, 'charmap'), charmap)
      fs.writeFileSync(path.join(home, 'locales'), locales.map((l) => `${l}\n`).join(''))
      return sh(`${REMOTE_ENV_LINES}\nprintf 'LANG=[%s] LC_CTYPE=[%s]' "$LANG" "$LC_CTYPE"`, {
        env
      }).stdout
    }
    const debian = ['C', 'C.utf8', 'POSIX', 'aa_DJ.utf8', 'en_US.utf8']
    expect(after(ASCII, debian)).toBe('LANG=[] LC_CTYPE=[C.utf8]')
    expect(after('US-ASCII\n', ['C', 'C.UTF-8', 'C.utf8', 'POSIX'])).toBe(
      'LANG=[] LC_CTYPE=[C.UTF-8]'
    )
    expect(after(ASCII, debian, { LANG: 'C' })).toBe('LANG=[C] LC_CTYPE=[C.utf8]')
    expect(after(ASCII, debian, { LANG: 'en_US.UTF-8' })).toBe('LANG=[C.utf8] LC_CTYPE=[]')
    expect(after(ASCII, ['C', 'POSIX', 'aa_DJ.utf8', 'en_US.utf8'])).toBe(
      'LANG=[] LC_CTYPE=[en_US.utf8]'
    )
    expect(after(ASCII, ['C', 'POSIX', 'de_DE.utf8'])).toBe('LANG=[] LC_CTYPE=[de_DE.utf8]')
    expect(after(ASCII, ['C', 'POSIX'], { LANG: 'C' })).toBe('LANG=[C] LC_CTYPE=[]')
    expect(after('UTF-8\n', debian, { LANG: 'en_US.UTF-8' })).toBe('LANG=[en_US.UTF-8] LC_CTYPE=[]')
    expect(after('ISO-8859-1\n', debian, { LANG: 'de_DE.ISO-8859-1' })).toBe(
      'LANG=[de_DE.ISO-8859-1] LC_CTYPE=[]'
    )
    expect(after(ASCII, debian, { LC_ALL: 'C' })).toBe('LANG=[] LC_CTYPE=[]')
    expect(after(ASCII, debian, { LC_CTYPE: 'C' })).toBe('LANG=[] LC_CTYPE=[C]')
  })
})

describe('what Koloft reads about a machine before it keeps an account there', () => {
  const answer = (git: string, platform = 'Linux x86_64', extra = ''): string =>
    `home /home/u\ngit ${git}\nplatform ${platform}\n${extra}`

  it('refuses git older than 2.13, the first with includeIf', () => {
    expect(parsePreflight(answer('git version 2.12.5'))?.gitTooOld).toBe(true)
    expect(parsePreflight(answer('git version 2.13.0'))?.gitTooOld).toBe(false)
    expect(parsePreflight(answer('git version 2.30.6'))?.gitTooOld).toBe(false)
    expect(parsePreflight(answer(''))?.git).toBeNull()
  })

  it('picks the sign-in tool build for the machine, and none on musl', () => {
    expect(parsePreflight(answer('git version 2.43.0', 'Linux aarch64'))?.gcmAsset).toBe(
      'linux-arm64'
    )
    expect(parsePreflight(answer('git version 2.43.0', 'Darwin arm64'))?.gcmAsset).toBe('osx-arm64')
    expect(
      parsePreflight(answer('git version 2.30.6', 'Linux x86_64', 'musl\n'))?.gcmAsset
    ).toBeNull()
  })

  it('says a machine with neither curl nor wget cannot fetch the sign-in tool, and tries no install', async () => {
    const scripts: string[] = []
    const ready = (extra: string): ReturnType<GitMachineAccounts['ready']> =>
      new GitMachineAccounts(async (_m, script) => {
        scripts.push(script)
        return { code: 0, stdout: answer('git version 2.43.0', 'Linux x86_64', extra), stderr: '' }
      }).ready('kt-x', true)

    expect(await ready('')).toEqual({
      ok: false,
      error: 'machine',
      message: expect.stringMatching(/^kt-x has neither curl nor wget/)
    })
    expect(scripts).toHaveLength(1)
    expect(parsePreflight(answer('git version 2.43.0', 'Linux x86_64', 'fetch\n'))?.fetch).toBe(
      true
    )
  })
})

describe('a token sent to a machine', () => {
  it('goes over stdin only and lands in a folder only its owner can open', async () => {
    const calls: { script: string; args: string[]; input?: string }[] = []
    const machine = new GitMachineAccounts(async (_m, script, args = [], opts = {}) => {
      calls.push({ script, args, input: opts.input })
      const r = onMachine(script, args, opts.input)
      return { code: r.status, stdout: r.stdout, stderr: r.stderr }
    })
    expect(await machine.writeToken('box', bob, 'TOKEN-123')).toBe(true)
    expect(JSON.stringify(calls.map((c) => [c.script, c.args]))).not.toContain('TOKEN-123')
    const dir = path.join(home, '.koloft/git-accounts')
    const file = path.join(dir, 'secrets', fileNameOf(bob.id))
    expect(fs.readFileSync(file, 'utf8')).toBe('TOKEN-123')
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700)
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
  })

  it('refuses a path that would leave the folder', () => {
    const r = onMachine(RECEIVE_FILES, ['secrets'], fileLines(new Map([['../escape', 'x']])))
    expect(r.status).not.toBe(0)
    expect(fs.existsSync(path.join(home, '.koloft/git-accounts/escape'))).toBe(false)
  })
})

describe('a file Koloft reads on a machine for a suggestion', () => {
  it("never brings the machine's gh token back to the Mac", async () => {
    const hosts = path.join(home, 'hosts.yml')
    fs.writeFileSync(
      hosts,
      'github.com:\n    oauth_token: gho_SECRET\n    git_protocol: https\n    user: bob\n'
    )
    const machine = new GitMachineAccounts(async (_m, script, args = []) => {
      const r = onMachine(script, args)
      return { code: r.status, stdout: r.stdout, stderr: r.stderr }
    })
    const read = await machine.clueFile('box', hosts)
    expect(read).toContain('user: bob')
    expect(read).not.toContain('gho_SECRET')
    expect(await machine.clueFile('box', path.join(home, 'missing.yml'))).toBeNull()
  })
})

describe('a suggestion for a repository on a machine', () => {
  const github: GitAccount = {
    ...bob,
    id: 'github.com/bob',
    platform: 'github',
    url: 'https://github.com',
    host: 'github.com'
  }

  function repo(name: string, url: string, config: string[][] = []): string {
    const dir = path.join(home, name)
    sh(`git init -q '${dir}' && git -C '${dir}' remote add origin '${url}'`)
    for (const [key, value] of config) sh(`git -C '${dir}' config '${key}' '${value}'`)
    return dir
  }

  async function suggestOnMachine(
    dir: string,
    oneTrip: boolean
  ): Promise<{ suggestion: GitAccountSuggestion; trips: string[] }> {
    const trips: string[] = []
    const machine = new GitMachineAccounts(async (_m, script, args = [], opts = {}) => {
      const r = onMachine(script, args, opts.input)
      trips.push(script === CLUE_ALL ? JSON.stringify([...parseClueAll(r.stdout)]) : r.stdout)
      return { code: r.status, stdout: r.stdout, stderr: r.stderr }
    })
    const clues: MachineClues = oneTrip
      ? await machine.cluesIn('box', dir)
      : {
          env: {},
          git: (cwd, args, { input }) => machine.clueGit('box', cwd, args, input),
          ssh: (args) => machine.clueSsh('box', args),
          readFile: (file) => machine.clueFile('box', file)
        }
    const suggestion = await suggestFor(
      dir,
      { network: false },
      {
        ...clues,
        home,
        githubUrl: GITHUB_URL,
        accounts: () => [github],
        serverOf: credentialUrlOf,
        pushAccess: async () => null
      }
    )
    return { suggestion, trips }
  }

  it.each<[string, string, string[][], string]>([
    [
      'gh',
      'https://github.com/acme/app.git',
      [['credential.https://github.com.helper', '!gh auth git-credential']],
      'gh-user'
    ],
    [
      'configured',
      'https://github.com/acme/app.git',
      [
        ['credential.https://github.com.username', 'bob'],
        ['credential.https://github.com.helper', '!printf "password=gho_%s\\n" FROM_HELPER']
      ],
      'config-user'
    ],
    ['in-url', 'https://bob@github.com/acme/app.git', [], 'url-user'],
    ['ssh', 'git@github.com:acme/app.git', [], 'none']
  ])(
    'takes one trip to the machine and finds what a trip per step finds: %s, %s',
    async (name, url, config, expected) => {
      fs.mkdirSync(path.join(home, '.config/gh'), { recursive: true })
      fs.writeFileSync(
        path.join(home, '.config/gh/hosts.yml'),
        'github.com:\n    oauth_token: gho_SECRET\n    user: bob\n'
      )
      const dir = repo(name, url, config)
      const [one, perStep] = [await suggestOnMachine(dir, true), await suggestOnMachine(dir, false)]
      expect(one.trips).toHaveLength(1)
      expect(one.trips.join('')).not.toMatch(/gho_SECRET|gho_FROM_HELPER/)
      expect(one.suggestion).toEqual(perStep.suggestion)
      expect('reason' in one.suggestion ? one.suggestion.reason : one.suggestion.kind).toBe(
        expected
      )
    }
  )
})

describe("the picked repositories' remote URLs a sync reads on a machine", () => {
  it('come back in one trip for every repository, the same as a trip per repository, a missing folder as nothing, a login banner ignored, and a failed trip as no answer at all', async () => {
    const make = (name: string, cmds: string): string => {
      const dir = path.join(home, name)
      sh(`git init -q '${dir}' && cd '${dir}' && ${cmds}`)
      return dir
    }
    const repos = [
      make('https', 'git remote add origin https://github.com/acme/app.git'),
      path.join(home, 'gone'),
      make(
        'two',
        'git remote add origin git@github.com:acme/app.git && git remote add up https://x.example/u.git && git config remote.origin.pushurl ssh://git@github.com:22/acme/app.git'
      ),
      make('bare', 'true')
    ]
    let trips = 0
    const machine = new GitMachineAccounts(async (m, script, args = [], opts = {}) => {
      trips++
      const r = onMachine(script, args, opts.input)
      if (m === 'down') return { code: 255, stdout: '', stderr: 'Connection closed' }
      const banner = m === 'chatty' ? 'Welcome to box\n' : ''
      return { code: r.status, stdout: banner + r.stdout, stderr: r.stderr }
    })
    const each = await machine.remoteUrlsOfEach('box', repos)
    expect(trips).toBe(1)
    const oneByOne = await Promise.all(
      repos.map(
        async (dir) =>
          (await machine.clueGit('box', dir, ['config', '--get-regexp', REMOTE_URLS])).stdout
      )
    )
    expect(each).toEqual(oneByOne)
    expect(each![0]).toContain('remote.origin.url https://github.com/acme/app.git')
    expect(each![2]).toContain('remote.origin.pushurl ssh://git@github.com:22/acme/app.git')
    expect([each![1], each![3]]).toEqual(['', ''])
    expect(await machine.remoteUrlsOfEach('chatty', repos)).toEqual(each)
    expect(await machine.remoteUrlsOfEach('down', repos)).toBeNull()
    trips = 0
    expect(await machine.remoteUrlsOfEach('box', [])).toEqual([])
    expect(trips).toBe(0)
  })
})

describe('the files Koloft keeps in step on a machine', () => {
  it('replaces the set each time, removing what is no longer listed', () => {
    const send = (files: Record<string, string>): void => {
      const r = onMachine(SYNC_FILES, [], fileLines(new Map(Object.entries(files))))
      expect(r.status).toBe(0)
    }
    send({ 'accounts/a.gitconfig': 'a', 'accounts/a.sh': 'x', config: 'one' })
    send({ 'accounts/b.gitconfig': 'b', config: 'two' })
    const dir = path.join(home, '.koloft/git-accounts')
    expect(fs.readdirSync(path.join(dir, 'accounts'))).toEqual(['b.gitconfig'])
    expect(fs.readFileSync(path.join(dir, 'config'), 'utf8')).toBe('two')
    expect(fs.readdirSync(dir).filter((n) => n.startsWith('.incoming'))).toEqual([])
  })
})

describe('the repository key of each folder on a machine', () => {
  it('stays with its own folder when the login shell prints a banner first, even one with no line end, and a short answer gives no key at all', async () => {
    const repo = (name: string): string => {
      const dir = path.join(home, name)
      sh(`git init -q '${dir}'`)
      return dir
    }
    const folders = [repo('one'), path.join(home, 'gone'), repo('two')]
    const machine = new GitMachineAccounts(async (m, script, args = [], opts = {}) => {
      const r = onMachine(script, args, opts.input)
      const banner = m === 'chatty' ? 'Welcome to box\n\x1b]0;box\x07' : ''
      const stdout = m === 'short' ? r.stdout.replace(/repo-key [^\n]*\n/, '') : r.stdout
      return { code: r.status, stdout: banner + stdout, stderr: r.stderr }
    })
    expect(await machine.repoKeys('chatty', folders)).toEqual([
      formatRemoteKey('chatty', path.join(home, 'one/.git')),
      null,
      formatRemoteKey('chatty', path.join(home, 'two/.git'))
    ])
    expect(await machine.repoKeys('short', folders)).toEqual([null, null, null])
  })
})

describe("an account's credential helper on a machine", () => {
  const paths = (): ReturnType<typeof machinePaths> => machinePaths(home, fileNameOf)

  function install(a: GitAccount): string {
    const file = paths().helper(a)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, machineHelperScript(a, paths()))
    return file
  }

  it("answers get from the machine's own token file, and nothing else", () => {
    const helper = install(bob)
    fs.mkdirSync(path.dirname(paths().secret(bob)), { recursive: true })
    fs.writeFileSync(paths().secret(bob), 'TOKEN-123')
    expect(sh(`sh '${helper}' '${bob.id}' get`).stdout).toBe('username=bob\npassword=TOKEN-123\n')
    expect(sh(`sh '${helper}' '${bob.id}' erase`).stdout).toBe('')
  })

  it("runs the machine's sign-in tool with the account's namespace, and the .NET switch reaches only it", () => {
    const carol: GitAccount = {
      ...bob,
      id: 'codeberg.org/carol',
      platform: 'gitea',
      url: 'https://codeberg.org',
      host: 'codeberg.org',
      login: 'carol',
      gcmNamespace: 'koloft-git-abc'
    }
    const helper = install(carol)
    fs.mkdirSync(path.join(paths().dir, 'gcm-state'), { recursive: true })
    const gcm = paths().gcmBin
    fs.mkdirSync(path.dirname(gcm), { recursive: true })
    fs.writeFileSync(
      gcm,
      `#!/bin/sh\nenv > "$HOME/gcm-env.txt"\ncat > "$HOME/gcm-in.txt"\nprintf 'username=OAUTH_USER\\npassword=FRESH\\n'\n`,
      { mode: 0o755 }
    )
    const r = sh(`sh '${helper}' '${carol.id}' get`, {
      env: { DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '' }
    })
    expect(r.stdout).toBe('username=carol\npassword=FRESH\n')
    const env = fs.readFileSync(path.join(home, 'gcm-env.txt'), 'utf8')
    expect(env).toContain('GCM_NAMESPACE=koloft-git-abc')
    expect(env).toContain(`GCM_PLAINTEXT_STORE_PATH=${paths().dir}/gcm-store`)
    expect(env).toContain('DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1')
    expect(fs.readFileSync(path.join(home, 'gcm-in.txt'), 'utf8')).toContain(
      'wwwauth[]=Basic realm="Gitea"'
    )
    const session = sh(`${REMOTE_ENV_LINES}\nenv`).stdout
    expect(session).not.toContain('DOTNET_SYSTEM_GLOBALIZATION_INVARIANT')
  })
})

describe("whether a machine's accounts still work and can push, asked from the machine", () => {
  const AZURE_SIGN_IN_PAGE = 203
  const WHO_AM_I: Record<string, { platform: GitPlatform; body: unknown }> = {
    '/user': { platform: 'github', body: { login: 'bob' } },
    '/api/v3/user': { platform: 'ghes', body: { login: 'bob' } },
    '/api/v4/user': { platform: 'gitlab', body: { username: 'bob' } },
    '/api/v1/user': { platform: 'gitea', body: { login: 'bob' } },
    '/2.0/user': { platform: 'bitbucket', body: { username: 'bob' } },
    '/acme/_apis/connectionData': {
      platform: 'azure',
      body: { authenticatedUser: { providerDisplayName: 'bob' } }
    }
  }
  const CAN_PUSH: PushAccess = { kind: 'push', allowed: true }
  const CANNOT_PUSH: PushAccess = { kind: 'push', allowed: false }
  type RepoAnswer = { status: number; body: unknown; means: PushAccess }
  const pushes = (body: unknown): RepoAnswer => ({ status: 200, body, means: CAN_PUSH })
  const readsOnly = (body: unknown): RepoAnswer => ({ status: 200, body, means: CANNOT_PUSH })
  const NOT_SEEN: RepoAnswer = { status: 404, body: { message: '404' }, means: { kind: 'none' } }
  const BLOCKED_APP: RepoAnswer = {
    status: 403,
    body: {
      message: 'the `acme-inc` organization has enabled OAuth App access restrictions, meaning…'
    },
    means: { kind: 'org-blocked', org: 'acme-inc' }
  }
  const WANTS_SSO: RepoAnswer = {
    status: 403,
    body: {
      message:
        'Resource protected by organization SAML enforcement. You must grant your OAuth token access to this organization.'
    },
    means: { kind: 'org-blocked', org: 'acme', sso: true }
  }
  const ONE_REPO_PER_PLATFORM: {
    platform: GitPlatform
    repoPath: string
    url: string
    answers: Record<string, RepoAnswer>
  }[] = [
    ...(['github', 'ghes'] as const).map((platform) => ({
      platform,
      repoPath: 'acme/app',
      url: `${platform === 'ghes' ? '/api/v3' : ''}/repos/acme/app`,
      answers: {
        pusher: pushes({ permissions: { push: true } }),
        reader: readsOnly({ permissions: { push: false } }),
        stranger: NOT_SEEN,
        blocked: BLOCKED_APP,
        unsigned: WANTS_SSO
      }
    })),
    {
      platform: 'gitlab',
      repoPath: 'grp/sub/app',
      url: '/api/v4/projects/grp%2Fsub%2Fapp',
      answers: {
        pusher: pushes({ permissions: { group_access: { access_level: 30 } } }),
        reader: readsOnly({ permissions: { group_access: { access_level: 20 } } })
      }
    },
    {
      platform: 'gitea',
      repoPath: 'acme/app',
      url: '/api/v1/repos/acme/app',
      answers: {
        pusher: pushes({ permissions: { push: true } }),
        reader: readsOnly({ permissions: { push: false } })
      }
    },
    {
      platform: 'bitbucket',
      repoPath: 'acme/app',
      url: '/2.0/user/permissions/repositories?q=repository.full_name%3D%22acme%2Fapp%22',
      answers: {
        pusher: pushes({ values: [{ permission: 'write' }] }),
        reader: readsOnly({ values: [{ permission: 'read' }] })
      }
    },
    {
      platform: 'azure',
      repoPath: 'acme/proj/_git/app',
      url: '/acme/proj/_apis/git/repositories/app?api-version=7.1',
      answers: { pusher: pushes({ name: 'app' }), stranger: NOT_SEEN }
    }
  ]
  const NEEDED_BESIDES_A_WEB_TOOL = 'base64 cat grep mktemp rm sed sh tail tr'.split(' ')
  // PLATFORM§103
  const GNU_WGET = `[ "$1" = --version ] && { echo 'GNU Wget 1.21.3 built on linux-gnu.'; exit 0; }
while [ $# -gt 0 ]; do
  case "$1" in -O) out="$2"; shift ;; -U) shift ;; -*) ;; *) url="$1" ;; esac
  shift
done
sed 's/^header = \\(.*\\)/header = "\\1"/' "$WGETRC" | /usr/bin/curl -q -s -K - -D "$out.head" -o "$out" "$url" || exit 4
sed -n 's/^HTTP/  HTTP/p' "$out.head" >&2
grep -q ' 401 ' "$out.head" && rm -f "$out"
exit 0`
  const BUSYBOX_WGET = `echo "wget: unrecognized option '--version'" >&2
echo 'BusyBox v1.32.1 multi-call binary.' >&2
exit 1`
  const WGET2 = `echo 'GNU Wget2 2.1.0 - multithreaded metalink/file/website downloader'`
  const USERS_CURLRC = 'fail\n'

  const keptEnv = {
    KOLOFT_GITHUB_API_URL: process.env.KOLOFT_GITHUB_API_URL,
    KOLOFT_BITBUCKET_API_URL: process.env.KOLOFT_BITBUCKET_API_URL
  }
  let platforms: http.Server
  let base: string
  let requests: number
  let Machines: typeof GitMachineAccounts

  const secretOf = (platform: GitPlatform, works: boolean): string =>
    `${works ? 'WORKING' : 'REVOKED'}-SECRET-${platform}`
  const pushSecretOf = (platform: GitPlatform, login: string): string =>
    `${login}-SECRET-${platform}`
  const azureHeaderOf = (token: string): string => Buffer.from(`:${token}`).toString('base64')
  const authorizationOf = (platform: GitPlatform, token: string): string =>
    platform === 'azure' ? `Basic ${azureHeaderOf(token)}` : `Bearer ${token}`

  beforeAll(async () => {
    platforms = http.createServer((req, res) => {
      requests++
      const sentBy = (p: GitPlatform, token: string): boolean =>
        req.headers.authorization === authorizationOf(p, token)
      const repo = ONE_REPO_PER_PLATFORM.find(({ url }) => url === req.url)
      const { platform } = repo ?? WHO_AM_I[req.url ?? '']
      const answer = repo
        ? Object.entries(repo.answers).find(([login]) =>
            sentBy(platform, pushSecretOf(platform, login))
          )?.[1]
        : sentBy(platform, secretOf(platform, true)) && {
            status: 200,
            body: WHO_AM_I[req.url ?? ''].body
          }
      if (answer) {
        res.writeHead(answer.status)
        return res.end(JSON.stringify(answer.body))
      }
      res.writeHead(platform === 'azure' ? AZURE_SIGN_IN_PAGE : 401)
      res.end('<html>Sign in</html>')
    })
    await new Promise<void>((r) => platforms.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(platforms.address() as AddressInfo).port}`
    for (const k of Object.keys(keptEnv)) process.env[k] = base
    vi.resetModules()
    Machines = (await import('../../src/main/gitMachineAccounts')).GitMachineAccounts
  })

  afterAll(async () => {
    for (const [k, v] of Object.entries(keptEnv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    platforms.closeAllConnections()
    await new Promise((r) => platforms.close(r))
  })

  beforeEach(() => {
    requests = 0
  })

  const urlOf = (platform: GitPlatform): string =>
    ({
      github: 'https://github.com',
      ghes: base,
      gitlab: base,
      gitea: base,
      bitbucket: 'https://bitbucket.org',
      azure: `${base}/acme`,
      other: base
    })[platform]

  function keptOnTheMachine(
    login: string,
    platform: GitPlatform,
    token: string | null,
    url = urlOf(platform)
  ): GitAccount {
    const { host } = new URL(url)
    const a: GitAccount = { ...bob, id: `${host}/${platform}-${login}`, platform, url, host, login }
    const at = machinePaths(home, fileNameOf)
    for (const [file, text] of [
      [at.helper(a), machineHelperScript(a, at)],
      ...(token ? [[at.secret(a), token]] : [])
    ]) {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, text)
    }
    return a
  }

  function machineWith(webTools: Record<string, string>): {
    accounts: GitMachineAccounts
    trips: { sent: string; back: string }[]
    commandLines: () => string
  } {
    const bin = path.join(home, 'only-these')
    const log = path.join(home, 'command-lines')
    fs.rmSync(bin, { recursive: true, force: true })
    fs.mkdirSync(bin)
    const put = (name: string, then: string): void =>
      fs.writeFileSync(
        path.join(bin, name),
        `#!/bin/sh\nprintf '%s\\n' "${name} $*" >> '${log}'\n${then}\n`,
        { mode: 0o755 }
      )
    for (const name of NEEDED_BESIDES_A_WEB_TOOL) {
      const real = ['/bin', '/usr/bin'].map((d) => path.join(d, name)).find((p) => fs.existsSync(p))
      put(name, `exec ${real} "$@"`)
    }
    for (const [name, script] of Object.entries(webTools)) put(name, script)
    const trips: { sent: string; back: string }[] = []
    const accounts = new Machines(
      (_m, script, args = [], opts = {}) =>
        new Promise<RunResult>((done) => {
          const child = spawn('/bin/sh', ['-c', script, 'sh', ...args], {
            env: { PATH: bin, HOME: home },
            cwd: home
          })
          const said = { stdout: '', stderr: '' }
          child.stdout.on('data', (d) => (said.stdout += d))
          child.stderr.on('data', (d) => (said.stderr += d))
          child.on('close', (code) => {
            trips.push({ sent: [script, ...args].join('\n'), back: said.stdout + said.stderr })
            done({ code, ...said })
          })
          child.stdin.on('error', () => {})
          child.stdin.end(opts.input ?? '')
        })
    )
    return { accounts, trips, commandLines: () => fs.readFileSync(log, 'utf8') }
  }

  function expectNoSecretSeenOutsideTheMachinesFiles(
    machine: ReturnType<typeof machineWith>,
    azureTokens: string[]
  ): void {
    const secrets = new RegExp(['SECRET', ...azureTokens.map(azureHeaderOf)].join('|'))
    for (const { sent, back } of machine.trips)
      for (const seen of [sent, back]) expect(seen).not.toMatch(secrets)
    expect(machine.commandLines()).not.toMatch(secrets)
  }

  const filesOnTheMachine = (): string[] =>
    (fs.readdirSync(path.join(home, '.koloft'), { recursive: true }) as string[]).sort()

  const WEB_TOOLS: [string, Record<string, string>][] = [
    ['curl', { curl: 'exec /usr/bin/curl "$@"' }],
    ['GNU wget', { wget: GNU_WGET }]
  ]

  it.each(WEB_TOOLS)(
    'with %s there, one trip tells for every platform which tokens work and which expired, a platform out of reach as offline, whatever the user’s own .curlrc says, and nothing about a server with no API or a token file that is gone; no token is sent, comes back, shows in a command line there or stays in a file',
    async (_name, webTool) => {
      const nobodyListensHere = 'http://127.0.0.1:9'
      const byPlatform = Object.values(WHO_AM_I).map(({ platform }) => platform)
      const kept = [
        ...byPlatform.flatMap((p) => [
          keptOnTheMachine('works', p, secretOf(p, true)),
          keptOnTheMachine('revoked', p, secretOf(p, false))
        ]),
        keptOnTheMachine('far', 'gitea', secretOf('gitea', true), nobodyListensHere),
        keptOnTheMachine('gone', 'gitlab', null),
        keptOnTheMachine('plain', 'other', 'REVOKED-SECRET-other')
      ]
      fs.writeFileSync(path.join(home, '.curlrc'), USERS_CURLRC)
      const filesBefore = filesOnTheMachine()
      const machine = machineWith(webTool)

      const health = await machine.accounts.health('box', kept)

      expect(
        Object.fromEntries(
          kept.map((a) => [`${a.platform} ${a.login}`, health.get(a.id) ?? 'unknown'])
        )
      ).toEqual({
        ...Object.fromEntries(
          byPlatform.flatMap((p) => [
            [`${p} works`, 'ok'],
            [`${p} revoked`, 'expired']
          ])
        ),
        'gitea far': 'offline',
        'gitlab gone': 'unknown',
        'other plain': 'unknown'
      })
      expect(machine.trips).toHaveLength(1)
      expect(machine.commandLines()).toContain(`${base}/api/v4/user`)
      expectNoSecretSeenOutsideTheMachinesFiles(
        machine,
        [true, false].map((works) => secretOf('azure', works))
      )
      expect(filesOnTheMachine()).toEqual(filesBefore)
    }
  )

  it('on a machine with neither curl nor GNU wget (no web tool at all, or only the wget of BusyBox or wget2) nothing is told about any account', async () => {
    const revoked = keptOnTheMachine('revoked', 'gitlab', secretOf('gitlab', false))
    const noneThatCanAsk: Record<string, string>[] = [{}, { wget: BUSYBOX_WGET }, { wget: WGET2 }]
    for (const webTool of noneThatCanAsk) {
      const machine = machineWith(webTool)
      const health = await machine.accounts.health('box', [revoked])
      expect(machine.trips).toHaveLength(1)
      expect(health.get(revoked.id)).toBe('unknown')
    }
    expect(requests).toBe(0)
  })

  it.each(WEB_TOOLS)(
    'with %s there, one trip tells for every account whether it can push to a repository, on every platform, and which organization blocks it for its app or for want of a single sign-on; a revoked token reads as expired and a missing token file as no access; no token is sent, comes back or shows in a command line there',
    async (_name, webTool) => {
      const machine = machineWith(webTool)
      for (const { platform, repoPath, answers } of ONE_REPO_PER_PLATFORM) {
        const logins = Object.keys(answers)
        const kept = [
          ...logins.map((l) => keptOnTheMachine(l, platform, pushSecretOf(platform, l))),
          keptOnTheMachine('revoked', platform, pushSecretOf(platform, 'revoked')),
          keptOnTheMachine('gone', platform, null)
        ]
        expect(await machine.accounts.pushAccess('box', kept, repoPath), platform).toEqual([
          ...logins.map((l) => answers[l].means),
          { kind: 'expired' },
          { kind: 'none' }
        ])
      }
      expect(machine.trips).toHaveLength(ONE_REPO_PER_PLATFORM.length)
      expectNoSecretSeenOutsideTheMachinesFiles(
        machine,
        ['pusher', 'stranger', 'revoked'].map((l) => pushSecretOf('azure', l))
      )
    }
  )

  it('nobody is said to be able or unable to push when the machine has no web tool, when ssh breaks, or when the platform cannot be reached for one of the accounts', async () => {
    const pusher = keptOnTheMachine('pusher', 'gitea', pushSecretOf('gitea', 'pusher'))
    const far = keptOnTheMachine('far', 'gitea', 'FAR-SECRET', 'http://127.0.0.1:9')
    const [, withCurl] = WEB_TOOLS[0]
    expect(await machineWith({}).accounts.pushAccess('box', [pusher], 'acme/app')).toBeNull()
    expect(
      await machineWith(withCurl).accounts.pushAccess('box', [pusher, far], 'acme/app')
    ).toBeNull()
    const unreachable = new Machines(async () => ({
      code: 255,
      stdout: '',
      stderr: 'Connection closed'
    }))
    expect(await unreachable.pushAccess('box', [pusher], 'acme/app')).toBeNull()
  })
})

describe('the gh wrapper on a machine', () => {
  it("hands gh the picked account's token from the machine, never one from the environment, and refuses gh auth there", () => {
    const realDir = path.join(home, 'real')
    const wrapDir = path.join(home, 'wrap')
    for (const d of [realDir, wrapDir]) fs.mkdirSync(d)
    fs.writeFileSync(
      path.join(realDir, 'gh'),
      '#!/bin/sh\nprintf "%s %s\\n" "$GH_HOST" "$GH_TOKEN"\n',
      { mode: 0o755 }
    )
    fs.writeFileSync(path.join(wrapDir, 'gh'), machineGhWrapperScript(), { mode: 0o755 })
    const helper = path.join(home, 'helper.sh')
    fs.writeFileSync(
      helper,
      `#!/bin/sh\n[ "$2" = get ] && printf 'username=bob\\npassword=GH-TOKEN\\n'\n`
    )
    const repo = path.join(home, 'repo')
    sh(`git init -q '${repo}'`)
    const config = path.join(home, 'picked.gitconfig')
    fs.writeFileSync(
      config,
      `[koloft]\n\taccount = github.com/bob\n\tplatform = github\n\thost = github.com\n\thelper = ${helper}\n`
    )
    const env = {
      PATH: `${wrapDir}:${realDir}:/usr/bin:/bin`,
      GIT_CONFIG_PARAMETERS: `'include.path=${config}'`,
      GH_TOKEN: 'USERS-OWN'
    }
    const api = spawnSync('gh', ['api', 'user'], { cwd: repo, env, encoding: 'utf8' })
    expect(api.stdout).toBe('github.com GH-TOKEN\n')
    const status = spawnSync('gh', ['auth', 'status'], { cwd: repo, env, encoding: 'utf8' })
    expect(status.status).toBe(1)
    expect(status.stderr).toContain('Settings ▸ Connectors')
  })
})

describe("Koloft's own gh run on a machine", () => {
  const LOGIN_SHELL_RUNS = (): number =>
    fs.existsSync(path.join(home, 'login-shell-runs'))
      ? fs.readFileSync(path.join(home, 'login-shell-runs'), 'utf8').split('\n').length - 1
      : 0

  function machineWhoseLoginShellSets(
    loginPath: string,
    picked: Record<string, string> = {
      account: 'github.com/bob',
      platform: 'github',
      host: 'github.com'
    }
  ): {
    repo: string
    gh: (runsIn?: string, about?: string) => ReturnType<GitMachineAccounts['gh']>
  } {
    const repo = path.join(home, 'repo')
    sh(`git init -q '${repo}'`)
    const helper = path.join(home, 'helper.sh')
    fs.writeFileSync(helper, `#!/bin/sh\n[ "$2" = get ] && printf 'password=GH-TOKEN\\n'\n`)
    for (const [k, v] of [...Object.entries(picked), ['helper', helper]])
      sh(`git -C '${repo}' config koloft.${k} '${v}'`)
    const brew = path.join(home, 'brew', 'bin')
    fs.mkdirSync(brew, { recursive: true })
    fs.writeFileSync(
      path.join(brew, 'gh'),
      `#!/bin/sh\necho "brew gh $GH_TOKEN $*"\nprintf '%s\\n' "$GH_HOST" "$GH_TOKEN" "$GH_ENTERPRISE_TOKEN" "$PWD" > '${home}/gh-signs-in-with'\n`,
      {
        mode: 0o755
      }
    )
    fs.writeFileSync(path.join(repo, 'gh'), '#!/bin/sh\necho "the folder\'s own gh"\n', {
      mode: 0o755
    })
    const shell = path.join(home, 'login-shell')
    fs.writeFileSync(
      shell,
      `#!/bin/sh\n[ "$1" = -lic ] || exit 2\necho run >> "$HOME/login-shell-runs"\necho "Welcome to the box"\nsleep 6 &\nPATH="${loginPath}" exec /bin/sh -c "$2"\n`,
      { mode: 0o755 }
    )
    const machine = new GitMachineAccounts(async (_m, script, args = []) => {
      const r = sh(script, { args, env: { SHELL: shell } })
      const banner = script === ASK_THE_LOGIN_SHELL ? 'Welcome to the box' : ''
      return { code: r.status, stdout: banner + r.stdout, stderr: r.stderr }
    })
    return {
      repo,
      gh: (runsIn = repo, about = repo) => machine.gh('box', about, ['api', 'user'], runsIn)
    }
  }

  it("finds a gh only the user's login shell puts on PATH, asking that shell once per machine, whatever it prints or leaves running", async () => {
    const machine = machineWhoseLoginShellSets(`${home}/brew/bin:/usr/bin:/bin`)
    for (let i = 0; i < 2; i++) {
      const r = await machine.gh()
      expect(r.stdout).toBe('brew gh GH-TOKEN api user\n')
      expect(r.missing).toBe(false)
    }
    expect(LOGIN_SHELL_RUNS()).toBe(1)
  })

  const ranWith = (): string[] =>
    fs.readFileSync(path.join(home, 'gh-signs-in-with'), 'utf8').split('\n')
  const KEY = 'GH-TOKEN'
  const NOT_THE_KEY_BUT_SET = expect.stringMatching(/^(?!GH-TOKEN$).+$/)

  // PLATFORM§49
  it.each([
    ['github.com', 'github', KEY, NOT_THE_KEY_BUT_SET],
    ['ghe.example.com', 'ghes', NOT_THE_KEY_BUT_SET, KEY],
    ['octo.ghe.com', 'ghes', KEY, NOT_THE_KEY_BUT_SET]
  ])(
    'with an account on %s picked signs in there with its key, and for another server never falls back to the machine’s own sign-in',
    async (host, platform, ghToken, ghEnterpriseToken) => {
      const machine = machineWhoseLoginShellSets(`${home}/brew/bin:/usr/bin:/bin`, {
        account: `${host}/bob`,
        platform,
        host
      })
      expect((await machine.gh()).missing).toBe(false)
      expect(ranWith().slice(0, 3)).toEqual([host, ghToken, ghEnterpriseToken])
    }
  )

  it('runs in the folder the agent is in, so its file paths keep working, signed in with the account of the repository the command is about', async () => {
    const machine = machineWhoseLoginShellSets(`${home}/brew/bin:/usr/bin:/bin`)
    const above = path.dirname(machine.repo)
    for (const folder of [machine.repo, above]) {
      expect((await machine.gh(folder)).code).toBe(0)
      const [host, key, , ranIn] = ranWith()
      expect([host, key, ranIn]).toEqual(['github.com', KEY, folder])
    }
  })

  it.each([
    ['of the repository the command is about', (gone: string) => [undefined, gone]],
    ['the agent is in', (gone: string) => [gone, undefined]]
  ])(
    'does not run when the folder %s is gone, and says which folder that is',
    async (_which, where) => {
      const machine = machineWhoseLoginShellSets(`${home}/brew/bin:/usr/bin:/bin`)
      const gone = path.join(path.dirname(machine.repo), 'gone')
      const said = await machine.gh(...where(gone))
      expect(said).toMatchObject({ stdout: '', missing: false })
      expect(said.code).not.toBe(0)
      expect(said.stderr).toContain(gone)
    }
  )

  it("takes only the absolute folders of the login shell's PATH, so a gh in the repository's folder never runs, and a machine with no gh asks its login shell once, then again only an hour later", async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const machine = machineWhoseLoginShellSets(`:.:bin:/usr/bin::/bin:`)
      for (let i = 0; i < 2; i++) {
        const r = await machine.gh()
        expect(r.missing).toBe(true)
        expect(r.stdout).toBe('')
      }
      expect(LOGIN_SHELL_RUNS()).toBe(1)
      vi.setSystemTime(Date.now() + 60 * 60_000)
      await machine.gh()
      expect(LOGIN_SHELL_RUNS()).toBe(2)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('what a tab on a machine gets from the login shell there', () => {
  const says = (...switches: string[]): RunResult => ({
    code: 0,
    stdout: ['', 'login-path /opt/tools/bin', ...switches, ''].join('\n'),
    stderr: ''
  })
  const UPDATES_ON = says()
  const UPDATES_OFF = says('DISABLE_UPDATES=1')
  const ON: UpdateSwitches = Object.fromEntries(
    ENV_NAMES_THAT_SWITCH_UPDATES.map((name) => [name, 'not-set'])
  )
  const OFF: UpdateSwitches = { ...ON, DISABLE_UPDATES: { value: '1' } }
  const NOTHING_KNOWN: UpdateSwitches = {}
  const NO_ANSWER: RunResult = { code: null, stdout: '', stderr: '' }
  const CANNOT_BE_ASKED = 'ssh cannot be started'

  function aMachine() {
    const answerToAsk: ((r: RunResult | Promise<RunResult>) => void)[] = []
    const accounts = new GitMachineAccounts(() => new Promise((said) => answerToAsk.push(said)))
    return {
      asks: () => answerToAsk.length,
      loginPath: () => accounts.loginPath('box'),
      aTabStarts: (shellFiles?: string) => accounts.updateSwitches('box', shellFiles),
      ask: async (n: number, isAnswered: RunResult | typeof CANNOT_BE_ASKED) => {
        answerToAsk[n - 1](
          isAnswered === CANNOT_BE_ASKED ? Promise.reject(new Error(isAnswered)) : isAnswered
        )
        await new Promise(setImmediate)
      }
    }
  }

  it('is asked for once by many tabs that start together, and by a tab after a shell file changed at once, though the ask before it still hangs; a tab waits only for what no answer told since the files changed, and an old answer that comes late replaces no newer one', async () => {
    const { asks, loginPath, aTabStarts, ask } = aMachine()
    const together = [1, 2, 3].map(() => aTabStarts('as first seen'))
    const path = loginPath()
    expect(asks()).toBe(1)
    await ask(1, UPDATES_OFF)
    expect(await path).toBe('/opt/tools/bin')
    for (const switches of together) expect(await switches()).toEqual(OFF)

    for (let tab = 1; tab <= 3; tab++) expect(await aTabStarts('as first seen')()).toEqual(OFF)
    expect(asks()).toBe(2)

    const afterAChange = [1, 2].map(() => aTabStarts('changed'))
    expect(asks()).toBe(3)
    const itWaits = afterAChange[0]()
    await ask(3, UPDATES_ON)
    expect(await itWaits).toEqual(ON)
    expect(await afterAChange[1]()).toEqual(ON)
    await ask(2, UPDATES_OFF)
    expect(await aTabStarts('changed')()).toEqual(ON)

    const slowInItsOtherSteps = aTabStarts('changed')
    expect(asks()).toBe(4)
    await ask(4, UPDATES_OFF)
    expect(await slowInItsOtherSteps()).toEqual(OFF)
  })

  it('is waited for when nothing is known yet, also by a tab whose look at the shell files failed', async () => {
    const { aTabStarts, ask } = aMachine()
    const itWaits = aTabStarts()()
    await ask(1, UPDATES_OFF)
    expect(await itWaits).toEqual(OFF)
  })

  it.each([
    { ends: 'first', order: [1, 2] },
    { ends: 'last', order: [2, 1] }
  ])(
    'comes from the ask before a shell file changed when that one ends $ends and the ask after the change gives no answer',
    async ({ order }) => {
      const { aTabStarts, ask } = aMachine()
      aTabStarts('as first seen')
      aTabStarts('changed')
      for (const nth of order) await ask(nth, nth === 1 ? UPDATES_OFF : NO_ANSWER)
      expect(await aTabStarts('changed')()).toEqual(OFF)
    }
  )

  it.each([
    { theShell: 'hangs until its time is over', says: NO_ANSWER, whoGetsIt: 'after the next' },
    {
      theShell: 'ends before it answers',
      says: { ...NO_ANSWER, code: 0, stdout: '\nlogin-path \n' },
      whoGetsIt: 'after the next'
    },
    {
      theShell: 'is cut off as the ssh link breaks',
      says: { ...NO_ANSWER, code: 255 },
      whoGetsIt: 'next'
    },
    { theShell: 'cannot even be asked', says: CANNOT_BE_ASKED, whoGetsIt: 'next' } as const
  ])(
    'stays what it was when a shell file changed and the shell there $theShell; what it says a minute later reaches the tab $whoGetsIt',
    async ({ says: noAnswer, whoGetsIt }) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        const { asks, aTabStarts, ask } = aMachine()
        aTabStarts('as first seen')
        await ask(1, UPDATES_OFF)
        const afterTheChange = aTabStarts('changed')()
        await ask(2, noAnswer)
        expect(await afterTheChange).toEqual(OFF)
        expect(await aTabStarts('changed')()).toEqual(OFF)
        expect(asks()).toBe(2)

        vi.setSystemTime(Date.now() + 61_000)
        const next = aTabStarts('changed')()
        expect(asks()).toBe(3)
        await ask(3, UPDATES_ON)
        expect(await next).toEqual(whoGetsIt === 'next' ? ON : OFF)
        expect(await aTabStarts('changed')()).toEqual(ON)
      } finally {
        vi.useRealTimers()
      }
    }
  )

  it('stays what it was when that shell gives no answer, and the shell is asked again only after a minute, or at once when a shell file changed; no tab waits for it while the files are as at its last answer', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const { asks, loginPath, aTabStarts, ask } = aMachine()
      const first = aTabStarts('as first seen')
      const firstPath = loginPath()
      await ask(1, CANNOT_BE_ASKED)
      expect(await firstPath).toBe('')
      expect(await first()).toEqual(NOTHING_KNOWN)
      expect(await loginPath()).toBe('')
      expect(await aTabStarts('as first seen')()).toEqual(NOTHING_KNOWN)
      expect(asks()).toBe(1)

      vi.setSystemTime(Date.now() + 61_000)
      const aMinuteLater = aTabStarts('as first seen')
      const pathThen = loginPath()
      expect(asks()).toBe(2)
      await ask(2, UPDATES_OFF)
      expect(await pathThen).toBe('/opt/tools/bin')
      expect(await aMinuteLater()).toEqual(OFF)

      const afterAChange = aTabStarts('changed')
      expect(asks()).toBe(3)
      await ask(3, NO_ANSWER)
      expect(await afterAChange()).toEqual(OFF)
      const afterAnotherChange = aTabStarts('changed again')
      expect(asks()).toBe(4)
      await ask(4, UPDATES_ON)
      expect(await afterAnotherChange()).toEqual(ON)

      for (const nth of [5, 6]) {
        expect(await aTabStarts('changed again')()).toEqual(ON)
        expect(asks()).toBe(nth)
        await ask(nth, NO_ANSWER)
        vi.setSystemTime(Date.now() + 61_000)
      }
      expect(await loginPath()).toBe('/opt/tools/bin')
      expect(asks()).toBe(6)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the Mac-side folder a machine sign-in passes through', () => {
  it('is private while in use and gone after success and after a failed copy', async () => {
    const root = path.join(home, 'machine-sign-in')
    let seen = ''
    await throughTempStore(root, async (dir) => {
      seen = dir
      expect(fs.statSync(dir).mode & 0o777).toBe(0o700)
      fs.writeFileSync(path.join(dir, 'token'), 'x')
    })
    expect(fs.existsSync(seen)).toBe(false)
    await expect(
      throughTempStore(root, async (dir) => {
        seen = dir
        throw new Error('copy failed')
      })
    ).rejects.toThrow('copy failed')
    expect(fs.existsSync(seen)).toBe(false)
    expect(fs.readdirSync(root)).toEqual([])
  })
})
