import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import {
  GIT_ACCOUNT_KEYCHAIN_SERVICE,
  fakeGhEnvFile,
  installCodex,
  installFakeGh,
  seedGitAccount,
  seedSettings,
  setGithubFixture,
  type E2EEnv
} from './helpers/env'
import { startFakeGithub, type FakeGithub } from './helpers/fakeGithub'
import { startFakeForge } from './helpers/fakeForge'
import { closeSettings, openConnectorsPane } from './helpers/extensions'
import {
  addWorkspace,
  agentShell,
  gitInit,
  openGitPanel,
  settingsOnDisk,
  startSessionIn,
  waitBooted,
  wsRows
} from './helpers/p1'

const A_SHELL_STEP_FINISHES_WITHIN_MS = 30_000
const ACCOUNT_SHOWS_WITHIN_MS = 20_000
const FAKE_LOGIN = path.join(__dirname, 'fixtures', 'fake-gh-login.js')
const BOB_TOKEN = 'gho_e2e_bob_token'
const GITEA_BOB_TOKEN = 'gitea_e2e_bob_token'
const GITLAB_ALICE_TOKEN = 'glpat_e2e_alice'
const GHES_ERIN_TOKEN = 'ghp_e2e_enterprise_erin'
const FAKE_GCM = path.join(__dirname, 'fixtures', 'fake-gcm.js')
const GCM_CREDENTIAL = 'fake-gcm-credential.json'
const SHORT_WINDOW_HEIGHT = 360
const TERMINAL_LINE_WRAPS = /\n/g
const A_CLOSED_PORT = 1

async function withFakeGithub(env: E2EEnv): Promise<FakeGithub> {
  const github = await startFakeGithub()
  env.launchEnv.KOLOFT_GITHUB_URL = github.url
  env.launchEnv.KOLOFT_GITHUB_API_URL = github.url
  env.launchEnv.KOLOFT_TEST_GH_LOGIN = FAKE_LOGIN
  env.launchEnv.KOLOFT_FAKE_GH_LOGIN_HOME = env.home
  seedSettings(env, { gitAutoFetch: false })
  return github
}

function repoOnFakeGithub(env: E2EEnv, dir: string, remote: string, name = 'app'): void {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, '.gitignore'), 'NOTES.md\n')
  gitInit(dir)
  execFileSync('git', ['remote', 'add', 'origin', remote], { cwd: dir })
  setGithubFixture(env, {
    ...JSON.parse(env.launchEnv.KOLOFT_GITHUB_FIXTURE ?? '{}'),
    [fs.realpathSync(dir)]: { owner: 'acme', repo: name, issues: 1, prs: 0 }
  })
}

function keychainOf(env: E2EEnv, service: string, login: string): string | undefined {
  const all = JSON.parse(fs.readFileSync(env.keychainFile, 'utf8')) as Record<
    string,
    Record<string, string>
  >
  return all[service]?.[login]
}

function keychainEntry(env: E2EEnv, login: string): string | undefined {
  return keychainOf(env, GIT_ACCOUNT_KEYCHAIN_SERVICE, login)
}

function withFakeGcm(env: E2EEnv): void {
  env.launchEnv.KOLOFT_TEST_GCM = FAKE_GCM
  env.launchEnv.KOLOFT_FAKE_GCM_HOME = env.home
  seedSettings(env, { gitAutoFetch: false })
}

function repoOn(dir: string, remote: string): void {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, '.gitignore'), 'NOTES.md\n')
  gitInit(dir)
  execFileSync('git', ['remote', 'add', 'origin', remote], { cwd: dir })
  execFileSync('git', ['update-ref', 'refs/remotes/origin/main', 'HEAD'], { cwd: dir })
  execFileSync('git', ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], {
    cwd: dir
  })
}

interface GcmCall {
  op: string
  namespace: string
  interactive: boolean
  host: string
  wwwauth: string | null
  env: Record<string, string | null>
}

function gcmCalls(env: E2EEnv): GcmCall[] {
  const file = path.join(env.home, 'fake-gcm-calls.txt')
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as GcmCall)
}

function gcmFolder(env: E2EEnv, namespace: string): string {
  return path.join(path.dirname(env.keychainFile), 'gcm-store', namespace)
}

function gcmKeepsSignIn(env: E2EEnv, namespace: string): boolean {
  return fs.existsSync(path.join(gcmFolder(env, namespace), GCM_CREDENTIAL))
}

function seedGcmAccount(
  env: E2EEnv,
  platform: string,
  url: string,
  login: string,
  token: string,
  picks: string[]
): string {
  const namespace = `koloft-dev-git-e2e-${login}`
  fs.mkdirSync(gcmFolder(env, namespace), { recursive: true })
  fs.writeFileSync(
    path.join(gcmFolder(env, namespace), GCM_CREDENTIAL),
    JSON.stringify({ username: 'OAUTH_USER', password: token })
  )
  const id = `${new URL(url).host}/${login}`
  seedSettings(env, {
    gitAccounts: [
      { platform, url, login, gcmNamespace: namespace, default: true, status: 'ok', addedAt: 1 }
    ],
    gitPicks: picks.map((ws) => ({ repo: fs.realpathSync(path.join(ws, '.git')), account: id }))
  })
  return namespace
}

function rowOn(page: Page, login: string, hostLabel: string): Locator {
  return page.locator('.acct-row', {
    has: page
      .locator('.acct-main', {
        has: page.locator('.acct-name', { hasText: new RegExp(`^${login}$`) })
      })
      .filter({
        has: page.locator('.acct-note', { hasText: new RegExp(`^${escape(hostLabel)}$`) })
      })
  })
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function pickFiles(env: E2EEnv): string[] {
  const dir = path.join(env.userData, 'git-accounts', 'picks')
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).map((n) => fs.readFileSync(path.join(dir, n), 'utf8'))
}

