import path from 'path'
import { expect, onTestFinished } from 'vitest'
import type { AgentReply } from '@core/command'
import type {
  ConnectorDefinition,
  ConnectorHealthResult,
  WriteConfirmationPreview
} from '@core/connector'
import { gmailConnector } from '@plugins/gmail/main/connector'
import {
  startFakeGmail,
  type FakeGmail,
  type FakeMail,
  type FakeMailbox
} from '../../e2e/helpers/fakeGmail'
import {
  ConnectorAccountStore,
  ConnectorCommandRouter,
  ConnectorRegistry,
  ConnectorSecretStore,
  WriteAsks,
  filesOfSession
} from '../../../src/main/connectors'
import { GithubRepos } from '../../../src/main/githubRepos'
import { localHost } from '../../../src/main/host/localHost'
import { tempFolderGoneAfterTheTest } from './tempFolder'

export const ADDRESS = 'sam.shop@example.com'
export const KEY = 'abcdefghijklmnop'

export async function fakeGmailForThisTest(): Promise<FakeGmail> {
  const fake = await startFakeGmail()
  onTestFinished(() => fake.close())
  return fake
}

export type OwnerAnswers = (box: WriteConfirmationPreview) => boolean | Promise<boolean>

export interface GmailWorld {
  fake: FakeGmail
  connector: ConnectorDefinition
  folder: string
  askedToCheck: string[]
  connect(address: string, key: string): Promise<void>
  koloftGmail(...args: string[]): Promise<AgentReply>
  koloftGmailWhile(stillWaiting: () => boolean, ...args: string[]): Promise<AgentReply>
  boxes: WriteConfirmationPreview[]
  whenAsked(answers: OwnerAnswers): void
  theShellStandsIn(folder: string): void
  allowing(...args: string[]): Promise<AgentReply & { box: WriteConfirmationPreview }>
  allowingAfter(
    meanwhile: () => unknown,
    ...args: string[]
  ): Promise<AgentReply & { box: WriteConfirmationPreview }>
  health(): Promise<ConnectorHealthResult>
  turnOff(): void
  removeAccount(): void
  takeFromWorkspace(): void
}

export async function gmailWorld(answeredWithinMs?: number): Promise<GmailWorld> {
  const fake = await fakeGmailForThisTest()
  const folder = tempFolderGoneAfterTheTest('koloft-gmail-session-')
  const koloftsOwn = tempFolderGoneAfterTheTest('koloft-gmail-data-')
  const connector = gmailConnector(fake.servers, answeredWithinMs)
  const registry = new ConnectorRegistry()
  registry.register(connector)
  const accounts = new ConnectorAccountStore({
    file: () => path.join(koloftsOwn, 'connectors.json')
  })
  const locked = new Map<string, string>()
  const secrets = new ConnectorSecretStore({
    read: async (_, id) => locked.get(id) ?? null,
    write: async (_, id, secret) => !!locked.set(id, secret),
    remove: async (_, id) => locked.delete(id)
  })
  const here = localHost(new GithubRepos({}), { moreSkillFoldersEveryAccountReads: () => [] })
  const askedToCheck: string[] = []
  let isOn = true
  let shellIn: string = path.sep
  const boxes: WriteConfirmationPreview[] = []
  let answers: OwnerAnswers = () => false
  const asks = new WriteAsks({
    show: () => {},
    owner: { waitsOnTheOwner: () => {}, ownerAnswered: () => {} }
  })
  asks.listen({
    async asked(id, { preview }) {
      boxes.push(preview)
      let allowed = false
      try {
        allowed = await answers(preview)
      } finally {
        asks.answer(id, allowed)
      }
    },
    running: () => {},
    ended: () => {}
  })
  const router = new ConnectorCommandRouter({
    registry,
    accounts,
    secrets,
    isButler: () => false,
    isPluginOn: () => isOn,
    sessionFiles: (caller) => filesOfSession(caller, { of: () => here }),
    checkAccountNow: (id) => askedToCheck.push(id),
    confirmExternalWrite: asks.confirm
  })
  const run = (args: string[], stillWaiting?: () => boolean): Promise<AgentReply> => {
    const session = {
      tabId: 'tab-1',
      backendId: 'claude' as const,
      host: 'local' as const,
      sessionId: 'session-1',
      title: 'Session',
      cwd: folder,
      treeRoot: folder,
      alive: true,
      updatedAt: 1
    }
    return router.dispatch(connector.id, args, {
      tabId: 'tab-1',
      cwd: shellIn,
      session,
      stillWaiting
    })
  }
  const allowingAfter: GmailWorld['allowingAfter'] = async (meanwhile, ...args) => {
    const before = boxes.length
    answers = async () => {
      await meanwhile()
      return true
    }
    const reply = await run(args)
    if (boxes.length !== before + 1)
      throw new Error(`${boxes.length - before} boxes opened, not one: ${reply.text}`)
    return { ...reply, box: boxes[before] }
  }
  return {
    fake,
    connector,
    folder,
    askedToCheck,
    boxes,
    whenAsked: (then) => void (answers = then),
    theShellStandsIn: (there) => void (shellIn = there),
    allowing: (...args) => allowingAfter(() => {}, ...args),
    allowingAfter,
    async connect(address, key) {
      const verified = await connector.setup!.verifyIdentity(key, address)
      if (!verified.ok) throw new Error(verified.error)
      const { id } = accounts.addAccount({ connectorId: connector.id, ...verified.identity })
      locked.set(id, verified.secretPayload!)
      accounts.setAccountsIn(folder, connector.id, [
        ...accounts.accountsIn(folder, connector.id),
        id
      ])
    },
    koloftGmail: (...args) => run(args),
    koloftGmailWhile: (stillWaiting, ...args) => run(args, stillWaiting),
    turnOff: () => void (isOn = false),
    removeAccount: () => void accounts.removeAccount(accounts.listAccounts(connector.id)[0].id),
    takeFromWorkspace: () => accounts.setAccountsIn(folder, connector.id, []),
    health: async () => {
      const [account] = accounts.listAccounts(connector.id)
      return connector.checkHealth(account, locked.get(account.id) ?? null)
    }
  }
}

