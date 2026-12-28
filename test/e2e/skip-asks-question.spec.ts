import { randomUUID } from 'crypto'
import fs from 'fs'
import path from 'path'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import {
  test,
  expect,
  everyDialogAndToastFromNowOn,
  expectNoToastAtAnyMomentOfAWindow,
  quitAndClose,
  triggerRestart
} from './helpers/app'
import { seedSettings, type E2EEnv } from './helpers/env'
import { useTestConnector } from './helpers/connectorSetup'
import { EXT, openConnectorsPane, openSettings } from './helpers/extensions'
import {
  butlerRow,
  dialogPrimary,
  openPicker,
  pickerDialog,
  pressNewSession,
  readAllCalls,
  readCalls,
  resumedId,
  seedJsonl,
  sendShortcut,
  settingsOnDisk,
  startSessionIn,
  waitBooted,
  waitForAllCalls,
  waitForCalls,
  waitStartupTurnOver,
  wsRows,
  type AgentName
} from './helpers/p1'
import {
  addRemoteWorkspace,
  breakConnection,
  healConnection,
  installFakeRemote,
  killFakeRemote,
  launchWithRemote,
  machineHome,
  REMOTE_HOST,
  REMOTE_WS_NAME,
  remoteDir,
  seedRemoteWorkspace
} from './helpers/remote'
import { koloftInSession } from './helpers/remoteTab'
import { launch, theOpenTabAsKoloftSavedIt } from './helpers/restartTabs'
import { EVERY_KIND_OF_TAB } from './helpers/sessionKinds'
import {
  answerCard,
  NO_ASK_ME_FIRST,
  skipAsksQuestion,
  skipsAsks,
  YES_DONT_ASK
} from './helpers/skipAsks'
import { BACKEND_LABEL } from '../../src/shared/sessionBackend'
import type { BackendId } from '../../src/shared/types'

test.setTimeout(240_000)
test.afterEach(({ env }) => killFakeRemote(env))

const HOUR = 60 * 60 * 1000
const MINUTE = 60 * 1000
const ASKED_WITHIN = { timeout: 60_000 }
const STARTED_WITHIN = { timeout: 90_000 }
const THE_MACHINE_IS_SEEN_GONE_OR_BACK_WITHIN = { timeout: 60_000 }
const THE_TOAST_LEAVES_WITHIN = { timeout: 30_000 }
const ITS_ROWS_COME_FROM_THE_MACHINE_WITHIN = { timeout: 60_000 }
const BACKDROP_CORNER = { x: 8, y: 8 }
const ANY_ERROR = '.toast, .ibx-note.failed, .acct-login-state.bad, [role="alert"]'

const WHAT_ASKING_MEANS: Record<BackendId, string> = {
  claude: 'Claude Code asks only about risky steps',
  codex: 'Codex asks only about some steps',
  agy: 'Sessions ask you before each step'
}

function neverAnswered(env: E2EEnv): void {
  seedSettings(env, { hintsOff: true, skipPermissionsAgreed: false })
}

async function nothingStartedSavedOrSaid(page: Page, env: E2EEnv): Promise<void> {
  await expect(skipAsksQuestion(page)).toHaveCount(0)
  await expectNoToastAtAnyMomentOfAWindow(page, page.locator(ANY_ERROR))
  expect(readAllCalls(env)).toEqual([])
  const saved = settingsOnDisk(env)
  expect(saved.skipPermissionsAgreed).toBe(false)
  expect(saved.skipPermissions).not.toBe(false)
}

for (const kind of EVERY_KIND_OF_TAB)
  test(`the first ${kind.name} session a person starts waits on one question, whose No card says what asking means there; No starts that very session at once, asking, and the switch is off`, async ({
    env
  }) => {
    kind.install(env)
    neverAnswered(env)
    const { app, page } = kind.remote ? await launchWithRemote(env) : await launch(env)
    try {
      await waitBooted(page)
      if (kind.remote) await addRemoteWorkspace(page, env)
      await pressNewSession(
        page,
        kind.ws,
        kind.backend === 'claude' ? undefined : (BACKEND_LABEL[kind.backend] as AgentName)
      )

      const no = answerCard(skipAsksQuestion(page), NO_ASK_ME_FIRST)
      await expect(no).toContainText(WHAT_ASKING_MEANS[kind.backend], ASKED_WITHIN)
      expect(kind.launches(env)).toEqual([])
      await no.click()

      await expect.poll(() => kind.launches(env).length, STARTED_WITHIN).toBe(1)
      expect(skipsAsks(kind.backend, kind.launches(env)[0].argv)).toBe(false)
      expect(settingsOnDisk(env).skipPermissions).toBe(false)
      await expect(skipAsksQuestion(page)).toHaveCount(0)
    } finally {
      await quitAndClose(app)
    }
  })

