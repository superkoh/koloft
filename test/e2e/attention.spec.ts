import fs from 'fs'
import path from 'path'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { agentManifest } from '../../src/core/agent/registry'
import { nudgeWords } from '../../src/plugins/sessions/main/stoppedNudge'
import { BACKEND_LABEL, SESSION_BACKENDS } from '../../src/shared/sessionBackend'
import { ATTENTION_REASON, type BackendId } from '../../src/shared/types'
import {
  test,
  expect,
  launchApp,
  osOutlets,
  ownerIsAtTheMac,
  ownerWatchesTheWindow,
  pendingAttention,
  quitAndClose
} from './helpers/app'
import { installAgy, installCodex, seedSettings, trustInAgy, type E2EEnv } from './helpers/env'
import { codexRows, startCodex } from './helpers/codex'
import {
  REMOTE_WS_NAME,
  addRemoteWorkspace,
  agyReady,
  killFakeRemote,
  launchWithRemote,
  machineHome,
  mirrorProjectsRoot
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
  processAlive,
  readCalls,
  resumedId,
  runIn,
  sendShortcut,
  startSessionIn,
  waitBooted,
  waitForCalls,
  waitRemoteFakeClaudeStartupTurnsEnded,
  wsGroup,
  wsRows
} from './helpers/p1'

const PAST_TWO_LIVENESS_SWEEPS_MS = 6_000
const WAITING_TO_IDLE_MS = 1000
const IDLE_TO_SLEEP_MS = 3000
const COMPACTION_SETTLE_MS = 3_000

const ANY_MARK = '.ws-tab-unread'
const RED_DOT = '.ws-tab-unread:not(.just-done)'
const HOLLOW_RING = '.ws-tab-unread.just-done'
const ESC = '\x1b'
const A_QUESTION_FOR_THE_OWNER: Record<BackendId, string> = {
  claude: '/bash echo hi',
  codex: 'approve',
  agy: '/ask Ship it?|Yes|No'
}

const markOn = async (page: Page, tabId: string) =>
  (await pendingAttention(page)).find((e) => e.tabId === tabId)

const activeTab = async (page: Page): Promise<string> =>
  (await page.locator('.ws .ws-tab.active').getAttribute('data-tab-id'))!

const rowOf = (page: Page, tabId: string): Locator =>
  page.locator(`.ws .ws-tab[data-tab-id="${tabId}"]`)

const keysTo = (page: Page, tabId: string, keys: string): Promise<void> =>
  page.evaluate(([id, k]) => window.api.terminal.write(id, k), [tabId, keys])

const lineTo = (page: Page, tabId: string, line: string): Promise<void> =>
  keysTo(page, tabId, line + '\r')

const sessionAsMainSeesIt = async (page: Page, tabId: string) =>
  (await page.evaluate(() => window.api.sessions.list())).find((s) => s.tabId === tabId)

const bellOf = (page: Page): Locator => page.locator('.aux-ico.waiting-bell')

const dockBadge = async (app: ElectronApplication): Promise<string> =>
  (await osOutlets(app)).dockBadge

const turnDoneNoticesSince = async (app: ElectronApplication, count: number): Promise<string[]> =>
  (await osOutlets(app)).notifications
    .slice(count)
    .map((n) => n.body.split(' · ')[0])
    .filter((reason) => reason === ATTENTION_REASON['turn-done'])

const statusAsMainSeesIt = async (page: Page, tabId: string) =>
  (await sessionAsMainSeesIt(page, tabId))?.status

async function restsWithNoMark(page: Page, tabId: string): Promise<void> {
  await expect.poll(() => statusAsMainSeesIt(page, tabId), { timeout: 90_000 }).toBe('waiting')
  expect(await markOn(page, tabId)).toBeUndefined()
  await expect(rowOf(page, tabId).locator(ANY_MARK)).toHaveCount(0)
}

