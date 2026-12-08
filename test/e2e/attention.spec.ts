import fs from 'fs'
import path from 'path'
import type { ElectronApplication, Page } from '@playwright/test'
import { BACKEND_LABEL, SESSION_BACKENDS } from '../../src/shared/sessionBackend'
import { ATTENTION_REASON, type BackendId } from '../../src/shared/types'
import { test, expect, launchApp, osOutlets, pendingAttention, quitAndClose } from './helpers/app'
import { installAgy, installCodex, seedSettings, trustInAgy, type E2EEnv } from './helpers/env'
import { codexRows, startCodex } from './helpers/codex'
import {
  REMOTE_WS_NAME,
  addRemoteWorkspace,
  agyReady,
  killFakeRemote,
  launchWithRemote,
  machineHome
} from './helpers/remote'
import { installOnTheMachine, koloftInSession, startRemoteTab } from './helpers/remoteTab'
import {
  agyConversationOnceFirstTurnEnded,
  centerTerm,
  newSessionInWith,
  sessionInRow,
  waitStartupTurnOver,
  FAKE_SESSION_TITLE,
  killSession,
  runIn,
  sendShortcut,
  startSessionIn,
  waitBooted,
  waitForCalls,
  wsGroup,
  picksFor,
  wsRows
} from './helpers/p1'

const PAST_TWO_LIVENESS_SWEEPS_MS = 6_000
const COMPACTION_SETTLE_MS = 3_000

async function lookAtTheWindow(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.isFocused = () => true
    win.emit('focus')
  })
}

const markOn = async (page: Page, tabId: string) =>
  (await pendingAttention(page)).find((e) => e.tabId === tabId)

const activeTab = async (page: Page): Promise<string> =>
  (await page.locator('.ws .ws-tab.active').getAttribute('data-tab-id'))!

const sessionAsMainSeesIt = async (page: Page, tabId: string) =>
  (await page.evaluate(() => window.api.sessions.list())).find((s) => s.tabId === tabId)

async function messageSocketOf(page: Page, home: string, tabId: string): Promise<string> {
  const registry = path.join(home, '.claude', 'sessions')
  let socket: string | undefined
  await expect
    .poll(
      async () => {
        const s = await sessionAsMainSeesIt(page, tabId)
        const id = s?.nativeSessionId ?? s?.sessionId
        socket = (fs.existsSync(registry) ? fs.readdirSync(registry) : [])
          .filter((f) => f.endsWith('.json'))
          .map((f) => JSON.parse(fs.readFileSync(path.join(registry, f), 'utf8')))
          .find((e) => id && e.sessionId === id)?.messagingSocketPath
        return socket
      },
      { timeout: 60_000 }
    )
    .toBeTruthy()
  return socket!
}

const RECEIVERS = ['busy', 'idle'] as const

async function sendingIsOnlyNews(
  app: ElectronApplication,
  page: Page,
  home: string,
  sender: string,
  receiver: string,
  receiverWas: (typeof RECEIVERS)[number]
): Promise<void> {
  const type = (tab: string, line: string): Promise<void> =>
    page.evaluate(([id, l]) => window.api.terminal.write(id, l + '\r'), [tab, line])
  const receiverSocket = await messageSocketOf(page, home, receiver)
  await expect.poll(() => markOn(page, receiver), { timeout: 60_000 }).toBeTruthy()
  await expect.poll(() => markOn(page, sender), { timeout: 60_000 }).toBeTruthy()
  const before = (await markOn(page, sender))!.at
  if (receiverWas === 'busy') {
    await type(receiver, '/hold')
    await expect(page.locator(`.ws .ws-tab[data-tab-id="${receiver}"]`)).toHaveClass(
      /\bst-working\b/,
      { timeout: 30_000 }
    )
  } else fs.writeFileSync(path.join(home, 'fake-claude-peer-turn-held'), '')
  const notices = (await osOutlets(app)).notifications.length
  await type(sender, `/send-message uds:${receiverSocket} Run the tests`)
  await expect
    .poll(async () => (await markOn(page, sender))?.at ?? before, { timeout: 30_000 })
    .toBeGreaterThan(before)
  expect((await markOn(page, sender))?.fyi).toBe(true)
  expect(
    (await osOutlets(app)).notifications.slice(notices).map((n) => n.body.split(' · ')[0])
  ).not.toContain(ATTENTION_REASON['turn-done'])
  await expect(page.locator(`.ws .ws-tab[data-tab-id="${receiver}"]`)).toHaveClass(/\bst-working\b/)
}

