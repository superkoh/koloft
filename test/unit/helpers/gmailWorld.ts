import path from 'path'
import { onTestFinished } from 'vitest'
import type { AgentReply } from '@core/command'
import type { ConnectorDefinition, ConnectorHealthResult } from '@core/connector'
import { gmailConnector } from '@plugins/gmail/main/connector'
import { startFakeGmail, type FakeGmail, type FakeMail } from '../../e2e/helpers/fakeGmail'
import {
  ConnectorAccountStore,
  ConnectorCommandRouter,
  ConnectorRegistry,
  ConnectorSecretStore,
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

export interface GmailWorld {
  fake: FakeGmail
  connector: ConnectorDefinition
  folder: string
  askedToCheck: string[]
  connect(address: string, key: string): Promise<void>
  koloftGmail(...args: string[]): Promise<AgentReply>
  koloftGmailWhile(stillWaiting: () => boolean, ...args: string[]): Promise<AgentReply>
  health(): Promise<ConnectorHealthResult>
  turnOff(): void
  removeAccount(): void
  takeFromWorkspace(): void
}

export async function gmailWorld(): Promise<GmailWorld> {
  const fake = await fakeGmailForThisTest()
  const folder = tempFolderGoneAfterTheTest('koloft-gmail-session-')
  const koloftsOwn = tempFolderGoneAfterTheTest('koloft-gmail-data-')
  const connector = gmailConnector(fake.servers)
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
  const router = new ConnectorCommandRouter({
    registry,
    accounts,
    secrets,
    isButler: () => false,
    isPluginOn: () => isOn,
    sessionFiles: (caller) => filesOfSession(caller, { of: () => here }),
    checkAccountNow: (id) => askedToCheck.push(id)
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
      cwd: path.sep,
      session,
      stillWaiting
    })
  }
  return {
    fake,
    connector,
    folder,
    askedToCheck,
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
  mails: FakeMail[]
): Promise<GmailWorld & { mailbox: ReturnType<FakeGmail['addMailbox']> }> {
  const world = await gmailWorld()
  const mailbox = world.fake.addMailbox(ADDRESS, KEY, mails)
  await world.connect(ADDRESS, KEY)
  mailbox.commands.length = 0
  mailbox.bytesSent = 0
  return { ...world, mailbox }
}
