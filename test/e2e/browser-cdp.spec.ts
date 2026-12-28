import fs from 'fs'
import { chromium, type Browser, type ElectronApplication, type Page } from '@playwright/test'
import { test, expect } from './helpers/app'
import type { E2EEnv } from './helpers/env'
import {
  centerTerm,
  openSessionTerminal,
  panelTerm,
  runIn,
  sendShortcut,
  startSessionIn,
  waitBooted,
  writeTo,
  wsRows
} from './helpers/p1'
import {
  BROWSER,
  activeSurface,
  activeTab,
  addressValue,
  cdpEndpointOf,
  cdpRefusal,
  closeBrowser,
  connectCdp,
  countHandBacksInTheWindow,
  globeIcon,
  guestByUrl,
  inputMethodIn,
  newWebTab,
  openBrowser,
  openTabs,
  pinnedTab,
  tabByTitle,
  typeInAddressBar
} from './helpers/browser'
import { startEchoServer, type FixtureServer } from './helpers/fixtureServer'
import { CH } from '../../src/shared/ipcChannels'
import { BROWSER_PARTITION } from '../../src/shared/types'

// CC§12
const FOCUS_REPORTS_ON = '\x1b[?1004h'
const REPORT_FOCUS_LOST = '\x1b[O'
const REPORT_FOCUS_GOT = '\x1b[I'
const TIME_FOR_A_COMMAND_NOT_HELD_TO_COME_BACK_MS = 3_000
const TIME_FOR_WHAT_A_PAGE_SENDS_TO_REACH_MAIN_MS = 500
const A_REQUEST_LEFT_HANGING_IS_GIVEN_UP_AFTER_MS = 10_000
// PLATFORM§16
const RESTARTS_THAT_CATCH_A_HANG_THAT_NOW_AND_THEN_DOES_NOT_HAPPEN = 4

