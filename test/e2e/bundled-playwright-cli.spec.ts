import fs from 'fs'
import path from 'path'
import type { Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { installAgy, installCodex, trustInAgy, type E2EEnv } from './helpers/env'
import { startLocalSession } from './helpers/codex'
import {
  agentShell,
  agyConversationOnceFirstTurnEnded,
  centerTerm,
  newSessionInWith,
  runIn,
  waitBooted,
  wsRows
} from './helpers/p1'
import { startEchoServer } from './helpers/fixtureServer'
import { agyReady } from './helpers/remote'

const A_CLI_STEP_FINISHES_WITHIN_MS = 60_000
const PRINTS_SH_EXIT_THOUGH_THE_TYPED_LINE_DOES_NOT_READ_SO = 'echo "sh exit"=$?'

type Backend = {
  id: 'claude' | 'codex' | 'agy'
  install: (env: E2EEnv) => void
  start: (page: Page, env: E2EEnv) => Promise<string>
  typed?: (command: string) => string
}

const startedThroughTheMenu =
  (backend: 'claude' | 'codex') =>
  async (page: Page, env: E2EEnv): Promise<string> => {
    await startLocalSession(page, env, backend)
    return (await wsRows(page, 'ws-a').getAttribute('data-tab-id'))!
  }

const BACKENDS: Backend[] = [
  { id: 'claude', install: () => {}, start: startedThroughTheMenu('claude') },
  { id: 'codex', install: installCodex, start: startedThroughTheMenu('codex') },
  {
    id: 'agy',
    install: (env) => {
      installAgy(env)
      trustInAgy(env, env.workspaces.a)
    },
    start: async (page) => {
      await newSessionInWith(page, 'ws-a', 'Antigravity')
      await agyReady(page)
      await runIn(page, centerTerm(page), 'warm up')
      return (await agyConversationOnceFirstTurnEnded(page)).tabId
    },
    typed: (command) => `/bash ${command}; ${PRINTS_SH_EXIT_THOUGH_THE_TYPED_LINE_DOES_NOT_READ_SO}`
  }
]

test.describe('the playwright-cli Koloft ships, run from a Claude Code, Codex or Antigravity session on this computer', () => {
  for (const backend of BACKENDS) {
    test(`${backend.id}: drives the tab's own Workbench page, wins over a playwright-cli the user installed, and writes its snapshots to the tab's own temp folder, leaving the workspace clean`, async ({
      env
    }) => {
      test.setTimeout(180_000)
      backend.install(env)
      fs.writeFileSync(
        path.join(env.fakeBin, 'playwright-cli'),
        '#!/bin/sh\necho "the user\'s own playwright-cli"\n',
        { mode: 0o755 }
      )
      const server = await startEchoServer()
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        const tabId = await backend.start(page, env)
        const title = `bundled-${Date.now().toString(36)}`
        const url = server.page('/bundled', `<title>${title}</title><body>bundled cli</body>`)
        const run = agentShell(page, tabId, A_CLI_STEP_FINISHES_WITHIN_MS, backend.typed)

        expect(
          await run(
            `realpath "$(command -v playwright-cli)" | grep -c '/commands/[0-9a-f]*/bin/playwright-cli$'`
          )
        ).toMatch(/^(> )?1$/m)
        const outputDirFile = path.join(env.home, 'playwright-output-dir.txt')
        await run(`printenv PLAYWRIGHT_MCP_OUTPUT_DIR > '${outputDirFile}'`)
        const tabOutputDir = fs.readFileSync(outputDirFile, 'utf8').trim()
        expect(tabOutputDir).toMatch(new RegExp(`/koloft-playwright/${tabId}$`))
        expect(await run(`playwright-cli open ${url}`)).toContain(`Page Title: ${title}`)
        expect(fs.readdirSync(tabOutputDir).some((f) => f.endsWith('.yml'))).toBe(true)
        expect(fs.existsSync(path.join(env.workspaces.a, '.playwright-cli'))).toBe(false)
        const screen = await run('playwright-cli eval document.title')
        expect(screen).toContain(`"${title}"`)
        expect(screen).not.toContain("the user's own playwright-cli")
        expect(screen.match(/sh exit=0/g)).toHaveLength(4)
        await run('playwright-cli close')
      } finally {
        await quitAndClose(app)
        await server.close()
      }
    })
  }
})
