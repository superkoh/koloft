import type { Locator, Page } from '@playwright/test'
import { expect, test } from './helpers/app'
import { launchSettled } from './helpers/blackbox'
import {
  extConfirm,
  extRow,
  extUninstall,
  installExtensions,
  openSettings,
  stageExtension
} from './helpers/extensions'
import { agentRow, openMenu, startSessionIn, waitBooted } from './helpers/p1'

const ROOM_FOR_A_CLICK_TO_CLOSE_A_WINDOW_OR_PRESS_A_BUTTON_MS = 1000

test.describe('Settings ▸ Assist: Koloft Assist', () => {
  test('Assist has a page of its own with no switch and nothing to set for small jobs: only the Butler group with the butler’s row, which shows its pick and opens Plugins ▸ Butler; there the butler’s row opens to its agent, model and thinking, saved as picked, Max offered, and set back to Default once all are Default', async ({
    page
  }) => {
    await waitBooted(page)
    await openSettings(page)
    await page.locator('.set-ni', { hasText: 'Assist' }).click()
    await expect(page.getByRole('switch')).toHaveCount(0)
    await expect(page.getByLabel('Butler name')).toHaveCount(0)
    await expect(page.locator('.set-main .set-grp')).toHaveText(['Butler'])
    await expect(page.getByRole('button', { name: 'Koloft Assist runs on' })).toHaveCount(0)
    await expect(page.locator('.set-main')).not.toContainText('Small jobs')
    await expect(page.locator('.set-main')).not.toContainText('Name a new session')

    const saved = (): Promise<unknown> =>
      page.evaluate(() => window.api.settings.get().then((s) => s.assist))
    await expect.poll(saved).toEqual({ butler: { backend: 'claude' } })
    const butler = page.getByRole('button', { name: /^Alfred: / })
    await expect(butler).toHaveText('Claude')
    await expect(page.locator('.set-row', { has: butler })).toContainText(
      'Set on Plugins ▸ Butler.'
    )
    await butler.click()
    await expect(page.locator('.set-main .set-ph h3')).toHaveText('Butler')
    await expect(page.locator('.set-ni.on')).toHaveText('Plugins')
    await expect(page.getByLabel('Butler name')).toHaveValue('Alfred')
    await expect(butler).toHaveAttribute('aria-expanded', 'false')
    await butler.click()
    await expect(butler).toHaveAttribute('aria-expanded', 'true')

    const pick = page.locator('.set-row.child .fgrid')
    const runsOn = page.getByRole('button', { name: 'Alfred runs on' })
    await expect(runsOn).toHaveText('Claude')
    await runsOn.click()
    await expect(agentRow(page, 'Codex')).toHaveAttribute('aria-disabled', 'true')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('listbox', { name: 'Agents' })).toHaveCount(0)
    await expect(pick.getByRole('button', { name: 'Max', exact: true })).toBeVisible()
    await expect(
      pick.getByRole('button', { name: /^(Default|Opus|Sonnet|Haiku|Fable|Other…)$/ })
    ).toHaveText(['Default', 'Opus', 'Sonnet', 'Haiku', 'Fable', 'Default'])
    await pick.getByRole('button', { name: 'Opus', exact: true }).click()
    await pick.getByRole('button', { name: 'Max', exact: true }).click()
    await expect(butler).toHaveText('Claude · Opus · Max')
    await expect
      .poll(saved)
      .toEqual({ butler: { backend: 'claude', model: 'opus', effort: 'max' } })

    await pick.getByRole('button', { name: 'Default', exact: true }).first().click()
    await pick.getByRole('button', { name: 'Default', exact: true }).last().click()
    await expect(butler).toHaveText('Default')
    await expect.poll(saved).toEqual({})
    await page.locator('.set-ni', { hasText: 'Assist' }).click()
    await expect(page.getByRole('button', { name: /^Alfred: / })).toHaveText('Default')
  })
})

function savedFontSize(page: Page): Promise<number> {
  return page.evaluate(() => window.api.settings.get().then((s) => s.fontSize))
}

test.describe('Settings ▸ Appearance: the terminal font size box', () => {
  test('typing 15 is not clamped at the middle 1, and the clamped size is saved only on Enter or blur, so an out-of-range size is never saved', async ({
    page
  }) => {
    await waitBooted(page)
    await openSettings(page)
    await page.locator('.set-ni', { hasText: 'Appearance' }).click()
    const box = page.getByRole('spinbutton', { name: 'Font size' })
    await expect(box).toHaveValue('13')

    await box.fill('')
    await box.pressSequentially('1')
    await expect(box).toHaveValue('1')
    expect(await savedFontSize(page)).toBe(13)
    await box.pressSequentially('5')
    await expect(box).toHaveValue('15')
    expect(await savedFontSize(page)).toBe(13)
    await box.press('Enter')
    await expect.poll(() => savedFontSize(page)).toBe(15)

    await box.fill('')
    await box.pressSequentially('99')
    await expect(box).toHaveValue('99')
    expect(await savedFontSize(page)).toBe(15)
    await box.blur()
    await expect(box).toHaveValue('32')
    await expect.poll(() => savedFontSize(page)).toBe(32)
  })
})