function masterConfig(env: E2EEnv): string {
  return fs.readFileSync(path.join(env.userData, 'git-accounts', 'config'), 'utf8')
}

function accountHead(panel: Locator): Locator {
  return panel.locator('.tbu-pop-head', { hasText: 'GitHub' }).locator('.age')
}

function signedInAsAnother(login: string, account: string): string {
  return `You signed in as ${login}. This account is ${account}. Nothing was changed.`
}

function expiredCard(page: Page, login: string): Locator {
  return page.locator('.inbox-page .ibx-item', {
    has: page.locator('.ibx-what', { hasText: `GitHub account expired: ${login}` })
  })
}

async function openInbox(page: Page): Promise<void> {
  await page.locator('.ibx-entry').click()
  await expect(page.locator('.inbox-page')).toBeVisible()
}

function gitAccountRow(page: Page, login: string): Locator {
  return page.locator('.acct-row', { has: page.locator('.acct-name', { hasText: login }) })
}

async function launched(env: E2EEnv): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await launchApp(env)
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await waitBooted(page)
  return { app, page }
}

async function startAddingGithubAccount(page: Page): Promise<void> {
  await openConnectorsPane(page)
  await page.getByRole('button', { name: 'Add account', exact: true }).click()
  await page.getByRole('button', { name: 'Next', exact: true }).click()
}