interface WayIn {
  name: string
  seed?: (env: E2EEnv) => void
  reach?: (app: ElectronApplication, page: Page) => Promise<unknown>
  press: (app: ElectronApplication, page: Page) => Promise<void>
  escKeeps?: { words: string; in: { name: string } }
  startsWithTheButler?: true
}

const newProjectsFolder = (env: E2EEnv): string => path.join(env.home, 'projects')

const assistAnswers = (env: E2EEnv, answer: object): void =>
  fs.writeFileSync(path.join(env.home, 'fake-claude-assist-reply'), JSON.stringify(answer))

const clickButton = (within: Page | Locator, name: string): Promise<void> =>
  within.getByRole('button', { name, exact: true }).click()

async function askInThePalette(app: ElectronApplication, page: Page, words: string): Promise<void> {
  await sendShortcut(app, 'shortcut:command-palette')
  const box = page.locator('.modal.palette').getByRole('textbox', { name: 'Ask or jump' })
  await expect(box).toBeFocused()
  await box.fill(words)
  await page.keyboard.press('Enter')
}

function seedInboxCardWithAButton(env: E2EEnv): void {
  const at = Date.now() - MINUTE
  const card = {
    id: 'c1',
    source: 'koloft',
    sourceName: 'Koloft',
    key: 'pr-8',
    postedBy: 's1',
    title: 'Pull request 8 is ready to merge',
    level: 'normal',
    state: 'needs-you',
    createdAt: at,
    stateSince: at,
    blocks: [],
    actions: [
      {
        id: 'go',
        label: 'Merge it',
        run: { type: 'new-session', workspace: env.workspaces.a, task: 'Merge PR 8' }
      }
    ],
    links: []
  }
  fs.writeFileSync(path.join(env.userData, 'inbox.json'), JSON.stringify({ cards: [card] }))
}

const WAYS_IN: WayIn[] = [
  {
    name: 'the ⌘N picker',
    reach: openPicker,
    press: (_app, page) => dialogPrimary(pickerDialog(page)).click()
  },
  {
    name: '⌘P naming a workspace',
    press: (app, page) => askInThePalette(app, page, '@ws-a tidy the readme'),
    escKeeps: { words: 'tidy the readme', in: { name: 'New Session in…' } }
  },
  {
    name: '⌘P asking for a new project',
    seed: (env) => {
      fs.mkdirSync(newProjectsFolder(env))
      seedSettings(env, { newProjectFolders: { local: newProjectsFolder(env) } })
      assistAnswers(env, {
        workspace: null,
        machine: 'local',
        newFolder: 'ledger',
        title: 'Ledger'
      })
    },
    press: (app, page) => askInThePalette(app, page, 'start a bookkeeping site'),
    escKeeps: { words: 'start a bookkeeping site', in: { name: 'New Project' } }
  },
  {
    name: '⌘P handing the job to the butler',
    seed: (env) =>
      assistAnswers(env, { hand: 'koloft', title: 'Dark mode', why: 'A Koloft setting.' }),
    press: (app, page) => askInThePalette(app, page, 'turn on dark mode'),
    escKeeps: { words: 'turn on dark mode', in: { name: 'New Session in…' } }
  },
  {
    name: '⌘P asking to set up Discord',
    seed: (env) => assistAnswers(env, { hand: 'discord', title: 'Discord' }),
    press: (app, page) => askInThePalette(app, page, 'set up Discord'),
    escKeeps: { words: 'set up Discord', in: { name: 'New Session in…' } }
  },
  {
    name: 'the butler’s row',
    seed: (env) =>
      seedSettings(env, {
        discord: { channel: { guildId: '111', channelId: '222', name: 'koloft-all' } }
      }),
    press: (_app, page) => butlerRow(page).click()
  },
  {
    name: 'a button on an Inbox card',
    seed: seedInboxCardWithAButton,
    reach: (_app, page) => page.locator('.ibx-entry').click(),
    press: (_app, page) => page.locator('.inbox-page .ibx-btn', { hasText: 'Merge it' }).click()
  },
  {
    name: 'the row of a session closed before',
    seed: (env) =>
      void seedJsonl(env, env.workspaces.a, {
        summary: 'Fix login bug',
        mtime: Date.now() - HOUR
      }),
    press: (_app, page) => wsRows(page, 'ws-a').first().click()
  },
  {
    name: 'Connect account in Settings ▸ Connectors',
    seed: useTestConnector,
    reach: (_app, page) => openConnectorsPane(page),
    press: (_app, page) => clickButton(page.locator('.set-main'), 'Connect account')
  },
  {
    name: 'Set up with Alfred on the Discord row of Settings ▸ Plugins',
    reach: async (_app, page) => {
      await openSettings(page)
      await page.locator(EXT.nav, { hasText: 'Plugins' }).click()
    },
    press: (_app, page) => clickButton(page.locator('.set-main'), 'Set up with Alfred'),
    startsWithTheButler: true
  }
]

