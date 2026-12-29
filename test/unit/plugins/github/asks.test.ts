import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AgentReply } from '../../../../src/core/command'
import { CONNECTOR_WRITE_ASK_WAIT_MS, type WriteAsk } from '../../../../src/core/connector'
import { knowPluginStates } from '../../../../src/core/switches'
import { formatRemoteKey } from '../../../../src/shared/remoteKey'
import {
  ASKED_COMMANDS,
  NEVER_ASKED_COMMANDS,
  REPO_OF_THE_FOLDER,
  THE_VALUE
} from '../../helpers/ghHardToUndo'
import {
  account,
  git,
  koloftWithGithub,
  MACHINE,
  ON_A_MACHINE,
  type Accounts,
  type KoloftWithGithub,
  type Setup
} from '../../helpers/githubPlugin'

const DELETE_REPO = ['repo', 'delete', 'o/r', '--yes']
const OWN_SIGN_IN_HERE = "this Mac's own gh sign-in"

let root: string
let folder: string

function clone(name: string, config: Record<string, string>): string {
  const dir = path.join(root, name)
  fs.mkdirSync(dir)
  git(dir, 'init', '-q')
  configure(dir, config)
  return dir
}

function configure(dir: string, config: Record<string, string>): void {
  for (const [key, value] of Object.entries(config)) git(dir, 'config', key, value)
}

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-gh-asks-')))
  folder = clone('app', { 'remote.origin.url': `git@github.com:${REPO_OF_THE_FOLDER}.git` })
})

afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

afterEach(() => {
  knowPluginStates({})
  vi.useRealTimers()
})

const koloft = (setup: Setup = {}): KoloftWithGithub => koloftWithGithub({ cwd: folder, ...setup })

function expectDialog(shown: WriteAsk | undefined, dialogNames: string, target?: string): void {
  const action = shown?.preview.actionSummary.toLowerCase() ?? '(no dialog)'
  for (const word of dialogNames.toLowerCase().split(' ')) expect(action).toContain(word)
  if (target) expect(shown?.preview.target).toBe(target)
  expect(JSON.stringify(shown)).not.toContain(THE_VALUE)
}

function expectNothingDone(k: KoloftWithGithub, reply: AgentReply, why: RegExp): void {
  expect(k.ran).toEqual([])
  expect(reply.exit).toBe(1)
  expect(reply.text).toMatch(why)
  expect(k.dialogs).toHaveLength(1)
  expect(k.ends).toMatchObject([{ how: 'failed', error: expect.stringMatching(why) }])
}

const shownAs = (words: string[]): string => words.join(' ')

