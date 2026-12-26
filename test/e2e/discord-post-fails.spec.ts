import type { ElectronApplication, Page } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { test, expect, launchApp, osOutlets, pendingAttention, quitAndClose } from './helpers/app'
import { installAgy, installCodex, seedSettings, trustInAgy, type E2EEnv } from './helpers/env'
import {
  centerTerm,
  newSessionInWith,
  openSessionTerminal,
  runIn,
  startSessionIn,
  terminalText,
  waitBooted,
  waitConductorStarted,
  waitForCalls,
  wsRows
} from './helpers/p1'
import {
  addRemoteWorkspace,
  killFakeRemote,
  launchWithRemote,
  OTHER_AGENTS_ON_THE_MACHINE,
  REMOTE_WS_NAME
} from './helpers/remote'
import { startFakeDiscord, type FakeDiscord, type PostFailure } from './helpers/fakeDiscord'
import { guestByUrl } from './helpers/browser'
import { startEchoServer } from './helpers/fixtureServer'
import { ATTENTION_REASON, type BackendId, type SessionInfo } from '../../src/shared/types'

test.setTimeout(150_000)

const OWNER = { id: '555', username: 'letian' }
const CHANNEL = '222'
const CONDUCTOR_STARTS_MS = 60_000
const A_TURN_OUTLASTING_THE_CASE_MS = 600_000
const MODEL_CALL_OUTLASTING_THE_CASE_MS = A_TURN_OUTLASTING_THE_CASE_MS
const SUDO_BOX = '.term-wrap .secret-modal'
const SECRET_BAR = '[role="alertdialog"][aria-label="Secret ask"]'

function seedBinding(env: E2EEnv, butler: BackendId = 'claude'): void {
  seedSettings(env, {
    hintsOff: true,
    assist: { backend: butler },
    discord: {
      userId: OWNER.id,
      userName: OWNER.username,
      channel: { guildId: '111', channelId: CHANNEL, name: 'koloft-all' }
    }
  })
}

async function sessionTab(page: Page, env: E2EEnv): Promise<string> {
  await startSessionIn(page, 'ws-a')
  const sessionId = (await waitForCalls(env, 1))[0].sessionId
  const all = await page.evaluate(() => window.api.sessions.list())
  return all.find((s) => s.sessionId === sessionId)!.tabId
}

function type(page: Page, tab: string, line: string): Promise<void> {
  return page.evaluate(([id, l]) => window.api.terminal.write(id, l + '\r'), [tab, line])
}

function askSudo(page: Page, tab: string): Promise<void> {
  return type(
    page,
    tab,
    `/sh "$(dirname "$(command -v koloft)")/koloft-askpass" 'Password:' && echo got-it`
  )
}

async function marksAsking(page: Page): Promise<string[]> {
  return (await pendingAttention(page)).filter((m) => m.kind === 'approval').map((m) => m.tabId)
}

async function approvalNotices(app: ElectronApplication): Promise<number> {
  return (await osOutlets(app)).notifications.filter((n) => /approval/.test(n.body)).length
}

async function markedAtTheMac(app: ElectronApplication, page: Page): Promise<void> {
  await expect.poll(async () => (await marksAsking(page)).length, { timeout: 30_000 }).toBe(1)
  await expect.poll(() => approvalNotices(app)).toBeGreaterThan(0)
}

async function postFailed(fake: FakeDiscord, how: PostFailure): Promise<void> {
  await expect
    .poll(() => fake.failedPosts.filter((p) => p.how === how).length, { timeout: 30_000 })
    .toBeGreaterThan(0)
}

async function answerTheSudoBox(page: Page, tab: string, typed: string): Promise<void> {
  await page.locator(`${SUDO_BOX} input`).fill(typed)
  await page.keyboard.press('Enter')
  await expect.poll(() => terminalText(page, tab)).toContain(`${typed}\ngot-it`)
  await expect.poll(() => marksAsking(page)).toEqual([])
}

