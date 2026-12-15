import fs from 'fs'
import path from 'path'
import { test, expect, launchApp, quitAndClose, triggerRestart } from './helpers/app'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import {
  type E2EEnv,
  installAgentFor,
  installAgy,
  installCodex,
  seedSettings,
  trustInAgy
} from './helpers/env'
import { startCodex } from './helpers/codex'
import { closeSettings, openSettings } from './helpers/extensions'
import { startAgyInWsAAndEndItsFirstTurn } from './helpers/localAgents'
import {
  type AgentName,
  agentShell,
  centerTerm,
  clickAppMenuItem,
  focusOwner,
  gitCommitAll,
  gitInit,
  killSession,
  landsOnTheWorkspaceRow,
  listeningPortsOf,
  openSessionTerminal,
  panelTerm,
  runIn,
  seedJsonl,
  sendShortcut,
  startSessionIn,
  waitBooted,
  waitForCalls,
  wsRows
} from './helpers/p1'
import { BROWSER, addressField, guestByUrl, newWebTab, typeInAddressBar } from './helpers/browser'
import { portFreeOnTheMac, servesAFolderOn, startEchoServer } from './helpers/fixtureServer'
import {
  answerFileDialog,
  cancelFileDialog,
  pendingFileDialogAnswers,
  appRegion,
  browseRow,
  persistedTabsOnDisk,
  WORKBENCH,
  seedWorkbench,
  seedWorkbenchDefault,
  layoutState,
  wbActiveTab,
  wbTabByTitle,
  wbTabTitles,
  wbTabs,
  wbUnreadTabs,
  workbenchPanel,
  filesHalf,
  showCategory,
  showFilesTab
} from './helpers/workbench'

async function focusPanel(page: Page): Promise<void> {
  await workbenchPanel(page).click({ position: { x: 5, y: 5 } })
}

async function closeTab(app: ElectronApplication): Promise<void> {
  await sendShortcut(app, 'shortcut:close-tab')
}

async function newTab(page: Page): Promise<void> {
  await page.keyboard.press('Meta+t')
}

async function agentOpen(page: Page, target: string): Promise<void> {
  await runIn(page, centerTerm(page), `/open ${target}`)
}

async function putAwayTheFirstAgentPageTipThatCoversTheRail(page: Page): Promise<void> {
  const tip = page.locator('.hint-card[data-hint="agent-web"]')
  await tip.getByRole('button', { name: 'Got it' }).click()
  await expect(tip).toHaveCount(0)
}

const leaveTimeToCollapseBeforeOpenLands = 'sleep 3; '
const WAITING_TO_IDLE_MS = 1000
const MENU_COMMAND_SETTLE_MS = 1500
const IDLE_TO_SLEEP_MS = 3000

const serverWithPidFile = (env: E2EEnv, port: number, pidFile: string): string =>
  `nohup python3 -m http.server ${port} --bind 127.0.0.1 --directory ${env.home} >/dev/null 2>&1 & echo $! > ${pidFile}`

