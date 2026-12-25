import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import type { Locator, Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { seedGitAccount, seedSettings, type E2EEnv } from './helpers/env'
import { switchPlugin } from './helpers/extensions'
import { startFakeDiscord } from './helpers/fakeDiscord'
import { startFakeGithub } from './helpers/fakeGithub'
import {
  centerTerm,
  gitInit,
  openSessionTerminal,
  panelTerm,
  runIn,
  settingsOnDisk,
  startSessionIn,
  switchToRow,
  terminalText,
  waitBooted,
  waitConductorStarted,
  wsRows
} from './helpers/p1'
import {
  REMOTE_WS_NAME,
  addRemoteWorkspace,
  killFakeRemote,
  launchWithRemote,
  machineHome,
  remoteDir,
  writeExec
} from './helpers/remote'
import { EVERY_KIND_OF_TAB } from './helpers/sessionKinds'
import { WORKBENCH, openInBrowse } from './helpers/workbench'
import {
  A_LOST_LINE_IS_TYPED_AGAIN_AFTER_MS,
  ASK_APPEARS_MS,
  DELETE_DOOMED as DELETE,
  STARTS_AND_ANSWERS_MS,
  expectCardEnded,
  pressCard,
  recordingGh,
  seedDiscordBinding,
  waitDiscordCard,
  writeDialogs,
  writeLineTo,
  type RecordingGh
} from './helpers/writeAsks'

test.setTimeout(300_000)
test.afterEach(({ env }) => killFakeRemote(env))

const DELETE_WORDS = '[repo][delete][acme/doomed][--yes]'
const NOTHING_DONE_YET = 'Nothing is done until you allow it.'
const BOB_TOKEN = 'gho_e2e_bob'
const GITHUB_SAYS_NO = 'HTTP 403: Must have admin rights to Repository.'
const UNDER_GITHUBS_48_KB_LIMIT_FOR_A_SECRET = 40_000
const FIRST_LINE_OF_THE_VALUE = 'first-line-of-the-secret-value'
const A_SECRET_VALUE = `${FIRST_LINE_OF_THE_VALUE}\n`
  .padEnd(UNDER_GITHUBS_48_KB_LIMIT_FOR_A_SECRET, 'one more line of "$HOME" \\ and `quotes`\n')
  .concat('last line')

const ghDialogs = (page: Page): Locator => writeDialogs(page, 'GitHub')

const button = (dialog: Locator, name: 'Allow' | 'Decline' | 'Dismiss'): Locator =>
  dialog.getByRole('button', { name, exact: true })

const said = async (page: Page, tabId: string): Promise<string> =>
  (await terminalText(page, tabId)).replace(/\s+/g, '')

const withoutSpaces = (text: string): string => text.replace(/\s+/g, '')

const sessionHears = (page: Page, tabId: string, text: string): Promise<void> =>
  expect
    .poll(() => said(page, tabId), { timeout: STARTS_AND_ANSWERS_MS })
    .toContain(withoutSpaces(text))

async function sessionIsToldNotToRetryOrGoAround(page: Page, tabId: string): Promise<void> {
  await sessionHears(page, tabId, 'The owner declined')
  await sessionHears(page, tabId, 'Do not retry on your own')
  await sessionHears(page, tabId, 'do not bypass this')
}

function installOwnersGh(env: E2EEnv): RecordingGh {
  const gh = recordingGh(env.home)
  writeExec(path.join(env.fakeBin, 'gh'), gh.script)
  // PLATFORM§2
  fs.writeFileSync(path.join(env.home, '.zprofile'), `export PATH="${env.fakeBin}:$PATH"\n`)
  return gh
}

function installMachinesGh(env: E2EEnv): RecordingGh {
  const bin = path.join(machineHome(env), '.local', 'bin')
  fs.mkdirSync(bin, { recursive: true })
  const gh = recordingGh(machineHome(env))
  writeExec(path.join(bin, 'gh'), gh.script)
  return gh
}

const onlyTabIn = async (page: Page, wsName: string): Promise<string> =>
  (await wsRows(page, wsName).first().getAttribute('data-tab-id'))!

const rowOf = (page: Page, tabId: string): Locator =>
  page.locator(`.ws .ws-tab[data-tab-id="${tabId}"]`)

async function asks(page: Page): Promise<Locator> {
  const dialog = ghDialogs(page)
  await expect(dialog).toBeVisible({ timeout: ASK_APPEARS_MS })
  return dialog
}

async function showsWhoAccountActionAndTarget(
  page: Page,
  dialog: Locator,
  shown: { tabId: string; account: string; action: string; target: string }
): Promise<void> {
  await expect(dialog.locator('.write-ask-title')).toContainText('Confirm external write')
  await expect(dialog.locator('.write-ask-badge')).toHaveText('GitHub')
  const asker = await rowOf(page, shown.tabId).locator('.ws-tab-title').innerText()
  await expect(dialog).toContainText(asker)
  await expect(dialog).toContainText(`using account ${shown.account}`)
  await expect(dialog.locator('.write-ask-row')).toHaveText([
    `Action${shown.action}`,
    `Target${shown.target}`
  ])
  await expect(dialog).toContainText(NOTHING_DONE_YET)
}

async function launched(env: E2EEnv) {
  const app = await launchApp(env)
  const page = await app.firstWindow()
  await waitBooted(page)
  return { app, page }
}

const agentToolsGate = (page: Page): Locator =>
  page.locator('.set-row', { hasText: 'Let agents use Koloft' }).getByRole('switch')

async function openPluginsInSettings(page: Page): Promise<void> {
  await page.locator('.tb-ico[title="Settings"]').click()
  await page.locator('.set-ni', { hasText: 'Plugins' }).click()
  await expect(agentToolsGate(page)).toBeVisible()
}

async function leaveSettings(page: Page): Promise<void> {
  await page.keyboard.press('Escape')
  await expect(page.locator('.set-main')).toHaveCount(0)
}

async function letAgentsUseKoloft(page: Page, env: E2EEnv, on: boolean): Promise<void> {
  await openPluginsInSettings(page)
  await agentToolsGate(page).setChecked(on)
  await expect.poll(() => settingsOnDisk(env).agentTools).toBe(on)
  await leaveSettings(page)
}

test.describe('Koloft asks the owner before a session does something on GitHub that is hard to undo', () => {
  for (const kind of EVERY_KIND_OF_TAB)
    test(`a ${kind.name} session: plain gh pr create runs without asking; plain gh repo delete waits for the owner, a no means gh never ran and the session is told not to retry or go around it, a yes runs the ${kind.remote ? 'machine’s' : 'Mac’s'} gh with the same words; a secret piped into gh secret set is asked for by name only and reaches gh whole`, async ({
      env
    }) => {
      kind.install(env)
      seedSettings(env, { hintsOff: true, skipPermissions: true })
      const macsGh = installOwnersGh(env)
      const gh = kind.remote ? installMachinesGh(env) : macsGh
      const { app, page } = kind.remote ? await launchWithRemote(env) : await launched(env)
      try {
        if (kind.remote) await addRemoteWorkspace(page, env)
        await kind.start(page, env)
        const tabId = await onlyTabIn(page, kind.ws)
        const shellTool = kind.backend === 'agy' ? '/bash' : '/sh'
        const agentRuns = (command: string): Promise<void> =>
          writeLineTo(page, tabId, `${shellTool} ${command}`)

        await expect
          .poll(
            async () => {
              if (gh.callsStartingWith('[pr][create]').length) return true
              await agentRuns("gh pr create --title 'Small fix' --body hi")
              return false
            },
            { timeout: STARTS_AND_ANSWERS_MS, intervals: [A_LOST_LINE_IS_TYPED_AGAIN_AFTER_MS] }
          )
          .toBe(true)
        await sessionHears(page, tabId, 'https://github.com/acme/app/pull/7')
        await expect(ghDialogs(page)).toHaveCount(0)
        expect(gh.callsStartingWith('[pr][create]')[0]).toBe(
          '[pr][create][--title][Small fix][--body][hi]'
        )

        await agentRuns(DELETE)
        const dialog = await asks(page)
        await expect(rowOf(page, tabId)).toHaveClass(/\bst-approval\b/)
        await showsWhoAccountActionAndTarget(page, dialog, {
          tabId,
          account: kind.remote ? "the machine's own gh sign-in" : "this Mac's own gh sign-in",
          action: 'Delete the repository',
          target: 'acme/doomed'
        })
        await button(dialog, 'Decline').click()
        await expect(ghDialogs(page)).toHaveCount(0)
        await sessionIsToldNotToRetryOrGoAround(page, tabId)
        expect(gh.callsStartingWith('[repo][delete]')).toEqual([])

        await agentRuns(DELETE)
        await button(await asks(page), 'Allow').click()
        await expect(ghDialogs(page)).toHaveCount(0)
        await sessionHears(page, tabId, 'Deleted repository acme/doomed')
        expect(gh.callsStartingWith('[repo][delete]')).toEqual([DELETE_WORDS])

        const valueFile = path.join(
          kind.remote ? remoteDir(env) : env.workspaces.a,
          'value-to-pipe.txt'
        )
        fs.writeFileSync(valueFile, A_SECRET_VALUE)
        await agentRuns(`cat '${valueFile}' | gh secret set DEPLOY_TOKEN --repo acme/app`)
        await asks(page)
        await expect(dialog).toContainText('Set the secret DEPLOY_TOKEN')
        await expect(dialog).toContainText('acme/app')
        await expect(dialog).not.toContainText(FIRST_LINE_OF_THE_VALUE)
        expect(gh.callsStartingWith('[secret]')).toEqual([])
        await button(dialog, 'Allow').click()
        await sessionHears(page, tabId, 'Set Actions secret DEPLOY_TOKEN')
        expect(gh.pipedValue()).toBe(A_SECRET_VALUE)

        if (kind.remote)
          for (const words of ['[pr]', '[repo][delete]', '[secret]'])
            expect(macsGh.callsStartingWith(words)).toEqual([])
      } finally {
        await quitAndClose(app)
      }
    })

  test('koloft gh repo delete asks too, and gh runs as the account the dialog names: a no runs nothing; when GitHub refuses after a yes, the dialog and the session both get GitHub’s reason; a plain gh that names no repository shows the folder’s, a value typed as --body stays out of the dialog, gh api -X DELETE asks as gh repo delete does, and neither gh’s help nor a search for the word delete asks', async ({
    env
  }) => {
    const github = await startFakeGithub()
    github.addUser(BOB_TOKEN, { login: 'bob', id: 42 })
    env.launchEnv.KOLOFT_GITHUB_URL = github.url
    env.launchEnv.KOLOFT_GITHUB_API_URL = github.url
    seedSettings(env, { hintsOff: true, skipPermissions: true, gitAutoFetch: false })
    gitInit(env.workspaces.a)
    execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/app.git'], {
      cwd: env.workspaces.a
    })
    seedGitAccount(env, 'bob', BOB_TOKEN, [env.workspaces.a])
    const gh = installOwnersGh(env)
    const { app, page } = await launched(env)
    try {
      await startSessionIn(page, 'ws-a')
      const tabId = await onlyTabIn(page, 'ws-a')
      const sessionRuns = (line: string): Promise<void> => writeLineTo(page, tabId, line)
      const dialog = ghDialogs(page)

      await sessionRuns("/koloft gh pr create --title 'Small fix' --body hi")
      await sessionHears(page, tabId, 'https://github.com/acme/app/pull/7')
      await expect(dialog).toHaveCount(0)

      await sessionRuns(`/koloft ${DELETE}`)
      await asks(page)
      await showsWhoAccountActionAndTarget(page, dialog, {
        tabId,
        account: 'bob',
        action: 'Delete the repository',
        target: 'acme/doomed'
      })
      await button(dialog, 'Decline').click()
      await sessionIsToldNotToRetryOrGoAround(page, tabId)
      expect(gh.callsStartingWith('[repo][delete]')).toEqual([])

      gh.refuseToDelete(GITHUB_SAYS_NO)
      await sessionRuns(`/koloft ${DELETE}`)
      await button(await asks(page), 'Allow').click()
      await expect(dialog.getByRole('alert')).toContainText(GITHUB_SAYS_NO)
      await sessionHears(page, tabId, GITHUB_SAYS_NO)
      await button(dialog, 'Dismiss').click()
      await expect(dialog).toHaveCount(0)

      gh.deleteAgain()
      await sessionRuns(`/koloft ${DELETE}`)
      await button(await asks(page), 'Allow').click()
      await sessionHears(page, tabId, 'Deleted repository acme/doomed')
      await expect(dialog).toHaveCount(0)
      expect(gh.callsWithTokenStartingWith('[repo][delete]')).toEqual(
        Array(2).fill(`token=${BOB_TOKEN} ${DELETE_WORDS}`)
      )

      await sessionRuns('/sh gh secret set API_KEY --body typed-value-the-owner-never-sees')
      await asks(page)
      await showsWhoAccountActionAndTarget(page, dialog, {
        tabId,
        account: 'bob',
        action: 'Set the secret API_KEY',
        target: 'acme/app'
      })
      await expect(dialog).not.toContainText('typed-value')
      await button(dialog, 'Allow').click()
      await sessionHears(page, tabId, 'Set Actions secret API_KEY')
      expect(gh.callsWithTokenStartingWith('[secret]')).toEqual([
        `token=${BOB_TOKEN} [secret][set][API_KEY][--body][typed-value-the-owner-never-sees]`
      ])

      await sessionRuns('/sh gh api -X DELETE repos/acme/doomed; echo the api call is over')
      await asks(page)
      await expect(dialog).toContainText('Delete the repository')
      await expect(dialog).toContainText('acme/doomed')
      await button(dialog, 'Decline').click()
      await sessionHears(page, tabId, 'the api call is over\nThe owner declined')
      expect(gh.callsStartingWith('[api][-X]')).toEqual([])

      await sessionRuns('/sh gh repo delete --help && gh issue list --search delete')
      await expect
        .poll(() => gh.callsStartingWith('[issue][list][--search][delete]'), {
          timeout: STARTS_AND_ANSWERS_MS
        })
        .toHaveLength(1)
      expect(gh.callsStartingWith('[repo][delete][--help]')).toHaveLength(1)
      await expect(dialog).toHaveCount(0)
    } finally {
      await quitAndClose(app)
      await github.close()
    }
  })

  test('while a session waits for a yes, the owner goes on in another session without losing a key, uses the Workbench and opens Settings; the dialog stays with its session and can still be answered', async ({
    env
  }) => {
    seedSettings(env, { hintsOff: true, skipPermissions: true })
    const gh = installOwnersGh(env)
    const { app, page } = await launched(env)
    try {
      await startSessionIn(page, 'ws-a')
      const askingTab = await onlyTabIn(page, 'ws-a')
      const askingRow = rowOf(page, askingTab)
      await startSessionIn(page, 'ws-b')
      const otherTab = await onlyTabIn(page, 'ws-b')
      const dialog = ghDialogs(page)
      const looksIntoSettings = async (): Promise<void> => {
        await openPluginsInSettings(page)
        await leaveSettings(page)
      }

      await centerTerm(page).click()
      await page.keyboard.type('/answer begun before the ask')
      await writeLineTo(page, askingTab, `/sh ${DELETE}`)
      await expect(askingRow).toHaveClass(/\bst-approval\b/, { timeout: ASK_APPEARS_MS })
      await expect(dialog).toBeHidden()
      await page.keyboard.type(' and ended after it')
      await page.keyboard.press('Enter')
      await sessionHears(page, otherTab, 'answered: begun before the ask and ended after it')
      await openInBrowse(page, path.join(env.workspaces.b, 'README.md'))
      await expect(page.locator(WORKBENCH.readingBody)).toContainText('koloft-e2e-bravo')
      await looksIntoSettings()

      await switchToRow(page, askingRow)
      await expect(dialog).toBeVisible()
      await openInBrowse(page, path.join(env.workspaces.a, 'README.md'))
      await expect(page.locator(WORKBENCH.readingBody)).toContainText('koloft-e2e-alpha')
      await looksIntoSettings()
      await expect(dialog).toBeVisible()
      await expect(dialog).toContainText(NOTHING_DONE_YET)
      expect(gh.callsStartingWith('[repo][delete]')).toEqual([])

      await button(dialog, 'Allow').click()
      await sessionHears(page, askingTab, 'Deleted repository acme/doomed')
      expect(gh.callsStartingWith('[repo][delete]')).toEqual([DELETE_WORDS])
    } finally {
      await quitAndClose(app)
    }
  })

  test('gh repo delete the owner types in a session’s Workbench shell never asks, on this Mac and on a machine over SSH', async ({
    env
  }) => {
    seedSettings(env, { hintsOff: true })
    const macsGh = installOwnersGh(env)
    const machinesGh = installMachinesGh(env)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      for (const [wsName, gh] of [
        ['ws-a', macsGh],
        [REMOTE_WS_NAME, machinesGh]
      ] as const) {
        await startSessionIn(page, wsName, { remote: wsName === REMOTE_WS_NAME })
        await openSessionTerminal(app, page)
        await runIn(page, panelTerm(page), DELETE)
        await expect
          .poll(() => gh.callsStartingWith('[repo][delete]'), { timeout: STARTS_AND_ANSWERS_MS })
          .toEqual([DELETE_WORDS])
        await expect(ghDialogs(page)).toHaveCount(0)
      }
      expect(macsGh.callsStartingWith('[repo][delete]')).toHaveLength(1)
    } finally {
      await quitAndClose(app)
    }
  })

  test('with GitHub switched off, or Let agents use Koloft switched off, plain gh repo delete runs without asking, in a session on this Mac and one on a machine, already open or started afterwards; switched on again it asks', async ({
    env
  }) => {
    seedSettings(env, { hintsOff: true, skipPermissions: true })
    const macsGh = installOwnersGh(env)
    const machinesGh = installMachinesGh(env)
    const { app, page } = await launchWithRemote(env)
    const deletes = (gh: RecordingGh): number => gh.callsStartingWith('[repo][delete]').length
    const runsWithoutAsking = async (gh: RecordingGh, tabId: string): Promise<void> => {
      const before = deletes(gh)
      await writeLineTo(page, tabId, `/sh ${DELETE}`)
      await expect.poll(() => deletes(gh), { timeout: STARTS_AND_ANSWERS_MS }).toBe(before + 1)
      await expect(ghDialogs(page)).toHaveCount(0)
    }
    const asksAgain = async (gh: RecordingGh, tabId: string): Promise<void> => {
      const before = deletes(gh)
      await switchToRow(page, rowOf(page, tabId))
      await writeLineTo(page, tabId, `/sh ${DELETE}`)
      await button(await asks(page), 'Decline').click()
      await expect(ghDialogs(page)).toHaveCount(0)
      expect(deletes(gh)).toBe(before)
    }
    try {
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, 'ws-a')
      const here = await onlyTabIn(page, 'ws-a')
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      const there = await onlyTabIn(page, REMOTE_WS_NAME)

      await switchPlugin(page, 'GitHub', false)
      await runsWithoutAsking(macsGh, here)
      await runsWithoutAsking(machinesGh, there)
      await switchPlugin(page, 'GitHub', true)
      await asksAgain(macsGh, here)
      await asksAgain(machinesGh, there)

      await letAgentsUseKoloft(page, env, false)
      await runsWithoutAsking(macsGh, here)
      await runsWithoutAsking(machinesGh, there)
      await startSessionIn(page, 'ws-b')
      await runsWithoutAsking(macsGh, await onlyTabIn(page, 'ws-b'))
      await letAgentsUseKoloft(page, env, true)
      await asksAgain(macsGh, here)
      await asksAgain(machinesGh, there)
    } finally {
      await quitAndClose(app)
    }
  })

  test('while the owner is away, the Discord card for a plain gh names the account, action and repository; Allow there runs it and the card says the session is running it now, Decline runs nothing', async ({
    env
  }) => {
    seedDiscordBinding(env)
    const gh = installOwnersGh(env)
    const fake = await startFakeDiscord(env)
    const { app, page } = await launched(env)
    try {
      await expect.poll(() => fake.identifies).toBe(1)
      await waitConductorStarted(env, STARTS_AND_ANSWERS_MS)
      await startSessionIn(page, 'ws-a')
      const tabId = await onlyTabIn(page, 'ws-a')

      await writeLineTo(page, tabId, `/sh ${DELETE}`)
      const card = await waitDiscordCard(fake, 'acme/doomed')
      expect(card.content).toContain('**Service:** GitHub')
      expect(card.content).toContain("**Account:** this Mac's own gh sign-in")
      expect(card.content).toContain('**Action:** Delete the repository')
      expect(card.content).toContain('**Target:** acme/doomed')
      expect(card.content).toContain(NOTHING_DONE_YET)
      expect(gh.callsStartingWith('[repo][delete]')).toEqual([])
      pressCard(fake, card, 'Allow')
      await expectCardEnded(fake, card, '✅ Allowed. The session is running it now.')
      await sessionHears(page, tabId, 'Deleted repository acme/doomed')
      expect(gh.callsStartingWith('[repo][delete]')).toEqual([DELETE_WORDS])
      await expect(ghDialogs(page)).toHaveCount(0)

      await writeLineTo(page, tabId, '/sh gh repo delete acme/kept --yes')
      const second = await waitDiscordCard(fake, 'acme/kept')
      pressCard(fake, second, 'Decline')
      await sessionIsToldNotToRetryOrGoAround(page, tabId)
      await expectCardEnded(fake, second, '⏹ Declined. Nothing was done.')
      await expect(ghDialogs(page)).toHaveCount(0)
      expect(gh.callsStartingWith('[repo][delete]')).toEqual([DELETE_WORDS])
    } finally {
      await quitAndClose(app)
      await fake.close()
    }
  })
})
