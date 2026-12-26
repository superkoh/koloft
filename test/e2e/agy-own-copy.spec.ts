import fs from 'fs'
import path from 'path'
import type { ElectronApplication, Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import {
  agySessionCalls,
  installAgy,
  seedSettings,
  trustInAgy,
  type AgyCall,
  type E2EEnv
} from './helpers/env'
import { listMade, startListServer, type ListSays } from './helpers/agentVersionList'
import { closeSettings } from './helpers/extensions'
import {
  agentOnThisMac,
  downloads,
  installerThatPutsTheAskedVersionInPlace,
  koloftReadsItsListFrom,
  koloftsCopyIs,
  rowInSettings
} from './helpers/ownCopy'
import {
  agyConversationOnceFirstTurnEnded,
  centerTerm,
  newSessionInWith,
  openSessionTerminal,
  panelTerm,
  processAlive,
  runIn,
  snap,
  terminalText,
  waitBooted
} from './helpers/p1'

const THEIRS = '999.0.0'
const OLDER_THAN_THEIRS = '500.0.0'

const listed: ListSays = { agy: [{ version: OLDER_THAN_THEIRS, koloft: '0.1.0' }] }

function thePersonsOwnAgyIsOnTheirPath(env: E2EEnv): string {
  installAgy(env)
  trustInAgy(env, env.workspaces.a)
  delete env.launchEnv.KOLOFT_AGY_CMD
  env.launchEnv.SHELL = '/bin/zsh'
  fs.writeFileSync(path.join(env.home, '.zprofile'), `export PATH="${env.fakeBin}:$PATH"\n`)
  fs.writeFileSync(path.join(env.fakeBin, 'fake-agy-version'), THEIRS)
  return path.join(env.fakeBin, 'agy')
}

async function startAgy(page: Page, env: E2EEnv): Promise<AgyCall> {
  const before = agySessionCalls(env).length
  await newSessionInWith(page, 'ws-a', 'Antigravity')
  await expect.poll(() => agySessionCalls(env).length, { timeout: 30_000 }).toBe(before + 1)
  return agySessionCalls(env)[before]
}

const switchThatStopsItsUpdates = (call: AgyCall): unknown => call.env.AGY_CLI_DISABLE_AUTO_UPDATE

async function agyTypedInTheWorkbenchShellIsTheirsAndMayUpdateItself(
  app: ElectronApplication,
  page: Page
): Promise<void> {
  await openSessionTerminal(app, page)
  const shell = (await page.locator('.wb-panel .wb-term:visible').getAttribute('data-pty'))!
  await runIn(page, panelTerm(page), 'agy --version; echo "off=[$AGY_CLI_DISABLE_AUTO_UPDATE]"')
  await expect
    .poll(() => terminalText(page, shell), { timeout: 30_000 })
    .toMatch(new RegExp(`${THEIRS}\\s+off=\\[\\]`))
}

test.setTimeout(180_000)

// ADR-0066 ADR-0067
test("while the signed list names no Antigravity a tab runs the person's own agy; once it names one older than theirs, that version downloads behind the open tab, the next tab runs the copy, told not to update itself, and says once that theirs is newer, Settings names it, and agy typed in a Workbench shell is still the person's; once it is taken back the next tab runs the person's own", async ({
  env
}) => {
  seedSettings(env, { hintsOff: true })
  const personsAgy = thePersonsOwnAgyIsOnTheirPath(env)
  installerThatPutsTheAskedVersionInPlace(env)
  const server = await startListServer()
  const start = Date.now()
  server.serves(listMade(start, {}))
  koloftReadsItsListFrom(server, env)
  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    await page.evaluate(() => {
      const w = window as unknown as { __toasts: string[] }
      w.__toasts = []
      window.api.toast.onShow((text) => w.__toasts.push(text))
    })
    const saysTheirsIsNewer = (): Promise<string[]> =>
      page.evaluate(() =>
        (window as unknown as { __toasts: string[] }).__toasts.filter((t) =>
          t.includes('models and features')
        )
      )

    const first = await startAgy(page, env)
    expect(first.program).toBe(personsAgy)
    expect(switchThatStopsItsUpdates(first)).toBeUndefined()
    expect(downloads(env)).toEqual([])

    server.serves(listMade(start + 1000, listed))
    await koloftsCopyIs(page, 'agy', OLDER_THAN_THEIRS)
    const second = await startAgy(page, env)
    expect(second.program).toBe(path.join(env.userData, 'agy-cli', OLDER_THAN_THEIRS, 'agy'))
    expect(switchThatStopsItsUpdates(second)).toBe('true')
    await expect
      .poll(saysTheirsIsNewer, { timeout: 30_000 })
      .toEqual([expect.stringMatching(new RegExp(`${OLDER_THAN_THEIRS}.*${THEIRS}`))])
    expect(processAlive(first.pid)).toBe(true)
    expect(downloads(env)).toEqual(['agy'])

    await runIn(page, centerTerm(page), 'hello')
    await agyConversationOnceFirstTurnEnded(page)
    await agyTypedInTheWorkbenchShellIsTheirsAndMayUpdateItself(app, page)

    const agyRow = await rowInSettings(page, 'Antigravity')
    await expect(agyRow).toContainText(`${OLDER_THAN_THEIRS} · Koloft’s own copy`)
    await agyRow.scrollIntoViewIfNeeded()
    await snap(page, 'agy-own-copy-settings-row')
    await closeSettings(page)

    server.serves(listMade(start + 2000, { ...listed, bad: { agy: [OLDER_THAN_THEIRS] } }))
    await expect
      .poll(async () => !!(await agentOnThisMac(page, 'agy'))?.isKoloftsCopy, { timeout: 30_000 })
      .toBe(false)
    const third = await startAgy(page, env)
    expect(third.program).toBe(personsAgy)
    expect(switchThatStopsItsUpdates(third)).toBeUndefined()
    expect(processAlive(second.pid)).toBe(true)
    expect(downloads(env)).toEqual(['agy'])
    expect(await saysTheirsIsNewer()).toHaveLength(1)
  } finally {
    await quitAndClose(app)
    await server.stop()
  }
})
