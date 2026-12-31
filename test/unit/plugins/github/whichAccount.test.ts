import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi, type Mock } from 'vitest'
import type { RepositoryInFolder } from '../../../../src/core/repositoryInFolder'
import type { GithubInboxDeps } from '../../../../src/plugins/github/main/inbox/source'
import { DEFAULT_GITHUB_INBOX } from '../../../../src/plugins/github/shared/settings'
import { formatRemoteKey } from '../../../../src/shared/remoteKey'
import type { GitAccountView } from '../../../../src/shared/types'
import {
  account,
  ACCOUNT_GONE_THERE,
  git,
  KEY_NOT_READABLE_THERE,
  koloftWithGithub,
  MACHINE,
  NO_GH_THERE,
  ON_A_MACHINE,
  type KoloftWithGithub,
  type Setup
} from '../../helpers/githubPlugin'

const SERVER = 'ghe.example.com'
const BOB = account('bob', { default: true })
const CAROL = account('carol')
const ERIN = account('erin', { host: SERVER, default: true })
const FRANK_ON_GITLAB = account('frank', { host: 'gitlab.com', platform: 'gitlab', default: true })
const PR_LIST = ['pr', 'list']

let root: string
let workspace: string

function clone(name: string, remote: string, remoteName = 'origin'): string {
  const dir = path.join(root, name)
  fs.mkdirSync(dir)
  git(dir, 'init', '-q')
  git(dir, 'config', `remote.${remoteName}.url`, remote)
  return dir
}

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-gh-account-')))
  workspace = clone('app', 'https://github.com/acme/app.git')
})

afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

const koloft = (setup: Setup): KoloftWithGithub => koloftWithGithub({ cwd: workspace, ...setup })

async function refusal(k: KoloftWithGithub, args: string[], exit = 1): Promise<string> {
  const reply = await k.call('gh', args)
  expect(reply.exit).toBe(exit)
  expect(k.ran).toEqual([])
  return reply.text
}

