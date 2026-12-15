import fs from 'node:fs'
import path from 'node:path'
import type { Locator, Page } from '@playwright/test'
import { expect } from './app'
import { seedSettings, type E2EEnv } from './env'
import { openConnectorsPane } from './extensions'
import { terminalText } from './p1'
import type { ConnectorStoreFile } from '../../../src/core/connector'

export const SETUP_STEP_MS = 30_000

export function useTestConnector(env: E2EEnv, store?: ConnectorStoreFile): void {
  seedSettings(env, { hintsOff: true })
  fs.mkdirSync(env.userData, { recursive: true })
  if (store)
    fs.writeFileSync(path.join(env.userData, 'connectors.json'), JSON.stringify(store, null, 2))
  env.launchEnv.KOLOFT_TEST_CONNECTOR = '1'
}

export const setupBanner = (page: Page): Locator => page.locator('.connector-setup-bar')

export const setupFolder = (env: E2EEnv): string =>
  path.join(env.userData, 'conductors', 'connector-setup')

export async function setupTabIds(page: Page): Promise<string[]> {
  return (await page.evaluate(() => window.api.connectors.listSetupSessions())).map((s) => s.tabId)
}

export async function startSetupFrom(page: Page, button: Locator): Promise<string> {
  await button.click()
  await expect.poll(() => setupTabIds(page), { timeout: SETUP_STEP_MS }).toHaveLength(1)
  const [tabId] = await setupTabIds(page)
  await expect(page.locator('.set-main')).toHaveCount(0, { timeout: SETUP_STEP_MS })
  await expect
    .poll(() => terminalText(page, tabId), { timeout: SETUP_STEP_MS })
    .toContain('koloft connector-setup ask-paste')
  return tabId
}

export async function connectAccountFromSettings(page: Page): Promise<string> {
  const pane = await openConnectorsPane(page)
  return startSetupFrom(page, pane.getByRole('button', { name: 'Connect account', exact: true }))
}

export async function typeInTab(page: Page, tabId: string, line: string): Promise<void> {
  await page.evaluate(([t, l]) => window.api.terminal.write(t, `${l}\r`), [tabId, line] as const)
}

export async function koloftIn(page: Page, tabId: string, args: string): Promise<string> {
  const ran = async (): Promise<number> =>
    (await terminalText(page, tabId)).split('koloft exit=').length
  const before = await ran()
  await typeInTab(page, tabId, `/koloft ${args}`)
  await expect.poll(ran, { timeout: SETUP_STEP_MS }).toBeGreaterThan(before)
  const parts = (await terminalText(page, tabId)).split('koloft exit=')
  return parts.slice(before - 1).join('koloft exit=')
}