test.describe('Git accounts · sign in, pick per repository, and git and gh use the pick', () => {
  test('GA-01: signing in shows the one-time code, hands the device page to a sign-in window, and the account lands with its token in the Keychain; gh ran with no token, an empty PATH and its own folder, which is gone afterwards', async ({
    env
  }) => {
    const github = await withFakeGithub(env)
    github.addUser('gho_fake_bob', { login: 'bob', id: 42, name: 'Bob Example' })
    env.launchEnv.GH_TOKEN = 'the-users-own-token'
    env.launchEnv.GITHUB_TOKEN = 'the-users-own-token'
    const { app, page } = await launched(env)
    try {
      await startAddingGithubAccount(page)
      await expect(page.getByText('ABCD-1234')).toBeVisible({ timeout: ACCOUNT_SHOWS_WITHIN_MS })
      await expect
        .poll(() =>
          fs.existsSync(env.externalOpens) ? fs.readFileSync(env.externalOpens, 'utf8') : ''
        )
        .toContain('https://github.com/login/device')

      fs.writeFileSync(path.join(env.home, 'approve-gh-login'), '')
      const row = gitAccountRow(page, 'bob')
      await expect(row).toBeVisible({ timeout: ACCOUNT_SHOWS_WITHIN_MS })
      await expect(row.locator('.acct-badge')).toHaveText('DEFAULT')
      expect(keychainEntry(env, 'bob')).toBe('gho_fake_bob')

      const ran = fs.readFileSync(path.join(env.home, 'fake-gh-login-env.txt'), 'utf8')
      const keys = /^keys (.*)$/m.exec(ran)![1].split(' ')
      expect(keys).not.toContain('GH_TOKEN')
      expect(keys).not.toContain('GITHUB_TOKEN')
      expect(ran).toContain('--insecure-storage')
      const loginPath = /^PATH (.*)$/m.exec(ran)![1]
      expect(path.basename(loginPath)).toBe('emptybin')
      expect(loginPath.startsWith(env.userData)).toBe(true)
      expect(fs.readdirSync(env.userData).filter((n) => n.startsWith('gh-login-'))).toEqual([])
      expect(fs.existsSync(path.join(env.home, '.config', 'gh'))).toBe(false)
    } finally {
      await quitAndClose(app)
      await github.close()
    }
  })

  test('GA-02: a fine-grained token is turned down naming the permission it lacks, and a classic token adds the account it belongs to', async ({
    env
  }) => {
    const github = await withFakeGithub(env)
    github.addUser('github_pat_fine', { login: 'carol', scopes: null })
    github.addUser('ghp_classic_dave', { login: 'dave' })
    const { app, page } = await launched(env)
    try {
      await startAddingGithubAccount(page)
      await expect(page.locator('.acct-add')).toContainText('Enter this code there')
      await page.getByRole('button', { name: 'Use a token instead' }).click()
      const box = page.getByPlaceholder('Paste a token (ghp_…)')
      await box.fill('github_pat_fine')
      await page.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(page.locator('.acct-add-err')).toContainText('lacks the repo permission')
      expect(keychainEntry(env, 'carol')).toBeUndefined()

      await box.fill('ghp_classic_dave')
      await page.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(gitAccountRow(page, 'dave')).toBeVisible({ timeout: ACCOUNT_SHOWS_WITHIN_MS })
      expect(keychainEntry(env, 'dave')).toBe('ghp_classic_dave')
    } finally {
      await quitAndClose(app)
      await github.close()
    }
  })

  test("GA-03: picking bob for a repository makes the session's git send bob's token and its gh run as bob, with nothing in the token for company servers that would let gh use this Mac's own sign-in; gh's own sign-in is refused there; another repository keeps the user's own setup; removing bob takes it all back", async ({
    env
  }) => {
    test.setTimeout(180_000)
    const github = await withFakeGithub(env)
    github.addUser(BOB_TOKEN, { login: 'bob', id: 42 })
    github.setAccess(BOB_TOKEN, 'acme/app', 'push')
    repoOnFakeGithub(env, env.workspaces.a, `${github.url}/acme/app.git`)
    repoOnFakeGithub(env, env.workspaces.b, `${github.url}/acme/other.git`, 'other')
    seedGitAccount(env, 'bob', BOB_TOKEN)
    installFakeGh(env, {})
    const { app, page } = await launched(env)
    try {
      const size = await app.evaluate(({ BrowserWindow }, height) => {
        const win = BrowserWindow.getAllWindows()[0]
        const was = win.getContentSize()
        win.setContentSize(was[0], height)
        return was
      }, SHORT_WINDOW_HEIGHT)
      const panel = await openGitPanel(page, 'ws-a')
      await panel.locator('.tbu-act', { hasText: 'Pick account' }).click()
      await expect(panel.locator('.tbu-act', { hasText: /^bob/ })).toBeVisible()
      await expect
        .poll(async () => {
          const box = (await panel.boundingBox())!
          return box.y + box.height <= (await page.evaluate(() => window.innerHeight))
        })
        .toBe(true)
      await panel.locator('.tbu-act', { hasText: /^bob/ }).click()
      await expect(accountHead(panel)).toHaveText('as bob', {
        timeout: ACCOUNT_SHOWS_WITHIN_MS
      })
      expect(masterConfig(env)).toContain(
        `gitdir:${fs.realpathSync(path.join(env.workspaces.a, '.git'))}`
      )
      await page.mouse.move(1, 1)
      await app.evaluate(({ BrowserWindow }, [w, h]) => {
        BrowserWindow.getAllWindows()[0].setContentSize(w, h)
      }, size)

      await startSessionIn(page, 'ws-a')
      const tabId = (await wsRows(page, 'ws-a').getAttribute('data-tab-id'))!
      const shell = agentShell(page, tabId, A_SHELL_STEP_FINISHES_WITHIN_MS)
      const run = async (command: string): Promise<string> =>
        (await shell(command)).replace(TERMINAL_LINE_WRAPS, '')

      expect(await run('git ls-remote origin')).toContain('refs/heads/main')
      expect(github.hits.filter((h) => h.basic).map((h) => h.basic)).toContainEqual({
        username: 'bob',
        password: BOB_TOKEN
      })
      expect(await run('command -v gh')).toContain(path.join(env.shimDir, 'gh'))
      expect(await run('gh auth login --web')).toContain(
        'koloft: this repository uses the Koloft git account github.com/bob'
      )
      await run(`PATH="${env.shimDir}:${env.fakeBin}:$PATH" gh pr view 1`)
      expect(fs.readFileSync(fakeGhEnvFile(env), 'utf8')).toMatch(
        new RegExp(
          `^GH_TOKEN=${BOB_TOKEN} GH_ENTERPRISE_TOKEN=(?!${BOB_TOKEN})\\S+ GH_HOST=github\\.com args=pr view 1$`,
          'm'
        )
      )

      expect(
        await run(`git -C ${env.workspaces.b} config --get koloft.account; echo "other=[$?]"`)
      ).toContain('other=[1]')

      await openConnectorsPane(page)
      const row = gitAccountRow(page, 'bob')
      await expect(row.locator('.acct-note').last()).toContainText('used by 1 workspace')
      await row.locator('.acct-x').click()
      await expect(row.locator('.acct-confirm')).toContainText('ws-a')
      await row.getByRole('button', { name: 'Remove', exact: true }).click()
      await expect(row).toHaveCount(0)
      expect(keychainEntry(env, 'bob')).toBeUndefined()
      expect(masterConfig(env)).toBe('')
    } finally {
      await quitAndClose(app)
      await github.close()
    }
  })

  test('GA-04: an account GitHub no longer accepts is marked to sign in again, in Settings and in the workspace panel', async ({
    env
  }) => {
    const github = await withFakeGithub(env)
    repoOnFakeGithub(env, env.workspaces.a, `${github.url}/acme/app.git`)
    seedGitAccount(env, 'bob', 'gho_revoked', [env.workspaces.a])
    const { app, page } = await launched(env)
    try {
      const panel = await openGitPanel(page, 'ws-a')
      await expect(
        panel.locator('.fx-note.warn', { hasText: 'bob needs to sign in again' })
      ).toBeVisible({
        timeout: ACCOUNT_SHOWS_WITHIN_MS
      })
      await page.mouse.move(1, 1)
      await openConnectorsPane(page)
      await expect(gitAccountRow(page, 'bob').locator('.acct-status')).toHaveText(
        'NEEDS SIGN-IN AGAIN'
      )
    } finally {
      await quitAndClose(app)
      await github.close()
    }
  })

  test('GA-05: a new workspace whose address names bob picks bob by itself; one that names alice, who is not in Koloft, only offers to add her, and Not now is remembered', async ({
    env
  }) => {
    test.setTimeout(120_000)
    const github = await withFakeGithub(env)
    github.addUser(BOB_TOKEN, { login: 'bob', id: 42 })
    github.setAccess(BOB_TOKEN, 'acme/app', 'push')
    const host = new URL(github.url).host
    const mine = path.join(env.home, 'mine')
    const hers = path.join(env.home, 'hers')
    repoOnFakeGithub(env, mine, `http://bob@${host}/acme/app.git`)
    repoOnFakeGithub(env, hers, `http://alice@${host}/acme/her.git`, 'her')
    seedGitAccount(env, 'bob', BOB_TOKEN)
    const { app, page } = await launched(env)
    try {
      await addWorkspace(page, mine)
      const minePanel = await openGitPanel(page, 'mine')
      await expect(accountHead(minePanel)).toHaveText('as bob', {
        timeout: ACCOUNT_SHOWS_WITHIN_MS
      })
      await page.mouse.move(1, 1)

      await addWorkspace(page, hers)
      const hersPanel = await openGitPanel(page, 'hers')
      await expect(hersPanel.locator('.fx-note').last()).toContainText(
        'This repository was used with alice, who is not in Koloft yet'
      )
      await expect(hersPanel.locator('.tbu-act', { hasText: 'Use bob' })).toHaveCount(0)
      await hersPanel.locator('.tbu-act', { hasText: 'Not now' }).click()
      await expect(hersPanel.locator('.fx-note').last()).toHaveText('Uses your own git setup')
      await expect
        .poll(() => settingsOnDisk(env).gitSuggestionsDismissed)
        .toEqual([fs.realpathSync(path.join(hers, '.git'))])
    } finally {
      await quitAndClose(app)
      await github.close()
    }
  })

  // ADR-0047
  test("GA-06: with the Workbench browser off, a Codex tab in a picked repository and one in another repository both load Koloft's git config and may reach the network", async ({
    env
  }) => {
    test.setTimeout(180_000)
    installCodex(env)
    const github = await withFakeGithub(env)
    repoOnFakeGithub(env, env.workspaces.a, `${github.url}/acme/app.git`)
    repoOnFakeGithub(env, env.workspaces.b, `${github.url}/acme/other.git`, 'other')
    seedGitAccount(env, 'bob', BOB_TOKEN, [env.workspaces.a])
    seedSettings(env, { browserControl: false })
    const { app, page } = await launched(env)
    try {
      await startSessionIn(page, 'ws-a', { method: 'Codex' })
      await startSessionIn(page, 'ws-b', { method: 'Codex' })
      const servers = fs
        .readFileSync(path.join(env.home, 'fake-codex-server-calls.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as { argv: string[]; cwd: string; gitConfigIncludes: string[] })
      const at = (ws: string): { argv: string[]; gitConfigIncludes: string[] } =>
        servers.find((s) => fs.realpathSync(s.cwd) === ws)!
      const master = path.join(env.userData, 'git-accounts', 'config')
      expect(at(env.workspaces.a).argv).toContain('sandbox_workspace_write.network_access=true')
      expect(at(env.workspaces.b).argv).toContain('sandbox_workspace_write.network_access=true')
      expect(at(env.workspaces.a).gitConfigIncludes).toContain(master)
      expect(at(env.workspaces.b).gitConfigIncludes).toContain(master)
    } finally {
      await quitAndClose(app)
      await github.close()
    }
  })

  test('GA-07: a Gitea account on a server with a port signs in through the login tool and sits next to a GitHub account of the same name; picking it makes Koloft’s own fetch send its token; removing it erases what the login tool kept', async ({
    env
  }) => {
    test.setTimeout(120_000)
    const github = await withFakeGithub(env)
    withFakeGcm(env)
    const forge = await startFakeForge('gitea')
    forge.addUser(GITEA_BOB_TOKEN, { login: 'bob' })
    repoOn(env.workspaces.a, `${forge.url}/acme/app.git`)
    seedGitAccount(env, 'bob', BOB_TOKEN)
    const host = new URL(forge.url).host
    const { app, page } = await launched(env)
    try {
      await openConnectorsPane(page)
      await page.getByRole('button', { name: 'Add account', exact: true }).click()
      await page.getByRole('button', { name: 'Gitea / Forgejo / Codeberg' }).click()
      await page.getByPlaceholder('Server URL (e.g. https://codeberg.org)').fill(forge.url)
      await page.getByRole('button', { name: 'Next', exact: true }).click()
      await expect(page.getByText('Finish signing in in your browser.')).toBeVisible()
      await expect(page.getByRole('button', { name: 'Open page again' })).toBeEnabled()
      fs.writeFileSync(
        path.join(env.home, 'approve-gcm-login'),
        JSON.stringify({ username: 'OAUTH_USER', password: GITEA_BOB_TOKEN })
      )
      const giteaBob = rowOn(page, 'bob', `${host} · Gitea`)
      await expect(giteaBob).toBeVisible({ timeout: ACCOUNT_SHOWS_WITHIN_MS })
      await expect(giteaBob.locator('.acct-badge')).toHaveText('DEFAULT')
      await expect(rowOn(page, 'bob', 'github.com').locator('.acct-badge')).toHaveText('DEFAULT')
      const signIn = gcmCalls(env).find((c) => c.interactive)!
      expect(signIn).toMatchObject({
        host,
        wwwauth: 'Basic realm="Gitea"',
        env: { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_COUNT: null, GCM_PROVIDER: 'generic' }
      })
      await page.keyboard.press('Escape')

      const panel = await openGitPanel(page, 'ws-a')
      await panel.locator('.tbu-act', { hasText: 'Pick account' }).click()
      await expect(panel.locator('.tbu-pop-head', { hasText: `Account · ${host}` })).toBeVisible()
      await expect(panel.locator('.tbu-act', { hasText: /^bob/ })).toHaveCount(1)
      await panel.locator('.tbu-act', { hasText: /^bob/ }).click()
      await expect(panel.locator('.tbu-act', { hasText: `bob · ${host}` })).toBeVisible({
        timeout: ACCOUNT_SHOWS_WITHIN_MS
      })
      await expect(panel.locator('.fx-note', { hasText: 'Commits as bob' })).toContainText(
        'bob@noreply.127.0.0.1'
      )
      await panel.locator('.tbu-act', { hasText: 'Fetch now' }).click()
      await expect
        .poll(() => forge.hits.map((h) => h.basic).filter(Boolean))
        .toContainEqual({ username: 'bob', password: GITEA_BOB_TOKEN })
      const quiet = gcmCalls(env).filter((c) => c.op === 'get' && !c.interactive)
      expect(quiet.length).toBeGreaterThan(0)
      expect(quiet.every((c) => c.namespace === signIn.namespace && c.wwwauth)).toBe(true)
      await page.mouse.move(1, 1)

      await openConnectorsPane(page)
      await giteaBob.locator('.acct-x').click()
      await giteaBob.getByRole('button', { name: 'Remove', exact: true }).click()
      await expect(giteaBob).toHaveCount(0)
      expect(
        gcmCalls(env)
          .filter((c) => c.op === 'erase')
          .map((c) => c.namespace)
      ).toContain(signIn.namespace)
      expect(gcmKeepsSignIn(env, signIn.namespace)).toBe(false)
      await expect(rowOn(page, 'bob', 'github.com')).toBeVisible()
    } finally {
      await quitAndClose(app)
      await github.close()
      await forge.close()
    }
  })

  test('GA-08: a self-managed GitLab takes a pasted token, turned down when it lacks a permission; a new workspace whose address names that user is picked for it, and a session’s git sends the token', async ({
    env
  }) => {
    test.setTimeout(180_000)
    seedSettings(env, { gitAutoFetch: false })
    const forge = await startFakeForge('gitlab')
    forge.addUser('glpat_narrow', { login: 'alice', scopes: ['write_repository'] })
    forge.addUser(GITLAB_ALICE_TOKEN, { login: 'alice' })
    forge.setAccess(GITLAB_ALICE_TOKEN, 'grp/sub/app', 'push')
    const host = new URL(forge.url).host
    const mine = path.join(env.home, 'mine')
    repoOn(mine, `http://alice@${host}/grp/sub/app.git`)
    const { app, page } = await launched(env)
    try {
      await openConnectorsPane(page)
      await page.getByRole('button', { name: 'Add account', exact: true }).click()
      await page.getByRole('button', { name: 'GitLab', exact: true }).click()
      await page.getByPlaceholder('Server URL — leave empty for gitlab.com').fill(forge.url)
      await page.getByRole('button', { name: 'Next', exact: true }).click()
      await expect(page.locator('.acct-add-title')).toHaveText(`Add account · ${host} (GitLab)`)
      const box = page.getByPlaceholder('Paste a token (glpat-…)')
      await box.fill('glpat_narrow')
      await page.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(page.locator('.acct-add-err')).toContainText('lacks the read_api permission')
      await box.fill(GITLAB_ALICE_TOKEN)
      await page.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(rowOn(page, 'alice', `${host} · GitLab`)).toBeVisible({
        timeout: ACCOUNT_SHOWS_WITHIN_MS
      })
      expect(keychainOf(env, `koloft-dev-git-${host}`, 'alice')).toBe(GITLAB_ALICE_TOKEN)
      await page.keyboard.press('Escape')

      await addWorkspace(page, mine)
      const panel = await openGitPanel(page, 'mine')
      await expect(panel.locator('.tbu-act', { hasText: `alice · ${host}` })).toBeVisible({
        timeout: ACCOUNT_SHOWS_WITHIN_MS
      })
      await page.mouse.move(1, 1)

      await startSessionIn(page, 'mine')
      const tabId = (await wsRows(page, 'mine').getAttribute('data-tab-id'))!
      const shell = agentShell(page, tabId, A_SHELL_STEP_FINISHES_WITHIN_MS)
      expect(await shell('git ls-remote origin')).toContain('refs/heads/main')
      expect(forge.hits.map((h) => h.basic)).toContainEqual({
        username: 'alice',
        password: GITLAB_ALICE_TOKEN
      })
    } finally {
      await quitAndClose(app)
      await forge.close()
    }
  })

  test('GA-10: a GitHub Enterprise server with a port takes a pasted token; in a repository picked for it, git sends that token, and gh and koloft gh get it as the Enterprise token for that server, with nothing in the github.com token that would let gh use this Mac’s own sign-in; a koloft gh command that names github.com is refused', async ({
    env
  }) => {
    test.setTimeout(180_000)
    seedSettings(env, { gitAutoFetch: false })
    const ghes = await startFakeGithub()
    ghes.addUser(GHES_ERIN_TOKEN, { login: 'erin' })
    const host = new URL(ghes.url).host
    const ghGotErinsTokenFor = (args: string): RegExp =>
      new RegExp(
        `^GH_TOKEN=(?!${GHES_ERIN_TOKEN})\\S+ GH_ENTERPRISE_TOKEN=${GHES_ERIN_TOKEN} GH_HOST=${host} args=${args}$`,
        'm'
      )
    repoOn(env.workspaces.a, `${ghes.url}/acme/app.git`)
    installFakeGh(env, {})
    const { app, page } = await launched(env)
    try {
      await openConnectorsPane(page)
      await page.getByRole('button', { name: 'Add account', exact: true }).click()
      await page.getByRole('button', { name: 'GitHub Enterprise', exact: true }).click()
      await page.getByPlaceholder('Server URL (e.g. https://github.example.com)').fill(ghes.url)
      await page.getByRole('button', { name: 'Next', exact: true }).click()
      await page.getByPlaceholder('Paste a token (ghp_…)').fill(GHES_ERIN_TOKEN)
      await page.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(rowOn(page, 'erin', `${host} · GitHub Enterprise`)).toBeVisible({
        timeout: ACCOUNT_SHOWS_WITHIN_MS
      })
      await page.keyboard.press('Escape')

      const panel = await openGitPanel(page, 'ws-a')
      await panel.locator('.tbu-act', { hasText: 'Pick account' }).click()
      await panel.locator('.tbu-act', { hasText: /^erin/ }).click()
      await expect(panel.locator('.tbu-act', { hasText: `erin · ${host}` })).toBeVisible({
        timeout: ACCOUNT_SHOWS_WITHIN_MS
      })
      await expect(panel.locator('.fx-note', { hasText: 'Commits keep your own' })).toBeVisible()
      await page.mouse.move(1, 1)

      await startSessionIn(page, 'ws-a')
      const tabId = (await wsRows(page, 'ws-a').getAttribute('data-tab-id'))!
      const shell = agentShell(page, tabId, A_SHELL_STEP_FINISHES_WITHIN_MS)
      const run = async (command: string): Promise<string> =>
        (await shell(command)).replace(TERMINAL_LINE_WRAPS, '')
      expect(await run('git ls-remote origin')).toContain('refs/heads/main')
      expect(ghes.hits.map((h) => h.basic)).toContainEqual({
        username: 'erin',
        password: GHES_ERIN_TOKEN
      })
      expect(await run('gh auth login --web')).toContain(
        `koloft: this repository uses the Koloft git account ${host}/erin`
      )
      await run(`PATH="${env.shimDir}:${env.fakeBin}:$PATH" gh pr view 1`)
      expect(fs.readFileSync(fakeGhEnvFile(env), 'utf8')).toMatch(ghGotErinsTokenFor('pr view 1'))

      expect(await run('koloft gh pr list --state merged')).toContain('KOLOFT-UNTRUSTED-END-')
      expect(fs.readFileSync(fakeGhEnvFile(env), 'utf8')).toMatch(
        ghGotErinsTokenFor('pr list --state merged')
      )

      expect(await run('koloft gh api --hostname github.com user')).toContain(
        'the command names github.com'
      )
      expect(fs.readFileSync(fakeGhEnvFile(env), 'utf8')).not.toContain('args=api --hostname')
    } finally {
      await quitAndClose(app)
      await ghes.close()
    }
  })

  test('GA-11: an account on any other server is a username and a token, kept without checking; when the server turns its token down during a git call, it is marked to sign in again; Sign in again with another username is refused, and with the username it kept the new token goes on the same row', async ({
    env
  }) => {
    test.setTimeout(180_000)
    seedSettings(env, { gitAutoFetch: false })
    const forge = await startFakeForge('gitea')
    const host = new URL(forge.url).host
    repoOn(env.workspaces.a, `${forge.url}/acme/app.git`)
    const { app, page } = await launched(env)
    try {
      await openConnectorsPane(page)
      await page.getByRole('button', { name: 'Add account', exact: true }).click()
      await page.getByRole('button', { name: 'Other server', exact: true }).click()
      await page.getByPlaceholder('Server URL (e.g. https://git.example.com)').fill(forge.url)
      await page.getByRole('button', { name: 'Next', exact: true }).click()
      await page.getByPlaceholder('Your username on that server').fill('carol')
      await page.getByPlaceholder('Paste a token', { exact: true }).fill('stale_token')
      await page.getByRole('button', { name: 'Save', exact: true }).click()
      const carol = rowOn(page, 'carol', host)
      await expect(carol).toBeVisible({ timeout: ACCOUNT_SHOWS_WITHIN_MS })
      await page.keyboard.press('Escape')

      const panel = await openGitPanel(page, 'ws-a')
      await panel.locator('.tbu-act', { hasText: 'Pick account' }).click()
      await panel.locator('.tbu-act', { hasText: /^carol/ }).click()
      await expect(panel.locator('.tbu-act', { hasText: `carol · ${host}` })).toBeVisible({
        timeout: ACCOUNT_SHOWS_WITHIN_MS
      })
      await page.mouse.move(1, 1)

      await startSessionIn(page, 'ws-a')
      const tabId = (await wsRows(page, 'ws-a').getAttribute('data-tab-id'))!
      const shell = agentShell(page, tabId, A_SHELL_STEP_FINISHES_WITHIN_MS)
      await shell('GIT_TERMINAL_PROMPT=0 git ls-remote origin')
      expect(forge.hits.map((h) => h.basic)).toContainEqual({
        username: 'carol',
        password: 'stale_token'
      })
      await openConnectorsPane(page)
      await expect(carol.locator('.acct-status')).toHaveText('NEEDS SIGN-IN AGAIN', {
        timeout: ACCOUNT_SHOWS_WITHIN_MS
      })

      await carol.locator('.acct-relogin', { hasText: 'Sign in again' }).click()
      const username = page.getByPlaceholder('Your username on that server')
      await expect(username).toHaveValue('carol')
      await username.fill('mallory')
      await page.getByPlaceholder('Paste a token', { exact: true }).fill('mallory_token')
      await page.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(page.locator('.acct-add-err')).toHaveText(signedInAsAnother('mallory', 'carol'))
      await expect(rowOn(page, 'mallory', host)).toHaveCount(0)
      await expect(carol.locator('.acct-status')).toHaveText('NEEDS SIGN-IN AGAIN')
      expect(keychainOf(env, `koloft-dev-git-${host}`, 'mallory')).toBeUndefined()
      expect(keychainOf(env, `koloft-dev-git-${host}`, 'carol')).toBe('stale_token')

      await username.fill('carol')
      await page.getByPlaceholder('Paste a token', { exact: true }).fill('fresh_token')
      await page.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(carol).not.toContainText('NEEDS SIGN-IN AGAIN', {
        timeout: ACCOUNT_SHOWS_WITHIN_MS
      })
      await expect(
        page.locator('.acct-row', { has: page.locator('.acct-name', { hasText: /^carol$/ }) })
      ).toHaveCount(1)
    } finally {
      await quitAndClose(app)
      await forge.close()
    }
  })

  test("GA-12: a repository whose remote is an SSH address, picked for bob, has the session's git reach the server over https with bob's token; the repository's own config is untouched and only git remote -v shows the https address", async ({
    env
  }) => {
    test.setTimeout(180_000)
    const github = await withFakeGithub(env)
    github.addUser(BOB_TOKEN, { login: 'bob', id: 42 })
    const sshRemote = `git@${new URL(github.url).hostname}:acme/app.git`
    repoOnFakeGithub(env, env.workspaces.a, sshRemote)
    seedGitAccount(env, 'bob', BOB_TOKEN, [env.workspaces.a])
    const repoConfig = path.join(env.workspaces.a, '.git', 'config')
    const before = fs.readFileSync(repoConfig, 'utf8')
    const { app, page } = await launched(env)
    try {
      await expect.poll(() => pickFiles(env).join('')).toContain('insteadOf')
      await startSessionIn(page, 'ws-a')
      const tabId = (await wsRows(page, 'ws-a').getAttribute('data-tab-id'))!
      const shell = agentShell(page, tabId, A_SHELL_STEP_FINISHES_WITHIN_MS)
      const run = async (command: string): Promise<string> =>
        (await shell(command)).replace(TERMINAL_LINE_WRAPS, '')
      expect(await run('git ls-remote origin')).toContain('refs/heads/main')
      expect(github.hits.filter((h) => h.basic).map((h) => h.basic)).toContainEqual({
        username: 'bob',
        password: BOB_TOKEN
      })
      expect(await run('git remote -v')).toContain(`${github.url}/acme/app.git`)
      expect(await run('git config --get remote.origin.url')).toContain(sshRemote)
      expect(fs.readFileSync(repoConfig, 'utf8')).toBe(before)
    } finally {
      await quitAndClose(app)
      await github.close()
    }
  })

  test('GA-14: a GitLab that turns https away with words Koloft does not know still gets offered a key for the account', async ({
    env
  }) => {
    test.setTimeout(120_000)
    withFakeGcm(env)
    const forge = await startFakeForge('gitlab')
    forge.addUser(GITLAB_ALICE_TOKEN, { login: 'alice' })
    forge.refuseHttps('HTTP access is switched off on this instance')
    repoOn(env.workspaces.a, `ssh://git@127.0.0.1:${A_CLOSED_PORT}/grp/app.git`)
    seedGcmAccount(env, 'gitlab', forge.url, 'alice', GITLAB_ALICE_TOKEN, [env.workspaces.a])
    const { app, page } = await launched(env)
    try {
      await expect.poll(() => pickFiles(env).join('')).toContain('insteadOf')
      const panel = await openGitPanel(page, 'ws-a')
      await panel.locator('.tbu-act', { hasText: 'Fetch now' }).click()
      await expect(
        panel.locator('.fx-note.warn', {
          hasText:
            'This server turned https away, so it may allow SSH only — alice has no SSH key on this Mac yet.'
        })
      ).toBeVisible({ timeout: ACCOUNT_SHOWS_WITHIN_MS })
      await expect(panel.locator('.tbu-act', { hasText: 'Make a key for alice' })).toBeVisible()
    } finally {
      await quitAndClose(app)
      await forge.close()
    }
  })

  test('GA-13: a Gitea that allows SSH only is named in the panel after a fetch; Make a key leaves a key for bob in Koloft’s folder, switches the repository to it, shows the public key with the keys page, says so and does not blame the key when the SSH server cannot be reached, and removing bob deletes the key', async ({
    env
  }) => {
    test.setTimeout(180_000)
    withFakeGcm(env)
    const forge = await startFakeForge('gitea')
    forge.addUser(GITEA_BOB_TOKEN, { login: 'bob' })
    forge.refuseHttps()
    repoOn(env.workspaces.a, `ssh://git@127.0.0.1:${A_CLOSED_PORT}/acme/app.git`)
    seedGcmAccount(env, 'gitea', forge.url, 'bob', GITEA_BOB_TOKEN, [env.workspaces.a])
    const id = `${new URL(forge.url).host}/bob`
    const key = path.join(env.userData, 'git-accounts', 'ssh', id.replace(/[^a-z0-9._@+-]/g, '_'))
    const { app, page } = await launched(env)
    try {
      await expect.poll(() => pickFiles(env).join('')).toContain('insteadOf')
      const panel = await openGitPanel(page, 'ws-a')
      await panel.locator('.tbu-act', { hasText: 'Fetch now' }).click()
      await expect(
        panel.locator('.fx-note.warn', {
          hasText: 'This server allows SSH only — bob has no SSH key on this Mac yet.'
        })
      ).toBeVisible({ timeout: ACCOUNT_SHOWS_WITHIN_MS })
      await panel.locator('.tbu-act', { hasText: 'Make a key for bob' }).click()
      await expect(page.locator('.toast-msg')).toHaveText(
        /^Koloft could not check the SSH key on this Mac \(.*Connection refused\)\.$/,
        { timeout: ACCOUNT_SHOWS_WITHIN_MS }
      )

      await expect(panel.locator('.acct-login-tail')).toContainText(
        /^ssh-ed25519 \S+ bob@koloft$/,
        {
          timeout: ACCOUNT_SHOWS_WITHIN_MS
        }
      )
      expect(fs.statSync(key).mode & 0o777).toBe(0o600)
      expect(pickFiles(env).join('')).toContain(`IdentitiesOnly=yes`)
      expect(pickFiles(env).join('')).not.toContain('insteadOf')
      await panel.locator('.tbu-act', { hasText: 'Check again' }).click()
      await expect(panel.locator('.tbu-act', { hasText: 'Check again' })).toBeEnabled({
        timeout: ACCOUNT_SHOWS_WITHIN_MS
      })
      await expect(
        panel.locator('.fx-note.warn', { hasText: 'does not know this key' })
      ).toHaveCount(0)
      await expect
        .poll(() => settingsOnDisk(env).gitPicks)
        .toEqual([expect.objectContaining({ account: id, sshKey: 'unchecked' })])
      await panel.locator('.tbu-act', { hasText: 'Open SSH keys page' }).click()
      await expect
        .poll(() => fs.readFileSync(env.externalOpens, 'utf8'))
        .toContain(`${forge.url}/user/settings/keys`)
      await page.mouse.move(1, 1)

      await openConnectorsPane(page)
      const bob = rowOn(page, 'bob', `${new URL(forge.url).host} · Gitea`)
      await bob.locator('.acct-x').click()
      await bob.getByRole('button', { name: 'Remove', exact: true }).click()
      await expect(bob).toHaveCount(0)
      expect(fs.existsSync(key)).toBe(false)
      expect(fs.existsSync(`${key}.pub`)).toBe(false)
    } finally {
      await quitAndClose(app)
      await forge.close()
    }
  })

  test('GA-15: an account on this Mac whose token the Keychain will not delete stays in the list and says so, offering only Try again, which removes it once the Keychain lets go', async ({
    env
  }) => {
    const github = await withFakeGithub(env)
    github.addUser(BOB_TOKEN, { login: 'bob', id: 42 })
    seedGitAccount(env, 'bob', BOB_TOKEN)
    const { app, page } = await launched(env)
    try {
      await openConnectorsPane(page)
      const row = gitAccountRow(page, 'bob')
      await row.locator('.acct-x').click()
      fs.chmodSync(env.keychainFile, 0o400)
      try {
        await row.getByRole('button', { name: 'Remove', exact: true }).click()
        await expect(row.locator('.acct-confirm .acct-login-state.bad')).toContainText(
          'could not remove its Keychain token'
        )
        await expect(row.getByRole('button', { name: 'Remove from list anyway' })).toHaveCount(0)
        expect(keychainEntry(env, 'bob')).toBe(BOB_TOKEN)
      } finally {
        fs.chmodSync(env.keychainFile, 0o600)
      }
      await row.getByRole('button', { name: 'Try again', exact: true }).click()
      await expect(row).toHaveCount(0)
      expect(keychainEntry(env, 'bob')).toBeUndefined()
    } finally {
      await quitAndClose(app)
      await github.close()
    }
  })

  test('GA-16: an account signed in through the login tool, whose sign-in the login tool cannot erase, stays in the list and says so, offering only Try again, which removes it once the login tool can erase', async ({
    env
  }) => {
    withFakeGcm(env)
    const forge = await startFakeForge('gitea')
    const namespace = seedGcmAccount(env, 'gitea', forge.url, 'bob', GITEA_BOB_TOKEN, [])
    const { app, page } = await launched(env)
    try {
      await openConnectorsPane(page)
      const row = rowOn(page, 'bob', `${new URL(forge.url).host} · Gitea`)
      await row.locator('.acct-x').click()
      fs.chmodSync(gcmFolder(env, namespace), 0o500)
      try {
        await row.getByRole('button', { name: 'Remove', exact: true }).click()
        await expect(row.locator('.acct-confirm .acct-login-state.bad')).toContainText(
          'could not remove'
        )
        await expect(row.getByRole('button', { name: 'Remove from list anyway' })).toHaveCount(0)
        expect(gcmCalls(env).some((c) => c.op === 'erase' && c.namespace === namespace)).toBe(true)
        expect(gcmKeepsSignIn(env, namespace)).toBe(true)
      } finally {
        fs.chmodSync(gcmFolder(env, namespace), 0o700)
      }
      await row.getByRole('button', { name: 'Try again', exact: true }).click()
      await expect(row).toHaveCount(0)
      expect(gcmKeepsSignIn(env, namespace)).toBe(false)
    } finally {
      await quitAndClose(app)
      await forge.close()
    }
  })

  test('GA-17: with the GitHub switch off, an account GitHub no longer accepts gets one High card in the Inbox, still one after a restart; its link opens the account in Settings ▸ Connectors, where signing in again as someone else is refused and changes nothing, and signing in as the right one takes the card away', async ({
    env
  }) => {
    test.setTimeout(120_000)
    const github = await withFakeGithub(env)
    seedGitAccount(env, 'bob', 'gho_revoked')
    seedSettings(env, { hintsOff: true, pluginsOn: { github: false } })
    let { app, page } = await launched(env)
    try {
      await openInbox(page)
      await expect(expiredCard(page, 'bob')).toHaveCount(1, { timeout: ACCOUNT_SHOWS_WITHIN_MS })
      await quitAndClose(app)
      ;({ app, page } = await launched(env))
      await openInbox(page)
      const card = expiredCard(page, 'bob')
      await expect(card).toHaveCount(1)
      await expect(card).toContainText('Git accounts')
      await expect(card.locator('.ibx-lvp')).toHaveText('High')

      await card.locator('.ibx-link', { hasText: 'Open Connectors' }).click()
      await expect(page.locator('.set-ni.on')).toHaveText('Connectors')
      const bob = gitAccountRow(page, 'bob')
      await expect(bob.locator('.acct-status')).toHaveText('NEEDS SIGN-IN AGAIN')

      github.addUser('gho_fake_bob', { login: 'mallory' })
      await bob.locator('.acct-relogin', { hasText: 'Sign in again' }).click()
      await expect(page.getByText('ABCD-1234')).toBeVisible({ timeout: ACCOUNT_SHOWS_WITHIN_MS })
      fs.writeFileSync(path.join(env.home, 'approve-gh-login'), '')
      await expect(page.locator('.acct-login-tail')).toHaveText(
        signedInAsAnother('mallory', 'bob'),
        { timeout: ACCOUNT_SHOWS_WITHIN_MS }
      )
      await expect(gitAccountRow(page, 'mallory')).toHaveCount(0)
      await expect(bob.locator('.acct-status')).toHaveText('NEEDS SIGN-IN AGAIN')
      expect(keychainEntry(env, 'mallory')).toBeUndefined()
      expect(keychainEntry(env, 'bob')).toBe('gho_revoked')

      github.addUser('gho_fake_bob', { login: 'bob' })
      await page.getByRole('button', { name: 'Try again', exact: true }).click()
      await expect(bob).toContainText('Signed in', { timeout: ACCOUNT_SHOWS_WITHIN_MS })
      expect(keychainEntry(env, 'bob')).toBe('gho_fake_bob')
      await closeSettings(page)
      await expect(page.locator('.inbox-page')).toBeVisible()
      await expect(card).toHaveCount(0)
    } finally {
      await quitAndClose(app)
      await github.close()
    }
  })
})
