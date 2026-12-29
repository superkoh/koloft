import fs from 'fs'
import path from 'path'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import type { BackendAvailability, BackendId } from '../../../src/shared/types'
import { LIST_PUBLIC_KEY, type ListServer } from './agentVersionList'
import { expect } from './app'
import { installAgy, trustInAgy, type E2EEnv } from './env'
import { EXT, openSettings } from './extensions'
import { openSessionTerminal, panelTerm, runIn, terminalText, type AgentName } from './p1'

export function installerThatPutsTheAskedVersionInPlace(env: E2EEnv): void {
  const installer = path.join(env.home, 'agent-installer')
  const script = path.join(__dirname, '..', 'fixtures', 'fake-tool-installer.js')
  fs.writeFileSync(
    installer,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`,
    { mode: 0o755 }
  )
  env.launchEnv.KOLOFT_TEST_TOOL_INSTALLER = installer
}

export function thePersonsOwnAgyIsOnTheirPath(env: E2EEnv, version: string): string {
  installAgy(env)
  trustInAgy(env, env.workspaces.a)
  delete env.launchEnv.KOLOFT_AGY_CMD
  env.launchEnv.SHELL = '/bin/zsh'
  fs.writeFileSync(path.join(env.home, '.zprofile'), `export PATH="${env.fakeBin}:$PATH"\n`)
  fs.writeFileSync(path.join(env.fakeBin, 'fake-agy-version'), version)
  return path.join(env.fakeBin, 'agy')
}

export function koloftReadsItsListFrom(server: ListServer, env: E2EEnv): void {
  env.launchEnv.KOLOFT_AGENT_VERSIONS_URL = server.url
  env.launchEnv.KOLOFT_AGENT_VERSIONS_KEY = LIST_PUBLIC_KEY
  env.launchEnv.KOLOFT_AGENT_VERSIONS_EVERY_MS = '1000'
}

export function downloads(env: E2EEnv): string[] {
  const file = path.join(env.home, 'fake-tool-installs.txt')
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : []
}

export const agentOnThisMac = (
  page: Page,
  agent: BackendId
): Promise<BackendAvailability | undefined> =>
  page.evaluate(
    async (id) => (await window.api.sessions.backends()).find((b) => b.id === id),
    agent
  )

export const koloftsCopyIs = (page: Page, agent: BackendId, version: string): Promise<void> =>
  expect
    .poll(() => agentOnThisMac(page, agent), { timeout: 30_000 })
    .toMatchObject({ version, isKoloftsCopy: true })

export async function rowInSettings(page: Page, agent: AgentName): Promise<Locator> {
  await openSettings(page)
  await page.locator(EXT.nav, { hasText: 'Sessions' }).click()
  return page.locator('.set-main .set-row', {
    has: page.getByRole('switch', { name: `Enable ${agent}`, exact: true })
  })
}

export const folderKoloftsClaudeRunsFrom = (env: E2EEnv, version: string): string =>
  path.join(env.userData, 'claude-cli', version, 'claude.app/Contents/MacOS')

export async function claudeTypedInTheWorkbenchShellIs(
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

export async function tabSays(page: Page, tabId: string, ...words: string[]): Promise<void> {
  const saidWhateverTheWidth = async (): Promise<string> =>
    (await terminalText(page, tabId)).replace(/\s/g, '')
  for (const word of words)
    await expect.poll(saidWhateverTheWidth, { timeout: 30_000 }).toContain(word.replace(/\s/g, ''))
}
