import fs from 'fs'
import path from 'path'
import type { Locator, Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import {
  E2E_CODEX_ACCOUNT,
  installCodex,
  seededAccount,
  seedSettings,
  type E2EEnv
} from './helpers/env'
import { newSessionInWith, waitBooted, wsRows } from './helpers/p1'
import { closeSettings } from './helpers/extensions'
import {
  REMOTE_WS_NAME,
  addRemoteWorkspace,
  installCodexOnFakeRemote,
  killFakeRemote,
  launchWithRemote
} from './helpers/remote'

const A_CARD_SHOWS_WITHIN_MS = 30_000
const A_CASE_TAKES_MS = 180_000
const NOW = 'gpt-6.3-astra'
const EARLIER = ['gpt-6.1-sol', 'gpt-6.2-sol']
const ACCOUNT_ADDED_LATER = 'late-joiner'

function settingsAsAnOlderKoloftSavedThem(env: E2EEnv): void {
  const file = path.join(env.userData, 'settings.json')
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
  delete saved.defaultModelsSeen
  fs.writeFileSync(file, JSON.stringify(saved, null, 2))
}

function codexMarksItsDefault(env: E2EEnv, model: string): void {
  fs.writeFileSync(path.join(env.home, 'fake-codex-default-model'), model)
}

function addAnotherCodexAccount(env: E2EEnv, name: string): void {
  const accountHome = path.join(env.userData, 'codex-homes', name)
  fs.mkdirSync(accountHome, { recursive: true })
  fs.writeFileSync(path.join(accountHome, 'auth.json'), '{}', { mode: 0o600 })
  const file = path.join(env.userData, 'settings.json')
  const current = JSON.parse(fs.readFileSync(file, 'utf8')) as { accounts?: unknown[] }
  seedSettings(env, { accounts: [...(current.accounts ?? []), seededAccount(name, 'codex-home')] })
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

async function openInbox(page: Page): Promise<void> {
  await page.locator('.ibx-entry').click()
  await expect(page.locator('.inbox-page')).toBeVisible()
}

function defaultModelCard(page: Page): Locator {
  return page.locator('.inbox-page .ibx-item', {
    has: page.locator('.ibx-what', { hasText: /default model.*gpt-6\.3-astra/ })
  })
}

function codexDefaultModelRow(page: Page): Locator {
  return page.getByRole('button', { name: /^Codex default model: / })
}

test.describe(() => {
  test.setTimeout(A_CASE_TAKES_MS)

  test('after an upgrade, the first Codex tab started with no model, while OpenAI’s default is a model Koloft never saw, puts one Inbox card titled with the new default, Before gpt-6.2-sol and Now gpt-6.3-astra with their prices, naming the account; its Pick a default model opens Settings ▸ Sessions ▸ Default model at the Codex row; dismissed, it is gone, and after a restart the next Codex tab puts none', async ({
    env
  }) => {
    installCodex(env)
    settingsAsAnOlderKoloftSavedThem(env)
    codexMarksItsDefault(env, NOW)

    let app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startCodexTab(page)
      await openInbox(page)
      const card = defaultModelCard(page)
      await expect(card).toHaveCount(1, { timeout: A_CARD_SHOWS_WITHIN_MS })
      await expect(card.locator('.ibx-what')).toHaveText(
        "Codex's default model is now gpt-6.3-astra"
      )
      await expect(card).toContainText(/Before: gpt-6\.2-sol\b.*\$2\b.*\$0\.10\b.*\$10\b/)
      await expect(card).toContainText(/Now: gpt-6\.3-astra\b.*\$8\b.*\$0\.40\b.*\$40\b/)
      await expect(card).toContainText(E2E_CODEX_ACCOUNT)
      await expect
        .poll(() => savedSeen(env))
        .toEqual({ codex: { [E2E_CODEX_ACCOUNT]: [...EARLIER, NOW] } })

      await card.locator('.ibx-link', { hasText: 'Pick a default model' }).click()
      await expect(page.locator('.set-grp', { hasText: /^Default model$/ })).toBeVisible()
      await expect(codexDefaultModelRow(page)).toHaveAttribute('aria-expanded', 'true')
      await codexDefaultModelRow(page).click()
      await expect(codexDefaultModelRow(page)).toHaveAttribute('aria-expanded', 'false')
      await closeSettings(page)

      await openInbox(page)
      await expect(card).toHaveCount(1)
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
      await openInbox(page)
      await expect(defaultModelCard(page)).toHaveCount(0)
      expect(savedSeen(env)).toEqual({ codex: { [E2E_CODEX_ACCOUNT]: [...EARLIER, NOW] } })
    } finally {
      await quitAndClose(app)
    }
  })

  test('each Codex account is remembered on its own: when both accounts now mark gpt-6.3-astra, the card names only the account that had seen an earlier default, and the account added after the upgrade is remembered quietly', async ({
    env
  }) => {
    installCodex(env)
    addAnotherCodexAccount(env, ACCOUNT_ADDED_LATER)
    seedSettings(env, { defaultModelsSeen: { codex: { [E2E_CODEX_ACCOUNT]: EARLIER } } })
    codexMarksItsDefault(env, NOW)

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startCodexTab(page)
      await openInbox(page)
      const card = defaultModelCard(page)
      await expect(card).toHaveCount(1, { timeout: A_CARD_SHOWS_WITHIN_MS })
      await expect(card).toContainText(/Before: gpt-6\.2-sol\b/)
      await expect(card).toContainText(E2E_CODEX_ACCOUNT)
      await expect(card).not.toContainText(ACCOUNT_ADDED_LATER)
      await expect
        .poll(() => savedSeen(env))
        .toEqual({
          codex: { [E2E_CODEX_ACCOUNT]: [...EARLIER, NOW], [ACCOUNT_ADDED_LATER]: [NOW] }
        })
    } finally {
      await quitAndClose(app)
    }
  })

  test('a Codex tab whose model is named in Settings ▸ Sessions ▸ Default model puts no card, even after an upgrade while OpenAI’s default is a model Koloft never saw', async ({
    env
  }) => {
    installCodex(env)
    seedSettings(env, { koloftPicks: { codex: { model: 'sol' } } })
    settingsAsAnOlderKoloftSavedThem(env)
    codexMarksItsDefault(env, NOW)

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startCodexTab(page)
      await expect.poll(() => modelListsAnswered(env)).toBeGreaterThan(0)
      await page.waitForTimeout(KOLOFT_TAKES_A_MODEL_LIST_IN_MS)
      await openInbox(page)
      await expect(defaultModelCard(page)).toHaveCount(0)
    } finally {
      await quitAndClose(app)
    }
  })
})

test.describe(() => {
  test.setTimeout(A_CASE_TAKES_MS)
  test.afterEach(({ env }) => killFakeRemote(env))

  test('a Codex tab over SSH with no model named reads no model list of this Mac’s accounts and puts no card; a Codex tab on this Mac started next puts the card', async ({
    env
  }) => {
    installCodexOnFakeRemote(env)
    settingsAsAnOlderKoloftSavedThem(env)
    codexMarksItsDefault(env, NOW)

    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      const answeredBefore = modelListsAnswered(env)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Codex')
      await expect(
        wsRows(page, REMOTE_WS_NAME).filter({ hasText: 'Codex fixture session' })
      ).toHaveClass(/st-waiting/, { timeout: 60_000 })
      await page.waitForTimeout(KOLOFT_TAKES_A_MODEL_LIST_IN_MS)
      await openInbox(page)
      await expect(defaultModelCard(page)).toHaveCount(0)
      expect(modelListsAnswered(env)).toBe(answeredBefore)

      await startCodexTab(page)
      await openInbox(page)
      await expect(defaultModelCard(page)).toHaveCount(1, { timeout: A_CARD_SHOWS_WITHIN_MS })
    } finally {
      await quitAndClose(app)
    }
  })
})