test.describe('Workbench tab lifecycle: an open forks by target (a web url lands a tab, a file lands none) and by source (agent, or the user’s own shell)', () => {
  test('WB-T02: an agent web open lands in front of its own session, read and loaded, and the caret stays in the terminal', async ({
    page
  }) => {
    const srv = await startEchoServer()
    try {
      await startSessionIn(page, 'ws-a')
      await expect(workbenchPanel(page)).toHaveAttribute('data-category', 'changes')
      await expect(wbTabs(page)).toHaveCount(0)

      await agentOpen(page, srv.url('/alpha'))
      await agentOpen(page, srv.url('/beta'))

      await expect(workbenchPanel(page)).toHaveAttribute('data-category', 'web')
      await expect(wbTabs(page)).toHaveCount(2)
      await expect(wbActiveTab(page)).toHaveAttribute('title', /\/beta$/)
      await expect(wbUnreadTabs(page)).toHaveCount(0)
      await expect.poll(() => srv.count('/beta'), { timeout: 20_000 }).toBe(1)
      expect(await focusOwner(page)).toBe('tui')
    } finally {
      await srv.close()
    }
  })

  test('a click on the rail’s Changes button leaves the caret in the session terminal, so the next typed line reaches the session, while a click on a web tab takes it to the panel', async ({
    page
  }) => {
    await startSessionIn(page, 'ws-a')
    await agentOpen(page, 'http://127.0.0.1:1/alpha')
    await expect(wbActiveTab(page)).toHaveText(/alpha/)
    expect(await focusOwner(page)).toBe('tui')
    await putAwayTheFirstAgentPageTipThatCoversTheRail(page)
    expect(await focusOwner(page)).toBe('tui')

    await filesHalf(page, 'Changes').click()
    await expect(filesHalf(page, 'Changes')).toHaveAttribute('aria-pressed', 'true')
    expect(await focusOwner(page)).toBe('tui')
    await page.keyboard.type('/answer looks good')
    await page.keyboard.press('Enter')
    await expect(centerTerm(page)).toContainText('answered: looks good', { timeout: 30_000 })

    await showCategory(page, 'web')
    await centerTerm(page).click()
    expect(await focusOwner(page)).toBe('tui')
    await wbTabs(page).nth(0).click()
    await expect(wbActiveTab(page)).toHaveText(/alpha/)
    expect(await focusOwner(page)).toBe('panel')
  })

  test('a click on the collapsed Workbench’s files button or on one of its docs opens the panel and leaves the caret in the session terminal, so the next typed line reaches the session', async ({
    env
  }) => {
    test.setTimeout(120_000)
    seedWorkbenchDefault(env, false)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')
      await expect.poll(() => layoutState(page)).toBe('T1')
      await centerTerm(page).click()
      expect(await focusOwner(page)).toBe('tui')

      await page.locator(WORKBENCH.previewDiff).click()
      await expect.poll(() => layoutState(page)).toBe('T2')
      await expect(filesHalf(page, 'Changes')).toHaveAttribute('aria-pressed', 'true')
      expect(await focusOwner(page)).toBe('tui')
      await page.keyboard.type('/answer looks good')
      await page.keyboard.press('Enter')
      await expect(centerTerm(page)).toContainText('answered: looks good', { timeout: 30_000 })

      await page.locator('.aux-ico.wb-toggle').click()
      await expect.poll(() => layoutState(page)).toBe('T1')
      await centerTerm(page).click()
      await page.locator(WORKBENCH.previewDocs).filter({ hasText: 'NOTES.md' }).click()
      await expect(page.locator(WORKBENCH.readingTitle)).toContainText('NOTES.md')
      expect(await focusOwner(page)).toBe('tui')
    } finally {
      await quitAndClose(app)
    }
  })

  test('a click on a view switch (Diff / Source, the rail’s Changes / Files) leaves the caret in the session terminal, so the next typed line reaches the session', async ({
    page,
    env
  }) => {
    gitInit(env.workspaces.a)
    gitCommitAll(env.workspaces.a)
    fs.appendFileSync(path.join(env.workspaces.a, 'docs', 'page.html'), '<!-- edited -->\n')
    await startSessionIn(page, 'ws-a')
    await filesHalf(page, 'Changes').click()
    await expect(filesHalf(page, 'Changes')).toHaveAttribute('aria-pressed', 'true')
    expect(await focusOwner(page)).toBe('tui')

    const blockSource = page
      .locator(`${WORKBENCH.panel} .cv-blk[data-path="docs/page.html"]`)
      .locator('.seg[aria-label="Block view"] button', { hasText: 'Source' })
    await blockSource.click({ timeout: 30_000 })
    await expect(blockSource).toHaveAttribute('aria-pressed', 'true')
    expect(await focusOwner(page)).toBe('tui')

    const browse = filesHalf(page, 'Browse')
    await browse.click()
    await expect(browse).toHaveAttribute('aria-pressed', 'true')
    expect(await focusOwner(page)).toBe('tui')

    await browseRow(page, path.join(env.workspaces.a, 'README.md')).click({ timeout: 30_000 })
    const readingSource = page.locator(
      `${WORKBENCH.panel} .fv-artifact-hd .seg[aria-label="View mode"] button`,
      { hasText: 'Source' }
    )
    await expect(readingSource).toBeVisible({ timeout: 20_000 })
    await centerTerm(page).click()
    expect(await focusOwner(page)).toBe('tui')
    await readingSource.click()
    await expect(readingSource).toHaveAttribute('aria-pressed', 'true')
    expect(await focusOwner(page)).toBe('tui')

    await page.keyboard.type('/answer looks good')
    await page.keyboard.press('Enter')
    await expect(centerTerm(page)).toContainText('answered: looks good', { timeout: 30_000 })
  })

  test('WB-T03: an agent re-open brings its existing tab back to the front', async ({ page }) => {
    await startSessionIn(page, 'ws-a')
    await agentOpen(page, 'http://127.0.0.1:1/alpha')
    await expect(wbActiveTab(page)).toHaveText(/alpha/)
    await putAwayTheFirstAgentPageTipThatCoversTheRail(page)

    await filesHalf(page, 'Changes').click()
    await expect(workbenchPanel(page)).toHaveAttribute('data-category', 'changes')

    await agentOpen(page, 'http://127.0.0.1:1/alpha')

    await expect(workbenchPanel(page)).toHaveAttribute('data-category', 'web')
    await expect(wbTabs(page)).toHaveCount(1)
    await expect(wbActiveTab(page)).toHaveText(/alpha/)
    await expect(wbUnreadTabs(page)).toHaveCount(0)
  })

  test('WB-T04: an agent web open expands a collapsed panel onto its page', async ({
    app,
    page
  }) => {
    await startSessionIn(page, 'ws-a')
    await clickAppMenuItem(app, page, 'toggle-browser')
    await expect(workbenchPanel(page)).toBeHidden()

    await agentOpen(page, 'http://127.0.0.1:1/alpha')

    await expect(workbenchPanel(page)).toBeVisible({ timeout: 20_000 })
    await expect(wbActiveTab(page)).toHaveText(/alpha/)
  })

  test('an agent web open in a session that is not on screen leaves the person where they are, and the page is in front once they switch there', async ({
    page,
    env
  }) => {
    test.setTimeout(120_000)
    const srv = await startEchoServer()
    try {
      await startSessionIn(page, 'ws-a')
      const [a] = await waitForCalls(env, 1)
      await runIn(page, centerTerm(page), `/open-later ${srv.url('/later')}`)
      await expect(centerTerm(page)).toContainText('armed open', { timeout: 30_000 })

      await startSessionIn(page, 'ws-b')
      const tabsOfB = await wbTabTitles(page)
      fs.writeFileSync(path.join(env.home, 'go-open'), '')

      await expect
        .poll(() => persistedTabsOnDisk(env, a.sessionId).map((t) => t.url), { timeout: 30_000 })
        .toContain(srv.url('/later'))
      const rowA = wsRows(page, 'ws-a').first()
      await expect(wsRows(page, 'ws-b').first()).toHaveClass(/\bactive\b/)
      expect(await wbTabTitles(page)).toEqual(tabsOfB)
      expect(srv.count('/later')).toBe(0)

      await rowA.click()
      await expect(rowA).toHaveClass(/\bactive\b/)
      await expect(wbActiveTab(page)).toHaveAttribute('title', /\/later$/, { timeout: 30_000 })
      await expect(workbenchPanel(page)).toBeVisible()
      await expect.poll(() => srv.count('/later'), { timeout: 20_000 }).toBe(1)
    } finally {
      await srv.close()
    }
  })

  test('WB-T22/T21: an agent file open shows in Browse without minting a tab, and a user open of the same file lands the same way', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(180_000)
    await startSessionIn(page, 'ws-a')
    await openSessionTerminal(app, page)
    await clickAppMenuItem(app, page, 'toggle-browser')
    await expect(workbenchPanel(page)).toBeHidden()

    const rel = 'agent-note.md'
    const abs = path.join(env.workspaces.a, rel)
    await runIn(page, centerTerm(page), `/write ${rel}`)
    await expect.poll(() => fs.existsSync(abs), { timeout: 30_000 }).toBe(true)
    await agentOpen(page, abs)

    await expect(workbenchPanel(page)).toBeVisible({ timeout: 30_000 })
    await expect(workbenchPanel(page)).toHaveAttribute('data-category', 'files')
    await expect(wbTabs(page)).toHaveCount(1)
    await expect(page.locator('.wb-panel .fv')).toHaveAttribute('data-view', 'browse')
    await expect(page.locator('.wb-panel .fv-artifact-hd .wb-title')).toContainText(rel)

    await showCategory(page, 'terminal')
    await expect(panelTerm(page)).toBeVisible()
    await runIn(page, panelTerm(page), `${leaveTimeToCollapseBeforeOpenLands}open ${abs}`)
    await clickAppMenuItem(app, page, 'toggle-browser')
    await expect(workbenchPanel(page)).toBeHidden()
    await expect(workbenchPanel(page)).toBeVisible({ timeout: 30_000 })
    await expect(workbenchPanel(page)).toHaveAttribute('data-category', 'files')
    await expect(wbActiveTab(page)).toHaveClass(/pinned/)
    await expect(wbTabs(page)).toHaveCount(1)
    await expect(page.locator('.wb-panel .fv')).toHaveAttribute('data-view', 'browse')
    await expect(page.locator('.wb-panel .fv-artifact-hd .wb-title')).toContainText(rel)
  })

  test('WB-T20: a user web open from a shell loads in the foreground and expands the panel', async ({
    app,
    page
  }) => {
    test.setTimeout(180_000)
    await startSessionIn(page, 'ws-a')
    await openSessionTerminal(app, page)
    await runIn(
      page,
      panelTerm(page),
      `${leaveTimeToCollapseBeforeOpenLands}open http://127.0.0.1:1/gamma`
    )
    await clickAppMenuItem(app, page, 'toggle-browser')
    await expect(workbenchPanel(page)).toBeHidden()

    await expect(workbenchPanel(page)).toBeVisible({ timeout: 30_000 })
    await expect(workbenchPanel(page)).toHaveAttribute('data-category', 'web')
    await expect(wbTabs(page)).toHaveCount(1)
    await expect(wbActiveTab(page)).not.toHaveClass(/pinned/)
    await expect(wbUnreadTabs(page)).toHaveCount(0)
  })

  test('WB-T01/T07: files is unclosable and ⌘W walks right, then left', async ({ app, page }) => {
    await startSessionIn(page, 'ws-a')
    await agentOpen(page, 'http://127.0.0.1:1/a')
    await agentOpen(page, 'http://127.0.0.1:1/b')
    await agentOpen(page, 'http://127.0.0.1:1/c')
    await expect(wbTabs(page)).toHaveCount(3)

    await showFilesTab(page)
    await expect(wbTabs(page)).toHaveCount(1)
    await expect(wbTabs(page).nth(0).locator('.x')).toHaveCount(0)

    await focusPanel(page)
    await closeTab(app)
    await expect(wbTabs(page)).toHaveCount(1)
    await expect(wbActiveTab(page)).toHaveClass(/pinned/)
    await expect(workbenchPanel(page)).toBeVisible()

    await showCategory(page, 'web')
    await expect(wbTabs(page)).toHaveCount(3)
    await wbTabs(page).nth(1).click()
    await focusPanel(page)
    await closeTab(app)
    await expect(wbTabs(page)).toHaveCount(2)
    await expect(wbActiveTab(page)).toHaveText(/c/)

    await focusPanel(page)
    await closeTab(app)
    await expect(wbTabs(page)).toHaveCount(1)
    await expect(wbActiveTab(page)).toHaveText(/a/)

    await focusPanel(page)
    await closeTab(app)
    await expect(workbenchPanel(page)).toHaveAttribute('data-category', 'files')
    await expect(wbActiveTab(page)).toHaveClass(/pinned/)
    await expect(page.locator('.wb-panel .fv')).toHaveAttribute('data-view', 'browse')
  })

  test('WB-K01: with the panel unfocused ⌘W is still the session’s, not the panel’s', async ({
    app,
    page
  }) => {
    await startSessionIn(page, 'ws-a')
    await agentOpen(page, 'http://127.0.0.1:1/a')
    await expect(wbTabs(page)).toHaveCount(1)
    await expect(centerTerm(page)).toBeVisible()

    await centerTerm(page).click()
    await closeTab(app)

    await expect(wsRows(page, 'ws-a')).toHaveClass(/\bcold\b/, { timeout: 20_000 })
    await landsOnTheWorkspaceRow(page, 'ws-a')
  })

  test('WB-K01b: with the panel focused the same ⌘W closes a tab and spares the session', async ({
    app,
    page
  }) => {
    await startSessionIn(page, 'ws-a')
    await agentOpen(page, 'http://127.0.0.1:1/a')
    await expect(wbTabs(page)).toHaveCount(1)

    await wbTabs(page).nth(0).click()
    await focusPanel(page)
    await closeTab(app)

    await expect(page.locator(BROWSER.tabOpen)).toHaveCount(0)
    await expect(workbenchPanel(page)).not.toHaveAttribute('data-category', 'web')
    await expect(centerTerm(page)).toBeVisible()
  })

  test('WB-K02: ⌘T creates same-kind, and an .html pick routes to a web tab', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(180_000)
    await startSessionIn(page, 'ws-a')
    const tsFile = path.join(env.workspaces.a, 'k02.ts')
    const htmlFile = path.join(env.workspaces.a, 'k02.html')
    fs.writeFileSync(tsFile, 'export const a = 1\n')
    fs.writeFileSync(htmlFile, '<!doctype html><title>K02</title><p>hi\n')

    await showFilesTab(page)
    answerFileDialog(env, tsFile)
    await focusPanel(page)
    await newTab(page)
    await expect(wbTabs(page)).toHaveCount(2)
    await expect(wbActiveTab(page)).toHaveText(/k02\.ts/)
    await expect.poll(() => pendingFileDialogAnswers(env)).toEqual([])
    await expect(page.locator(WORKBENCH.newMenu)).toHaveCount(0)

    cancelFileDialog(env)
    await focusPanel(page)
    await newTab(page)
    await expect(wbTabs(page)).toHaveCount(2)

    answerFileDialog(env, htmlFile)
    await focusPanel(page)
    await newTab(page)
    await expect(page.locator('.wb-panel')).toHaveAttribute('data-kind', 'web')
    await expect(wbTabs(page)).toHaveCount(1)

    await focusPanel(page)
    await newTab(page)
    await expect(wbTabs(page)).toHaveCount(2)
    await expect(page.locator('.wb-panel')).toHaveAttribute('data-kind', 'web')
  })

  test('WB-T09 / WB-P01: dragging reorders the strip and the new order is what persists', async ({
    page
  }) => {
    await startSessionIn(page, 'ws-a')
    await agentOpen(page, 'http://127.0.0.1:1/a')
    await agentOpen(page, 'http://127.0.0.1:1/b')
    await expect(wbTabs(page)).toHaveCount(2)
    expect(await wbTabTitles(page)).toEqual(['127.0.0.1:1/a', '127.0.0.1:1/b'])

    const from = wbTabs(page).nth(1)
    const to = wbTabs(page).nth(0)
    await from.dragTo(to)

    await expect.poll(() => wbTabTitles(page)).toEqual(['127.0.0.1:1/b', '127.0.0.1:1/a'])
  })

  test('WB-T25: a terminal tab drags like the rest', async ({ app, page }) => {
    test.setTimeout(120_000)
    await startSessionIn(page, 'ws-a')
    await openSessionTerminal(app, page)
    await openSessionTerminal(app, page)
    await expect(workbenchPanel(page)).toHaveAttribute('data-category', 'terminal')
    await expect(wbTabs(page)).toHaveCount(2)
    const tabIds = (): Promise<string[]> =>
      wbTabs(page).evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.wbTabId ?? ''))
    const [first, second] = await tabIds()

    await wbTabs(page).nth(1).dragTo(wbTabs(page).nth(0))
    await expect.poll(tabIds).toEqual([second, first])
  })

  test.describe('the panel belongs to the conversation tab, not to the Claude session id', () => {
    async function webTabOn(page: Page, url: string): Promise<void> {
      await newWebTab(page)
      await expect(addressField(page)).toBeVisible({ timeout: 20_000 })
      await typeInAddressBar(page, url)
    }

    test('T-GT-11: an in-TUI /resume leaves the panel untouched and writes the next save under the target id', async ({
      env
    }) => {
      test.setTimeout(300_000)
      const targetId = seedJsonl(env, env.workspaces.a, { summary: 'Resume target session' })
      seedWorkbench(env, targetId, {
        open: false,
        tabs: [{ kind: 'web', title: 'target-page', url: 'http://127.0.0.1:1/target-page' }]
      })

      const srv = await startEchoServer()
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await page.waitForLoadState('domcontentloaded')
        await expect(page.locator('.ws-head')).toHaveCount(2, { timeout: 20_000 })
        await startSessionIn(page, 'ws-a')
        const [origin] = await waitForCalls(env, 1)

        await webTabOn(page, srv.url('/origin'))
        await guestByUrl(app, '/origin')
        await expect.poll(() => srv.count('/origin'), { timeout: 20_000 }).toBe(1)
        const titlesBefore = await wbTabTitles(page)
        await expect
          .poll(() => persistedTabsOnDisk(env, origin.sessionId).map((t) => t.url), {
            timeout: 30_000
          })
          .toEqual([srv.url('/origin')])

        await runIn(page, centerTerm(page), `/resume ${targetId}`)
        await expect(centerTerm(page)).toContainText(`resumed session ${targetId}`, {
          timeout: 30_000
        })

        await expect(workbenchPanel(page)).toBeVisible()
        await page.waitForTimeout(5000)
        expect(await wbTabTitles(page)).toEqual(titlesBefore)
        expect(srv.count('/origin')).toBe(1)
        await expect(wbTabByTitle(page, /target-page/)).toHaveCount(0)

        await webTabOn(page, srv.url('/after'))
        await expect
          .poll(() => persistedTabsOnDisk(env, targetId).map((t) => t.url), { timeout: 30_000 })
          .toEqual([srv.url('/origin'), srv.url('/after')])
        expect(persistedTabsOnDisk(env, origin.sessionId).map((t) => t.url)).toEqual([
          srv.url('/origin')
        ])
      } finally {
        await app.close().catch(() => {})
        await srv.close()
      }
    })

    test('WB-T23: ⇧⌘R leaves the panel’s open state, tabs and live guest untouched', async ({
      app,
      page,
      env
    }) => {
      test.setTimeout(300_000)
      const srv = await startEchoServer()
      try {
        await startSessionIn(page, 'ws-a')
        const [first] = await waitForCalls(env, 1)
        await webTabOn(page, srv.url('/restart'))
        await guestByUrl(app, '/restart')
        await expect.poll(() => srv.count('/restart'), { timeout: 20_000 }).toBe(1)
        const titlesBefore = await wbTabTitles(page)

        await clickAppMenuItem(app, page, 'toggle-browser')
        await expect(workbenchPanel(page)).toBeHidden()
        await sendShortcut(app, 'shortcut:restart-session')
        const calls = await waitForCalls(env, 2)
        expect(calls[1].argv[calls[1].argv.indexOf('--resume') + 1]).toBe(first.sessionId)

        await page.waitForTimeout(5000)
        await expect(workbenchPanel(page)).toBeHidden()
        await clickAppMenuItem(app, page, 'toggle-browser')
        await expect(workbenchPanel(page)).toBeVisible()
        expect(await wbTabTitles(page)).toEqual(titlesBefore)
        expect(srv.count('/restart')).toBe(1)
      } finally {
        await srv.close()
      }
    })
  })

  test('WB-T24: no tab sits inside a window drag region, and the ✕ never starts a tab drag', async ({
    page
  }) => {
    test.setTimeout(120_000)
    await startSessionIn(page, 'ws-a')
    await expect(workbenchPanel(page)).toBeVisible({ timeout: 25_000 })
    await newWebTab(page)
    await expect(wbTabs(page)).toHaveCount(1, { timeout: 20_000 })

    expect(await appRegion(page, WORKBENCH.tabStrip)).not.toBe('drag')
    const shape = await page.evaluate((sel) => {
      const handle = document.querySelector(sel.dragHandle)!
      const x = document.querySelector(`${sel.tab}:not(.pinned) ${sel.tabCloseIn}`)!
      return {
        handleLast: [...document.querySelectorAll(sel.tab)].every((t) =>
          Boolean(t.compareDocumentPosition(handle) & Node.DOCUMENT_POSITION_FOLLOWING)
        ),
        dragCancelled: !x.dispatchEvent(
          new MouseEvent('mousedown', { bubbles: true, cancelable: true })
        )
      }
    }, WORKBENCH)
    expect(shape.handleLast).toBe(true)
    expect(shape.dragCancelled).toBe(true)
  })

  test('WB-T26: a web tab that opens while the pointer is over the strip keeps its place and width there, so a click aimed before its title shortens still lands on the tab, and it narrows once the pointer leaves', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(120_000)
    const srv = await startEchoServer()
    try {
      const longTitle = 'A page title long enough to fill the whole tab'
      const shortTitle = 'A'
      const url = srv.page(
        '/late-title',
        `<!doctype html><html><head><title>${longTitle}</title></head><body>late</body></html>`
      )
      await startSessionIn(page, 'ws-a')
      await agentOpen(page, 'http://127.0.0.1:1/first')
      await expect(workbenchPanel(page)).toHaveAttribute('data-category', 'web')
      await runIn(page, centerTerm(page), `/open-later ${url}`)
      await expect(centerTerm(page)).toContainText('armed open', { timeout: 30_000 })
      const first = wbTabs(page).nth(0)
      await first.hover()

      fs.writeFileSync(path.join(env.home, 'go-open'), '')
      const webTab = wbTabs(page).nth(1)
      await expect(webTab.locator(WORKBENCH.tabLabel)).toHaveText(longTitle, { timeout: 30_000 })
      const guest = await guestByUrl(app, '/late-title')

      await first.click()
      await expect(first).toHaveClass(/\bon\b/)
      const held = (await webTab.boundingBox())!
      const aim = { x: held.x + held.width / 2, y: held.y + held.height / 2 }
      await page.mouse.move(aim.x, aim.y)

      await guest.evaluate((t) => {
        document.title = t
      }, shortTitle)
      await expect(webTab.locator(WORKBENCH.tabLabel)).toHaveText(shortTitle)
      const titled = (await webTab.boundingBox())!
      expect(titled.x).toBeCloseTo(held.x, 0)
      expect(titled.width).toBeCloseTo(held.width, 0)

      await page.mouse.click(aim.x, aim.y)
      await expect(wbActiveTab(page)).toHaveText(shortTitle)
      await expect(wbTabs(page)).toHaveCount(2)

      await centerTerm(page).hover()
      await expect.poll(async () => (await webTab.boundingBox())!.width).toBeLessThan(held.width)
    } finally {
      await srv.close()
    }
  })
})

