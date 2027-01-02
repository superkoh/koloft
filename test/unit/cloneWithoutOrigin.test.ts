import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Gh } from '../../src/core/gh'
import type { AccountOnAServer } from '../../src/main/checkedOutBranch'
import { GithubRepos, type GithubReposOptions } from '../../src/main/githubRepos'
import { addPrWorktree, pushBranch, readReadiness, type GitRun } from '../../src/main/gitSteps'
import type { Host } from '../../src/main/host/host'
import { localHost } from '../../src/main/host/localHost'
import { SshHost } from '../../src/main/host/sshHost'
import { projectDefaults, type ProjectDefaults } from '../../src/main/projectDefaults'
import { registerChannels } from '../../src/plugins/github/main/channels'
import { GithubLookup } from '../../src/plugins/github/main/lookup'
import { CHANNELS } from '../../src/plugins/github/shared/ipc'
import { formatRemoteKey } from '../../src/shared/remoteKey'
import { sanitizeLoadedSettings } from '../../src/shared/settingsOps'
import type { SessionDefaults, Settings } from '../../src/shared/types'
import { shellOnThisMacAsTheMachine } from './helpers/agentTabs'
import { tempFolderGoneAfterTheTest } from './helpers/tempFolder'

const MACHINE = 'devbox'
const BRANCH = 'fix/login'
const SOMEBODYS_PULL_REQUEST = 100
const SAM: AccountOnAServer = { platform: 'github', host: 'github.com', login: 'sam-work' }
const KIM: AccountOnAServer = { ...SAM, login: 'kim-fox' }

const SERVERS = {
  sam: { address: 'git@github.com:sam-work/shop.git', pullRequest: 12 },
  acme: { address: 'git@github.com:acme/shop.git', pullRequest: 34 },
  kim: { address: 'git@github.com:kim-fox/shop.git', pullRequest: 56 },
  lee: { address: 'git@github.com:lee-ray/shop.git', pullRequest: 78 },
  heroku: { address: 'git@heroku.com:shop.git', pullRequest: 90 }
}
type Server = keyof typeof SERVERS
type Remotes = Record<string, Server>

let home: string
let accounts: AccountOnAServer[]

const git = (dir: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.email=t@koloft.test', '-c', 'user.name=t', ...args], {
    cwd: dir,
    encoding: 'utf8',
    stdio: 'pipe'
  }).trim()

const folderOf = (server: Server): string =>
  path.join(home, 'servers', SERVERS[server].address.split('@')[1].replace(':', '/'))

function putAnSshThatReachesOnlyTheServersOfThisTestFirstOnPath(): void {
  const bin = path.join(home, '.local', 'bin')
  fs.mkdirSync(bin, { recursive: true })
  fs.writeFileSync(
    path.join(bin, 'ssh'),
    `#!/bin/sh
if [ "$1" = -G ]; then
  shift
  [ "$1" = -- ] && shift
  echo "hostname \${1#*@}"
  exit 0
fi
for word do at=$asked; asked=$word; done
cd '${path.join(home, 'servers')}'/"\${at#*@}" && exec git shell -c "$asked"
`,
    { mode: 0o755 }
  )
  vi.stubEnv('PATH', `${bin}:${process.env.PATH}`)
}

type Answered = 'everything' | 'only the names of the remotes' | 'nothing'
const whatIsAnswered = (): string => path.join(home, 'what-is-answered')

function fromNowOnIsAnswered(what: Answered): void {
  fs.writeFileSync(whatIsAnswered(), `${what}\n`)
  const bin = path.join(home, '.local', 'bin')
  const withoutThese = process.env.PATH!.replace(`${bin}:`, '')
  for (const [name, answersWhile] of [
    ['git', 'everything|only*'],
    ['sh', 'everything']
  ])
    fs.writeFileSync(
      path.join(bin, name),
      `#!/bin/sh
read -r answered <'${whatIsAnswered()}'
case $answered in ${answersWhile}) ;; *) kill -9 $$ ;; esac
PATH='${withoutThese}' exec ${name} "$@"
`,
      { mode: 0o755 }
    )
}

type SshRun = ReturnType<typeof shellOnThisMacAsTheMachine>