export async function gmailWith(
  mails: FakeMail[],
  answeredWithinMs?: number
): Promise<GmailWorld & { mailbox: FakeMailbox }> {
  const world = await gmailWorld(answeredWithinMs)
  const mailbox = world.fake.addMailbox(ADDRESS, KEY, mails)
  await world.connect(ADDRESS, KEY)
  mailbox.commands.length = 0
  world.fake.smtpCommands.length = 0
  world.fake.opened.smtp = 0
  mailbox.bytesSent = 0
  return { ...world, mailbox }
}

export function expectNothingGoneForGood(mailbox: FakeMailbox): void {
  expect(mailbox.goneForGood).toEqual([])
  expect(mailbox.commands.filter((c) => /EXPUNGE|^CLOSE|\\Deleted|^(UID )?COPY/i.test(c))).toEqual(
    []
  )
}

const CHANGES_A_MAILBOX = /^(UID )?(STORE|MOVE|COPY|EXPUNGE)|^(CLOSE|APPEND|CREATE|DELETE|RENAME)/i
export const changesAskedOf = (mailbox: FakeMailbox): string[] =>
  mailbox.commands.filter((c) => CHANGES_A_MAILBOX.test(c))

export const NOBODY_CAN_SEE: [what: string, text: string][] = [
  ['a variation selector after a letter', 'Pay\ufe0f 40'],
  ['an old variation selector after a letter', 'Pay\ufe00 40'],
  ['one of the many later variation selectors', 'Pay\u{e0100}\u{e01ef} 40'],
  ['a run of joiners', 'می\u200d\u200c\u200d\u200d 40'],
  ['a grapheme joiner', 'Pay\u034f 40'],
  ['a Hangul filler', 'Pay\u3164 40'],
  ['a soft hyphen', 'Pay\u00ad 40'],
  ['a variation selector after a letter with an accent', 'é\ufe0f 40'],
  ['a variation selector after a Chinese character', '中\ufe0f 40'],
  ['a joiner after a Chinese character', '中\u200d 40']
]
export const SHAPED_BY_WHAT_IS_UNSEEN =
  '\u2764\ufe0f\u200d\u{1f525} 1\ufe0f\u20e3 \u{1f469}\u200d\u{1f469}\u200d\u{1f467} می\u200cخواهم क\u094d\u200dष'

export const HOSTILE_TO_A_BOX = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u