test.describe('Workbench commands and the panel’s first mount', () => {
  test('a panel command sent while no panel is mounted (View ▸ Close Workbench Tab’s, greyed for the owner on the welcome screen) does not replay when the panel first mounts', async ({
    env
  }) => {
    test.setTimeout(180_000)
    seedWorkbenchDefault(env, false)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)
      await expect(page.locator('.w-empty')).toBeVisible({ timeout: 20_000 })
      await clickAppMenuItem(app, page, 'browser-close-tab')

      await startSessionIn(page, 'ws-a')
      await expect(page.locator(WORKBENCH.column)).toHaveCount(0)

      await openSessionTerminal(app, page)
      await page.waitForTimeout(1500)
      await expect(page.locator('.wb-panel .wb-term')).toHaveCount(1)
      await expect(workbenchPanel(page)).toHaveAttribute('data-category', 'terminal')
      await expect(wbTabs(page)).toHaveCount(1)
      await expect(wbActiveTab(page)).not.toHaveClass(/pinned/)
    } finally {
      await quitAndClose(app)
    }
  })

  test('the pre-armed find-files command still runs on the first mount of a panel that was never shown', async ({
    env
  }) => {
    test.setTimeout(120_000)
    seedWorkbenchDefault(env, false)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await startSessionIn(page, 'ws-a')
      await expect(page.locator(WORKBENCH.column)).toHaveCount(0)

      await clickAppMenuItem(app, page, 'find-files')
      await expect.poll(() => layoutState(page), { timeout: 20_000 }).toBe('T2')
      await expect(page.locator('.wb-panel .ft-search-input')).toBeFocused()
    } finally {
      await quitAndClose(app)
    }
  })

  test('View ▸ New Tab and ⌘T do nothing while the panel sits on Changes, a never-shown panel included, and the row is greyed there and lit on Web pages', async ({
    env
  }) => {
    test.setTimeout(120_000)
    seedWorkbenchDefault(env, false)
    const app = await launchApp(env)
    const newTabLit = (): Promise<boolean | undefined> =>
      app.evaluate(
        ({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('browser-new-tab')?.enabled
      )
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await startSessionIn(page, 'ws-a')
      await expect(page.locator(WORKBENCH.column)).toHaveCount(0)

      await clickAppMenuItem(app, page, 'browser-new-tab')
      await clickAppMenuItem(app, page, 'toggle-browser')
      await expect(workbenchPanel(page)).toBeVisible({ timeout: 20_000 })
      await expect(workbenchPanel(page)).toHaveAttribute('data-category', 'changes')
      expect(await newTabLit()).toBe(false)

      await showCategory(page, 'web')
      await expect(wbTabs(page)).toHaveCount(1)
      await expect.poll(newTabLit, { timeout: 10_000 }).toBe(true)

      await showCategory(page, 'changes')
      await expect.poll(newTabLit, { timeout: 10_000 }).toBe(false)
      await focusPanel(page)
      await newTab(page)
      await clickAppMenuItem(app, page, 'browser-new-tab')
      await expect(workbenchPanel(page)).toHaveAttribute('data-category', 'changes')

      await showCategory(page, 'web')
      await expect(wbTabs(page)).toHaveCount(1)
    } finally {
      await quitAndClose(app)
    }
  })

  test('View ▸ Close Workbench Tab is greyed on Changes, on the pinned Browse tab and with the panel shut, and lit on a tab it can close, which it closes', async ({
    env
  }) => {
    test.setTimeout(120_000)
    seedWorkbenchDefault(env, false)
    const app = await launchApp(env)
    const closeLit = (): Promise<boolean | undefined> =>
      app.evaluate(
        ({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('browser-close-tab')?.enabled
      )
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await startSessionIn(page, 'ws-a')
      await clickAppMenuItem(app, page, 'toggle-browser')
      await expect(workbenchPanel(page)).toHaveAttribute('data-category', 'changes', {
        timeout: 20_000
      })

      await showCategory(page, 'web')
      await expect(wbTabs(page)).toHaveCount(1)
      await expect.poll(closeLit, { timeout: 10_000 }).toBe(true)
      await showCategory(page, 'changes')
      await expect.poll(closeLit, { timeout: 10_000 }).toBe(false)

      await showCategory(page, 'web')
      await expect.poll(closeLit, { timeout: 10_000 }).toBe(true)
      await showFilesTab(page)
      await expect(wbActiveTab(page)).toHaveClass(/pinned/)
      await expect.poll(closeLit, { timeout: 10_000 }).toBe(false)

      await showCategory(page, 'web')
      await expect.poll(closeLit, { timeout: 10_000 }).toBe(true)
      await clickAppMenuItem(app, page, 'browser-close-tab')
      await expect(workbenchPanel(page)).toHaveAttribute('data-category', 'files')
      await expect.poll(closeLit, { timeout: 10_000 }).toBe(false)

      await showCategory(page, 'web')
      await expect(wbTabs(page)).toHaveCount(1)
      await expect.poll(closeLit, { timeout: 10_000 }).toBe(true)
      await clickAppMenuItem(app, page, 'toggle-browser')
      await expect.poll(() => layoutState(page), { timeout: 20_000 }).toBe('T1')
      await expect.poll(closeLit, { timeout: 10_000 }).toBe(false)
    } finally {
      await quitAndClose(app)
    }
  })

  test('with a dialog open, View ▸ New Tab and Close Workbench Tab do nothing, as ⌘1 to ⌘4 do', async ({
    app,
    page
  }) => {
    test.setTimeout(120_000)
    await startSessionIn(page, 'ws-a')
    await showCategory(page, 'web')
    await expect(wbTabs(page)).toHaveCount(1)

    await openSettings(page)
    await clickAppMenuItem(app, page, 'browser-new-tab')
    await page.waitForTimeout(MENU_COMMAND_SETTLE_MS)
    await expect(wbTabs(page)).toHaveCount(1)
    await closeSettings(page)
    await clickAppMenuItem(app, page, 'browser-new-tab')
    await expect(wbTabs(page)).toHaveCount(2)

    await openSettings(page)
    await clickAppMenuItem(app, page, 'browser-close-tab')
    await page.waitForTimeout(MENU_COMMAND_SETTLE_MS)
    await expect(wbTabs(page)).toHaveCount(2)
    await closeSettings(page)
    await clickAppMenuItem(app, page, 'browser-close-tab')
    await expect(wbTabs(page)).toHaveCount(1)
  })

  test('⌘T opens no tab while a web page’s own dialog holds the caret in the panel', async ({
    app,
    page
  }) => {
    test.setTimeout(120_000)
    const srv = await startEchoServer()
    try {
      const url = srv.page('/asks', '<!doctype html><html><head><title>Asks</title></head></html>')
      await startSessionIn(page, 'ws-a')
      await agentOpen(page, url)
      await expect(workbenchPanel(page)).toHaveAttribute('data-category', 'web')
      await expect(wbTabs(page)).toHaveCount(1)
      const guest = await guestByUrl(app, '/asks')

      void guest.evaluate(() => prompt('your name?')).catch(() => {})
      const modal = page.locator(BROWSER.modal)
      await modal.locator('.bmodal-field').click()
      await expect(modal.locator('.bmodal-field')).toBeFocused()
      await newTab(page)
      await page.waitForTimeout(MENU_COMMAND_SETTLE_MS)
      await expect(wbTabs(page)).toHaveCount(1)

      await modal.locator('.btn-primary').first().click()
      await expect(modal).toHaveCount(0, { timeout: 20_000 })
      await focusPanel(page)
      await newTab(page)
      await expect(wbTabs(page)).toHaveCount(2)
    } finally {
      await srv.close()
    }
  })
})

