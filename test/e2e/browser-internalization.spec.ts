import fs from 'fs'
import path from 'path'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { test, expect, launchApp, osOutlets, pendingAttention, quitAndClose } from './helpers/app'
import type { E2EEnv } from './helpers/env'
import {
  gitInit,
  startSessionIn,
  clickAppMenuItem,
  switchToRow,
  terminalText,
  waitBooted,
  wsRows
} from './helpers/p1'
import { typeInTab } from './helpers/connectorSetup'
import { wbUnreadTabs } from './helpers/workbench'
import { BROWSER_PARTITION } from '../../src/shared/types'
import {
  BROWSER,
  BROWSER_MENU_IDS,
  closeBrowser,
  downloadedFiles,
  expectPopupFillsItsTab,
  globeIcon,
  guestByTitle,
  guestByUrl,
  guestPages,
  newWebTab,
  openBrowser,
  openTabs,
  pickFromNativeMenus,
  popupPages,
  readExternalOpens,
  readOpenCalls,
  tabByTitle,
  tabTitles,
  typeInAddressBar,
  windowStates
} from './helpers/browser'
import {
  BASIC_REALM,
  startEchoServer,
  startFakeIdp,
  startHttpsServer
} from './helpers/fixtureServer'

test.describe('never forced to leave the app: login, downloads, certificates, upload, page permissions, clipboard and HTTP basic auth stay inside the web tab', () => {
  async function browserSession(page: Page): Promise<void> {
    await expect(globeIcon(page)).toBeVisible({ timeout: 30_000 })
    await openBrowser(page)
    await newWebTab(page)
    await expect(page.locator(BROWSER.addressField).first()).toBeVisible({ timeout: 20_000 })
  }

  const A_RED_PAGE_AS_PDF = [
    '%PDF-1.4',
    '1 0 obj <</Type /Catalog /Pages 2 0 R>> endobj',
    '2 0 obj <</Type /Pages /Kids [3 0 R] /Count 1>> endobj',
    '3 0 obj <</Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Contents 4 0 R>> endobj',
    '4 0 obj <</Length 26>> stream',
    '1 0 0 rg 0 0 300 300 re f ',
    'endstream endobj',
    'trailer <</Root 1 0 R>>',
    '%%EOF'
  ].join('\n')
  const A_THUMBNAIL_OF_THE_PAGE_HAS_FEWER_RED_PIXELS = 40_000

  async function redPixelsDrawnBy(app: ElectronApplication, url: string): Promise<number> {
    return app.evaluate(async ({ webContents }, address) => {
      const popup = webContents
        .getAllWebContents()
        .find((w) => w.getType() === 'window' && w.getURL() === address)
      if (!popup) return 0
      const bgra = (await popup.capturePage()).toBitmap()
      let red = 0
      for (let i = 0; i < bgra.length; i += 4)
        if (bgra[i + 2] > 200 && bgra[i + 1] < 80 && bgra[i] < 80) red++
      return red
    }, url)
  }

  const PROCEED = /Proceed anyway/i

  async function proceedCount(app: ElectronApplication, page: Page): Promise<number> {
    let n = await page.getByText(PROCEED).count()
    for (const guest of guestPages(app)) {
      n += await guest
        .getByText(PROCEED)
        .count()
        .catch(() => 0)
    }
    return n
  }

  async function clickProceed(app: ElectronApplication, page: Page): Promise<void> {
    await expect.poll(() => proceedCount(app, page), { timeout: 40_000 }).toBeGreaterThan(0)
    if ((await page.getByText(PROCEED).count()) > 0) {
      await page.getByText(PROCEED).first().click()
      return
    }
    for (const guest of guestPages(app)) {
      if ((await guest.getByText(PROCEED).count()) > 0) {
        await guest.getByText(PROCEED).first().click()
        return
      }
    }
    throw new Error('no proceed affordance to click')
  }

  test('BB-M26: the guest reports a standard Chromium UA with no Electron marker', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(240_000)
    const server = await startEchoServer()
    try {
      gitInit(env.workspaces.a)
      await startSessionIn(page, 'ws-a')
      await browserSession(page)

      await typeInAddressBar(page, server.url('/echo'))
      await guestByUrl(app, server.url('/echo'))
      await expect.poll(() => server.count('/echo'), { timeout: 30_000 }).toBe(1)

      const ua = server.requestsFor('/echo')[0].userAgent
      expect(ua).not.toMatch(/Electron\//i)
      expect(ua).not.toMatch(/koloft/i)
      expect(ua).toContain('Chrome/')
    } finally {
      await server.close()
    }
  })

  test('BB-C71: a cross-site iframe in the guest reports the same Chrome UA as its page, so a Cloudflare "Verify you are human" box can pass', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(240_000)
    const server = await startEchoServer()
    try {
      const framed = server.localhostUrl('/echo')
      const host = server.page(
        '/frame-host',
        `<!doctype html><title>Frame host</title><iframe src="${framed}"></iframe>`
      )
      gitInit(env.workspaces.a)
      await startSessionIn(page, 'ws-a')
      await browserSession(page)

      await typeInAddressBar(page, host)
      const guest = await guestByUrl(app, host)
      const pageUA = await guest.evaluate(() => navigator.userAgent)
      await expect
        .poll(() => guest.frame({ url: framed })?.evaluate(() => navigator.userAgent))
        .toBe(pageUA)
      expect(pageUA).not.toMatch(/Electron\/|koloft/i)
    } finally {
      await server.close()
    }
  })

  // PLATFORM§8
  test('BB-M24: a popup opened with no size — at once, empty with the address after, or by a link with a named target — is a new Browser tab, never a window, and keeps its opener: the two pages talk both ways, the opener sees it closed only once its tab is, can close it itself, and using its name again brings the same tab to the front at the new address', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(240_000)
    const server = await startEchoServer()
    const idp = await startFakeIdp()
    try {
      gitInit(env.workspaces.a)
      await startSessionIn(page, 'ws-a')
      await browserSession(page)

      const openCallsBefore = readOpenCalls(env)
      const talks = (title: string): string =>
        `<!doctype html><title>${title}</title><p id="heard"></p><script>` +
        'addEventListener("message", (e) => { document.getElementById("heard").textContent = e.data });' +
        `window.opener.postMessage("${title} is here", "*")</script>`
      idp.page('/app', talks('signed in'))
      const landing = server.page('/landing', talks('landing'))
      server.page('/report-1', talks('report one'))
      server.page('/report-2', talks('report two'))
      await typeInAddressBar(
        page,
        server.page(
          '/opens-popups',
          '<!doctype html><title>opens popups</title><p id="heard"></p>' +
            '<button id="open-popup">at once</button><button id="open-empty">empty first</button>' +
            '<a id="named" target="report" href="/report-1">named</a><button id="named-again">again</button><script>' +
            'addEventListener("message", (e) => { window.popup = e.source; document.getElementById("heard").textContent = e.data; e.source.postMessage("heard you", "*") });' +
            `document.getElementById("open-popup").onclick = () => window.open(${JSON.stringify(idp.loginUrl)}, "_blank");` +
            `document.getElementById("open-empty").onclick = () => { const w = window.open(); w.location = ${JSON.stringify(landing)} };` +
            'document.getElementById("named-again").onclick = () => { window.open("/report-2", "report") }' +
            '</script>'
        )
      )
      const opener = await guestByUrl(app, '/opens-popups')
      const openerTab = tabByTitle(page, 'opens popups')
      await expect(openerTab).toHaveCount(1, { timeout: 30_000 })
      const windowsBefore = (await windowStates(app)).length
      const popupClosed = (): Promise<boolean> =>
        opener.evaluate(() => (window as unknown as { popup: Window }).popup.closed)
      const theyTalk = async (popup: Page, title: string): Promise<void> => {
        await expect(opener.locator('#heard')).toHaveText(`${title} is here`, { timeout: 30_000 })
        await expect(popup.locator('#heard')).toHaveText('heard you')
        await expect(openTabs(page)).toHaveCount(2)
        await expect(page.locator(BROWSER.tabActive)).toContainText(title)
        await expectPopupFillsItsTab(app, page, title)
        expect(await popupClosed()).toBe(false)
      }

      await opener.click('#open-popup')
      await theyTalk(await guestByUrl(app, idp.finalUrl, { timeout: 40_000 }), 'signed in')
      expect(idp.count('/login')).toBe(1)
      expect(idp.count('/callback')).toBe(1)
      expect(idp.requestsFor('/callback')[0].search).toContain(idp.code)
      await page.locator(BROWSER.tabActive).locator(BROWSER.tabCloseIn).click()
      await expect.poll(popupClosed).toBe(true)
      await expect(openTabs(page)).toHaveCount(1)

      await opener.click('#open-empty')
      await theyTalk(await guestByUrl(app, landing, { timeout: 40_000 }), 'landing')
      expect(server.count('/landing')).toBe(1)
      await opener.evaluate(() => (window as unknown as { popup: Window }).popup.close())
      await expect(openTabs(page)).toHaveCount(1)
      await expect.poll(popupClosed).toBe(true)

      await opener.click('#named')
      await theyTalk(await guestByUrl(app, '/report-1'), 'report one')
      await openerTab.click()
      await expect(openerTab).toHaveClass(/\bon\b/)
      await opener.click('#named-again')
      await theyTalk(await guestByUrl(app, '/report-2'), 'report two')
      expect(server.count('/report-1')).toBe(1)
      expect(server.count('/report-2')).toBe(1)

      expect((await windowStates(app)).length).toBe(windowsBefore)
      expect(readOpenCalls(env)).toEqual(openCallsBefore)
    } finally {
      await idp.close()
      await server.close()
    }
  })

  // PLATFORM§8
  test('a report a page makes itself and pops up shows in a Workbench tab of its own, not in a window: an HTML page by window.open with no size, with one, by a link to a new tab, or by an empty popup given its address after, and a PDF, drawn', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(240_000)
    const server = await startEchoServer()
    try {
      gitInit(env.workspaces.a)
      await startSessionIn(page, 'ws-a')
      await browserSession(page)
      await typeInAddressBar(
        page,
        server.page(
          '/makes-reports',
          '<!doctype html><title>makes reports</title>' +
            '<button id="unsized">1</button><button id="sized">2</button><a id="link" target="_blank">3</a>' +
            '<button id="empty">4</button><button id="pdf">5</button><script>' +
            'const at = (id) => document.getElementById(id);' +
            'const made = (type, text) => URL.createObjectURL(new Blob([text], { type }));' +
            'const html = (name) => made("text/html", `<title>report ${name}</title><h1>total of ${name}</h1>`);' +
            'at("unsized").onclick = () => { window.open(html("unsized")) };' +
            'at("sized").onclick = () => { window.open(html("sized"), "_blank", "width=500,height=400") };' +
            'at("link").href = html("link");' +
            'at("empty").onclick = () => { const w = window.open(""); w.location = html("empty") };' +
            `at("pdf").onclick = () => { window.pdf = made("application/pdf", ${JSON.stringify(A_RED_PAGE_AS_PDF)}); window.open(window.pdf) }` +
            '</script>'
        )
      )
      const opener = await guestByUrl(app, '/makes-reports')
      const openerTab = tabByTitle(page, 'makes reports')
      await expect(openerTab).toHaveCount(1, { timeout: 30_000 })
      const windowsBefore = (await windowStates(app)).length

      for (const [alreadyOpen, way] of ['unsized', 'sized', 'link', 'empty'].entries()) {
        await openerTab.click()
        await opener.click(`#${way}`)
        await expect(page.locator(BROWSER.tabActive)).toContainText(`report ${way}`, {
          timeout: 30_000
        })
        await expect((await guestByTitle(app, `report ${way}`)).locator('h1')).toHaveText(
          `total of ${way}`
        )
        await expectPopupFillsItsTab(app, page, `report ${way}`)
        await expect(openTabs(page)).toHaveCount(alreadyOpen + 2)
      }

      await openerTab.click()
      await opener.click('#pdf')
      await expect(openTabs(page)).toHaveCount(6, { timeout: 30_000 })
      const pdf = await opener.evaluate(() => (window as unknown as { pdf: string }).pdf)
      await expectPopupFillsItsTab(app, page, pdf.split('/').at(-1)!)
      await expect
        .poll(() => redPixelsDrawnBy(app, pdf), { timeout: 30_000 })
        .toBeGreaterThan(A_THUMBNAIL_OF_THE_PAGE_HAS_FEWER_RED_PIXELS)
      expect((await windowStates(app)).length).toBe(windowsBefore)
    } finally {
      await server.close()
    }
  })

  // PLATFORM§8
  test('a link to a report the page made itself opens in a new tab like any other link: a ⌘-click and a middle-click leave the owner on the page, with the report in a background tab, and the right-click menu’s Open Link in New Tab brings it to the front, also on a page whose own window.open opens nothing', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(180_000)
    const server = await startEchoServer()
    try {
      gitInit(env.workspaces.a)
      await startSessionIn(page, 'ws-a')
      await browserSession(page)
      await typeInAddressBar(
        page,
        server.page(
          '/links-reports',
          '<!doctype html><title>links reports</title>' +
            '<a id="command">1</a> <a id="middle">2</a> <a id="menu">3</a><script>' +
            'window.open = () => null;' +
            'for (const a of document.querySelectorAll("a"))' +
            ' a.href = URL.createObjectURL(new Blob([`<title>report ${a.id}</title><h1>total of ${a.id}</h1>`], { type: "text/html" }))' +
            '</script>'
        )
      )
      const opener = await guestByUrl(app, '/links-reports')
      const openerTab = tabByTitle(page, 'links reports')
      await expect(openerTab).toHaveCount(1, { timeout: 30_000 })
      const showsTheReport = async (way: string): Promise<void> => {
        await expect(page.locator(BROWSER.tabActive)).toContainText(`report ${way}`, {
          timeout: 30_000
        })
        await expect((await guestByTitle(app, `report ${way}`)).locator('h1')).toHaveText(
          `total of ${way}`
        )
        await expectPopupFillsItsTab(app, page, `report ${way}`)
      }

      await opener.click('#command', { modifiers: ['Meta'] })
      await guestByTitle(app, 'report command')
      await expect(wbUnreadTabs(page)).toHaveCount(1)
      await expect(openerTab).toHaveClass(/\bon\b/)

      await opener.click('#middle', { button: 'middle' })
      await guestByTitle(app, 'report middle')
      await expect(wbUnreadTabs(page)).toHaveCount(2)
      await expect(openerTab).toHaveClass(/\bon\b/)
      await expect(openTabs(page)).toHaveCount(3)

      await openTabs(page).nth(1).click()
      await showsTheReport('command')
      await openTabs(page).nth(2).click()
      await showsTheReport('middle')

      await openerTab.click()
      await pickFromNativeMenus(app, 'Open Link in New Tab')
      await opener.click('#menu', { button: 'right' })
      await showsTheReport('menu')
      await expect(openTabs(page)).toHaveCount(4)
    } finally {
      await server.close()
    }
  })

  // PLATFORM§8
  test('an export link, to a report the page made itself with a file name to save it as, saves that file on a ⌘-click and on a middle-click and opens no tab, and its right-click menu has no Open Link in New Tab', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(180_000)
    const server = await startEchoServer()
    try {
      gitInit(env.workspaces.a)
      await startSessionIn(page, 'ws-a')
      await browserSession(page)
      await typeInAddressBar(
        page,
        server.page(
          '/exports',
          '<!doctype html><title>exports</title>' +
            '<a id="command" download="by-command.csv">1</a> <a id="middle" download="by-middle.csv">2</a><script>' +
            'for (const a of document.querySelectorAll("a"))' +
            ' a.href = URL.createObjectURL(new Blob([a.id], { type: "text/csv" }))' +
            '</script>'
        )
      )
      const exporter = await guestByUrl(app, '/exports')
      await expect(tabByTitle(page, 'exports')).toHaveCount(1, { timeout: 30_000 })

      await exporter.click('#command', { modifiers: ['Meta'] })
      await expect.poll(() => downloadedFiles(env), { timeout: 30_000 }).toEqual(['by-command.csv'])
      await exporter.click('#middle', { button: 'middle' })
      await expect
        .poll(() => downloadedFiles(env), { timeout: 30_000 })
        .toEqual(['by-command.csv', 'by-middle.csv'])

      const menu = await pickFromNativeMenus(app, 'Open Link in New Tab')
      await exporter.click('#command', { button: 'right' })
      await expect.poll(menu).toEqual(['Copy Link'])

      await expect(openTabs(page)).toHaveCount(1)
      expect(await popupPages(app)).toEqual([])
      expect(exporter.url()).toContain('/exports')
    } finally {
      await server.close()
    }
  })

  // PLATFORM§8
  test('a report the page made itself that a browser cannot show is saved as a file and leaves no empty tab, by a ⌘-click, a middle-click and the right-click menu’s Open Link in New Tab', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(180_000)
    const server = await startEchoServer()
    try {
      gitInit(env.workspaces.a)
      await startSessionIn(page, 'ws-a')
      await browserSession(page)
      await typeInAddressBar(
        page,
        server.page(
          '/unshowable',
          '<!doctype html><title>unshowable</title>' +
            '<a id="csv" type="text/csv">1</a> <a id="zip" type="application/zip">2</a><script>' +
            'for (const a of document.querySelectorAll("a"))' +
            ' a.href = URL.createObjectURL(new Blob([a.id], { type: a.type }))' +
            '</script>'
        )
      )
      const maker = await guestByUrl(app, '/unshowable')
      const makerTab = tabByTitle(page, 'unshowable')
      await expect(makerTab).toHaveCount(1, { timeout: 30_000 })
      await pickFromNativeMenus(app, 'Open Link in New Tab')

      const ways: Parameters<Page['click']>[1][] = [
        { modifiers: ['Meta'] },
        { button: 'middle' },
        { button: 'right' }
      ]
      let saved = 0
      for (const link of ['#csv', '#zip'])
        for (const way of ways) {
          await maker.click(link, way)
          saved += 1
          await expect
            .poll(() => downloadedFiles(env).length, {
              timeout: 30_000,
              message: `${link} ${JSON.stringify(way)}`
            })
            .toBe(saved)
          await expect(openTabs(page)).toHaveCount(1)
          await expect(makerTab).toHaveClass(/\bon\b/)
          await expect.poll(() => popupPages(app)).toEqual([])
        }
    } finally {
      await server.close()
    }
  })

  // PLATFORM§8
  test('in a workspace’s own Workbench too, a page that opens an empty popup and writes into it shows what it wrote in a tab that a file saved from it does not close, and a form sent to `_blank` or to a popup opened by name reaches the server once with its data; closing those tabs leaves no page of them running', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(240_000)
    const server = await startEchoServer()
    try {
      const bodies: string[] = []
      for (const to of ['blank', 'named'])
        server.route(`/sent-to-${to}`, async (req, res) => {
          let body = ''
          for await (const chunk of req) body += String(chunk)
          bodies.push(`${to} ${req.method} ${body}`)
          res.writeHead(200, { 'content-type': 'text/html' })
          res.end(`<!doctype html><title>sent to ${to}</title><p>${body}</p>`)
        })
      const form = (to: string, target: string, onclick: string): string =>
        `<form method="post" target="${target}" action="/sent-to-${to}"><input name="card" value="${to}-card">` +
        `<button id="${to}" onclick="${onclick}">${to}</button></form>`
      await waitBooted(page)
      await browserSession(page)
      await typeInAddressBar(
        page,
        server.page(
          '/prints',
          '<!doctype html><title>prints</title><button id="write">write</button>' +
            form('blank', '_blank', '') +
            form('named', 'receipt', "window.open('', 'receipt')") +
            '<script>let n = 0; document.getElementById("write").onclick = () => { const w = window.open(""); n += 1;' +
            'w.document.write("<title>report " + n + "</title><h1>total " + n + "</h1><a download=" + n + ".csv href=data:text/csv," + n + ">save</a>"); w.document.close() }</script>'
        )
      )
      const opener = await guestByUrl(app, '/prints')
      const back = (): Promise<void> => tabByTitle(page, 'prints').click()

      for (const n of [1, 2]) {
        await back()
        await opener.click('#write')
        await expect(page.locator(BROWSER.tabActive)).toContainText(`report ${n}`)
        await expect((await guestByTitle(app, `report ${n}`)).locator('h1')).toHaveText(
          `total ${n}`
        )
        await expectPopupFillsItsTab(app, page, `report ${n}`)
        await (await guestByTitle(app, `report ${n}`)).click('a')
        await expect.poll(() => downloadedFiles(env)).toContain(`${n}.csv`)
      }
      for (const to of ['blank', 'named']) {
        await back()
        await opener.click(`#${to}`)
        await expect(page.locator(BROWSER.tabActive)).toContainText(`sent to ${to}`)
        await expect((await guestByUrl(app, `/sent-to-${to}`)).locator('p')).toHaveText(
          `card=${to}-card`
        )
      }
      expect(bodies).toEqual(['blank POST card=blank-card', 'named POST card=named-card'])
      await expect(openTabs(page)).toHaveCount(5)
      expect((await popupPages(app)).sort()).toEqual([
        'report 1',
        'report 2',
        'sent to blank',
        'sent to named'
      ])

      for (const left of [4, 3, 2, 1]) {
        await openTabs(page).last().click()
        await openTabs(page).last().locator(BROWSER.tabCloseIn).click()
        await expect(openTabs(page)).toHaveCount(left)
      }
      await expect.poll(() => popupPages(app)).toEqual([])
    } finally {
      await server.close()
    }
  })

  test('after Koloft restarts, a popup’s tab is an ordinary web tab at the address it had, and a popup that was only written into, or shows a report its page made, does not come back', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const server = await startEchoServer()
    try {
      server.page('/invoice', '<!doctype html><title>invoice</title><p>invoice</p>')
      const opener = server.page(
        '/shop',
        '<!doctype html><title>shop</title><button id="address">a</button><button id="written">w</button><button id="made">m</button><script>' +
          'document.getElementById("address").onclick = () => { window.open("/invoice") };' +
          'document.getElementById("made").onclick = () => { window.open(URL.createObjectURL(new Blob(["<title>made report</title>r"], { type: "text/html" }))) };' +
          'document.getElementById("written").onclick = () => { const w = window.open(""); w.document.write("<title>written</title>w"); w.document.close() }' +
          '</script>'
      )
      const before = await launchApp(env)
      try {
        const page = await before.firstWindow()
        await waitBooted(page)
        await browserSession(page)
        await typeInAddressBar(page, opener)
        const guest = await guestByUrl(before, '/shop')
        await guest.click('#address')
        await guestByUrl(before, '/invoice')
        await guest.click('#written')
        await expect(tabByTitle(page, 'written')).toHaveCount(1)
        await guest.click('#made')
        await expect(tabByTitle(page, 'made report')).toHaveCount(1)
        await expect(openTabs(page)).toHaveCount(4)
        expect(await popupPages(before)).toHaveLength(3)
      } finally {
        await quitAndClose(before)
      }

      const after = await launchApp(env)
      try {
        const page = await after.firstWindow()
        await waitBooted(page)
        await openBrowser(page)
        await expect(tabByTitle(page, 'invoice')).toHaveCount(1, { timeout: 30_000 })
        expect(await tabTitles(page)).toEqual(['Files', 'shop', 'invoice'])
        await tabByTitle(page, 'invoice').click()
        const invoice = await guestByUrl(after, '/invoice')
        await expect(invoice.locator('p')).toHaveText('invoice')
        expect(await popupPages(after)).toEqual([])
      } finally {
        await quitAndClose(after)
      }
    } finally {
      await server.close()
    }
  })

  // PLATFORM§8
  test('BB-M34: a sign-in popup (`window.open` with a size) opens as a Koloft window in the web tabs’ own session that keeps its opener, so the sign-in hands its result back to the page; one opened with no click, a Shift+click and a sized mailto go where they went before; Close Tab from that window closes only it, and closing the opener’s tab closes it', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(240_000)
    const server = await startEchoServer()
    const idp = await startFakeIdp()
    try {
      idp.finalUrl = server.page(
        '/signin-done',
        '<!doctype html><title>done</title><script>' +
          'window.opener.postMessage("signed in", "*"); window.close()</script>'
      )
      server.page('/stays', '<!doctype html><title>stays</title><p>a popup that stays</p>')
      const opener = server.page(
        '/signs-in',
        '<!doctype html><title>signs in</title><p id="result">signed out</p>' +
          '<button id="google">google</button><button id="stays">stays</button>' +
          '<button id="mail">mail</button><a id="shift" href="/stays#shift">shift</a><script>' +
          'document.getElementById("mail").onclick = () => window.open("mailto:someone@example.com", "mail", "width=400,height=400");' +
          'addEventListener("message", (e) => { document.getElementById("result").textContent = e.data });' +
          `document.getElementById("google").onclick = () => window.open(${JSON.stringify(idp.loginUrl)}, "signin", "width=500,height=600");` +
          'document.getElementById("stays").onclick = () => window.open("/stays", "other", "width=400,height=400")' +
          '</script>'
      )
      gitInit(env.workspaces.a)
      await startSessionIn(page, 'ws-a')
      await browserSession(page)
      const openCallsBefore = readOpenCalls(env)
      await typeInAddressBar(page, opener)
      const guest = await guestByUrl(app, '/signs-in')
      const windowsBefore = (await windowStates(app)).length

      await guest.evaluate(
        (u) => void window.open(u, 'unasked', 'width=400,height=400'),
        server.page('/unasked', '<!doctype html><title>unasked</title>')
      )
      await expect(openTabs(page)).toHaveCount(2, { timeout: 30_000 })
      expect((await windowStates(app)).length).toBe(windowsBefore)

      await guest.click('#google')
      await expect(guest.locator('#result')).toHaveText('signed in', { timeout: 30_000 })
      expect(idp.count('/callback')).toBe(1)
      await expect.poll(async () => (await windowStates(app)).length).toBe(windowsBefore)
      await expect(openTabs(page)).toHaveCount(2)
      expect(readOpenCalls(env)).toEqual(openCallsBefore)

      await guest.click('#stays')
      const popupInWebSession = (): Promise<boolean | null> =>
        app.evaluate(({ webContents, session }, partition) => {
          const popup = webContents
            .getAllWebContents()
            .find((wc) => wc.getType() === 'window' && wc.getURL().endsWith('/stays'))
          return popup ? popup.session === session.fromPartition(partition) : null
        }, BROWSER_PARTITION)
      await expect.poll(popupInWebSession, { timeout: 30_000 }).toBe(true)
      await app.evaluate(({ BrowserWindow, Menu, webContents }) => {
        const popup = webContents
          .getAllWebContents()
          .find((wc) => wc.getType() === 'window' && wc.getURL().endsWith('/stays'))!
        const win = BrowserWindow.fromWebContents(popup)!
        Menu.getApplicationMenu()!
          .getMenuItemById('close-tab')!
          .click(undefined, win, win.webContents)
      })
      await expect.poll(popupInWebSession).toBeNull()
      await expect(openTabs(page)).toHaveCount(2)

      await guest.click('#mail')
      await expect.poll(() => readExternalOpens(env).join('\n')).toContain('mailto:someone@')
      await guest.click('#shift', { modifiers: ['Shift'] })
      await expect(openTabs(page)).toHaveCount(3, { timeout: 30_000 })
      expect((await windowStates(app)).length).toBe(windowsBefore)

      await guest.click('#stays')
      await expect.poll(popupInWebSession, { timeout: 30_000 }).toBe(true)
      await openTabs(page).first().locator(BROWSER.tabCloseIn).click()
      await expect.poll(popupInWebSession).toBeNull()
    } finally {
      await idp.close()
      await server.close()
    }
  })

  // PLATFORM§8
  test('a popup the owner’s click opens empty, with a size, is the same Koloft window with an address bar as a sign-in popup, whether the page then gives it an address or writes into it: it talks to the page that opened it, and its confirm() shows in Koloft’s own box and gets the answer', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(240_000)
    const server = await startEchoServer()
    try {
      const asksThenTellsItsOpener = (way: string): string =>
        `<!doctype html><title>${way}</title><script>` +
        `window.opener.postMessage("${way} answered " + confirm("${way} asks"), "*")</script>`
      const target = server.page('/given-later', asksThenTellsItsOpener('address'))
      const written = JSON.stringify(asksThenTellsItsOpener('written')).replace(/<\//g, '<\\/')
      const opener = server.page(
        '/opens-empty',
        '<!doctype html><title>opens empty</title><p id="result">nothing yet</p>' +
          '<button id="address">address</button><button id="written">written</button><script>' +
          'addEventListener("message", (e) => { document.getElementById("result").textContent = e.data });' +
          'const openEmpty = (name) => window.open("", name, "width=400,height=300");' +
          `document.getElementById("address").onclick = () => { openEmpty("one").location = ${JSON.stringify(target)} };` +
          `document.getElementById("written").onclick = () => { const w = openEmpty("two"); w.document.write(${written}); w.document.close() }` +
          '</script>'
      )
      gitInit(env.workspaces.a)
      await startSessionIn(page, 'ws-a')
      await browserSession(page)
      await typeInAddressBar(page, opener)
      const guest = await guestByUrl(app, '/opens-empty')
      const windowsBefore = (await windowStates(app)).length
      const addressesShown = (): Promise<string[]> =>
        Promise.all(
          app
            .windows()
            .filter((w) => w.url().endsWith('/sign-in-bar.html'))
            .map((w) => w.getByRole('textbox', { name: 'Address' }).inputValue())
        )

      for (const [windowsAlreadyOpen, way] of ['address', 'written'].entries()) {
        const clicked = guest.click(`#${way}`)
        const box = page.locator(BROWSER.modal)
        await expect(box).toBeVisible({ timeout: 30_000 })
        await expect(box).toContainText(`${way} asks`)
        await box.locator('.btn-primary').click()
        await clicked
        await expect(guest.locator('#result')).toHaveText(`${way} answered true`)
        expect((await windowStates(app)).length).toBe(windowsBefore + windowsAlreadyOpen + 1)
        await expect.poll(addressesShown).toHaveLength(windowsAlreadyOpen + 1)
        await expect(openTabs(page)).toHaveCount(1)
      }
      await expect.poll(addressesShown).toContain(target)
    } finally {
      await server.close()
    }
  })

  // PLATFORM§8
  test('BB-M35: a sign-in window shows a read-only address bar that follows redirects and in-page moves and marks a page the way Chrome does: Not secure for http and a refused certificate, a lock for https, and neither for a local address (localhost, 127.0.0.1, [::1]) or a page that failed to load; the page still resizes the window and closes it, and Koloft still quits while one is open', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const server = await startEchoServer()
    const tls = await startHttpsServer()
    try {
      env.extraArgs.push(tls.hostResolverSwitch)
      tls.page('/tls', '<!doctype html><title>tls</title>')
      tls.route('/drop', (_q, res) => {
        res.socket?.destroy()
      })
      server.page('/landed', '<!doctype html><title>landed</title>')
      server.route('/hop', (_q, res) => {
        res.writeHead(302, { location: '/landed' })
        res.end()
      })
      const named = (p: string): string => server.hostUrl('koloft-a.test', p)
      server.page('/first', '<!doctype html><title>first</title>')
      const first = named('/first')
      server.page(
        '/bar-opener',
        '<!doctype html><title>bar opener</title><button id="open">open</button><script>' +
          `document.getElementById("open").onclick = () => { window.signin = window.open(${JSON.stringify(first)}, "signin", "width=500,height=600") }` +
          '</script>'
      )
      const opener = named('/bar-opener')
      gitInit(env.workspaces.a)
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await page.waitForLoadState('domcontentloaded')
        await app.evaluate(({ session }, partition) => {
          session
            .fromPartition(partition)
            .setCertificateVerifyProc((req, answer) =>
              answer(req.hostname === 'koloft-a.test' ? 0 : -3)
            )
        }, BROWSER_PARTITION)
        await startSessionIn(page, 'ws-a')
        await browserSession(page)
        await typeInAddressBar(page, opener)
        const guest = await guestByUrl(app, '/bar-opener')
        const windowsBefore = (await windowStates(app)).length

        await guest.click('#open')
        let bar: Page | undefined
        await expect
          .poll(() => (bar = app.windows().find((w) => w.url().endsWith('/sign-in-bar.html'))), {
            timeout: 30_000
          })
          .toBeTruthy()
        const address = bar!.getByRole('textbox', { name: 'Address' })
        const lock = bar!.getByRole('img', { name: 'Connection is secure' })
        const notSecure = bar!.getByText('Not secure')
        const goTo = async (u: string, shown = u): Promise<void> => {
          await guest.evaluate((to) => {
            ;(window as unknown as { signin: Window }).signin.location.href = to
          }, u)
          await expect(address).toHaveValue(shown)
        }
        await expect(address).toHaveValue(first)
        await expect(address).not.toBeEditable()
        await expect(notSecure).toBeVisible()

        await goTo(named('/hop'), named('/landed'))
        await guest.evaluate(() => {
          ;(window as unknown as { signin: Window }).signin.history.pushState(
            {},
            '',
            '/landed?step=2'
          )
        })
        await expect(address).toHaveValue(named('/landed?step=2'))

        const pageArea = (): Promise<number[]> =>
          guest.evaluate(() => {
            const signin = (window as unknown as { signin: Window }).signin
            return [signin.innerWidth, signin.innerHeight]
          })
        const [widthBefore, heightBefore] = await pageArea()
        await guest.evaluate(() => {
          ;(window as unknown as { signin: Window }).signin.resizeBy(140, 100)
        })
        await expect.poll(pageArea).toEqual([widthBefore + 140, heightBefore + 100])

        for (const local of [
          server.localhostUrl('/landed'),
          server.url('/landed'),
          server.hostUrl('[::1]', '/landed')
        ]) {
          await goTo(named('/landed'))
          await expect(notSecure).toBeVisible()
          await goTo(local)
          await expect(notSecure).toBeHidden()
          await expect(lock).toBeHidden()
        }

        await goTo(tls.aliasUrl('koloft-a.test', '/tls'))
        await expect(lock).toBeVisible()
        await expect(notSecure).toBeHidden()
        await goTo(tls.aliasUrl('koloft-a.test', '/drop'))
        await expect(lock).toBeHidden()
        await expect(notSecure).toBeHidden()
        await goTo(tls.aliasUrl('koloft-a.test', '/tls'))
        await expect(lock).toBeVisible()

        await goTo(tls.aliasUrl('koloft-b.test', '/tls'))
        await expect(notSecure).toBeVisible()
        await expect(lock).toBeHidden()

        await goTo(server.url('/landed'))
        await app.evaluate(({ webContents }) => {
          const popup = webContents
            .getAllWebContents()
            .find((wc) => wc.getType() === 'window' && wc.getURL().includes('/landed'))!
          void popup.executeJavaScript('window.close()')
        })
        await expect.poll(async () => (await windowStates(app)).length).toBe(windowsBefore)
        expect(
          await guest.evaluate(() => (window as unknown as { signin: Window }).signin.closed)
        ).toBe(true)

        await guest.click('#open')
        await expect
          .poll(() => app.windows().some((w) => w.url().endsWith('/sign-in-bar.html')))
          .toBe(true)
        const exited = app.waitForEvent('close', { timeout: 30_000 }).then(
          () => true,
          () => false
        )
        await page.evaluate(() => window.api.app.approveQuit()).catch(() => {})
        expect(await exited).toBe(true)
      } finally {
        await quitAndClose(app)
      }
    } finally {
      await tls.close()
      await server.close()
    }
  })

  test('BB-M23: cookies / login state survive a Koloft restart', async ({ env }) => {
    test.setTimeout(360_000)
    const server = await startEchoServer()
    try {
      gitInit(env.workspaces.a)

      const app1 = await launchApp(env)
      try {
        const page1 = await app1.firstWindow()
        await page1.waitForLoadState('domcontentloaded')
        await startSessionIn(page1, 'ws-a')
        await browserSession(page1)
        await typeInAddressBar(page1, server.url('/cookie?name=koloft_login&value=abc123'))
        const guest1 = await guestByUrl(app1, '/cookie')
        await expect(guest1.locator('#cookie-set')).toHaveText('koloft_login=abc123', {
          timeout: 30_000
        })
      } finally {
        await app1.close().catch(() => {})
      }

      const app2 = await launchApp(env)
      try {
        const page2 = await app2.firstWindow()
        await page2.waitForLoadState('domcontentloaded')
        await startSessionIn(page2, 'ws-a')
        await browserSession(page2)
        await typeInAddressBar(page2, server.url('/echo'))
        await guestByUrl(app2, server.url('/echo'))
        await expect.poll(() => server.count('/echo'), { timeout: 30_000 }).toBe(1)

        expect(server.requestsFor('/echo')[0].cookie).toContain('koloft_login=abc123')
      } finally {
        await app2.close().catch(() => {})
      }
    } finally {
      await server.close()
    }
  })

  test('BB-M18: a download response lands a file on disk with a toast that dismisses itself while the download list keeps the file', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(240_000)
    const server = await startEchoServer()
    try {
      gitInit(env.workspaces.a)
      await startSessionIn(page, 'ws-a')
      await browserSession(page)

      const openCallsBefore = readOpenCalls(env)
      const target = encodeURIComponent('/download?name=report.txt')
      await typeInAddressBar(page, server.url(`/link?href=${target}`))
      const guest = await guestByUrl(app, '/link')
      await guest.click('#link')

      await expect(page.locator('.toast')).toContainText('Reveal in Finder', { timeout: 40_000 })
      await expect.poll(() => downloadedFiles(env), { timeout: 40_000 }).toContain('report.txt')
      expect(readOpenCalls(env)).toEqual(openCallsBefore)

      const TOAST_STILL_UP_AT_MS = 2000
      const TOAST_GONE_AFTER_FURTHER_MS = 4000
      await page.waitForTimeout(TOAST_STILL_UP_AT_MS)
      await expect(page.locator('.toast')).toContainText('Reveal in Finder')
      await page.waitForTimeout(TOAST_GONE_AFTER_FURTHER_MS)
      await expect(page.locator('.toast')).toHaveCount(0)
      await page.locator(BROWSER.downloadButton).click()
      await expect(page.locator(BROWSER.downloadRow)).toContainText('report.txt')
    } finally {
      await server.close()
    }
  })

  test('BB-C69: an in-flight download survives closing the tab that started it', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(240_000)
    const server = await startEchoServer()
    try {
      gitInit(env.workspaces.a)
      await startSessionIn(page, 'ws-a')
      await browserSession(page)

      const openCallsBefore = readOpenCalls(env)
      const trickleMs = 12_000
      const target = encodeURIComponent(`/download-slow?name=slow.bin&ms=${trickleMs}`)
      await typeInAddressBar(page, server.url(`/link?href=${target}`))
      const guest = await guestByUrl(app, '/link')
      await guest.click('#link')

      await expect.poll(() => server.count('/download-slow'), { timeout: 20_000 }).toBe(1)
      const startedAt = server.requestsFor('/download-slow')[0].ts

      await clickAppMenuItem(app, page, BROWSER_MENU_IDS.closeTab)
      await expect
        .poll(() => guestPages(app).filter((p) => p.url().includes('/link')).length, {
          timeout: 30_000
        })
        .toBe(0)
      expect(Date.now() - startedAt).toBeLessThan(trickleMs)

      await expect
        .poll(
          () => {
            const file = path.join(env.downloadDir, 'slow.bin')
            return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
          },
          { timeout: 60_000 }
        )
        .toBe('ab')
      expect(downloadedFiles(env)).toContain('slow.bin')
      expect(readOpenCalls(env)).toEqual(openCallsBefore)
    } finally {
      await server.close()
    }
  })

  test('BB-M19: a certificate error shows a Chromium interstitial with a working "continue" and per-host memory', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const tls = await startHttpsServer()
    try {
      env.extraArgs.push(tls.hostResolverSwitch)
      gitInit(env.workspaces.a)

      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await page.waitForLoadState('domcontentloaded')
        await startSessionIn(page, 'ws-a')
        await browserSession(page)

        await typeInAddressBar(page, tls.aliasUrl('koloft-a.test', '/a'))
        await clickProceed(app, page)
        await expect.poll(() => tls.count('/a'), { timeout: 40_000 }).toBe(1)
        const guest = await guestByUrl(app, tls.aliasUrl('koloft-a.test', '/a'))
        await expect(guest.locator('#page-a')).toBeVisible({ timeout: 30_000 })

        await typeInAddressBar(page, tls.aliasUrl('koloft-a.test', '/b'))
        await expect.poll(() => tls.count('/b'), { timeout: 40_000 }).toBe(1)
        const guest2 = await guestByUrl(app, tls.aliasUrl('koloft-a.test', '/b'))
        await expect(guest2.locator('#page-b')).toBeVisible({ timeout: 30_000 })
        expect(await proceedCount(app, page)).toBe(0)
      } finally {
        await app.close().catch(() => {})
      }
    } finally {
      await tls.close()
    }
  })

  test('BB-C22: certificate handling is not special-cased for localhost', async ({ env }) => {
    test.setTimeout(300_000)
    const tls = await startHttpsServer()
    try {
      env.extraArgs.push(tls.hostResolverSwitch)
      gitInit(env.workspaces.a)

      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await page.waitForLoadState('domcontentloaded')
        await startSessionIn(page, 'ws-a')
        await browserSession(page)

        await typeInAddressBar(page, tls.localhostUrl('/a'))
        await expect.poll(() => proceedCount(app, page), { timeout: 40_000 }).toBeGreaterThan(0)
        expect(tls.count('/a')).toBe(0)

        await clickProceed(app, page)
        await expect.poll(() => tls.count('/a'), { timeout: 40_000 }).toBe(1)
        const guest = await guestByUrl(app, tls.localhostUrl('/a'))
        await expect(guest.locator('#page-a')).toBeVisible({ timeout: 30_000 })
      } finally {
        await app.close().catch(() => {})
      }
    } finally {
      await tls.close()
    }
  })

  test('BB-C65: a certificate exception is scoped to the host and does not leak to another host on the same certificate', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const tls = await startHttpsServer()
    try {
      env.extraArgs.push(tls.hostResolverSwitch)
      gitInit(env.workspaces.a)

      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await page.waitForLoadState('domcontentloaded')
        await startSessionIn(page, 'ws-a')
        await browserSession(page)

        await typeInAddressBar(page, tls.aliasUrl('koloft-a.test', '/a'))
        await clickProceed(app, page)
        await expect.poll(() => tls.count('/a'), { timeout: 40_000 }).toBe(1)

        await typeInAddressBar(page, tls.aliasUrl('koloft-b.test', '/b'))
        await expect.poll(() => proceedCount(app, page), { timeout: 40_000 }).toBeGreaterThan(0)
        expect(tls.count('/b')).toBe(0)

        await typeInAddressBar(page, tls.aliasUrl('koloft-a.test', '/p'))
        await expect.poll(() => tls.count('/p'), { timeout: 40_000 }).toBe(1)
        const guest = await guestByUrl(app, tls.aliasUrl('koloft-a.test', '/p'))
        await expect(guest.locator('#page-p')).toBeVisible({ timeout: 30_000 })
        expect(await proceedCount(app, page)).toBe(0)
      } finally {
        await app.close().catch(() => {})
      }
    } finally {
      await tls.close()
    }
  })

  test('BB-M20: a file-upload chooser can select a file into the page', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(240_000)
    const server = await startEchoServer()
    try {
      gitInit(env.workspaces.a)
      await startSessionIn(page, 'ws-a')
      await browserSession(page)

      await typeInAddressBar(page, server.url('/upload'))
      const guest = await guestByUrl(app, server.url('/upload'))
      await guest.locator('#file').setInputFiles(path.join(env.workspaces.a, 'README.md'))

      await expect(guest.locator('#chosen')).toHaveText('README.md', { timeout: 30_000 })
    } finally {
      await server.close()
    }
  })

  async function denyEachPermissionBarAsItArrivesNeverByCount(page: Page): Promise<void> {
    const deny = page.locator(BROWSER.permissionDeny).first()
    await expect(deny).toBeVisible({ timeout: 30_000 })
    for (let i = 0; i < 6; i++) {
      try {
        await deny.waitFor({ state: 'visible', timeout: 5_000 })
      } catch {
        break
      }
      await deny.click()
    }
  }

  const GEOLOCATION_PERMISSION_DENIED = 1

  const PERMISSION_PROBE = `<!doctype html><html><head><meta charset="utf-8"><title>Permissions</title></head>
<body><button id="ask">ask</button><div id="result"></div>
<script>
document.getElementById('ask').addEventListener('click', async function () {
  var out = {}
  try { out.notifications = await Notification.requestPermission() } catch (e) { out.notifications = 'error:' + e.name }
  try { await navigator.clipboard.readText(); out.clipboardRead = 'resolved' } catch (e) { out.clipboardRead = 'rejected:' + e.name }
  try { await navigator.mediaDevices.getUserMedia({ audio: true }); out.media = 'resolved' } catch (e) { out.media = 'rejected:' + e.name }
  out.geolocation = await new Promise(function (ok) {
    navigator.geolocation.getCurrentPosition(
      function () { ok('resolved') },
      function (err) { ok('rejected:' + err.code) },
      { timeout: 8000 }
    )
  })
  window.location.href = 'zoommtg://koloft-e2e-permission-probe'
  document.getElementById('result').textContent = JSON.stringify(out)
})
</script></body></html>`

  test('BB-C63: an unanswered permission request grants nothing, and openExternal stays out', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(240_000)
    const server = await startEchoServer()
    try {
      gitInit(env.workspaces.a)
      await startSessionIn(page, 'ws-a')
      await browserSession(page)

      const probeUrl = server.page('/perm', PERMISSION_PROBE)
      const openCallsBefore = readOpenCalls(env)
      await typeInAddressBar(page, probeUrl)
      const guest = await guestByUrl(app, probeUrl)
      await guest.click('#ask')

      await denyEachPermissionBarAsItArrivesNeverByCount(page)

      const result = guest.locator('#result')
      await expect(result).not.toBeEmpty({ timeout: 40_000 })
      const outcome = JSON.parse(await result.innerText()) as Record<string, string>
      expect(outcome.notifications).toBe('denied')
      expect(outcome.clipboardRead).toMatch(/^rejected:/)
      expect(outcome.media).toBe('rejected:NotAllowedError')
      expect(outcome.geolocation).toBe(`rejected:${GEOLOCATION_PERMISSION_DENIED}`)

      expect(readExternalOpens(env)).toEqual([])
      expect(readOpenCalls(env)).toEqual(openCallsBefore)
    } finally {
      await server.close()
    }
  })

  const CHECK_THEN_ASK = `<!doctype html><html><head><meta charset="utf-8"><title>Check first</title></head>
<body><button id="go">go</button><div id="before"></div><div id="mic"></div><div id="after"></div>
<script>
async function state(name) { return (await navigator.permissions.query({ name: name })).state }
document.getElementById('go').addEventListener('click', async function () {
  var names = ['microphone', 'camera', 'geolocation', 'notifications']
  var first = await navigator.permissions.query({ name: 'microphone' })
  var before = []
  for (var i = 0; i < names.length; i++) before.push(await state(names[i]))
  document.getElementById('before').textContent = before.join(',')
  if (before[0] === 'denied') { document.getElementById('mic').textContent = 'gave up'; return }
  var mic
  try { (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach(function (t) { t.stop() }); mic = 'granted' } catch (e) { mic = e.name }
  document.getElementById('mic').textContent = mic
  document.getElementById('after').textContent = first.state + ',' + (await state('microphone'))
})
</script></body></html>`

  test('BB-C72: a page that checks permissions.query before asking reads "prompt" for a permission never asked, so it asks and the permission bar shows; once refused it reads "denied", also on the status it got first', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(240_000)
    const server = await startEchoServer()
    try {
      gitInit(env.workspaces.a)
      await startSessionIn(page, 'ws-a')
      await browserSession(page)

      const probeUrl = server.page('/check-first', CHECK_THEN_ASK)
      await typeInAddressBar(page, probeUrl)
      const guest = await guestByUrl(app, probeUrl)
      await guest.click('#go')

      await expect(guest.locator('#before')).toHaveText('prompt,prompt,prompt,prompt', {
        timeout: 30_000
      })
      const deny = page.locator(BROWSER.permissionDeny).first()
      await expect(deny).toBeVisible({ timeout: 30_000 })
      await deny.click()

      await expect(guest.locator('#mic')).toHaveText('NotAllowedError', { timeout: 30_000 })
      await expect(guest.locator('#after')).toHaveText('denied,denied', { timeout: 30_000 })
    } finally {
      await server.close()
    }
  })

  const ASKS_WHEN_TOLD = `<!doctype html><html><head><meta charset="utf-8"><title>Asks when told</title></head>
<body><div id="mic"></div><div id="geo"></div>
<script>
window.__askMic = function () {
  navigator.mediaDevices.getUserMedia({ audio: true }).then(
    function (s) { s.getTracks().forEach(function (t) { t.stop() }); document.getElementById('mic').textContent = 'granted' },
    function (e) { document.getElementById('mic').textContent = e.name }
  )
}
window.__askGeo = function () {
  navigator.geolocation.getCurrentPosition(
    function () { document.getElementById('geo').textContent = 'granted' },
    function (e) { document.getElementById('geo').textContent = 'error:' + e.code }
  )
}
window.__goFull = function () {
  return document.body.requestFullscreen().then(function () { return 'ok' }, function (e) { return 'rejected:' + e.name })
}
</script></body></html>`

  async function pageInSessionAThenSessionBOnScreen(
    app: ElectronApplication,
    page: Page,
    env: E2EEnv,
    url: string,
    opts: { shutTheWorkbenchInA?: boolean } = {}
  ): Promise<{ guest: Page; rowA: Locator }> {
    gitInit(env.workspaces.a)
    gitInit(env.workspaces.b)
    await startSessionIn(page, 'ws-a')
    await browserSession(page)
    await typeInAddressBar(page, url)
    const guest = await guestByUrl(app, url)
    if (opts.shutTheWorkbenchInA) await closeBrowser(page)
    await startSessionIn(page, 'ws-b')
    await expect(wsRows(page, 'ws-b').first()).toHaveClass(/\bactive\b/)
    return { guest, rowA: wsRows(page, 'ws-a').first() }
  }

  test('BB-C73: a page in a session not on screen that asks for a permission shows no bar over the session on screen; its own row shows the red dot, and the bar shows once that session is on screen, its Workbench opened though it was shut; a turn that ended while the page asked leaves its ring once the page is answered, and the notification of the ask goes', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(240_000)
    const server = await startEchoServer()
    try {
      const { guest, rowA } = await pageInSessionAThenSessionBOnScreen(
        app,
        page,
        env,
        server.page('/asks-off-screen', ASKS_WHEN_TOLD),
        { shutTheWorkbenchInA: true }
      )
      await guest.evaluate(() => (window as unknown as { __askMic(): void }).__askMic())

      await expect(rowA).toHaveClass(/\bst-approval\b/, { timeout: 30_000 })
      await expect(rowA.locator('.ws-tab-unread:not(.just-done)')).toHaveCount(1)
      await expect.poll(async () => (await osOutlets(app)).dockBadge).toBe('1')
      await expect(page.locator(BROWSER.permissionDeny)).toHaveCount(0)

      const tabA = (await rowA.getAttribute('data-tab-id'))!
      await typeInTab(page, tabA, '/answer under the ask')
      await expect
        .poll(() => terminalText(page, tabA), { timeout: 30_000 })
        .toContain('answered: under the ask')
      await expect(rowA.locator('.ws-tab-unread:not(.just-done)')).toHaveCount(1)
      const noticesOfTheAsk = async (): Promise<number> =>
        (await osOutlets(app)).inNotificationCenter.filter(
          (n) => n.body === 'waiting for your approval · ws-a'
        ).length
      await expect.poll(noticesOfTheAsk).toBe(1)

      await switchToRow(page, rowA)
      const deny = page.locator(BROWSER.permissionDeny).first()
      await expect(deny).toBeVisible({ timeout: 30_000 })
      await deny.click()
      await expect(guest.locator('#mic')).toHaveText('NotAllowedError', { timeout: 30_000 })

      await switchToRow(page, wsRows(page, 'ws-b').first())
      await expect(rowA).not.toHaveClass(/\bst-approval\b/)
      await expect(rowA.locator('.ws-tab-unread:not(.just-done)')).toHaveCount(0)
      await expect(rowA.locator('.ws-tab-unread.just-done')).toHaveCount(1)
      await expect.poll(async () => (await osOutlets(app)).dockBadge).toBe('')
      await expect.poll(noticesOfTheAsk).toBe(0)
    } finally {
      await server.close()
    }
  })

  test('a session whose page still waits for a permission is the same ask, under the same time, when a page in another session asks too', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(240_000)
    const server = await startEchoServer()
    const askMic = (guest: Page): Promise<void> =>
      guest.evaluate(() => (window as unknown as { __askMic(): void }).__askMic())
    try {
      const { guest: pageOfA, rowA } = await pageInSessionAThenSessionBOnScreen(
        app,
        page,
        env,
        server.page('/asks-first', ASKS_WHEN_TOLD),
        { shutTheWorkbenchInA: true }
      )
      const tabA = (await rowA.getAttribute('data-tab-id'))!
      const askOfA = async (): Promise<number | undefined> =>
        (await pendingAttention(page)).find((m) => m.tabId === tabA && m.kind === 'approval')?.at
      await askMic(pageOfA)
      await expect.poll(askOfA, { timeout: 30_000 }).toBeGreaterThan(0)
      const askedAt = await askOfA()

      await browserSession(page)
      const second = server.page('/asks-second', ASKS_WHEN_TOLD)
      await typeInAddressBar(page, second)
      const pageOfB = await guestByUrl(app, second)
      await closeBrowser(page)
      await startSessionIn(page, 'ws-a')
      await askMic(pageOfB)
      await expect.poll(async () => (await osOutlets(app)).dockBadge, { timeout: 30_000 }).toBe('2')
      expect(await askOfA()).toBe(askedAt)
    } finally {
      await server.close()
    }
  })

  test('BB-C75: one site asking the same thing from pages in two sessions is answered once: refusing it in the session on screen answers the other session’s page too and clears its red dot', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(240_000)
    const server = await startEchoServer()
    try {
      const url = server.page('/asks-twice', ASKS_WHEN_TOLD)
      const { guest: guestA, rowA } = await pageInSessionAThenSessionBOnScreen(app, page, env, url)
      await guestA.evaluate(() => (window as unknown as { __askGeo(): void }).__askGeo())
      await expect(rowA).toHaveClass(/\bst-approval\b/, { timeout: 30_000 })

      await browserSession(page)
      await typeInAddressBar(page, `${url}?in-b`)
      const guestB = await guestByUrl(app, `${url}?in-b`)
      await guestB.evaluate(() => (window as unknown as { __askGeo(): void }).__askGeo())
      const deny = page.locator(BROWSER.permissionDeny).first()
      await expect(deny).toBeVisible({ timeout: 30_000 })
      await deny.click()

      await expect(guestB.locator('#geo')).toHaveText(`error:${GEOLOCATION_PERMISSION_DENIED}`, {
        timeout: 30_000
      })
      await expect(guestA.locator('#geo')).toHaveText(`error:${GEOLOCATION_PERMISSION_DENIED}`, {
        timeout: 30_000
      })
      await expect(rowA).not.toHaveClass(/\bst-approval\b/)
    } finally {
      await server.close()
    }
  })

  test('BB-C74: a page in a session not on screen that goes full screen is taken out of it at once, so the session on screen stays as it is and the window can still be clicked', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(240_000)
    const server = await startEchoServer()
    try {
      const { guest, rowA } = await pageInSessionAThenSessionBOnScreen(
        app,
        page,
        env,
        server.page('/full-off-screen', ASKS_WHEN_TOLD)
      )
      const went = await guest.evaluate(() =>
        (window as unknown as { __goFull(): Promise<string> }).__goFull()
      )
      expect(went).toBe('ok')
      await expect
        .poll(() => guest.evaluate(() => document.fullscreenElement === null), { timeout: 30_000 })
        .toBe(true)
      await expect
        .poll(() => page.evaluate(() => document.fullscreenElement === null), { timeout: 30_000 })
        .toBe(true)
      await expect(page.locator(BROWSER.pageFullscreen)).toHaveCount(0)

      await switchToRow(page, rowA)
      await expect(page.locator(BROWSER.pageFullscreen)).toHaveCount(0)
      expect(await guest.evaluate(() => document.fullscreenElement === null)).toBe(true)
    } finally {
      await server.close()
    }
  })

  test('BB-C70: a page "Copy" button\'s writeText() resolves and the grant is recorded, with the real clipboard untouched', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(240_000)
    const server = await startEchoServer()
    try {
      gitInit(env.workspaces.a)

      const spyArmed = await app.evaluate(({ clipboard }) => {
        const g = globalThis as unknown as { __koloftClipboardReads?: number }
        g.__koloftClipboardReads = 0
        const original = clipboard.readText
        clipboard.readText = (type?: 'clipboard' | 'selection'): string => {
          g.__koloftClipboardReads = (g.__koloftClipboardReads ?? 0) + 1
          return original.call(clipboard, type)
        }
        return clipboard.readText !== original
      })
      expect(spyArmed).toBe(true)

      await startSessionIn(page, 'ws-a')
      await browserSession(page)

      await typeInAddressBar(page, server.url('/clipboard'))
      const guest = await guestByUrl(app, server.url('/clipboard'))
      await guest.click('#copy')

      await expect(guest.locator('#result')).toHaveText('resolved', { timeout: 30_000 })

      const reads = await app.evaluate(
        () =>
          (globalThis as unknown as { __koloftClipboardReads?: number }).__koloftClipboardReads ??
          -1
      )
      expect(reads).toBe(0)
    } finally {
      await server.close()
    }
  })

  test('BB-C62: HTTP basic auth challenges only the main frame and shows origin+realm without memory, on its own page with the keys in it, and gone once the page moves on so the next challenge shows (sub-resource half first, so no cached credential can mask it)', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(240_000)
    const server = await startEchoServer()
    try {
      gitInit(env.workspaces.a)
      await startSessionIn(page, 'ws-a')
      await browserSession(page)

      await typeInAddressBar(page, server.url('/auth-sub'))
      const guest = await guestByUrl(app, server.url('/auth-sub'))
      await expect(guest.locator('#auth-sub')).toBeVisible({ timeout: 30_000 })
      await expect.poll(() => server.count('/auth-img'), { timeout: 30_000 }).toBeGreaterThan(0)
      await page.waitForTimeout(2000)
      await expect(page.locator(BROWSER.modal)).toHaveCount(0)

      await typeInAddressBar(page, server.url('/auth'))
      const modal = page.locator(BROWSER.modal)
      await expect(modal).toBeVisible({ timeout: 40_000 })
      await expect(page.locator(`.wb-panel .wb-body ${BROWSER.modal}`)).toBeVisible()
      await expect(modal.getByPlaceholder('Username')).toBeFocused()
      await expect(modal).toContainText(server.origin)
      await expect(modal).toContainText(BASIC_REALM)

      const fields = modal.locator('input')
      expect(await fields.count()).toBeGreaterThan(0)
      const values = await fields.evaluateAll((els) =>
        els.map((el) => (el as HTMLInputElement).value)
      )
      expect(values.every((v) => v === '')).toBe(true)

      await typeInAddressBar(
        page,
        server.page('/after-auth', '<title>after</title><p id="after">after</p>')
      )
      await expect(
        (await guestByUrl(app, server.url('/after-auth'))).locator('#after')
      ).toBeVisible({ timeout: 30_000 })
      await expect(modal).toHaveCount(0)
      await typeInAddressBar(page, server.url('/auth'))
      await expect(modal).toBeVisible({ timeout: 40_000 })
    } finally {
      await server.close()
    }
  })
})
