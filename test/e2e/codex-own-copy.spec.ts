import fs from 'fs'
import path from 'path'
import type { Locator, Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { installCodex, seedSettings, type E2EEnv } from './helpers/env'
import {
  LIST_PUBLIC_KEY,
  listMade,
  startListServer,
  type ListSays
} from './helpers/agentVersionList'
import { codexCalls, startCodex } from './helpers/codex'
import { closeSettings, EXT, openSettings } from './helpers/extensions'
import { processAlive, snap, waitBooted } from './helpers/p1'
import { TESTED_CODEX_VERSION } from '../../src/agents/codex/shared/codexMinimum'

const NEWER_THAN_ANY_TESTED = '999.0.0'
const NOTICE = 'newer than the version Koloft was tested with'

function installerThatPutsTheAskedVersionInPlace(env: E2EEnv): void {
  const installer = path.join(env.home, 'codex-installer')
  const script = path.join(__dirname, 'fixtures', 'fake-tool-installer.js')
  fs.writeFileSync(
    installer,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`,
    { mode: 0o755 }
  )
  env.launchEnv.KOLOFT_TEST_TOOL_INSTALLER = installer
}

function thePersonsOwnCodexIsOnTheirPath(env: E2EEnv): string {
  installCodex(env)
  delete env.launchEnv.KOLOFT_CODEX_CMD
  env.launchEnv.SHELL = '/bin/zsh'
  return path.join(env.fakeBin, 'codex')
}

const folderKoloftsCopyRunsFrom = (env: E2EEnv, version: string): string =>
  fs.realpathSync(path.join(env.userData, 'codex-cli', version, 'packages/standalone/current/bin'))

const downloads = (env: E2EEnv): string =>
  fs.readFileSync(path.join(env.home, 'fake-tool-installs.txt'), 'utf8')

async function codexRowInSettings(page: Page): Promise<Locator> {
  await openSettings(page)
  await page.locator(EXT.nav, { hasText: 'Sessions' }).click()
  return page.locator('.set-main .set-row', {
    has: page.getByRole('switch', { name: 'Enable Codex', exact: true })
  })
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
  const personsCodex = thePersonsOwnCodexIsOnTheirPath(env)
  fs.writeFileSync(path.join(env.fakeBin, 'fake-codex-version'), NEWER_THAN_ANY_TESTED)
  installerThatPutsTheAskedVersionInPlace(env)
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
    expect(fs.realpathSync(path.dirname(second.program))).toBe(
      folderKoloftsCopyRunsFrom(env, TESTED_CODEX_VERSION)
    )
    expect(processAlive(first.pid)).toBe(true)
    expect(codexCalls(env)).toHaveLength(2)
    expect(await notices()).toHaveLength(1)
    expect(downloads(env)).toBe('codex\n')

    const codexRow = await codexRowInSettings(page)
    await expect(codexRow).toContainText(`${TESTED_CODEX_VERSION} · Koloft’s own copy`)
    await codexRow.scrollIntoViewIfNeeded()
    await snap(page, 'codex-own-copy-settings-row')
  } finally {
    await quitAndClose(app)
  }
})

// ADR-0067
test('for a person who uses Codex, a new version on the signed list is downloaded with no new tab, the next tab runs it while the open one goes on, and Settings names it; once the list takes it back, Settings and the next tab have the version before', async ({
  env
}) => {
  const [FIRST, NEW] = ['500.0.0', '500.1.0']
  const listed = (...versions: string[]): ListSays => ({
    codex: versions.map((version) => ({ version, koloft: '0.1.0' }))
  })
  seedSettings(env, { hintsOff: true })
  const personsCodex = thePersonsOwnCodexIsOnTheirPath(env)
  installerThatPutsTheAskedVersionInPlace(env)
  const server = await startListServer()
  const start = Date.now()
  server.serves(listMade(start, listed(FIRST)))
  env.launchEnv.KOLOFT_AGENT_VERSIONS_URL = server.url
  env.launchEnv.KOLOFT_AGENT_VERSIONS_KEY = LIST_PUBLIC_KEY
  env.launchEnv.KOLOFT_AGENT_VERSIONS_EVERY_MS = '1000'
  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    const koloftsCopyIs = (version: string): Promise<void> =>
      expect
        .poll(() => codexOnThisMac(page), { timeout: 30_000 })
        .toMatchObject({ version, isKoloftsCopy: true })

    const first = await startCodex(page, env)
    expect(first.program).toBe(personsCodex)
    await koloftsCopyIs(FIRST)

    server.serves(listMade(start + 1000, listed(FIRST, NEW)))
    await koloftsCopyIs(NEW)
    expect(codexCalls(env)).toHaveLength(1)
    const codexRow = await codexRowInSettings(page)
    await expect(codexRow).toContainText(`${NEW} · Koloft’s own copy`)
    await codexRow.scrollIntoViewIfNeeded()
    await snap(page, 'codex-listed-version-settings-row')
    await closeSettings(page)
    const second = await startCodex(page, env)
    expect(fs.realpathSync(path.dirname(second.program))).toBe(folderKoloftsCopyRunsFrom(env, NEW))
    expect(processAlive(first.pid)).toBe(true)

    server.serves(listMade(start + 2000, { ...listed(FIRST, NEW), bad: { codex: [NEW] } }))
    await koloftsCopyIs(FIRST)
    await expect(await codexRowInSettings(page)).toContainText(`${FIRST} · Koloft’s own copy`)
    await closeSettings(page)
    const third = await startCodex(page, env)
    expect(fs.realpathSync(path.dirname(third.program))).toBe(folderKoloftsCopyRunsFrom(env, FIRST))
    expect(processAlive(second.pid)).toBe(true)
    expect(downloads(env)).toBe('codex\ncodex\n')
  } finally {
    await quitAndClose(app)
    await server.stop()
  }
})
