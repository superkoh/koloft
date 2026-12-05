import fs from 'fs'
import path from 'path'
import type { Locator, Page } from '@playwright/test'
import type { Terminal } from '@xterm/xterm'
import { test, expect, launchApp, pendingAttention, quitAndClose } from './helpers/app'
import {
  centerTerm,
  focusOwner,
  processAlive,
  readCalls,
  resumedId,
  setNextSessionTitle,
  startSessionIn,
  terminalText,
  termIds,
  waitBooted,
  waitForCalls,
  wsRows
} from './helpers/p1'
import { EDIT, editReady, typeAtEnd } from './helpers/editPane'
import { openFileTab, workbenchPanel } from './helpers/workbench'
import { seedSettings } from './helpers/env'

const WAITING_TO_IDLE_MS = 1000
const IDLE_TO_CLOSE_AND_EACH_REFUSAL_MS = 3000
const ONE_CLOSE_WINDOW_WITH_MARGIN_MS = 4000
// CC§12
const FULLSCREEN_TUI_MOUSE_AND_FOCUS_REPORTS_ON =
  '\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1004h\x1b[?1006h'
const OLD_SCREEN_FOCUS_OUT_AND_MOUSE_MOVE = '\x1b[O\x1b[<35;10;10M'
const PRINTF_FULLSCREEN_TUI_MOUSE_AND_FOCUS_REPORTS_ON =
  '\\033[?1000h\\033[?1002h\\033[?1003h\\033[?1004h\\033[?1006h'
const HOLD_OLD_SCREEN_ON_WAKE_MS = 30_000

function mouseTrackingMode(page: Page, id: string): Promise<string> {
  return page.evaluate((tabId) => {
    const terms = (window as unknown as { __koloftTerms: Record<string, Terminal> }).__koloftTerms
    return terms[tabId].modes.mouseTrackingMode
  }, id)
}

test('an idle session goes to sleep quietly, its needs-you mark unseen and kept: its process ends but its row, red dot, tab and screen stay; an unsaved edit and the open tab keep their process; clicking it wakes the same session in that tab, and a line typed while it wakes, one typed after, and a paste still sent to its old tab, reach it with nothing from the mouse moves and focus reports its old screen sent', async ({
  env
}) => {
  test.setTimeout(120_000)
  env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
  env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_CLOSE_AND_EACH_REFUSAL_MS)
  seedSettings(env, { hintsOff: true })
  const editable = path.join(env.workspaces.b, 'notes.txt')
  fs.writeFileSync(editable, 'koloft-e2e-idle-close\n')

  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await waitBooted(page)
    const row = (title: string): Locator => page.locator('.ws .ws-tab', { hasText: title })

    setNextSessionTitle(env, 'Idle A')
    await startSessionIn(page, 'ws-a')
    const [a] = await waitForCalls(env, 1)

    setNextSessionTitle(env, 'Unsaved B')
    await startSessionIn(page, 'ws-b')
    const [, b] = await waitForCalls(env, 2)
    await expect(workbenchPanel(page)).toBeVisible({ timeout: 25_000 })
    await openFileTab(page, env, editable)
    await page.locator(EDIT.tabEdit).click()
    await editReady(page, 'koloft-e2e-idle-close')
    await typeAtEnd(page, 'unsaved')
    await expect(page.locator(EDIT.dirty)).toBeVisible()

    setNextSessionTitle(env, 'Open C')
    await startSessionIn(page, 'ws-a')
    const [, , c] = await waitForCalls(env, 3)
    await expect(row('Open C')).toHaveClass(/\bactive\b/)

    await expect.poll(() => pendingAttention(page), { timeout: 25_000 }).toHaveLength(3)

    const asleepTab = await row('Idle A').getAttribute('data-tab-id')
    await expect.poll(() => processAlive(a.pid), { timeout: 40_000 }).toBe(false)
    await page.waitForTimeout(ONE_CLOSE_WINDOW_WITH_MARGIN_MS)
    await expect(row('Idle A')).toHaveClass(/\bst-idle\b/)
    await expect(row('Idle A')).not.toHaveClass(/\bactive\b/)
    expect(await row('Idle A').getAttribute('data-tab-id')).toBe(asleepTab)
    expect((await pendingAttention(page)).map((e) => e.tabId)).toContain(asleepTab)
    await expect(row('Idle A').locator('.ws-tab-unread')).toHaveCount(1)
    const frozen = await terminalText(page, asleepTab!)
    expect(frozen).toContain(a.sessionId)
    expect(frozen).not.toContain('Resume this session with')

    await expect(page.locator('.toast-msg')).toHaveCount(0)
    await expect(page.locator('.modal')).toHaveCount(0)
    expect(await app.evaluate(({ app }) => app.dock?.getBadge?.() ?? '')).toBe('')

    expect(processAlive(b.pid)).toBe(true)
    expect(processAlive(c.pid)).toBe(true)
    await expect(row('Unsaved B')).not.toHaveClass(/\bcold\b/)
    await expect(row('Open C')).not.toHaveClass(/\bcold\b/)
    expect(readCalls(env)).toHaveLength(3)

    await page.evaluate(
      ([id, modes]) => {
        const terms = (window as unknown as { __koloftTerms: Record<string, Terminal> })
          .__koloftTerms
        terms[id].write(modes)
      },
      [asleepTab!, FULLSCREEN_TUI_MOUSE_AND_FOCUS_REPORTS_ON]
    )
    await row('Idle A').click()
    await expect(row('Idle A')).toHaveClass(/\bactive\b/)
    await expect.poll(() => focusOwner(page)).toBe('tui')
    const screen = (await centerTerm(page).boundingBox())!
    await page.mouse.move(screen.x + 20, screen.y + 20)
    await page.mouse.move(screen.x + screen.width / 2, screen.y + screen.height / 2, {
      steps: 15
    })
    await page.keyboard.type('/answer typed while waking')
    await page.keyboard.press('Enter')
    const calls = await waitForCalls(env, 4)
    expect(resumedId(calls[3])).toBe(a.sessionId)
    await expect(row('Idle A')).not.toHaveAttribute('data-tab-id', asleepTab!)
    const wokenTab = await row('Idle A').getAttribute('data-tab-id')
    await expect
      .poll(() => terminalText(page, wokenTab!), { timeout: 30_000 })
      .toContain('answered: typed while waking')
    await page.evaluate(
      ([id, reports]) => window.api.terminal.write(id, reports),
      [asleepTab!, OLD_SCREEN_FOCUS_OUT_AND_MOUSE_MOVE]
    )
    await page.evaluate(
      (id) => window.api.terminal.write(id, '/answer after the handover\r'),
      wokenTab!
    )
    await expect
      .poll(() => terminalText(page, wokenTab!), { timeout: 30_000 })
      .toContain('answered: after the handover')
    await page.evaluate(
      (id) => window.api.terminal.paste(id, '/answer pasted into the old tab', '\r'),
      asleepTab!
    )
    await expect
      .poll(() => terminalText(page, wokenTab!), { timeout: 30_000 })
      .toContain('answered: pasted into the old tab')
    await expect.poll(() => termIds(page), { timeout: 30_000 }).not.toContain(asleepTab)
    await expect(wsRows(page, 'ws-a')).toHaveCount(2)
  } finally {
    await quitAndClose(app)
  }
})

