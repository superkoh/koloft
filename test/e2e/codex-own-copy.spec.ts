import fs from 'fs'
import path from 'path'
import type { Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { installCodex, seedSettings, type E2EEnv } from './helpers/env'
import { codexCalls, startCodex } from './helpers/codex'
import { EXT, openSettings } from './helpers/extensions'
import { processAlive, snap, waitBooted } from './helpers/p1'
import { TESTED_CODEX_VERSION } from '../../src/agents/codex/shared/codexMinimum'

const NEWER_THAN_ANY_TESTED = '999.0.0'
const NOTICE = 'newer than the version Koloft was tested with'

function installerThatPutsTheTestedVersionInPlace(env: E2EEnv): void {
  const installer = path.join(env.home, 'codex-installer')
  const script = path.join(__dirname, 'fixtures', 'fake-tool-installer.js')
  fs.writeFileSync(
    installer,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`,
    { mode: 0o755 }
  )
  fs.writeFileSync(path.join(env.home, 'fake-tool-installer-codex-version'), TESTED_CODEX_VERSION)
  env.launchEnv.KOLOFT_TEST_TOOL_INSTALLER = installer
}

function thePersonsOwnCodexIsNewerAndOnTheirPath(env: E2EEnv): string {
  installCodex(env)
  delete env.launchEnv.KOLOFT_CODEX_CMD
  env.launchEnv.SHELL = '/bin/zsh'
  fs.writeFileSync(path.join(env.fakeBin, 'fake-codex-version'), NEWER_THAN_ANY_TESTED)
  return path.join(env.fakeBin, 'codex')
}

const codexOnThisMac = (
  page: Page
): Promise<{ version?: string; isKoloftsCopy?: boolean } | undefined> =>
  page.evaluate(async () => (await window.api.sessions.backends()).find((b) => b.id === 'codex'))

test.setTimeout(120_000)

// ADR-0066
test("with a Codex of the person's own that is newer than tested, the first tab starts on it and says so, Koloft puts the tested version in its own folder behind it, the second tab runs that copy while the first goes on, and Settings names the copy", async ({
  env
}) => {
  seedSettings(env, { hintsOff: true })
  const personsCodex = thePersonsOwnCodexIsNewerAndOnTheirPath(env)
  installerThatPutsTheTestedVersionInPlace(env)
  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    await page.evaluate(() => {
      const w = window as unknown as { __toasts: string[] }
      w.__toasts = []
      window.api.toast.onShow((text) => w.__toasts.push(text))
    })
    const notices = (): Promise<string[]> =>
      page.evaluate(
        (words) =>
          (window as unknown as { __toasts: string[] }).__toasts.filter((t) => t.includes(words)),
        NOTICE
      )

    const first = await startCodex(page, env)
    expect(first.program).toBe(personsCodex)
    await expect
      .poll(notices)
      .toEqual([expect.stringContaining(`Codex ${NEWER_THAN_ANY_TESTED} is ${NOTICE}`)])

    await expect
      .poll(() => codexOnThisMac(page), { timeout: 30_000 })
      .toMatchObject({ version: TESTED_CODEX_VERSION, isKoloftsCopy: true })
    const second = await startCodex(page, env)
    const theVersionsOwnFolder = path.join(env.userData, 'codex-cli', TESTED_CODEX_VERSION)
    expect(fs.realpathSync(path.dirname(second.program))).toBe(
      fs.realpathSync(path.join(theVersionsOwnFolder, 'packages/standalone/current/bin'))
    )
    expect(processAlive(first.pid)).toBe(true)
    expect(codexCalls(env)).toHaveLength(2)
    expect(await notices()).toHaveLength(1)
    expect(fs.readFileSync(path.join(env.home, 'fake-tool-installs.txt'), 'utf8')).toBe('codex\n')

    await openSettings(page)
    await page.locator(EXT.nav, { hasText: 'Sessions' }).click()
    const codexRow = page.locator('.set-main .set-row', {
      has: page.getByRole('switch', { name: 'Enable Codex', exact: true })
    })
    await expect(codexRow).toContainText(`${TESTED_CODEX_VERSION} · Koloft’s own copy`)
    await codexRow.scrollIntoViewIfNeeded()
    await snap(page, 'codex-own-copy-settings-row')
  } finally {
    await quitAndClose(app)
  }
})