const answers = (port: number): Promise<boolean> =>
  fetch(`http://127.0.0.1:${port}/`).then(
    (r) => r.ok,
    () => false
  )

async function newTabMenuPorts(page: Page): Promise<Locator> {
  await showCategory(page, 'web')
  await page.locator(BROWSER.newTab).click()
  const menu = page.locator(WORKBENCH.newMenu)
  await expect(menu.locator('.mi.head')).toBeVisible({ timeout: 15_000 })
  return menu
}

function savedTabIds(env: E2EEnv): string[] {
  const file = path.join(env.userData, 'open-tabs.json')
  if (!fs.existsSync(file)) return []
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { tabs: { tabIds?: string[] }[] }
  return saved.tabs.flatMap((t) => t.tabIds ?? [])
}

async function openThePortItLists(
  app: ElectronApplication,
  page: Page,
  port: number
): Promise<void> {
  const menu = await newTabMenuPorts(page)
  await expect(menu.locator('.mi.head')).toHaveText('Listening ports')
  const row = menu.locator('button.mi', { hasText: `localhost:${port}` })
  const pid = Number(/\(pid (\d+)\)$/.exec((await row.getAttribute('title')) ?? '')?.[1])
  expect(pid).toBeGreaterThan(0)
  try {
    await row.click()
    const guest = await guestByUrl(app, `localhost:${port}/`)
    await expect(guest.locator('body')).toContainText('Directory listing')
  } finally {
    process.kill(pid)
  }
}