async function theTurnThatClearedItsMarkEndedWithNoMark(page: Page, tabId: string): Promise<void> {
  await expect.poll(() => markOn(page, tabId), { timeout: 60_000 }).toBeUndefined()
  await restsWithNoMark(page, tabId)
}

const A_LOCAL_TURN_LONG_ENOUGH_TO_BE_SEEN_WORKING_MS = '5000'
const A_REMOTE_TURN_OUTLASTING_SEVERAL_MIRROR_PULLS_MS = '15000'
const HOW_LONG_ITS_LONG_TURN_LASTS: Record<BackendId, string> = {
  claude: 'fake-claude-busy-ms',
  codex: 'fake-codex-busy-ms',
  agy: 'fake-agy-delay'
}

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

async function sendingLeavesNoMark(
  app: ElectronApplication,
  page: Page,
  home: string,
  sender: string,
  receiver: string,
  receiverWas: (typeof RECEIVERS)[number],
  startupTurnsEnded: () => Promise<void> = async () => {}
): Promise<void> {
  const receiverSocket = await messageSocketOf(page, home, receiver)
  await expect.poll(() => markOn(page, receiver), { timeout: 60_000 }).toBeTruthy()
  await expect.poll(() => markOn(page, sender), { timeout: 60_000 }).toBeTruthy()
  await startupTurnsEnded()
  if (receiverWas === 'busy') {
    await lineTo(page, receiver, '/hold')
    await expect(rowOf(page, receiver)).toHaveClass(/\bst-working\b/, { timeout: 30_000 })
  } else fs.writeFileSync(path.join(home, 'fake-claude-peer-turn-held'), '')
  const notices = (await osOutlets(app)).notifications.length
  await lineTo(page, sender, `/send-message uds:${receiverSocket} Run the tests`)
  await theTurnThatClearedItsMarkEndedWithNoMark(page, sender)
  expect(await turnDoneNoticesSince(app, notices)).toEqual([])
  await expect(rowOf(page, receiver)).toHaveClass(/\bst-working\b/)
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

const homeOf = (kind: Pick<TabKind, 'remote'>, env: E2EEnv): string =>
  kind.remote ? machineHome(env) : env.home

async function aLongTurnWorksThenEndsWithNoMark(
  page: Page,
  env: E2EEnv,
  kind: TabKind,
  tabId: string
): Promise<void> {
  fs.writeFileSync(
    path.join(homeOf(kind, env), HOW_LONG_ITS_LONG_TURN_LASTS[kind.backend]),
    kind.remote
      ? A_REMOTE_TURN_OUTLASTING_SEVERAL_MIRROR_PULLS_MS
      : A_LOCAL_TURN_LONG_ENOUGH_TO_BE_SEEN_WORKING_MS
  )
  await lineTo(page, tabId, kind.backend === 'agy' ? 'reporting back' : '/busy')
  await expect.poll(() => statusAsMainSeesIt(page, tabId), { timeout: 60_000 }).toBe('working')
  await restsWithNoMark(page, tabId)
}

const A_TURN_THE_OWNER_TYPES: Record<BackendId, string> = {
  claude: '/answer what the owner typed here',
  codex: 'what the owner typed here',
  agy: 'what the owner typed here'
}

const A_TURN_THAT_KEEPS_WORKING: Record<Exclude<BackendId, 'agy'>, string> = {
  claude: '/hold',
  codex: 'hold on until told'
}
const A_TURN_OUTLASTING_THE_STARTERS_LONG_TURN_MS = '180000'

const HOW_LONG_IT_WAITS_BEFORE_IT_BINDS: Record<Exclude<BackendId, 'agy'>, string> = {
  claude: 'fake-claude-delay',
  codex: 'fake-codex-delay'
}
const A_HELPER_BINDS_AFTER_ITS_STARTERS_OWN_TURN_MS = '10000'

const agyModelCallsOf = (home: string, conversationId: string): number => {
  const log = path.join(home, 'fake-agy-injected.jsonl')
  if (!fs.existsSync(log)) return 0
  const request = `"event":"request","conversationId":"${conversationId}"`
  return fs
    .readFileSync(log, 'utf8')
    .split('\n')
    .filter((line) => line.includes(request)).length
}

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

  test('a turn that ends while the owner is not watching leaves a hollow ring that the folded workspace, the bell and the Dock do not count; a look puts the ring out and keeps the mark; a turn that ends under the owner’s eyes leaves no ring and no notification; only the session working again clears the mark', async ({
    app,
    page,
    env
  }) => {
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    await expect(page.locator('.ws .ws-tab.st-waiting')).toBeVisible({ timeout: 25_000 })
    const tab = await activeTab(page)
    const row = rowOf(page, tab)

    await expect
      .poll(() => pendingAttention(page), { timeout: 10_000 })
      .toMatchObject([{ kind: 'turn-done', title: expect.stringContaining('project notes') }])
    await expect(row.locator(HOLLOW_RING)).toHaveCount(1)
    await expect(page.locator(RED_DOT)).toHaveCount(0)

    const head = wsGroup(page, 'ws-a').locator('.ws-head')
    await head.locator('.fico').click()
    await expect(wsRows(page, 'ws-a')).toHaveCount(0)
    await expect(head.locator('.ws-unread-count')).toHaveCount(0)
    await head.locator('.fico').click()
    await expect(row).toBeVisible()
    await expect(bellOf(page)).toHaveCount(0)
    expect(await dockBadge(app)).toBe('')

    await expect(page.locator('.needs')).toHaveCount(0)
    await expect(page.locator('.sb-rollup')).toHaveCount(0)
    await expect(page.locator('.toast')).toHaveCount(0)

    await ownerWatchesTheWindow(app, env)
    await expect(row.locator(ANY_MARK)).toHaveCount(0)
    expect(await pendingAttention(page)).toMatchObject([{ kind: 'turn-done', seen: true }])

    const seenAt = (await markOn(page, tab))!.at
    const notices = (await osOutlets(app)).notifications.length
    await runIn(page, centerTerm(page), '/answer watched')
    await expect
      .poll(async () => (await markOn(page, tab))?.at ?? 0, { timeout: 30_000 })
      .toBeGreaterThan(seenAt)
    expect(await markOn(page, tab)).toMatchObject({ kind: 'turn-done', seen: true })
    await expect(row.locator(ANY_MARK)).toHaveCount(0)
    expect((await osOutlets(app)).notifications).toHaveLength(notices)

    await runIn(page, centerTerm(page), '/busy')
    await expect.poll(() => pendingAttention(page), { timeout: 15_000 }).toHaveLength(0)
  })

  for (const kind of EVERY_TAB_KIND) {
    test(`a ${kind.kind} session that asks the owner trades the hollow ring of its finished turn for a red dot, and the Dock, the bell and its folded workspace each count it once; Esc on the question puts the red dot out and takes it off all three`, async ({
      env
    }) => {
      test.setTimeout(240_000)
      kind.install(env)
      seedSettings(env, { hintsOff: true })
      const { app, page } = await launchFor(kind, env)
      try {
        await waitBooted(page)
        const tab = await kind.start(page, env)
        const row = rowOf(page, tab)
        const group = wsGroup(page, kind.remote ? REMOTE_WS_NAME : 'ws-a')
        const foldOrUnfold = (): Promise<void> => group.locator('.ws-head .fico').click()
        await expect(row.locator(HOLLOW_RING)).toHaveCount(1, { timeout: 60_000 })
        expect(await dockBadge(app)).toBe('')

        await lineTo(page, tab, A_QUESTION_FOR_THE_OWNER[kind.backend])
        await expect(row).toHaveClass(/\bst-approval\b/, { timeout: 60_000 })
        await expect(row.locator(RED_DOT)).toHaveCount(1)
        await expect(row.locator(ANY_MARK)).toHaveCount(1)
        await expect.poll(() => dockBadge(app)).toBe('1')
        await expect(bellOf(page).locator('.ws-unread-count')).toHaveText('1')
        await foldOrUnfold()
        await expect(group.locator('.ws-head .ws-unread-count')).toHaveText('1')
        await foldOrUnfold()
        await expect(row).toBeVisible()

        await keysTo(page, tab, ESC)
        await expect(row.locator(RED_DOT)).toHaveCount(0, { timeout: 60_000 })
        await expect.poll(() => dockBadge(app)).toBe('')
        await expect(bellOf(page)).toHaveCount(0)
        await foldOrUnfold()
        await expect(group.locator('.ws-tab')).toHaveCount(0)
        await expect(group.locator('.ws-head .ws-unread-count')).toHaveCount(0)
      } finally {
        await quitAndClose(app)
      }
    })
  }

  for (const kind of EVERY_TAB_KIND) {
    for (const way of ['the window coming to the front', 'a switch to the tab'] as const) {
      test(`a ${kind.kind} session’s finished-turn notification leaves Notification Center and its hollow ring goes out once its tab is on screen in a focused window with the owner at the Mac — its tab by ${way}, a local Claude tab by the other way — while both marks stay`, async ({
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
          const [onScreen, behind] = byFocus ? [tab, wsBTab] : [wsBTab, tab]
          await expect(rowOf(page, onScreen)).toHaveClass(/\bactive\b/)
          await expect(page.locator(`.ws ${HOLLOW_RING}`)).toHaveCount(2)

          await ownerWatchesTheWindow(app, env)
          await expect.poll(listed).toEqual([byFocus ? wsBNotice : itsNotice])
          await expect(rowOf(page, onScreen).locator(ANY_MARK)).toHaveCount(0)
          await expect(rowOf(page, behind).locator(HOLLOW_RING)).toHaveCount(1)

          await rowOf(page, behind).click()
          await expect.poll(listed).toEqual([])
          await expect(page.locator(`.ws ${ANY_MARK}`)).toHaveCount(0)
          for (const id of [tab, wsBTab])
            expect(await markOn(page, id)).toMatchObject({ kind: 'turn-done', seen: true })
          expect(await pendingAttention(page)).toHaveLength(2)
        } finally {
          await quitAndClose(app)
        }
      })
    }
  }

  test('the bell counts the sessions that ask the owner and walks them longest wait first, round and round, unfolding the workspace it lands in; ⌘J does the same; an answered session leaves the count and the walk though its finished turn leaves a ring', async ({
    app,
    page
  }) => {
    await waitBooted(page)
    const bell = bellOf(page)
    await expect(bell).toHaveCount(0)
    const startAndAsk = async (ws: string): Promise<string> => {
      await startSessionIn(page, ws)
      await waitStartupTurnOver(page, ws)
      const tab = await activeTab(page)
      await lineTo(page, tab, A_QUESTION_FOR_THE_OWNER.claude)
      await expect(rowOf(page, tab)).toHaveClass(/\bst-approval\b/, { timeout: 30_000 })
      return tab
    }
    const aTab = await startAndAsk('ws-a')
    await expect(bell.locator('.ws-unread-count')).toHaveText('1')
    const bTab = await startAndAsk('ws-b')
    await expect(bell.locator('.ws-unread-count')).toHaveText('2')

    const activeIn = (ws: string) => wsGroup(page, ws).locator('.ws-tab.active')
    const foldOrUnfoldWsB = (): Promise<void> =>
      wsGroup(page, 'ws-b').locator('.ws-head .fico').click()
    await expect(activeIn('ws-b')).toHaveCount(1)

    await bell.click()
    await expect(activeIn('ws-a')).toHaveCount(1)
    await expect(page.locator(`.ws ${RED_DOT}`)).toHaveCount(2)

    await foldOrUnfoldWsB()
    await expect(wsGroup(page, 'ws-b').locator('.ws-tab')).toHaveCount(0)
    await bell.click()
    await expect(activeIn('ws-b')).toHaveCount(1)

    await sendShortcut(app, 'shortcut:next-waiting-session')
    await expect(activeIn('ws-a')).toHaveCount(1)

    await keysTo(page, aTab, '1')
    await expect(bell.locator('.ws-unread-count')).toHaveText('1', { timeout: 15_000 })
    await expect(rowOf(page, aTab).locator(HOLLOW_RING)).toHaveCount(1)
    await bell.click()
    await expect(activeIn('ws-b')).toHaveCount(1)
    await foldOrUnfoldWsB()
    await expect(wsGroup(page, 'ws-b').locator('.ws-tab')).toHaveCount(0)
    await bell.click()
    await expect(rowOf(page, bTab)).toHaveClass(/\bactive\b/)
    await expect(activeIn('ws-a')).toHaveCount(0)
  })

  // CC§8
  test('a session whose tool waits for the owner to sign in to its MCP server in the browser asks for them until the sign-in is done: waiting colour, red dot, the sign-in question as its line, counted by the bell and the Dock, and only the one notification; then it is a working session with no mark', async ({
    env
  }) => {
    env.launchEnv.KOLOFT_FAKE_PROGRAM_STATUS = '1'
    const app = await launchApp(env)
    const page = await app.firstWindow()
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    await waitStartupTurnOver(page, 'ws-a')
    const tab = await activeTab(page)
    const row = rowOf(page, tab)
    const noticesBefore = (await osOutlets(app)).notifications.length
    const noticesSince = async (): Promise<number> =>
      (await osOutlets(app)).notifications.length - noticesBefore

    await lineTo(page, tab, '/mcp-sign-in notes')
    await expect(row).toHaveClass(/\bst-approval\b/, { timeout: 30_000 })
    await expect.poll(noticesSince).toBe(1)
    await keysTo(page, tab, '2')
    await expect.poll(() => statusAsMainSeesIt(page, tab), { timeout: 30_000 }).toBe('working')

    await expect(row).toHaveClass(/\bst-approval\b/)
    await expect(row.locator(RED_DOT)).toHaveCount(1)
    await expect(row.locator('.ws-tab-act')).toContainText(
      'MCP server "notes" needs you to sign in to use this tool. Sign in now?'
    )
    await expect(bellOf(page).locator('.ws-unread-count')).toHaveText('1')
    await expect.poll(() => dockBadge(app)).toBe('1')

    fs.writeFileSync(path.join(env.home, 'go-signed-in'), '')
    await expect(row).toHaveClass(/\bst-working\b/, { timeout: 30_000 })
    await expect(row.locator(ANY_MARK)).toHaveCount(0)
    await expect(bellOf(page)).toHaveCount(0)
    await expect.poll(() => dockBadge(app)).toBe('')
    expect(await noticesSince()).toBe(1)
    await app.close()
  })

  test('a bell press while the sidebar is hidden is shown once the sidebar comes back: its list scrolls to the row the bell went to; a plain hide and show leaves a folded workspace folded', async ({
    app,
    page
  }) => {
    await waitBooted(page)
    await startSessionIn(page, 'ws-b')
    await waitStartupTurnOver(page, 'ws-b')
    await lineTo(page, await activeTab(page), A_QUESTION_FOR_THE_OWNER.claude)
    await expect(bellOf(page).locator('.ws-unread-count')).toHaveText('1', { timeout: 30_000 })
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
    await bellOf(page).click()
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

  for (const parent of EVERY_TAB_KIND)
    for (const helperBackend of new Set<BackendId>(['claude', parent.backend]))
      test(`a ${parent.kind} turn that ends while the ${BACKEND_LABEL[helperBackend]} session it started still works leaves no mark and no notification, told by code alone; the first turn of the session it started leaves no mark either, as it is the starter’s to ask about, and a turn the owner types into that session leaves its hollow ring`, async ({
        env
      }) => {
        test.setTimeout(240_000)
        parent.install(env)
        seedSettings(env, { hintsOff: true })
        const { app, page } = await launchFor(parent, env)
        try {
          await waitBooted(page)
          const parentTab = await parent.start(page, env)
          const markAt = async (tab: string): Promise<number> => (await markOn(page, tab))?.at ?? 0
          await expect
            .poll(() => statusAsMainSeesIt(page, parentTab), { timeout: 60_000 })
            .toBe('waiting')
          let beforeTheHelpersFirstTurn = await markAt(parentTab)
          const helperBindsLate =
            parent.backend === 'codex' && helperBackend !== 'agy'
              ? path.join(homeOf(parent, env), HOW_LONG_IT_WAITS_BEFORE_IT_BINDS[helperBackend])
              : undefined
          if (helperBindsLate)
            fs.writeFileSync(helperBindsLate, A_HELPER_BINDS_AFTER_ITS_STARTERS_OWN_TURN_MS)

          expect(
            await koloftInSession(
              page,
              parentTab,
              `session new --backend ${helperBackend} -- help me`
            )
          ).toBe('0')
          if (helperBindsLate) {
            await expect
              .poll(() => markAt(parentTab), { timeout: 30_000 })
              .not.toBe(beforeTheHelpersFirstTurn)
            await expect
              .poll(() => statusAsMainSeesIt(page, parentTab), { timeout: 30_000 })
              .toBe('waiting')
            beforeTheHelpersFirstTurn = await markAt(parentTab)
          }
          const helper = page.locator(
            `.ws .ws-tab[data-tab-id="${parentTab}"] + .ws-subtabs > .ws-tab`
          )
          await expect(helper).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
          if (helperBindsLate) fs.rmSync(helperBindsLate)
          const helperTab = (await helper.getAttribute('data-tab-id'))!

          await expect
            .poll(async () => (await sessionAsMainSeesIt(page, helperTab))?.turnOver, {
              timeout: 60_000
            })
            .toBe(true)
          await expect
            .poll(() => markAt(parentTab), { timeout: 60_000 })
            .toBeGreaterThan(beforeTheHelpersFirstTurn)
          await expect(helper).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
          expect(await markOn(page, helperTab)).toBeUndefined()
          await lineTo(
            page,
            helperTab,
            parent.remote ? '/busy' : A_TURN_THE_OWNER_TYPES[helperBackend]
          )
          await expect
            .poll(async () => (await markOn(page, helperTab))?.kind, { timeout: 90_000 })
            .toBe('turn-done')
          await expect(helper.locator(HOLLOW_RING)).toHaveCount(1)
          const starter = (await sessionAsMainSeesIt(page, parentTab))!
          const beforeTheReport = await markAt(parentTab)
          await lineTo(
            page,
            helperTab,
            `/koloft session send ${starter.nativeSessionId ?? starter.sessionId} the report it owes`
          )
          const theReport = expect.poll(() => markAt(parentTab), { timeout: 60_000 })
          if (helperBackend === 'codex') await theReport.not.toBe(beforeTheReport)
          else await theReport.toBeGreaterThan(beforeTheReport)
          await expect
            .poll(() => statusAsMainSeesIt(page, parentTab), { timeout: 60_000 })
            .toBe('waiting')
          if (helperBackend === 'agy') {
            const helperId = (await sessionAsMainSeesIt(page, helperTab))!.nativeSessionId!
            const before = agyModelCallsOf(homeOf(parent, env), helperId)
            fs.writeFileSync(
              path.join(homeOf(parent, env), 'fake-agy-delay'),
              A_TURN_OUTLASTING_THE_STARTERS_LONG_TURN_MS
            )
            await lineTo(page, helperTab, 'keep working')
            await expect
              .poll(() => agyModelCallsOf(homeOf(parent, env), helperId), { timeout: 30_000 })
              .toBeGreaterThan(before)
          } else await lineTo(page, helperTab, A_TURN_THAT_KEEPS_WORKING[helperBackend])
          await expect
            .poll(async () => (await sessionAsMainSeesIt(page, helperTab))?.status, {
              timeout: 30_000
            })
            .toBe('working')

          const notices = (await osOutlets(app)).notifications.length
          await aLongTurnWorksThenEndsWithNoMark(page, env, parent, parentTab)
          expect(await turnDoneNoticesSince(app, notices)).toEqual([])
          await expect(helper).toHaveClass(/\bst-working\b/)
        } finally {
          await quitAndClose(app)
        }
      })

  for (const receiverWas of RECEIVERS) {
    // CC§13
    test(`a turn that ends after sending another Claude session a message with SendMessage, which that ${receiverWas} session works on, leaves no mark and no notification, told by code alone`, async ({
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
        await sendingLeavesNoMark(app, page, env.home, sender, receiver, receiverWas)
      } finally {
        await quitAndClose(app)
      }
    })

    // CC§13
    test(`on a remote machine too, a turn that ends after sending another Claude session there a message with SendMessage, which that ${receiverWas} session works on, leaves no mark and no notification`, async ({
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
        const sessionIdOf = async (tabId: string): Promise<string> => {
          const s = (await sessionAsMainSeesIt(page, tabId))!
          return s.nativeSessionId ?? s.sessionId
        }
        await sendingLeavesNoMark(
          app,
          page,
          machineHome(env),
          sender,
          receiver,
          receiverWas,
          async () =>
            waitRemoteFakeClaudeStartupTurnsEnded(page, mirrorProjectsRoot(env), [
              await sessionIdOf(sender),
              await sessionIdOf(receiver)
            ])
        )
      } finally {
        await quitAndClose(app)
        killFakeRemote(env)
      }
    })
  }

  test('Claude compacting a finished session on its own leaves its mark exactly as it was and sends no new notice', async ({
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
    const tab = await activeTab(page)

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

  test('a local claude that dies without an end report raises the “exited” mark, drawn as a hollow ring on its cold row that the Dock does not count, and said in an OS notification naming its folder', async ({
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
    await expect(row.locator(HOLLOW_RING)).toHaveCount(1)
    expect(await dockBadge(app)).toBe('')
    await expect
      .poll(async () => (await osOutlets(app)).notifications, { timeout: 10_000 })
      .toContainEqual({
        title: FAKE_SESSION_TITLE,
        body: 'ended by something outside Koloft · ws-a'
      })
  })

  test('a local Codex that dies after it bound raises the same “exited” mark, drawn as a hollow ring on its cold row that the Dock does not count, and said in an OS notification naming its folder', async ({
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
      await expect(row.locator(HOLLOW_RING)).toHaveCount(1)
      expect(await dockBadge(app)).toBe('')
      await expect
        .poll(async () => (await osOutlets(app)).notifications, { timeout: 10_000 })
        .toContainEqual({
          title: 'Codex fixture session',
          body: 'ended by something outside Koloft · ws-a'
        })
    } finally {
      await quitAndClose(app)
    }
  })

  async function askThenQuit(
    env: E2EEnv,
    { thenStartAnotherIn }: { thenStartAnotherIn?: string } = {}
  ): Promise<string> {
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')
      await waitStartupTurnOver(page, 'ws-a')
      const tab = await activeTab(page)
      await lineTo(page, tab, '/ask Ship it?|Yes|No')
      await expect
        .poll(async () => (await markOn(page, tab))?.kind, { timeout: 30_000 })
        .toBe('approval')
      if (thenStartAnotherIn) {
        await startSessionIn(page, thenStartAnotherIn)
        await waitStartupTurnOver(page, thenStartAnotherIn)
      }
      return (await markOn(page, tab))!.sessionId!
    } finally {
      await quitAndClose(app)
    }
  }

  test('a local session that was asking a question when Koloft quit comes back running with its red dot and, as its line, the question it asked, counted by the Dock and the bell; asleep after sitting idle it keeps all of that; the bell walks to it and wakes it, and only then is it handed its question with the options and asks it again', async ({
    env
  }) => {
    test.setTimeout(240_000)
    seedSettings(env, { hintsOff: true })
    const asked = await askThenQuit(env, { thenStartAnotherIn: 'ws-b' })
    fs.writeFileSync(path.join(env.home, 'fake-claude-resume-runs-no-turn'), '')
    fs.writeFileSync(
      path.join(env.home, 'fake-claude-asks-when-koloft-speaks'),
      '/ask Ship it?|Yes|No'
    )
    const handedItsQuestion = JSON.stringify(
      nudgeWords(
        { ask: 'again', question: 'Ship it?\n1. Yes — The Yes one\n2. No — The No one' },
        agentManifest('claude').questionToolName
      )
    ).slice(1, -1)
    const timesHandedItsQuestion = (): number => {
      const told = path.join(env.home, 'fake-claude-peer.jsonl')
      const text = fs.existsSync(told) ? fs.readFileSync(told, 'utf8') : ''
      return text.split(handedItsQuestion).length - 1
    }
    env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
    env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_SLEEP_MS)
    const itsResumes = () => readCalls(env).filter((call) => resumedId(call) === asked)

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const row = wsRows(page, 'ws-a').first()
      const stillSaysItAsked = async (): Promise<void> => {
        await expect(row).toHaveClass(/\basked\b/)
        await expect(row.locator(RED_DOT)).toHaveCount(1)
        await expect(row.locator('.ws-tab-act')).toHaveText('Asks: Ship it?')
        await expect.poll(() => dockBadge(app)).toBe('1')
        await expect(bellOf(page).locator('.ws-unread-count')).toHaveText('1')
      }
      await expect.poll(() => itsResumes().length, { timeout: 30_000 }).toBe(1)
      await expect(row).toHaveClass(/\bst-(waiting|idle)\b/, { timeout: 30_000 })
      await stillSaysItAsked()
      await expect(wsRows(page, 'ws-b').first()).toHaveClass(/\bactive\b/)

      await expect.poll(() => processAlive(itsResumes()[0].pid), { timeout: 60_000 }).toBe(false)
      await expect(row).toHaveClass(/\bst-idle\b/)
      await stillSaysItAsked()
      expect(timesHandedItsQuestion()).toBe(0)

      ownerIsAtTheMac(env)
      await bellOf(page).click()
      await expect(row).toHaveClass(/\bactive\b/)
      await expect.poll(() => itsResumes().length, { timeout: 60_000 }).toBe(2)
      await expect.poll(timesHandedItsQuestion, { timeout: 60_000 }).toBe(1)
      await expect
        .poll(async () => (await pendingAttention(page)).find((e) => e.sessionId === asked)?.kind, {
          timeout: 60_000
        })
        .toBe('approval')
      await expect(row.locator(RED_DOT)).toHaveCount(1)
      await expect(row.locator('.ws-tab-act')).toHaveText('Asks: Ship it?')
      await expect.poll(() => dockBadge(app)).toBe('1')
      await expect(bellOf(page).locator('.ws-unread-count')).toHaveText('1')
    } finally {
      await quitAndClose(app)
    }
  })

  test('after a relaunch, an asking mark of last run whose session no row can show — of an agent Koloft no longer has, or with no transcript left — leaves the Dock badge and the saved marks, while a real session’s mark stays', async ({
    env
  }) => {
    test.setTimeout(120_000)
    const kept = await askThenQuit(env)
    const file = path.join(env.userData, 'attention.json')
    const ofAGoneAgent = 'muse:local:00000000-0000-4000-8000-000000000001'
    const withNoTranscript = '00000000-0000-4000-8000-000000000002'
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { sessionId?: string }[]
    const asking = { kind: 'approval', at: 1 }
    fs.writeFileSync(
      file,
      JSON.stringify([
        ...saved,
        { ...asking, tabId: 'gone-1', title: 'Muse', sessionId: ofAGoneAgent },
        { ...asking, tabId: 'gone-2', title: 'Deleted', sessionId: withNoTranscript }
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
      expect(await dockBadge(app)).toBe('1')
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
