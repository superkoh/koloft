import { execFileSync } from 'child_process'
import type { Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { waitBooted } from './helpers/p1'

function caffeinateChildrenOf(pid: number): string[] {
  const out = execFileSync('ps', ['-ax', '-o', 'ppid=,command='], { encoding: 'utf8' })
  return out
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith(`${pid} `))
    .map((l) => l.slice(String(pid).length + 1).trim())
    .filter((cmd) => cmd.startsWith('caffeinate '))
}

test.describe('keep awake (caffeinate)', () => {
  test.skip(process.platform !== 'darwin', 'caffeinate is a macOS binary')

  test('held from boot by one caffeinate -dims -w <main pid> child, released by the titlebar switch, held again on the second click', async ({
    app,
    page
  }) => {
    await waitBooted(page)
    const mainPid = app.process().pid!

    // PLATFORM§3
    await expect
      .poll(() => caffeinateChildrenOf(mainPid), { timeout: 10_000 })
      .toEqual([`caffeinate -dims -w ${mainPid}`])
    const btn = page.locator('.tb-ico[aria-label="Keep Mac awake"]')
    await expect(btn).toHaveClass(/\bon\b/)
    await expect(btn).toHaveAttribute('aria-pressed', 'true')

    await btn.click()
    await expect.poll(() => caffeinateChildrenOf(mainPid), { timeout: 10_000 }).toEqual([])
    await expect(btn).not.toHaveClass(/\bon\b/)
    await expect
      .poll(() => page.evaluate(() => window.api.settings.get().then((s) => s.keepAwake)))
      .toBe(false)

    await btn.click()
    await expect
      .poll(() => caffeinateChildrenOf(mainPid), { timeout: 10_000 })
      .toEqual([`caffeinate -dims -w ${mainPid}`])
    await expect(btn).toHaveClass(/\bon\b/)
  })

  test('the View menu checkbox flips the same setting and the titlebar follows', async ({
    app,
    page
  }) => {
    await waitBooted(page)
    const mainPid = app.process().pid!
    await expect.poll(() => caffeinateChildrenOf(mainPid), { timeout: 10_000 }).toHaveLength(1)

    const clickMenu = (): Promise<void> =>
      app.evaluate(({ Menu }) => {
        Menu.getApplicationMenu()!.getMenuItemById('keep-awake')!.click()
      })
    await clickMenu()
    await expect.poll(() => caffeinateChildrenOf(mainPid), { timeout: 10_000 }).toEqual([])
    const btn = page.locator('.tb-ico[aria-label="Keep Mac awake"]')
    await expect(btn).not.toHaveClass(/\bon\b/)
    await expect
      .poll(() =>
        app.evaluate(
          ({ Menu }) => Menu.getApplicationMenu()!.getMenuItemById('keep-awake')!.checked
        )
      )
      .toBe(false)

    await clickMenu()
    await expect.poll(() => caffeinateChildrenOf(mainPid), { timeout: 10_000 }).toHaveLength(1)
    await expect(btn).toHaveClass(/\bon\b/)
  })
})

test.describe('sessions ask what’s next (the switch beside Keep Mac awake)', () => {
  const askSwitch = (page: Page) => page.locator('.tb-ico[aria-label="Sessions ask what’s next"]')
  const saved = (page: Page): Promise<boolean> =>
    page.evaluate(() => window.api.settings.get().then((s) => s.sessionsAskWhatIsNext))

  test('is on in a new profile, a click turns it off and saves that, it is still off after a relaunch, and a second click turns it back on', async ({
    env
  }) => {
    const first = await launchApp(env)
    try {
      const page = await first.firstWindow()
      await waitBooted(page)
      const btn = askSwitch(page)
      await expect(btn).toHaveClass(/\bon\b/)
      await expect(btn).toHaveAttribute('aria-pressed', 'true')
      expect(await saved(page)).toBe(true)

      await btn.click()
      await expect(btn).not.toHaveClass(/\bon\b/)
      await expect(btn).toHaveAttribute('aria-pressed', 'false')
      await expect.poll(() => saved(page)).toBe(false)
    } finally {
      await quitAndClose(first)
    }

    const second = await launchApp(env)
    try {
      const page = await second.firstWindow()
      await waitBooted(page)
      const btn = askSwitch(page)
      await expect(btn).toHaveAttribute('aria-pressed', 'false')
      await expect(btn).not.toHaveClass(/\bon\b/)

      await btn.click()
      await expect(btn).toHaveClass(/\bon\b/)
      await expect(btn).toHaveAttribute('aria-pressed', 'true')
      await expect.poll(() => saved(page)).toBe(true)
    } finally {
      await quitAndClose(second)
    }
  })
})
