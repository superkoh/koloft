import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { agentShell, openSessionTerminal, panelTerm, runIn, waitBooted } from './helpers/p1'
import { LOCAL_AGENTS_RUNNING_A_SHELL_LINE } from './helpers/localAgents'

const A_SHELL_STEP_FINISHES_WITHIN_MS = 30_000
const SHIPPED_GIT_PROGRAM = path.join(
  __dirname,
  '..',
  '..',
  'vendor',
  'git',
  'libexec',
  'git-core',
  'git'
)

test.describe('the git and gh Koloft ships, as a Claude Code, Codex or Antigravity session on this computer and its terminal find them', () => {
  for (const backend of LOCAL_AGENTS_RUNNING_A_SHELL_LINE) {
    test(`${backend.id}: on a Mac with no git of its own the agent and the terminal run the git Koloft ships, and the gh Koloft ships sits in the last folder on the PATH, behind any gh of the user’s`, async ({
      env
    }) => {
      test.setTimeout(180_000)
      env.launchEnv.KOLOFT_TEST_CLT = 'missing'
      backend.install(env)
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await page.waitForLoadState('domcontentloaded')
        await waitBooted(page)
        const tabId = await backend.start(page, env)
        const run = agentShell(page, tabId, A_SHELL_STEP_FINISHES_WITHIN_MS, backend.typed)

        expect(await run('git --version')).toContain('git version 2.53.0')
        expect(
          await run('last=$(printf "%s" "$PATH" | tr ":" "\\n" | tail -n 1); "$last/gh" --version')
        ).toContain('gh version 2.102.0')

        await openSessionTerminal(app, page)
        await runIn(page, panelTerm(page), 'git --version | sed "s/^/TERM_/"')
        await expect(panelTerm(page)).toContainText('TERM_git version 2.53.0', { timeout: 25_000 })
      } finally {
        await quitAndClose(app)
      }
    })

    test(`${backend.id}: a real git program only the login shell puts on the PATH (nix, pkgsrc, a hand-built one) wins over the git Koloft ships, in the agent and the terminal`, async ({
      env
    }) => {
      test.setTimeout(180_000)
      env.launchEnv.KOLOFT_TEST_CLT = 'missing'
      backend.install(env)
      const nixBin = path.join(env.home, '.nix-profile', 'bin')
      fs.mkdirSync(nixBin, { recursive: true })
      const nixGit = path.join(nixBin, 'git')
      fs.copyFileSync(SHIPPED_GIT_PROGRAM, nixGit)
      fs.chmodSync(nixGit, 0o755)
      const theirExecPath = execFileSync(nixGit, ['--exec-path'], { encoding: 'utf8' }).trim()
      fs.appendFileSync(
        path.join(env.home, '.zprofile'),
        'export PATH="$HOME/.nix-profile/bin:$PATH"\n'
      )
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await page.waitForLoadState('domcontentloaded')
        await waitBooted(page)
        const tabId = await backend.start(page, env)
        const run = agentShell(page, tabId, A_SHELL_STEP_FINISHES_WITHIN_MS, backend.typed)

        await expect
          .poll(() => run('git --exec-path'), { timeout: 2 * A_SHELL_STEP_FINISHES_WITHIN_MS })
          .toContain(theirExecPath)

        await openSessionTerminal(app, page)
        await runIn(page, panelTerm(page), 'git --exec-path | sed "s/^/TERM_/"')
        await expect(panelTerm(page)).toContainText(`TERM_${theirExecPath}`, { timeout: 25_000 })
      } finally {
        await quitAndClose(app)
      }
    })

    test(`${backend.id}: a Mac with its own git and gh keeps both: the agent runs a gh and a git that are not the ones Koloft ships`, async ({
      env
    }) => {
      test.setTimeout(180_000)
      fs.writeFileSync(path.join(env.fakeBin, 'gh'), '#!/bin/sh\necho "the user\'s own gh"\n', {
        mode: 0o755
      })
      backend.install(env)
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        const tabId = await backend.start(page, env)
        const run = agentShell(page, tabId, A_SHELL_STEP_FINISHES_WITHIN_MS, backend.typed)

        const gh = await run('gh --version')
        expect(gh).toMatch(/the user's own gh|gh version \d/)
        expect(gh).not.toContain('gh version 2.102.0')
        const git = (await run('git --version')).slice(gh.length)
        expect(git).toMatch(/git version \d/)
        expect(git).not.toContain('git version 2.53.0')
      } finally {
        await quitAndClose(app)
      }
    })
  }
})