for (const way of WAYS_IN)
  test(`${way.name} asks before it starts or makes anything: Esc starts nothing, saves nothing and shows no error; ${way.escKeeps ? `the words typed are kept in “${way.escKeeps.in.name}”, whose Start asks again, and No starts a session with them at once, asking` : 'the next press asks again, and No starts it at once, asking'}`, async ({
    env
  }) => {
    neverAnswered(env)
    way.seed?.(env)
    const { app, page } = await launch(env)
    try {
      await waitBooted(page)
      await way.reach?.(app, page)
      await way.press(app, page)
      await expect(skipAsksQuestion(page)).toBeVisible(ASKED_WITHIN)
      await page.keyboard.press('Escape')
      await nothingStartedSavedOrSaid(page, env)
      if (fs.existsSync(newProjectsFolder(env)))
        expect(fs.readdirSync(newProjectsFolder(env))).toEqual([])

      if (way.escKeeps) await dialogPrimary(page.getByRole('dialog', way.escKeeps.in)).click()
      else await way.press(app, page)
      await answerCard(skipAsksQuestion(page), NO_ASK_ME_FIRST).click(ASKED_WITHIN)
      const calls = await waitForAllCalls(
        env,
        way.startsWithTheButler ? 2 : 1,
        STARTED_WITHIN.timeout
      )
      expect(calls.map((c) => skipsAsks('claude', c.argv))).not.toContain(true)
      if (way.escKeeps) expect(calls[0].firstPrompt).toBe(way.escKeeps.words)
      expect(settingsOnDisk(env).skipPermissions).toBe(false)
      await expect(skipAsksQuestion(page)).toHaveCount(0)
    } finally {
      await quitAndClose(app)
    }
  })

test('a click outside the question calls the New session button’s start off like Esc; Yes the next time starts that session at once, skipping asks, and the one after it is not asked about', async ({
  env
}) => {
  neverAnswered(env)
  const { app, page } = await launch(env)
  try {
    await waitBooted(page)
    const newSession = page.locator('.w-empty button[data-default="true"]')
    await newSession.click()
    await expect(skipAsksQuestion(page)).toBeVisible(ASKED_WITHIN)
    await page.mouse.click(BACKDROP_CORNER.x, BACKDROP_CORNER.y)
    await nothingStartedSavedOrSaid(page, env)

    await newSession.click()
    await answerCard(skipAsksQuestion(page), YES_DONT_ASK).click(ASKED_WITHIN)
    const [first] = await waitForCalls(env, 1)
    expect(skipsAsks('claude', first.argv)).toBe(true)
    expect(settingsOnDisk(env).skipPermissionsAgreed).toBe(true)

    await startSessionIn(page, 'ws-b')
    expect((await waitForCalls(env, 2)).map((c) => skipsAsks('claude', c.argv))).toEqual([
      true,
      true
    ])
  } finally {
    await quitAndClose(app)
  }
})

test('the Koloft Assist set-up the butler’s row opens still asks the same question itself, and a No there is the answer: the butler then starts asking, with no second question', async ({
  env
}) => {
  neverAnswered(env)
  const { app, page } = await launch(env)
  try {
    await waitBooted(page)
    const setUp = page.getByRole('dialog', { name: 'Koloft Assist' })
    await butlerRow(page).click()
    await answerCard(setUp, NO_ASK_ME_FIRST).click()
    await expect(setUp).toHaveCount(0)
    await expect.poll(() => settingsOnDisk(env).skipPermissions).toBe(false)

    await butlerRow(page).click()
    const [butler] = await waitForAllCalls(env, 1, STARTED_WITHIN.timeout)
    expect(skipsAsks('claude', butler.argv)).toBe(false)
    await expect(skipAsksQuestion(page)).toHaveCount(0)
  } finally {
    await quitAndClose(app)
  }
})

function seedAJobDueAsKoloftOpens(env: E2EEnv): void {
  fs.writeFileSync(
    path.join(env.userData, 'cron.json'),
    JSON.stringify({
      version: 1,
      jobs: [
        {
          id: 'job-due',
          workspacePath: env.workspaces.b,
          name: 'Nightly check',
          task: 'Run nightly checks',
          backend: 'claude',
          schedule: { kind: 'after', n: 1, unit: 'hours' },
          waitFrom: Date.now() - 2 * HOUR,
          permission: 'same',
          enabled: true,
          createdAt: Date.now() - 3 * HOUR,
          history: []
        }
      ]
    })
  )
}

