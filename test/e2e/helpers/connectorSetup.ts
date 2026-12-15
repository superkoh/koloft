import fs from 'node:fs'
import path from 'node:path'
import type { Locator, Page } from '@playwright/test'
import { expect, pendingAttention } from './app'
import { seedSettings, type E2EEnv } from './env'
import { EXT, openConnectorsPane } from './extensions'
import { readAllCalls, shownCenterTerm, terminalText, type ClaudeCall } from './p1'
import { waitPanelAttached } from './workbench'
import type { ConnectorStoreFile } from '../../../src/core/connector'
import { asksTheOwner } from '../../../src/shared/types'

export const SETUP_STEP_MS = 30_000

const SETUP_FOLDER_TAIL = path.join('conductors', 'connector-setup')
export const setupLaunches = (env: E2EEnv): ClaudeCall[] =>
  readAllCalls(env).filter((c) => c.cwd.endsWith(SETUP_FOLDER_TAIL))
export const launchesElsewhere = (env: E2EEnv): ClaudeCall[] =>
  readAllCalls(env).filter((c) => !c.cwd.endsWith(SETUP_FOLDER_TAIL))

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
  await expect
    .poll(async () => (await shownCenterTerm(page))?.id, { timeout: SETUP_STEP_MS })
    .toBe(tabId)
  await waitPanelAttached(page, SETUP_STEP_MS)
  return tabId
}

export async function connectAccountFromSettings(page: Page): Promise<string> {
  const pane = await openConnectorsPane(page)
  return startSetupFrom(page, pane.getByRole('button', { name: 'Connect account', exact: true }))
}

export async function clickConnectAccountAgain(page: Page): Promise<void> {
  await page.locator('.tb-ico[title="Settings"]').click()
  await page.locator(EXT.nav, { hasText: 'Connectors' }).click()
  const pane = page.locator('.set-main')
  await expect(pane.locator('.set-ph h3')).toHaveText('Connectors')
  await pane.getByRole('button', { name: 'Connect account', exact: true }).click()
  await expect(page.locator('.set-main')).toHaveCount(0, { timeout: SETUP_STEP_MS })
}

export async function whatTheTabAsksTheOwner(
  page: Page,
  tabId: string
): Promise<(string | null)[]> {
  return (await pendingAttention(page))
    .filter((e) => e.tabId === tabId && asksTheOwner(e))
    .map((e) => e.asked ?? null)
}

export const pasteAsks = (page: Page): Promise<unknown[]> =>
  page.evaluate(() => window.api.connectors.listPasteAsks())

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
