import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import type { ElectronApplication, Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { seedClaudeTrust, seedGitAccount, seedSettings, type E2EEnv } from './helpers/env'
import {
  butlerSessionOnDisk,
  discordOnDisk,
  gitInit,
  landsOnTheWorkspaceRow,
  layoutOnDisk,
  openMenu,
  pressNewSession,
  readAllCalls,
  readCalls,
  resumedId,
  runIn,
  centerTerm,
  seedJsonl,
  settingsOnDisk,
  startSessionIn,
  waitBooted,
  waitForCalls,
  workspaceNames,
  wsGroup
} from './helpers/p1'
import { cronDialog } from './helpers/cron'
import {
  answerFileDialog,
  artifactBody,
  browseRow,
  showBrowse,
  wbTabByTitle
} from './helpers/workbench'
import { answerCard, skipAsksQuestion, skipsAsks, YES_DONT_ASK } from './helpers/skipAsks'
import { startFakeDiscord, type FakeDiscord } from './helpers/fakeDiscord'
import { koloftOpensAgainWithNoTabToTakeBack } from './helpers/restartTabs'
import { installFakeRemote, killFakeRemote, remoteKey, seedRemoteWorkspace } from './helpers/remote'
import type { CronFile, CronJob } from '../../src/shared/types'

test.setTimeout(180_000)

const OWNER = { id: '555', username: 'letian' }
const CHANNEL = { guildId: '111', channelId: '222', name: 'koloft-all' }
const ASSIST_STARTS_AND_ANSWERS_MS = 60_000
const FOLDER_HASH_CHARS = 16
const OFFLINE_REPLY = 'Koloft was offline, this message was not delivered.'
const V038_CODEX_KEY = 'codex:local:019a0000-0000-7000-8000-000000000001'

// ADR-0029
function assistFolder(env: E2EEnv, scope: string): string {
  if (scope === 'global') return path.join(env.userData, 'conductors', 'global')
  const hash = crypto.createHash('sha256').update(scope).digest('hex').slice(0, FOLDER_HASH_CHARS)
  return path.join(env.userData, 'conductors', hash)
}

function seedV038(
  env: E2EEnv,
  binding: { scope: string; backend: 'claude' | 'codex'; lastSessionKey?: string },
  extra: Record<string, unknown> = {}
): void {
  const keys = binding.lastSessionKey ? [binding.lastSessionKey] : []
  seedSettings(env, {
    hintsOff: true,
    ...extra,
    discord: {
      userId: OWNER.id,
      userName: OWNER.username,
      bindings: [
        {
          id: 'b1',
          scope: binding.scope,
          backend: binding.backend,
          channel: CHANNEL,
          sessionIds: keys,
          ...(binding.lastSessionKey ? { lastSessionKey: binding.lastSessionKey } : {}),
          touched: []
        }
      ]
    }
  })
}

function seedV051(env: E2EEnv, last: string, lastMessageId: string): void {
  seedSettings(env, {
    hintsOff: true,
    assist: { on: true, backend: 'claude' },
    discord: {
      userId: OWNER.id,
      userName: OWNER.username,
      bindings: [
        {
          id: 'b1',
          scope: 'global',
          backend: 'claude',
          channel: CHANNEL,
          lastMessageId,
          touched: [last],
          threads: [{ threadId: '900', keys: [last], name: 'An old session · ws-a' }]
        }
      ]
    },
    assistSessions: [{ scope: 'global', sessionIds: [last], lastSessionKey: last }]
  })
}

function said(fake: FakeDiscord): string[] {
  return fake.posted.filter((p) => p.channelId === CHANNEL.channelId).map((p) => p.content)
}

async function answersOnDiscord(fake: FakeDiscord, words: string): Promise<void> {
  fake.say(OWNER, words)
  await expect
    .poll(() => said(fake).some((text) => text.includes(words)), {
      timeout: ASSIST_STARTS_AND_ANSWERS_MS
    })
    .toBe(true)
}

function peerLinesReceived(env: E2EEnv): string {
  const file = path.join(env.home, 'fake-claude-peer.jsonl')
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
}

function assistCalls(env: E2EEnv, scope: string) {
  return readAllCalls(env).filter((c) => c.cwd === assistFolder(env, scope))
}

async function upgradedApp(env: E2EEnv, fake: FakeDiscord) {
  const app = await launchApp(env)
  const page = await app.firstWindow()
  await waitBooted(page)
  await expect.poll(() => fake.identifies).toBeGreaterThan(0)
  return { app, page }
}

test.describe('Upgrade continuity: what v0.38.0 left on disk keeps working after the upgrade', () => {
  test('the global Assist on Claude, Assist never chosen, becomes the butler: it resumes the same conversation, answers in Discord, and does again after a restart; the settings it writes keep its channel', async ({
    env
  }) => {
    const last = crypto.randomUUID()
    seedV038(env, { scope: 'global', backend: 'claude', lastSessionKey: last })
    seedJsonl(env, assistFolder(env, 'global'), { id: last })
    const fake = await startFakeDiscord(env)
    try {
      const first = await upgradedApp(env, fake)
      await expect
        .poll(() => assistCalls(env, 'global').map(resumedId), {
          timeout: ASSIST_STARTS_AND_ANSWERS_MS
        })
        .toEqual([last])
      await answersOnDiscord(fake, 'hello after the upgrade')
      await expect.poll(() => butlerSessionOnDisk(env)?.lastSessionKey).toBe(last)
      expect(discordOnDisk(env).channel).toEqual(CHANNEL)
      await quitAndClose(first.app)

      const again = await upgradedApp(env, fake)
      await expect
        .poll(() => assistCalls(env, 'global').map(resumedId), {
          timeout: ASSIST_STARTS_AND_ANSWERS_MS
        })
        .toEqual([last, last])
      await answersOnDiscord(fake, 'hello after a restart')
      await quitAndClose(again.app)
    } finally {
      await fake.close()
    }
  })

  for (const where of ['workspace', 'remote workspace'] as const) {
    test(`an owner who bound only a ${where}’s channel finds the butler answering in that channel: a new conversation in the butler’s own folder, the workspace Assist’s own left behind`, async ({
      env
    }) => {
      if (where === 'remote workspace') {
        installFakeRemote(env)
        seedRemoteWorkspace(env)
      }
      const scope = where === 'workspace' ? env.workspaces.a : remoteKey(env)
      const last = crypto.randomUUID()
      seedV038(env, { scope, backend: 'claude', lastSessionKey: last })
      seedJsonl(env, assistFolder(env, scope), { id: last })
      const fake = await startFakeDiscord(env)
      try {
        const first = await upgradedApp(env, fake)
        await expect
          .poll(() => assistCalls(env, 'global').map(resumedId), {
            timeout: ASSIST_STARTS_AND_ANSWERS_MS
          })
          .toEqual([undefined])
        await answersOnDiscord(fake, 'hello after the upgrade')
        expect(assistCalls(env, scope)).toEqual([])
        await expect.poll(() => discordOnDisk(env)?.channel).toEqual(CHANNEL)
        expect(butlerSessionOnDisk(env)?.sessionIds ?? []).not.toContain(last)
        await quitAndClose(first.app)
      } finally {
        await fake.close()
        if (where === 'remote workspace') killFakeRemote(env)
      }
    })
  }

  test('an Assist that ran on Codex while new sessions default to Claude starts a new conversation on Claude and still answers in Discord', async ({
    env
  }) => {
    seedV038(env, { scope: 'global', backend: 'codex', lastSessionKey: V038_CODEX_KEY })
    const fake = await startFakeDiscord(env)
    try {
      const { app } = await upgradedApp(env, fake)
      await expect
        .poll(() => assistCalls(env, 'global').length, { timeout: ASSIST_STARTS_AND_ANSWERS_MS })
        .toBe(1)
      expect(resumedId(assistCalls(env, 'global')[0])).toBeUndefined()
      await answersOnDiscord(fake, 'hello from a Codex Assist')
      await expect.poll(() => butlerSessionOnDisk(env)?.lastSessionKey).not.toBe(V038_CODEX_KEY)
      await quitAndClose(app)
    } finally {
      await fake.close()
    }
  })

  test('when new sessions default to Codex but Codex is not on this Mac, the butler runs on Claude and answers in Discord', async ({
    env
  }) => {
    seedV038(
      env,
      { scope: 'global', backend: 'codex' },
      { sessionMethods: { defaultBackend: 'codex', enabled: { claude: true, codex: true } } }
    )
    const fake = await startFakeDiscord(env)
    try {
      const { app } = await upgradedApp(env, fake)
      await expect
        .poll(() => assistCalls(env, 'global').length, { timeout: ASSIST_STARTS_AND_ANSWERS_MS })
        .toBe(1)
      await answersOnDiscord(fake, 'hello with Codex missing')
      await quitAndClose(app)
    } finally {
      await fake.close()
    }
  })

  test('a session started before the upgrade still reaches the butler by its old names, Global-conductor and Global-Assist', async ({
    env
  }) => {
    seedV038(env, { scope: 'global', backend: 'claude' })
    const fake = await startFakeDiscord(env)
    try {
      const { app, page } = await upgradedApp(env, fake)
      await expect
        .poll(() => butlerSessionOnDisk(env)?.sessionIds.length ?? 0, {
          timeout: ASSIST_STARTS_AND_ANSWERS_MS
        })
        .toBeGreaterThan(0)
      await startSessionIn(page, 'ws-a')
      await runIn(page, centerTerm(page), '/koloft session send Global-conductor "report: done"')
      await expect
        .poll(() => peerLinesReceived(env), { timeout: ASSIST_STARTS_AND_ANSWERS_MS })
        .toContain('report: done')
      await runIn(page, centerTerm(page), '/koloft session send Global-Assist "report: again"')
      await expect
        .poll(() => peerLinesReceived(env), { timeout: ASSIST_STARTS_AND_ANSWERS_MS })
        .toContain('report: again')
      await quitAndClose(app)
    } finally {
      await fake.close()
    }
  })
})

test.describe('Upgrade continuity: what v0.51.0 left on disk keeps working after the upgrade', () => {
  test('the butler’s channel in discord.bindings and its conversation in assistSessions carry over: it resumes that conversation, answers in that channel, says "not delivered" only to owner messages after the last one it saw, and the settings it writes hold both in the new shape', async ({
    env
  }) => {
    const last = crypto.randomUUID()
    seedV051(env, last, '100')
    seedJsonl(env, assistFolder(env, 'global'), { id: last })
    const fake = await startFakeDiscord(env)
    fake.history[CHANNEL.channelId] = [
      { id: '99', content: 'already handled', author: OWNER },
      { id: '101', content: 'while you were away', author: OWNER }
    ]
    try {
      const { app } = await upgradedApp(env, fake)
      await expect
        .poll(() => assistCalls(env, 'global').map(resumedId), {
          timeout: ASSIST_STARTS_AND_ANSWERS_MS
        })
        .toEqual([last])
      await expect
        .poll(() => fake.posted.filter((p) => p.content === OFFLINE_REPLY).map((p) => p.replyTo))
        .toEqual(['101'])
      await answersOnDiscord(fake, 'hello after the upgrade')
      await expect.poll(() => discordOnDisk(env)?.channel).toEqual(CHANNEL)
      expect(discordOnDisk(env)).not.toHaveProperty('bindings')
      expect(butlerSessionOnDisk(env)?.lastSessionKey).toBe(last)
      expect(butlerSessionOnDisk(env)?.sessionIds).toContain(last)
      expect(settingsOnDisk(env)).not.toHaveProperty('assistSessions')
      await quitAndClose(app)
    } finally {
      await fake.close()
    }
  })
})

test.describe('settings from before Koloft kept the answer about skipping permission asks', () => {
  test('an owner whose sessions skip them, who never picked an Assist agent, is asked once, at the next session they start; after Yes it starts skipping them as before, and neither the next one nor one after Koloft opens again is asked about', async ({
    env
  }) => {
    seedSettings(env, {
      hintsOff: true,
      assist: undefined,
      skipPermissions: true,
      skipPermissionsAgreed: undefined
    })
    const skippedByTheLastOf = async (count: number): Promise<boolean> =>
      skipsAsks('claude', (await waitForCalls(env, count))[count - 1].argv)

    const updated = await launchApp(env)
    try {
      const page = await updated.firstWindow()
      await waitBooted(page)
      await pressNewSession(page, 'ws-a')
      await answerCard(skipAsksQuestion(page), YES_DONT_ASK).click()
      expect(await skippedByTheLastOf(1)).toBe(true)
      expect(settingsOnDisk(env).skipPermissionsAgreed).toBe(true)
      await startSessionIn(page, 'ws-b')
      expect(await skippedByTheLastOf(2)).toBe(true)
    } finally {
      await quitAndClose(updated)
    }

    koloftOpensAgainWithNoTabToTakeBack(env)
    const openedAgain = await launchApp(env)
    try {
      const page = await openedAgain.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')
      expect(await skippedByTheLastOf(3)).toBe(true)
    } finally {
      await quitAndClose(openedAgain)
    }
  })

  test('an owner who had turned skipping off is never asked: the session they start asks, as before', async ({
    env
  }) => {
    seedSettings(env, { hintsOff: true, skipPermissions: false, skipPermissionsAgreed: undefined })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')
      const [call] = await waitForCalls(env, 1)
      expect(skipsAsks('claude', call.argv)).toBe(false)
      await expect(skipAsksQuestion(page)).toHaveCount(0)
    } finally {
      await quitAndClose(app)
    }
  })
})