test('what nobody at the window starts is never asked about: a tab Koloft reopens and a scheduled task start as Koloft opens, and while the question stands open for a start by hand, a koloft session new and a Restart Session still go through', async ({
  env
}) => {
  seedSettings(env, { hintsOff: true })
  const before = await launch(env)
  let sessionId = ''
  try {
    await waitBooted(before.page)
    await startSessionIn(before.page, 'ws-a')
    await waitStartupTurnOver(before.page, 'ws-a')
    sessionId = (await waitForCalls(env, 1))[0].sessionId
    await theOpenTabAsKoloftSavedIt(env, sessionId)
  } finally {
    await quitAndClose(before.app)
  }

  neverAnswered(env)
  seedAJobDueAsKoloftOpens(env)
  const { app, page } = await launch(env)
  try {
    const shown = await everyDialogAndToastFromNowOn(page)
    await waitBooted(page)
    const [, ...asItOpened] = await waitForCalls(env, 3, STARTED_WITHIN.timeout)
    expect(asItOpened.map(resumedId)).toContain(sessionId)
    expect(asItOpened.map((c) => c.cwd)).toContain(env.workspaces.b)
    expect((await shown()).join()).not.toContain(YES_DONT_ASK)

    const reopened = wsRows(page, 'ws-a').first()
    await expect(reopened).toHaveClass(/\bst-(waiting|idle)\b/, { timeout: 60_000 })
    const tabId = (await reopened.getAttribute('data-tab-id'))!
    await pressNewSession(page, 'ws-b')
    await expect(skipAsksQuestion(page)).toBeVisible(ASKED_WITHIN)

    expect(await koloftInSession(page, tabId, 'session new -- hello')).toBe('0')
    const started = (await waitForCalls(env, 4, STARTED_WITHIN.timeout))[3]
    expect(started.firstPrompt).toMatch(/\bhello$/)
    await triggerRestart(app)
    const restarted = (await waitForCalls(env, 5, STARTED_WITHIN.timeout))[4]
    expect(resumedId(restarted)).toBe(sessionId)

    await expect(skipAsksQuestion(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(skipAsksQuestion(page)).toHaveCount(0)
    expect(readCalls(env)).toHaveLength(5)
  } finally {
    await quitAndClose(app)
  }
})

test('a session on a machine Koloft cannot reach, a new one or one closed before, does not start, says the same usual error and asks nothing; once the machine is back, the same start asks', async ({
  env
}) => {
  neverAnswered(env)
  installFakeRemote(env)
  seedRemoteWorkspace(env)
  const onTheMachine = path.join(machineHome(env), '.claude', 'projects')
  const itsMirrorHere = path.join(env.userData, 'remote', REMOTE_HOST, 'projects')
  const id = randomUUID()
  for (const root of [onTheMachine, itsMirrorHere])
    seedJsonl(env, remoteDir(env), {
      id,
      root,
      cwd: remoteDir(env),
      summary: 'Closed on the build machine',
      mtime: Date.now() - HOUR
    })
  const { app, page } = await launch(env)
  try {
    await waitBooted(page)
    const connection = page.locator('.ws-head', { hasText: REMOTE_WS_NAME }).locator('.ws-conn')
    await expect(connection).toHaveClass(/\bon\b/, THE_MACHINE_IS_SEEN_GONE_OR_BACK_WITHIN)
    const closedBefore = wsRows(page, REMOTE_WS_NAME).first()
    await expect(closedBefore).toHaveClass(/\bcold\b/, ITS_ROWS_COME_FROM_THE_MACHINE_WITHIN)
    const shown = await everyDialogAndToastFromNowOn(page)
    breakConnection(env)
    await pressNewSession(page, REMOTE_WS_NAME)
    const unreachable = page.locator('.toast-msg', { hasText: 'ssh exited with 255' })
    await expect(unreachable).toBeVisible(ASKED_WITHIN)
    await expect(unreachable).toHaveCount(0, THE_TOAST_LEAVES_WITHIN)
    await closedBefore.click()
    await expect(unreachable).toBeVisible(ASKED_WITHIN)
    expect((await shown()).join()).not.toContain(YES_DONT_ASK)

    healConnection(env)
    await expect(connection).toHaveClass(/\bon\b/, THE_MACHINE_IS_SEEN_GONE_OR_BACK_WITHIN)
    await pressNewSession(page, REMOTE_WS_NAME)
    await expect(skipAsksQuestion(page)).toBeVisible(ASKED_WITHIN)
    expect(readCalls(env)).toEqual([])
  } finally {
    await quitAndClose(app)
  }
})
