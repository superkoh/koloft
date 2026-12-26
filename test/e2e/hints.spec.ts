import fs from 'fs'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { test, expect, launchApp, pendingAttention, quitAndClose } from './helpers/app'
import { cronDialog } from './helpers/cron'
import { installAgentFor, seedSettings, type E2EEnv } from './helpers/env'
import {
  type AgentName,
  centerTerm,
  clickAppMenuItem,
  focusOwner,
  newSessionInWith,
  openMenu,
  runIn,
  setNextSessionTitle,
  settingsOnDisk,
  snap,
  startSessionIn,
  switchToRow,
  waitBooted
} from './helpers/p1'
import {
  addRemoteWorkspace,
  installFakeRemote,
  killFakeRemote,
  OTHER_AGENTS_ON_THE_MACHINE,
  REMOTE_WS_NAME
} from './helpers/remote'
import { layoutState, seedWorkbenchDefault, WORKBENCH } from './helpers/workbench'
import { sessionsAskingTheOwner } from '../../src/shared/types'

const BACKDROP_OUTSET_PX = 4
const QUEUED_HINT_HOLD_BACK_MS = 1900
const A_REMOTE_ROW_FOLLOWS_WITHIN_MS = 90_000
const A_WAITING_HINT_FOLLOWS_THE_CLOSED_DIALOG_WITHIN_MS = 3_000

test.afterEach(({ env }) => killFakeRemote(env))

interface TabKind {
  kind: string
  agent: AgentName
  remote: boolean
  install: (env: E2EEnv) => void
  bound?: (page: Page) => Promise<unknown>
}

const ASKS_FOR_APPROVAL: Record<AgentName, string> = {
  Claude: '/bash rm -rf build',
  Codex: 'approve',
  Antigravity: '/plan'
}

const TABS_BEYOND_LOCAL_CLAUDE: TabKind[] = [
  ...(['Codex', 'Antigravity'] as const).map((agent) => ({
    kind: `local ${agent}`,
    agent,
    remote: false,
    install: (env: E2EEnv) => installAgentFor(env, agent, env.workspaces.a),
    bound:
      agent === 'Antigravity'
        ? (page: Page) => runIn(page, centerTerm(page), 'first words')
        : undefined
  })),
  { kind: 'remote Claude', agent: 'Claude', remote: true, install: () => {} },
  ...OTHER_AGENTS_ON_THE_MACHINE.map((a) => ({
    kind: `remote ${a.label}`,
    agent: a.label,
    remote: true,
    install: a.install,
    bound: a.bound
  }))
]

const TABS_CODEX_SESSION_SPEC_LEAVES_OUT = TABS_BEYOND_LOCAL_CLAUDE.filter(
  (t) => t.remote || t.agent !== 'Codex'
)

async function toggleWorkbenchWithoutClicking(app: ElectronApplication, page: Page): Promise<void> {
  await clickAppMenuItem(app, page, 'toggle-browser')
}

async function start(
  env: E2EEnv,
  opts: {
    hintsSeen?: string[]
    hintsOff?: boolean
    panelOpen?: boolean
    noStartupTurn?: boolean
  } = {}
): Promise<{ app: ElectronApplication; page: Page }> {
  seedSettings(env, {
    onboardingSeen: true,
    hintsSeen: opts.hintsSeen ?? [],
    hintsOff: opts.hintsOff ?? false
  })
  if (opts.panelOpen === false) seedWorkbenchDefault(env, false)
  if (opts.noStartupTurn) fs.writeFileSync(env.claudeLazyFile, '1')
  const app = await launchApp(env)
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await waitBooted(page)
  return { app, page }
}

async function startFor(
  env: E2EEnv,
  tab: TabKind,
  opts: { panelOpen?: boolean } = {}
): Promise<{ app: ElectronApplication; page: Page; ws: string }> {
  tab.install(env)
  if (tab.remote) installFakeRemote(env)
  const { app, page } = await start(env, opts)
  if (!tab.remote) return { app, page, ws: 'ws-a' }
  await addRemoteWorkspace(page, env)
  return { app, page, ws: REMOTE_WS_NAME }
}

