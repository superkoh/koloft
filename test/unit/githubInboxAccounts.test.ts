import { afterEach, describe, expect, it } from 'vitest'
import { knowPluginStates } from '../../src/core/switches'
import { linePlaces } from '../../src/main/inboxLine/linePlaces'
import type { InboxCard } from '../../src/shared/inbox'
import { account } from './helpers/githubPlugin'
import {
  COMPANY_SERVER,
  DANA,
  SAM,
  SAM_AT_HOME,
  SAMS_ACCOUNT,
  inboxOfGithub
} from './helpers/githubInbox'

const AT_WORK = account(SAM.login, { host: COMPANY_SERVER })

afterEach(() => knowPluginStates({}))

const open = (inbox: ReturnType<typeof inboxOfGithub>, id: string) =>
  inbox.source.accounts.open(id, new AbortController().signal, [])

describe('which GitHub accounts feed the Inbox', () => {
  it('those of this Mac, on github.com and on a company server, each once it is turned on; never one that is signed in only on another machine, one of another service, or any while GitHub is off', () => {
    const onlyOnTheMachine = account('sam-there', { machine: 'box' })
    const gitlab = account('sam-lab', { host: 'gitlab.com', platform: 'gitlab' })
    const known = [SAMS_ACCOUNT, AT_WORK, onlyOnTheMachine, gitlab]
    const inbox = inboxOfGithub({ known, settings: { accounts: [] } })
    const labels = (): string[] => inbox.source.accounts.inTheInbox().map((a) => a.label)
    expect(labels()).toEqual([])

    inbox.settings.accounts = [AT_WORK.id]
    expect(labels()).toEqual([`sam-work (${COMPANY_SERVER})`])
    inbox.settings.accounts = known.map((a) => a.id)
    expect(labels()).toEqual(['sam-work', `sam-work (${COMPANY_SERVER})`])

    knowPluginStates({ github: { on: false } })
    expect(labels()).toEqual([])
  })

  it('every git account of a workspace has a name to show, a GitLab one too, on this Mac or on another machine', () => {
    const gitlab = { host: 'gitlab.com', platform: 'gitlab' } as const
    const here = account('sam-lab', gitlab)
    const there = account('sam-there', { ...gitlab, machine: 'box' })
    const onTheMachine = 'ssh://box/work'
    const { accounts } = inboxOfGithub({
      known: [SAMS_ACCOUNT, here, there],
      picked: { '/work': here, [onTheMachine]: there }
    }).source
    const namesOfThoseUsedIn = (workspace: string) =>
      accounts.usedIn(workspace).map((id) => accounts.labelOf(id))
    expect(namesOfThoseUsedIn('/work')).toEqual(['sam-lab (gitlab.com)'])
    expect(namesOfThoseUsedIn(onTheMachine)).toEqual(['sam-there (gitlab.com)'])
  })

  it('a workspace uses one of them: the tick on a card says which one it replaces, and nothing where none is used', async () => {
    const id = 'github.com/acme/shop#1'
    const { source } = inboxOfGithub({
      known: [SAMS_ACCOUNT, account(SAM_AT_HOME.login)],
      picked: { '/home': account(SAM_AT_HOME.login) },
      settings: { accounts: [SAMS_ACCOUNT.id] },
      inbox: { whyItCannotUse: async () => undefined }
    })
    const { placesFor } = linePlaces({
      source,
      sidebar: () => ['/home', '/new'].map((folder) => ({ path: folder, name: folder.slice(1) })),
      folderOnBranch: async () => undefined,
      thingOf: () => ({
        id,
        source: source.id,
        accounts: [SAMS_ACCOUNT.id],
        at: 1,
        othersAt: 1,
        seenAt: 1
      })
    })
    const [atHome, unused] = await placesFor({ key: id } as InboxCard)
    expect(atHome.tick).toMatchObject({
      label: 'Always use sam-work in home',
      detail: expect.stringContaining('Replaces sam-home there')
    })
    expect(unused.tick?.label).toBe('Always use sam-work in new')
    expect(unused.tick?.detail).not.toContain('Replaces')
  })

  it('each asks GitHub with its own sign-in and its own server, whichever account a workspace uses, and never names a repository of the other server there', async () => {
    const atHome = account(SAM_AT_HOME.login)
    const inbox = inboxOfGithub({
      known: [SAMS_ACCOUNT, atHome, AT_WORK],
      picked: { '/work': SAMS_ACCOUNT }
    })
    inbox.github.issue('acme/shop', 1, { by: DANA, assignees: [SAM_AT_HOME.login] })
    inbox.company.issue('acme/till', 2, { by: DANA, assignees: [SAM.login] })
    expect((await inbox.look(atHome)).map((t) => t.id)).toEqual(['github.com/acme/shop#1'])
    expect((await inbox.look(AT_WORK)).map((t) => t.id)).toEqual([`${COMPANY_SERVER}/acme/till#2`])
    expect(new Set(inbox.asked.map(({ host, as }) => `${as} on ${host}`))).toEqual(
      new Set(['sam-home on github.com', `sam-work on ${COMPANY_SERVER}`])
    )
    const askedOn = (server: string): string =>
      inbox.asked.flatMap(({ host, question }) => (host === server ? question : [])).join()
    expect(askedOn('github.com')).toContain('shop')
    expect(askedOn('github.com')).not.toContain('till')
    expect(askedOn(COMPANY_SERVER)).toContain('till')
    expect(askedOn(COMPANY_SERVER)).not.toContain('shop')
  })

  it('one whose sign-in ran out is not looked at, and one whose key cannot be read fails its look in place of asking as somebody else', async () => {
    const expired = account(SAM_AT_HOME.login, { status: 'expired' })
    const inbox = inboxOfGithub({ known: [SAMS_ACCOUNT, expired], keyNotReadable: [SAMS_ACCOUNT] })
    expect(inbox.source.accounts.inTheInbox().map((a) => [a.label, a.canLook])).toEqual([
      ['sam-work', true],
      ['sam-home', false]
    ])
    await expect(inbox.look()).rejects.toThrow()
    expect(inbox.asked).toEqual([])
  })

  it('one that could not reach GitHub is checked again before a look: still offline asks nothing, back online looks', async () => {
    const offline = account(SAM.login, { checkError: 'offline' })
    let isBack = false
    const inbox = inboxOfGithub({
      known: [offline],
      inbox: {
        checkAccount: async () => {
          if (isBack) delete offline.checkError
        }
      }
    })
    expect(await open(inbox, offline.id)).toBeNull()
    isBack = true
    expect(await open(inbox, offline.id)).not.toBeNull()
  })
})