test.describe('a session’s password ask that cannot reach the owner on Discord is marked at the Mac as if the owner were there', () => {
  test('with no Discord set up, an ask made while the owner is away raises the attention mark and a notification without posting an Inbox card, and the answer in the box clears them', async ({
    env
  }) => {
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const tab = await sessionTab(page, env)
      await askSudo(page, tab)
      await expect(page.locator(SUDO_BOX)).toBeVisible({ timeout: 30_000 })
      await markedAtTheMac(app, page)
      expect(await marksAsking(page)).toEqual([tab])
      expect((await page.evaluate(() => window.api.inbox.list())).cards).toEqual([])
      await expect(page.locator(SUDO_BOX)).toBeVisible()
      await answerTheSudoBox(page, tab, 'pw')
    } finally {
      await quitAndClose(app)
    }
  })

  for (const how of ['unreachable', 'forbidden', 'gone'] as const) {
    test(`a sudo card Discord does not take (${how}) raises the mark and a notification, and the answer in the box clears them`, async ({
      env
    }) => {
      seedBinding(env)
      const fake = await startFakeDiscord(env)
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await expect.poll(() => fake.identifies).toBe(1)
        await waitConductorStarted(env, CONDUCTOR_STARTS_MS)
        const tab = await sessionTab(page, env)
        fake.failPostsIn[CHANNEL] = how
        await askSudo(page, tab)
        await postFailed(fake, how)
        await markedAtTheMac(app, page)
        expect(await marksAsking(page)).toEqual([tab])
        await expect(page.locator(SUDO_BOX)).toBeVisible()
        await answerTheSudoBox(page, tab, 'pw-back')
      } finally {
        await quitAndClose(app)
        await fake.close()
      }
    })
  }

  test('a page-tap card whose picture and card Discord both refuse raises the mark, while the ask waits in the session’s Workbench', async ({
    env
  }) => {
    seedBinding(env)
    const fake = await startFakeDiscord(env)
    const server = await startEchoServer()
    const app = await launchApp(env)
    try {
      const url = server.page('/check', '<!doctype html><title>check</title><div id="box">x</div>')
      const page = await app.firstWindow()
      await waitBooted(page)
      await expect.poll(() => fake.identifies).toBe(1)
      await waitConductorStarted(env, CONDUCTOR_STARTS_MS)
      const tab = await sessionTab(page, env)
      await type(page, tab, `/koloft open ${url}`)
      const guest = await guestByUrl(app, '/check')
      await expect(guest.locator('#box')).toBeVisible()
      fake.failPostsIn[CHANNEL] = 'forbidden'
      await type(page, tab, '/koloft page tap "#box" -- "Tick the box."')
      await postFailed(fake, 'forbidden')
      await markedAtTheMac(app, page)
      await expect(page.locator(SECRET_BAR)).toBeVisible()
    } finally {
      await quitAndClose(app)
      await fake.close()
      await server.close()
    }
  })

  const OTHER_AGENTS_ON_THIS_MAC = [
    { label: 'Codex' as const, install: (env: E2EEnv) => installCodex(env) },
    {
      label: 'Antigravity' as const,
      install: (env: E2EEnv) => {
        installAgy(env)
        trustInAgy(env, env.workspaces.a)
      }
    }
  ]

  async function refusedSignInCardIsMarked(
    app: ElectronApplication,
    page: Page,
    fake: FakeDiscord
  ): Promise<void> {
    await openSessionTerminal(app, page)
    const shell = (await page.locator('.wb-panel .wb-term:visible').getAttribute('data-pty'))!
    fake.failPostsIn[CHANNEL] = 'forbidden'
    await type(page, shell, 'koloft secret url "https://auth.example.test/authorize?client=x"')
    await postFailed(fake, 'forbidden')
    await markedAtTheMac(app, page)
    await expect(page.locator(SECRET_BAR)).toBeVisible()
  }

  for (const agent of OTHER_AGENTS_ON_THIS_MAC) {
    test(`in a ${agent.label} session on this Mac, a sign-in card Discord refuses raises the mark`, async ({
      env
    }) => {
      seedBinding(env)
      agent.install(env)
      const fake = await startFakeDiscord(env)
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await expect.poll(() => fake.identifies).toBe(1)
        await waitConductorStarted(env, CONDUCTOR_STARTS_MS)
        if (agent.label === 'Antigravity') {
          await newSessionInWith(page, 'ws-a', agent.label)
          await runIn(page, centerTerm(page), 'first words')
          await expect(wsRows(page, 'ws-a')).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
        } else await startSessionIn(page, 'ws-a', { method: agent.label })
        await refusedSignInCardIsMarked(app, page, fake)
      } finally {
        await quitAndClose(app)
        await fake.close()
      }
    })
  }

  test.describe('on another machine', () => {
    test.afterEach(({ env }) => killFakeRemote(env))

    for (const agent of [{ label: 'Claude' as const }, ...OTHER_AGENTS_ON_THE_MACHINE]) {
      test(`in a ${agent.label} session on another machine, a sign-in card Discord refuses raises the mark`, async ({
        env
      }) => {
        test.setTimeout(240_000)
        const other = 'install' in agent ? agent : undefined
        seedBinding(env)
        other?.install(env)
        const fake = await startFakeDiscord(env)
        const { app, page } = await launchWithRemote(env)
        try {
          await expect.poll(() => fake.identifies).toBe(1)
          await waitConductorStarted(env, CONDUCTOR_STARTS_MS)
          await addRemoteWorkspace(page, env)
          if (other) {
            await newSessionInWith(page, REMOTE_WS_NAME, other.label)
            await other.bound?.(page)
          } else await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
          await refusedSignInCardIsMarked(app, page, fake)
        } finally {
          await quitAndClose(app)
          await fake.close()
        }
      })
    }
  })
})