async function startTab(page: Page, tab: TabKind, ws: string): Promise<void> {
  if (tab.agent === 'Claude') await startSessionIn(page, ws, { remote: tab.remote })
  else await newSessionInWith(page, ws, tab.agent)
}

async function startTabAndLetItSettle(page: Page, tab: TabKind, ws: string): Promise<string> {
  await startTab(page, tab, ws)
  if (tab.bound) await tab.bound(page)
  await expect(page.locator('.ws .ws-tab.active')).toHaveClass(/\bst-waiting\b/, {
    timeout: A_REMOTE_ROW_FOLLOWS_WITHIN_MS
  })
  return shownTabId(page)
}

function card(page: Page, id?: string): ReturnType<Page['locator']> {
  return page.locator(id ? `.hint-card[data-hint="${id}"]` : '.hint-card')
}

function rowSel(tabId: string): string {
  return `.ws-tab[data-tab-id="${tabId}"]`
}

async function anchorOffset(
  page: Page,
  selector: string
): Promise<{ dx: number; dy: number } | null> {
  const target = await page.locator(selector).first().boundingBox()
  const back = await page.locator('.hint-backdrop').boundingBox()
  if (!target || !back) return null
  return {
    dx: Math.round(back.x + BACKDROP_OUTSET_PX - target.x),
    dy: Math.round(back.y + BACKDROP_OUTSET_PX - target.y)
  }
}

async function expectAnchoredAt(page: Page, selector: string): Promise<void> {
  await expect(card(page)).toBeVisible()
  await expect
    .poll(() => anchorOffset(page, selector), { timeout: 15_000 })
    .toEqual({
      dx: 0,
      dy: 0
    })
}

async function expectWorkbenchCardUnderItsButtonWithNothingDimmed(page: Page): Promise<void> {
  const shown = card(page, 'workbench')
  await expect(shown).toBeVisible()
  await expect
    .poll(
      async () => {
        const button = await page.locator(WORKBENCH.titlebarIcon).first().boundingBox()
        const box = await shown.boundingBox()
        if (!button || !box) return null
        const buttonMid = button.x + button.width / 2
        return {
          below: box.y >= button.y + button.height,
          near: box.y - (button.y + button.height) < button.height,
          under: box.x <= buttonMid && buttonMid <= box.x + box.width
        }
      },
      { timeout: 15_000 }
    )
    .toEqual({ below: true, near: true, under: true })
  await expect(page.locator('.hint-backdrop')).toHaveCount(0)
}

async function shownTabId(page: Page): Promise<string> {
  const id = await page.locator('.ws .ws-tab.active').first().getAttribute('data-tab-id')
  if (!id) throw new Error('the shown session row carries no data-tab-id')
  return id
}

async function typeIntoHiddenRow(page: Page, tabId: string, line: string): Promise<void> {
  await page.evaluate((a) => window.api.terminal.write(a.id, a.line + '\r'), {
    id: tabId,
    line
  })
}

async function startOneBehindTheOther(page: Page): Promise<string> {
  await startSessionIn(page, 'ws-a')
  const behind = await shownTabId(page)
  await startSessionIn(page, 'ws-b')
  expect(await shownTabId(page)).not.toBe(behind)
  return behind
}

async function askBehindTheShownTab(page: Page, tabId: string): Promise<void> {
  await typeIntoHiddenRow(page, tabId, '/need-approval')
  await expect(page.locator(rowSel(tabId))).toHaveClass(/\bst-approval\b/, { timeout: 30_000 })
}

async function answerBehindTheShownTab(page: Page, tabId: string): Promise<void> {
  await typeIntoHiddenRow(page, tabId, 'back to work')
  await expect(page.locator(rowSel(tabId))).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
}

const WINDOWS_A_HINT_WAITS_BEHIND: {
  what: string
  open: (page: Page) => Promise<void>
  opened: (page: Page) => Locator
}[] = [
  {
    what: 'a dialog',
    open: async (page) => {
      const menu = await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
      await menu.locator('.mi', { hasText: 'Scheduled jobs' }).click()
    },
    opened: cronDialog
  },
  {
    what: 'the welcome, shown again from Settings,',
    open: async (page) => {
      await page.locator('.tb-ico[title="Settings"]').click()
      await page.locator('.set-ni', { hasText: 'Welcome' }).click()
      await page
        .locator('.settings-modal .set-row button.mini', { hasText: 'Show welcome again' })
        .click()
      await expect(page.locator('.settings-modal')).toHaveCount(0)
    },
    opened: (page) => page.locator('.wl')
  }
]