const overALinkThatCanBreak =
  (run: SshRun): SshRun =>
  async (cmd, opts) => {
    const answered = fs.existsSync(whatIsAnswered())
      ? fs.readFileSync(whatIsAnswered(), 'utf8').trim()
      : 'everything'
    const script = Buffer.from(cmd.split(' ').at(-1)!, 'base64').toString('utf8')
    const readsTheNames = script.includes('--get-regexp')
    return answered === 'everything' || (answered.startsWith('only') && readsTheNames)
      ? run(cmd, opts)
      : { code: 255, stdout: Buffer.alloc(0), stderr: 'client_loop: send disconnect: Broken pipe' }
  }

beforeEach(() => {
  home = fs.realpathSync(tempFolderGoneAfterTheTest('koloft-no-origin-'))
  accounts = [SAM]
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null')
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  vi.stubEnv('GIT_CONFIG_COUNT', '0')
  vi.stubEnv('GIT_SSH_COMMAND', '')
  putAnSshThatReachesOnlyTheServersOfThisTestFirstOnPath()
})

afterEach(() => vi.unstubAllEnvs())

function cloneWith(remotes: Remotes, pushDefault?: string): string {
  const dir = fs.mkdtempSync(path.join(home, 'clone-'))
  git(dir, 'init', '-q', '-b', BRANCH)
  git(dir, 'config', 'protocol.allow', 'never')
  for (const allowed of ['file', 'ssh']) git(dir, 'config', `protocol.${allowed}.allow`, 'always')
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'first')
  for (const [name, server] of Object.entries(remotes)) {
    git(dir, 'remote', 'add', name, SERVERS[server].address)
    if (fs.existsSync(folderOf(server))) continue
    fs.mkdirSync(folderOf(server), { recursive: true })
    git(folderOf(server), 'init', '-q', '--bare')
    const theirs = git(dir, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', server)
    git(
      dir,
      'push',
      '-q',
      folderOf(server),
      `HEAD:refs/heads/${BRANCH}`,
      `HEAD:refs/pull/${SERVERS[server].pullRequest}/head`,
      `${theirs}:refs/pull/${SOMEBODYS_PULL_REQUEST}/head`
    )
  }
  if (pushDefault) git(dir, 'config', 'remote.pushDefault', pushDefault)
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'my new work')
  return dir
}

const countsTwoIssuesAndOnePullRequest: Gh = async () => ({
  code: 0,
  stdout: JSON.stringify({
    data: { repository: { issues: { totalCount: 2 }, pullRequests: { totalCount: 1 } } }
  }),
  stderr: '',
  missing: false
})

const github = (): GithubReposOptions => ({
  accounts: () => accounts,
  gh: countsTwoIssuesAndOnePullRequest
})

const thisMac = (): Host =>
  localHost(new GithubRepos(github()), { moreSkillFoldersEveryAccountReads: () => [] })

const theMachine = (): Host =>
  new SshHost(MACHINE, {
    moreSkillFoldersInTheHome: () => [],
    run: overALinkThatCanBreak(
      shellOnThisMacAsTheMachine(
        () => home,
        () => '/bin/sh'
      )
    ),
    shell: () => ({ spawnCwd: '/' }),
    watch: () => {},
    unwatch: () => {},
    github: github(),
    tabs: {
      userData: home,
      controlDir: home,
      machinePackage: () => ({ dir: home, name: 'm-0000000000000000' }),
      alive: () => new Set(),
      firstHeartbeatDone: async () => {},
      loginPath: async () => '',
      updateSwitches: () => async () => ({}),
      wasATabHere: () => false
    }
  })

const gitOn = (host: Host, root: string): GitRun => {
  return (args, network) => host.gitRun(root, args, network)
}

interface Used {
  shown: Server | null
  counted: Server | null
  pullRequestOfTheBranch: Server | null
  offersANewPullRequest: boolean
  pushIsOnTo: string | null
  pushReached: Server[]
  pullRequestFetchedFrom: Server | null
}

