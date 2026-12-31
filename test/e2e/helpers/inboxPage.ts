import fs from 'node:fs'
import path from 'node:path'
import type { Locator, Page } from '@playwright/test'
import type { InboxLevel } from '../../../src/shared/inbox'
import { expect } from './app'
import type { E2EEnv } from './env'
import { EXT, closeSettings, openSettings } from './extensions'

const LOOKS_EVERY_TICK_MS = '100'
const A_LINE_MINUTE_TAKES_MS = '50'
export const SHOWS_WITHIN_MS = 25_000

export interface Rank {
  score: number
  level?: InboxLevel
  why?: string
  skip?: boolean
  do?: string
  by?: 'session' | 'owner'
  where?: string
}

export const theAiAnswers = (env: E2EEnv, answer: string): void =>
  fs.writeFileSync(path.join(env.home, 'fake-claude-assist-reply'), answer)

export function theAiRanks(env: E2EEnv, asked: [{ at: number }, Rank][]): void {
  const inTheOrderTheyAreAsked = [...asked].sort(([a], [b]) => b.at - a.at)
  const things = inTheOrderTheyAreAsked.map(([, rank], i) => ({
    id: `t${i + 1}`,
    level: 'normal',
    skip: false,
    why: 'it waits for you',
    ...rank
  }))
  theAiAnswers(env, JSON.stringify({ things }))
}

export function aLineMinuteIsShort(env: E2EEnv): void {
  env.launchEnv.KOLOFT_INBOX_LINE_TICK_MS = LOOKS_EVERY_TICK_MS
  env.launchEnv.KOLOFT_INBOX_LINE_FIRST_LOOK_MS = LOOKS_EVERY_TICK_MS
  env.launchEnv.KOLOFT_INBOX_LINE_MINUTE_MS = A_LINE_MINUTE_TAKES_MS
}

export async function openInboxPage(page: Page): Promise<void> {
  await page.locator('.ibx-entry').click()
  await expect(page.locator('.inbox-page')).toBeVisible()
}

export const cards = (page: Page): Locator => page.locator('.inbox-page .ibx-item')
export const card = (page: Page, title: string): Locator =>
  cards(page).filter({ has: page.locator('.ibx-what', { hasText: title }) })

export async function expectCards(page: Page, titles: string[]): Promise<void> {
  await expect
    .poll(async () => (await cards(page).locator('.ibx-what').allTextContents()).sort(), {
      timeout: SHOWS_WITHIN_MS
    })
    .toEqual([...titles].sort())
}

export const showTab = (page: Page, tab: 'needs-you' | 'closed'): Promise<void> =>
  page.locator(`.ibx-seg button[data-tab="${tab}"]`).click()

export async function nothingIsInDone(page: Page): Promise<void> {
  await showTab(page, 'closed')
  await expect(page.getByText('Nothing finished in the last 7 days.')).toBeVisible()
  await showTab(page, 'needs-you')
}

export async function openInboxSettings(page: Page): Promise<Locator> {
  await openSettings(page)
  await page.locator(EXT.nav, { hasText: 'Inbox' }).click()
  return page.locator('.set-main')
}

export async function turnInTheInbox(
  page: Page,
  name: string,
  { on }: { on: boolean }
): Promise<void> {
  const its = (await openInboxSettings(page)).getByRole('switch', { name, exact: true })
  await expect(its).toBeChecked({ checked: !on })
  await its.setChecked(on)
  await closeSettings(page)
}
