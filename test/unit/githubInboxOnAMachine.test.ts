import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { expect, it } from 'vitest'
import {
  MACHINE,
  SIGN_IN_TO,
  eachCaseHasAFreshMacAndMachine,
  launchKoloft,
  machineHome,
  restartKoloft,
  runOnMachine,
  world,
  type RunningKoloft
} from './helpers/gitAccountsWorld'
import {
  checkedOutBranchOf,
  repositoriesInFolder,
  worktreesOf
} from '../../src/main/checkedOutBranch'
import { linePlaces, type LinePlaces } from '../../src/main/inboxLine/linePlaces'
import { folderOnOneOf } from '../../src/main/sessionsOnThings'
import { THIS_MAC, type ScriptRunner } from '../../src/main/sessionWorktrees'
import { githubInbox, type GithubInbox } from '../../src/plugins/github/main/inbox/source'
import type { SavedRepositories } from '../../src/plugins/github/main/inbox/workspaceRepositories'
import { DEFAULT_GITHUB_INBOX } from '../../src/plugins/github/shared/settings'
import type { InboxAction, InboxCard } from '../../src/shared/inbox'
import type { AccountOnAServer } from '../../src/shared/githubUrl'
import { formatRemoteKey } from '../../src/shared/remoteKey'

eachCaseHasAFreshMacAndMachine()

const SAMS_ACCOUNT = 'github.com/sam-work'
const NO_ACCOUNTS: AccountOnAServer[] = []

const THE_MACHINE: ScriptRunner = {
  runScript: async (script, args) => {
    const { code, stdout } = await runOnMachine(MACHINE, script, args)
    return code === 0 ? stdout : null
  }
}

const signIn = (koloft: RunningKoloft, machine?: string) =>
  SIGN_IN_TO.github.signIn(koloft, { login: 'sam-work', ...(machine && { machine }) })

function inboxOf(
  { service }: RunningKoloft,
  pinned: string[],
  on: ScriptRunner,
  onDisk: { saved: Partial<SavedRepositories> } = { saved: {} }
): GithubInbox {
  return githubInbox({
    settings: () => ({ ...DEFAULT_GITHUB_INBOX, accounts: [SAMS_ACCOUNT] }),
    gh: async () => {
      throw new Error('This case asks GitHub nothing.')
    },
    checkAccount: (id) => service.checkOne(id),
    whyItCannotUse: (ws, id) => service.whyItCannotUse(ws, id),
    pick: (ws, id) => service.pick(ws, id),
    repositoriesIn: (ws) => repositoriesInFolder(ws, on, NO_ACCOUNTS),
    switchedOffAreNow: () => {},
    savedRepositories: {
      load: () => structuredClone(onDisk.saved),
      save: (all) => void (onDisk.saved = structuredClone(all))
    },
    lookNow: () => {},
    repositoriesChanged: () => {},
    pinnedPaths: () => pinned,
    accounts: {
      ready: async () => {},
      picked: (root) => service.pickedAccount(root),
      mayBeUsedIn: (ws, foldersInside) => service.mayBeUsedIn(ws, foldersInside),
      all: () => service.views(),
      ghEnvOf: (id) => service.ghEnvOf(id)
    }
  })
}

it('a workspace on another machine can use the account only once that machine is signed in to it too: until then the owner is told why, and the very next press after the sign-in uses it; a folder there without a repository says that in its place', async () => {
  const folder = path.join(machineHome, 'shop')
  await runOnMachine(MACHINE, 'git init -q --template= "$1"', [folder])
  const workspace = formatRemoteKey(MACHINE, folder)
  const noRepository = formatRemoteKey(MACHINE, machineHome)
  const koloft = launchKoloft()
  try {
    const { accounts } = inboxOf(koloft, [workspace], THE_MACHINE).source

    expect(await signIn(koloft)).toEqual({ saved: true })
    expect(await accounts.whyNotIn(workspace, SAMS_ACCOUNT)).toBe(
      `sam-work is not signed in on ${MACHINE}`
    )
    expect(await accounts.useIn(workspace, SAMS_ACCOUNT)).toBe(false)
    expect(accounts.usedIn(workspace)).toEqual([])

    expect(await signIn(koloft, MACHINE)).toEqual({ saved: true })
    expect(await accounts.whyNotIn(workspace, SAMS_ACCOUNT)).toBeUndefined()
    expect(await accounts.useIn(workspace, SAMS_ACCOUNT)).toBe(true)
    expect(accounts.usedIn(workspace)).toEqual([SAMS_ACCOUNT])

    expect(await accounts.whyNotIn(noRepository, SAMS_ACCOUNT)).toBe(
      'Koloft found no git repository there'
    )
    expect(await accounts.useIn(noRepository, SAMS_ACCOUNT)).toBe(false)
  } finally {
    koloft.service.stop()
  }
})

