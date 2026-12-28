import fs from 'fs'
import path from 'path'
import type { Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { installAgentFor, seedSettings, type E2EEnv } from './helpers/env'
import {
  centerTerm,
  layoutOnDisk,
  newSessionInWith,
  runIn,
  sendShortcut,
  shownCenterTerm,
  termIds,
  waitBooted,
  type AgentName
} from './helpers/p1'
import { launch, openTabsFile } from './helpers/restartTabs'
import type { BackendId } from '../../src/shared/types'

test.setTimeout(120_000)

const NOT_JSON = '{ "version": 1, "members": '

interface Agent {
  id: BackendId
  name: AgentName
  store?: { file: string; line: string }
}

const AGENTS: Agent[] = [
  { id: 'claude', name: 'Claude' },
  {
    id: 'codex',
    name: 'Codex',
    store: {
      file: 'sessions.json',
      line: 'Codex session data could not be loaded; the original file is preserved.'
    }
  },
  {
    id: 'agy',
    name: 'Antigravity',
    store: {
      file: 'agy-sessions.json',
      line: 'Antigravity session data could not be loaded; the original file is preserved.'
    }
  }
]

function installAllThree(env: E2EEnv): void {
  for (const agent of AGENTS) installAgentFor(env, agent.name, env.workspaces.a)
  seedSettings(env, { hintsOff: true })
}

async function startedSessionBindsOnItsFirstLine(page: Page, agent: Agent): Promise<void> {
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
  for (const broken of AGENTS) {
    const store = broken.store
    if (!store) continue
    test(`with ${store.file} unreadable, Settings ▸ Sessions says ${broken.name}'s session data could not be loaded, the file is left as it was through quit, its sessions keep their Keep running mark and Workbench layout, and Claude and the third agent still start sessions that bind`, async ({
      env
    }) => {
      installAllThree(env)
      const file = path.join(env.userData, store.file)
      fs.writeFileSync(file, NOT_JSON)
      const ofTheBrokenAgent = `${broken.id}:local:00000000-0000-4000-8000-000000000001`
      const claudeNoLongerKeeps = '00000000-0000-4000-8000-000000000002'
      const workbench = {
        open: false,
        tabs: [{ kind: 'web', title: 'app', url: 'http://localhost:5173/' }]
      }
      fs.writeFileSync(
        path.join(env.userData, 'layout.json'),
        JSON.stringify({
          ...layoutOnDisk(env),
          resident: [ofTheBrokenAgent, claudeNoLongerKeeps],
          panels: { [ofTheBrokenAgent]: workbench, [claudeNoLongerKeeps]: workbench }
        })
      )
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await sendShortcut(app, 'shortcut:open-settings')
        await page.getByRole('tab', { name: 'Sessions', exact: true }).click()
        const row = page.locator('.set-row', {
          has: page.getByRole('switch', { name: `Enable ${broken.name}`, exact: true })
        })
        await expect(row.locator('.set-lab')).toContainText(store.line)
        await page.keyboard.press('Escape')
        await expect(page.locator('.modal')).toHaveCount(0)

        for (const other of AGENTS.filter((a) => a !== broken)) {
          await startedSessionBindsOnItsFirstLine(page, other)
        }
      } finally {
        await quitAndClose(app)
      }
      expect(fs.readFileSync(file, 'utf8')).toBe(NOT_JSON)
      const saved = layoutOnDisk(env)
      expect(saved.panels).not.toHaveProperty(claudeNoLongerKeeps)
      expect(saved.resident).toEqual([ofTheBrokenAgent])
      expect(saved.panels?.[ofTheBrokenAgent]).toEqual(workbench)
    })

    test(`with ${store.file} unreadable, a ${broken.name} tab that was awake when Koloft quit is named in a toast as Koloft opens, and the bell goes to one that fell asleep asking; both say ${broken.name}'s session data could not be loaded and point at Settings ▸ Sessions`, async ({
      env
    }) => {
      installAllThree(env)
      fs.writeFileSync(path.join(env.userData, store.file), NOT_JSON)
      const tabOf = (n: number, title: string) => ({
        sessionId: `${broken.id}:local:00000000-0000-4000-8000-00000000000${n}`,
        kind: broken.id,
        title,
        cwd: env.workspaces.a
      })
      const awake = tabOf(1, 'Awake at the quit')
      const asleep = tabOf(2, 'Asked before the quit')
      fs.writeFileSync(
        openTabsFile(env),
        JSON.stringify({ tabs: [awake, { ...asleep, asleep: true }] })
      )
      fs.writeFileSync(
        path.join(env.userData, 'attention.json'),
        JSON.stringify([
          {
            tabId: 'tab-of-last-run',
            kind: 'approval',
            at: 1,
            title: asleep.title,
            sessionId: asleep.sessionId
          }
        ])
      )
      const why = `${broken.name} session data could not be loaded; see Settings ▸ Sessions.`
      const { app, page } = await launch(env)
      try {
        const toast = page.locator('.toast-msg')
        await expect(toast).toHaveText(`Could not start “${awake.title}” — ${why}`, {
          timeout: 30_000
        })
        await waitBooted(page)
        await expect
          .poll(() => termIds(page), { message: 'the sleeping tab is back', timeout: 30_000 })
          .toHaveLength(1)
        await page.getByRole('button', { name: 'Next waiting session' }).click()
        await expect(toast).toHaveText(why)
      } finally {
        await quitAndClose(app)
      }
    })
  }
})
