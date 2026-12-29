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
import { repositoriesInFolder } from '../../src/main/checkedOutBranch'
import { linePlaces, type LinePlaces } from '../../src/main/inboxLine/linePlaces'
import { THIS_MAC, type ScriptRunner } from '../../src/main/sessionWorktrees'
import { githubInbox, type GithubInbox } from '../../src/plugins/github/main/inbox/source'
import type { SavedRepositories } from '../../src/plugins/github/main/inbox/workspaceRepositories'
import { DEFAULT_GITHUB_INBOX } from '../../src/plugins/github/shared/settings'
import type { InboxAction, InboxCard } from '../../src/shared/inbox'
import { formatRemoteKey } from '../../src/shared/remoteKey'

eachCaseHasAFreshMacAndMachine()

const SAMS_ACCOUNT = 'github.com/sam-work'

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
  workspace: string,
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
    repositoriesIn: (ws) => repositoriesInFolder(ws, on),
    savedRepositories: {
      load: () => structuredClone(onDisk.saved),
      save: (all) => void (onDisk.saved = structuredClone(all))
    },
    lookNow: () => {},
    repositoriesChanged: () => {},
    pinnedPaths: () => [workspace],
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
    const { accounts } = inboxOf(koloft, workspace, THE_MACHINE).source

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

it.each([
  ['on this Mac', undefined, () => world, THIS_MAC],
  ['on another machine', MACHINE, () => machineHome, THE_MACHINE]
])(
  'a card of a repository inside a workspace folder that holds several, %s: its session starts in that workspace folder and is told the folder inside; once the owner ticked the account for it, the next card of that repository asks nothing, also after a restart, one of its neighbour still asks, and Settings counts the workspace as using the account',
  async (_where, machine, home, on) => {
    const folder = path.join(home(), 'all')
    for (const name of ['shop', 'till']) {
      const inside = path.join(folder, name)
      fs.mkdirSync(inside, { recursive: true })
      execFileSync('git', ['init', '-q', '--template=', inside])
      const remote = `https://github.com/acme/${name}.git`
      execFileSync('git', ['-C', inside, 'remote', 'add', 'origin', remote])
    }
    const workspace = machine ? formatRemoteKey(machine, folder) : folder
    const onDisk = { saved: {} }

    const opens = async (koloft: RunningKoloft): Promise<LinePlaces> => {
      const { source, workspacesRescanned } = inboxOf(koloft, workspace, on, onDisk)
      await Promise.all([koloft.service.refreshRepoKeys([workspace]), workspacesRescanned()])
      return linePlaces({
        source,
        sidebar: () => [{ path: workspace, name: 'all' }],
        folderOnBranch: async () => undefined,
        thingOf: (id) => ({
          id,
          source: source.id,
          accounts: [SAMS_ACCOUNT],
          workspaces: [workspace],
          at: 1,
          othersAt: 1,
          seenAt: 1
        })
      })
    }
    const shownAsUsedBy = ({ listsShown }: RunningKoloft): string[] | undefined =>
      listsShown.at(-1)?.find((a) => a.machine === machine)?.usedBy
    const aboutTheFolder = (name: string) => expect.stringMatching(`folder ${name}\\b`)

    const before = launchKoloft()
    let after: RunningKoloft | undefined
    try {
      expect(await signIn(before)).toEqual({ saved: true })
      if (machine) expect(await signIn(before, machine)).toEqual({ saved: true })
      const places = await opens(before)
      expect(shownAsUsedBy(before)).toEqual([])
      expect(await places.placesFor(cardOf('shop'))).toMatchObject([
        { workspace, tick: { label: 'Always use sam-work in all/shop' } }
      ])
      expect(
        await places.beforeStart(cardOf('shop'), WORK_ON_IT, { workspace, ticked: true })
      ).toEqual({ ok: true, workspace, task: aboutTheFolder('shop') })
      expect(shownAsUsedBy(before)).toEqual([workspace])

      after = await restartKoloft(before)
      const again = await opens(after)
      expect(shownAsUsedBy(after)).toEqual([workspace])
      expect(await again.placesFor(cardOf('shop'))).toEqual([])
      const started = await again.beforeStart(cardOf('shop'), WORK_ON_IT)
      expect(started).toEqual({ ok: true, workspace, task: aboutTheFolder('shop') })
      expect(started).toMatchObject({ task: expect.stringContaining(WORK_ON_IT.run.task) })

      expect(await again.placesFor(cardOf('till'))).toMatchObject([{ workspace, tick: {} }])
      expect(
        await again.beforeStart(cardOf('till'), WORK_ON_IT, { workspace, ticked: false })
      ).toEqual({ ok: true, workspace, task: aboutTheFolder('till') })
    } finally {
      before.service.stop()
      after?.service.stop()
    }
  }
)