const HOUR_MS = 60 * 60_000
const DAY_MS = 24 * HOUR_MS
const FIRST_TICK_AND_A_COLD_START_MS = 60_000
const GITHUB_THAT_NEVER_ANSWERS = 'http://127.0.0.1:1'
const OLD_TASK = 'Nightly report'
const OLD_RULES = 'Written in the old home.'
const OLD_TODO = 'Buy milk before the move.'
const OLD_RUN_AT = Date.now() - 5 * DAY_MS
const RUNS_IN_A_LATER_TICK_THAN_A_LATE_TASK_ABOVE_IT = 'Runs late in ws-b'
const WHAT_THAT_ONE_RUNS = '/late-in-ws-b'

function anOldHomeBeside(env: E2EEnv): string {
  return path.join(path.dirname(env.home), `oldhome${crypto.randomBytes(6).toString('hex')}`)
}

function dailyTask(id: string, workspacePath: string, name: string, task: string): CronJob {
  const twoHoursAgo = new Date(Date.now() - 2 * HOUR_MS)
  return {
    id,
    workspacePath,
    name,
    task,
    schedule: { kind: 'daily', at: twoHoursAgo.toTimeString().slice(0, 5) },
    permission: 'same',
    enabled: true,
    createdAt: 1000,
    timesCheckedUntil: Date.now(),
    history: []
  }
}

