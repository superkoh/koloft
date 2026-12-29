import { describe, expect, it } from 'vitest'
import { cardsIn } from '@shared/inbox'
import type { SavedRepositories } from '../../src/plugins/github/main/inbox/workspaceRepositories'
import {
  CANNOT_ANSWER_NOW,
  DANA,
  DAY,
  NO_REPOSITORY,
  SAM,
  ago,
  inboxOfGithub,
  type InboxOfGithub,
  type Sidebar
} from './helpers/githubInbox'
import { ON_A_MACHINE } from './helpers/githubPlugin'
import { HOUR, MINUTE, UNTIL_THE_FIRST_LOOK, newMac, nextLook, pass } from './helpers/inboxLine'

const SHOP = 'github.com/acme/shop'
const TILL = 'github.com/acme/till'
const STORE = 'github.com/acme/store'
const mine = { by: DANA, assignees: [SAM.login], createdAt: ago(7 * DAY) }

async function koloftWith(
  sidebar: Sidebar,
  update?: { brings: string; showsForTheFirstTime: string }
) {
  const olderVersion = inboxOfGithub({ sidebar: {} })
  const inbox = inboxOfGithub({ sidebar, inbox: { lookNow: () => koloft.macWakes() } })
  const mac = newMac()
  const open = ({ source }: InboxOfGithub) =>
    mac.openKoloft({ alsoFrom: [source], withoutTheService: true })
  const high = (repo: string, number: number, title: string, createdAt = Date.now()): void => {
    mac.ai.says(title, { level: 'high' })
    inbox.github.issue(repo, number, { ...mine, title, createdAt })
  }
  inbox.github.issue('acme/shop', 1, { ...mine, title: 'A wish' })
  high('acme/till', 2, 'Old outage', ago(7 * DAY))
  if (update) {
    const before = open(olderVersion)
    await pass(UNTIL_THE_FIRST_LOOK)
    before.quit()
    high('acme/shop', 3, update.brings)
    high('acme/shop', 4, update.showsForTheFirstTime, ago(7 * DAY))
    await pass(HOUR)
  }
  const koloft = open(inbox)
  await pass(UNTIL_THE_FIRST_LOOK)
  const titles = (state: 'needs-you' | 'closed'): string[] =>
    cardsIn(koloft.inbox.all(), state, {}, Date.now()).map((card) => card.title)
  return {
    inbox,
    mac,
    high,
    waiting: () => titles('needs-you').sort(),
    done: () => titles('closed'),
    sidebarChanges: async (change: Sidebar): Promise<void> => {
      Object.assign(sidebar, change)
      inbox.workspacesRescanned()
      await pass(0)
    },
    takesOff: async (workspace: string): Promise<void> => {
      delete sidebar[workspace]
      inbox.workspacesRescanned()
      await pass(0)
    },
    turnsOff: async (...repositoriesOff: string[]): Promise<void> => {
      Object.assign(inbox.settings, { repositoriesOff })
      koloft.savesSettings('githubInbox')
      await pass(0)
    }
  }
}

describe('the Inbox when the workspaces or their repositories change', () => {
  it.each<[string, Sidebar, Sidebar]>([
    ['a workspace is added', {}, { '/work/till': TILL }],
    [
      'the machine of a workspace connects for the first time',
      { [ON_A_MACHINE.workspace]: CANNOT_ANSWER_NOW },
      { [ON_A_MACHINE.workspace]: TILL }
    ]
  ])(
    '%s: the things of its repository come in at once, old ones without a sound; a later one rings',
    async (_what, before, after) => {
      const koloft = await koloftWith({ '/work/shop': SHOP, ...before })
      expect(koloft.waiting()).toEqual(['A wish'])

      await koloft.sidebarChanges(after)
      expect(koloft.waiting()).toEqual(['A wish', 'Old outage'])
      expect(koloft.mac.rang).toEqual([])

      koloft.high('acme/till', 3, 'New outage')
      await nextLook()
      expect(koloft.mac.rang).toEqual(['New outage'])
    }
  )

  it('a workspace taken off or a repository switched off: its cards leave at once, and not into Done; the switch is remembered when the workspace goes and comes back', async () => {
    const koloft = await koloftWith({ '/work/shop': SHOP, '/work/till': TILL })
    expect(koloft.waiting()).toEqual(['A wish', 'Old outage'])

    await koloft.takesOff('/work/till')
    expect(koloft.waiting()).toEqual(['A wish'])
    await koloft.sidebarChanges({ '/work/till': TILL })
    expect(koloft.waiting()).toEqual(['A wish', 'Old outage'])

    await koloft.turnsOff(TILL)
    expect(koloft.waiting()).toEqual(['A wish'])
    await koloft.takesOff('/work/till')
    await koloft.sidebarChanges({ '/work/till': TILL })
    expect(koloft.waiting()).toEqual(['A wish'])

    await koloft.turnsOff()
    expect(koloft.waiting()).toEqual(['A wish', 'Old outage'])
    expect(koloft.done()).toEqual([])
    expect(koloft.mac.rang).toEqual([])
  })

  it('after an update from a version that knew no repositories: what arrived while Koloft was closed rings at the first look; a week-old thing that shows for the first time comes in without a sound, and so do the old things of a workspace added later', async () => {
    const koloft = await koloftWith(
      { '/work/shop': SHOP },
      { brings: 'Shop is down', showsForTheFirstTime: 'Last week’s outage' }
    )
    expect(koloft.waiting()).toEqual(['A wish', 'Last week’s outage', 'Shop is down'])
    expect(koloft.mac.rang).toEqual(['Shop is down'])

    await koloft.sidebarChanges({ '/work/till': TILL })
    expect(koloft.waiting()).toEqual(['A wish', 'Last week’s outage', 'Old outage', 'Shop is down'])
    expect(koloft.mac.rang).toEqual(['Shop is down'])
  })

  it('a clone that is given the new name its repository has on GitHub is no new repository: a thing that came since the last look rings', async () => {
    const koloft = await koloftWith({ '/work/shop': SHOP })
    await koloft.sidebarChanges({ '/work/till': TILL })
    koloft.inbox.github.rename('acme/till', 'acme/store')
    await nextLook()
    koloft.high('acme/store', 3, 'New outage')
    await pass(MINUTE)
    expect(koloft.waiting()).toEqual(['A wish', 'Old outage'])

    await koloft.sidebarChanges({ '/work/till': STORE })
    await nextLook()
    expect(koloft.waiting()).toEqual(['A wish', 'New outage', 'Old outage'])
    expect(koloft.mac.rang).toEqual(['New outage'])
  })

  it('nothing new in the sidebar: GitHub is not asked before its time', async () => {
    const koloft = await koloftWith({ '/work/shop': SHOP })
    await koloft.sidebarChanges({})
    const asked = koloft.inbox.asked.length
    await koloft.sidebarChanges({})
    expect(koloft.inbox.asked).toHaveLength(asked)
  })
})