describe('a session that runs one of the few hard-to-undo gh commands', () => {
  it.each(ASKED_COMMANDS.map((c) => ({ ...c, typed: shownAs(c.words) })))(
    'gh $typed: the owner sees what it does, on what, and never the value being set',
    async ({ words, dialogNames, target }) => {
      const k = koloft({ owner: 'declines' })
      expect((await k.call('gh-ask', words)).exit).toBe(3)
      expect(k.dialogs).toHaveLength(1)
      expectDialog(k.dialogs[0], dialogNames, target)
    }
  )

  it('koloft gh shows the same dialog for each of them, or refuses the command before any dialog, and runs nothing the owner did not allow', async () => {
    for (const { words, dialogNames, target } of ASKED_COMMANDS) {
      const k = koloft({ login: 'bob', owner: 'declines' })
      expect((await k.call('gh', words)).exit, shownAs(words)).not.toBe(0)
      expect(k.ran, shownAs(words)).toEqual([])
      const mustNotReachTheDialog =
        words[0].startsWith('-') ||
        (['secret', 'variable'].includes(words[0]) &&
          words.includes('set') &&
          !words.some((w) => w.includes('.env')))
      if (mustNotReachTheDialog) expect(k.dialogs, shownAs(words)).toEqual([])
      else expectDialog(k.dialogs[0], dialogNames, target)
    }
  })

  it.each(NEVER_ASKED_COMMANDS.map((words) => ({ words, typed: shownAs(words) })))(
    'gh $typed: goes through with no dialog, run as plain gh or as koloft gh',
    async ({ words }) => {
      const k = koloft({ login: 'bob' })
      expect((await k.call('gh-ask', words)).exit).toBe(0)
      await k.call('gh', words)
      expect(k.dialogs).toEqual([])
    }
  )

  it('the dialog says it in the words the owner chose', async () => {
    const k = koloft()
    await k.call('gh-ask', DELETE_REPO)
    await k.call('gh-ask', ['secret', 'set', 'NPM_TOKEN'])
    await k.call('gh-ask', ['issue', 'delete', '12'])
    expect(k.dialogs.map((d) => d.preview.actionSummary)).toEqual([
      'Delete the repository',
      'Set the secret NPM_TOKEN',
      'Delete issue #12'
    ])
  })

  it('one graphql query that deletes several things names how many of each, and their ids up to five', async () => {
    const deleting = (issues: number, boards: number): string => {
      const each = (n: number, line: (i: number) => string): string =>
        Array.from({ length: n }, (_, i) => line(i + 1)).join(' ')
      return `query=mutation { ${each(issues, (i) => `i${i}: deleteIssue(input:{issueId:"I_${i}"}){clientMutationId}`)} ${each(boards, (i) => `p${i}: deleteProjectV2(input:{projectId:"P_${i}"}){clientMutationId}`)} }`
    }
    const k = koloft()
    await k.call('gh-ask', ['api', 'graphql', '-f', deleting(2, 1)])
    await k.call('gh-ask', ['api', 'graphql', '-f', deleting(7, 0)])
    expect(k.dialogs.map((d) => [d.preview.actionSummary, d.preview.target])).toEqual([
      ['Delete 2 issues and a project board', 'GitHub id I_1, I_2, P_1'],
      ['Delete 7 issues', 'GitHub id I_1, I_2, I_3, I_4, I_5 and 2 more']
    ])
  })

  it('an id the graphql query uses for something other than deleting is not named as deleted', async () => {
    const closing = 'closeIssue(input:{issueId:"I_A"}){clientMutationId}'
    const deleting = (id: string): string => `deleteIssue(input:{issueId:${id}}){clientMutationId}`
    const k = koloft()
    for (const query of [
      `mutation($id:ID!){a:${closing} b:${deleting('$id')}}`,
      `mutation($id:ID!){b:${deleting('$id')} a:${closing}}`,
      `mutation{a:${closing} b:${deleting('"I_B"')}}`
    ])
      await k.call('gh-ask', ['api', 'graphql', '-F', 'id=I_B', '-f', `query=${query}`])
    expect(k.dialogs.map((d) => [d.preview.actionSummary, d.preview.target])).toEqual([
      ['Delete an issue', 'named in a variable of the query'],
      ['Delete an issue', 'named in a variable of the query'],
      ['Delete an issue', 'GitHub id I_B']
    ])
  })

  it('koloft gh still runs an everyday command whose text starts with a dash and a line break', async () => {
    const words = ['release', 'create', 'v1', '--notes', '-\nfirst item']
    const k = koloft({ login: 'bob' })
    expect((await k.call('gh', words)).exit).toBe(0)
    expect(k.dialogs).toEqual([])
    expect(k.ran.map((r) => r.args)).toEqual([words])
  })
})