interface TabKind {
  kind: string
  backend: BackendId
  remote: boolean
  install: (env: E2EEnv) => void
  start: (page: Page, env: E2EEnv) => Promise<string>
}

const activeTabOnceBound = async (page: Page): Promise<string> => {
  const row = page.locator('.ws .ws-tab.active')
  await expect.poll(() => sessionInRow(page, row), { timeout: 60_000 }).toBeTruthy()
  await expect(row).toHaveClass(/\bst-(waiting|idle)\b/, { timeout: 60_000 })
  return (await row.getAttribute('data-tab-id'))!
}

const EVERY_TAB_KIND: TabKind[] = [
  {
    kind: 'local Claude',
    backend: 'claude',
    remote: false,
    install: () => {},
    start: async (page) => {
      await startSessionIn(page, 'ws-a')
      await waitStartupTurnOver(page, 'ws-a')
      return activeTabOnceBound(page)
    }
  },
  {
    kind: 'local Codex',
    backend: 'codex',
    remote: false,
    install: (env) => installCodex(env),
    start: async (page) => {
      await newSessionInWith(page, 'ws-a', 'Codex')
      await expect(wsRows(page, 'ws-a').first()).toHaveClass(/\bactive\b/, { timeout: 30_000 })
      return activeTabOnceBound(page)
    }
  },
  {
    kind: 'local Antigravity',
    backend: 'agy',
    remote: false,
    install: (env) => {
      installAgy(env)
      trustInAgy(env, env.workspaces.a)
    },
    start: async (page) => {
      await newSessionInWith(page, 'ws-a', 'Antigravity')
      await agyReady(page)
      await runIn(page, centerTerm(page), 'keep me running')
      return (await agyConversationOnceFirstTurnEnded(page)).tabId
    }
  },
  ...SESSION_BACKENDS.map((backend) => ({
    kind: `remote ${BACKEND_LABEL[backend]}`,
    backend,
    remote: true,
    install: (env: E2EEnv) => installOnTheMachine(env, backend),
    start: (page: Page, env: E2EEnv) => startRemoteTab(page, env, backend)
  }))
]

async function launchFor(
  kind: TabKind,
  env: E2EEnv
): Promise<{ app: ElectronApplication; page: Page }> {
  if (kind.remote) return launchWithRemote(env)
  const app = await launchApp(env)
  return { app, page: await app.firstWindow() }
}