type LocalAgent = {
  label: AgentName
  startsTheServer:
    { by: 'the session'; typed: (command: string) => string } | { by: 'its Workbench shell' }
}

const LOCAL_AGENTS: LocalAgent[] = [
  { label: 'Claude', startsTheServer: { by: 'the session', typed: (c) => `/sh ${c}` } },
  { label: 'Codex', startsTheServer: { by: 'its Workbench shell' } },
  { label: 'Antigravity', startsTheServer: { by: 'the session', typed: (c) => `!${c}` } }
]

const RESTART_WITH_SERVER_UP_MS = 120_000

const serverPidFile = (env: E2EEnv): string => path.join(env.home, 'server.pid')

function stopTheServer(env: E2EEnv): void {
  const pidFile = serverPidFile(env)
  if (fs.existsSync(pidFile)) killSession(Number(fs.readFileSync(pidFile, 'utf8')), env)
}

const thenLeaveTheShellSoItHoldsNoTabAwake = (command: string): string => `${command}; disown; exit`

const newSessionMenuItem = (installed: AgentName, method: AgentName): { method?: AgentName } =>
  installed === 'Claude' ? {} : { method }

async function startAServerIn(
  app: ElectronApplication,
  page: Page,
  env: E2EEnv,
  agent: LocalAgent,
  port: number
): Promise<{ row: Locator; tabId: string }> {
  const row = wsRows(page, 'ws-a').first()
  if (agent.label === 'Antigravity') await startAgyInWsAAndEndItsFirstTurn(page)
  else await startSessionIn(page, 'ws-a', newSessionMenuItem(agent.label, agent.label))
  const tabId = (await row.getAttribute('data-tab-id'))!
  const server = serverWithPidFile(env, port, serverPidFile(env))
  if (agent.startsTheServer.by === 'the session')
    await runIn(page, centerTerm(page), agent.startsTheServer.typed(server))
  else {
    await openSessionTerminal(app, page)
    await runIn(page, panelTerm(page), thenLeaveTheShellSoItHoldsNoTabAwake(server))
  }
  await expect.poll(() => listeningPortsOf(page, tabId), { timeout: 30_000 }).toEqual([port])
  return { row, tabId }
}