describe('the repository in the dialog when the command names none', () => {
  // PLATFORM§32
  const UPSTREAM_AND_ORIGIN = {
    'remote.origin.url': 'https://github.com/me/fork.git',
    'remote.upstream.url': 'https://github.com/acme/parent.git'
  }
  const SET = ['secret', 'set', 'NPM_TOKEN']
  const DEFAULT_IS_ORIGIN = { ...UPSTREAM_AND_ORIGIN, 'remote.origin.gh-resolved': 'base' }

  it.each([
    [
      'in a fork’s clone, the parent, as gh takes upstream first',
      UPSTREAM_AND_ORIGIN,
      SET,
      'acme/parent'
    ],
    [
      'the remote named github before origin',
      {
        'remote.origin.url': 'git@github.com:a/one.git',
        'remote.github.url': 'git@github.com:b/two'
      },
      SET,
      'b/two'
    ],
    [
      'the repository gh repo set-default picked by its name',
      { ...UPSTREAM_AND_ORIGIN, 'remote.origin.gh-resolved': 'else/where' },
      ['issue', 'delete', '12'],
      'else/where'
    ],
    [
      'the folder’s own for gh repo delete, which does not read -R',
      UPSTREAM_AND_ORIGIN,
      ['repo', 'delete', '-R', 'o/r'],
      'acme/parent'
    ],
    [
      'a repository on a GitHub Enterprise server',
      { 'remote.origin.url': 'https://ghe.example.com/acme/inner.git' },
      SET,
      'acme/inner'
    ]
  ] as [string, Record<string, string>, string[], string][])(
    'is %s',
    async (title, config, words, repo) => {
      const k = koloft({ cwd: clone(title.replace(/\W+/g, '-'), config) })
      await k.call('gh-ask', words)
      expect(k.dialogs[0].preview.target).toContain(repo)
    }
  )

  it.each([
    [['repo', 'delete']],
    [['repo', 'delete', '-R', 'o/r']],
    [['repo', 'edit', '--visibility', 'private']],
    [['repo', 'deploy-key', 'delete', '77']],
    [['issue', 'delete', '12']],
    [['release', 'delete', 'v1.2.0']],
    [['release', 'delete-asset', 'v1.2.0', 'app.dmg']],
    [['api', '-X', 'DELETE', 'repos/{owner}/{repo}']],
    [['api', '-X', 'DELETE', 'repos/:owner/:repo/keys/77']]
  ])('is the remote gh repo set-default picked for gh %j', async (words) => {
    const k = koloft({ cwd: clone(words.join('-').replace(/\W+/g, '-'), DEFAULT_IS_ORIGIN) })
    await k.call('gh-ask', words)
    expect(k.dialogs[0].preview.target).toBe('me/fork')
  })

  it.each([
    [['secret', 'set', 'NPM_TOKEN']],
    [['secret', 'delete', 'NPM_TOKEN']],
    [['variable', 'set', 'REGION']],
    [['variable', 'delete', 'REGION']]
  ])('is the first remote for gh %j, which does not read gh repo set-default', async (words) => {
    const k = koloft({ cwd: clone(words.join('-'), DEFAULT_IS_ORIGIN) })
    await k.call('gh-ask', words)
    expect(k.dialogs[0].preview.target).toBe('acme/parent')
  })

  it('is the folder’s path when the first remote is not on GitHub and another one is, as it is not certain which gh takes', async () => {
    const mixed = clone('mixed-remotes', {
      ...UPSTREAM_AND_ORIGIN,
      'remote.upstream.url': 'https://gitlab.com/acme/parent.git'
    })
    const k = koloft({ cwd: mixed })
    await k.call('gh-ask', SET)
    expect(k.dialogs[0].preview.target).toBe(mixed)
  })

  it('with a GitHub Enterprise account is the remote on that server, not a github.com upstream, for koloft gh and plain gh alike', async () => {
    const cwd = clone('enterprise-fork', {
      ...UPSTREAM_AND_ORIGIN,
      'remote.origin.url': 'git@ghe.example.com:me/enterprise-app.git'
    })
    const erin = account('erin', { host: 'ghe.example.com' })
    for (const words of [
      ['secret', 'delete', 'NPM_TOKEN'],
      ['issue', 'delete', '12']
    ])
      for (const verb of ['gh', 'gh-ask']) {
        const k = koloft({ cwd, known: [erin], picked: { [cwd]: erin } })
        await k.call(verb, words)
        expect(k.dialogs.map((d) => d.preview.target)).toEqual(['me/enterprise-app'])
      }
  })

  it('is the folder’s path in a folder with no remote, on this Mac and on a machine', async () => {
    const plain = clone('no-remote', {})
    const here = koloft({ cwd: plain })
    await here.call('gh-ask', SET)
    expect(here.dialogs[0].preview.target).toBe(plain)

    const there = koloft({ cwd: plain, workspace: formatRemoteKey(MACHINE, plain) })
    await there.call('gh-ask', SET)
    expect(there.dialogs[0].preview.target).toBe(plain)
  })
})