// CC§9
test('a session that wakes into Claude asking whether to trust its folder shows that question within seconds instead of its old screen, and the answer typed into it lets the session carry on in that tab', async ({
  env
}) => {
  test.setTimeout(120_000)
  env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
  env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_CLOSE_AND_EACH_REFUSAL_MS)
  seedSettings(env, { hintsOff: true })

  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await waitBooted(page)
    const row = (title: string): Locator => page.locator('.ws .ws-tab', { hasText: title })

    setNextSessionTitle(env, 'Asks trust A')
    await startSessionIn(page, 'ws-a')
    const [a] = await waitForCalls(env, 1)
    setNextSessionTitle(env, 'Open B')
    await startSessionIn(page, 'ws-b')
    await waitForCalls(env, 2)

    await expect.poll(() => processAlive(a.pid), { timeout: 40_000 }).toBe(false)
    await page.waitForTimeout(ONE_CLOSE_WINDOW_WITH_MARGIN_MS)
    await expect(row('Asks trust A')).toHaveClass(/\bst-idle\b/)
    const before = new Set(await termIds(page))

    fs.writeFileSync(path.join(env.home, 'fake-claude-trust-question'), a.sessionId)
    await row('Asks trust A').click()
    const calls = await waitForCalls(env, 3)
    expect(resumedId(calls[2])).toBe(a.sessionId)
    let woken = ''
    await expect
      .poll(async () => (woken = (await termIds(page)).find((id) => !before.has(id)) ?? ''))
      .not.toBe('')
    await expect
      .poll(
        () =>
          page.evaluate((id) => {
            const terms = (window as unknown as { __koloftTerms: Record<string, Terminal> })
              .__koloftTerms
            const wrap = terms[id]?.element?.closest('.term-wrap') as HTMLElement | null
            return !!wrap && wrap.style.display !== 'none' && wrap.style.visibility !== 'hidden'
          }, woken),
        { timeout: 15_000 }
      )
      .toBe(true)
    expect(await terminalText(page, woken)).toContain('Quick safety check')
    await expect.poll(() => focusOwner(page)).toBe('tui')

    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await expect(row('Asks trust A')).toHaveAttribute('data-tab-id', woken, { timeout: 30_000 })
    await page.keyboard.type('/answer after trusting')
    await page.keyboard.press('Enter')
    await expect
      .poll(() => terminalText(page, woken), { timeout: 30_000 })
      .toContain('answered: after trusting')
  } finally {
    await quitAndClose(app)
  }
})