async function whatEachPlaceUses(host: Host, root: string, dir: string): Promise<Used> {
  const lookup = new GithubLookup(host.github)
  const named = (text: string | null | undefined): Server | null =>
    (Object.keys(SERVERS) as Server[]).find((server) => {
      const repo = SERVERS[server].address.split(':')[1].replace('.git', '')
      return text === repo || text === `https://github.com/${repo}`
    }) ?? null
  const asked = await lookup.info(root)
  const info = asked.settled ? await asked.settled : asked.now
  const run = gitOn(host, root)
  const remote = await host.github.pushRemote(root)
  const ready = await readReadiness(run, remote)
  const pushed = await pushBranch(run, remote)
  const pushReached = (Object.keys(SERVERS) as Server[]).filter(
    (server) =>
      fs.existsSync(folderOf(server)) &&
      git(folderOf(server), 'rev-parse', `refs/heads/${BRANCH}`) === git(dir, 'rev-parse', 'HEAD')
  )
  expect(pushed.ok).toBe(pushReached.length > 0)
  const { remote: fetchedFrom } = await host.github.placeOf(root, true)
  const tree = await addPrWorktree(run, fetchedFrom, SOMEBODYS_PULL_REQUEST, 'theirs')
  return {
    shown: named(info?.repoUrl),
    counted: named((await lookup.openCounts(root))?.repo),
    pullRequestOfTheBranch:
      (Object.keys(SERVERS) as Server[]).find((s) => SERVERS[s].pullRequest === info?.pr) ?? null,
    offersANewPullRequest: info?.canPush ?? false,
    pushIsOnTo: ready!.pushRemote,
    pushReached,
    pullRequestFetchedFrom: tree.ok ? (git(tree.dir, 'log', '-1', '--format=%s') as Server) : null
  }
}

const NOTHING: Used = {
  shown: null,
  counted: null,
  pullRequestOfTheBranch: null,
  offersANewPullRequest: false,
  pushIsOnTo: null,
  pushReached: [],
  pullRequestFetchedFrom: null
}
const onlyLookedAt = (server: Server): Used => ({
  ...NOTHING,
  shown: server,
  counted: server,
  pullRequestOfTheBranch: server,
  pullRequestFetchedFrom: server
})
const everythingOn = (server: Server, remote: string): Used => ({
  ...onlyLookedAt(server),
  offersANewPullRequest: true,
  pushIsOnTo: remote,
  pushReached: [server]
})

const FORKED = { sam: 'sam', upstream: 'acme' } as const
const FORKED_BY_SEVERAL = { sam: 'sam', kim: 'kim', upstream: 'acme' } as const