describe('the account in the dialog of a plain gh', () => {
  it.each([
    ['the Koloft account of the folder', { login: 'bob' }, 'bob'],
    [
      'the Koloft account and its server when that is not github.com',
      { picked: { '/': account('octo', { host: 'ghe.corp.com' }) } },
      'octo (ghe.corp.com)'
    ],
    ['this Mac’s own sign-in when no account is picked', {}, OWN_SIGN_IN_HERE],
    [
      'the machine’s own sign-in when no account is picked there',
      ON_A_MACHINE,
      "the machine's own gh sign-in"
    ]
  ] as [string, Setup, string][])('is %s', async (_title, setup, label) => {
    const k = koloft(setup)
    await k.call('gh-ask', DELETE_REPO)
    expect(k.dialogs[0].accountLabel).toBe(label)
  })
})

describe('the answer a plain gh gets', () => {
  it('Allow lets the session run it, and Koloft runs nothing itself', async () => {
    const k = koloft({ owner: 'allows' })
    expect(await k.call('gh-ask', DELETE_REPO)).toEqual({ exit: 0, text: '' })
    expect(k.ran).toEqual([])
    expect(k.ends).toEqual([{ how: 'left-to-the-session', at: 'computer' }])
  })

  it('Decline tells the session not to retry and not to go around it', async () => {
    const reply = await koloft({ owner: 'declines' }).call('gh-ask', DELETE_REPO)
    expect(reply.exit).toBe(3)
    expect(reply.text).toMatch(/do not retry/i)
    expect(reply.text).toMatch(/do not bypass/i)
  })

  it('with the GitHub switch off it goes through with no dialog, while koloft gh is refused', async () => {
    knowPluginStates({ github: { on: false } })
    const k = koloft({ login: 'bob', owner: 'declines' })
    expect(await k.call('gh-ask', DELETE_REPO)).toEqual({ exit: 0, text: '' })
    expect((await k.call('gh', DELETE_REPO)).exit).not.toBe(0)
    expect(k.dialogs).toEqual([])
    expect(k.ran).toEqual([])
  })
})

it.each(['gh', 'gh-ask'])(
  '%s stops asking 10 minutes after the command started, however long it took to find the account, and nothing runs',
  async (verb) => {
    vi.useFakeTimers()
    const findsTheAccountMs = 4 * 60_000
    const k = koloft({ login: 'bob', owner: 'says nothing', findsTheAccountMs })
    const reply = k.call(verb, DELETE_REPO)
    await vi.advanceTimersByTimeAsync(findsTheAccountMs)
    expect(k.dialogs).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(CONNECTOR_WRITE_ASK_WAIT_MS - findsTheAccountMs - 1)
    expect(k.ends).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(k.ends).toEqual([{ how: 'timeout' }])
    expect((await reply).exit).not.toBe(0)
    expect(k.ran).toEqual([])
  }
)

