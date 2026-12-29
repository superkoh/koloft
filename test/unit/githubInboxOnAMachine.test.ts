import { expect, it } from 'vitest'
import path from 'path'
import {
  MACHINE,
  SIGN_IN_TO,
  eachCaseHasAFreshMacAndMachine,
  launchKoloft,
  machineHome,
  runOnMachine
} from './helpers/gitAccountsWorld'
import { githubInbox } from '../../src/plugins/github/main/inbox/source'
import { DEFAULT_GITHUB_INBOX } from '../../src/plugins/github/shared/settings'
import { formatRemoteKey } from '../../src/shared/remoteKey'

eachCaseHasAFreshMacAndMachine()

const SAMS_ACCOUNT = 'github.com/sam-work'

it('a workspace on another machine can use the account only once that machine is signed in to it too: until then the owner is told why, and the very next press after the sign-in uses it; a folder there without a repository says that in its place', async () => {
  const folder = path.join(machineHome, 'shop')
  await runOnMachine(MACHINE, 'git init -q --template= "$1"', [folder])
  const workspace = formatRemoteKey(MACHINE, folder)
  const noRepository = formatRemoteKey(MACHINE, machineHome)
  const { service, ...koloft } = launchKoloft()
  try {
    const {
      source: { accounts }
    } = githubInbox({
      settings: () => ({ ...DEFAULT_GITHUB_INBOX, accounts: [SAMS_ACCOUNT] }),
      gh: async () => {
        throw new Error('This case asks GitHub nothing.')
      },
      checkAccount: (id) => service.checkOne(id),
      whyItCannotUse: (ws, id) => service.whyItCannotUse(ws, id),
      pick: (ws, id) => service.pick(ws, id),
      repoOf: async () => undefined,
      savedRepositories: { load: () => ({}), save: () => {} },
      lookNow: () => {},
      repositoriesChanged: () => {},
      pinnedPaths: () => [workspace],
      accounts: {
        ready: async () => {},
        picked: (root) => service.pickedAccount(root),
        all: () => service.views(),
        ghEnvOf: (id) => service.ghEnvOf(id)
      }
    })
    const signIn = (machine?: string) =>
      SIGN_IN_TO.github.signIn(
        { service, ...koloft },
        { login: 'sam-work', ...(machine && { machine }) }
      )

    expect(await signIn()).toEqual({ saved: true })
    expect(await accounts.whyNotIn(workspace, SAMS_ACCOUNT)).toBe(
      `sam-work is not signed in on ${MACHINE}`
    )
    expect(await accounts.useIn(workspace, SAMS_ACCOUNT)).toBe(false)
    expect(accounts.usedIn(workspace)).toEqual([])

    expect(await signIn(MACHINE)).toEqual({ saved: true })
    expect(await accounts.whyNotIn(workspace, SAMS_ACCOUNT)).toBeUndefined()
    expect(await accounts.useIn(workspace, SAMS_ACCOUNT)).toBe(true)
    expect(accounts.usedIn(workspace)).toEqual([SAMS_ACCOUNT])

    expect(await accounts.whyNotIn(noRepository, SAMS_ACCOUNT)).toBe(
      'Koloft found no git repository there'
    )
    expect(await accounts.useIn(noRepository, SAMS_ACCOUNT)).toBe(false)
  } finally {
    service.stop()
  }
})
