import fs from 'fs'
import path from 'path'
import type { Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { installCodex, type E2EEnv } from './helpers/env'
import { newSessionInWith, waitBooted, wsRows } from './helpers/p1'

const A_CARD_SHOWS_WITHIN_MS = 30_000
const A_CASE_TAKES_MS = 150_000
const NOW = 'gpt-6.3-astra'
const TITLE = `Codex's default model is now ${NOW}`

function settingsAsAnOlderKoloftSavedThem(env: E2EEnv): void {
  const file = path.join(env.userData, 'settings.json')
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
  delete saved.defaultModelsSeen
  fs.writeFileSync(file, JSON.stringify(saved, null, 2))
}

const KOLOFT_TAKES_A_MODEL_LIST_IN_MS = 2000

const modelListsAnswered = (env: E2EEnv): number => {
  const file = path.join(env.home, 'fake-codex-wire.jsonl')
  return fs.existsSync(file)
    ? fs
        .readFileSync(file, 'utf8')
        .split('\n')
        .filter((l) => l.includes('"direction":"server"') && l.includes('isDefault')).length
    : 0
}

const savedSeen = (env: E2EEnv): unknown =>
  JSON.parse(fs.readFileSync(path.join(env.userData, 'settings.json'), 'utf8')).defaultModelsSeen

async function startCodexTab(page: Page): Promise<void> {
  const row = wsRows(page, 'ws-a').first()
  await newSessionInWith(page, 'ws-a', 'Codex')
  await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
}

function defaultModelCard(page: Page) {
  return page.locator('.inbox-page .ibx-item', {
    has: page.locator('.ibx-what', { hasText: TITLE })
  })
}

test.describe(() => {
  test.setTimeout(A_CASE_TAKES_MS)

  test('after an upgrade, the first Codex tab started with no model, while OpenAI’s default is a model Koloft never saw, puts one Inbox card with the old and the new default and their prices; after a restart, the next Codex tab puts none', async ({
    env
  }) => {
    installCodex(env)
    settingsAsAnOlderKoloftSavedThem(env)
    fs.writeFileSync(path.join(env.home, 'fake-codex-default-model'), NOW)

    let app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startCodexTab(page)
      await page.locator('.ibx-entry').click()
      const card = defaultModelCard(page)
      await expect(card).toHaveCount(1, { timeout: A_CARD_SHOWS_WITHIN_MS })
      await expect(card).toContainText('Before: gpt-6.2-sol — $2 in · $0.10 cached · $10 out')
      await expect(card).toContainText(`Now: ${NOW} — $8 in · $0.40 cached · $40 out`)
      await expect
        .poll(() => savedSeen(env))
        .toEqual({ codex: ['gpt-6.1-sol', 'gpt-6.2-sol', NOW] })
      await card.locator('.ibx-btn', { hasText: 'Dismiss' }).click()
      await expect(card).toHaveCount(0)
    } finally {
      await quitAndClose(app)
    }

    const answeredBefore = modelListsAnswered(env)
    app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startCodexTab(page)
      await expect.poll(() => modelListsAnswered(env)).toBeGreaterThan(answeredBefore)
      await page.waitForTimeout(KOLOFT_TAKES_A_MODEL_LIST_IN_MS)
      await page.locator('.ibx-entry').click()
      await expect(page.locator('.inbox-page')).toBeVisible()
      await expect(defaultModelCard(page)).toHaveCount(0)
      expect(savedSeen(env)).toEqual({ codex: ['gpt-6.1-sol', 'gpt-6.2-sol', NOW] })
    } finally {
      await quitAndClose(app)
    }
  })
})