test.describe('CDP relay driven by a real Playwright client over the endpoint Koloft injects into the launch env', () => {
  async function drivenSession(page: Page, env: E2EEnv): Promise<string> {
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    return await cdpEndpointOf(env)
  }

  const connect = connectCdp

  function cdpTranscript(env: E2EEnv): string {
    const file = `${env.home}/cdp-log.txt`
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  }

  async function withServer<T>(fn: (server: FixtureServer) => Promise<T>): Promise<T> {
    const server = await startEchoServer()
    try {
      return await fn(server)
    } finally {
      await server.close()
    }
  }

  test('BB-22/24/25: the endpoint is in the launch env, on loopback only, and an unknown path is refused', async ({
    page,
    env
  }) => {
    test.setTimeout(180_000)
    const url = await drivenSession(page, env)
    const { readCalls } = await import('./helpers/p1')
    const call = readCalls(env).at(-1)
    expect(call?.playwrightMcpEndpoint).toBe(url)
    expect(call?.cdpEndpoint).toBe(url)

    const port = new URL(url).port
    const { execFileSync } = await import('child_process')
    const listeners = execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN'], {
      encoding: 'utf8'
    })
    expect(listeners).toContain('127.0.0.1')
    expect(listeners).not.toMatch(/\*:\d+ \(LISTEN\)/)

    const wrong = url.replace(/\/cdp\/[a-f0-9]{32}$/, `/cdp/${'0'.repeat(32)}`)
    expect(await cdpRefusal(wrong)).toEqual({ code: 1008, reason: 'unknown endpoint' })
  })

  test('BB-22/D9: a shell in a terminal tab, the one pty with no agent in it, gets no endpoint', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(180_000)
    await drivenSession(page, env)
    await openSessionTerminal(app, page)
    await runIn(page, panelTerm(page), 'echo "[cdp]${KOLOFT_BROWSER_CDP:-none}[/cdp]"')

    await expect(panelTerm(page)).toContainText('[cdp]none[/cdp]', { timeout: 30_000 })
  })

  test('BB-26/45: a second client and a second context are refused; the first client keeps working', async ({
    page,
    env
  }) => {
    test.setTimeout(180_000)
    const url = await drivenSession(page, env)
    let first: Browser
    try {
      first = await connect(page, url)
    } catch (e) {
      console.log('CDP transcript:\n' + cdpTranscript(env))
      throw e
    }
    try {
      expect(first.version()).toMatch(/^\d+\.\d+\.\d+\.\d+$/)
      const secondWithRejectionCaughtAtCreation = chromium.connectOverCDP(url).then(
        () => null,
        (e: Error) => e
      )
      expect(await secondWithRejectionCaughtAtCreation).toBeInstanceOf(Error)
      await expect(first.newContext()).rejects.toThrow()
      expect(first.contexts()).toHaveLength(1)
      const p = await first.contexts()[0].newPage()
      expect(await p.evaluate('1 + 1')).toBe(2)
    } finally {
      await first.close()
    }
  })

  test('BB-34/35/37/54: a client’s pages are marked background tabs; close() closes one; the mark goes with the client', async ({
    page,
    env
  }) => {
    test.setTimeout(180_000)
    const url = await drivenSession(page, env)
    await closeBrowser(page)
    const browser = await connect(page, url)
    try {
      const ctx = browser.contexts()[0]
      const a = await ctx.newPage()
      const b = await ctx.newPage()
      expect(a).not.toBe(b)

      expect(await activeSurface(page)).toBeNull()
      await expect(globeIcon(page)).not.toHaveClass(/\bon\b/)

      await openBrowser(page)
      await expect(openTabs(page)).toHaveCount(2, { timeout: 30_000 })
      await expect(pinnedTab(page)).toHaveClass(/\bon\b/)
      await expect(page.locator(BROWSER.drivenTab)).toHaveCount(2, { timeout: 30_000 })
      await expect(page.locator(BROWSER.drivenBadge)).toBeVisible()

      await b.close()
      await expect(openTabs(page)).toHaveCount(1, { timeout: 30_000 })
    } finally {
      await browser.close()
    }
    await expect(page.locator(BROWSER.drivenTab)).toHaveCount(0, { timeout: 30_000 })
  })

  // PLATFORM§9
  test('BB-42/43: with the column closed a screenshot has pixels, a click lands, and the stage takes none of the user’s clicks', async ({
    page,
    env
  }) => {
    test.setTimeout(240_000)
    await withServer(async (server) => {
      const url = await drivenSession(page, env)
      await closeBrowser(page)
      const browser = await connect(page, url)
      try {
        const p = await browser.contexts()[0].newPage()
        await p.goto(
          server.page(
            '/click',
            '<body style="margin:0;background:#f00"><button id="b">hit</button><div id="out">idle</div>' +
              '<script>document.getElementById("b").onclick=function(){' +
              'document.getElementById("out").textContent="clicked"}</script>'
          )
        )
        expect(await activeSurface(page)).toBeNull()

        const shot = await p.screenshot({ timeout: 30_000 })
        expect(shot.length).toBeGreaterThan(500)
        const blank = await browser.contexts()[0].newPage()
        const blankShot = await blank.screenshot({ timeout: 30_000 })
        expect(Buffer.compare(shot, blankShot)).not.toBe(0)

        await p.click('#b')
        expect(await p.textContent('#out')).toBe('clicked')

        await page.waitForTimeout(1000)
        const hit = await page.evaluate(() => {
          const guest = document.querySelector('webview')
          if (!guest) return { staged: false, at: 'no guest' }
          const r = guest.getBoundingClientRect()
          if (r.width < 100 || r.height < 100) return { staged: false, at: 'no stage' }
          const el = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
          return {
            staged: true,
            at: el ? el.tagName.toLowerCase() : 'nothing',
            inColumn: !!el?.closest('.wb-col')
          }
        })
        expect(hit.staged).toBe(true)
        expect(hit.at).not.toBe('webview')
        expect(hit.inColumn).toBe(false)
      } finally {
        await browser.close().catch(() => {})
      }
    })
  })

  // PLATFORM§16 PLATFORM§10
  test('input through the relay lands in the driven page, and in a cross-origin iframe of it, and never takes the user’s keys: no focus move is heard in the window, not even the terminal handing its input method back to itself through a hidden field, and a program that asked for focus reports gets none', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(240_000)
    type Main = typeof globalThis & { __sentToTheProgram: string[] }
    type Watched = Window & { __focusMovesHeard: string[] }
    const sentToTheProgram = (): Promise<string> =>
      app.evaluate(() => (globalThis as Main).__sentToTheProgram.join(''))
    await withServer(async (server) => {
      const url = await drivenSession(page, env)
      const tabId = (await wsRows(page, 'ws-a').first().getAttribute('data-tab-id')) ?? ''
      const browser = await connect(page, url)
      try {
        const p = await browser.contexts()[0].newPage()
        await p.goto(
          server.page(
            '/typed',
            '<title>Typed</title><body><form id="f"><input id="name"><button type="submit">go</button></form>' +
              '<b id="out">nothing</b><script>document.getElementById("f").addEventListener("submit",function(e){' +
              'e.preventDefault();document.getElementById("out").textContent="got "+document.getElementById("name").value})' +
              '</script></body>'
          )
        )
        await centerTerm(page).click()
        await expect
          .poll(() => page.evaluate(() => document.activeElement?.className ?? ''))
          .toContain('xterm-helper-textarea')

        await app.evaluate(
          ({ ipcMain }, [channel, id]) => {
            const g = globalThis as Main
            g.__sentToTheProgram = []
            ipcMain.on(channel, (_e, tab: string, data: string) => {
              if (tab === id) g.__sentToTheProgram.push(data)
            })
          },
          [CH.terminal.write, tabId] as const
        )
        await writeTo(page, tabId, FOCUS_REPORTS_ON)
        await page.evaluate(() => (document.activeElement as HTMLElement).blur())
        await centerTerm(page).click()
        await expect
          .poll(async () =>
            (await sentToTheProgram()).endsWith(REPORT_FOCUS_LOST + REPORT_FOCUS_GOT)
          )
          .toBe(true)
        await app.evaluate(() => {
          ;(globalThis as Main).__sentToTheProgram.length = 0
        })

        const handBacks = await countHandBacksInTheWindow(page)
        await page.evaluate(() => {
          const w = window as unknown as Watched
          w.__focusMovesHeard = []
          for (const type of ['focusin', 'focusout', 'focus', 'blur'])
            document.addEventListener(type, () => w.__focusMovesHeard.push(type), true)
        })

        await p.fill('#name', 'Kolof')
        await p.keyboard.type('t!')
        await p.keyboard.press('Backspace')
        await p.keyboard.press('Enter')
        expect(await p.textContent('#out')).toBe('got Koloft')
        await p.fill('#name', 'Again')
        await p.click('button')
        expect(await p.textContent('#out')).toBe('got Again')

        server.page(
          '/framed-field',
          `<body><input id="in"><button id="b" onclick="this.textContent = 'hit'">b</button></body>`
        )
        const framed = server.localhostUrl('/framed-field')
        await p.goto(server.page('/framing', `<iframe src="${framed}"></iframe>`))
        await expect.poll(() => p.frames().some((f) => f.url() === framed)).toBe(true)
        const frame = p.frames().find((f) => f.url() === framed)!
        await frame.click('#b')
        await frame.fill('#in', 'framed!')
        await frame.press('#in', 'Backspace')
        expect(await frame.textContent('#b')).toBe('hit')
        expect(await frame.inputValue('#in')).toBe('framed')

        await expect.poll(handBacks).toBeGreaterThan(0)
        expect(await page.evaluate(() => document.activeElement?.className ?? '')).toContain(
          'xterm-helper-textarea'
        )
        expect(await page.evaluate(() => (window as unknown as Watched).__focusMovesHeard)).toEqual(
          []
        )
        const sent = await sentToTheProgram()
        expect(sent).not.toContain(REPORT_FOCUS_LOST)
        expect(sent).not.toContain(REPORT_FOCUS_GOT)
      } finally {
        await browser.close()
      }
    })
  })

  // PLATFORM§10
  test('a word the user has open in a field of their own Workbench page holds another session’s client until the word is picked; a composition event the page made up itself holds nothing, and neither does a word left open in a page that has gone elsewhere', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(240_000)
    await withServer(async (server) => {
      const browser = await connect(page, await drivenSession(page, env))
      try {
        const driven = await browser.contexts()[0].newPage()
        await driven.goto(server.page('/driven', '<title>Driven</title><body>driven</body>'))
        await startSessionIn(page, 'ws-b')
        await newWebTab(page)
        await typeInAddressBar(page, server.page('/own', '<title>Own</title><input id="line">'))
        const own = await guestByUrl(app, '/own')
        const line = own.locator('#line')
        await line.click({ timeout: 20_000 })
        const theClientsCommandComesBackUnheld = async (): Promise<void> => {
          const asked = Date.now()
          await driven.evaluate(() => 'ran')
          expect(Date.now() - asked).toBeLessThan(TIME_FOR_A_COMMAND_NOT_HELD_TO_COME_BACK_MS)
        }

        await line.evaluate((el) => {
          el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
        })
        await page.waitForTimeout(TIME_FOR_WHAT_A_PAGE_SENDS_TO_REACH_MAIN_MS)
        await theClientsCommandComesBackUnheld()

        const { openAWord, pickTheWord } = await inputMethodIn(own)
        await openAWord()
        let ran = false
        const held = driven.evaluate(() => 'ran').then(() => (ran = true))
        await page.waitForTimeout(TIME_FOR_A_COMMAND_NOT_HELD_TO_COME_BACK_MS)
        expect(ran).toBe(false)
        const picked = Date.now()
        await pickTheWord()
        await held
        expect(Date.now() - picked).toBeLessThan(TIME_FOR_A_COMMAND_NOT_HELD_TO_COME_BACK_MS)
        await expect(line).toHaveValue('你')

        await openAWord()
        await page.waitForTimeout(TIME_FOR_WHAT_A_PAGE_SENDS_TO_REACH_MAIN_MS)
        await own.goto(server.page('/elsewhere', '<title>Elsewhere</title>'))
        await theClientsCommandComesBackUnheld()
      } finally {
        await browser.close()
      }
    })
  })

  test('BB-53: a dialog from a driven page blocks the client until the user opens that page and answers; Koloft never answers it for the agent', async ({
    page,
    env
  }) => {
    test.setTimeout(240_000)
    await withServer(async (server) => {
      const url = await drivenSession(page, env)
      const browser = await connect(page, url)
      try {
        const p = await browser.contexts()[0].newPage()
        await p.goto(server.page('/ask', '<title>Ask</title><body><div id="out">idle</div></body>'))
        await openBrowser(page)

        let settled = false
        const answering = p
          .evaluate(() => {
            const r = confirm('proceed?')
            document.getElementById('out')!.textContent = `confirm:${r}`
            return r
          })
          .then((v) => {
            settled = true
            return v
          })

        const modal = page.locator(BROWSER.modal)
        await openTabs(page).filter({ hasText: /Ask/ }).click()
        await expect(modal).toBeVisible({ timeout: 30_000 })
        await expect(modal).toContainText('proceed?')
        await page.waitForTimeout(1000)
        expect(settled).toBe(false)

        await modal.locator('.btn-primary').first().click()
        expect(await answering).toBe(true)
        await expect(modal).toHaveCount(0, { timeout: 20_000 })
        await expect(p.locator('#out')).toHaveText('confirm:true', { timeout: 20_000 })
      } finally {
        await browser.close().catch(() => {})
      }
    })
  })

  test('⌘W while typing in a page dialog closes that page’s web tab, not another web tab or the session tab', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(240_000)
    await withServer(async (server) => {
      const url = await drivenSession(page, env)
      const browser = await connect(page, url)
      try {
        const context = browser.contexts()[0]
        const stays = await context.newPage()
        await stays.goto(server.page('/stays', '<title>Stays</title><body>stays</body>'))
        const asks = await context.newPage()
        await asks.goto(server.page('/asks', '<title>Asks</title><body>asks</body>'))
        await openBrowser(page)
        await expect(openTabs(page)).toHaveCount(2, { timeout: 30_000 })
        await tabByTitle(page, /Asks/).click()

        void asks.evaluate(() => prompt('your name?')).catch(() => {})
        const field = page.locator(`${BROWSER.modal} .bmodal-field`)
        await field.click()
        await expect(field).toBeFocused()
        await page.keyboard.type('half typed')
        await sendShortcut(app, 'shortcut:close-tab')

        await expect.poll(() => asks.isClosed(), { timeout: 20_000 }).toBe(true)
        expect(stays.isClosed()).toBe(false)
        await expect(openTabs(page)).toHaveCount(1)
        await expect(tabByTitle(page, /Stays/)).toHaveCount(1)
        await expect(page.locator(BROWSER.modal)).toHaveCount(0)

        await runIn(page, centerTerm(page), '/answer still here')
        await expect(centerTerm(page)).toContainText('answered: still here', { timeout: 30_000 })
        await expect(page.locator('.ws .ws-tab')).toHaveCount(1)
        await expect(page.locator('.ws .ws-tab.cold')).toHaveCount(0)
        await expect(page.locator('.modal-backdrop')).toHaveCount(0)
      } finally {
        await browser.close().catch(() => {})
      }
    })
  })

  test('BB-55: the agent may navigate the tab the user is watching, visibly', async ({
    page,
    env
  }) => {
    test.setTimeout(240_000)
    await withServer(async (server) => {
      const url = await drivenSession(page, env)
      const browser = await connect(page, url)
      try {
        const p = await browser.contexts()[0].newPage()
        const first = server.page('/watched', '<title>Watched</title><body>watched</body>')
        await p.goto(first)

        await openBrowser(page)
        await tabByTitle(page, 'Watched').click()
        await expect(activeTab(page)).toContainText('Watched', { timeout: 30_000 })
        await expect.poll(() => addressValue(page), { timeout: 30_000 }).toContain('/watched')

        const next = server.page('/moved', '<title>Moved</title><body>moved</body>')
        await p.goto(next)

        await expect.poll(() => addressValue(page), { timeout: 30_000 }).toContain('/moved')
        await expect(activeTab(page)).toContainText('Moved', { timeout: 30_000 })
        await expect(activeTab(page)).toHaveClass(/\bdriven\b/)
      } finally {
        await browser.close().catch(() => {})
      }
    })
  })

  // PLATFORM§16
  test('a client’s page.reload() reloads only that page — the Koloft window around it stays up', async ({
    page,
    env
  }) => {
    test.setTimeout(240_000)
    await withServer(async (server) => {
      const url = await drivenSession(page, env)
      const browser = await connect(page, url)
      try {
        const p = await browser.contexts()[0].newPage()
        await p.goto(server.page('/reloaded', '<title>Reloaded</title><body>r</body>'))
        await page.evaluate(() => ((window as unknown as { __hostMark: number }).__hostMark = 1))
        await p.evaluate(() => ((window as unknown as { __pageMark: number }).__pageMark = 1))

        await p.reload()

        expect(
          await p.evaluate(() => (window as unknown as { __pageMark?: number }).__pageMark)
        ).toBeUndefined()
        expect(await p.title()).toBe('Reloaded')
        expect(
          await page.evaluate(() => (window as unknown as { __hostMark?: number }).__hostMark)
        ).toBe(1)
      } finally {
        await browser.close().catch(() => {})
      }
    })
  })

  // PLATFORM§17
  async function takeTheTestRunnerOffEveryPageSinceItLetsPausedWorkersGo(
    app: ElectronApplication
  ): Promise<void> {
    interface RunnersOwnApp {
      context(): {
        _browser: { _session: { send(method: string, params: object): Promise<unknown> } }
      }
    }
    const { _connection } = app as unknown as {
      _connection: { toImpl(app: unknown): RunnersOwnApp }
    }
    await _connection.toImpl(app).context()._browser._session.send('Target.setAutoAttach', {
      autoAttach: false,
      waitForDebuggerOnStart: false,
      flatten: true
    })
    await expect.poll(() => app.windows().length).toBe(0)
  }

  async function stopServiceWorkers(app: ElectronApplication): Promise<void> {
    await app.evaluate(async ({ BrowserWindow }, partition) => {
      const win = new BrowserWindow({ show: false, webPreferences: { partition } })
      try {
        await win.loadURL('about:blank')
        win.webContents.debugger.attach('1.3')
        await win.webContents.debugger.sendCommand('ServiceWorker.enable')
        await win.webContents.debugger.sendCommand('ServiceWorker.stopAllWorkers')
      } finally {
        win.destroy()
      }
    }, BROWSER_PARTITION)
  }

  async function mailAsked(app: ElectronApplication, tab: string): Promise<string> {
    return await app.evaluate(
      async ({ webContents }, { url, limit }) => {
        const wc = webContents
          .getAllWebContents()
          .find((w) => w.getType() === 'webview' && w.getURL() === url)
        if (!wc) throw new Error(`no web tab on ${url}`)
        return (await wc.executeJavaScript(
          `fetch('/mail', { signal: AbortSignal.timeout(${limit}) })` +
            `.then((r) => r.text(), (e) => 'no answer: ' + e.name)`
        )) as string
      },
      { url: tab, limit: A_REQUEST_LEFT_HANGING_IS_GIVEN_UP_AFTER_MS }
    )
  }

  // PLATFORM§16 PLATFORM§17
  test('a site whose service worker passes its requests on keeps getting its answers, in the page an agent drives and in the user’s own tab of that site: once the worker is installed, each time it starts again after a stop, and after the agent has gone', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(300_000)
    await withServer(async (server) => {
      server.route('/mail', (_q, res) => void res.end('mail'))
      server.route('/worker.js', (_q, res) => {
        res.writeHead(200, { 'content-type': 'text/javascript' })
        res.end(
          `addEventListener('install', () => skipWaiting())
           addEventListener('activate', (e) => e.waitUntil(clients.claim()))
           const passOn = async (request) =>
             new Response('through the worker: ' + (await (await fetch(request)).text()))
           addEventListener('fetch', (e) => e.respondWith(passOn(e.request)))`
        )
      })
      const users = server.page('/users-tab', '<title>Users</title>')
      const agents = server.page(
        '/agents-page',
        `<title>Agents</title><script>navigator.serviceWorker.register('/worker.js')</script>`
      )

      const url = await drivenSession(page, env)
      await openBrowser(page)
      await newWebTab(page)
      await typeInAddressBar(page, users)
      await guestByUrl(app, users)
      const browser = await connect(page, url)
      try {
        const driven = await browser.contexts()[0].newPage()
        await takeTheTestRunnerOffEveryPageSinceItLetsPausedWorkersGo(app)

        await driven.goto(agents)
        await expect
          .poll(() => driven.evaluate(() => navigator.serviceWorker.controller?.state), {
            timeout: 20_000
          })
          .toBe('activated')

        for (let i = 0; i < RESTARTS_THAT_CATCH_A_HANG_THAT_NOW_AND_THEN_DOES_NOT_HAPPEN; i++)
          for (const tab of [agents, users]) {
            await stopServiceWorkers(app)
            expect(await mailAsked(app, tab), `restart ${i + 1}, ${tab}`).toBe(
              'through the worker: mail'
            )
          }
      } finally {
        await browser.close().catch(() => {})
      }

      await expect
        .poll(
          () =>
            app.evaluate(({ webContents }) =>
              webContents.getAllWebContents().some((w) => w.debugger.isAttached())
            ),
          { timeout: 20_000 }
        )
        .toBe(false)
      for (const tab of [agents, users]) {
        await stopServiceWorkers(app)
        expect(await mailAsked(app, tab), `the agent gone, ${tab}`).toBe('through the worker: mail')
      }
    })
  })

  test('the stage is given back when the client lets go of the page', async ({ page, env }) => {
    test.setTimeout(240_000)
    await withServer(async (server) => {
      const url = await drivenSession(page, env)
      await closeBrowser(page)
      const browser = await connect(page, url)
      const p = await browser.contexts()[0].newPage()
      await p.goto(server.page('/staged', '<title>Staged</title><body>s</body>'))
      await p.screenshot()
      await expect(page.locator(BROWSER.stagedGuest)).toHaveCount(1, { timeout: 30_000 })
      await expect(page.locator(BROWSER.stagedColumn)).toHaveCount(1)
      expect(await activeSurface(page)).toBeNull()

      await browser.close()

      // PLATFORM§9
      await expect(page.locator(BROWSER.stagedGuest)).toHaveCount(0, { timeout: 30_000 })
      await expect(page.locator(BROWSER.stagedColumn)).toHaveCount(0, { timeout: 30_000 })
      await expect
        .poll(() =>
          page
            .locator('.wb-col')
            .first()
            .evaluate((el) => (el as HTMLElement).offsetWidth)
        )
        .toBe(0)
    })
  })
})
