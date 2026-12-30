import fs from 'fs'
import path from 'path'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { test, expect, launchApp, osOutlets, quitAndClose } from './helpers/app'
import { koloftReadMemoryPressure, memoryPressure, seedSettings, type E2EEnv } from './helpers/env'
import { SESSION_BACKENDS } from '../../src/shared/sessionBackend'
import type { BackendId } from '../../src/shared/types'
import {
  centerTerm,
  clickAppMenuItem,
  runIn,
  startSessionIn,
  switchToRow,
  waitBooted,
  wsRows
} from './helpers/p1'
import {
  BROWSER,
  cdpEndpointOf,
  connectCdp,
  crashGuest,
  guestByTitle,
  guestByUrl,
  guestContents,
  navButton,
  popupPages
} from './helpers/browser'
import { hostResolverSwitch, startEchoServer, type FixtureServer } from './helpers/fixtureServer'
import { wbFrozenTabs, wbTabByTitle } from './helpers/workbench'
import { REMOTE_WS_NAME, killFakeRemote, launchWithRemote, machineHome } from './helpers/remote'
import { installOnTheMachine, koloftInSession, startRemoteTab } from './helpers/remoteTab'

const TWO_READINGS_FIVE_SECONDS_APART_PLUS_ROOM_MS = 40_000
const ONE_MIRROR_PULL_LATE_PLUS_TWO_READINGS_MS = 60_000
const A_TURN_THAT_OUTLASTS_THE_STEPS_BEFORE_THE_DROP_MS = 60_000
const PAGE_HOST_THAT_IS_NOT_THE_MAC = 'remote-page.test'
const SLOW_ENOUGH_TO_SEE_THE_LOADING_BAR_MS = 2000
const SECRET_BAR = '[role="alertdialog"][aria-label="Secret ask"]'

let server: FixtureServer

test.beforeAll(async () => {
  server = await startEchoServer()
})

test.afterAll(async () => {
  await server?.close()
})

function pageNamed(name: string, body = ''): string {
  return server.page(`/${name}`, `<!doctype html><title>${name}</title><p>${name}</p>${body}`)
}

function loadedTab(page: Page, name: string): Locator {
  return wbTabByTitle(page, new RegExp(`^${name}$`))
}

async function openAndShow(page: Page, name: string, body = ''): Promise<void> {
  await runIn(page, centerTerm(page), `/open ${pageNamed(name, body)}`)
  await loadedTab(page, name).click()
}

async function pagesAlive(app: ElectronApplication): Promise<string[]> {
  return (await guestContents(app))
    .map((g) => /^https?:\/\/[^/]+\/([^?#]*)/.exec(g.url)?.[1] ?? '')
    .filter(Boolean)
    .sort()
}

async function audible(app: ElectronApplication, name: string): Promise<boolean | undefined> {
  return (await guestContents(app)).find((g) => g.url.endsWith(`/${name}`))?.audible
}

async function closeTheWindow(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  await expect.poll(async () => (await osOutlets(app)).windowHidden).toBe(true)
}

async function bringTheWindowBackFromTheDock(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ app }) => app.emit('activate'))
  await expect.poll(async () => (await osOutlets(app)).windowHidden).toBe(false)
}

async function tellTheWindowIsMinimized(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].isMinimized = () => true
  })
}

// PLATFORM§5
async function tellTheWindowIsRestored(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.isMinimized = () => false
    win.emit('restore')
    win.emit('show')
  })
}

async function clickIntoThePageInFront(page: Page): Promise<void> {
  await page.locator(`${BROWSER.surface} webview`).click()
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe('WEBVIEW')
}

async function memoryIsNoLongerCritical(env: E2EEnv): Promise<void> {
  memoryPressure(env, 2)
  await expect
    .poll(() => koloftReadMemoryPressure(env, 2), {
      timeout: TWO_READINGS_FIVE_SECONDS_APART_PLUS_ROOM_MS
    })
    .toBe(true)
}