async function butlerRow(page: Page): Promise<SessionInfo> {
  const all = await page.evaluate(() => window.api.sessions.list())
  return all.find((s) => s.overseer && s.alive)!
}

async function doneMarks(page: Page): Promise<string[]> {
  return (await pendingAttention(page)).filter((m) => m.kind === 'turn-done').map((m) => m.tabId)
}

async function doneNotices(app: ElectronApplication): Promise<number> {
  return (await osOutlets(app)).notifications.filter((n) =>
    n.body.startsWith(ATTENTION_REASON['turn-done'])
  ).length
}

async function butlerRepliesTo(fake: FakeDiscord, words: string): Promise<void> {
  fake.say(OWNER, words)
  await expect
    .poll(() => fake.posted.some((p) => p.channelId === CHANNEL && p.content.includes(words)), {
      timeout: CONDUCTOR_STARTS_MS
    })
    .toBe(true)
}

async function butlersTurnIsMarkedWithANotice(app: ElectronApplication, page: Page): Promise<void> {
  const { tabId } = await butlerRow(page)
  await expect.poll(() => doneMarks(page), { timeout: 30_000 }).toEqual([tabId])
  await expect.poll(() => doneNotices(app)).toBe(1)
}

for (const { butler, label, how } of [
  { butler: 'claude', label: 'Claude', how: 'forbidden' },
  { butler: 'codex', label: 'Codex', how: 'unreachable' }
] as const)
  test(`a reply of the ${label} butler’s that Discord does not take (${how}) leaves its finished turn marked at the Mac with a notification; the next turn clears that mark and, its reply taken, leaves none`, async ({
    env
  }) => {
    if (butler === 'codex') installCodex(env)
    seedBinding(env, butler)
    const fake = await startFakeDiscord(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await expect.poll(() => fake.identifies).toBe(1)
      await waitConductorStarted(env, CONDUCTOR_STARTS_MS)
      await butlerRepliesTo(fake, 'first words')
      fake.failPostsIn[CHANNEL] = how
      fake.say(OWNER, 'second words')
      await postFailed(fake, how)
      await butlersTurnIsMarkedWithANotice(app, page)

      delete fake.failPostsIn[CHANNEL]
      await butlerRepliesTo(fake, 'third words')
      await expect.poll(() => doneMarks(page)).toEqual([])
      await expect.poll(async () => (await butlerRow(page)).status).toBe('waiting')
      expect(await doneMarks(page)).toEqual([])
      expect(await doneNotices(app)).toBe(1)
    } finally {
      await quitAndClose(app)
      await fake.close()
    }
  })

