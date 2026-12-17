import type { Page } from '@playwright/test'
import { expect, test } from './helpers/app'
import { openSettings } from './helpers/extensions'
import { agentRow, waitBooted } from './helpers/p1'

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
