import fs from 'fs'
import path from 'path'
import type { Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { installAgy, installCodex, seedSettings, trustInAgy, type E2EEnv } from './helpers/env'
import {
  centerTerm,
  newSessionInWith,
  runIn,
  sendShortcut,
  shownCenterTerm,
  waitBooted,
  type AgentName
} from './helpers/p1'
import type { BackendId } from '../../src/shared/types'

test.setTimeout(120_000)

const NOT_JSON = '{ "version": 1, "members": '

interface BrokenAgent {
  id: BackendId
  name: AgentName
  file: string
  line: string
}

const BROKEN: BrokenAgent[] = [
  {
    id: 'codex',
    name: 'Codex',
    file: 'sessions.json',
    line: 'Codex session data could not be loaded; the original file is preserved.'
  },
  {
    id: 'agy',
    name: 'Antigravity',
    file: 'agy-sessions.json',
    line: 'Antigravity session data could not be loaded; the original file is preserved.'
  }
]

const ALL: { id: BackendId; name: AgentName }[] = [
  { id: 'claude', name: 'Claude' },
  { id: 'codex', name: 'Codex' },
  { id: 'agy', name: 'Antigravity' }
]

function installAllThree(env: E2EEnv): void {
  installCodex(env)
  installAgy(env)
  trustInAgy(env, env.workspaces.a)
  seedSettings(env, { hintsOff: true })
}

async function startedSessionAnswersAPromptAndBinds(
  page: Page,
  agent: { id: BackendId; name: AgentName }
): Promise<void> {
  const before = (await shownCenterTerm(page))?.id
  await newSessionInWith(page, 'ws-a', agent.name)
  let tabId: string | undefined
  await expect
    .poll(
      async () => {
        tabId = (await shownCenterTerm(page))?.id
        return tabId !== undefined && tabId !== before
      },
      { message: `a new ${agent.name} tab is on screen`, timeout: 30_000 }
    )
    .toBe(true)
  await runIn(page, centerTerm(page), `hello ${agent.name}`)
  await expect
    .poll(
      async () => {
        const all = await page.evaluate(() => window.api.sessions.list())
        const s = all.find((x) => x.tabId === tabId && x.alive)
        return s?.nativeSessionId ? s.backendId : undefined
      },
      { message: `the ${agent.name} session binds`, timeout: 30_000 }
    )
    .toBe(agent.id)
}

test.describe('one agent whose saved session data is broken does not take the other agents down', () => {
  for (const broken of BROKEN) {
    test(`with ${broken.file} unreadable, Settings ▸ Sessions says ${broken.name}'s session data could not be loaded, the file is left as it was, and Claude and the third agent still start sessions that bind`, async ({
      env
    }) => {
      installAllThree(env)
      const file = path.join(env.userData, broken.file)
      fs.mkdirSync(env.userData, { recursive: true })
      fs.writeFileSync(file, NOT_JSON)
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await sendShortcut(app, 'shortcut:open-settings')
        await page.getByRole('tab', { name: 'Sessions', exact: true }).click()
        const row = page.locator('.set-row', {
          has: page.getByRole('switch', { name: `Enable ${broken.name}`, exact: true })
        })
        await expect(row.locator('.set-lab')).toContainText(broken.line)
        await page.keyboard.press('Escape')
        await expect(page.locator('.modal')).toHaveCount(0)

        for (const other of ALL.filter((a) => a.id !== broken.id)) {
          await startedSessionAnswersAPromptAndBinds(page, other)
        }
        expect(fs.readFileSync(file, 'utf8')).toBe(NOT_JSON)
      } finally {
        await quitAndClose(app)
      }
    })
  }
})
