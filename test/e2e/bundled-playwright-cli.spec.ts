import fs from 'fs'
import path from 'path'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { agentShell, waitBooted } from './helpers/p1'
import { tabByTitle } from './helpers/browser'
import { startEchoServer } from './helpers/fixtureServer'
import { LOCAL_AGENTS_RUNNING_A_SHELL_LINE } from './helpers/localAgents'

const A_CLI_STEP_FINISHES_WITHIN_MS = 60_000

test.describe('the playwright-cli Koloft ships, run from a Claude Code, Codex or Antigravity session on this computer', () => {
  for (const backend of LOCAL_AGENTS_RUNNING_A_SHELL_LINE) {
    test(`${backend.id}: drives the tab's own Workbench page and a popup it opens, wins over a playwright-cli the user installed, and writes its snapshots to the tab's own temp folder, leaving the workspace clean`, async ({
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

        const popup = server.page(
          '/popup',
          '<title>popup</title><script>document.title = "opener " + !!window.opener</script>'
        )
        await run(`playwright-cli eval "() => { window.open('${popup}') }"`)
        await expect(tabByTitle(page, 'opener true')).toHaveCount(1, { timeout: 30_000 })
        await run('playwright-cli tab-select 1')
        expect(await run('playwright-cli eval document.title')).toContain('"opener true"')
        await run('playwright-cli close')
      } finally {
        await quitAndClose(app)
        await server.close()
      }
    })
  }
})