describe('koloft gh in an ordinary session', () => {
  it.each([
    ['GitHub', BOB],
    ['GitHub Enterprise', ERIN]
  ])(
    'on this Mac runs where the session is, signed in as the %s account picked for its workspace',
    async (_platform, picked) => {
      const k = koloft({
        cwd: path.join(workspace, 'src'),
        workspace,
        known: [CAROL, BOB, ERIN],
        picked: { [workspace]: picked }
      })
      expect((await k.call('gh', PR_LIST)).exit).toBe(0)
      expect(k.ran).toEqual([
        {
          on: 'this Mac',
          where: path.join(workspace, 'src'),
          args: PR_LIST,
          signedInAs: picked.login
        }
      ])
    }
  )

  it('on this Mac in another repository inside its workspace runs as the account picked for that repository, else as the workspace’s', async () => {
    const inner = path.join(workspace, 'packages', 'inner')
    const inside = { cwd: path.join(inner, 'src'), workspace, known: [BOB, CAROL] }
    const ofItsOwn = koloft({ ...inside, picked: { [workspace]: BOB, [inner]: CAROL } })
    await ofItsOwn.call('gh', PR_LIST)
    const none = koloft({
      ...inside,
      picked: { [workspace]: BOB },
      repositoriesWithNoPick: [inner]
    })
    await none.call('gh', PR_LIST)
    expect([...ofItsOwn.ran, ...none.ran]).toMatchObject([
      { where: inside.cwd, signedInAs: 'carol' },
      { where: inside.cwd, signedInAs: 'bob' }
    ])
  })

  it('on this Mac with no account picked does not run on the default account of this Mac, and says where the owner picks one and where a new one is added', async () => {
    const said = await refusal(koloft({ known: [BOB], picked: {} }), PR_LIST)
    expect(said).toContain('gh did not run')
    expect(said).toContain('this workspace in the sidebar')
    expect(said).toContain('under Account')
    expect(said).toContain('Settings ▸ Connectors')
  })

  const expired = account('carol', { status: 'expired' })
  it.each([
    [
      'has expired',
      { known: [BOB, expired], picked: { '/': expired } },
      /^koloft: GitHub account "carol" has expired\. Reconnect it in Settings ▸ Connectors\.$/
    ],
    [
      'has a key that cannot be read',
      { known: [BOB, CAROL], picked: { '/': CAROL }, keyNotReadable: [CAROL] },
      /"carol" could not be read.*Settings ▸ Connectors/
    ],
    [
      'is on GitLab',
      { known: [BOB, FRANK_ON_GITLAB], picked: { '/': FRANK_ON_GITLAB } },
      /this repository does not use a GitHub account.*frank on GitLab/
    ]
  ] as [string, Setup, RegExp][])(
    'does not run, on another account either, when the account picked for its workspace %s, and says so',
    async (_what, setup, why) => {
      expect(await refusal(koloft(setup), PR_LIST)).toMatch(why)
    }
  )

  it.each([
    [['accounts']],
    [['--account', 'carol', ...PR_LIST]],
    [[...PR_LIST, '--account=carol']],
    [['api', '--account', 'carol', 'repos/acme/app']]
  ])('is refused %j: only the butler may list the accounts or name one', async (args) => {
    const k = koloft({ known: [BOB, CAROL], picked: { '/': BOB } })
    expect(await refusal(k, args)).toContain('only allowed in the butler session')
  })

  it('shows the server next to the login when the account it cannot use is on GitHub Enterprise', async () => {
    const expiredErin = { ...ERIN, status: 'expired' as const }
    expect(await refusal(koloft({ picked: { '/': expiredErin } }), PR_LIST)).toContain(
      `"erin (${SERVER})" has expired`
    )
    const locked = { known: [ERIN], picked: { '/': ERIN }, keyNotReadable: [ERIN] }
    expect(await refusal(koloft(locked), PR_LIST)).toContain(`"erin (${SERVER})" could not be read`)
  })

  it('in a workspace on a machine runs gh there, on the account picked there, and never on this Mac', async () => {
    const k = koloft({ ...ON_A_MACHINE, known: [BOB], picked: { [ON_A_MACHINE.workspace]: CAROL } })
    expect((await k.call('gh', PR_LIST)).exit).toBe(0)
    expect(k.ran).toEqual([
      {
        on: 'a machine',
        where: formatRemoteKey(MACHINE, ON_A_MACHINE.cwd),
        args: PR_LIST,
        signedInAs: 'carol'
      }
    ])
    expect(await refusal(koloft({ ...ON_A_MACHINE, known: [BOB], picked: {} }), PR_LIST)).toContain(
      'no GitHub account is picked'
    )
    expect(
      await refusal(
        koloft({ ...ON_A_MACHINE, known: [BOB], picked: { [ON_A_MACHINE.workspace]: expired } }),
        PR_LIST
      )
    ).toBe('koloft: GitHub account "carol" has expired. Reconnect it in Settings ▸ Connectors.')
  })

  const onTheMachine = {
    ...ON_A_MACHINE,
    known: [BOB],
    picked: { [ON_A_MACHINE.workspace]: CAROL }
  }
  it.each([
    [
      'the key of its account cannot be read there',
      KEY_NOT_READABLE_THERE,
      new RegExp(
        `^koloft: gh did not run: .*"carol" could not be read on ${MACHINE}\\. .*Settings ▸ Connectors\\.$`
      )
    ],
    [
      'gh is not installed there',
      NO_GH_THERE,
      new RegExp(`^koloft: gh did not run: gh is not installed on ${MACHINE}\\.$`)
    ],
    [
      'its account was removed there after Koloft looked it up',
      ACCOUNT_GONE_THERE,
      /^koloft: gh did not run: no GitHub account is picked for this workspace\./
    ]
  ])(
    'in a workspace on a machine says in Koloft’s own words, not marked as written by others, that %s, for a read and for a command the owner allowed',
    async (_what, machineAnswers, why) => {
      for (const args of [PR_LIST, ['repo', 'delete', 'acme/app', '--yes']]) {
        const said = await refusal(koloft({ ...onTheMachine, machineAnswers }), args)
        expect(said).toMatch(why)
        expect(said).not.toContain('KOLOFT-UNTRUSTED')
      }
    }
  )

  it('in a workspace on a machine passes on, marked as written by others, what gh itself said when the server turned the key down', async () => {
    const machineAnswers = { ...KEY_NOT_READABLE_THERE, stderr: 'HTTP 401: Bad credentials' }
    const said = await refusal(koloft({ ...onTheMachine, machineAnswers }), PR_LIST)
    expect(said).toMatch(/KOLOFT-UNTRUSTED-START[^]*HTTP 401: Bad credentials/)
    expect(said).not.toContain('could not be read')
  })
})

