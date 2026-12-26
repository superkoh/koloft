import fs from 'fs'
import path from 'path'
import type { ElectronApplication, Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { seedSettings, type E2EEnv } from './helpers/env'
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
  openSessionTerminal,
  panelTerm,
  processAlive,
  readCalls,
  runIn,
  snap,
  startSessionIn,
  terminalText,
  waitBooted,
  waitForCalls,
  wsRows,
  type ClaudeCall
} from './helpers/p1'

const THEIRS = '99.0.0'
const NEWER_THAN_THEIRS = '500.0.0'
const OLDER_THAN_THEIRS = '98.0.0'

const listed = (version: string): ListSays => ({ claude: [{ version, koloft: '0.1.0' }] })

function thePersonsOwnClaudeIsOnTheirPath(env: E2EEnv): string {
  delete env.launchEnv.KOLOFT_CLAUDE_CMD
  env.launchEnv.SHELL = '/bin/zsh'
  fs.writeFileSync(path.join(env.home, '.zprofile'), `export PATH="${env.fakeBin}:$PATH"\n`)
  return path.join(env.fakeBin, 'claude')
}

const folderKoloftsCopyRunsFrom = (env: E2EEnv, version: string): string =>
  path.join(env.userData, 'claude-cli', version, 'claude.app/Contents/MacOS')

async function startClaude(page: Page, env: E2EEnv): Promise<ClaudeCall> {
  const before = readCalls(env).length
  await startSessionIn(page, 'ws-a')
  return (await waitForCalls(env, before + 1))[before]
}

async function theTabOnScreenSays(page: Page, ...words: string[]): Promise<void> {
  const tabId = (await wsRows(page, 'ws-a')
    .and(page.locator('.active'))
    .getAttribute('data-tab-id'))!
  const saidWhateverTheWidth = async (): Promise<string> =>
    (await terminalText(page, tabId)).replace(/\s/g, '')
  for (const word of words)
    await expect.poll(saidWhateverTheWidth, { timeout: 30_000 }).toContain(word.replace(/\s/g, ''))
}

async function claudeTypedInTheWorkbenchShellIs(
  app: ElectronApplication,
  page: Page,
  version: string
): Promise<void> {
  await openSessionTerminal(app, page)
  const shell = (await page.locator('.wb-panel .wb-term:visible').getAttribute('data-pty'))!
  await runIn(page, panelTerm(page), 'claude --version')
  await expect
    .poll(() => terminalText(page, shell), { timeout: 30_000 })
    .toContain(`${version} (Claude Code)`)
}

test.setTimeout(180_000)

// ADR-0067
test("while the signed list names no Claude Code a tab runs the person's own; once it names one, that version downloads behind the open tab, the next tab runs the copy while the first goes on, Settings names it, and claude typed in a Workbench shell is still the person's; once it is taken back the next tab runs the person's own", async ({
  env
}) => {
  seedSettings(env, { hintsOff: true })
  const personsClaude = thePersonsOwnClaudeIsOnTheirPath(env)
  installerThatPutsTheAskedVersionInPlace(env)
  const server = await startListServer()
  const start = Date.now()
  server.serves(listMade(start, {}))
  koloftReadsItsListFrom(server, env)
  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)

    const first = await startClaude(page, env)
    expect(first.program).toBe(personsClaude)
    expect(downloads(env)).toEqual([])

    server.serves(listMade(start + 1000, listed(NEWER_THAN_THEIRS)))
    await koloftsCopyIs(page, 'claude', NEWER_THAN_THEIRS)
    expect(readCalls(env)).toHaveLength(1)
    const second = await startClaude(page, env)
    expect(path.dirname(second.program)).toBe(folderKoloftsCopyRunsFrom(env, NEWER_THAN_THEIRS))
    expect(processAlive(first.pid)).toBe(true)
    expect(downloads(env)).toEqual(['claude'])

    const claudeRow = await rowInSettings(page, 'Claude')
    await expect(claudeRow).toContainText(`${NEWER_THAN_THEIRS} · Koloft’s own copy`)
    await claudeRow.scrollIntoViewIfNeeded()
    await snap(page, 'claude-own-copy-settings-row')
    await closeSettings(page)

    await claudeTypedInTheWorkbenchShellIs(app, page, THEIRS)

    server.serves(
      listMade(start + 2000, {
        ...listed(NEWER_THAN_THEIRS),
        bad: { claude: [NEWER_THAN_THEIRS] }
      })
    )
    await expect
      .poll(async () => !!(await agentOnThisMac(page, 'claude'))?.isKoloftsCopy, {
        timeout: 30_000
      })
      .toBe(false)
    const third = await startClaude(page, env)
    expect(third.program).toBe(personsClaude)
    expect(processAlive(second.pid)).toBe(true)
    expect(downloads(env)).toEqual(['claude'])
  } finally {
    await quitAndClose(app)
    await server.stop()
  }
})

// ADR-0066
test("with a Claude Code of the person's own that is newer than the listed one, a tab runs theirs and says why while the copy cannot read all of the settings; once it can, the next tab runs the copy and says theirs is newer", async ({
  env
}) => {
  seedSettings(env, { hintsOff: true })
  const personsClaude = thePersonsOwnClaudeIsOnTheirPath(env)
  installerThatPutsTheAskedVersionInPlace(env)
  const doctorSays = path.join(env.home, 'fake-claude-doctor')
  fs.writeFileSync(
    doctorSays,
    'Auto-updates: enabled\n\nInvalid settings\n- settings.json › permissions.defaultMode: Invalid value\n'
  )
  const server = await startListServer()
  server.serves(listMade(Date.now(), listed(OLDER_THAN_THEIRS)))
  koloftReadsItsListFrom(server, env)
  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)

    await startClaude(page, env)
    await koloftsCopyIs(page, 'claude', OLDER_THAN_THEIRS)

    const theirs = await startClaude(page, env)
    expect(theirs.program).toBe(personsClaude)
    await theTabOnScreenSays(page, `your own Claude Code ${THEIRS}`, OLDER_THAN_THEIRS, 'settings')
    await snap(page, 'claude-own-copy-cannot-read-the-settings')

    fs.rmSync(doctorSays)
    const copy = await startClaude(page, env)
    expect(path.dirname(copy.program)).toBe(folderKoloftsCopyRunsFrom(env, OLDER_THAN_THEIRS))
    await theTabOnScreenSays(page, `Claude Code ${OLDER_THAN_THEIRS}`, `Your own is ${THEIRS}`)
    await snap(page, 'claude-own-copy-theirs-is-newer')
  } finally {
    await quitAndClose(app)
    await server.stop()
  }
})