const PICKED_SESSION_TITLE = 'Alpha palette target'

function palette(page: Page): Locator {
  return page.locator('.modal.palette')
}

async function openPalette(app: ElectronApplication, page: Page): Promise<void> {
  await clickAppMenuItem(app, page, 'command-palette')
  await expect(palette(page).getByRole('textbox', { name: 'Ask or jump' })).toBeFocused()
}

async function pickInPalette(page: Page, tabId: string): Promise<void> {
  await page.keyboard.type(PICKED_SESSION_TITLE)
  await expect(palette(page).locator('.cb-row')).toHaveCount(1)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(page.locator(rowSel(tabId))).toHaveClass(/\bactive\b/)
}

const WAYS_A_SESSION_STOPS_WAITING_BEHIND_THE_PALETTE: {
  how: string
  noLongerWaits: (page: Page, asking: string) => Promise<void>
  stillAsks: boolean
}[] = [
  {
    how: 'picks that very session in it',
    noLongerWaits: pickInPalette,
    stillAsks: true
  },
  {
    how: 'closes it after the question was answered',
    noLongerWaits: async (page, asking) => {
      await answerBehindTheShownTab(page, asking)
      await page.keyboard.press('Escape')
    },
    stillAsks: false
  }
]

async function stayAbsentPastPumpGap(page: Page, ms = 4000): Promise<void> {
  await page.waitForTimeout(ms)
  await expect(card(page)).toHaveCount(0)
}

async function expectCardCoversNoSidebarRow(page: Page): Promise<void> {
  expect(await page.locator('.side .ws-tab').count()).toBeGreaterThan(1)
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const box = document.querySelector('.hint-card')?.getBoundingClientRect()
          if (!box) return null
          return [...document.querySelectorAll('.side .ws-tab')].filter((row) => {
            const r = row.getBoundingClientRect()
            return (
              r.right > box.left && box.right > r.left && r.bottom > box.top && box.bottom > r.top
            )
          }).length
        }),
      { timeout: 15_000 }
    )
    .toBe(0)
}

type HeldReads = { heldWorkbenchReads: ((state: unknown) => void)[] }

async function holdWorkbenchReads(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as HeldReads
    g.heldWorkbenchReads = []
    ipcMain.removeHandler('workbench:get')
    ipcMain.handle('workbench:get', () => new Promise((r) => g.heldWorkbenchReads.push(r)))
  })
}

async function heldWorkbenchReadCount(app: ElectronApplication): Promise<number> {
  return await app.evaluate(() => (globalThis as unknown as HeldReads).heldWorkbenchReads.length)
}

async function answerWorkbenchReadsCollapsed(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as HeldReads
    const collapsed = { open: false, tabs: [] }
    ipcMain.removeHandler('workbench:get')
    ipcMain.handle('workbench:get', () => collapsed)
    for (const answer of g.heldWorkbenchReads.splice(0)) answer(collapsed)
  })
}

