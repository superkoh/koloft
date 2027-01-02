import fs from 'fs'
import path from 'path'
import type { Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { installAgy, installCodex, seedSettings, type E2EEnv } from './helpers/env'
import {
  agyConversationOnceFirstTurnEnded,
  butlerHelperRows,
  butlerRow,
  butlerSessionOnDisk,
  centerTerm,
  landsOnTheButler,
  readAllCalls,
  runIn,
  sendShortcut,
  settingsOnDisk,
  terminalText,
  waitBooted
} from './helpers/p1'
import { openPluginPage, switchPlugin } from './helpers/extensions'
import { startFakeDiscord } from './helpers/fakeDiscord'
import { GUIDE_MOVED_NEWS, HOW_TO_ASK_NEWS } from '../../src/plugins/butler/api'
import { GITHUB_NEWS } from '../../src/plugins/github/api'
import { SESSION_BACKENDS } from '../../src/shared/sessionBackend'
import type { BackendId } from '../../src/shared/types'

const INSTALL: Record<BackendId, (env: E2EEnv) => void> = {
  claude: () => {},
  codex: installCodex,
  agy: installAgy
}

const TOLD_TODO_IS_OFF =
  'TheownerchangedaswitchinSettingsafterthisconversationbegan:TodoisnowoffinSettings▸Plugins.'
const TOLD_DISCORD_IS_ON = 'afterthisconversationbegan:DiscordisnowoninSettings▸Plugins.'
const TOLD_GITHUB_SENTENCE =
  'Yourinstructionsnowalsosay:Yourfolderholdsnorepository,sogivekoloftgh--repo'
const TOLD_DISCORD_SENTENCE = "Koloftaddedtoyourinstructions:Theowner'sDiscordmessages"
const OWNER = { id: '555', username: 'owner' }
const BUTLER_WOULD_HAVE_HEARD_WITHIN_MS = 4000
const KNOWN_BY_NEWER_KOLOFT: string[] = [
  GUIDE_MOVED_NEWS.knownBy,
  HOW_TO_ASK_NEWS.knownBy,
  GITHUB_NEWS.knownBy
]
const HEARD_ENOUGH_OF_IT_CHARS = 120
const startOf = (notice: string): string =>
  notice.replace(/\s+/g, '').slice(0, HEARD_ENOUGH_OF_IT_CHARS)
const TOLD_ITS_OWN_LINES = startOf(GUIDE_MOVED_NEWS.text())
const TOLD_ONLY_KOLOFT_GH = startOf(GITHUB_NEWS.text())
const TOLD_HOW_TO_ASK = startOf(HOW_TO_ASK_NEWS.text('codex'))

function butlerCalls(env: E2EEnv): ReturnType<typeof readAllCalls> {
  return readAllCalls(env).filter(
    (c) => c.cwd === fs.realpathSync(path.join(env.userData, 'conductors', 'global'))
  )
}

const AGY_BUTLER_STARTS_AND_ENDS_ITS_FIRST_TURN_MS = 60_000

async function sayHelloToTheAgyButlerAndWaitForItsTurnToEnd(
  page: Page,
  tab: string
): Promise<void> {
  await runIn(page, centerTerm(page), 'hello')
  await agyConversationOnceFirstTurnEnded(page, tab, AGY_BUTLER_STARTS_AND_ENDS_ITS_FIRST_TURN_MS)
}

function fileText(env: E2EEnv, name: string): string {
  const file = path.join(env.home, name)
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
}

async function heardBy(page: Page, env: E2EEnv, tab: string): Promise<string> {
  return (
    (await terminalText(page, tab)) +
    fileText(env, 'fake-claude-peer.jsonl') +
    fileText(env, 'fake-codex-wire.jsonl')
  ).replace(/\s+/g, '')
}

test.describe('The butler while a plugin switch changes', () => {
  for (const backend of SESSION_BACKENDS)
    // CC§23 CODEX§17 AGY§8
    test(`a ${backend} butler that is open is told, in its own tab, that the owner turned Todo off in Settings ▸ Plugins`, async ({
      env
    }) => {
      test.setTimeout(180_000)
      INSTALL[backend](env)
      seedSettings(env, { hintsOff: true, assist: { backend } })
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await butlerRow(page).click()
        await landsOnTheButler(page)
        const tab = (await butlerRow(page).getAttribute('data-tab-id'))!
        // AGY§8
        if (backend === 'agy') await sayHelloToTheAgyButlerAndWaitForItsTurnToEnd(page, tab)
        await expect
          .poll(() => butlerSessionOnDisk(env)?.sessionIds.length ?? 0, { timeout: 60_000 })
          .toBe(1)
        await expect(butlerRow(page)).toHaveClass(/st-waiting/, { timeout: 60_000 })

        await switchPlugin(page, 'Todo', false)
        await expect
          .poll(() => heardBy(page, env, tab), { timeout: 60_000 })
          .toContain(TOLD_TODO_IS_OFF)
      } finally {
        await quitAndClose(app)
      }
    })

  for (const backend of SESSION_BACKENDS)
    // CC§23 CODEX§17 AGY§8
    test(`a ${backend} butler resumed on a conversation from before koloft help stopped carrying the lines only for it is told them in its own tab, to use only koloft gh on GitHub, and on Codex how to ask the owner too`, async ({
      env
    }) => {
      test.setTimeout(240_000)
      INSTALL[backend](env)
      seedSettings(env, { hintsOff: true, assist: { backend } })
      const first = await launchApp(env)
      try {
        const page = await first.firstWindow()
        await waitBooted(page)
        await butlerRow(page).click()
        await landsOnTheButler(page)
        const tab = (await butlerRow(page).getAttribute('data-tab-id'))!
        // AGY§8
        if (backend === 'agy') await sayHelloToTheAgyButlerAndWaitForItsTurnToEnd(page, tab)
        await expect
          .poll(() => butlerSessionOnDisk(env)?.[GUIDE_MOVED_NEWS.knownBy]?.length ?? 0, {
            timeout: 60_000
          })
          .toBe(1)
        await expect(butlerRow(page)).toHaveClass(/st-waiting/, { timeout: 60_000 })
      } finally {
        await quitAndClose(first)
      }
      seedSettings(env, {
        butlerSession: Object.fromEntries(
          Object.entries(butlerSessionOnDisk(env)!).filter(
            ([key]) => !KNOWN_BY_NEWER_KOLOFT.includes(key)
          )
        )
      })

      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await butlerRow(page).click()
        await landsOnTheButler(page)
        const tab = (await butlerRow(page).getAttribute('data-tab-id'))!
        for (const told of [
          TOLD_ITS_OWN_LINES,
          TOLD_ONLY_KOLOFT_GH,
          ...(backend === 'codex' ? [TOLD_HOW_TO_ASK] : [])
        ])
          await expect.poll(() => heardBy(page, env, tab), { timeout: 60_000 }).toContain(told)
      } finally {
        await quitAndClose(app)
      }
    })

  for (const backend of SESSION_BACKENDS)
    // CC§23 CODEX§17 AGY§8
    test(`a ${backend} butler that began while GitHub was off and Discord had no channel is told GitHub’s sentences for its prompt when GitHub is turned on, and Discord’s once a channel is bound`, async ({
      env
    }) => {
      test.setTimeout(240_000)
      INSTALL[backend](env)
      seedSettings(env, {
        hintsOff: true,
        assist: { backend },
        pluginsOn: { github: false, discord: true },
        discord: { userId: OWNER.id, userName: OWNER.username }
      })
      const fake = await startFakeDiscord(env)
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await butlerRow(page).click()
        await landsOnTheButler(page)
        const tab = (await butlerRow(page).getAttribute('data-tab-id'))!
        // AGY§8
        if (backend === 'agy') await sayHelloToTheAgyButlerAndWaitForItsTurnToEnd(page, tab)
        await expect
          .poll(() => butlerSessionOnDisk(env)?.sessionIds.length ?? 0, { timeout: 60_000 })
          .toBe(1)
        await expect(butlerRow(page)).toHaveClass(/st-waiting/, { timeout: 60_000 })
        const heardWithGithubOff = await heardBy(page, env, tab)
        for (const told of [TOLD_ONLY_KOLOFT_GH, TOLD_GITHUB_SENTENCE])
          expect(heardWithGithubOff).not.toContain(told)

        await switchPlugin(page, 'GitHub', true)
        for (const told of [TOLD_ONLY_KOLOFT_GH, TOLD_GITHUB_SENTENCE])
          await expect.poll(() => heardBy(page, env, tab), { timeout: 60_000 }).toContain(told)
        expect(await heardBy(page, env, tab)).not.toContain(TOLD_DISCORD_SENTENCE)

        const pane = await openPluginPage(page, 'Discord')
        await pane.getByRole('button', { name: 'Bind a channel…' }).click()
        const dlg = page.getByRole('dialog', { name: 'Bind a Discord channel' })
        await dlg.locator('.cb-row', { hasText: '#koloft-all' }).click()
        await dlg.locator('.modal-foot .btn-primary').click()
        await expect(dlg).toHaveCount(0)
        await expect
          .poll(() => heardBy(page, env, tab), { timeout: 60_000 })
          .toContain(TOLD_DISCORD_SENTENCE)
      } finally {
        await quitAndClose(app)
        await fake.close()
      }
    })

  test('a Claude butler that is open while the owner clicks Set up with Alfred is told Discord’s sentences for its prompt once its helper binds the channel', async ({
    env
  }) => {
    test.setTimeout(180_000)
    seedSettings(env, {
      hintsOff: true,
      pluginsOn: { discord: false },
      discord: { userId: OWNER.id, userName: OWNER.username }
    })
    const fake = await startFakeDiscord(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await butlerRow(page).click()
      await landsOnTheButler(page)
      const tab = (await butlerRow(page).getAttribute('data-tab-id'))!
      await expect(butlerRow(page)).toHaveClass(/st-waiting/, { timeout: 60_000 })

      const pane = await openPluginPage(page, 'Discord')
      await pane.getByRole('button', { name: 'Set up with Alfred' }).click()
      await expect
        .poll(() => heardBy(page, env, tab), { timeout: 60_000 })
        .toContain(TOLD_DISCORD_IS_ON)
      expect(await heardBy(page, env, tab)).not.toContain(TOLD_DISCORD_SENTENCE)

      const helper = butlerHelperRows(page)
      await expect(helper).toHaveCount(1, { timeout: 60_000 })
      const helperTab = (await helper.getAttribute('data-tab-id'))!
      await expect
        .poll(async () => (await terminalText(page, helperTab)).replace(/\s+/g, ''), {
          timeout: 60_000
        })
        .toContain('runkoloftdiscordsetup')
      await page.evaluate(
        (id) => window.api.terminal.write(id, '/koloft discord bind --new-channel\r'),
        helperTab
      )
      await expect
        .poll(async () => (await terminalText(page, helperTab)).replace(/\s+/g, ''), {
          timeout: 60_000
        })
        .toContain('Boundtoanewchannel.')
      await expect
        .poll(() => heardBy(page, env, tab), { timeout: 60_000 })
        .toContain(TOLD_DISCORD_SENTENCE)
    } finally {
      await quitAndClose(app)
      await fake.close()
    }
  })

  // CC§23
  test('a butler that is closed when Todo is switched off is not started for it, and is told once its conversation is resumed', async ({
    env
  }) => {
    test.setTimeout(180_000)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await butlerRow(page).click()
      await landsOnTheButler(page)
      await expect
        .poll(() => butlerSessionOnDisk(env)?.sessionIds.length ?? 0, { timeout: 60_000 })
        .toBe(1)
      await expect(butlerRow(page)).toHaveClass(/st-waiting/, { timeout: 60_000 })
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(butlerRow(page)).not.toHaveClass(/\bactive\b/)

      await switchPlugin(page, 'Todo', false)
      await expect.poll(() => settingsOnDisk(env).pluginsOn).toMatchObject({ todo: false })
      await page.waitForTimeout(BUTLER_WOULD_HAVE_HEARD_WITHIN_MS)
      expect(butlerCalls(env)).toHaveLength(1)
      await expect(butlerRow(page)).not.toHaveClass(/\bactive\b/)

      await butlerRow(page).click()
      await landsOnTheButler(page)
      await expect.poll(() => butlerCalls(env).length, { timeout: 60_000 }).toBe(2)
      expect(butlerCalls(env)[1].argv).toContain('--resume')
      const tab = (await butlerRow(page).getAttribute('data-tab-id'))!
      await expect
        .poll(() => heardBy(page, env, tab), { timeout: 60_000 })
        .toContain(TOLD_TODO_IS_OFF)
    } finally {
      await quitAndClose(app)
    }
  })
})