describe('koloft gh in a workspace folder that holds several repositories', () => {
  const GINA = account('gina', { host: SERVER })
  const REPOSITORIES = {
    'at-work': { repo: `${SERVER}/acme/shop`, picked: GINA },
    storefront: { repo: 'github.com/acme/shop', picked: BOB },
    '.github': { repo: 'github.com/acme/.github', picked: CAROL },
    free: { repo: 'github.com/acme/free', picked: undefined },
    new: { repo: 'github.com/acme/new', picked: CAROL },
    'copy-1': { repo: 'github.com/acme/twice', picked: undefined },
    'copy-2': { repo: 'github.com/acme/twice', picked: CAROL },
    'copy-3': { repo: 'github.com/acme/twice', picked: BOB },
    'on-gitlab': { repo: 'gitlab.com/acme/tool', picked: FRANK_ON_GITLAB }
  }
  type Inside = keyof typeof REPOSITORIES
  const onThisMac = (): string => {
    const folder = path.join(root, 'all')
    fs.mkdirSync(folder, { recursive: true })
    return folder
  }
  const onAMachine = (): string => formatRemoteKey(MACHINE, onThisMac())
  const OTHER_WORKSPACES = ['/other/one', '/other/two']
  const STUCK_ON_A_MACHINE = formatRemoteKey(MACHINE, '/other/three')
  type Look = () => Promise<RepositoryInFolder[]>
  const holdsNone: Look = async () => []
  const neverAnswers: Look = () => new Promise(() => {})
  const goesWrong: Look = async () => {
    throw new Error('EIO')
  }
  const AT_ONCE_MS = 0
  const LONGEST_WAIT_FOR_WORKSPACES_MS = 3_000
  const EVERY_ACCOUNT = [BOB, CAROL, ERIN, GINA, FRANK_ON_GITLAB]

  afterEach(() => void vi.useRealTimers())

  async function koloftIn(
    folder: string,
    given: {
      butler?: boolean
      cwd?: string
      known?: GitAccountView[]
      inTheInbox?: string[]
      notClonedYet?: Inside
    } = {}
  ): Promise<
    KoloftWithGithub & {
      isCloned(inTheOthers?: Look): void
      repositoriesIn: Mock<GithubInboxDeps['repositoriesIn']>
    }
  > {
    const names = Object.keys(REPOSITORIES) as Inside[]
    let missing = given.notClonedYet
    let lookInTheOthers = holdsNone
    const repositoriesIn = vi.fn(async (where: string) => {
      if (where === STUCK_ON_A_MACHINE) return neverAnswers()
      if (where !== folder) return lookInTheOthers()
      return names
        .filter((name) => name !== missing)
        .map((name) => ({ folder: name, repo: REPOSITORIES[name].repo }))
    })
    const k = koloft({
      cwd: given.cwd ?? onThisMac(),
      workspace: folder,
      butler: given.butler,
      pinned: [STUCK_ON_A_MACHINE, ...OTHER_WORKSPACES, folder],
      known: given.known ?? EVERY_ACCOUNT,
      picked: Object.fromEntries(
        names.flatMap((name) => {
          const { picked } = REPOSITORIES[name]
          return picked ? [[`${folder}/${name}`, picked]] : []
        })
      ),
      owner: 'allows',
      inbox: {
        settings: () => ({
          ...DEFAULT_GITHUB_INBOX,
          accounts: given.inTheInbox ?? [BOB.id]
        }),
        repositoriesIn
      }
    })
    k.workspacesRescanned()
    await vi.waitFor(() => expect(repositoriesIn).toHaveResolved())
    return {
      ...k,
      repositoriesIn,
      isCloned: (inTheOthers = holdsNone) => {
        missing = undefined
        lookInTheOthers = inTheOthers
      }
    }
  }

  const NAMING_ONE_INSIDE: [string[], string][] = [
    [[...PR_LIST, '--repo', 'acme/shop'], 'bob'],
    [[...PR_LIST, '--repo', 'Acme/.GitHub'], 'carol'],
    [[...PR_LIST, '--repo', `${SERVER}/acme/shop`], 'gina'],
    [['pr', 'view', 'https://github.com/acme/.github/pull/3'], 'carol'],
    [['issue', 'view', `https://${SERVER}/acme/shop/issues/5`], 'gina'],
    [['release', 'delete', 'v1', '--repo', 'acme/.github'], 'carol'],
    [['issue', 'delete', 'https://github.com/acme/.github/issues/5', '--yes'], 'carol']
  ]

  describe.each([
    ['on this Mac', onThisMac, 'this Mac'],
    ['on a machine', onAMachine, 'a machine']
  ] as const)('%s', (_where, folderOf, on) => {
    it.each(NAMING_ONE_INSIDE)(
      '%j runs as %s, the account of the repository inside that it names, on github.com where it names no server, and in the folder the agent is in: at the top or inside any of them',
      async (args, signedInAs) => {
        const folder = folderOf()
        for (const from of ['', '/storefront', '/.github', '/at-work/src']) {
          const k = await koloftIn(folder, { cwd: `${onThisMac()}${from}` })
          const { text } = await k.call('gh', args)
          expect(k.ran, text).toEqual([{ on, where: `${folder}${from}`, args, signedInAs }])
        }
      }
    )

    it.each([
      ['at the top, the first clone with an account picked', '', 'acme/twice', 'carol'],
      [
        'inside a clone, that one, though another is listed first',
        '/copy-3/src',
        'acme/twice',
        'bob'
      ],
      ['inside a clone with no account, the first with one', '/copy-1', 'acme/twice', 'carol'],
      [
        'the folder the agent is in, where only a clone from GitLab has the name',
        '/storefront',
        'acme/tool',
        'bob'
      ]
    ])(
      'several clones of the named repository, or none from a GitHub server: the account is the one of %s',
      async (_whose, from, repo, signedInAs) => {
        const k = await koloftIn(folderOf(), { cwd: `${onThisMac()}${from}` })
        const { text } = await k.call('gh', [...PR_LIST, '--repo', repo])
        expect(k.ran, text).toMatchObject([{ on, signedInAs }])
      }
    )

    it.each([
      ['a GitHub account', [BOB.id]],
      ['no GitHub account', []]
    ])(
      'with %s turned on in the Inbox, a repository inside is known without a look of the Inbox, and one cloned after Koloft looked is found when a command names it',
      async (_what, inTheInbox) => {
        const k = await koloftIn(folderOf(), { inTheInbox, notClonedYet: 'new' })
        await k.call('gh', [...PR_LIST, '--repo', 'acme/shop'])
        expect(k.ran).toMatchObject([{ signedInAs: 'bob' }])

        k.isCloned()
        const { text } = await k.call('gh', [...PR_LIST, '--repo', 'acme/new'])
        expect(k.ran.slice(1), text).toMatchObject([{ signedInAs: 'carol' }])
      }
    )

    it('at its top, does not run when it names none of them, and says to run it inside one or to name one; nor when no account is picked for the one it names', async () => {
      const k = await koloftIn(folderOf())
      for (const args of [PR_LIST, [...PR_LIST, '--repo', 'octo/other']]) {
        const said = await refusal(k, args)
        expect(said).toContain('gh did not run')
        expect(said).toMatch(/inside one of them, or name one with --repo/)
      }
      expect(await refusal(k, [...PR_LIST, '--repo', 'acme/free'])).toContain(
        'no GitHub account is picked'
      )
    })
  })

  it.each([...NAMING_ONE_INSIDE, [[...PR_LIST, '--repo', 'acme/twice'], 'carol']] as [
    string[],
    string
  ][])(
    'the butler’s %j runs as %s, the account of the repository inside that it names, of the first clone that has one, not as the default account, with no new look at the workspaces',
    async (args, signedInAs) => {
      const k = await koloftIn(onThisMac(), { butler: true, cwd: root })
      k.repositoriesIn.mockClear()
      const { text } = await k.call('gh', args)
      expect(k.ran, text).toMatchObject([{ on: 'this Mac', args, signedInAs }])
      expect(k.repositoriesIn).not.toHaveBeenCalled()
    }
  )

  const CLONED_SINCE = 'acme/new'
  const CLONED_NOWHERE = 'octo/other'
  it.each([
    [
      'cloned after Koloft looked runs at once as the account picked for that clone, while the other workspaces hold none',
      [CLONED_SINCE, holdsNone, EVERY_ACCOUNT, AT_ONCE_MS, 'carol']
    ],
    [
      'cloned after Koloft looked runs at once as the account picked for that clone, while the other workspaces never answer',
      [CLONED_SINCE, neverAnswers, EVERY_ACCOUNT, AT_ONCE_MS, 'carol']
    ],
    [
      'cloned after Koloft looked runs at once as the account picked for that clone, while the other workspaces cannot be read',
      [CLONED_SINCE, goesWrong, EVERY_ACCOUNT, AT_ONCE_MS, 'carol']
    ],
    [
      'cloned nowhere runs as the default account, with no wait for a workspace on a machine',
      [CLONED_NOWHERE, holdsNone, EVERY_ACCOUNT, AT_ONCE_MS, 'bob']
    ],
    [
      'cloned nowhere runs as the default account within 3 seconds, while the other workspaces never answer',
      [CLONED_NOWHERE, neverAnswers, EVERY_ACCOUNT, LONGEST_WAIT_FOR_WORKSPACES_MS, 'bob']
    ],
    [
      'cloned nowhere runs as the only account with no wait for any workspace',
      [CLONED_NOWHERE, neverAnswers, [BOB], AT_ONCE_MS, 'bob']
    ]
  ] as [string, [string, Look, GitAccountView[], number, string]][])(
    'the butler’s command that names a repository %s',
    async (_what, [repo, inTheOthers, known, afterMs, signedInAs]) => {
      const k = await koloftIn(onThisMac(), {
        butler: true,
        cwd: root,
        known,
        inTheInbox: [],
        notClonedYet: 'new'
      })
      k.isCloned(inTheOthers)
      vi.useFakeTimers()
      void k.call('gh', [...PR_LIST, '--repo', repo])
      await vi.advanceTimersByTimeAsync(afterMs)
      expect(k.ran).toMatchObject([{ on: 'this Mac', signedInAs }])
    }
  )
})