const WORK_ON_IT: InboxAction = {
  id: 'work',
  label: 'Work on it',
  run: { type: 'new-session', task: 'Work on the issue' }
}
const cardOf = (repository: string): InboxCard =>
  ({
    key: `github.com/acme/${repository}#1`,
    title: 'An issue',
    blocks: []
  }) as Partial<InboxCard> as InboxCard

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.email=t@koloft.test', '-c', 'user.name=t', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: 'pipe'
  })

function cloneOf(repository: string, folder: string): void {
  fs.mkdirSync(folder, { recursive: true })
  git(folder, 'init', '-q', '--template=', '-b', 'main')
  git(folder, 'remote', 'add', 'origin', `https://github.com/acme/${repository}.git`)
  git(folder, 'commit', '-q', '--allow-empty', '-m', 'first')
}

const linkedWorktree = (clone: string, folder: string, branch: string): string =>
  git(clone, 'worktree', 'add', '-q', '-b', branch, folder)

function placesOf(
  { source }: GithubInbox,
  workspace: string,
  on: ScriptRunner,
  pullRequestBranch?: string
): LinePlaces {
  return linePlaces({
    source,
    sidebar: () => [{ path: workspace, name: 'all' }],
    folderOnBranch: async (folder, branches) =>
      folderOnOneOf(branches, folder, (await worktreesOf(folder, on)) ?? [], (its) =>
        checkedOutBranchOf(its, on, NO_ACCOUNTS)
      ),
    thingOf: (id) => ({
      id,
      source: source.id,
      accounts: [SAMS_ACCOUNT],
      workspaces: [workspace],
      ...(pullRequestBranch && {
        branches: [{ repo: id.split('#')[0], name: pullRequestBranch }]
      }),
      at: 1,
      othersAt: 1,
      seenAt: 1
    })
  })
}

const shownAsUsedBy = ({ listsShown }: RunningKoloft, machine?: string): string[] | undefined =>
  listsShown.at(-1)?.find((a) => a.machine === machine)?.usedBy

const aboutTheFolder = (name: string) => expect.stringMatching(`folder ${name}[:,.]? `)

it.each([
  ['on this Mac', undefined, () => world, THIS_MAC],
  ['on another machine', MACHINE, () => machineHome, THE_MACHINE]
])(
  'a card of a repository inside a workspace folder that holds several, %s: its session starts in that workspace folder and is told the clone inside, of several the one named like the repository and never a linked worktree, but for a pull request the worktree that has its branch checked out, by its full path where that lies outside the workspace folder; once the owner ticked the account for it, the next card of that repository asks nothing, also after a restart, one of its neighbour still asks, and Settings counts the workspace as using the account, once for however many of them',
  async (_where, machine, home, on) => {
    const folder = path.join(home(), 'all')
    for (const name of ['shop', 'a-copy-of-shop', 'shop.old'])
      cloneOf('shop', path.join(folder, name))
    linkedWorktree(path.join(folder, 'shop'), path.join(folder, 'a-login-fix'), 'fix/login')
    const outside = path.join(home(), 'backup', folder, 'tax-fix')
    linkedWorktree(path.join(folder, 'shop'), outside, 'fix/tax')
    cloneOf('till', path.join(folder, 'till-main'))
    linkedWorktree(path.join(folder, 'till-main'), path.join(folder, 'a-till-fix'), 'fix/till')
    const workspace = machine ? formatRemoteKey(machine, folder) : folder
    const onDisk = { saved: {} }

    const opens = async (koloft: RunningKoloft): Promise<GithubInbox> => {
      const inbox = inboxOf(koloft, [workspace], on, onDisk)
      await Promise.all([koloft.service.refreshRepoKeys([workspace]), inbox.workspacesRescanned()])
      return inbox
    }

    const before = launchKoloft()
    let after: RunningKoloft | undefined
    try {
      expect(await signIn(before)).toEqual({ saved: true })
      if (machine) expect(await signIn(before, machine)).toEqual({ saved: true })
      const places = placesOf(await opens(before), workspace, on)
      expect(shownAsUsedBy(before, machine)).toEqual([])
      expect(await places.placesFor(cardOf('shop'))).toMatchObject([
        { workspace, tick: { label: 'Always use sam-work in all/shop' } }
      ])
      expect(
        await places.beforeStart(cardOf('shop'), WORK_ON_IT, { workspace, ticked: true })
      ).toEqual({ ok: true, workspace, task: aboutTheFolder('shop') })
      expect(shownAsUsedBy(before, machine)).toEqual([workspace])

      after = await restartKoloft(before)
      const inbox = await opens(after)
      const again = placesOf(inbox, workspace, on)
      expect(shownAsUsedBy(after, machine)).toEqual([workspace])
      expect(await again.placesFor(cardOf('shop'))).toEqual([])
      const started = await again.beforeStart(cardOf('shop'), WORK_ON_IT)
      expect(started).toEqual({ ok: true, workspace, task: aboutTheFolder('shop') })
      expect(started).toMatchObject({ task: expect.stringContaining(WORK_ON_IT.run.task) })

      for (const [branch, worktree] of [
        ['fix/login', 'a-login-fix'],
        ['fix/tax', outside]
      ])
        expect(
          await placesOf(inbox, workspace, on, branch).beforeStart(cardOf('shop'), WORK_ON_IT)
        ).toEqual({ ok: true, workspace, task: aboutTheFolder(worktree) })

      expect(await again.placesFor(cardOf('till'))).toMatchObject([{ workspace, tick: {} }])
      for (const ticked of [false, true])
        expect(await again.beforeStart(cardOf('till'), WORK_ON_IT, { workspace, ticked })).toEqual({
          ok: true,
          workspace,
          task: aboutTheFolder('till-main')
        })
      expect(shownAsUsedBy(after, machine)).toEqual([workspace])
    } finally {
      before.service.stop()
      after?.service.stop()
    }
  }
)

