import fs from 'fs'
import path from 'path'
import type { Page } from '@playwright/test'
import { test, expect, launchApp, withOpenPath } from './helpers/app'
import type { E2EEnv } from './helpers/env'
import {
  centerTerm,
  openSessionTerminal,
  panelTerm,
  processAlive,
  runIn,
  sendShortcut,
  startSessionIn,
  waitBooted,
  waitForCalls,
  waitStartupTurnOver,
  wsRows
} from './helpers/p1'
import {
  BROWSER,
  OVERLAY,
  downloadedFiles,
  dropOpenRequest,
  guestByUrl,
  openTabs,
  overlayUrl,
  pickFromNativeMenus,
  popupPages,
  readExternalOpens,
  readOpenCalls
} from './helpers/browser'
import { openSettings } from './helpers/extensions'
import { startEchoServer } from './helpers/fixtureServer'

async function runningSession(page: Page): Promise<void> {
  await waitBooted(page)
  await startSessionIn(page, 'ws-a')
}

async function overlayShowing(page: Page, env: E2EEnv, url: string): Promise<void> {
  dropOpenRequest(env, { tabId: 'koloft-e2e-closed-tab', url })
  const entry = page.locator(OVERLAY.entry)
  const root = page.locator(OVERLAY.root)
  const onOverlayAnEarlierCaseLeftOpenOrParkedBehindEntry = async (): Promise<boolean> =>
    (await root.isVisible()) || (await entry.isVisible())
  await expect
    .poll(onOverlayAnEarlierCaseLeftOpenOrParkedBehindEntry, { timeout: 60_000 })
    .toBe(true)
  if (!(await root.isVisible())) await entry.click()
  await expect(root).toBeVisible({ timeout: 20_000 })
  await expect.poll(() => overlayUrl(page), { timeout: 30_000 }).toContain(new URL(url).pathname)
}