describe('the repositories of my workspaces', () => {
  const names = async (inbox: InboxOfGithub): Promise<string[]> =>
    (await inbox.repositories()).map(({ name }) => name).sort()
  const ids = async (inbox: InboxOfGithub): Promise<string[]> =>
    (await inbox.look()).map(({ id }) => id).sort()

  it('two workspaces with one repository are one row, and a workspace with no repository has none', async () => {
    const inbox = inboxOfGithub({
      sidebar: {
        '/work/shop': SHOP,
        '/work/shop-again': 'github.com/Acme/Shop',
        '/work/plain-folder': NO_REPOSITORY
      }
    })
    expect(await inbox.repositories()).toHaveLength(1)
  })

  it('a workspace that cannot answer now, as its machine is not connected or its disk is unplugged, keeps its row and its cards, also across a restart; one that never answered has none until it does; one that answers it holds no repository loses them', async () => {
    let onDisk: Partial<SavedRepositories> = {}
    const opened = (sidebar: Sidebar): InboxOfGithub => {
      const inbox = inboxOfGithub({
        sidebar,
        inbox: {
          savedRepositories: {
            load: () => structuredClone(onDisk),
            save: (all) => void (onDisk = structuredClone(all))
          }
        }
      })
      inbox.github.issue('acme/shop', 1, mine)
      inbox.github.issue('acme/till', 2, mine)
      return inbox
    }
    const OLD = ON_A_MACHINE.workspace
    const NEVER_ANSWERED = '/Volumes/disk/till'
    const sidebar: Sidebar = { [OLD]: SHOP, [NEVER_ANSWERED]: CANNOT_ANSWER_NOW }
    const before = opened(sidebar)
    const hasOnlyTheShop = async (inbox: InboxOfGithub): Promise<void> => {
      expect(await ids(inbox)).toEqual([`${SHOP}#1`])
      expect(await inbox.goneBecause([`${SHOP}#1`])).toEqual({})
      expect(await names(inbox)).toEqual([SHOP])
    }
    await hasOnlyTheShop(before)
    sidebar[OLD] = CANNOT_ANSWER_NOW
    await hasOnlyTheShop(before)

    const after = opened(sidebar)
    await hasOnlyTheShop(after)
    sidebar[NEVER_ANSWERED] = TILL
    expect(await ids(after)).toEqual([`${SHOP}#1`, `${TILL}#2`])
    expect(await names(after)).toEqual([SHOP, TILL])

    sidebar[OLD] = NO_REPOSITORY
    expect(await ids(after)).toEqual([`${TILL}#2`])
    expect(await names(after)).toEqual([TILL])
  })

  describe('one that got another name on GitHub', () => {
    const renamedOnGithub = ({ github }: InboxOfGithub): void =>
      github.rename('acme/shop', 'acme/store')
    const theCloneGetsTheNewName = (_inbox: InboxOfGithub, sidebar: Sidebar): void =>
      void (sidebar['/work/shop'] = STORE)
    const switchedOff = async (inbox: InboxOfGithub): Promise<void> => {
      const [{ names }] = await inbox.repositories()
      inbox.settings.repositoriesOff = names
    }

    it.each<[string, ((inbox: InboxOfGithub, sidebar: Sidebar) => unknown)[]]>([
      ['switched off before', [switchedOff, renamedOnGithub, theCloneGetsTheNewName]],
      ['switched off after', [renamedOnGithub, switchedOff, theCloneGetsTheNewName]]
    ])(
      '%s: shows under its new name and stays off, also once the clone gets the new name, until it is switched on',
      async (_when, steps) => {
        const sidebar: Sidebar = { '/work/shop': SHOP }
        const inbox = inboxOfGithub({ sidebar })
        inbox.github.issue('acme/shop', 1, mine)
        expect(await ids(inbox)).toEqual([`${SHOP}#1`])
        for (const step of steps) {
          await step(inbox, sidebar)
          const seen = await ids(inbox)
          expect(seen).toHaveLength(inbox.settings.repositoriesOff.length ? 0 : 1)
        }
        const [row, ...others] = await inbox.repositories()
        expect(others).toEqual([])
        expect(row.name).toBe(STORE)

        inbox.settings.repositoriesOff = inbox.settings.repositoriesOff.filter(
          (off) => !row.names.includes(off)
        )
        expect(await ids(inbox)).toEqual([`${STORE}#1`])
      }
    )
  })
})
