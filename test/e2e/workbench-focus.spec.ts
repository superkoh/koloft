import fs from 'fs'
import path from 'path'
import { test, expect, expectNoToastAtAnyMomentOfAWindow } from './helpers/app'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import {
  centerTerm,
  clickAppMenuItem,
  focusOwner,
  islandBorderColors,
  litIsland,
  openSessionTerminal,
  panelTerm,
  startSessionIn
} from './helpers/p1'
import {
  BROWSER_MENU_IDS,
  addressField,
  countHandBacksInTheWindow,
  crashGuest,
  guestByUrl,
  guestContents,
  inputMethodIn,
  newWebTab,
  rendererZoomFactor,
  typeInAddressBar
} from './helpers/browser'
import {
  WORKBENCH,
  openFileTab,
  showFilesTab,
  wbActiveTab,
  workbenchPanel
} from './helpers/workbench'
import { startEchoServer, type FixtureServer } from './helpers/fixtureServer'

let server: FixtureServer

const TIME_FOR_A_HAND_BACK_TO_REACH_EVERY_PAGE_MS = 1_000
// PLATFORM§10
const A_HAND_BACK_AS_THE_LINE_FIELD_HEARS_IT = ['document:change', 'line:change']

test.beforeAll(async () => {
  server = await startEchoServer()
})

test.afterAll(async () => {
  await server?.close()
})

async function toggleWorkbench(app: ElectronApplication, page: Page): Promise<void> {
  await clickAppMenuItem(app, page, 'toggle-browser')
}

async function toggleFull(app: ElectronApplication, page: Page): Promise<void> {
  await clickAppMenuItem(app, page, 'toggle-focus-mode')
}

async function sessionWithWebTab(page: Page, url: string): Promise<void> {
  await startSessionIn(page, 'ws-a')
  await newWebTab(page)
  await expect(addressField(page)).toBeVisible({ timeout: 20_000 })
  await typeInAddressBar(page, url)
}

async function aPageTheOwnerTypesInAndAnotherSessionsPage(
  app: ElectronApplication,
  page: Page,
  caseId: string
): Promise<{
  own: Page
  line: Locator
  heard: () => Promise<string[]>
  forgetWhatWasHeard: () => Promise<void>
  aFieldOfTheOtherPageLosesTheCaret: () => Promise<void>
}> {
  await sessionWithWebTab(
    page,
    server.page(
      `/${caseId}-driven`,
      '<!doctype html><input id="name"><button type="button" id="go">go</button>'
    )
  )
  const driven = await guestByUrl(app, `/${caseId}-driven`)
  await startSessionIn(page, 'ws-b')
  await newWebTab(page)
  await typeInAddressBar(
    page,
    server.page(
      `/${caseId}-own`,
      '<!doctype html><input id="line"><div id="block" contenteditable>one two</div>' +
        '<script>window.__heard=[];const types=["blur","focus","focusout","focusin","change"];' +
        'for (const id of ["line","block"]) for (const t of types) document.getElementById(id).addEventListener(t,()=>window.__heard.push(id+":"+t));' +
        'for (const t of types) document.addEventListener(t,()=>window.__heard.push("document:"+t),true)</script>'
    )
  )
  const own = await guestByUrl(app, `/${caseId}-own`)
  return {
    own,
    line: own.locator('#line'),
    heard: () => own.evaluate(() => (window as unknown as { __heard: string[] }).__heard),
    forgetWhatWasHeard: () =>
      own.evaluate(() => {
        ;(window as unknown as { __heard: string[] }).__heard.length = 0
      }),
    aFieldOfTheOtherPageLosesTheCaret: async () => {
      await driven.locator('#name').focus()
      await driven.locator('#go').focus()
    }
  }
}

// PLATFORM§10
function activeTag(page: Page): Promise<string> {
  return page.evaluate(() => (document.activeElement as HTMLElement | null)?.tagName ?? 'NONE')
}

async function holdAnimationFramesLikeABusyMachine(page: Page): Promise<void> {
  await page.evaluate(() => {
    const realRequest = window.requestAnimationFrame.bind(window)
    const realCancel = window.cancelAnimationFrame.bind(window)
    const held = new Map<number, FrameRequestCallback>()
    let nextHeldId = -1
    window.requestAnimationFrame = (cb: FrameRequestCallback): number => {
      const id = nextHeldId--
      held.set(id, cb)
      return id
    }
    window.cancelAnimationFrame = (id: number): void => {
      if (!held.delete(id)) realCancel(id)
    }
    ;(window as unknown as { __releaseHeldFrames: () => void }).__releaseHeldFrames = () => {
      window.requestAnimationFrame = realRequest
      window.cancelAnimationFrame = realCancel
      const now = performance.now()
      const due = [...held.values()]
      held.clear()
      for (const cb of due) {
        try {
          cb(now)
        } catch {}
      }
    }
  })
}