const PLAYS_A_TONE_ONCE_CLICKED = `<button>play</button><script>
  var volume
  document.querySelector('button').onclick = function () {
    var audio = new AudioContext()
    var tone = audio.createOscillator()
    volume = audio.createGain()
    tone.connect(volume).connect(audio.destination)
    tone.start()
  }
</script>`

async function openAndPlay(app: ElectronApplication, page: Page, name: string): Promise<void> {
  await openAndShow(page, name, PLAYS_A_TONE_ONCE_CLICKED)
  await (await guestByUrl(app, `/${name}`)).click('button')
  await expect.poll(() => audible(app, name), { timeout: 30_000 }).toBe(true)
}

const FILLS_ITS_BLANK_IFRAME_AS_OLD_TEXT_EDITORS_DO = `<iframe></iframe><script>
  var editor = document.querySelector('iframe').contentDocument
  editor.open()
  editor.write('<body contenteditable style="height: 80px"></body>')
  editor.close()
</script>`

const PUTS_A_VALUE_INTO_ITS_OWN_FIELD = `<input><script>
  var field = document.querySelector('input')
  field.value = 'by the script'
  field.dispatchEvent(new Event('input', { bubbles: true }))
</script>`

const TYPES_ITS_OWN_TEXT_AS_NEW_EDITORS_DO = `<div contenteditable style="height: 80px"></div><script>
  var typedIn = document.querySelector('div')
  typedIn.addEventListener('beforeinput', function (e) {
    e.preventDefault()
    typedIn.textContent += e.data
  })
</script>`

const PASTED_DRAFT = 'a pasted draft'
const PASTES_A_DRAFT_ITSELF_WHATEVER_THE_CLIPBOARD_HOLDS = `<div contenteditable style="height: 80px"></div><script>
  var pastedIn = document.querySelector('div')
  pastedIn.addEventListener('paste', function (e) {
    e.preventDefault()
    if (e.isTrusted) pastedIn.textContent = '${PASTED_DRAFT}'
  })
</script>`

const PICK_LIST = '<select><option>one</option><option>two</option></select>'

async function clickAndType(guest: Page, field: Locator, text: string): Promise<void> {
  await field.click()
  await guest.keyboard.type(text)
}

async function openAndTypeInItsField(
  app: ElectronApplication,
  page: Page,
  name: string,
  body = '<input>'
): Promise<{ guest: Page; field: Locator }> {
  await openAndShow(page, name, body)
  const guest = await guestByUrl(app, `/${name}`)
  const field = (body.includes('<iframe') ? guest.frameLocator('iframe') : guest).locator('input')
  await clickAndType(guest, field, name)
  await expect(field).toHaveValue(name)
  return { guest, field }
}