const pressEsc = (page: Page, tab: string): Promise<void> =>
  page.evaluate((id) => window.api.terminal.write(id, '\x1b'), tab)

const SILENT_TURNS: {
  butler: BackendId
  label: string
  ending: string
  lines: (send: string, answer: string, env: E2EEnv) => string[]
  end: (page: Page, tab: string) => Promise<void>
}[] = [
  {
    butler: 'claude',
    label: 'Claude',
    ending: 'ends without a word',
    lines: (send) => ['/busy', `/koloft ${send}`],
    end: (page, tab) => type(page, tab, 'end the turn without a word')
  },
  {
    butler: 'codex',
    label: 'Codex',
    ending: 'is stopped with Esc before it says a word',
    lines: (send, answer) => [`/sh koloft ${send}; while [ -e "${answer}" ]; do sleep 0.2; done`],
    end: pressEsc
  },
  {
    butler: 'agy',
    label: 'Antigravity',
    ending: 'is stopped with Esc before it says a word, its end never reported',
    lines: (send, _answer, env) => [
      `/bash echo ${MODEL_CALL_OUTLASTING_THE_CASE_MS} > "${path.join(env.home, 'fake-agy-delay')}"; koloft ${send}`
    ],
    end: pressEsc
  }
]

for (const { butler, label, ending, lines, end } of SILENT_TURNS)
  test(`a digest the ${label} butler sends itself with koloft discord send that Discord refuses, in a turn that then ${ending}, leaves that turn marked at the Mac with a notification, and the command gives the butler the error`, async ({
    env
  }) => {
    if (butler === 'codex') installCodex(env)
    if (butler === 'agy') installAgy(env)
    seedBinding(env, butler)
    const fake = await startFakeDiscord(env)
    const app = await launchApp(env)
    const answer = path.join(env.home, 'send-answer.txt')
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await expect.poll(() => fake.identifies).toBe(1)
      if (butler !== 'agy') await waitConductorStarted(env, CONDUCTOR_STARTS_MS)
      await butlerRepliesTo(fake, 'first words')
      const { tabId } = await butlerRow(page)
      fs.writeFileSync(
        path.join(env.home, 'fake-claude-busy-ms'),
        String(A_TURN_OUTLASTING_THE_CASE_MS)
      )
      fake.failPostsIn[CHANNEL] = 'forbidden'
      const send = `discord send -- the morning digest > "${answer}" 2>&1`
      for (const line of lines(send, answer, env)) await type(page, tabId, line)
      await expect
        .poll(() => (fs.existsSync(answer) ? fs.readFileSync(answer, 'utf8') : ''), {
          timeout: 30_000
        })
        .toContain('Discord answered 403')
      await expect.poll(async () => (await butlerRow(page)).status).toBe('working')
      expect(await doneMarks(page)).toEqual([])

      await end(page, tabId)
      await butlersTurnIsMarkedWithANotice(app, page)
      expect(fake.failedPosts).toEqual([{ channelId: CHANNEL, how: 'forbidden' }])
    } finally {
      fs.rmSync(answer, { force: true })
      await quitAndClose(app)
      await fake.close()
    }
  })

test('a question card of the butler’s that Discord refuses still leaves its question marked at the Mac', async ({
  env
}) => {
  seedBinding(env)
  const fake = await startFakeDiscord(env)
  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    await expect.poll(() => fake.identifies).toBe(1)
    await waitConductorStarted(env, CONDUCTOR_STARTS_MS)
    fake.failPostsIn[CHANNEL] = 'forbidden'
    fake.say(OWNER, '/ask Which colour?|Red|Green')
    await postFailed(fake, 'forbidden')
    await expect.poll(async () => (await marksAsking(page)).length, { timeout: 30_000 }).toBe(1)
  } finally {
    await quitAndClose(app)
    await fake.close()
  }
})