function lateBy(days: number, job: CronJob): CronJob {
  return { ...job, timesCheckedUntil: Date.now() - days * DAY_MS }
}

function tasksOnDisk(env: E2EEnv): CronJob[] {
  const file = path.join(env.userData, 'cron.json')
  return (JSON.parse(fs.readFileSync(file, 'utf8')) as CronFile).jobs
}

function writeTasks(env: E2EEnv, jobs: CronJob[]): void {
  const doc: CronFile = { version: 1, jobs }
  fs.writeFileSync(path.join(env.userData, 'cron.json'), JSON.stringify(doc))
}

function lateTaskInWsB(env: E2EEnv): CronJob {
  return lateBy(
    1,
    dailyTask(
      'late-in-ws-b',
      env.workspaces.b,
      RUNS_IN_A_LATER_TICK_THAN_A_LATE_TASK_ABOVE_IT,
      WHAT_THAT_ONE_RUNS
    )
  )
}

function seedWhatTheOldHomeKept(env: E2EEnv, oldPath: string, rowsAfterIt: string[]): void {
  fs.writeFileSync(
    path.join(env.userData, 'layout.json'),
    JSON.stringify({
      ...layoutOnDisk(env),
      workspaces: [oldPath, ...rowsAfterIt].map((p) => ({ path: p })),
      workspacePanels: {
        [oldPath]: {
          open: true,
          tabs: [{ kind: 'file', title: 'README.md', path: path.join(oldPath, 'README.md') }]
        }
      }
    })
  )
  seedSettings(env, {
    hintsOff: true,
    sessionDefaults: {
      [oldPath]: {
        picks: { claude: { model: 'opus' } },
        instructions: [{ text: OLD_RULES, at: 1, by: 'owner' }]
      }
    },
    todoNotes: { [oldPath]: OLD_TODO }
  })
  writeTasks(env, [
    {
      ...lateBy(3, dailyTask('old-task', oldPath, OLD_TASK, '/nightly-report')),
      history: [{ dueAt: OLD_RUN_AT, state: 'finished' }]
    }
  ])
}