test.describe('when memory turns critical, Koloft lets go of the Workbench web pages nobody can see', () => {
  test('the pages of a session whose turn is still running stay, go once the turn is over, and on return the address bar shows the page loading again', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(300_000)
    const slow = server.route('/mid-turn', (_q, res) => {
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'text/html' })
        res.end('<!doctype html><title>mid-turn</title><p>mid-turn</p>')
      }, SLOW_ENOUGH_TO_SEE_THE_LOADING_BAR_MS)
    })
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    const busyRow = wsRows(page, 'ws-a').first()
    const busyTab = (await busyRow.getAttribute('data-tab-id'))!
    await runIn(page, centerTerm(page), `/open ${slow}`)
    await loadedTab(page, 'mid-turn').click()
    await expect((await guestByUrl(app, '/mid-turn')).locator('p')).toHaveText('mid-turn')
    await runIn(page, centerTerm(page), '/hold')
    await expect(busyRow).toHaveClass(/\bst-working\b/, { timeout: 30_000 })

    await startSessionIn(page, 'ws-b')
    await openAndShow(page, 'unused')
    await openAndShow(page, 'on-screen')
    memoryPressure(env, 4)
    await expect
      .poll(() => pagesAlive(app), { timeout: TWO_READINGS_FIVE_SECONDS_APART_PLUS_ROOM_MS })
      .toEqual(['mid-turn', 'on-screen'])

    await page.evaluate((id) => window.api.terminal.write(id, '\x1b'), busyTab)
    await expect(busyRow).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
    await expect
      .poll(() => pagesAlive(app), { timeout: TWO_READINGS_FIVE_SECONDS_APART_PLUS_ROOM_MS })
      .toEqual(['on-screen'])

    await switchToRow(page, busyRow)
    await expect(page.locator(BROWSER.progress)).toBeVisible()
    await expect((await guestByUrl(app, '/mid-turn')).locator('p')).toHaveText('mid-turn')
  })

  test('at warning nothing goes; at critical every hidden page goes — another tab of the shown session, another session’s — the one on screen stays, each comes back by itself when the owner returns to it, and a page hidden later, while memory is still critical, goes too', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(300_000)
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    await openAndShow(page, 'other-session')
    await startSessionIn(page, 'ws-b')
    await openAndShow(page, 'hidden-tab')
    await openAndShow(page, 'on-screen')
    const everyPage = ['hidden-tab', 'on-screen', 'other-session']
    await expect.poll(() => pagesAlive(app)).toEqual(everyPage)

    memoryPressure(env, 2)
    await expect
      .poll(() => koloftReadMemoryPressure(env, 2), {
        timeout: TWO_READINGS_FIVE_SECONDS_APART_PLUS_ROOM_MS
      })
      .toBe(true)
    expect(await pagesAlive(app)).toEqual(everyPage)

    memoryPressure(env, 4)
    await expect
      .poll(() => pagesAlive(app), { timeout: TWO_READINGS_FIVE_SECONDS_APART_PLUS_ROOM_MS })
      .toEqual(['on-screen'])
    await expect(wbFrozenTabs(page)).toHaveCount(1)
    await expect(wbFrozenTabs(page)).toContainText('hidden-tab')
    expect(server.count('/hidden-tab')).toBe(1)
    expect(server.count('/other-session')).toBe(1)

    await wbTabByTitle(page, 'hidden-tab').click()
    await expect.poll(() => server.count('/hidden-tab'), { timeout: 30_000 }).toBe(2)
    await expect((await guestByUrl(app, '/hidden-tab')).locator('p')).toHaveText('hidden-tab')
    await expect
      .poll(() => pagesAlive(app), { timeout: TWO_READINGS_FIVE_SECONDS_APART_PLUS_ROOM_MS })
      .toEqual(['hidden-tab'])

    await switchToRow(page, wsRows(page, 'ws-a').first())
    await expect.poll(() => server.count('/other-session'), { timeout: 30_000 }).toBe(2)
    await expect((await guestByUrl(app, '/other-session')).locator('p')).toHaveText('other-session')
    await expect(page.locator(BROWSER.emptyState)).toHaveCount(0)
    await expect(wbFrozenTabs(page)).toHaveCount(0)
  })

  test('a hidden page stays when an agent is connected to its session’s browser, its session waits for the owner to fill in a field on a page, or it opened a popup that is still open, which stays too, and so does a report whose page was closed, as it could not be loaded again, while a hidden page nobody uses goes in the same moment', async ({
    env
  }) => {
    test.setTimeout(300_000)
    seedSettings(env, { hintsOff: true })
    const presence = path.join(env.home, 'presence.txt')
    fs.writeFileSync(presence, 'active')
    env.launchEnv.KOLOFT_TEST_PRESENCE_FILE = presence
    const app = await launchApp(env)
    const page = await app.firstWindow()
    await waitBooted(page)
    let agent: Awaited<ReturnType<typeof connectCdp>> | undefined
    try {
      await startSessionIn(page, 'ws-a')
      await openAndShow(page, 'beside-the-asked')
      await openAndShow(page, 'asked', '<form action="/asked-done"><input type="password" id="pw">')
      await runIn(page, centerTerm(page), '/koloft secret page "#pw"')
      await expect(page.locator(SECRET_BAR)).toBeVisible({ timeout: 30_000 })

      await startSessionIn(page, 'ws-b')
      agent = await connectCdp(page, await cdpEndpointOf(env))
      const driven = await agent.contexts()[0].newPage()
      await driven.goto(pageNamed('driven'))
      await expect(page.locator(BROWSER.drivenTab)).toHaveCount(1, { timeout: 30_000 })

      await startSessionIn(page, 'ws-a')
      await openAndShow(page, 'opens-a-popup')
      const opener = await guestByUrl(app, '/opens-a-popup')
      await opener.evaluate((url) => {
        ;(window as unknown as { popup: Window | null }).popup = window.open(url)
      }, pageNamed('its-popup'))
      await expect(loadedTab(page, 'its-popup')).toHaveCount(1)
      await openAndShow(
        page,
        'makes-a-report',
        '<button onclick="window.open(window.URL.createObjectURL(new Blob([`<title>its-report</title><h1>total</h1>`], { type: `text/html` })))">report</button>'
      )
      await (await guestByUrl(app, '/makes-a-report')).click('button')
      await expect(loadedTab(page, 'its-report')).toHaveCount(1)
      await loadedTab(page, 'makes-a-report').locator(BROWSER.tabCloseIn).click()
      await expect(loadedTab(page, 'makes-a-report')).toHaveCount(0)
      await openAndShow(page, 'unused')
      await openAndShow(page, 'on-screen')
      await expect
        .poll(() => pagesAlive(app))
        .toEqual(['asked', 'beside-the-asked', 'driven', 'on-screen', 'opens-a-popup', 'unused'])

      memoryPressure(env, 4)
      await expect
        .poll(() => pagesAlive(app), { timeout: TWO_READINGS_FIVE_SECONDS_APART_PLUS_ROOM_MS })
        .toEqual(['asked', 'beside-the-asked', 'driven', 'on-screen', 'opens-a-popup'])
      expect(await driven.title()).toBe('driven')
      expect((await popupPages(app)).sort()).toEqual(['its-popup', 'its-report'])
      await loadedTab(page, 'its-report').click()
      await expect((await guestByTitle(app, 'its-report')).locator('h1')).toHaveText('total')
      expect(
        await opener.evaluate(() => (window as unknown as { popup: Window }).popup.closed)
      ).toBe(false)
    } finally {
      await agent?.close().catch(() => {})
      await quitAndClose(app)
    }
  })

  test('the page in front goes too while the window is minimized or closed to the Dock, and loads again by itself, with no click, when the owner brings the window back, though memory is no longer critical by then, and if the caret was in the page, ⌘W still closes that page’s tab and not the session', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(300_000)
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    const session = (await wsRows(page, 'ws-a').first().getAttribute('data-tab-id'))!
    await openAndShow(page, 'in-front')
    await expect.poll(() => pagesAlive(app)).toEqual(['in-front'])

    await clickIntoThePageInFront(page)
    await tellTheWindowIsMinimized(app)
    memoryPressure(env, 4)
    await expect
      .poll(() => pagesAlive(app), { timeout: TWO_READINGS_FIVE_SECONDS_APART_PLUS_ROOM_MS })
      .toEqual([])
    await memoryIsNoLongerCritical(env)
    expect(server.count('/in-front')).toBe(1)
    await tellTheWindowIsRestored(app)
    await expect.poll(() => server.count('/in-front'), { timeout: 30_000 }).toBe(2)
    await expect((await guestByUrl(app, '/in-front')).locator('p')).toHaveText('in-front')
    expect(
      await page.evaluate((panel) => !!document.activeElement?.closest(panel), BROWSER.surface)
    ).toBe(true)

    await clickIntoThePageInFront(page)
    await closeTheWindow(app)
    memoryPressure(env, 4)
    await expect
      .poll(() => pagesAlive(app), { timeout: TWO_READINGS_FIVE_SECONDS_APART_PLUS_ROOM_MS })
      .toEqual([])
    await memoryIsNoLongerCritical(env)
    expect(server.count('/in-front')).toBe(2)
    await bringTheWindowBackFromTheDock(app)
    await expect.poll(() => server.count('/in-front'), { timeout: 30_000 }).toBe(3)
    await expect((await guestByUrl(app, '/in-front')).locator('p')).toHaveText('in-front')

    await clickAppMenuItem(app, page, 'close-tab')
    await expect(loadedTab(page, 'in-front')).toHaveCount(0)
    await expect(page.locator('.modal')).toHaveCount(0)
    await expect(wsRows(page, 'ws-a').first()).toHaveAttribute('data-tab-id', session)
  })

  test('while the window is closed, a page that plays sound stays, also through a silent stretch of the music, and so do a page an agent drives and the page in front that waits for the owner’s password, while a page nobody uses goes in the same moment', async ({
    env
  }) => {
    test.setTimeout(300_000)
    seedSettings(env, { hintsOff: true })
    const presence = path.join(env.home, 'presence.txt')
    fs.writeFileSync(presence, 'active')
    env.launchEnv.KOLOFT_TEST_PRESENCE_FILE = presence
    const app = await launchApp(env)
    const page = await app.firstWindow()
    await waitBooted(page)
    let agent: Awaited<ReturnType<typeof connectCdp>> | undefined
    try {
      await startSessionIn(page, 'ws-b')
      await openAndPlay(app, page, 'music')
      await openAndPlay(app, page, 'music-gone-silent')
      await openAndShow(page, 'not-used')

      await startSessionIn(page, 'ws-a')
      agent = await connectCdp(page, await cdpEndpointOf(env))
      const driven = await agent.contexts()[0].newPage()
      await driven.goto(pageNamed('driven-unseen'))

      await startSessionIn(page, 'ws-b')
      await openAndShow(page, 'password', '<input type="password" id="pw">')
      await runIn(page, centerTerm(page), '/koloft secret page "#pw"')
      await expect(page.locator(SECRET_BAR)).toBeVisible({ timeout: 30_000 })
      const inUse = ['driven-unseen', 'music', 'music-gone-silent', 'password']
      await expect.poll(() => pagesAlive(app)).toEqual([...inUse, 'not-used'].sort())

      await closeTheWindow(app)
      await (await guestByUrl(app, '/music-gone-silent')).evaluate('volume.gain.value = 0')
      await expect.poll(() => audible(app, 'music-gone-silent'), { timeout: 30_000 }).toBe(false)
      memoryPressure(env, 4)
      await expect
        .poll(() => pagesAlive(app), { timeout: TWO_READINGS_FIVE_SECONDS_APART_PLUS_ROOM_MS })
        .toEqual(inUse)
      expect(await audible(app, 'music-gone-silent')).toBe(false)
      expect(await audible(app, 'music')).toBe(true)
      expect(await driven.title()).toBe('driven-unseen')
    } finally {
      await agent?.close().catch(() => {})
      await quitAndClose(app)
    }
  })

  test('a hidden page in which the owner typed, pasted or ticked something stays with it — behind another tab, of another session, in front of the closed window, in an iframe of the same site, of another site or one the page wrote itself, in an editor that stops the browser’s own typing or pasting and puts the text in by script — while an untouched page and one whose own script filled its field go in the same moment', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(300_000)
    const inFrame = new URL(pageNamed('in-frame', '<input>')).pathname
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    const otherSession = await openAndTypeInItsField(app, page, 'typed-other-session')
    const sameSite = await openAndTypeInItsField(
      app,
      page,
      'typed-same-site-frame',
      `<iframe src="${inFrame}"></iframe>`
    )
    const otherSite = await openAndTypeInItsField(
      app,
      page,
      'typed-other-site-frame',
      `<iframe src="${server.localhostUrl(inFrame)}"></iframe>`
    )
    await openAndShow(page, 'typed-written-frame', FILLS_ITS_BLANK_IFRAME_AS_OLD_TEXT_EDITORS_DO)
    const editorPage = await guestByUrl(app, '/typed-written-frame')
    const editor = editorPage.frameLocator('iframe').locator('body')
    await clickAndType(editorPage, editor, 'typed-written-frame')
    await expect(editor).toHaveText('typed-written-frame')

    await startSessionIn(page, 'ws-b')
    await openAndShow(page, 'untouched', '<input>')
    await openAndShow(page, 'filled-by-script', PUTS_A_VALUE_INTO_ITS_OWN_FIELD)
    await expect((await guestByUrl(app, '/filled-by-script')).locator('input')).toHaveValue(
      'by the script'
    )
    await openAndShow(page, 'ticked', '<input type="checkbox">')
    const box = (await guestByUrl(app, '/ticked')).locator('input')
    await box.click()
    await expect(box).toBeChecked()
    await openAndShow(page, 'typed-by-script-editor', TYPES_ITS_OWN_TEXT_AS_NEW_EDITORS_DO)
    const ownTyping = await guestByUrl(app, '/typed-by-script-editor')
    const typedInto = ownTyping.locator('div')
    await clickAndType(ownTyping, typedInto, 'typed-by-script-editor')
    await expect(typedInto).toHaveText('typed-by-script-editor')
    await openAndShow(
      page,
      'pasted-by-script-editor',
      PASTES_A_DRAFT_ITSELF_WHATEVER_THE_CLIPBOARD_HOLDS
    )
    const ownPasting = await guestByUrl(app, '/pasted-by-script-editor')
    const pastedInto = ownPasting.locator('div')
    await pastedInto.click()
    await ownPasting.keyboard.press('Meta+v')
    await expect(pastedInto).toHaveText(PASTED_DRAFT)
    const inFront = await openAndTypeInItsField(app, page, 'typed-in-front')
    const touched = [
      'pasted-by-script-editor',
      'ticked',
      'typed-by-script-editor',
      'typed-in-front',
      'typed-other-session',
      'typed-other-site-frame',
      'typed-same-site-frame',
      'typed-written-frame'
    ]
    await expect
      .poll(() => pagesAlive(app))
      .toEqual([...touched, 'filled-by-script', 'untouched'].sort())

    await closeTheWindow(app)
    memoryPressure(env, 4)
    await expect
      .poll(() => pagesAlive(app), { timeout: TWO_READINGS_FIVE_SECONDS_APART_PLUS_ROOM_MS })
      .toEqual(touched)
    await expect(box).toBeChecked()
    await expect(editor).toHaveText('typed-written-frame')
    await expect(typedInto).toHaveText('typed-by-script-editor')
    await expect(pastedInto).toHaveText(PASTED_DRAFT)
    await expect(otherSession.field).toHaveValue('typed-other-session')
    await expect(sameSite.field).toHaveValue('typed-same-site-frame')
    await expect(otherSite.field).toHaveValue('typed-other-site-frame')
    await expect(inFront.field).toHaveValue('typed-in-front')
  })

  test('a hidden page the owner typed in goes like any other once its form was sent, a link was followed, or the iframe with the text went to another page or was removed, also when another page crashed after typing, or the owner went on and came Back to a page they never touched, while a page that only changed its own address and only pretended to be left keeps the text, and so does one the owner came Back to, where the browser put in again the text they typed or the choice they made', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(300_000)
    const formSentTo = (url: string): string => `<form action="${url}"><input name="q"></form>`
    const inFrame = new URL(
      pageNamed('form-in-frame', formSentTo(server.localhostUrl('/sent-in-frame')))
    ).pathname
    pageNamed('sent-in-frame')
    const frame = `<iframe src="${inFrame}"></iframe>`
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')

    const form = await openAndTypeInItsField(app, page, 'form', formSentTo(pageNamed('sent')))
    await form.guest.keyboard.press('Enter')
    await expect(form.guest.locator('p')).toHaveText('sent')

    const link = `<a href="${pageNamed('followed')}">on</a>`
    const followTheLink = async (guest: Page): Promise<void> => {
      await guest.click('a')
      await expect(guest.locator('p')).toHaveText('followed')
    }
    const linked = await openAndTypeInItsField(app, page, 'has-a-link', `<input>${link}`)
    await followTheLink(linked.guest)

    const cameBack = await openAndTypeInItsField(app, page, 'typed-and-back', `<input>${link}`)
    await followTheLink(cameBack.guest)
    await navButton(page, 'Back').click()
    await expect(cameBack.guest.locator('p')).toHaveText('typed-and-back')
    await expect(cameBack.field).toHaveValue('typed-and-back')

    await openAndShow(page, 'picked-and-back', `${PICK_LIST}${link}`)
    const picked = await guestByUrl(app, '/picked-and-back')
    const pickList = picked.locator('select')
    await picked.click('p')
    await pickList.focus()
    await picked.keyboard.type('two')
    await expect(pickList).toHaveValue('two')
    await followTheLink(picked)
    await navButton(page, 'Back').click()
    await expect(picked.locator('p')).toHaveText('picked-and-back')
    await expect(pickList).toHaveValue('two')

    await openAndShow(
      page,
      'untouched-and-back',
      `<input type="checkbox"><input value="set by the page">${PICK_LIST}${link}`
    )
    const untouched = await guestByUrl(app, '/untouched-and-back')
    await followTheLink(untouched)
    await navButton(page, 'Back').click()
    await expect(untouched.locator('p')).toHaveText('untouched-and-back')

    await startSessionIn(page, 'ws-b')
    const moved = await openAndTypeInItsField(app, page, 'frame-moved-on', frame)
    await moved.guest.keyboard.press('Enter')
    await expect(moved.guest.frameLocator('iframe').locator('p')).toHaveText('sent-in-frame')

    const removed = await openAndTypeInItsField(app, page, 'frame-removed', frame)
    await removed.guest.evaluate(() => document.querySelector('iframe')!.remove())

    const samePage = await openAndTypeInItsField(app, page, 'new-address-only')
    await samePage.guest.evaluate(() => history.pushState({}, '', '?step=2'))
    await expect.poll(() => samePage.guest.url()).toContain('?step=2')
    await samePage.guest.evaluate(() => window.dispatchEvent(new Event('pagehide')))

    await openAndTypeInItsField(app, page, 'crashed')
    await crashGuest(app, '/crashed')
    await expect(page.locator(BROWSER.crashPlaceholder)).toBeVisible({ timeout: 30_000 })

    await openAndShow(page, 'on-screen')
    const aliveBesideTheCrashed = async (): Promise<string[]> =>
      (await pagesAlive(app)).filter((name) => name !== 'crashed')
    await expect
      .poll(aliveBesideTheCrashed)
      .toEqual([
        'followed',
        'frame-moved-on',
        'frame-removed',
        'new-address-only',
        'on-screen',
        'picked-and-back',
        'sent',
        'typed-and-back',
        'untouched-and-back'
      ])

    memoryPressure(env, 4)
    await expect
      .poll(aliveBesideTheCrashed, { timeout: TWO_READINGS_FIVE_SECONDS_APART_PLUS_ROOM_MS })
      .toEqual(['new-address-only', 'on-screen', 'picked-and-back', 'typed-and-back'])
    await expect(samePage.field).toHaveValue('new-address-only')
    await expect(cameBack.field).toHaveValue('typed-and-back')
    await expect(pickList).toHaveValue('two')
  })
})