test.describe('Modal backdrop blur', () => {
  test('opening a modal blurs #root and pauses background animations without backdrop-filter, and clears both on close', async ({
    page
  }) => {
    await waitBooted(page)
    await openSettings(page)

    const openState = await page.evaluate(() => {
      const root = document.getElementById('root')!
      const backdrop = document.querySelector<HTMLElement>('.modal-backdrop')!
      const side = document.querySelector<HTMLElement>('#root .side')!
      return {
        backdropFilter: getComputedStyle(backdrop).backdropFilter,
        rootFilter: getComputedStyle(root).filter,
        sideAnimation: getComputedStyle(side).animationPlayState
      }
    })
    expect(openState.backdropFilter).toBe('none')
    expect(openState.rootFilter).toMatch(/^blur\(/)
    expect(openState.sideAnimation).toBe('paused')

    await page.keyboard.press('Escape')
    await expect(page.locator('.modal-backdrop')).toHaveCount(0)

    const closedState = await page.evaluate(() => {
      const root = document.getElementById('root')!
      const side = document.querySelector<HTMLElement>('#root .side')!
      return {
        rootFilter: getComputedStyle(root).filter,
        sideAnimation: getComputedStyle(side).animationPlayState
      }
    })
    expect(closedState).toEqual({
      rootFilter: 'none',
      sideAnimation: 'running'
    })
  })
})

test.describe('A double click on what opens a window', () => {
  test('leaves the window up with nothing in it pressed, be it a question, a form, a plugin’s window or a question over Settings; Cancel, Esc and a separate click outside still close it, and inside it a double click selects a word and three fast clicks on Larger make the font three sizes larger', async ({
    env
  }) => {
    test.setTimeout(180_000)
    const extension = stageExtension(env, 'base')
    installExtensions(env, [extension])
    const { app, page } = await launchSettled(env)
    try {
      await startSessionIn(page, 'ws-a')

      const chooseInWorkspaceMenu = async (item: string): Promise<void> => {
        await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
        await page.locator('.menu .mi', { hasText: item }).click()
      }
      const secondClickLeavesUp = async (shown: Locator): Promise<void> => {
        await page.mouse.down({ clickCount: 2 })
        await page.mouse.up({ clickCount: 2 })
        await page.waitForTimeout(ROOM_FOR_A_CLICK_TO_CLOSE_A_WINDOW_OR_PRESS_A_BUTTON_MS)
        await expect(shown).toBeVisible()
      }

      const removeQuestion = page.locator('.modal', { hasText: 'Remove workspace' })
      const removeForGood = removeQuestion.getByRole('button', { name: 'Close & remove' })
      await chooseInWorkspaceMenu('Remove workspace')
      await removeForGood.hover()
      await secondClickLeavesUp(removeForGood)
      await removeQuestion.getByRole('button', { name: 'Cancel' }).click()
      await expect(removeQuestion).toHaveCount(0)

      const jobs = page.getByRole('dialog', { name: 'Scheduled jobs' })
      const newJob = jobs.getByRole('button', { name: 'New job' })
      await chooseInWorkspaceMenu('Scheduled jobs…')
      await newJob.hover()
      await secondClickLeavesUp(newJob)
      await page.locator('.modal-backdrop').click({ position: { x: 5, y: 5 } })
      await expect(jobs).toHaveCount(0)

      const defaults = page.getByRole('dialog', { name: 'Session defaults' })
      const cancelDefaults = defaults.getByRole('button', { name: 'Cancel' })
      await chooseInWorkspaceMenu('Session defaults…')
      await cancelDefaults.hover()
      await secondClickLeavesUp(cancelDefaults)
      const instructions = defaults.getByRole('textbox', { name: 'Instructions' })
      await instructions.fill('sparrows sing')
      await instructions.dblclick({ position: { x: 30, y: 9 } })
      expect(
        await instructions.evaluate((el: HTMLTextAreaElement) =>
          el.value.slice(el.selectionStart, el.selectionEnd)
        )
      ).toBe('sparrows')
      await page.keyboard.press('Escape')
      await expect(defaults).toHaveCount(0)

      await openSettings(page)
      await secondClickLeavesUp(page.getByRole('dialog', { name: 'Settings' }))
      await page.locator('.set-ni', { hasText: 'Appearance' }).click()
      const size = page.getByRole('spinbutton', { name: 'Font size' })
      await expect(size).toHaveValue('13')
      await page.getByRole('button', { name: 'Larger' }).click({ clickCount: 3 })
      await expect(size).toHaveValue('16')
      await expect.poll(() => savedFontSize(page)).toBe(16)

      await page.locator('.set-ni', { hasText: 'Extensions' }).click()
      await expect(extRow(page, extension.name)).toHaveCount(1, { timeout: 20_000 })
      await extUninstall(page, extension.name).click()
      await expect(extConfirm(page)).toBeVisible()
      await secondClickLeavesUp(extConfirm(page))
      await extConfirm(page).click({ position: { x: 5, y: 5 } })
      await expect(extConfirm(page)).toHaveCount(0)
    } finally {
      await app.close().catch(() => {})
    }
  })
})
