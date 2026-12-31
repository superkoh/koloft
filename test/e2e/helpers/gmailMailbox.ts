import type { Locator, Page } from '@playwright/test'
import { expect } from './app'
import { seedSettings, type E2EEnv } from './env'
import { closeSettings, openConnectorsPane } from './extensions'
import { startFakeGmail, type FakeGmail } from './fakeGmail'

const KEY_FIELD = '16-letter app password'

export async function gmailFor(env: E2EEnv): Promise<FakeGmail> {
  const gmail = await startFakeGmail()
  env.launchEnv.KOLOFT_TEST_GMAIL_SERVERS = JSON.stringify(gmail.servers)
  env.launchEnv.KOLOFT_CONNECTOR_CHECK_GAP_MS = '0'
  seedSettings(env, { hintsOff: true })
  return gmail
}

export const connectBox = (page: Page): Locator =>
  page.getByRole('dialog').filter({ has: page.getByPlaceholder(KEY_FIELD) })
export const addressIn = (box: Locator): Locator => box.getByPlaceholder('you@gmail.com')
export const keyIn = (box: Locator): Locator => box.getByPlaceholder(KEY_FIELD)
export const submit = (box: Locator): Promise<void> =>
  box.getByRole('button', { name: 'Connect', exact: true }).click()

export const rowOf = (page: Page, address: string): Locator =>
  page.locator('.set-main .acct-row', { has: page.getByText(address, { exact: true }) })

export async function connectInThePane(page: Page, address: string, key: string): Promise<void> {
  await page
    .locator('.set-main')
    .getByRole('button', { name: 'Connect mailbox', exact: true })
    .click()
  const box = connectBox(page)
  await addressIn(box).fill(address)
  await keyIn(box).fill(key)
  await submit(box)
  await expect(box).toHaveCount(0)
  await expect(rowOf(page, address)).toBeVisible()
}

export async function connectFromSettings(page: Page, address: string, key: string): Promise<void> {
  await openConnectorsPane(page)
  await connectInThePane(page, address, key)
  await closeSettings(page)
}