test.describe('attention markers come from real session-status transitions (shim → hooks → tracker → attention set)', () => {
  test.afterEach(({ env }) => killFakeRemote(env))

  test('a finished turn pends attention and a red dot on its row, visiting the tab keeps both, and only the session working again clears them', async ({
    page
  }) => {
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')

    await expect(page.locator('.ws .ws-tab.st-waiting')).toBeVisible({ timeout: 25_000 })

    await expect
      .poll(() => pendingAttention(page), { timeout: 10_000 })
      .toMatchObject([{ kind: 'turn-done', title: expect.stringContaining('project notes') }])
    await expect(page.locator('.ws .ws-tab.st-waiting .ws-tab-unread')).toHaveCount(1)

    const head = page.locator('.ws-head', { hasText: 'ws-a' })
    await head.locator('.fico').click()
    await expect(head.locator('.ws-unread-count')).toHaveText('1')
    await head.locator('.fico').click()
    await expect(head.locator('.ws-unread-count')).toHaveCount(0)

    await expect(page.locator('.needs')).toHaveCount(0)
    await expect(page.locator('.sb-rollup')).toHaveCount(0)
    await expect(page.locator('.toast')).toHaveCount(0)

    await page.locator('.ws .ws-tab').first().click()
    await expect(page.locator('.ws .ws-tab.active')).toHaveCount(1)
    expect(await pendingAttention(page)).toHaveLength(1)
    await expect(page.locator('.ws .ws-tab-unread')).toHaveCount(1)

    await runIn(page, centerTerm(page), '/busy')
    await expect.poll(() => pendingAttention(page), { timeout: 15_000 }).toHaveLength(0)
    await expect(page.locator('.ws .ws-tab-unread')).toHaveCount(0)
  })

  for (const kind of EVERY_TAB_KIND) {
    for (const way of ['the window coming to the front', 'a switch to the tab'] as const) {
      test(`a ${kind.kind} session’s OS notification leaves Notification Center once its tab is on screen in a focused window — its tab by ${way}, a local Claude tab by the other way — while both red dots stay`, async ({
        env
      }) => {
        test.setTimeout(240_000)
        kind.install(env)
        seedSettings(env, { hintsOff: true })
        const { app, page } = await launchFor(kind, env)
        try {
          await waitBooted(page)
          const listed = async () =>
            (await osOutlets(app)).inNotificationCenter
              .map((n) => n.body)
              .filter((body) => body.startsWith(ATTENTION_REASON['turn-done']))
              .sort()
          const turnDoneIn = (folder: string) => `${ATTENTION_REASON['turn-done']} · ${folder}`
          const itsNotice = turnDoneIn(kind.remote ? REMOTE_WS_NAME : 'ws-a')
          const wsBNotice = turnDoneIn('ws-b')
          const startItsTab = async (): Promise<string> => {
            const tab = await kind.start(page, env)
            await expect.poll(listed, { timeout: 60_000 }).toContain(itsNotice)
            return tab
          }
          const startClaudeInWsB = async (): Promise<string> => {
            await startSessionIn(
              page,
              'ws-b',
              kind.backend === 'claude' ? {} : { method: 'Claude' }
            )
            await expect.poll(listed, { timeout: 60_000 }).toContain(wsBNotice)
            return (await wsRows(page, 'ws-b').getAttribute('data-tab-id'))!
          }
          const byFocus = way === 'the window coming to the front'
          let tab: string, wsBTab: string
          if (byFocus) {
            wsBTab = await startClaudeInWsB()
            tab = await startItsTab()
          } else {
            tab = await startItsTab()
            wsBTab = await startClaudeInWsB()
          }
          expect(await listed()).toEqual([itsNotice, wsBNotice].sort())
          const rowOf = (id: string) => page.locator(`.ws .ws-tab[data-tab-id="${id}"]`)
          const [onScreen, behind] = byFocus ? [tab, wsBTab] : [wsBTab, tab]
          await expect(rowOf(onScreen)).toHaveClass(/\bactive\b/)

          await lookAtTheWindow(app)
          await expect.poll(listed).toEqual([byFocus ? wsBNotice : itsNotice])

          await rowOf(behind).click()
          await expect.poll(listed).toEqual([])
          for (const id of [tab, wsBTab]) {
            expect(await markOn(page, id)).toBeTruthy()
            await expect(rowOf(id).locator('.ws-tab-unread')).toHaveCount(1)
          }
          expect(await pendingAttention(page)).toHaveLength(2)
          await expect(page.locator('.ws .ws-tab-unread')).toHaveCount(2)
        } finally {
          await quitAndClose(app)
        }
      })
    }
  }

  test('the bell counts the waiting sessions and walks them longest wait first, round and round, unfolding the workspace it lands in; ⌘J does the same, and only an answer takes one off', async ({
    app,
    page
  }) => {
    await waitBooted(page)
    const bell = page.locator('.aux-ico.waiting-bell')
    await expect(bell).toHaveCount(0)
    await startSessionIn(page, 'ws-a')
    await expect.poll(() => pendingAttention(page), { timeout: 25_000 }).toHaveLength(1)
    await startSessionIn(page, 'ws-b')
    await expect.poll(() => pendingAttention(page), { timeout: 25_000 }).toHaveLength(2)
    await expect(bell.locator('.ws-unread-count')).toHaveText('2')

    const activeIn = (ws: string) => wsGroup(page, ws).locator('.ws-tab.active')
    await expect(activeIn('ws-b')).toHaveCount(1)
    const [older] = (await pendingAttention(page)).sort((x, y) => x.at - y.at)
    const aTab = await wsGroup(page, 'ws-a').locator('.ws-tab').getAttribute('data-tab-id')
    expect(older.tabId).toBe(aTab)

    await bell.click()
    await expect(activeIn('ws-a')).toHaveCount(1)
    expect(await pendingAttention(page)).toHaveLength(2)

    await wsGroup(page, 'ws-b').locator('.ws-head .fico').click()
    await expect(wsGroup(page, 'ws-b').locator('.ws-tab')).toHaveCount(0)
    await bell.click()
    await expect(activeIn('ws-b')).toHaveCount(1)

    await sendShortcut(app, 'shortcut:next-waiting-session')
    await expect(activeIn('ws-a')).toHaveCount(1)

    await page.evaluate((id) => window.api.terminal.write(id, '/busy\r'), aTab!)
    await expect(bell.locator('.ws-unread-count')).toHaveText('1', { timeout: 15_000 })
  })

  test('a bell press while the sidebar is hidden is shown once the sidebar comes back: its list scrolls to the row the bell went to; a plain hide and show leaves a folded workspace folded', async ({
    app,
    page
  }) => {
    await waitBooted(page)
    await startSessionIn(page, 'ws-b')
    await expect.poll(() => pendingAttention(page), { timeout: 25_000 }).toHaveLength(1)
    await startSessionIn(page, 'ws-a')
    await expect.poll(() => pendingAttention(page), { timeout: 25_000 }).toHaveLength(2)
    await page.addStyleTag({ content: '.ws-list { max-height: 140px !important; }' })
    const list = page.locator('.ws-list')
    await list.evaluate((el) => (el.scrollTop = 0))
    const bRow = wsGroup(page, 'ws-b').locator('.ws-tab')
    const inView = async (): Promise<boolean> => {
      const [row, box] = [await bRow.boundingBox(), await list.boundingBox()]
      return !!row && !!box && row.y >= box.y - 1 && row.y + row.height <= box.y + box.height + 1
    }
    expect(await inView()).toBe(false)

    await sendShortcut(app, 'shortcut:toggle-sidebar')
    await expect(page.locator('.app.sb-off')).toHaveCount(1)
    await page.locator('.aux-ico.waiting-bell').click()
    await expect(bRow).toHaveClass(/\bactive\b/)
    await sendShortcut(app, 'shortcut:toggle-sidebar')
    await expect(page.locator('.app.sb-off')).toHaveCount(0)
    await expect.poll(inView).toBe(true)

    await wsGroup(page, 'ws-b').locator('.ws-head .fico').click()
    await expect(bRow).toHaveCount(0)
    await sendShortcut(app, 'shortcut:toggle-sidebar')
    await expect(page.locator('.app.sb-off')).toHaveCount(1)
    await sendShortcut(app, 'shortcut:toggle-sidebar')
    await expect(page.locator('.app.sb-off')).toHaveCount(0)
    await expect(wsGroup(page, 'ws-b').locator('.ws-head')).toBeVisible()
    await expect(bRow).toHaveCount(0)
  })

  for (const parent of EVERY_TAB_KIND) {
    test(`a ${parent.kind} turn that ends while a session it started still works is only news, told by code alone: looking at it clears the dot; the first turn of the session it started is only news too, as it is the starter’s to ask about, and a turn the owner types into that session is not`, async ({
      env
    }) => {
      test.setTimeout(240_000)
      parent.install(env)
      seedSettings(env, { hintsOff: true })
      const { app, page } = await launchFor(parent, env)
      try {
        await waitBooted(page)
        const parentTab = await parent.start(page, env)
        const parentAt = page.locator(`.ws .ws-tab[data-tab-id="${parentTab}"]`)
        const markAt = async (tab: string): Promise<number> => (await markOn(page, tab))?.at ?? 0
        const beforeTheHelper = await markAt(parentTab)

        expect(
          await koloftInSession(
            page,
            parentTab,
            `session new ${picksFor('claude')} --backend claude -- help me`
          )
        ).toBe('0')
        const helper = page.locator(
          `.ws .ws-tab[data-tab-id="${parentTab}"] + .ws-subtabs > .ws-tab`
        )
        await expect(helper).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
        const helperTab = (await helper.getAttribute('data-tab-id'))!
        const typeToHelper = (line: string): Promise<void> =>
          page.evaluate(([id, l]) => window.api.terminal.write(id, l + '\r'), [helperTab, line])

        const hasEndedATurn = async (tab: string): Promise<boolean> => (await markAt(tab)) > 0
        await expect.poll(() => hasEndedATurn(helperTab), { timeout: 60_000 }).toBe(true)
        await expect
          .poll(() => markAt(parentTab), { timeout: 60_000 })
          .toBeGreaterThan(beforeTheHelper)
        await expect(helper).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
        expect((await markOn(page, helperTab))?.fyi).toBe(true)
        const firstTurnEndedAt = await markAt(helperTab)
        await typeToHelper(parent.remote ? '/busy' : '/answer what the owner typed here')
        await expect
          .poll(() => markAt(helperTab), { timeout: 90_000 })
          .toBeGreaterThan(firstTurnEndedAt)
        expect((await markOn(page, helperTab))?.fyi).toBeUndefined()
        const starter = (await sessionAsMainSeesIt(page, parentTab))!
        const beforeTheReport = await markAt(parentTab)
        await typeToHelper(
          `/koloft session send ${starter.nativeSessionId ?? starter.sessionId} the report it owes`
        )
        await expect
          .poll(() => markAt(parentTab), { timeout: 60_000 })
          .toBeGreaterThan(beforeTheReport)
        await typeToHelper('/hold')
        await expect
          .poll(async () => (await sessionAsMainSeesIt(page, helperTab))?.status, {
            timeout: 30_000
          })
          .toBe('working')

        const before = await markAt(parentTab)
        await expect(parentAt).toHaveClass(/\bactive\b/)
        await runIn(page, centerTerm(page), 'reporting back')
        await expect.poll(() => markAt(parentTab), { timeout: 60_000 }).toBeGreaterThan(before)
        expect((await markOn(page, parentTab))?.fyi).toBe(true)
        await expect(parentAt.locator('.ws-tab-unread')).toHaveAttribute(
          'title',
          'turn done — just letting you know'
        )
        await expect(helper).toHaveClass(/\bst-working\b/)
        await lookAtTheWindow(app)
        await expect.poll(() => markOn(page, parentTab)).toBeUndefined()
        await expect(parentAt.locator('.ws-tab-unread')).toHaveCount(0)
      } finally {
        await quitAndClose(app)
      }
    })
  }

  for (const receiverWas of RECEIVERS) {
    // CC§13
    test(`a turn that ends after sending another Claude session a message with SendMessage, which that ${receiverWas} session works on, is only news from the start, told by code alone`, async ({
      env
    }) => {
      test.setTimeout(120_000)
      seedSettings(env, { hintsOff: true })
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await startSessionIn(page, 'ws-a')
        const sender = await activeTab(page)
        await startSessionIn(page, 'ws-b')
        const receiver = await activeTab(page)
        await sendingIsOnlyNews(app, page, env.home, sender, receiver, receiverWas)
      } finally {
        await quitAndClose(app)
      }
    })

    // CC§13
    test(`on a remote machine too, a turn that ends after sending another Claude session there a message with SendMessage, which that ${receiverWas} session works on, is only news from the start`, async ({
      env
    }) => {
      test.setTimeout(240_000)
      seedSettings(env, { hintsOff: true })
      const { app, page } = await launchWithRemote(env)
      try {
        await addRemoteWorkspace(page, env)
        await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
        const sender = await activeTab(page)
        await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
        const receiver = await activeTab(page)
        await sendingIsOnlyNews(app, page, machineHome(env), sender, receiver, receiverWas)
      } finally {
        await quitAndClose(app)
        killFakeRemote(env)
      }
    })
  }

  test('with Assist on, a finished turn the Assist reads as a report is only news: looking at it clears the dot', async ({
    env
  }) => {
    seedSettings(env, { hintsOff: true, assist: { backend: 'claude' } })
    fs.writeFileSync(path.join(env.home, 'fake-claude-assist-reply'), 'NEWS')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')
      await runIn(page, centerTerm(page), '/answer the build is green')
      await expect
        .poll(async () => (await pendingAttention(page)).map((m) => m.fyi), { timeout: 30_000 })
        .toEqual([true])
      await expect(page.locator('.ws .ws-tab-unread')).toHaveAttribute(
        'title',
        'turn done — just letting you know'
      )
      await lookAtTheWindow(app)
      await expect.poll(() => pendingAttention(page)).toEqual([])
    } finally {
      await quitAndClose(app)
    }
  })

  test('Claude compacting a finished session on its own leaves its dot exactly as it was and sends no new notice', async ({
    app,
    page
  }) => {
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    await expect.poll(() => pendingAttention(page), { timeout: 25_000 }).toHaveLength(1)
    const before = await pendingAttention(page)
    const noticesBefore = (await osOutlets(app)).notifications.length

    await runIn(page, centerTerm(page), '/compact-while-idle')
    await expect(centerTerm(page)).toContainText('compacted while idle')
    const settled = Date.now() + COMPACTION_SETTLE_MS
    while (Date.now() < settled) {
      expect(await pendingAttention(page)).toEqual(before)
      await page.waitForTimeout(50)
    }
    expect((await osOutlets(app)).notifications).toHaveLength(noticesBefore)
  })

  test('a graceful /exit clears its pending mark and never raises exited, not even after two liveness sweeps', async ({
    page
  }) => {
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    await expect.poll(() => pendingAttention(page), { timeout: 25_000 }).toHaveLength(1)
    const tab = (await page.locator('.ws .ws-tab.active').getAttribute('data-tab-id'))!

    // CC§1
    await runIn(page, centerTerm(page), '/exit')
    await expect.poll(() => markOn(page, tab), { timeout: 15_000 }).toBeUndefined()
    await page.waitForTimeout(PAST_TWO_LIVENESS_SWEEPS_MS)
    expect(await markOn(page, tab)).toBeUndefined()
  })

  test('T-LIFE-04: a hard-killed claude turns its row cold in place, keeping its title', async ({
    page,
    env
  }) => {
    test.setTimeout(150_000)
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    await expect(page.locator('.ws .ws-tab.st-waiting')).toBeVisible({ timeout: 25_000 })

    const [call] = await waitForCalls(env, 1)
    killSession(call.pid, env)

    const row = page.locator('.ws .ws-tab', { hasText: FAKE_SESSION_TITLE })
    await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })
    await expect(page.locator('.ws .ws-tab.st-waiting')).toHaveCount(0)
    await expect(page.locator('.ws .ws-tab.st-approval')).toHaveCount(0)
  })

  test('a local claude that dies without an end report raises the “exited” mark, drawn as a red dot on its cold row and said in an OS notification naming its folder', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(150_000)
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    await expect(page.locator('.ws .ws-tab.st-waiting')).toBeVisible({ timeout: 25_000 })
    await expect.poll(() => pendingAttention(page), { timeout: 10_000 }).toHaveLength(1)

    const [call] = await waitForCalls(env, 1)
    killSession(call.pid, env)

    const row = page.locator('.ws .ws-tab', { hasText: FAKE_SESSION_TITLE })
    await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })
    await expect
      .poll(async () => (await pendingAttention(page)).map((a) => a.kind), { timeout: 10_000 })
      .toEqual(['exited'])
    await expect(row.locator('.ws-tab-unread')).toHaveCount(1)
    expect((await osOutlets(app)).notifications).toContainEqual({
      title: FAKE_SESSION_TITLE,
      body: 'session exited unexpectedly · ws-a'
    })
  })

  test('a local Codex that dies after it bound raises the same “exited” mark, drawn as a red dot on its cold row and said in an OS notification naming its folder', async ({
    env
  }) => {
    test.setTimeout(150_000)
    installCodex(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const { pid } = await startCodex(page, env)
      const row = codexRows(page)
      await expect.poll(() => pendingAttention(page), { timeout: 10_000 }).toHaveLength(1)

      killSession(pid, env)

      await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })
      await expect
        .poll(async () => (await pendingAttention(page)).map((a) => a.kind), { timeout: 10_000 })
        .toEqual(['exited'])
      await expect(row.locator('.ws-tab-unread')).toHaveCount(1)
      expect((await osOutlets(app)).notifications).toContainEqual({
        title: 'Codex fixture session',
        body: 'session exited unexpectedly · ws-a'
      })
    } finally {
      await quitAndClose(app)
    }
  })

  test('after a relaunch, a waiting mark of last run whose session no row can show — of an agent Koloft no longer has, or with no transcript left — leaves the Dock badge and the saved marks, while a real session’s mark stays', async ({
    env
  }) => {
    test.setTimeout(120_000)
    const first = await launchApp(env)
    let kept = ''
    try {
      const page = await first.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')
      await expect
        .poll(() => pendingAttention(page), { timeout: 25_000 })
        .toMatchObject([{ kind: 'turn-done' }])
      kept = (await pendingAttention(page))[0].sessionId!
    } finally {
      await quitAndClose(first)
    }
    const file = path.join(env.userData, 'attention.json')
    const ofAGoneAgent = 'muse:local:00000000-0000-4000-8000-000000000001'
    const withNoTranscript = '00000000-0000-4000-8000-000000000002'
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { sessionId?: string }[]
    fs.writeFileSync(
      file,
      JSON.stringify([
        ...saved,
        { tabId: 'gone-1', kind: 'turn-done', at: 1, title: 'Muse', sessionId: ofAGoneAgent },
        { tabId: 'gone-2', kind: 'turn-done', at: 2, title: 'Deleted', sessionId: withNoTranscript }
      ])
    )

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await expect
        .poll(async () => (await pendingAttention(page)).map((m) => m.sessionId), {
          timeout: 20_000
        })
        .toEqual([kept])
      expect((await osOutlets(app)).dockBadge).toBe('1')
      await expect
        .poll(() =>
          (JSON.parse(fs.readFileSync(file, 'utf8')) as { sessionId?: string }[]).map(
            (m) => m.sessionId
          )
        )
        .toEqual([kept])
    } finally {
      await quitAndClose(app)
    }
  })
})