test.describe('Contextual hints · one card at a time, anchored at its subject, silenced only by Don’t show tips', () => {
  test('T-HN-01: the workbench hint comes up once as a card under the Workbench button with nothing dimmed, takes no focus, and never returns', async ({
    env
  }) => {
    test.setTimeout(240_000)
    let { app, page } = await start(env, { panelOpen: false, noStartupTurn: true })
    try {
      await startSessionIn(page, 'ws-a')
      await runIn(page, centerTerm(page), '/write first.md')
      await expect(card(page, 'workbench')).toBeVisible({ timeout: 30_000 })
      await expect(card(page, 'workbench').locator('.h')).toHaveText('Claude changed a file')
      await expect(card(page, 'workbench').locator('.foot .n')).toHaveText('tip 1 of 5')
      await expectWorkbenchCardUnderItsButtonWithNothingDimmed(page)
      await snap(page, 'T-HN-01')

      expect(await focusOwner(page)).toBe('tui')
      await page.keyboard.type('hint-focus-probe')
      await page.keyboard.press('Enter')
      await expect(centerTerm(page)).toContainText('handled: hint-focus-probe', { timeout: 30_000 })
      await expectWorkbenchCardUnderItsButtonWithNothingDimmed(page)

      await card(page, 'workbench').locator('button.mini', { hasText: 'Got it' }).click()
      await expect(card(page)).toHaveCount(0)
      await expect
        .poll(() => settingsOnDisk(env).hintsSeen, { timeout: 20_000 })
        .toEqual(['workbench'])

      await runIn(page, centerTerm(page), '/write second.md')
      await expect(centerTerm(page)).toContainText('wrote second.md', { timeout: 30_000 })
      await stayAbsentPastPumpGap(page)
    } finally {
      await quitAndClose(app)
    }

    app = await launchApp(env)
    try {
      page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')
      await runIn(page, centerTerm(page), '/write third.md')
      await expect(centerTerm(page)).toContainText('wrote third.md', { timeout: 30_000 })
      await stayAbsentPastPumpGap(page)
    } finally {
      await quitAndClose(app)
    }
  })

  test('the workbench hint waits while main has not yet said whether the panel is open, so a file written in that first round trip does not use up the card', async ({
    env
  }) => {
    test.setTimeout(240_000)
    const { app, page } = await start(env, { noStartupTurn: true })
    try {
      await holdWorkbenchReads(app)
      await startSessionIn(page, 'ws-a')
      await expect.poll(() => heldWorkbenchReadCount(app), { timeout: 30_000 }).toBeGreaterThan(0)

      await runIn(page, centerTerm(page), '/write held.md')
      await expect(centerTerm(page)).toContainText('wrote held.md', { timeout: 30_000 })
      await stayAbsentPastPumpGap(page)
      expect(settingsOnDisk(env).hintsSeen).toEqual([])

      await answerWorkbenchReadsCollapsed(app)
      await expect(card(page, 'workbench')).toBeVisible({ timeout: 30_000 })
      await expectWorkbenchCardUnderItsButtonWithNothingDimmed(page)
    } finally {
      await quitAndClose(app)
    }
  })

  test('T-HN-02: the approval hint fires only for a row that is not on screen', async ({ env }) => {
    test.setTimeout(240_000)
    const { app, page } = await start(env, { hintsSeen: ['worktree'] })
    try {
      await startSessionIn(page, 'ws-a')
      const a = await shownTabId(page)
      await startSessionIn(page, 'ws-a')
      const b = await shownTabId(page)
      expect(b).not.toBe(a)

      await runIn(page, centerTerm(page), '/need-approval')
      await expect(page.locator(rowSel(b))).toHaveClass(/\bst-approval\b/, { timeout: 30_000 })
      await stayAbsentPastPumpGap(page)

      await runIn(page, centerTerm(page), 'back to work')
      await expect(page.locator(rowSel(b))).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
      await page.locator(rowSel(a)).click()
      await expect(page.locator(rowSel(a))).toHaveClass(/\bactive\b/, { timeout: 15_000 })

      await typeIntoHiddenRow(page, b, '/need-approval')
      await expect(card(page, 'approval')).toBeVisible({ timeout: 30_000 })
      await expect(card(page, 'approval').locator('.h')).toHaveText(
        'Amber means a session needs you'
      )
      await expectAnchoredAt(page, rowSel(b))
      await expectCardCoversNoSidebarRow(page)
      await snap(page, 'T-HN-02')
    } finally {
      await quitAndClose(app)
    }
  })

  test('with the sidebar hidden, the bell beside the sidebar button carries the Dock badge’s count, and the approval card points at the sidebar button until the sidebar comes back', async ({
    env
  }) => {
    test.setTimeout(240_000)
    const { app, page } = await start(env, { hintsSeen: ['worktree'] })
    const sidebarButton = '.aux-ico.sb-toggle'
    try {
      await startSessionIn(page, 'ws-a')
      const a = await shownTabId(page)
      await startSessionIn(page, 'ws-a')
      const b = await shownTabId(page)
      await expect
        .poll(
          async () =>
            (await pendingAttention(page)).some((e) => e.tabId === b && e.kind === 'turn-done'),
          { timeout: 30_000 }
        )
        .toBe(true)
      await page.locator(rowSel(a)).click()
      await expect(page.locator(rowSel(a))).toHaveClass(/\bactive\b/, { timeout: 15_000 })

      await clickAppMenuItem(app, page, 'toggle-sidebar')
      await expect(page.locator('.side')).toBeHidden()
      await typeIntoHiddenRow(page, b, '/need-approval')
      await expect(card(page, 'approval')).toBeVisible({ timeout: 30_000 })
      await expectAnchoredAt(page, sidebarButton)
      const count = page.locator('.aux-ico.waiting-bell .ws-unread-count')
      await expect
        .poll(
          async () => {
            const pending = sessionsAskingTheOwner(await pendingAttention(page)).length
            const shown = (await count.count()) ? Number(await count.textContent()) : 0
            return pending > 0 && shown === pending
          },
          { timeout: 30_000 }
        )
        .toBe(true)

      await clickAppMenuItem(app, page, 'toggle-sidebar')
      await expect(page.locator('.side')).toBeVisible()
      await expectAnchoredAt(page, rowSel(b))
    } finally {
      await quitAndClose(app)
    }
  })

  for (const { what, open, opened } of WINDOWS_A_HINT_WAITS_BEHIND) {
    test(`a hint raised while ${what} is open waits behind it without being used up, and closing it alone brings the hint up at its row`, async ({
      env
    }) => {
      test.setTimeout(240_000)
      const { app, page } = await start(env)
      try {
        const asking = await startOneBehindTheOther(page)
        await open(page)
        await expect(opened(page)).toBeVisible()

        await askBehindTheShownTab(page, asking)
        await stayAbsentPastPumpGap(page)
        await expect(opened(page)).toBeVisible()
        expect(settingsOnDisk(env).hintsSeen).toEqual([])

        await page.keyboard.press('Escape')
        await expect(opened(page)).toHaveCount(0)
        await expect(card(page, 'approval')).toBeVisible({
          timeout: A_WAITING_HINT_FOLLOWS_THE_CLOSED_DIALOG_WITHIN_MS
        })
        await expectAnchoredAt(page, rowSel(asking))
        await expect
          .poll(() => settingsOnDisk(env).hintsSeen, { timeout: 20_000 })
          .toEqual(['approval'])
      } finally {
        await quitAndClose(app)
      }
    })
  }

  for (const { how, noLongerWaits, stillAsks } of WAYS_A_SESSION_STOPS_WAITING_BEHIND_THE_PALETTE) {
    test(`an approval hint waiting behind the command palette is dropped unseen when the owner ${how}, and shows the next time that session asks off screen`, async ({
      env
    }) => {
      test.setTimeout(240_000)
      const { app, page } = await start(env)
      try {
        setNextSessionTitle(env, PICKED_SESSION_TITLE)
        const asking = await startOneBehindTheOther(page)
        const other = await shownTabId(page)
        await openPalette(app, page)

        await askBehindTheShownTab(page, asking)
        await noLongerWaits(page, asking)
        await expect(palette(page)).toHaveCount(0)
        await stayAbsentPastPumpGap(page)
        expect(settingsOnDisk(env).hintsSeen).toEqual([])

        await switchToRow(page, page.locator(rowSel(other)))
        if (stillAsks) await answerBehindTheShownTab(page, asking)
        await askBehindTheShownTab(page, asking)
        await expect(card(page, 'approval')).toBeVisible({ timeout: 30_000 })
        await expectAnchoredAt(page, rowSel(asking))
      } finally {
        await quitAndClose(app)
      }
    })
  }

  test('of two sessions asking behind the command palette, the approval hint comes up at the one still waiting once the palette closes', async ({
    env
  }) => {
    test.setTimeout(240_000)
    const { app, page } = await start(env, { hintsSeen: ['worktree'] })
    try {
      await startSessionIn(page, 'ws-a')
      const answered = await shownTabId(page)
      const stillWaits = await startOneBehindTheOther(page)
      expect(stillWaits).not.toBe(answered)
      await openPalette(app, page)

      await askBehindTheShownTab(page, answered)
      await askBehindTheShownTab(page, stillWaits)
      await answerBehindTheShownTab(page, answered)
      await expect(card(page)).toHaveCount(0)

      await page.keyboard.press('Escape')
      await expect(palette(page)).toHaveCount(0)
      await expect(card(page, 'approval')).toBeVisible({
        timeout: A_WAITING_HINT_FOLLOWS_THE_CLOSED_DIALOG_WITHIN_MS
      })
      await expectAnchoredAt(page, rowSel(stillWaits))
    } finally {
      await quitAndClose(app)
    }
  })

  test('an agent-web hint raised behind the command palette is dropped unseen when the owner jumps to another session in it, and shows the next time that session opens a page', async ({
    env
  }) => {
    test.setTimeout(240_000)
    const { app, page } = await start(env, { hintsSeen: ['workbench'] })
    try {
      setNextSessionTitle(env, PICKED_SESSION_TITLE)
      const picked = await startOneBehindTheOther(page)
      const opener = await shownTabId(page)
      await switchToRow(page, page.locator(rowSel(picked)))
      await toggleWorkbenchWithoutClicking(app, page)
      await expect.poll(() => layoutState(page), { timeout: 30_000 }).toBe('T1')
      await switchToRow(page, page.locator(rowSel(opener)))
      await expect.poll(() => layoutState(page), { timeout: 30_000 }).toBe('T2')

      await openPalette(app, page)
      await typeIntoHiddenRow(page, opener, '/open http://127.0.0.1:1/behind')
      await expect(page.locator(WORKBENCH.tabActive)).toHaveAttribute('title', /behind/, {
        timeout: 30_000
      })
      await pickInPalette(page, picked)
      await expect(palette(page)).toHaveCount(0)
      await stayAbsentPastPumpGap(page)
      expect(settingsOnDisk(env).hintsSeen).toEqual(['workbench'])

      await switchToRow(page, page.locator(rowSel(opener)))
      await typeIntoHiddenRow(page, opener, '/open http://127.0.0.1:1/in-front')
      await expect(card(page, 'agent-web')).toBeVisible({ timeout: 30_000 })
      await expect(page.locator(WORKBENCH.tabActive)).toHaveAttribute('title', /in-front/)
      const landed = await page.locator(WORKBENCH.tabActive).getAttribute('data-wb-tab-id')
      await expectAnchoredAt(page, `.wb-tab[data-wb-tab-id="${landed}"]`)
    } finally {
      await quitAndClose(app)
    }
  })

  test('T-HN-03: the agent-web hint points at the page’s tab in the Workbench the open brought up', async ({
    env
  }) => {
    test.setTimeout(240_000)
    const { app, page } = await start(env, { hintsSeen: ['workbench'], panelOpen: false })
    try {
      await startSessionIn(page, 'ws-a')
      await runIn(page, centerTerm(page), '/open http://127.0.0.1:1/hinted')
      await expect(centerTerm(page)).toContainText('opened http://127.0.0.1:1/hinted', {
        timeout: 30_000
      })

      await expect(card(page, 'agent-web')).toBeVisible({ timeout: 30_000 })
      await expect(card(page, 'agent-web').locator('.h')).toHaveText('Claude opened this page here')
      await expect.poll(() => layoutState(page), { timeout: 30_000 }).toBe('T2')
      await expect(page.locator(WORKBENCH.tabActive)).toHaveAttribute('title', /hinted/)
      const landed = await page.locator(WORKBENCH.tabActive).getAttribute('data-wb-tab-id')
      await expectAnchoredAt(page, `.wb-tab[data-wb-tab-id="${landed}"]`)
      await snap(page, 'T-HN-03')
    } finally {
      await quitAndClose(app)
    }
  })

  test('T-HN-04: the worktree hint fires on a second session in the SAME workspace', async ({
    env
  }) => {
    test.setTimeout(240_000)
    const { app, page } = await start(env)
    try {
      await startSessionIn(page, 'ws-a')

      await startSessionIn(page, 'ws-b')
      await runIn(page, centerTerm(page), '/write shown.md')
      await expect(centerTerm(page)).toContainText('wrote shown.md', { timeout: 30_000 })
      await stayAbsentPastPumpGap(page)

      await startSessionIn(page, 'ws-a')
      await expect(card(page, 'worktree')).toBeVisible({ timeout: 30_000 })
      await expect(card(page, 'worktree').locator('.h')).toHaveText('Two sessions on one folder?')
      await expectAnchoredAt(page, rowSel(await shownTabId(page)))
      await expectCardCoversNoSidebarRow(page)
      await snap(page, 'T-HN-04')
    } finally {
      await quitAndClose(app)
    }
  })

  test('T-HN-05: Don’t show tips silences every hint until Reset tips', async ({ env }) => {
    test.setTimeout(240_000)
    const { app, page } = await start(env)
    try {
      await startSessionIn(page, 'ws-a')
      await startSessionIn(page, 'ws-a')
      await expect(card(page, 'worktree')).toBeVisible({ timeout: 30_000 })
      await card(page, 'worktree').locator('button.ob-link', { hasText: 'show tips' }).click()
      await expect(card(page)).toHaveCount(0)
      await expect.poll(() => settingsOnDisk(env).hintsOff, { timeout: 20_000 }).toBe(true)

      await startSessionIn(page, 'ws-a')
      await stayAbsentPastPumpGap(page)

      await page.locator('.tb-ico[title="Settings"]').click()
      await expect(page.locator('.settings-modal')).toBeVisible({ timeout: 20_000 })
      await page.locator('.set-ni', { hasText: 'Welcome' }).click()
      await page
        .locator('.settings-modal .set-main .set-row button.mini', { hasText: 'Reset tips' })
        .click()
      await expect.poll(() => settingsOnDisk(env).hintsOff, { timeout: 20_000 }).toBe(false)
      expect(settingsOnDisk(env).hintsSeen).toEqual([])
      await page.keyboard.press('Escape')
      await expect(page.locator('.settings-modal')).toHaveCount(0, { timeout: 20_000 })

      await startSessionIn(page, 'ws-a')
      await expect(card(page, 'worktree')).toBeVisible({ timeout: 30_000 })
      await snap(page, 'T-HN-05')
    } finally {
      await quitAndClose(app)
    }
  })

  test('T-HN-06: Esc and an outside click close a hint, and count it as seen', async ({ env }) => {
    test.setTimeout(240_000)
    const { app, page } = await start(env, { panelOpen: false, noStartupTurn: true })
    try {
      await startSessionIn(page, 'ws-a')
      await runIn(page, centerTerm(page), '/write one.md')
      await expect(card(page, 'workbench')).toBeVisible({ timeout: 30_000 })
      await page.keyboard.press('Escape')
      await expect(card(page)).toHaveCount(0)
      await expect
        .poll(() => settingsOnDisk(env).hintsSeen, { timeout: 20_000 })
        .toEqual(['workbench'])
      expect(settingsOnDisk(env).hintsOff).toBe(false)

      await startSessionIn(page, 'ws-a')
      await expect(card(page, 'worktree')).toBeVisible({ timeout: 30_000 })
      await centerTerm(page).click()
      await expect(card(page)).toHaveCount(0)
      await expect
        .poll(() => settingsOnDisk(env).hintsSeen, { timeout: 20_000 })
        .toEqual(['workbench', 'worktree'])
      expect(settingsOnDisk(env).hintsOff).toBe(false)
    } finally {
      await quitAndClose(app)
    }
  })

  test('T-HN-07: two triggers at once show one card, and the second waits', async ({ env }) => {
    test.setTimeout(240_000)
    const { app, page } = await start(env, { hintsSeen: ['worktree'], noStartupTurn: true })
    try {
      await startSessionIn(page, 'ws-a')
      const a = await shownTabId(page)
      await startSessionIn(page, 'ws-a')
      const b = await shownTabId(page)

      await toggleWorkbenchWithoutClicking(app, page)
      await expect.poll(() => layoutState(page), { timeout: 30_000 }).toBe('T1')

      await runIn(page, centerTerm(page), '/write both.md')
      await typeIntoHiddenRow(page, a, '/need-approval')

      await expect(page.locator(rowSel(a))).toHaveClass(/\bst-approval\b/, { timeout: 30_000 })
      await expect(centerTerm(page)).toContainText('wrote both.md', { timeout: 30_000 })
      await expect(card(page)).toHaveCount(1, { timeout: 30_000 })
      const first = await card(page).getAttribute('data-hint')
      expect(['workbench', 'approval']).toContain(first)
      const second = first === 'workbench' ? 'approval' : 'workbench'
      await snap(page, 'T-HN-07')

      const dismissed = Date.now()
      await card(page).locator('button.mini', { hasText: 'Got it' }).click()
      await expect(card(page)).toHaveCount(0)
      await expect(card(page, second)).toBeVisible({ timeout: 30_000 })
      expect(Date.now() - dismissed).toBeGreaterThanOrEqual(QUEUED_HINT_HOLD_BACK_MS)
      expect(await shownTabId(page)).toBe(b)
    } finally {
      await quitAndClose(app)
    }
  })

  for (const tab of TABS_BEYOND_LOCAL_CLAUDE) {
    test(`a file a ${tab.kind} tab writes raises the workbench hint, named for ${tab.agent}, under the Workbench button`, async ({
      env
    }) => {
      test.setTimeout(240_000)
      const { app, page, ws } = await startFor(env, tab, { panelOpen: false })
      try {
        await startTabAndLetItSettle(page, tab, ws)
        const startupTurnWroteAFile = tab.agent === 'Claude'
        if (!startupTurnWroteAFile) await runIn(page, centerTerm(page), '/write hinted.md')
        await expect(card(page, 'workbench')).toBeVisible({
          timeout: A_REMOTE_ROW_FOLLOWS_WITHIN_MS
        })
        await expect(card(page, 'workbench').locator('.h')).toHaveText(
          `${tab.agent} changed a file`
        )
        await expectWorkbenchCardUnderItsButtonWithNothingDimmed(page)
      } finally {
        await quitAndClose(app)
      }
    })
  }

  for (const tab of TABS_CODEX_SESSION_SPEC_LEAVES_OUT) {
    test(`a ${tab.kind} row that waits for an OK while another tab is on screen raises the approval hint at its row`, async ({
      env
    }) => {
      test.setTimeout(240_000)
      const { app, page, ws } = await startFor(env, tab)
      try {
        const asking = await startTabAndLetItSettle(page, tab, ws)
        await startSessionIn(page, 'ws-b', tab.agent === 'Claude' ? {} : { method: 'Claude' })
        expect(await shownTabId(page)).not.toBe(asking)

        await typeIntoHiddenRow(page, asking, ASKS_FOR_APPROVAL[tab.agent])
        await expect(page.locator(rowSel(asking))).toHaveClass(/\bst-approval\b/, {
          timeout: A_REMOTE_ROW_FOLLOWS_WITHIN_MS
        })
        await expect(card(page, 'approval')).toBeVisible({ timeout: 30_000 })
        await expectAnchoredAt(page, rowSel(asking))
      } finally {
        await quitAndClose(app)
      }
    })

    test(`a lone ${tab.kind} session raises no worktree hint, and a second one in the same workspace raises it at its row`, async ({
      env
    }) => {
      test.setTimeout(240_000)
      const { app, page, ws } = await startFor(env, tab)
      try {
        const first = await startTabAndLetItSettle(page, tab, ws)
        await stayAbsentPastPumpGap(page)
        expect(settingsOnDisk(env).hintsSeen).not.toContain('worktree')
        await startTab(page, tab, ws)
        await expect(card(page, 'worktree')).toBeVisible({
          timeout: A_REMOTE_ROW_FOLLOWS_WITHIN_MS
        })
        const second = await shownTabId(page)
        expect(second).not.toBe(first)
        await expectAnchoredAt(page, rowSel(second))
      } finally {
        await quitAndClose(app)
      }
    })
  }
})