describe.each([
  ['on this Mac', thisMac, (dir: string) => dir],
  ['over SSH', theMachine, (dir: string) => formatRemoteKey(MACHINE, dir)]
])('a workspace %s', (_where, start, rootAt) => {
  it.each<[string, Remotes, string | undefined, Used]>([
    [
      'my own copy and the original: all of it is on my copy',
      FORKED,
      undefined,
      everythingOn('sam', 'sam')
    ],
    [
      'copies of others and the original, where git pushes to one of the copies by default: all of it is on that one',
      { kim: 'kim', lee: 'lee', upstream: 'acme' },
      'lee',
      everythingOn('lee', 'lee')
    ],
    [
      'the copy of somebody else and the original: that copy is shown, and never pushed to',
      { kim: 'kim', upstream: 'acme' },
      undefined,
      onlyLookedAt('kim')
    ],
    [
      'the copy of somebody else and a server git pushes to by default: that copy is shown, and neither is pushed to',
      { heroku: 'heroku', kim: 'kim' },
      'heroku',
      onlyLookedAt('kim')
    ],
    [
      'copies of two others and the original: nothing is shown and nothing is pushed',
      { kim: 'kim', lee: 'lee', upstream: 'acme' },
      undefined,
      NOTHING
    ],
    [
      'the original and a server that is not GitHub: nothing is shown and nothing is pushed',
      { heroku: 'heroku', upstream: 'acme' },
      undefined,
      NOTHING
    ],
    [
      'an origin beside my own copy: all of it is on origin, as ever',
      { origin: 'acme', sam: 'sam' },
      'sam',
      everythingOn('acme', 'origin')
    ],
    [
      'one remote only, not called origin, of somebody else: all of it is on that one, as it is on an origin',
      { upstream: 'acme' },
      undefined,
      everythingOn('acme', 'upstream')
    ],
    [
      'one remote only, not called origin, on a server that is not GitHub: nothing is shown, and Push reaches it, as it does an origin',
      { heroku: 'heroku' },
      undefined,
      {
        ...NOTHING,
        pushIsOnTo: 'heroku',
        pushReached: ['heroku'],
        pullRequestFetchedFrom: 'heroku'
      }
    ]
  ])(
    'the panel, the counts in the sidebar, Push and the worktree of a pull request, in a clone with %s',
    async (_what, remotes, pushDefault, used) => {
      const dir = cloneWith(remotes, pushDefault)
      expect(await whatEachPlaceUses(start(), rootAt(dir), dir)).toEqual(used)
    }
  )

  it('a setting of origin left behind in its own git config, with no address, leaves it a clone with no origin: all of it is on my own copy', async () => {
    const dir = cloneWith(FORKED)
    git(dir, 'config', 'remote.origin.prune', 'true')
    expect(await whatEachPlaceUses(start(), rootAt(dir), dir)).toEqual(everythingOn('sam', 'sam'))
  })

  it.each<[string, Answered, Remotes, string]>([
    ['with an origin', 'nothing', { origin: 'acme', sam: 'sam' }, 'acme/shop'],
    ['with my own copy and the original', 'nothing', FORKED, 'sam-work/shop'],
    ['with my own copy and the original', 'only the names of the remotes', FORKED, 'sam-work/shop']
  ])(
    'in a clone %s, a look that is answered %s while the git menu opens or a push runs takes neither the panel nor the counts away afterwards',
    async (_what, answered, remotes, repo) => {
      const root = rootAt(cloneWith(remotes))
      const host = start()
      const lookup = new GithubLookup(host.github)
      const seen = async (): Promise<unknown> => ({
        panel: (await lookup.info(root)).now?.repoUrl,
        counts: (await lookup.openCounts(root))?.repo
      })
      const both = { panel: `https://github.com/${repo}`, counts: repo }
      expect(await seen()).toEqual(both)
      fromNowOnIsAnswered(answered)
      const remote = await host.github.pushRemote(root)
      const ready = await readReadiness(gitOn(host, root), remote)
      expect(ready?.pushRemote ?? null).toBeNull()
      fromNowOnIsAnswered('everything')
      expect(await seen()).toEqual(both)
    }
  )

  it.each<[string, Remotes]>([
    ['origin', { origin: 'acme' }],
    ['my own copy and the original', FORKED]
  ])(
    'in a clone whose remotes were %s and are all removed, Check again takes the panel and the counts away, and they stay away',
    async (_what, remotes) => {
      const dir = cloneWith(remotes)
      const root = rootAt(dir)
      const lookup = new GithubLookup(start().github)
      const isShown = async (force = false): Promise<unknown> => ({
        panel: !!(await lookup.info(root, { force })).now,
        counts: !!(await lookup.openCounts(root))
      })
      expect(await isShown()).toEqual({ panel: true, counts: true })
      for (const name of Object.keys(remotes)) git(dir, 'remote', 'remove', name)
      expect(await isShown(true)).toEqual({ panel: false, counts: false })
      expect(await isShown()).toEqual({ panel: false, counts: false })
    }
  )

  it('the pull request is found in a clone with my own copy and the original, though the look in another clone of my copy, whose origin has an address git cannot reach, just failed', async () => {
    const lookup = new GithubLookup(start().github)
    const lookIn = async (dir: string): Promise<unknown> => (await lookup.info(rootAt(dir))).settled
    const unreachable = cloneWith({ origin: 'sam' })
    git(unreachable, 'remote', 'set-url', 'origin', 'https://github.com/sam-work/shop.git')
    expect(await lookIn(unreachable)).toMatchObject({ pr: null, failed: true })
    expect(await lookIn(cloneWith(FORKED))).toMatchObject({
      pr: SERVERS.sam.pullRequest,
      failed: false
    })
  })

  it.each<[string, Remotes, AccountOnAServer, AccountOnAServer[], (object | null)[]]>([
    [
      'with nobody signing out tells the window its pull request',
      FORKED_BY_SEVERAL,
      SAM,
      [SAM],
      [{ pr: SERVERS.sam.pullRequest, canPush: true, pending: false }]
    ],
    [
      'that ends after a sign-out that leaves the repository but not the right to push tells the window its pull request, and that Push is not allowed',
      { kim: 'kim', upstream: 'acme' },
      KIM,
      [],
      [{ pr: SERVERS.kim.pullRequest, canPush: false, pending: false }]
    ],
    [
      'that ends after a sign-out that leaves no repository tells the window that there is none',
      FORKED_BY_SEVERAL,
      SAM,
      [],
      [null]
    ]
  ])('a pull request lookup %s', async (_what, remotes, signedIn, accountsAtItsEnd, told) => {
    accounts = [signedIn]
    const root = rootAt(cloneWith(remotes))
    const lookup = new GithubLookup(start().github)
    const ends: Promise<unknown>[] = []
    const pushed: unknown[] = []
    let ask = async (_root: string): Promise<unknown> => undefined
    registerChannels(
      {
        handle: (channel: string, answer: typeof ask) => {
          if (channel === CHANNELS.info) ask = answer
        },
        push: (_channel: string, _root: string, info: unknown) => void pushed.push(info)
      } as unknown as Parameters<typeof registerChannels>[0],
      {
        lookup: () => ({
          info: async (...args: Parameters<GithubLookup['info']>) => {
            const asked = await lookup.info(...args)
            if (asked.settled) ends.push(asked.settled)
            return asked
          }
        })
      } as unknown as Parameters<typeof registerChannels>[1]
    )
    expect(await ask(root)).toMatchObject({ canPush: true, pending: true })
    accounts = accountsAtItsEnd
    expect(ends).toHaveLength(1)
    await Promise.all(ends)
    expect(pushed).toMatchObject(told)
  })

  it('signing out of the account that told which copy is mine takes the repository and Push away at once, and signing in brings them back', async () => {
    const root = rootAt(cloneWith(FORKED_BY_SEVERAL))
    const host = start()
    const lookup = new GithubLookup(host.github)
    const seen = async (): Promise<unknown> => ({
      shown: (await lookup.info(root)).now?.repoUrl,
      pushIsOnTo: (await readReadiness(gitOn(host, root), await host.github.pushRemote(root)))
        ?.pushRemote
    })
    const signedIn = { shown: 'https://github.com/sam-work/shop', pushIsOnTo: 'sam' }
    expect(await seen()).toEqual(signedIn)
    accounts = []
    expect(await seen()).toEqual({ shown: undefined, pushIsOnTo: null })
    accounts = [SAM]
    expect(await seen()).toEqual(signedIn)
  })

  describe('its session defaults', () => {
    const on = (model: string): SessionDefaults => ({ picks: { claude: { model } } })
    let settings: Settings
    let host: Host

    const koloftStartsWith = (onDisk: Partial<Settings>): ProjectDefaults => {
      settings = sanitizeLoadedSettings(JSON.parse(JSON.stringify(onDisk)))
      host = start()
      return projectDefaults({
        rootOf: (dir) => dir.replace(/\/\.claude\/worktrees\/.*$/, ''),
        reachable: async () => {},
        repoOf: (root, fresh) => host.github.repoOfAFolder(root, fresh),
        saved: () => settings.sessionDefaults,
        save: (sessionDefaults) => void (settings = { ...settings, sessionDefaults }),
        repositoryOf: (root) => settings.sessionDefaultsRepositories[root],
        rememberRepository: (root, repo) =>
          void (settings = {
            ...settings,
            sessionDefaultsRepositories: { ...settings.sessionDefaultsRepositories, [root]: repo }
          }),
        now: Date.now
      })
    }

    it.each<[string, Remotes]>([
      ['with an origin', { origin: 'sam', upstream: 'acme' }],
      ['with one remote only, not called origin', { sam: 'sam' }]
    ])(
      'in a clone %s, are the ones of its repository even where the folder has some too, and the next save goes there, as ever',
      async (_what, remotes) => {
        const root = rootAt(cloneWith(remotes))
        const koloft = koloftStartsWith({
          sessionDefaults: { [root]: on('opus'), 'sam-work/shop': on('sonnet') }
        })
        const before = settings
        expect(await koloft.of(root)).toEqual(on('sonnet'))
        await koloft.write(root, () => on('haiku'))
        expect(settings).toEqual({
          ...before,
          sessionDefaults: { [root]: on('opus'), 'sam-work/shop': on('haiku') }
        })
      }
    )

    describe('in a clone with my own copy, one of somebody else and the original', () => {
      it('are the ones saved under my repository, also from another clone of it, and after signing out and a restart they are still found, changed and cleared there', async () => {
        const root = rootAt(cloneWith(FORKED_BY_SEVERAL))
        const another = rootAt(cloneWith({ origin: 'sam' }))
        const before = koloftStartsWith({})
        await before.write(another, () => on('opus'))
        expect(await before.of(root)).toEqual(on('opus'))

        accounts = []
        const after = koloftStartsWith(settings)
        expect(await after.of(root)).toEqual(on('opus'))
        expect(await after.onceItsMachineAnswers(`${root}/.claude/worktrees/fix`)).toEqual(
          on('opus')
        )
        await after.write(root, () => on('haiku'))
        expect(settings.sessionDefaults).toEqual({ 'sam-work/shop': on('haiku') })
        expect(await after.of(another)).toEqual(on('haiku'))
        await after.write(root, () => undefined)
        expect(settings.sessionDefaults).toEqual({})
      })

      it('after signing out and in as somebody else are the ones saved for the repository that is theirs now, and mine again once I am back', async () => {
        const root = rootAt(cloneWith(FORKED_BY_SEVERAL))
        const koloft = koloftStartsWith({
          sessionDefaults: { 'sam-work/shop': on('opus'), 'kim-fox/shop': on('sonnet') }
        })
        expect(await koloft.of(root)).toEqual(on('opus'))
        for (const [signedIn, model] of [
          [[], 'opus'],
          [[KIM], 'sonnet'],
          [[], 'sonnet'],
          [[SAM], 'opus']
        ] as const) {
          accounts = [...signedIn]
          expect(await koloft.of(root)).toEqual(on(model))
        }
      })

      it('after signing out and in as somebody else who has none, a save goes under the repository that is theirs now, and mine are found untouched once I am back', async () => {
        const root = rootAt(cloneWith(FORKED_BY_SEVERAL))
        const koloft = koloftStartsWith({ sessionDefaults: { 'sam-work/shop': on('opus') } })
        expect(await koloft.of(root)).toEqual(on('opus'))
        accounts = []
        expect(await koloft.of(root)).toEqual(on('opus'))
        accounts = [KIM]
        await koloft.write(root, () => on('sonnet'))
        expect(settings.sessionDefaults).toEqual({
          'sam-work/shop': on('opus'),
          'kim-fox/shop': on('sonnet')
        })
        expect(await koloft.of(root)).toEqual(on('sonnet'))
        accounts = [SAM]
        expect(await koloft.of(root)).toEqual(on('opus'))
      })

      it('are still found by a session that starts, and changed under my repository, while a git read fails, and are found at once when git answers again, signed out too', async () => {
        const root = rootAt(cloneWith(FORKED_BY_SEVERAL))
        const koloft = koloftStartsWith({ sessionDefaults: { 'sam-work/shop': on('opus') } })
        expect(await koloft.of(root)).toEqual(on('opus'))
        fromNowOnIsAnswered('nothing')
        expect(await koloft.onceItsMachineAnswers(root)).toEqual(on('opus'))
        await koloft.write(root, () => on('haiku'))
        expect(settings.sessionDefaults).toEqual({ 'sam-work/shop': on('haiku') })

        accounts = []
        expect(await koloft.onceItsMachineAnswers(root)).toEqual(on('haiku'))
        fromNowOnIsAnswered('everything')
        expect(await koloft.of(root)).toEqual(on('haiku'))
      })

      it.each<[string, Answered, AccountOnAServer[]]>([
        ['signed in', 'nothing', [SAM]],
        ['signed out', 'nothing', []],
        ['signed out', 'only the names of the remotes', []]
      ])(
        'after a restart, %s, whose first look is answered %s, are found at once by a session that starts, changed under my repository, and found once git answers again',
        async (_who, answered, accountsAfterIt) => {
          const root = rootAt(cloneWith(FORKED_BY_SEVERAL))
          await koloftStartsWith({ sessionDefaults: { 'sam-work/shop': on('opus') } }).of(root)
          accounts = accountsAfterIt
          const koloft = koloftStartsWith(settings)
          fromNowOnIsAnswered(answered)
          expect(await koloft.onceItsMachineAnswers(root)).toEqual(on('opus'))
          expect(await koloft.of(root)).toEqual(on('opus'))
          await koloft.write(root, () => on('haiku'))
          expect(settings.sessionDefaults).toEqual({ 'sam-work/shop': on('haiku') })
          fromNowOnIsAnswered('everything')
          expect(await koloft.of(root)).toEqual(on('haiku'))
        }
      )

      it('that were saved for the folder itself stay in use, and are the ones changed, while a git read fails, though a repository is remembered for it', async () => {
        const root = rootAt(cloneWith(FORKED_BY_SEVERAL))
        const koloft = koloftStartsWith({
          sessionDefaults: { [root]: on('opus'), 'sam-work/shop': on('sonnet') },
          sessionDefaultsRepositories: { [root]: 'sam-work/shop' }
        })
        fromNowOnIsAnswered('nothing')
        expect(await koloft.onceItsMachineAnswers(root)).toEqual(on('opus'))
        await koloft.write(root, () => on('haiku'))
        expect(settings.sessionDefaults).toEqual({
          [root]: on('haiku'),
          'sam-work/shop': on('sonnet')
        })
      })

      const removeTheRemotesOf = (dir: string): void => {
        for (const name of git(dir, 'remote').split('\n')) git(dir, 'remote', 'remove', name)
      }

      it.each<[string, (dir: string) => void]>([
        [
          'an origin on another server was added',
          (dir) => git(dir, 'remote', 'add', 'origin', 'https://gitlab.com/acme/other.git')
        ],
        ['all remotes were removed', removeTheRemotesOf]
      ])(
        'are no longer those of my repository once %s, also after a restart: a save goes under the folder and leaves them as they are',
        async (_what, change) => {
          const dir = cloneWith(FORKED_BY_SEVERAL)
          const root = rootAt(dir)
          await koloftStartsWith({ sessionDefaults: { 'sam-work/shop': on('opus') } }).of(root)
          change(dir)
          const koloft = koloftStartsWith(settings)
          expect(await koloft.onceItsMachineAnswers(root)).toBeUndefined()
          expect(await koloft.of(root)).toBeUndefined()
          await koloft.write(root, () => on('haiku'))
          expect(settings.sessionDefaults).toEqual({
            'sam-work/shop': on('opus'),
            [root]: on('haiku')
          })
        }
      )

      it('are found again, signed out too, as soon as the git menu has read the remotes that were removed and are back, not five minutes later', async () => {
        const dir = cloneWith(FORKED_BY_SEVERAL)
        const root = rootAt(dir)
        const koloft = koloftStartsWith({ sessionDefaults: { 'sam-work/shop': on('opus') } })
        expect(await koloft.of(root)).toEqual(on('opus'))
        removeTheRemotesOf(dir)
        await host.github.pushRemote(root)
        expect(await koloft.of(root)).toBeUndefined()
        accounts = []
        for (const [name, server] of Object.entries(FORKED_BY_SEVERAL))
          git(dir, 'remote', 'add', name, SERVERS[server].address)
        await host.github.pushRemote(root)
        expect(await koloft.of(root)).toEqual(on('opus'))
      })

      it('that an older Koloft saved for the folder are still found, move under my repository with the next save, and stay found after signing out', async () => {
        const root = rootAt(cloneWith(FORKED_BY_SEVERAL))
        const before = koloftStartsWith({ sessionDefaults: { [root]: on('opus') } })
        expect(await before.of(root)).toEqual(on('opus'))
        expect(await before.read(root)).toEqual(on('opus'))
        await before.write(root, () => on('haiku'))
        expect(settings.sessionDefaults).toEqual({ 'sam-work/shop': on('haiku') })

        accounts = []
        expect(await koloftStartsWith(settings).of(root)).toEqual(on('haiku'))
      })

      it('that an older Koloft saved for the folder stay its own where another clone of my repository has others', async () => {
        const root = rootAt(cloneWith(FORKED_BY_SEVERAL))
        const koloft = koloftStartsWith({
          sessionDefaults: { [root]: on('opus'), 'sam-work/shop': on('sonnet') }
        })
        expect(await koloft.of(root)).toEqual(on('opus'))
        await koloft.write(root, () => on('haiku'))
        expect(settings.sessionDefaults).toEqual({
          [root]: on('haiku'),
          'sam-work/shop': on('sonnet')
        })
      })
    })
  })
})