async function openedApp(env: E2EEnv): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await launchApp(env)
  const page = await app.firstWindow()
  await waitBooted(page)
  return { app, page }
}

async function addsWsAFromTheSidebar(page: Page, env: E2EEnv): Promise<void> {
  answerFileDialog(env, env.workspaces.a)
  await page.locator('.tb-ico[aria-label="Add workspace"]').click()
  await page.locator('.menu .mi', { hasText: 'Local folder' }).click()
}

const missingRows = (page: Page) => page.locator('.ws-head.missing')
const pathsOnDisk = (env: E2EEnv) => layoutOnDisk(env).workspaces?.map((w) => w.path)

async function oneRowAtTheOldPlace(page: Page, env: E2EEnv): Promise<void> {
  await expect(missingRows(page)).toHaveCount(0, { timeout: 20_000 })
  await expect.poll(() => workspaceNames(page)).toEqual(['ws-a', 'ws-b'])
  expect(pathsOnDisk(env)).toEqual([env.workspaces.a, env.workspaces.b])
}

async function wsAListsTasks(page: Page, names: string[]): Promise<void> {
  await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
  await page.locator('.menu .mi', { hasText: 'Scheduled jobs' }).click()
  await expect
    .poll(async () => (await cronDialog(page).locator('.job-name').allTextContents()).sort())
    .toEqual([...names].sort())
  await page.keyboard.press('Escape')
  await expect(cronDialog(page)).toHaveCount(0)
}