const LONG_TURN_ON_THE_MACHINE: Record<
  BackendId,
  { line: string; endKey?: string; lengthFile?: string }
> = {
  claude: { line: '/hold', endKey: '\x1b' },
  codex: { line: '/busy', lengthFile: 'fake-codex-busy-ms' },
  agy: { line: 'a long turn', lengthFile: 'fake-agy-delay' }
}

async function agentOnTheMachineOpens(page: Page, tabId: string, name: string): Promise<void> {
  const url = server.hostUrl(PAGE_HOST_THAT_IS_NOT_THE_MAC, new URL(pageNamed(name)).pathname)
  expect(await koloftInSession(page, tabId, `open ${url}`)).toBe('0')
  await expect.poll(() => server.count(`/${name}`), { timeout: 30_000 }).toBe(1)
}

for (const backend of SESSION_BACKENDS)
  test(`a ${backend} session on a machine reached over SSH: while its turn runs its hidden pages stay, once the turn is over they go, the one on screen stays, and each loads again by itself when the owner comes back to it`, async ({
    env
  }) => {
    test.setTimeout(300_000)
    installOnTheMachine(env, backend)
    env.extraArgs.push(hostResolverSwitch([PAGE_HOST_THAT_IS_NOT_THE_MAC]))
    const [hidden, shown, localHidden, localShown] = [
      'hidden',
      'shown',
      'local-hidden',
      'local-shown'
    ].map((n) => `${backend}-${n}`)
    const { app, page } = await launchWithRemote(env)
    try {
      const remoteTab = await startRemoteTab(page, env, backend)
      const remoteRow = wsRows(page, REMOTE_WS_NAME).first()
      await switchToRow(page, remoteRow)
      await agentOnTheMachineOpens(page, remoteTab, hidden)
      await agentOnTheMachineOpens(page, remoteTab, shown)
      await loadedTab(page, shown).click()

      await startSessionIn(page, 'ws-a', backend === 'claude' ? {} : { method: 'Claude' })
      await openAndShow(page, localHidden)
      await openAndShow(page, localShown)
      await expect
        .poll(() => pagesAlive(app))
        .toEqual([hidden, localHidden, localShown, shown].sort())

      const turn = LONG_TURN_ON_THE_MACHINE[backend]
      const typeIntoRemote = (text: string): Promise<void> =>
        page.evaluate(([tab, t]) => window.api.terminal.write(tab, t), [remoteTab, text])
      if (turn.lengthFile)
        fs.writeFileSync(
          path.join(machineHome(env), turn.lengthFile),
          String(A_TURN_THAT_OUTLASTS_THE_STEPS_BEFORE_THE_DROP_MS)
        )
      await typeIntoRemote(turn.line + '\r')
      await expect(remoteRow).toHaveClass(/\bst-working\b/, { timeout: 30_000 })
      memoryPressure(env, 4)
      await expect
        .poll(() => pagesAlive(app), { timeout: TWO_READINGS_FIVE_SECONDS_APART_PLUS_ROOM_MS })
        .toEqual([hidden, localShown, shown].sort())

      if (turn.endKey) await typeIntoRemote(turn.endKey)
      await expect
        .poll(() => pagesAlive(app), {
          timeout:
            A_TURN_THAT_OUTLASTS_THE_STEPS_BEFORE_THE_DROP_MS +
            ONE_MIRROR_PULL_LATE_PLUS_TWO_READINGS_MS
        })
        .toEqual([localShown])
      expect(server.count(`/${hidden}`)).toBe(1)
      expect(server.count(`/${shown}`)).toBe(1)

      await switchToRow(page, remoteRow)
      await expect.poll(() => server.count(`/${shown}`), { timeout: 30_000 }).toBe(2)
      await expect((await guestByUrl(app, `/${shown}`)).locator('p')).toHaveText(shown)
      await expect(wbFrozenTabs(page)).toHaveCount(1)
      await expect(wbFrozenTabs(page)).toContainText(hidden)
      await expect
        .poll(() => pagesAlive(app), { timeout: TWO_READINGS_FIVE_SECONDS_APART_PLUS_ROOM_MS })
        .toEqual([shown])

      await wbTabByTitle(page, hidden).click()
      await expect.poll(() => server.count(`/${hidden}`), { timeout: 30_000 }).toBe(2)
      await expect((await guestByUrl(app, `/${hidden}`)).locator('p')).toHaveText(hidden)
    } finally {
      await quitAndClose(app)
      killFakeRemote(env)
    }
  })