async function backUnderANewTabId(row: Locator, before: string): Promise<string> {
  let after = ''
  await expect
    .poll(
      async () => {
        const id = await row.getAttribute('data-tab-id')
        const settled = /\bst-(waiting|idle)\b/.test((await row.getAttribute('class')) ?? '')
        after = id && id !== before && settled ? id : ''
        return after
      },
      { timeout: 30_000 }
    )
    .not.toBe('')
  return after
}

test.describe('Workbench + menu: the ports a session’s processes listen on', () => {
  test('WB-T27: a Claude Code session’s + menu says no ports, then lists the server it started, by port with its process on hover, and a click opens it in a web tab', async ({
    app,
    page
  }) => {
    await startSessionIn(page, 'ws-a')
    const tabId = (await wsRows(page, 'ws-a').first().getAttribute('data-tab-id'))!
    await expect((await newTabMenuPorts(page)).locator('.mi.head')).toHaveText('No listening ports')
    await page.keyboard.press('Escape')

    const port = await portFreeOnTheMac()
    await agentShell(page, tabId, 30_000)(servesAFolderOn(port))
    await expect.poll(() => answers(port)).toBe(true)
    await openThePortItLists(app, page, port)
  })

  test('WB-T28: a Codex session lists the server it started, though it left its shell', async ({
    env
  }) => {
    installCodex(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startCodex(page, env)
      const port = await portFreeOnTheMac()
      await runIn(page, centerTerm(page), `/sh ${servesAFolderOn(port)}`)
      await expect.poll(() => answers(port), { timeout: 30_000 }).toBe(true)
      await openThePortItLists(app, page, port)
    } finally {
      await quitAndClose(app)
    }
  })

  test('WB-T29: an Antigravity session’s + menu leaves out the ports agy itself listens on', async ({
    env
  }) => {
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startAgyInWsAAndEndItsFirstTurn(page)
      await expect(workbenchPanel(page)).toBeVisible({ timeout: 30_000 })
      await expect((await newTabMenuPorts(page)).locator('.mi.head')).toHaveText(
        'No listening ports'
      )
    } finally {
      await quitAndClose(app)
    }
  })

  test('WB-T33: after a Koloft restart a session’s ports still list the server started from its Workbench shell before the restart', async ({
    env
  }) => {
    const port = await portFreeOnTheMac()
    try {
      let before = ''
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await startSessionIn(page, 'ws-a')
        before = (await wsRows(page, 'ws-a').first().getAttribute('data-tab-id'))!
        await openSessionTerminal(app, page)
        await runIn(page, panelTerm(page), serverWithPidFile(env, port, serverPidFile(env)))
        await expect.poll(() => listeningPortsOf(page, before), { timeout: 30_000 }).toEqual([port])
        await expect.poll(() => savedTabIds(env)).toContain(before)
      } finally {
        await quitAndClose(app)
      }

      const app2 = await launchApp(env)
      try {
        const page2 = await app2.firstWindow()
        await waitBooted(page2)
        const after = await backUnderANewTabId(wsRows(page2, 'ws-a').first(), before)
        await expect.poll(() => answers(port)).toBe(true)
        await expect.poll(() => listeningPortsOf(page2, after), { timeout: 30_000 }).toEqual([port])
      } finally {
        await quitAndClose(app2)
      }
    } finally {
      stopTheServer(env)
    }
  })

  for (const agent of LOCAL_AGENTS) {
    const by = agent.startsTheServer.by

    test(`WB-T30 (${agent.label}): after a Koloft restart a local ${agent.label} session comes back under a new tab id, and its ports still list the server ${by} started before the restart`, async ({
      env
    }) => {
      test.setTimeout(RESTART_WITH_SERVER_UP_MS)
      installAgentFor(env, agent.label, env.workspaces.a)
      seedSettings(env, { hintsOff: true })
      const port = await portFreeOnTheMac()
      try {
        let before = ''
        const app = await launchApp(env)
        try {
          const page = await app.firstWindow()
          await waitBooted(page)
          before = (await startAServerIn(app, page, env, agent, port)).tabId
          await expect.poll(() => savedTabIds(env), { timeout: 30_000 }).toContain(before)
        } finally {
          await quitAndClose(app)
        }

        const app2 = await launchApp(env)
        try {
          const page2 = await app2.firstWindow()
          await waitBooted(page2)
          const after = await backUnderANewTabId(wsRows(page2, 'ws-a').first(), before)
          await expect.poll(() => answers(port)).toBe(true)
          await expect
            .poll(() => listeningPortsOf(page2, after), { timeout: 30_000 })
            .toEqual([port])
        } finally {
          await quitAndClose(app2)
        }
      } finally {
        stopTheServer(env)
      }
    })

    test(`WB-T32 (${agent.label}): a local ${agent.label} session restarted in its tab comes back under a new tab id, and its ports still list the server ${by} started before the restart`, async ({
      env
    }) => {
      test.setTimeout(RESTART_WITH_SERVER_UP_MS)
      installAgentFor(env, agent.label, env.workspaces.a)
      seedSettings(env, { hintsOff: true })
      const port = await portFreeOnTheMac()
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        const { row, tabId: before } = await startAServerIn(app, page, env, agent, port)
        await triggerRestart(app)
        const after = await backUnderANewTabId(row, before)
        await expect.poll(() => listeningPortsOf(page, after), { timeout: 30_000 }).toEqual([port])
      } finally {
        stopTheServer(env)
        await quitAndClose(app)
      }
    })

    test(`WB-T31 (${agent.label}): a local ${agent.label} session that went to sleep for being idle wakes under a new tab id, and its ports still list the server ${by} started before it slept`, async ({
      env
    }) => {
      test.setTimeout(RESTART_WITH_SERVER_UP_MS)
      installAgentFor(env, agent.label, env.workspaces.a)
      seedSettings(env, { hintsOff: true })
      env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
      env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_SLEEP_MS)
      const port = await portFreeOnTheMac()
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        const { row, tabId: before } = await startAServerIn(app, page, env, agent, port)

        await startSessionIn(page, 'ws-b', newSessionMenuItem(agent.label, 'Claude'))
        await expect
          .poll(
            async () =>
              (await page.evaluate(() => window.api.sessions.list())).some(
                (s) => s.tabId === before && s.alive
              ),
            { timeout: 40_000 }
          )
          .toBe(false)
        await row.click()
        const after = await backUnderANewTabId(row, before)
        await expect.poll(() => listeningPortsOf(page, after), { timeout: 30_000 }).toEqual([port])
      } finally {
        stopTheServer(env)
        await quitAndClose(app)
      }
    })
  }
})
