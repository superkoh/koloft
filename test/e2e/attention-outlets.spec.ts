import { test, expect, osOutlets, pendingAttention } from './helpers/app'
import { centerTerm, runIn, startSessionIn, waitBooted, wsRows } from './helpers/p1'
import { ATTENTION_REASON, PLACEHOLDER_TITLES, asksTheOwner } from '../../src/shared/types'

test('one bar per session carries working, approval and waiting side by side; a red dot marks exactly the rows whose session asks the owner and a hollow ring the rows with a finished turn nobody has seen; no roll-up, Needs-you strip or toast says it, while the Dock badge counts only the asking sessions and each mark raises an OS notification naming its session, why, and its folder', async ({
  app,
  page
}) => {
  test.setTimeout(150_000)
  await waitBooted(page)

  await startSessionIn(page, 'ws-a')
  await expect(page.locator('.ws .ws-tab.st-waiting')).toBeVisible({ timeout: 25_000 })
  await runIn(page, centerTerm(page), '/need-approval')
  await expect(page.locator('.ws .ws-tab.st-approval')).toBeVisible({ timeout: 20_000 })

  await startSessionIn(page, 'ws-b')
  await expect(page.locator('.ws .ws-tab.st-waiting')).toBeVisible({ timeout: 25_000 })
  await runIn(page, centerTerm(page), '/busy')
  await expect(page.locator('.ws .ws-tab.st-working')).toBeVisible({ timeout: 20_000 })

  await startSessionIn(page, 'ws-a')
  await expect(page.locator('.ws .ws-tab.st-waiting')).toBeVisible({ timeout: 25_000 })

  await expect(page.locator('.ws .ws-tab.st-working')).toBeVisible()
  await expect(page.locator('.ws .ws-tab.st-approval')).toBeVisible()
  await expect(page.locator('.ws .ws-tab.st-waiting')).toBeVisible()

  const rowsWith = (mark: string): Promise<string[]> =>
    page
      .locator(`.ws-tab:has(${mark})`)
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-tab-id') ?? '').sort())
  const marksMatchRows = async (): Promise<string> => {
    const pending = await pendingAttention(page)
    const tabsOf = (asking: boolean): string[] =>
      pending
        .filter((e) => asksTheOwner(e) === asking)
        .map((e) => e.tabId)
        .sort()
    return JSON.stringify({
      dotsAreTheAsking:
        JSON.stringify(await rowsWith('.ws-tab-unread:not(.just-done)')) ===
        JSON.stringify(tabsOf(true)),
      ringsAreTheNews:
        JSON.stringify(await rowsWith('.ws-tab-unread.just-done')) ===
        JSON.stringify(tabsOf(false)),
      asking: tabsOf(true).length,
      news: tabsOf(false).length
    })
  }
  await expect
    .poll(marksMatchRows)
    .toBe(JSON.stringify({ dotsAreTheAsking: true, ringsAreTheNews: true, asking: 1, news: 1 }))

  await expect(page.locator('.sb-rollup')).toHaveCount(0)
  await expect(page.locator('.needs')).toHaveCount(0)
  await expect(page.locator('.needs-row')).toHaveCount(0)
  await expect(page.locator('.needs-head')).toHaveCount(0)
  await expect(page.locator('.needs-more')).toHaveCount(0)
  await expect(page.locator('.toast-layer')).toHaveCount(0)
  await expect(page.locator('.toast')).toHaveCount(0)

  const islandChildren = await page
    .locator('.isl-sessions > *')
    .evaluateAll((els) => els.map((el) => el.className))
  expect(islandChildren).toEqual(['ibx-entry-wrap', 'ws-list'])

  const realBadge = await app.evaluate(({ app }) => app.dock?.getBadge?.() ?? '')
  expect(realBadge).toBe('')

  const tabsInA = await wsRows(page, 'ws-a').evaluateAll((els) =>
    els.map((el) => el.getAttribute('data-tab-id'))
  )
  const everyMarkHasItsNotificationAndTheBadgeCountsTheAsking = async (): Promise<string> => {
    const pending = await pendingAttention(page)
    const outlets = await osOutlets(app)
    const missing = pending
      .map((e) => ({
        title: e.title || PLACEHOLDER_TITLES.claude,
        body: `${ATTENTION_REASON[e.kind]} · ${tabsInA.includes(e.tabId) ? 'ws-a' : 'ws-b'}`
      }))
      .filter((n) => !outlets.notifications.some((o) => o.title === n.title && o.body === n.body))
    return JSON.stringify({ badge: outlets.dockBadge, missing })
  }
  await expect
    .poll(everyMarkHasItsNotificationAndTheBadgeCountsTheAsking)
    .toBe(JSON.stringify({ badge: '1', missing: [] }))
  expect((await osOutlets(app)).notifications.map((n) => n.body)).toContain(
    'waiting for your approval · ws-a'
  )
})