async function wsAHasInstructions(page: Page, text: string): Promise<void> {
  await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
  await page.locator('.menu .mi', { hasText: 'Session defaults…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Session defaults' })
  await expect(dialog.getByRole('textbox', { name: 'Instructions' })).toHaveValue(text, {
    timeout: 30_000
  })
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
}

async function theOldReadmeTabShowsTheFileInWsA(page: Page): Promise<void> {
  await wbTabByTitle(page, 'README.md').click()
  await expect(artifactBody(page)).toContainText('koloft-e2e-alpha marker')
}

async function onlyTheLateTaskInWsBRuns(env: E2EEnv): Promise<void> {
  await waitForCalls(env, 1, FIRST_TICK_AND_A_COLD_START_MS)
  expect(readCalls(env).map((c) => c.firstPrompt)).toEqual([WHAT_THAT_ONE_RUNS])
}

test.describe('Upgrade continuity: the home folder has a new name, or Koloft’s data came to a new Mac', () => {
  test('adding a project again at its new path moves its old row there, in its old place, with its scheduled task, Workbench tab, Files bookmark and open folder, session defaults, to-do note and git account pick; all of it is there after a restart, and the task does not run for the times it missed', async ({
    env
  }) => {
    const wsA = env.workspaces.a
    const oldPath = path.join(anOldHomeBeside(env), 'ws-a')
    gitInit(wsA)
    seedClaudeTrust(env, [wsA, env.workspaces.b])
    seedWhatTheOldHomeKept(env, oldPath, [env.workspaces.b])
    env.launchEnv.KOLOFT_GITHUB_API_URL = GITHUB_THAT_NEVER_ANSWERS
    seedGitAccount(env, 'bob', 'gho_e2e_bob')
    seedSettings(env, {
      gitPicks: [{ repo: path.join(oldPath, '.git'), account: 'github.com/bob' }]
    })

    const first = await openedApp(env)
    try {
      const { page } = first
      await expect(missingRows(page)).toHaveText(/ws-a/)
      await page.evaluate((root) => {
        localStorage.setItem(`koloft.ft.bookmarks:${root}`, JSON.stringify([`${root}/README.md`]))
        localStorage.setItem(`koloft.ft.expanded:${root}`, JSON.stringify([root, `${root}/src`]))
      }, oldPath)

      await addsWsAFromTheSidebar(page, env)

      await oneRowAtTheOldPlace(page, env)
      await landsOnTheWorkspaceRow(page, 'ws-a')
      await expect(wsGroup(page, 'ws-a').locator('.ws-next-name')).toHaveText(OLD_TASK)
      await wsAListsTasks(page, [OLD_TASK])
      await wsAHasInstructions(page, OLD_RULES)
      await theOldReadmeTabShowsTheFileInWsA(page)
    } finally {
      await quitAndClose(first.app)
    }

    const [movedTask, ...otherTasks] = tasksOnDisk(env)
    expect(otherTasks).toEqual([])
    expect(movedTask).toMatchObject({ id: 'old-task', workspacePath: wsA, enabled: true })
    expect(movedTask.history).toContainEqual({ dueAt: OLD_RUN_AT, state: 'finished' })
    expect(settingsOnDisk(env)).toMatchObject({
      sessionDefaults: { [wsA]: { picks: { claude: { model: 'opus' } } } },
      todoNotes: { [wsA]: OLD_TODO },
      gitPicks: [{ repo: path.join(wsA, '.git'), account: 'github.com/bob' }]
    })

    writeTasks(env, [movedTask, lateTaskInWsB(env)])
    const again = await openedApp(env)
    try {
      const { page } = again
      await oneRowAtTheOldPlace(page, env)
      await wsAListsTasks(page, [OLD_TASK])
      await page.locator('.ws-head', { hasText: 'ws-a' }).locator('.ws-name').click()
      await theOldReadmeTabShowsTheFileInWsA(page)
      await showBrowse(page, true)
      await expect(browseRow(page, path.join(wsA, 'README.md'), 'bookmarks')).toBeVisible()
      await expect(browseRow(page, path.join(wsA, 'src', 'app.ts'))).toBeVisible()
      await onlyTheLateTaskInWsBRuns(env)
    } finally {
      await quitAndClose(again.app)
    }
  })

  test('with the old row and the new one both in the sidebar when Koloft starts, they become one row with the tasks of both; the instructions written at the new path stay, and the old task does not run for the times it missed', async ({
    env
  }) => {
    const wsA = env.workspaces.a
    const oldPath = path.join(anOldHomeBeside(env), 'ws-a')
    const newTask = 'Morning mail'
    const newRules = 'Written in the new home.'
    seedClaudeTrust(env, [wsA, env.workspaces.b])
    seedWhatTheOldHomeKept(env, oldPath, [env.workspaces.b, wsA])
    seedSettings(env, {
      sessionDefaults: {
        ...(settingsOnDisk(env).sessionDefaults as object),
        [wsA]: { picks: {}, instructions: [{ text: newRules, at: 2, by: 'owner' }] }
      }
    })
    writeTasks(env, [
      ...tasksOnDisk(env),
      dailyTask('new-task', wsA, newTask, '/morning-mail'),
      lateTaskInWsB(env)
    ])

    const { app, page } = await openedApp(env)
    try {
      await oneRowAtTheOldPlace(page, env)
      await wsAListsTasks(page, [OLD_TASK, newTask])
      await wsAHasInstructions(page, newRules)
      await page.locator('.ws-head', { hasText: 'ws-a' }).locator('.ws-name').click()
      await theOldReadmeTabShowsTheFileInWsA(page)
      await onlyTheLateTaskInWsBRuns(env)
    } finally {
      await quitAndClose(app)
    }
    expect(
      tasksOnDisk(env)
        .filter((j) => j.workspacePath === wsA)
        .map((j) => j.id)
        .sort()
    ).toEqual(['new-task', 'old-task'])
  })

  test('while the old home is a link to a disk that is not plugged in, adding the project at its new path makes a second row, and the old one keeps its task, tab, defaults and to-do note, after a restart too', async ({
    env
  }) => {
    const wsA = env.workspaces.a
    const oldHome = anOldHomeBeside(env)
    const oldPath = path.join(oldHome, 'ws-a')
    fs.symlinkSync(path.join('/Volumes', path.basename(oldHome)), oldHome)
    try {
      seedWhatTheOldHomeKept(env, oldPath, [env.workspaces.b])
      const { sessionDefaults, todoNotes } = settingsOnDisk(env)
      const { workspacePanels } = layoutOnDisk(env)

      const first = await openedApp(env)
      try {
        await addsWsAFromTheSidebar(first.page, env)
        await expect
          .poll(() => workspaceNames(first.page), { timeout: 20_000 })
          .toEqual(['ws-a', 'ws-b', 'ws-a'])
      } finally {
        await quitAndClose(first.app)
      }

      const again = await openedApp(env)
      try {
        await expect
          .poll(() => workspaceNames(again.page), { timeout: 20_000 })
          .toEqual(['ws-a', 'ws-b', 'ws-a'])
        await expect(again.page.locator('.ws-head').first()).toHaveClass(/\bmissing\b/)
        await expect(missingRows(again.page)).toHaveCount(1)
      } finally {
        await quitAndClose(again.app)
      }

      expect(pathsOnDisk(env)).toEqual([oldPath, env.workspaces.b, wsA])
      expect(tasksOnDisk(env).map((j) => [j.id, j.workspacePath])).toEqual([['old-task', oldPath]])
      expect(settingsOnDisk(env)).toMatchObject({ sessionDefaults, todoNotes })
      expect(layoutOnDisk(env)).toMatchObject({ workspacePanels })
    } finally {
      fs.unlinkSync(oldHome)
    }
  })
})