describe('koloft gh and a command that names a server', () => {
  const naming = (host: string): string[][] => [
    ['api', '--hostname', host, 'user'],
    ['api', `https://${host}/api/v3/user`],
    ['pr', 'list', '--repo', `${host}/acme/app`],
    ['pr', 'list', `-R=https://${host}/acme/app`],
    ['pr', 'view', '--json', 'state', `https://${host}/acme/app/pull/3`],
    ['issue', 'view', `https://${host}/acme/app/issues/5`],
    ['repo', 'view', `${host}/acme/app`],
    ['repo', 'delete', `${host}/acme/app`, '--yes'],
    ['secret', 'delete', 'NPM_TOKEN', '--repo', `${host}/acme/app`]
  ]

  it.each([
    [
      'on this Mac with a GitHub Enterprise account picked',
      { picked: { '/': ERIN } },
      [],
      'github.com',
      `erin (${SERVER})`
    ],
    ['on this Mac with a github.com account picked', { picked: { '/': BOB } }, [], SERVER, 'bob'],
    [
      'on a machine',
      { ...ON_A_MACHINE, picked: { [ON_A_MACHINE.workspace]: ERIN } },
      [],
      'ghe.other.example',
      `erin (${SERVER})`
    ],
    [
      'of the butler with --account',
      { butler: true },
      ['--account', 'erin'],
      'github.com',
      `erin (${SERVER})`
    ]
  ] as [string, Setup, string[], string, string][])(
    '%s is refused before any dialog when the account is not for that server, so its key never goes there',
    async (_where, setup, flags, host, shown) => {
      for (const command of naming(host)) {
        const args = [...command, ...flags]
        const k = koloft({ known: [BOB, ERIN], ...setup })
        const { exit, text } = await k.call('gh', args)
        expect(text, args.join(' ')).toContain(
          `the command names ${host}, and the GitHub account ${shown} is not for that server`
        )
        expect(exit).toBe(1)
        expect(k.dialogs).toEqual([])
        expect(k.ran).toEqual([])
      }
    }
  )

  it.each([
    ['its own server', ERIN, naming(SERVER)],
    ['github.com', BOB, naming('github.com')],
    [
      'another address of github.com',
      BOB,
      [
        ['api', 'https://api.github.com/repos/acme/app'],
        ['api', 'https://uploads.github.com/repos/acme/app/releases/1/assets'],
        ['pr', 'view', 'https://www.github.com/acme/app/pull/3']
      ]
    ]
  ])('runs when the server it names is %s', async (_which, picked, commands) => {
    for (const args of commands) {
      const k = koloft({ known: [picked], picked: { '/': picked } })
      await k.call('gh', args)
      expect(k.ran, args.join(' ')).toMatchObject([{ args, signedInAs: picked.login }])
    }
  })

  const A_PAGE_ELSEWHERE = 'https://ghe.other.example/acme/app/pull/3'
  it.each([
    [['search', 'issues', A_PAGE_ELSEWHERE]],
    [['issue', 'list', '--search', A_PAGE_ELSEWHERE]],
    [['release', 'create', 'v1', '--notes', A_PAGE_ELSEWHERE]],
    [['issue', 'close', '5', '--comment', A_PAGE_ELSEWHERE]],
    [['issue', 'close', '5', '-c', A_PAGE_ELSEWHERE]],
    [['pr', 'close', '5', '--comment', A_PAGE_ELSEWHERE]],
    [['pr', 'comment', '5', '--body', A_PAGE_ELSEWHERE]],
    [['pr', 'review', '5', '--approve', '-b', A_PAGE_ELSEWHERE]],
    [['pr', 'create', '--title', 'x', '--body', A_PAGE_ELSEWHERE]],
    [['repo', 'autolink', 'create', 'TICKET-', 'https://ghe.other.example/browse/<num>']],
    [['repo', 'edit', '--homepage', 'https://ghe.other.example/acme/app']],
    [['api', 'repos/acme/app/issues/5/comments', '-f', `body=${A_PAGE_ELSEWHERE}`]]
  ])('runs %j: a web address that is only text names no server', async (args) => {
    const k = koloft({ known: [BOB], picked: { '/': BOB } })
    const { text } = await k.call('gh', args)
    expect(k.ran, text).toMatchObject([{ args, signedInAs: 'bob' }])
  })
})