test.describe("App-level browser overlay: a page no session's Browser can show lands inside Koloft, never in the OS", () => {
  test('BB-02: the island’s `open` still lands in the live session’s Browser', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(180_000)
    const server = await startEchoServer()
    try {
      await runningSession(page)
      await openSessionTerminal(app, page)
      await runIn(page, panelTerm(page), withOpenPath(env, `open '${server.localhostUrl('/a')}'`))

      await expect(page.locator(BROWSER.surface)).toBeVisible({ timeout: 40_000 })
      await guestByUrl(app, `:${server.port}/a`)
      expect(await page.locator(OVERLAY.root).count()).toBe(0)
      expect(await page.locator(OVERLAY.entry).count()).toBe(0)
      expect(readExternalOpens(env)).toEqual([])
    } finally {
      await server.close()
    }
  })

  test('BB-06/09: late opens are taken in the background — toast + ONE unread entry that shows the last page', async ({
    page,
    env
  }) => {
    test.setTimeout(120_000)
    const server = await startEchoServer()
    try {
      dropOpenRequest(env, { tabId: 'koloft-e2e-closed-tab', url: server.localhostUrl('/a') })

      await expect(page.locator(OVERLAY.entryUnread)).toBeVisible({ timeout: 30_000 })
      await expect(page.locator('.toast')).toBeVisible({ timeout: 5_000 })
      expect(await page.locator(OVERLAY.root).count()).toBe(0)
      expect(server.count('/a')).toBe(0)
      expect(readExternalOpens(env)).toEqual([])

      dropOpenRequest(env, { tabId: 'koloft-e2e-closed-tab-2', url: server.localhostUrl('/b') })
      await expect(page.locator(OVERLAY.entry)).toHaveCount(1)
      await expect(page.locator(OVERLAY.entryUnread)).toHaveCount(1)

      await page.locator(OVERLAY.entry).click()
      await expect(page.locator(OVERLAY.root)).toBeVisible({ timeout: 20_000 })
      await expect.poll(() => overlayUrl(page), { timeout: 30_000 }).toContain('/b')
      await expect.poll(() => server.count('/b'), { timeout: 30_000 }).toBeGreaterThan(0)
      await expect(page.locator(OVERLAY.entryUnread)).toHaveCount(0)
    } finally {
      await server.close()
    }
  })

  // PLATFORM§6
  test('a page already waiting when Koloft starts is never swallowed, though the startup sweep hands it over before the renderer listens', async ({
    env
  }) => {
    test.setTimeout(180_000)
    const server = await startEchoServer()
    const started = await launchApp(env)
    try {
      const host = await started.firstWindow()
      dropOpenRequest(env, { tabId: 'koloft-e2e-closed-tab', url: server.localhostUrl('/a') })
      await host.waitForLoadState('domcontentloaded')

      await expect(host.locator(OVERLAY.entryUnread)).toBeVisible({ timeout: 40_000 })
      expect(readExternalOpens(env)).toEqual([])
      await host.locator(OVERLAY.entry).click()
      await expect(host.locator(OVERLAY.root)).toBeVisible({ timeout: 20_000 })
      await expect.poll(() => server.count('/a'), { timeout: 30_000 }).toBeGreaterThan(0)
    } finally {
      await started.close().catch(() => {})
      await server.close()
    }
  })

  test('BB-10: Settings→About’s releases link opens IN Koloft, over Settings; Esc closes only it', async ({
    env
  }) => {
    test.setTimeout(180_000)
    const server = await startEchoServer()
    env.launchEnv.KOLOFT_RELEASES_URL = server.url('/a')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await openSettings(page)
      await page.locator('.set-ni', { hasText: 'About' }).click()
      await page.getByRole('button', { name: /Open releases page/ }).click()

      await expect(page.locator(OVERLAY.root)).toBeVisible({ timeout: 30_000 })
      await expect.poll(() => overlayUrl(page), { timeout: 30_000 }).toContain('/a')
      expect(readExternalOpens(env)).toEqual([])

      await page.keyboard.press('Escape')
      await expect(page.locator(OVERLAY.root)).toHaveCount(0)
      await expect(page.locator('.modal').first()).toBeVisible()
    } finally {
      await app.close().catch(() => {})
      await server.close()
    }
  })

  test('BB-11: the update modal’s View release opens the cached page in the overlay', async ({
    env
  }) => {
    test.setTimeout(180_000)
    const server = await startEchoServer()
    const fixture = path.join(env.home, 'update-fixture.json')
    fs.writeFileSync(fixture, '[]')
    env.launchEnv.KOLOFT_UPDATE_FIXTURE = fixture
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      // PLATFORM§4
      const running = await app.evaluate(({ app }) => app.getVersion())
      const m = running.match(/^(\d+)\.(\d+)\.(\d+)/)
      if (!m) throw new Error(`cannot parse version: ${running}`)
      const next = `${m[1]}.${m[2]}.${Number(m[3]) + 1}`
      fs.writeFileSync(
        fixture,
        JSON.stringify([
          {
            tag_name: `v${next}`,
            name: `Koloft v${next}`,
            body: '## What’s Changed\n\n- something\n',
            html_url: server.url('/b'),
            draft: false,
            prerelease: false,
            assets: [
              {
                name: `Koloft-${next}-arm64.dmg`,
                browser_download_url: 'https://example.invalid/Koloft.dmg'
              }
            ]
          }
        ])
      )
      await page.waitForFunction(
        () =>
          (window as unknown as { __koloftShortcutsReady?: boolean }).__koloftShortcutsReady ===
          true,
        undefined,
        { timeout: 20_000 }
      )
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.webContents.send('shortcut:check-update')
      })
      await page.locator('.update-modal').waitFor({ state: 'visible', timeout: 30_000 })
      await page.getByRole('button', { name: /View release/ }).click()

      await expect(page.locator(OVERLAY.root)).toBeVisible({ timeout: 30_000 })
      await expect.poll(() => overlayUrl(page), { timeout: 30_000 }).toContain('/b')
      expect(readExternalOpens(env)).toEqual([])
    } finally {
      await app.close().catch(() => {})
      await server.close()
    }
  })

  test('BB-12: ↗ hands the overlay’s page to the system browser — exactly once', async ({
    page,
    env
  }) => {
    test.setTimeout(120_000)
    const server = await startEchoServer()
    try {
      const url = server.localhostUrl('/a')
      await overlayShowing(page, env, url)
      await page.locator(OVERLAY.external).click()

      await expect
        .poll(() => [...readExternalOpens(env), ...readOpenCalls(env)], { timeout: 20_000 })
        .toEqual([url])
    } finally {
      await server.close()
    }
  })

  test('BB-13: a second landing replaces the page; Back returns to the first', async ({
    page,
    env
  }) => {
    test.setTimeout(120_000)
    const server = await startEchoServer()
    try {
      await overlayShowing(page, env, server.localhostUrl('/a'))
      dropOpenRequest(env, { tabId: 'koloft-e2e-closed-tab-2', url: server.localhostUrl('/b') })
      await expect.poll(() => overlayUrl(page), { timeout: 30_000 }).toContain('/b')
      await expect(page.locator(OVERLAY.root)).toHaveCount(1)

      await page.locator(OVERLAY.back).click()
      await expect.poll(() => overlayUrl(page), { timeout: 30_000 }).toContain('/a')
    } finally {
      await server.close()
    }
  })

  test('BB-14: window.open inside the overlay, also one opened empty and given its address after, navigates in place, never into a strip', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(180_000)
    const server = await startEchoServer()
    try {
      await runningSession(page)
      await overlayShowing(page, env, server.url('/popup?target=/next'))
      const guest = await guestByUrl(app, '/popup')
      await guest.locator('#open-popup').click()

      await expect.poll(() => overlayUrl(page), { timeout: 30_000 }).toBe(server.url('/next'))
      await guest.evaluate((to) => {
        window.open('')!.location.href = to
      }, server.url('/b'))
      await expect.poll(() => overlayUrl(page), { timeout: 30_000 }).toBe(server.url('/b'))
      expect(await page.locator(OVERLAY.root).count()).toBe(1)
      expect(await openTabs(page).count()).toBe(0)
      await expect.poll(() => popupPages(app)).toEqual([])
      expect(readExternalOpens(env)).toEqual([])
    } finally {
      await server.close()
    }
  })

  test('a link to a report an overlay page made itself is refused on a ⌘-click and on a middle-click, and its right-click menu has no Open Link in New Tab', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(180_000)
    const server = await startEchoServer()
    try {
      await runningSession(page)
      const url = server.page(
        '/links-reports',
        '<!doctype html><title>links reports</title><a id="command">1</a> <a id="middle">2</a><script>' +
          'for (const a of document.querySelectorAll("a"))' +
          ' a.href = URL.createObjectURL(new Blob([a.id], { type: "text/html" }))' +
          '</script>'
      )
      await overlayShowing(page, env, url)
      const guest = await guestByUrl(app, '/links-reports')
      const refused = async (id: string): Promise<void> => {
        const report = await guest.locator(id).evaluate((a) => (a as HTMLAnchorElement).href)
        expect(report).toMatch(/^blob:/)
        await expect(page.locator('.toast')).toContainText(`Blocked: ${report}`)
      }

      await guest.click('#command', { modifiers: ['Meta'] })
      await refused('#command')
      await guest.click('#middle', { button: 'middle' })
      await refused('#middle')

      const menu = await pickFromNativeMenus(app, 'Open Link in New Tab')
      await guest.click('#command', { button: 'right' })
      await expect.poll(menu).toEqual(['Copy Link'])

      expect(await overlayUrl(page)).toBe(url)
      expect(await openTabs(page).count()).toBe(0)
      expect(await popupPages(app)).toEqual([])
    } finally {
      await server.close()
    }
  })

  test('BB-15: an overlay page’s alert is answered on the overlay’s own modal', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(120_000)
    const server = await startEchoServer()
    try {
      await overlayShowing(page, env, server.url('/dialogs'))
      const guest = await guestByUrl(app, '/dialogs')
      void guest.locator('#do-alert').click()

      await expect(page.locator(OVERLAY.modal)).toBeVisible({ timeout: 30_000 })
      expect(await page.locator(BROWSER.modal).count()).toBe(1)
      await page.locator(OVERLAY.modal).getByRole('button', { name: 'OK' }).click()
      await expect(guest.locator('#result')).toHaveText('alert-returned', { timeout: 20_000 })
    } finally {
      await server.close()
    }
  })

  test('BB-19: an overlay page’s alert and confirm take the keys at once: Enter answers the focused button, and Esc cancels without closing the overlay', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(120_000)
    const server = await startEchoServer()
    try {
      await overlayShowing(page, env, server.url('/dialogs'))
      const guest = await guestByUrl(app, '/dialogs')
      const modal = page.locator(OVERLAY.modal)
      const result = guest.locator('#result')

      void guest.locator('#do-confirm').click()
      await expect(modal.getByRole('button', { name: 'Cancel' })).toBeFocused({ timeout: 30_000 })
      await page.keyboard.press('Enter')
      await expect(result).toHaveText('confirm:false', { timeout: 20_000 })

      void guest.locator('#do-alert').click()
      await expect(modal.getByRole('button', { name: 'OK' })).toBeFocused({ timeout: 30_000 })
      await page.keyboard.press('Enter')
      await expect(result).toHaveText('alert-returned', { timeout: 20_000 })

      void guest.locator('#do-confirm').click()
      await expect(modal.getByRole('button', { name: 'Cancel' })).toBeFocused({ timeout: 30_000 })
      await page.keyboard.press('Escape')
      await expect(result).toHaveText('confirm:false', { timeout: 20_000 })
      await expect(page.locator(BROWSER.modal)).toHaveCount(0)
      await expect(page.locator(OVERLAY.root)).toBeVisible()
    } finally {
      await server.close()
    }
  })

  test('⌘W, also while the owner types in the overlay page’s prompt box, and Close Tab close the overlay and never close or ask about the working session under it; with no overlay ⌘W asks to close that session for good again', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(300_000)
    const BUSY_LONGER_THAN_THIS_CASE_MS = 600_000
    fs.writeFileSync(
      path.join(env.home, 'fake-claude-busy-ms'),
      String(BUSY_LONGER_THAN_THIS_CASE_MS)
    )
    const server = await startEchoServer()
    try {
      await runningSession(page)
      const [session] = await waitForCalls(env, 1)
      await waitStartupTurnOver(page, 'ws-a')
      await runIn(page, centerTerm(page), '/busy')
      const row = wsRows(page, 'ws-a')
      await expect(row).toHaveClass(/\bst-working\b/, { timeout: 30_000 })

      const box = page.locator(OVERLAY.modal)
      const closeForGoodQuestion = page.locator('.modal', { hasText: 'Close session for good?' })
      const eitherCloseQuestion = page.locator('.modal', {
        hasText: /Close session for good\?|Close running session\?/
      })
      const promptShownBy = async (pageUrl: string): Promise<Page> => {
        await overlayShowing(page, env, server.url(pageUrl))
        const guest = await guestByUrl(app, pageUrl)
        await expect(guest.locator('#do-prompt')).toBeVisible({ timeout: 20_000 })
        await guest.evaluate(() => {
          setTimeout(() => document.querySelector<HTMLElement>('#do-prompt')!.click())
        })
        await expect(box.locator('input')).toBeFocused({ timeout: 30_000 })
        return guest
      }
      const takesOnlyTheOverlay = async (channel: string): Promise<void> => {
        await sendShortcut(app, channel)
        await expect
          .poll(
            async () => ({
              overlays: await page.locator(OVERLAY.root).count(),
              pageBoxes: await box.count(),
              closeSessionQuestions: await eitherCloseQuestion.count()
            }),
            { timeout: 15_000 }
          )
          .toEqual({ overlays: 0, pageBoxes: 0, closeSessionQuestions: 0 })
        await expect(row).toHaveClass(/\bactive\b/)
        await expect(row).toHaveClass(/\bst-working\b/)
        expect(processAlive(session.pid)).toBe(true)
      }

      await promptShownBy('/dialogs?box=left-open')
      await page.keyboard.type('half an answer')
      await expect(box.locator('input')).toHaveValue('half an answer')
      await takesOnlyTheOverlay('shortcut:close-session')

      const guest = await promptShownBy('/dialogs?box=answered')
      await page.keyboard.type('whole answer')
      await page.keyboard.press('Enter')
      await expect(guest.locator('#result')).toHaveText('prompt:whole answer', { timeout: 20_000 })
      await takesOnlyTheOverlay('shortcut:close-tab')

      await centerTerm(page).click()
      await sendShortcut(app, 'shortcut:close-session')
      await expect(closeForGoodQuestion).toBeVisible({ timeout: 15_000 })
    } finally {
      await server.close()
    }
  })

  test('BB-16: page permissions in the overlay are refused, with no prompt bar', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(120_000)
    const server = await startEchoServer()
    try {
      await overlayShowing(page, env, server.url('/permission'))
      const guest = await guestByUrl(app, '/permission')

      await guest.locator('#ask-mic').click()
      await expect(guest.locator('#mic')).toHaveText('denied:NotAllowedError', { timeout: 30_000 })
      await guest.locator('#ask-notify').click()
      await expect(guest.locator('#notify')).toHaveText('denied', { timeout: 30_000 })
      expect(await page.locator(BROWSER.permissionBar).count()).toBe(0)
    } finally {
      await server.close()
    }
  })

  test('BB-17: a download from the overlay lands in Koloft’s download dir', async ({
    page,
    env
  }) => {
    test.setTimeout(120_000)
    const server = await startEchoServer()
    try {
      await overlayShowing(page, env, server.url('/a'))
      dropOpenRequest(env, {
        tabId: 'koloft-e2e-closed-tab-2',
        url: server.url('/download?name=overlay.txt')
      })

      await expect.poll(() => downloadedFiles(env), { timeout: 40_000 }).toContain('overlay.txt')
      expect(readExternalOpens(env)).toEqual([])
    } finally {
      await server.close()
    }
  })

  test('BB-18: a mailto: link in the overlay is handed to the OS', async ({ app, page, env }) => {
    test.setTimeout(120_000)
    const server = await startEchoServer()
    try {
      await overlayShowing(page, env, server.url('/link?href=mailto:someone@example.com'))
      const guest = await guestByUrl(app, '/link')
      await guest.locator('#link').click()

      await expect
        .poll(() => readExternalOpens(env).join('\n'), { timeout: 30_000 })
        .toContain('mailto:someone@example.com')
    } finally {
      await server.close()
    }
  })

  test('BB-67: a confirmation layer sits ABOVE the overlay and takes the click', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(120_000)
    const server = await startEchoServer()
    try {
      await overlayShowing(page, env, server.url('/a'))
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.webContents.send('ext:permission-request', {
          kind: 'permission',
          id: 'koloft-e2e-ask',
          name: 'Koloft probe',
          permissions: ['tabs'],
          origins: []
        })
      })

      const confirm = page.locator('.ext-confirm')
      await expect(confirm).toBeVisible({ timeout: 20_000 })
      const box = await confirm.boundingBox()
      expect(box).not.toBeNull()
      const onTop = await page.evaluate(
        ({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.ext-confirm'),
        { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
      )
      expect(onTop).toBe(true)
      await expect(page.locator(OVERLAY.root)).toBeVisible()
    } finally {
      await server.close()
    }
  })
})