// CC§12
test("a sleeping tab whose program turned on mouse and focus reports before it ended still lets a mouse drag select its old screen's text while it wakes", async ({
  env
}) => {
  test.setTimeout(120_000)
  env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
  env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_CLOSE_AND_EACH_REFUSAL_MS)
  seedSettings(env, { hintsOff: true })

  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await waitBooted(page)
    const row = (title: string): Locator => page.locator('.ws .ws-tab', { hasText: title })

    setNextSessionTitle(env, 'Mouse A')
    await startSessionIn(page, 'ws-a')
    const [a] = await waitForCalls(env, 1)
    const asleepTab = (await row('Mouse A').getAttribute('data-tab-id'))!
    await page.evaluate(
      ([id, line]) => window.api.terminal.write(id, line),
      [asleepTab, `/sh printf '${PRINTF_FULLSCREEN_TUI_MOUSE_AND_FOCUS_REPORTS_ON}'\r`]
    )
    await expect
      .poll(() => terminalText(page, asleepTab), { timeout: 15_000 })
      .toContain('sh exit=0')
    expect(await mouseTrackingMode(page, asleepTab)).not.toBe('none')

    setNextSessionTitle(env, 'Open B')
    await startSessionIn(page, 'ws-b')
    await waitForCalls(env, 2)

    await expect.poll(() => processAlive(a.pid), { timeout: 40_000 }).toBe(false)
    await page.waitForTimeout(ONE_CLOSE_WINDOW_WITH_MARGIN_MS)
    await expect(row('Mouse A')).toHaveClass(/\bst-idle\b/)
    await expect.poll(() => mouseTrackingMode(page, asleepTab)).toBe('none')

    fs.writeFileSync(path.join(env.home, 'fake-claude-delay'), String(HOLD_OLD_SCREEN_ON_WAKE_MS))
    await row('Mouse A').click()
    await waitForCalls(env, 3)
    expect(await termIds(page)).toContain(asleepTab)
    const screen = await page.evaluate((id) => {
      const terms = (window as unknown as { __koloftTerms: Record<string, Terminal> }).__koloftTerms
      const r = terms[id].element!.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height }
    }, asleepTab)
    expect(screen.width).toBeGreaterThan(0)
    await page.mouse.move(screen.x + 10, screen.y + 10)
    await page.mouse.down()
    await page.mouse.move(screen.x + screen.width / 2, screen.y + screen.height / 2, {
      steps: 10
    })
    await page.mouse.up()
    expect(
      await page.evaluate((id) => {
        const terms = (window as unknown as { __koloftTerms: Record<string, Terminal> })
          .__koloftTerms
        return terms[id].getSelection()
      }, asleepTab)
    ).not.toBe('')
  } finally {
    await quitAndClose(app)
  }
})

test('a Keep running session never goes to sleep for being idle, while an ordinary one beside it does, needs-you mark and all', async ({
  env
}) => {
  test.setTimeout(120_000)
  env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
  env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_CLOSE_AND_EACH_REFUSAL_MS)
  seedSettings(env, { hintsOff: true })

  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await waitBooted(page)
    const row = (title: string): Locator => page.locator('.ws .ws-tab', { hasText: title })

    setNextSessionTitle(env, 'Resident A')
    await startSessionIn(page, 'ws-a')
    const [a] = await waitForCalls(env, 1)
    await row('Resident A').click({ button: 'right' })
    await page.locator('.menu .mi', { hasText: 'Keep running' }).click()
    await expect(row('Resident A').locator('.ws-tab-resident')).toBeVisible()

    setNextSessionTitle(env, 'Idle C')
    await startSessionIn(page, 'ws-b')
    const [, c] = await waitForCalls(env, 2)
    setNextSessionTitle(env, 'Open B')
    await startSessionIn(page, 'ws-a')
    await waitForCalls(env, 3)

    await expect.poll(() => pendingAttention(page), { timeout: 25_000 }).toHaveLength(3)

    await expect.poll(() => processAlive(c.pid), { timeout: 40_000 }).toBe(false)
    expect(processAlive(a.pid)).toBe(true)
    await expect(row('Resident A')).not.toHaveClass(/\bcold\b/)
    await expect(row('Idle C')).toHaveClass(/\bst-idle\b/)
  } finally {
    await quitAndClose(app)
  }
})