describe('koloft gh in the butler’s session', () => {
  const butler = (setup: Setup = {}): KoloftWithGithub =>
    koloft({ butler: true, known: [ERIN, CAROL, BOB], ...setup })

  it('accounts lists the GitHub and GitHub Enterprise accounts of this Mac with their ids, saying which are expired, offline or the default, and no account of another platform or of a machine', async () => {
    const k = butler({
      known: [
        account('erin', { host: SERVER, default: true, status: 'expired' }),
        FRANK_ON_GITLAB,
        account('dora', { machine: MACHINE }),
        account('carol', { checkError: 'offline' }),
        BOB
      ]
    })
    const { exit, text } = await k.call('gh', ['accounts'])
    expect(exit).toBe(0)
    expect(text.split('\n').sort()).toEqual([
      'bob (id: github.com/bob, ok, default)',
      'carol (id: github.com/carol, ok, offline)',
      `erin (id: ${SERVER}/erin, expired, default)`
    ])
    expect(k.ran).toEqual([])
  })

  it.each([
    [['--account', 'carol', ...PR_LIST], PR_LIST, 'carol'],
    [['pr', '--account=CAROL', 'list'], PR_LIST, 'carol'],
    [[...PR_LIST, '--account', 'github.com/carol'], PR_LIST, 'carol'],
    [
      ['api', '--account', 'erin', 'repos/acme/app', '--jq', '.id'],
      ['api', 'repos/acme/app', '--jq', '.id'],
      'erin'
    ],
    [
      [...PR_LIST, '--repo', 'acme/app', '--account', 'carol'],
      [...PR_LIST, '--repo', 'acme/app'],
      'carol'
    ]
  ])('%j runs gh %j as %s', async (typed, args, signedInAs) => {
    const k = butler({ pinned: [workspace], picked: { [workspace]: BOB } })
    expect((await k.call('gh', typed)).exit).toBe(0)
    expect(k.ran).toMatchObject([{ on: 'this Mac', args, signedInAs }])
  })

  it('an --account that names nobody, or two accounts at once, does not run on another one', async () => {
    const twoBobs = [BOB, account('bob', { host: SERVER, default: true })]
    expect(await refusal(butler(), ['--account', 'zoe', ...PR_LIST])).toContain(
      'no GitHub account matches "zoe"'
    )
    expect(await refusal(butler({ known: twoBobs }), ['--account', 'bob', ...PR_LIST])).toMatch(
      /more than one GitHub account matches "bob".*koloft gh accounts/
    )
    expect(await refusal(butler(), [...PR_LIST, '--account'], 2)).toContain('--account requires')
  })

  describe('with no --account', () => {
    let inner: string
    let nothingPicked: string
    let setup: Setup

    beforeAll(() => {
      inner = clone('inner', `git@${SERVER}:Acme/Inner.git`)
      const sameNameOnTheServer = clone('same-name', `https://${SERVER}/acme/app.git`)
      const solo = clone('solo', 'git@github.com:acme/solo.git', 'the-only-remote')
      git(workspace, 'config', 'remote.upstream.url', 'https://github.com/parent/app.git')
      nothingPicked = clone('nothing-picked', 'https://github.com/acme/free.git')
      const forked = clone('forked', 'https://github.com/carol/shop.git', 'carol')
      git(forked, 'config', 'remote.upstream.url', 'https://github.com/parent/shop.git')
      const twoForks = clone('two-forks', 'https://github.com/kim/tool.git', 'kim')
      git(twoForks, 'config', 'remote.lee.url', 'https://github.com/lee/tool.git')
      setup = {
        known: [ERIN, account('gina', { host: SERVER }), CAROL, BOB],
        pinned: [
          nothingPicked,
          sameNameOnTheServer,
          formatRemoteKey(MACHINE, workspace),
          workspace,
          solo,
          forked,
          twoForks,
          inner
        ],
        picked: {
          [sameNameOnTheServer]: ERIN,
          [formatRemoteKey(MACHINE, workspace)]: account('dora', { machine: MACHINE }),
          [workspace]: CAROL,
          [solo]: CAROL,
          [forked]: CAROL,
          [twoForks]: CAROL,
          [inner]: account('gina', { host: SERVER })
        }
      }
    })

    it.each([
      ['acme/app', 'carol'],
      ['acme/solo', 'carol'],
      ['Acme/SOLO', 'carol'],
      ['carol/shop', 'carol'],
      ['github.com/acme/app', 'carol'],
      ['GitHub.com/ACME/App', 'carol'],
      ['https://github.com/acme/app', 'carol'],
      ['https://github.com/Acme/app.git', 'carol'],
      ['https://github.com/acme/app/', 'carol'],
      [`${SERVER}/acme/app`, 'erin'],
      ['acme/inner', 'gina'],
      ['ACME/INNER', 'gina'],
      [`https://${SERVER}/acme/inner`, 'gina']
    ])('--repo %s runs as %s, picked for the workspace that holds it', async (repo, login) => {
      const args = [...PR_LIST, '--repo', repo]
      const k = butler(setup)
      await k.call('gh', args)
      expect(k.ran).toMatchObject([{ args, signedInAs: login }])
    })

    it.each([
      [['pr', 'view', `https://${SERVER}/acme/inner/pull/3`], 'gina'],
      [['pr', 'view', `https://${SERVER}/octo/other/pull/3`], 'erin'],
      [['pr', 'view', '--json', 'state', `https://${SERVER}/acme/inner/pull/3`], 'gina'],
      [['issue', 'view', 'https://github.com/acme/app/issues/5'], 'carol'],
      [['repo', 'view', 'acme/solo'], 'carol'],
      [['repo', 'edit', '--description', 'a tool', 'acme/inner'], 'gina'],
      [['repo', 'view', `https://${SERVER}/acme/app`], 'erin'],
      [['api', '--hostname', SERVER, 'user'], 'erin'],
      [['api', `--hostname=${SERVER.toUpperCase()}`, 'user'], 'erin'],
      [['api', '--hostname', 'github.com', 'user'], 'bob']
    ])(
      '%j runs as %s: the pick of the workspace that holds the repository it names, else the default account of the server it names',
      async (args, login) => {
        const k = butler(setup)
        await k.call('gh', args)
        expect(k.ran).toMatchObject([{ args, signedInAs: login }])
      }
    )

    it.each([
      [['pr', 'list', '--repo', 'ghe.other.example/acme/app']],
      [['pr', 'view', 'https://ghe.other.example/acme/app/pull/3']],
      [['api', '--hostname', 'ghe.other.example', 'user']],
      [['repo', 'delete', 'https://ghe.other.example/acme/app', '--yes']],
      [['secret', 'delete', 'NPM_TOKEN', '--repo', 'ghe.other.example/acme/app']]
    ])(
      '%j is refused before any dialog and names the server, as no account of this Mac is on it',
      async (args) => {
        const k = butler(setup)
        expect(await refusal(k, args)).toMatch(
          /no GitHub account for ghe\.other\.example .*Settings ▸ Connectors/
        )
        expect(k.dialogs).toEqual([])
      }
    )

    it('looks for the repository only in workspaces with a GitHub account of this Mac picked, so a stuck folder nobody picked one for cannot hold the command up', async () => {
      const k = butler(setup)
      await k.call('gh', [...PR_LIST, '--repo', 'acme/inner'])
      expect(k.foldersGitReadIn).toContain(inner)
      expect(k.foldersGitReadIn).not.toContain(nothingPicked)
      expect(k.foldersGitReadIn).not.toContain(formatRemoteKey(MACHINE, workspace))
    })

    it.each([
      ['no repository is named', PR_LIST, 'bob'],
      ['no workspace holds the repository', [...PR_LIST, '--repo', 'octo/other'], 'bob'],
      ['a workspace is only a fork of the repository', [...PR_LIST, '--repo', 'parent/app'], 'bob'],
      [
        'a workspace with no origin holds a fork of the repository',
        [...PR_LIST, '--repo', 'parent/shop'],
        'bob'
      ],
      [
        'a workspace with no origin holds copies of two others, one of them named',
        [...PR_LIST, '--repo', 'kim/tool'],
        'bob'
      ],
      ['nothing is picked for its workspace', [...PR_LIST, '-R', 'acme/free'], 'bob']
    ])('when %s runs as the default account', async (_when, args, login) => {
      const k = butler(setup)
      await k.call('gh', args)
      expect(k.ran).toMatchObject([{ args, signedInAs: login }])
    })
  })

  it('merges a pull request without asking the owner', async () => {
    const merge = ['pr', 'merge', '389', '--squash', '--repo', 'acme/app']
    const k = butler()
    expect((await k.call('gh', merge)).exit).toBe(0)
    expect(k.dialogs).toEqual([])
    expect(k.ran).toMatchObject([{ args: merge, signedInAs: 'bob' }])
  })

  const expiredBob = account('bob', { default: true, status: 'expired' })
  it.each([
    ['no account at all', { known: [] }, PR_LIST, /no GitHub accounts are connected.*Connectors/],
    [
      'an expired default account',
      { known: [expiredBob, CAROL] },
      PR_LIST,
      /^koloft: GitHub account "bob" has expired\. Reconnect it in Settings ▸ Connectors\.$/
    ],
    [
      'a named account whose key cannot be read',
      { keyNotReadable: [CAROL] },
      ['--account', 'carol', ...PR_LIST],
      /"carol" could not be read/
    ]
  ] as [string, Setup, string[], RegExp][])(
    'with %s does not run, on another account either, and says so',
    async (_what, setup, args, why) => {
      expect(await refusal(butler(setup), args)).toMatch(why)
    }
  )
})
