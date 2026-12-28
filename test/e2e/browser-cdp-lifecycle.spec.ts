import path from 'path'
import type { Browser, ElectronApplication, Page } from '@playwright/test'
import { test, expect } from './helpers/app'
import type { E2EEnv } from './helpers/env'
import {
  clickAppMenuItem,
  killSession,
  processAlive,
  startSessionIn,
  waitBooted,
  waitForCalls,
  waitStartupTurnOver,
  wsRows
} from './helpers/p1'
import {
  BROWSER,
  BROWSER_MENU_IDS,
  cdpEndpointOf,
  cdpRefusal,
  connectCdp,
  guestByUrl,
  openBrowser,
  openTabs,
  openViaAgent,
  pictureCentre,
  tabTitles,
  windowStates
} from './helpers/browser'
import { openPluginPage } from './helpers/extensions'
import { startEchoServer } from './helpers/fixtureServer'

test.describe('CDP client lifecycle: the user always wins, and a connected client is always told', () => {
  const endpointOf = cdpEndpointOf

  async function session(page: Page, env: E2EEnv, ws: string): Promise<string> {
    await waitBooted(page)
    await startSessionIn(page, ws)
    return await endpointOf(env)
  }

  const connect = connectCdp

  async function guestGrips(
    app: ElectronApplication
  ): Promise<{ url: string; devtools: boolean; attached: boolean }[]> {
    return app.evaluate(({ webContents }) =>
      webContents
        .getAllWebContents()
        .filter((w) => w.getType() === 'webview')
        .map((w) => ({
          url: w.getURL(),
          devtools: w.isDevToolsOpened(),
          attached: w.debugger.isAttached()
        }))
    )
  }

  // PLATFORM§16
  test('BB-50: DevTools open on a tab does not lock the agent out of it', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(300_000)
    const server = await startEchoServer()
    try {
      const url = await session(page, env, 'ws-a')
      await openViaAgent(page, server.page('/guarded', '<title>Guarded</title><body>g</body>'))
      await openBrowser(page)
      await guestByUrl(app, '/guarded')
      await page.locator(BROWSER.tabActive).click()
      await clickAppMenuItem(app, page, BROWSER_MENU_IDS.devtools)
      await expect
        .poll(async () => (await guestGrips(app)).some((g) => g.devtools), { timeout: 30_000 })
        .toBe(true)

      const browser = await connect(page, url)
      try {
        const seen = browser.contexts()[0].pages()
        expect(seen.length).toBeGreaterThanOrEqual(1)
        const guarded = seen.find((p) => p.url().includes('/guarded'))
        expect(guarded).toBeTruthy()
        expect(await guarded!.title()).toBe('Guarded')

        const grips = (await guestGrips(app)).filter((g) => g.url.includes('/guarded'))
        expect(grips).toHaveLength(1)
        expect(grips[0]).toMatchObject({ devtools: true, attached: true })
      } finally {
        await browser.close().catch(() => {})
      }
    } finally {
      await server.close()
    }
  })

  // PLATFORM§16
  test('BB-51: opening DevTools on a driven page takes it from neither side', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(300_000)
    const server = await startEchoServer()
    try {
      const url = await session(page, env, 'ws-a')
      const browser = await connect(page, url)
      try {
        const ctx = browser.contexts()[0]
        const driven = await ctx.newPage()
        await driven.goto(server.page('/driven', '<title>Driven</title><body>d</body>'))
        expect(await driven.title()).toBe('Driven')

        await openBrowser(page)
        await openTabs(page).first().click()
        await expect(page.locator(BROWSER.tabActive)).toHaveCount(1, { timeout: 30_000 })
        await clickAppMenuItem(app, page, BROWSER_MENU_IDS.devtools)
        await expect
          .poll(async () => (await guestGrips(app)).some((g) => g.devtools), { timeout: 30_000 })
          .toBe(true)

        await driven.goto(server.page('/after', '<title>After</title><body>a</body>'))
        expect(await driven.title()).toBe('After')
        expect(browser.isConnected()).toBe(true)

        await expect(page.locator(BROWSER.drivenTab)).toHaveCount(1, { timeout: 30_000 })
      } finally {
        await browser.close().catch(() => {})
      }
    } finally {
      await server.close()
    }
  })

  test('BB-23: turning browser control off drops the live connection at once, not at its next command', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(240_000)
    const url = await session(page, env, 'ws-a')
    const browser = await connect(page, url)
    const closed = new Promise<void>((r) => browser.on('disconnected', () => r()))
    try {
      await browser.contexts()[0].newPage()

      await openPluginPage(page, 'Browser control')
      await page
        .locator('.set-row', { hasText: 'Let agents drive this Browser' })
        .locator('button[role="switch"], input[type="checkbox"], .switch')
        .first()
        .click()

      await closed
      expect(browser.isConnected()).toBe(false)
    } finally {
      await browser.close().catch(() => {})
    }
  })

  test('BB-30: a client sees only its own session’s tabs', async ({ app, page, env }) => {
    test.setTimeout(300_000)
    await withTwoSessions(page, env, async (a, b) => {
      const clientA = await connect(page, a)
      const clientB = await connect(page, b)
      try {
        const pageA = await clientA.contexts()[0].newPage()
        await pageA.goto('about:blank#a-only')
        const pageB = await clientB.contexts()[0].newPage()
        await pageB.goto('about:blank#b-only')

        const urlsA = clientA
          .contexts()[0]
          .pages()
          .map((p) => p.url())
          .join(' ')
        const urlsB = clientB
          .contexts()[0]
          .pages()
          .map((p) => p.url())
          .join(' ')
        expect(urlsA).toContain('a-only')
        expect(urlsA).not.toContain('b-only')
        expect(urlsB).toContain('b-only')
        expect(urlsB).not.toContain('a-only')
      } finally {
        await clientA.close()
        await clientB.close()
      }
    })
  })

  test('a page that a session’s agent opens from a link or window.open, also one opened empty and given its address after or a report the page made itself, lands in that session’s Workbench as one tab that talks to the page that opened it and that the agent can use, take a picture of and reload, not in the session on screen and not in a window', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(300_000)
    const server = await startEchoServer()
    try {
      await withTwoSessions(page, env, async (a) => {
        const clientA = await connect(page, a)
        try {
          const ctx = clientA.contexts()[0]
          const opener = await ctx.newPage()
          const blank = server.page('/pop-blank', '<title>PopBlank</title>b')
          const win = server.page(
            '/pop-win',
            '<title>PopWin</title><body style="background:rgb(200,10,10)"><script>' +
              'opener.postMessage("PopWin is here", "*")</script>'
          )
          const later = server.page(
            '/pop-later',
            `<title>PopLater</title><button onclick="this.textContent = 'pressed'">press</button>`
          )
          const sized = server.page('/pop-sized', '<title>PopSized</title>s')
          const openerUrl = server.page(
            '/opener',
            `<title>Opener</title><a id="blank" target="_blank" href="${blank}">blank</a>` +
              `<button id="win" onclick="window.popped = window.open('${win}')">win</button><p id="heard"></p>` +
              '<button id="later">later</button><button id="sized">sized</button><button id="made">made</button><script>' +
              'document.getElementById("made").onclick = () => { window.open(URL.createObjectURL(' +
              'new Blob(["<title>PopMade</title><h1>made by the page</h1>"], { type: "text/html" }))) };' +
              'addEventListener("message", (e) => { document.getElementById("heard").textContent = e.data });' +
              `document.getElementById("later").onclick = () => { const w = window.open(""); w.location = "${later}" };` +
              'document.getElementById("sized").onclick = () => {' +
              'const w = window.open("", "_blank", "width=400,height=300"); w.document.write("Loading");' +
              `w.location.href = "${sized}" }</script>`
          )
          await opener.goto(openerUrl)
          const windowsBefore = (await windowStates(app)).length
          for (const id of ['blank', 'win', 'later', 'sized']) await opener.click(`#${id}`)

          await expect
            .poll(
              () =>
                ctx
                  .pages()
                  .map((p) => p.url())
                  .sort(),
              { timeout: 30_000 }
            )
            .toEqual([openerUrl, blank, win, later, sized].sort())
          const operated = ctx
            .pages()
            .find((p) => p.url() === later)!
            .locator('button')
          await operated.click()
          await expect(operated).toHaveText('pressed')
          for (const opened of ['/pop-blank', '/pop-win', '/pop-later', '/pop-sized'])
            expect(server.count(opened), opened).toBe(1)

          await opener.click('#made')
          const made = (): Page | undefined => ctx.pages().find((p) => /^blob:/.test(p.url()))
          await expect.poll(() => !!made(), { timeout: 30_000 }).toBe(true)
          await expect(made()!.locator('h1')).toHaveText('made by the page')

          await expect(opener.locator('#heard')).toHaveText('PopWin is here')
          const winPage = ctx.pages().find((p) => p.url() === win)!
          const picture = path.join(env.home, 'popup.png')
          await winPage.screenshot({ path: picture })
          const [red, green, blue] = await pictureCentre(app, picture)
          expect(red).toBeGreaterThan(150)
          expect(Math.max(green, blue)).toBeLessThan(80)
          await winPage.reload()
          expect(server.count('/pop-win')).toBe(2)
          expect(await winPage.title()).toBe('PopWin')
          expect(
            await opener.evaluate(() => (window as unknown as { popped: Window }).popped.closed)
          ).toBe(false)
          expect((await windowStates(app)).length).toBe(windowsBefore)
          await expect(wsRows(page, 'ws-b').first()).toHaveClass(/\bactive\b/)
          await openBrowser(page)
          await expect(openTabs(page)).toHaveCount(0)

          await wsRows(page, 'ws-a').first().click()
          await expect
            .poll(() => tabTitles(page), { timeout: 30_000 })
            .toEqual(
              expect.arrayContaining([
                'Opener',
                'PopBlank',
                'PopWin',
                'PopLater',
                'PopSized',
                'PopMade'
              ])
            )
          await expect(openTabs(page)).toHaveCount(6)
        } finally {
          await clientA.close()
        }
      })
    } finally {
      await server.close()
    }
  })

  test('BB-62: the user can close a driven tab; the client is told, and its next command errors instead of hanging', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(240_000)
    const server = await startEchoServer()
    try {
      const url = await session(page, env, 'ws-a')
      const browser = await connect(page, url)
      try {
        const p = await browser.contexts()[0].newPage()
        await p.goto(server.url('/a'))
        await openBrowser(page)
        await expect(openTabs(page)).toHaveCount(1, { timeout: 30_000 })

        const gone = new Promise<void>((r) => p.on('close', () => r()))
        await page.locator(BROWSER.tabClose).first().click()

        await gone
        await expect(openTabs(page)).toHaveCount(0, { timeout: 30_000 })
        expect(browser.isConnected()).toBe(true)
        await expect(p.title()).rejects.toThrow()
      } finally {
        await browser.close().catch(() => {})
      }
    } finally {
      await server.close()
    }
  })

  test('BB-49: closing the Koloft tab closes its endpoint for good', async ({ app, page, env }) => {
    test.setTimeout(240_000)
    const url = await session(page, env, 'ws-a')
    await waitStartupTurnOver(page, 'ws-a')
    const browser = await connect(page, url)
    const closed = new Promise<void>((r) => browser.on('disconnected', () => r()))
    try {
      await browser.contexts()[0].newPage()
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.webContents.send('shortcut:close-tab')
      })

      await closed
      expect(await cdpRefusal(url)).toEqual({ code: 1008, reason: 'unknown endpoint' })
    } finally {
      await browser.close().catch(() => {})
    }
  })

  async function withTwoSessions(
    page: Page,
    env: E2EEnv,
    fn: (a: string, b: string) => Promise<void>
  ): Promise<void> {
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    const a = await endpointOf(env)

    await startSessionIn(page, 'ws-b')
    const b = await endpointOf(env)
    expect(b).not.toBe(a)

    await fn(a, b)
  }
})
