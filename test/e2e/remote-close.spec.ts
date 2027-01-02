import path from 'path'
import type { Locator, Page } from '@playwright/test'
import { SESSION_BACKENDS } from '../../src/shared/sessionBackend'
import type { BackendId } from '../../src/shared/types'
import { test, expect, quitAndClose } from './helpers/app'
import {
  handedFromKoloft,
  openMenu,
  seedJsonl,
  startSessionIn,
  wsGroup,
  wsRows
} from './helpers/p1'
import {
  breakConnection,
  breakLinkOnCallsNaming,
  healConnection,
  itsFirstMessageIsInThere,
  killFakeRemote,
  launchWithRemote,
  mirrorProjectDir,
  remoteDir,
  remoteKey,
  REMOTE_WS_NAME
} from './helpers/remote'
import {
  installOnTheMachine,
  koloftInSession,
  koloftRunIn,
  rowOfTab,
  startRemoteTab
} from './helpers/remoteTab'

const THE_CALL_THAT_STOPS_IT_THERE: Record<BackendId, string> = {
  claude: 'kill-session -t k-',
  codex: 'for each; do',
  agy: 'kill-session -t k-'
}
const EVERY_CALL_UNTIL_HEALED = 1_000
const A_ROW_READ_FROM_THE_MACHINE_WOULD_BE_BACK_WITHIN_MS = 10_000
const ROWS_LOOKED_AT_EVERY_MS = 250
const THE_LINK_READS_AS_IT_IS_WITHIN_MS = 90_000
const AN_ANTIGRAVITY_ROW_UNTIL_ITS_FIRST_WORDS_ARRIVE = 'Antigravity session'

test.afterEach(({ env }) => killFakeRemote(env))

const connectionDot = (page: Page): Locator => wsGroup(page, REMOTE_WS_NAME).locator('.ws-conn')

for (const backend of SESSION_BACKENDS) {
  test(`koloft session close of an open ${backend} session on a machine where stopping it fails answers the session on this Mac that asked with the reason and an error, tells it only once, and the row is back; once stopping works again, another session on that machine closes it and is answered that it is closed`, async ({
    env
  }) => {
    test.setTimeout(300_000)
    installOnTheMachine(env, backend)
    const { app, page } = await launchWithRemote(env)
    try {
      const askerThere = await startRemoteTab(page, env, backend)
      await startSessionIn(page, 'ws-a', backend === 'claude' ? {} : { method: 'Claude' })
      const askerHereRow = wsRows(page, 'ws-a').first()
      await expect(askerHereRow).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      const askerHere = (await askerHereRow.getAttribute('data-tab-id'))!
      expect(
        await koloftInSession(
          page,
          askerHere,
          `session new --backend ${backend} --workspace ${remoteKey(env)} --name kid -- hello`
        )
      ).toBe('0')
      const kidRow = wsRows(page, REMOTE_WS_NAME).and(
        page.locator(`.ws-tab:not([data-tab-id="${askerThere}"])`)
      )
      await expect(kidRow).toHaveClass(/\bst-waiting\b/, { timeout: 90_000 })
      await itsFirstMessageIsInThere(env, backend, 'hello')
      const kidTab = await kidRow.getAttribute('data-tab-id')
      const kid = (await page.evaluate(() => window.api.sessions.list())).find(
        (s) => s.tabId === kidTab
      )!
      expect(kid.backendId).toBe(backend)

      breakLinkOnCallsNaming(env, THE_CALL_THAT_STOPS_IT_THERE[backend], 1, EVERY_CALL_UNTIL_HEALED)
      const refused = await koloftRunIn(page, askerHere, `session close ${kid.sessionId}`)
      expect(refused.exit).toBe('1')
      expect(refused.said).toContain('butdidnotcloseit:itisstillrunningonthemachine')
      await expect(kidRow).toHaveCount(1, { timeout: 30_000 })

      healConnection(env)
      const closed = await koloftRunIn(page, askerThere, `session close ${kid.sessionId}`)
      expect(closed.exit).toBe('0')
      expect(closed.said).toContain('Closed"')
      await expect(kidRow).toHaveCount(0, { timeout: 30_000 })
      await expect(rowOfTab(page, askerThere)).toHaveCount(1)
      expect(handedFromKoloft(env).filter((m) => m.includes('did not close'))).toEqual([])
    } finally {
      await quitAndClose(app)
    }
  })

  test(`"Remove from list" takes an ended ${backend} session off the sidebar while its machine cannot be reached, and it stays away after Koloft restarts, with the machine still out of reach and once it is back`, async ({
    env
  }) => {
    test.setTimeout(300_000)
    installOnTheMachine(env, backend)
    const first = await launchWithRemote(env)
    let title: string
    try {
      const { page } = first
      const tabId = await startRemoteTab(page, env, backend)
      const row = wsRows(page, REMOTE_WS_NAME)
      const titleOnItsRow = row.locator('.ws-tab-title')
      await expect(titleOnItsRow).not.toHaveText(AN_ANTIGRAVITY_ROW_UNTIL_ITS_FIRST_WORDS_ARRIVE, {
        timeout: 30_000
      })
      title = (await titleOnItsRow.textContent())!.trim()
      expect(title).toBeTruthy()
      await page.evaluate((tab) => window.api.terminal.kill(tab), tabId)
      await expect(row).toHaveClass(/\bcold\b/, { timeout: 90_000 })
      await expect(row).toContainText(title)

      breakConnection(env)
      await expect(connectionDot(page)).not.toHaveClass(/\bon\b/, {
        timeout: THE_LINK_READS_AS_IT_IS_WITHIN_MS
      })
      await openMenu(page, row)
      await page.locator('.menu .mi', { hasText: 'Remove from list' }).click()
      await expect(row).toHaveCount(0, { timeout: 30_000 })
    } finally {
      await quitAndClose(first.app)
    }

    seedJsonl(env, remoteDir(env), {
      root: path.dirname(mirrorProjectDir(env)),
      cwd: remoteDir(env),
      summary: 'Another one that ended there'
    })
    const again = await launchWithRemote(env)
    try {
      const { page } = again
      const rows = wsRows(page, REMOTE_WS_NAME)
      await expect(rows).toContainText(['Another one that ended there'], { timeout: 60_000 })
      await expect(rows.filter({ hasText: title })).toHaveCount(0)

      healConnection(env)
      await expect(connectionDot(page)).toHaveClass(/\bon\b/, {
        timeout: THE_LINK_READS_AS_IT_IS_WITHIN_MS
      })
      const until = Date.now() + A_ROW_READ_FROM_THE_MACHINE_WOULD_BE_BACK_WITHIN_MS
      while (Date.now() < until) {
        expect(await rows.filter({ hasText: title }).count()).toBe(0)
        await page.waitForTimeout(ROWS_LOOKED_AT_EVERY_MS)
      }
    } finally {
      await quitAndClose(again.app)
    }
  })
}