describe('koloft gh with one of the hard-to-undo commands', () => {
  const BOB = account('bob', { default: true })
  const CAROL = account('carol')
  const ERIN_ON_A_SERVER = account('erin', { host: 'ghe.example.com' })
  const ON_THIS_MAC: Setup = { login: 'bob' }
  const ON_THE_MACHINE: Setup = { ...ON_A_MACHINE, login: 'bob' }
  const IN_THE_BUTLERS_FOLDER: Setup = { butler: true, known: [BOB, CAROL] }
  const DELETE_AS_CAROL = [...DELETE_REPO, '--account', 'carol']

  it.each([
    ['this Mac', ON_THIS_MAC, DELETE_REPO, 'bob'],
    ['a machine', ON_THE_MACHINE, DELETE_REPO, 'bob'],
    [
      'this Mac with a GitHub Enterprise account',
      { known: [ERIN_ON_A_SERVER], picked: { '/': ERIN_ON_A_SERVER } },
      DELETE_REPO,
      'erin',
      'erin (ghe.example.com)'
    ],
    ['the butler’s folder, on the default account', IN_THE_BUTLERS_FOLDER, DELETE_REPO, 'bob'],
    [
      'the butler’s folder, on the account named after the command',
      IN_THE_BUTLERS_FOLDER,
      DELETE_AS_CAROL,
      'carol'
    ],
    [
      'the butler’s folder, on the account named before the command',
      IN_THE_BUTLERS_FOLDER,
      ['--account=carol', ...DELETE_REPO],
      'carol'
    ]
  ] as [string, Setup, string[], string, string?][])(
    'on %s runs once, after Allow, as the account the dialog named, and hands back what gh said',
    async (_where, setup, typed, signedInAs, shown = signedInAs) => {
      let ranBeforeTheAnswer = -1
      const k = koloft({
        ...setup,
        gh: { ok: true, out: '✓ Deleted repository o/r' },
        whileItWaits: () => (ranBeforeTheAnswer = k.ran.length)
      })
      expect(await k.call('gh', typed)).toEqual({ exit: 0, text: '✓ Deleted repository o/r' })
      expect(ranBeforeTheAnswer).toBe(0)
      expect(k.dialogs.map((d) => [d.accountLabel, d.preview.accountLabel])).toEqual([
        [shown, shown]
      ])
      expect(k.ran).toMatchObject([{ args: DELETE_REPO, signedInAs }])
      expect(k.ends).toEqual([{ how: 'done', at: 'computer' }])
    }
  )

  it.each([
    ['this Mac', ON_THIS_MAC],
    ['a machine', ON_THE_MACHINE],
    ['the butler’s folder', IN_THE_BUTLERS_FOLDER]
  ] as [string, Setup][])(
    'on %s runs nothing after Decline, and tells the session not to retry and not to go around it',
    async (_where, setup) => {
      const k = koloft({ ...setup, owner: 'declines' })
      const reply = await k.call('gh', DELETE_REPO)
      expect(reply.exit).toBe(1)
      expect(reply.text).toMatch(/do not retry/i)
      expect(reply.text).toMatch(/do not bypass/i)
      expect(k.dialogs).toHaveLength(1)
      expect(k.ran).toEqual([])
    }
  )

  const pickCarolInstead = ({ picked }: Accounts): void => {
    for (const folder of Object.keys(picked)) picked[folder] = CAROL
  }
  const unpick = ({ picked }: Accounts): void => {
    for (const folder of Object.keys(picked)) delete picked[folder]
  }
  const expire = (a: Accounts): void => {
    a.known = a.known.map((known) => ({ ...known, status: 'expired' }))
    for (const folder of Object.keys(a.picked))
      a.picked[folder] = { ...a.picked[folder], status: 'expired' }
  }

  it.each([
    [
      'the GitHub switch was turned off',
      ON_THIS_MAC,
      DELETE_REPO,
      () => knowPluginStates({ github: { on: false } }),
      /turned off/
    ],
    [
      'another account was picked for the workspace',
      { ...ON_THIS_MAC, known: [BOB, CAROL] },
      DELETE_REPO,
      pickCarolInstead,
      /account .*changed/
    ],
    [
      'another account was picked on the machine',
      ON_THE_MACHINE,
      DELETE_REPO,
      pickCarolInstead,
      /account .*changed/
    ],
    [
      'the workspace was left with no account',
      ON_THIS_MAC,
      DELETE_REPO,
      unpick,
      /no GitHub account is picked/
    ],
    [
      'the machine’s workspace was left with no account',
      ON_THE_MACHINE,
      DELETE_REPO,
      unpick,
      /no GitHub account is picked/
    ],
    ['the account expired', ON_THIS_MAC, DELETE_REPO, expire, /"bob" has expired/],
    [
      'the account on the machine expired',
      ON_THE_MACHINE,
      DELETE_REPO,
      expire,
      /"bob" has expired/
    ],
    [
      'the account’s key went away',
      ON_THIS_MAC,
      DELETE_REPO,
      ({ keyNotReadable }) => keyNotReadable.add(BOB.id),
      /"bob" could not be read/
    ],
    [
      'the account the butler named expired',
      IN_THE_BUTLERS_FOLDER,
      DELETE_AS_CAROL,
      expire,
      /"carol" has expired/
    ],
    [
      'the account the butler named was removed',
      IN_THE_BUTLERS_FOLDER,
      DELETE_AS_CAROL,
      (a) => (a.known = [BOB]),
      /no GitHub account matches "carol"/
    ],
    [
      'the butler’s default account became another one',
      IN_THE_BUTLERS_FOLDER,
      DELETE_REPO,
      (a) => (a.known = [account('bob'), account('carol', { default: true })]),
      /account .*changed/
    ]
  ] as [string, Setup, string[], (accounts: Accounts) => void, RegExp][])(
    'does nothing after Allow when %s while the owner was reading, and says why',
    async (_what, setup, typed, whileItWaits, why) => {
      const k = koloft({ ...setup, whileItWaits })
      expectNothingDone(k, await k.call('gh', typed), why)
    }
  )

  const DELETE_RELEASE = ['release', 'delete', 'v1', '--yes']
  const ON_ORIGIN = { 'remote.origin.url': 'git@github.com:me/sandbox.git' }
  const pointAtProduction = (cwd: string): void =>
    configure(cwd, { 'remote.origin.url': 'git@github.com:me/production.git' })
  const loseTheRemotes = (cwd: string): void =>
    fs.rmSync(path.join(cwd, '.git'), { recursive: true })
  const onAMachine = (cwd: string): Setup => ({
    ...ON_THIS_MAC,
    workspace: formatRemoteKey(MACHINE, cwd)
  })
  const REPOSITORY_CHANGED = /repository[^]*Nothing was done\.?$/i
  const REPOSITORY_NOT_READ = /could not read[^]*repository[^]*Nothing was done/i

  function koloftWhoseFolderChanges(
    before: Record<string, string>,
    whileItWaits: (cwd: string) => void,
    setupIn: (cwd: string) => Setup = () => ON_THIS_MAC
  ): KoloftWithGithub {
    const cwd = clone(`changes-${fs.readdirSync(root).length}`, before)
    return koloft({ cwd, ...setupIn(cwd), whileItWaits: () => whileItWaits(cwd) })
  }

  it.each([
    [
      'a folder on this Mac came to point at another repository',
      ON_ORIGIN,
      pointAtProduction,
      REPOSITORY_CHANGED
    ],
    [
      'a folder on a machine came to point at another repository',
      ON_ORIGIN,
      pointAtProduction,
      REPOSITORY_CHANGED,
      onAMachine
    ],
    [
      'the butler’s folder came to point at another repository',
      ON_ORIGIN,
      pointAtProduction,
      REPOSITORY_CHANGED,
      () => IN_THE_BUTLERS_FOLDER
    ],
    [
      'a folder the dialog could only name by its path came to point at another repository',
      { ...ON_ORIGIN, 'remote.upstream.url': 'https://gitlab.com/acme/parent.git' },
      pointAtProduction,
      REPOSITORY_CHANGED
    ],
    [
      'the remotes of a folder on a machine could no longer be read',
      ON_ORIGIN,
      loseTheRemotes,
      REPOSITORY_NOT_READ,
      onAMachine
    ]
  ] as [
    string,
    Record<string, string>,
    (cwd: string) => void,
    RegExp,
    ((cwd: string) => Setup)?
  ][])(
    'does nothing after Allow when %s while the owner was reading, and says why',
    async (_what, before, whileItWaits, why, setupIn) => {
      const k = koloftWhoseFolderChanges(before, whileItWaits, setupIn)
      expectNothingDone(k, await k.call('gh', DELETE_RELEASE), why)
    }
  )

  it.each([
    [
      'names its repository itself, though the folder came to point at another one',
      [...DELETE_RELEASE, '-R', 'o/r'],
      pointAtProduction
    ],
    [
      'names none, when the folder’s remotes changed but gh still acts on the same one',
      DELETE_RELEASE,
      (cwd) =>
        configure(cwd, {
          'remote.origin.url': 'https://github.com/me/sandbox.git',
          'remote.zed.url': 'https://github.com/zed/fork.git'
        })
    ]
  ] as [string, string[], (cwd: string) => void][])(
    'still runs after Allow a command that %s',
    async (_what, typed, whileItWaits) => {
      const k = koloftWhoseFolderChanges(ON_ORIGIN, whileItWaits)
      expect((await k.call('gh', typed)).exit).toBe(0)
      expect(k.dialogs).toHaveLength(1)
      expect(k.ran.map((r) => r.args)).toEqual([typed])
    }
  )

  it.each([
    ['this Mac', ON_THIS_MAC],
    ['a machine', ON_THE_MACHINE]
  ] as [string, Setup][])(
    'on %s shows GitHub’s own refusal in the dialog and hands it to the session',
    async (_where, setup) => {
      const refusal = 'HTTP 403: Must have admin rights to Repository.'
      const k = koloft({ ...setup, gh: { ok: false, out: refusal } })
      const reply = await k.call('gh', DELETE_REPO)
      expect(reply.exit).toBe(1)
      expect(reply.text).toContain(refusal)
      expect(k.ends).toEqual([{ how: 'failed', at: 'computer', error: refusal }])
    }
  )

  const EXPIRED = account('bob', { default: true, status: 'expired' })
  it.each([
    ['on this Mac with no account picked', {}, /no GitHub account is picked/],
    ['on a machine with no account picked', ON_A_MACHINE, /no GitHub account is picked/],
    [
      'on this Mac with an expired account',
      { known: [EXPIRED], picked: { '/': EXPIRED } },
      /has expired/
    ],
    [
      'on a machine with an expired account',
      { ...ON_A_MACHINE, picked: { [ON_A_MACHINE.workspace]: EXPIRED } },
      /has expired/
    ],
    [
      'on this Mac with an account whose key cannot be read',
      { login: 'bob', keyNotReadable: [BOB] },
      /could not be read/
    ],
    ['in the butler’s folder with no account at all', { butler: true }, /no GitHub accounts/],
    [
      'in the butler’s folder with an expired account',
      { butler: true, known: [EXPIRED] },
      /has expired/
    ],
    [
      'on this Mac with no repository named, in a folder whose remotes cannot be read,',
      { ...ON_THIS_MAC, cwd: ON_A_MACHINE.cwd },
      REPOSITORY_NOT_READ,
      DELETE_RELEASE
    ],
    [
      'on a machine with no repository named, in a folder whose remotes cannot be read,',
      ON_THE_MACHINE,
      REPOSITORY_NOT_READ,
      DELETE_RELEASE
    ]
  ] as [string, Setup, RegExp, string[]?][])(
    '%s is refused with no dialog, and nothing runs',
    async (_where, setup, why, typed = DELETE_REPO) => {
      const k = koloft(setup)
      const reply = await k.call('gh', typed)
      expect(reply.exit).toBe(1)
      expect(reply.text).toMatch(why)
      expect(k.dialogs).toEqual([])
      expect(k.ran).toEqual([])
    }
  )

  it.each([
    ['a typed secret', ['secret', 'set', 'NPM_TOKEN', '--body', THE_VALUE]],
    ['a piped secret', ['secret', 'set', 'NPM_TOKEN']],
    ['secrets from a piped file', ['secret', 'set', '-f', '-']],
    ['a typed variable', ['variable', 'set', 'REGION', `-b${THE_VALUE}`]],
    ['variables from a piped file', ['variable', 'set', '--env-file=-']]
  ])(
    'refuses %s before any dialog, and points to plain gh without repeating the value',
    async (_what, words) => {
      const k = koloft({ login: 'bob' })
      const reply = await k.call('gh', words)
      expect(reply.exit).toBe(1)
      expect(reply.text).toContain(`plain gh ${words[0]} set`)
      expect(reply.text).not.toContain(THE_VALUE)
      expect(k.dialogs).toEqual([])
      expect(k.ran).toEqual([])
    }
  )

  it.each([[['secret', 'set', '-f', '.env']], [['variable', 'set', '--env-file', 'vars.env']]])(
    'asks, then runs %j, as the values are in a file gh reads itself',
    async (words) => {
      const k = koloft({ login: 'bob' })
      expect((await k.call('gh', words)).exit).toBe(0)
      expect(k.dialogs).toHaveLength(1)
      expect(k.ran.map((r) => r.args)).toEqual([words])
    }
  )
})