async function releaseHeldFrames(page: Page): Promise<void> {
  await page.evaluate(() =>
    (window as unknown as { __releaseHeldFrames: () => void }).__releaseHeldFrames()
  )
}

async function clickNonFocusableFoldIconKeepingPick(page: Page): Promise<void> {
  await page.locator('.ws-head', { hasText: 'ws-b' }).locator('.fico').click()
}

test.describe('Workbench focus ring: the keys belong to whichever island is lit, and an island is lit exactly when the focus is inside it', () => {
  // PLATFORM§10
  test('T-FX-01: a click inside a guest makes the <webview> the host’s activeElement and lights the panel', async ({
    app,
    page
  }) => {
    test.setTimeout(240_000)
    const url = server.page('/fx01', '<!doctype html><title>FX01</title><p id="p">hello')
    await sessionWithWebTab(page, url)
    const guest = await guestByUrl(app, '/fx01')

    await guest.locator('#p').click({ timeout: 20_000 })

    expect(await activeTag(page)).toBe('WEBVIEW')
    expect(await litIsland(page)).toBe('panel')
  })

  test('T-FX-02: the accent ring follows the focus — conversation, then panel, then neither', async ({
    app,
    page
  }) => {
    test.setTimeout(240_000)
    await startSessionIn(page, 'ws-a')

    await centerTerm(page).click()
    await expect.poll(() => focusOwner(page), { timeout: 15_000 }).toBe('tui')
    await expect.poll(() => litIsland(page), { timeout: 15_000 }).toBe('none')
    const onTui = await islandBorderColors(page)
    expect(onTui.panel).not.toBe(onTui.accent)

    await toggleWorkbench(app, page)
    await expect(workbenchPanel(page)).toBeHidden()
    await toggleWorkbench(app, page)
    await expect(workbenchPanel(page)).toBeVisible()
    await expect.poll(() => litIsland(page), { timeout: 15_000 }).toBe('panel')
    const onPanel = await islandBorderColors(page)
    expect(onPanel.panel).toBe(onPanel.accent)
    expect(onPanel.tui).not.toBe(onPanel.accent)

    await clickNonFocusableFoldIconKeepingPick(page)
    await expect.poll(() => litIsland(page), { timeout: 15_000 }).toBe('none')

    const url = server.page('/fx02', '<!doctype html><title>FX02</title><p id="p">hi')
    await newWebTab(page)
    await typeInAddressBar(page, url)
    const guest = await guestByUrl(app, '/fx02')
    await guest.locator('#p').click({ timeout: 20_000 })
    await expect.poll(() => litIsland(page), { timeout: 15_000 }).toBe('panel')

    await clickNonFocusableFoldIconKeepingPick(page)
    await expect.poll(() => litIsland(page), { timeout: 15_000 }).toBe('none')
  })

  test('T-FX-02b: ⌘⌥→ off a shell carries the caret, so the next Esc reaches the ladder', async ({
    app,
    page
  }) => {
    test.setTimeout(300_000)
    await startSessionIn(page, 'ws-a')
    await openSessionTerminal(app, page)
    await openSessionTerminal(app, page)
    await panelTerm(page).click()
    await expect.poll(() => litIsland(page), { timeout: 15_000 }).toBe('panel')
    const shellLeft = (await wbActiveTab(page).getAttribute('data-wb-tab-id'))!

    await page.keyboard.press('Meta+Alt+ArrowRight')
    await expect(wbActiveTab(page)).not.toHaveAttribute('data-wb-tab-id', shellLeft, {
      timeout: 20_000
    })
    await expect.poll(() => focusOwner(page), { timeout: 15_000 }).toBe('panel')
    expect(await page.evaluate(() => document.activeElement?.closest('.wb-term') !== null)).toBe(
      false
    )

    await page.keyboard.press('Escape')
    await expect.poll(() => focusOwner(page), { timeout: 15_000 }).toBe('tui')
    await expect(workbenchPanel(page)).toBeVisible()
  })

  test('T-FX-03: ⌘R reloads the guest only while the panel is lit', async ({ app, page }) => {
    test.setTimeout(300_000)
    const url = server.page('/fx03', '<!doctype html><title>FX03</title><p id="p">hi')
    await sessionWithWebTab(page, url)
    await guestByUrl(app, '/fx03')
    await expect.poll(() => server.count('/fx03'), { timeout: 20_000 }).toBe(1)

    await centerTerm(page).click()
    await expect.poll(() => focusOwner(page), { timeout: 15_000 }).toBe('tui')
    await expect.poll(() => litIsland(page), { timeout: 15_000 }).toBe('none')
    await clickAppMenuItem(app, page, BROWSER_MENU_IDS.reload)
    await page.waitForTimeout(5000)
    expect(server.count('/fx03')).toBe(1)

    await toggleWorkbench(app, page)
    await toggleWorkbench(app, page)
    await expect.poll(() => litIsland(page), { timeout: 15_000 }).toBe('panel')
    await clickAppMenuItem(app, page, BROWSER_MENU_IDS.reload)
    await expect.poll(() => server.count('/fx03'), { timeout: 20_000 }).toBe(2)
  })

  test('T-FX-04: with the panel lit on a non-web tab, ⌘R is inert and ⌘± zooms the window', async ({
    app,
    page
  }) => {
    test.setTimeout(300_000)
    const url = server.page('/fx04', '<!doctype html><title>FX04</title><p id="p">hi')
    await sessionWithWebTab(page, url)
    await guestByUrl(app, '/fx04')
    await expect.poll(() => server.count('/fx04'), { timeout: 20_000 }).toBe(1)
    expect(await rendererZoomFactor(app)).toBe(1)

    await showFilesTab(page)
    await workbenchPanel(page).click({ position: { x: 5, y: 5 } })
    await expect.poll(() => litIsland(page), { timeout: 15_000 }).toBe('panel')

    await clickAppMenuItem(app, page, BROWSER_MENU_IDS.reload)
    await page.waitForTimeout(5000)
    expect(server.count('/fx04')).toBe(1)

    await clickAppMenuItem(app, page, BROWSER_MENU_IDS.zoomIn)
    // PLATFORM§8
    await expect.poll(() => rendererZoomFactor(app), { timeout: 20_000 }).not.toBe(1)
  })

  test('View ▸ Changes, Files, Web Pages and Terminal (⌘1 to ⌘4) show that category from the conversation and carry the caret into it — the page, the shell, or the panel — and open a shut panel on the way', async ({
    app,
    page
  }) => {
    test.setTimeout(240_000)
    const url = server.page('/fx06', '<!doctype html><title>FX06</title><p id="p">hi')
    await sessionWithWebTab(page, url)
    await guestByUrl(app, '/fx06')
    const shows = async (id: string, category: string): Promise<void> => {
      await centerTerm(page).click()
      await expect.poll(() => focusOwner(page)).toBe('tui')
      await clickAppMenuItem(app, page, id)
      await expect(workbenchPanel(page)).toHaveAttribute('data-category', category, {
        timeout: 20_000
      })
    }

    await shows('show-changes', 'changes')
    await expect.poll(() => focusOwner(page), { timeout: 15_000 }).toBe('panel')

    await shows('show-web', 'web')
    await expect.poll(() => activeTag(page), { timeout: 15_000 }).toBe('WEBVIEW')

    await shows('show-terminal', 'terminal')
    await expect
      .poll(() => page.evaluate(() => !!document.activeElement?.closest('.wb-panel .xterm')), {
        timeout: 15_000
      })
      .toBe(true)

    await shows('show-files', 'files')
    await expect.poll(() => focusOwner(page), { timeout: 15_000 }).toBe('panel')
    expect(await activeTag(page)).not.toBe('WEBVIEW')

    await toggleWorkbench(app, page)
    await expect(workbenchPanel(page)).toBeHidden()
    await clickAppMenuItem(app, page, 'show-web')
    await expect(workbenchPanel(page)).toBeVisible({ timeout: 20_000 })
    await expect(workbenchPanel(page)).toHaveAttribute('data-category', 'web')
    await expect.poll(() => activeTag(page), { timeout: 15_000 }).toBe('WEBVIEW')
  })

  test('T-FX-05: ⇧⌘B lands the caret per kind on the way in, and back in the conversation on the way out', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(420_000)
    const url = server.page('/fx05', '<!doctype html><title>FX05</title><p id="p">hi')
    await sessionWithWebTab(page, url)
    await guestByUrl(app, '/fx05')

    const roundTrip = async (): Promise<void> => {
      await toggleWorkbench(app, page)
      await expect(workbenchPanel(page)).toBeHidden()
      await expect.poll(() => focusOwner(page), { timeout: 15_000 }).toBe('tui')
      await toggleWorkbench(app, page)
      await expect(workbenchPanel(page)).toBeVisible()
    }

    await roundTrip()
    await expect.poll(() => activeTag(page), { timeout: 15_000 }).toBe('WEBVIEW')
    await expect.poll(() => litIsland(page), { timeout: 15_000 }).toBe('panel')

    await showFilesTab(page)
    await roundTrip()
    await expect.poll(() => focusOwner(page), { timeout: 15_000 }).toBe('panel')
    expect(await activeTag(page)).not.toBe('WEBVIEW')

    const doc = path.join(env.workspaces.a, 'fx05.md')
    fs.writeFileSync(doc, '# FX05\n\nbody\n')
    await openFileTab(page, env, doc)
    await roundTrip()
    await expect.poll(() => focusOwner(page), { timeout: 15_000 }).toBe('panel')

    await openSessionTerminal(app, page)
    await roundTrip()
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const el = document.activeElement as HTMLElement | null
            return !!el && el.tagName === 'TEXTAREA' && el.closest('.wb-term') !== null
          }),
        { timeout: 15_000 }
      )
      .toBe(true)

    await toggleWorkbench(app, page)
    await expect.poll(() => focusOwner(page), { timeout: 15_000 }).toBe('tui')
  })

  test('T-FX-06: ⌘⏎ moves the caret into the panel and leaves it there on the way back', async ({
    app,
    page
  }) => {
    test.setTimeout(240_000)
    await startSessionIn(page, 'ws-a')
    await centerTerm(page).click()
    await expect.poll(() => focusOwner(page), { timeout: 15_000 }).toBe('tui')

    await toggleFull(app, page)
    await expect(page.locator(WORKBENCH.panel)).toHaveClass(/full/)
    await expect.poll(() => focusOwner(page), { timeout: 15_000 }).toBe('panel')

    await toggleFull(app, page)
    await expect(page.locator(WORKBENCH.panel)).not.toHaveClass(/full/)
    await expect.poll(() => focusOwner(page), { timeout: 15_000 }).toBe('panel')
    expect(await litIsland(page)).toBe('panel')
  })

  test('T-FX-06b: a caret placed in the panel before ⌘⏎’s own caret frame lands — ⌘⇧F’s search box on a busy machine — stays there', async ({
    app,
    page
  }) => {
    test.setTimeout(240_000)
    const searchInput = page.locator('.wb-panel .ft-search-input')
    await startSessionIn(page, 'ws-a')
    await expect(workbenchPanel(page)).toBeVisible({ timeout: 25_000 })

    await holdAnimationFramesLikeABusyMachine(page)
    await toggleFull(app, page)
    await expect(page.locator(WORKBENCH.panel)).toHaveClass(/full/)
    await clickAppMenuItem(app, page, 'find-files')
    await expect(searchInput).toBeFocused()
    await releaseHeldFrames(page)
    await expect(searchInput).toBeFocused()
  })

  test('T-FX-07: Esc inside a guest belongs to the page, not to the panel’s ladder', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(300_000)
    await startSessionIn(page, 'ws-a')

    const url = server.page(
      '/fx07',
      '<!doctype html><title>FX07</title><p id="p">hi</p>' +
        '<script>window.__esc=false;addEventListener("keydown",e=>{if(e.key==="Escape")window.__esc=true})</script>'
    )
    await newWebTab(page)
    await typeInAddressBar(page, url)
    const guest = await guestByUrl(app, '/fx07')
    await guest.locator('#p').click({ timeout: 20_000 })
    await guest.keyboard.press('Escape')

    await expect
      .poll(() => guest.evaluate(() => (window as unknown as { __esc: boolean }).__esc), {
        timeout: 15_000
      })
      .toBe(true)
    await expect(workbenchPanel(page)).toBeVisible()
    await expect(page.locator(WORKBENCH.panel)).not.toHaveClass(/full/)
  })

  // PLATFORM§10
  test('T-FX-08: when a field of another session’s page loses the caret, the page field the owner types in keeps its caret and selection and hears neither a blur nor a focus, a word open in it holds the hand-back until it is picked, and a page the caret has left for the terminal hears nothing', async ({
    app,
    page
  }) => {
    test.setTimeout(300_000)
    const { own, line, heard, forgetWhatWasHeard, aFieldOfTheOtherPageLosesTheCaret } =
      await aPageTheOwnerTypesInAndAnotherSessionsPage(app, page, 'fx08')
    const { openAWord, pickTheWord } = await inputMethodIn(own)

    await line.click({ timeout: 20_000 })
    await own.keyboard.type('abc')
    await line.evaluate((el) => (el as HTMLInputElement).setSelectionRange(1, 2))
    await forgetWhatWasHeard()
    await aFieldOfTheOtherPageLosesTheCaret()
    await expect.poll(heard).toEqual(A_HAND_BACK_AS_THE_LINE_FIELD_HEARS_IT)
    await expect(line).toBeFocused()
    expect(
      await line.evaluate((el) => {
        const field = el as HTMLInputElement
        return [field.selectionStart, field.selectionEnd]
      })
    ).toEqual([1, 2])

    await own.keyboard.type('d')
    await openAWord()
    await forgetWhatWasHeard()
    await aFieldOfTheOtherPageLosesTheCaret()
    await page.waitForTimeout(TIME_FOR_A_HAND_BACK_TO_REACH_EVERY_PAGE_MS)
    expect(await heard()).toEqual([])
    await pickTheWord()
    await expect.poll(heard).toEqual(A_HAND_BACK_AS_THE_LINE_FIELD_HEARS_IT)

    const block = own.locator('#block')
    await block.click()
    await block.evaluate((el) => getSelection()?.collapse(el.firstChild, 'one '.length))
    await own.keyboard.type('X')
    await forgetWhatWasHeard()
    await aFieldOfTheOtherPageLosesTheCaret()
    await page.waitForTimeout(TIME_FOR_A_HAND_BACK_TO_REACH_EVERY_PAGE_MS)
    expect(await heard()).toEqual([])
    await expect(block).toBeFocused()
    await own.keyboard.type('Y')
    await expect(block).toHaveText('one XYtwo')

    await line.click()
    await own.keyboard.type('e')
    await centerTerm(page).click()
    await expect.poll(() => focusOwner(page)).toBe('tui')
    await forgetWhatWasHeard()
    await aFieldOfTheOtherPageLosesTheCaret()
    await page.waitForTimeout(TIME_FOR_A_HAND_BACK_TO_REACH_EVERY_PAGE_MS)
    expect(await heard()).toEqual([])
  })

  // PLATFORM§10
  test('T-FX-09: a page that crashed while it held the caret raises no error when a field of another session’s page loses the caret', async ({
    app,
    page
  }) => {
    test.setTimeout(300_000)
    const { own, line, heard, forgetWhatWasHeard, aFieldOfTheOtherPageLosesTheCaret } =
      await aPageTheOwnerTypesInAndAnotherSessionsPage(app, page, 'fx09')
    await line.click({ timeout: 20_000 })
    await own.keyboard.type('abc')
    await forgetWhatWasHeard()
    await aFieldOfTheOtherPageLosesTheCaret()
    await expect.poll(heard).toEqual(A_HAND_BACK_AS_THE_LINE_FIELD_HEARS_IT)

    await crashGuest(app, '/fx09-own')
    await expect
      .poll(
        async () => (await guestContents(app)).find((g) => g.url.includes('/fx09-own'))?.crashed
      )
      .toBe(true)
    expect(await activeTag(page)).toBe('WEBVIEW')
    await aFieldOfTheOtherPageLosesTheCaret()
    await expectNoToastAtAnyMomentOfAWindow(page)
  })

  // PLATFORM§10
  test('T-FX-10: the owner leaving a page field for the terminal, with a word open in the field and a hand-back held for it, ends the word, and the hand-back then goes to the terminal, once, while the page field hears nothing', async ({
    app,
    page
  }) => {
    test.setTimeout(300_000)
    const { own, line, heard, forgetWhatWasHeard, aFieldOfTheOtherPageLosesTheCaret } =
      await aPageTheOwnerTypesInAndAnotherSessionsPage(app, page, 'fx10')
    const { openAWord } = await inputMethodIn(own)

    await line.click({ timeout: 20_000 })
    await own.keyboard.type('abc')
    await openAWord()
    await aFieldOfTheOtherPageLosesTheCaret()
    await page.waitForTimeout(TIME_FOR_A_HAND_BACK_TO_REACH_EVERY_PAGE_MS)
    const handBacksInTheWindow = await countHandBacksInTheWindow(page)
    await forgetWhatWasHeard()
    await centerTerm(page).click()
    await expect.poll(() => focusOwner(page)).toBe('tui')
    await expect.poll(handBacksInTheWindow).toBe(1)
    await page.waitForTimeout(TIME_FOR_A_HAND_BACK_TO_REACH_EVERY_PAGE_MS)
    expect(await handBacksInTheWindow()).toBe(1)
    expect(await heard()).toEqual([])
  })
})