it('a card of a repository whose linked worktree lies beside its clone, under the very name of the repository: its session is told the clone', async () => {
  const workspace = path.join(world, 'all')
  cloneOf('shop', path.join(workspace, 'shop-main'))
  linkedWorktree(path.join(workspace, 'shop-main'), path.join(workspace, 'shop'), 'fix/login')
  const koloft = launchKoloft()
  try {
    expect(await signIn(koloft)).toEqual({ saved: true })
    const inbox = inboxOf(koloft, [workspace], THIS_MAC)
    await inbox.workspacesRescanned()
    expect(
      await placesOf(inbox, workspace, THIS_MAC).beforeStart(cardOf('shop'), WORK_ON_IT, {
        workspace,
        ticked: true
      })
    ).toEqual({ ok: true, workspace, task: aboutTheFolder('shop-main') })
  } finally {
    koloft.service.stop()
  }
})

it('Settings counts anew which workspaces use an account when the folder around one of them becomes a workspace too, when only that one stays in the sidebar, and when the folder inside goes away', async () => {
  const outer = path.join(world, 'all')
  const shop = path.join(outer, 'shop')
  cloneOf('shop', shop)
  const pinned = [shop]
  const koloft = launchKoloft()
  const inbox = inboxOf(koloft, pinned, THIS_MAC)
  const sidebarChanges = async (): Promise<void> => {
    await koloft.service.refreshRepoKeys(pinned)
    await inbox.workspacesRescanned()
  }
  try {
    expect(await signIn(koloft)).toEqual({ saved: true })
    await sidebarChanges()
    expect(await inbox.source.accounts.useIn(shop, SAMS_ACCOUNT)).toBe(true)
    expect(shownAsUsedBy(koloft)).toEqual([shop])

    pinned.push(outer)
    await sidebarChanges()
    expect(shownAsUsedBy(koloft)).toEqual([shop, outer])

    pinned.splice(0, 1)
    await sidebarChanges()
    expect(shownAsUsedBy(koloft)).toEqual([outer])

    fs.rmSync(shop, { recursive: true })
    await inbox.repositories()
    expect(shownAsUsedBy(koloft)).toEqual([])
  } finally {
    koloft.service.stop()
  }
})

it('a folder inside a workspace folder that was a linked worktree and is now a clone of its own has no account until the owner picks one for it, not the account of the repository it belonged to', async () => {
  const workspace = path.join(world, 'all')
  const inside = path.join(workspace, 'shop')
  const elsewhere = path.join(world, 'elsewhere')
  cloneOf('shop', elsewhere)
  linkedWorktree(elsewhere, inside, 'fix/login')
  const koloft = launchKoloft()
  try {
    expect(await signIn(koloft)).toEqual({ saved: true })
    const inbox = inboxOf(koloft, [workspace], THIS_MAC)
    const { accounts } = inbox.source
    await koloft.service.refreshRepoKeys([workspace])
    await inbox.workspacesRescanned()
    expect(await accounts.useIn(inside, SAMS_ACCOUNT)).toBe(true)
    expect(accounts.usedIn(inside)).toEqual([SAMS_ACCOUNT])
    expect(shownAsUsedBy(koloft)).toEqual([workspace])

    git(elsewhere, 'worktree', 'remove', inside)
    cloneOf('shop', inside)
    await inbox.repositories()
    expect(accounts.usedIn(inside)).toEqual([])
    expect(shownAsUsedBy(koloft)).toEqual([])
  } finally {
    koloft.service.stop()
  }
})
