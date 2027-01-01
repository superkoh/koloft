import { execFileSync, spawn, type ChildProcess } from 'child_process'
import fs from 'fs'
import path from 'path'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { GIT_ACCOUNT_KEYCHAIN_SERVICE, seedSettings, type E2EEnv } from './helpers/env'
import { closeSettings, openConnectorsPane } from './helpers/extensions'
import { startFakeForge, type FakeForge } from './helpers/fakeForge'
import { startFakeGithub } from './helpers/fakeGithub'
import {
  addWorkspace,
  agentShell,
  fetchNowInGitPanel,
  gitInit,
  openGitPanel,
  openMenu,
  settingsOnDisk,
  startSessionIn,
  waitBooted,
  wsRows
} from './helpers/p1'
import {
  dockerAvailable,
  freezeMachine,
  installLabSsh,
  installOnTarget,
  remoteKeyFor,
  runOnTarget,
  runOnTargetAsRoot,
  runOnTargetWhileServing,
  startSshLab,
  stopSshLab,
  thawMachine,
  type LabAlias,
  type SshLab
} from './helpers/docker'
import {
  ASK_APPEARS_MS,
  DELETE_DOOMED,
  TOLD_NOT_TO_RETRY_OR_GO_AROUND,
  ownerDeclinesDeletingDoomed,
  writeDialogs
} from './helpers/writeAsks'
import { defaultControlDir } from '../../src/main/remote/ssh'
import { REMOTE_ENV_LINES } from '../../src/main/remote/install'

const ACCOUNT_SHOWS_WITHIN_MS = 30_000
const A_REMOTE_SHELL_STEP_FINISHES_WITHIN_MS = 60_000
const FAKE_GCM = path.join(__dirname, 'fixtures', 'fake-gcm.js')
const FAKE_LOGIN = path.join(__dirname, 'fixtures', 'fake-gh-login.js')
const LOCAL_BOB_TOKEN = 'gho_e2e_local_bob_never_leaves_the_mac'
const REMOTE_CAROL_TOKEN = 'remote_e2e_carol_token'
const REMOTE_GITEA_TOKEN = 'gitea_e2e_remote_dan_token'
const REMOTE_ERIN_TOKEN = 'glpat-remote-e2e-erin-first'
const REMOTE_ERIN_NEW_TOKEN = 'glpat-remote-e2e-erin-second'
const REMOTE_GH_TOKEN = 'gho_fake_bob'
const THE_MAC_REACHED_FROM_A_LAB_MACHINE = 'host.docker.internal'
const GIT_ACCOUNTS_ON_THE_MACHINE = '.koloft/git-accounts'

test.describe.configure({ timeout: 420_000 })
test.beforeAll(() =>
  test.skip(!dockerAvailable(), 'needs a running Docker (for example `colima start`)')
)

async function withLab(
  env: E2EEnv,
  body: (ctx: { app: ElectronApplication; page: Page; lab: SshLab }) => Promise<void>,
  opts: { oldGit?: boolean; noNode?: boolean; beforeLaunch?: (lab: SshLab) => void } = {}
): Promise<void> {
  const lab = await startSshLab(env, { oldGit: opts.oldGit, noNode: opts.noNode })
  let app: ElectronApplication | null = null
  try {
    installLabSsh(env, lab)
    opts.beforeLaunch?.(lab)
    app = await launchApp(env)
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await waitBooted(page)
    await body({ app, page, lab })
  } finally {
    if (app) await quitAndClose(app)
    stopSshLab(lab, defaultControlDir())
  }
}

async function afterARestart(
  env: E2EEnv,
  running: ElectronApplication,
  body: (page: Page) => Promise<void>
): Promise<void> {
  await quitAndClose(running)
  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await waitBooted(page)
    await body(page)
  } finally {
    await quitAndClose(app)
  }
}

function seenFromTheLab(url: string): string {
  const u = new URL(url)
  return `${u.protocol}//${THE_MAC_REACHED_FROM_A_LAB_MACHINE}:${u.port}`
}

function repoOnTheMachine(lab: SshLab, origin: string, container = lab.target): void {
  runOnTarget(
    lab,
    'kuser',
    `cd proj && git init -q && git remote add origin ${origin} && printf 'NOTES.md\\n' > .gitignore`,
    container
  )
}

function seedLocalBob(env: E2EEnv): void {
  fs.mkdirSync(env.workspaces.a, { recursive: true })
  fs.writeFileSync(path.join(env.workspaces.a, '.gitignore'), 'NOTES.md\n')
  gitInit(env.workspaces.a)
  seedSettings(env, {
    gitAutoFetch: false,
    gitAccounts: [
      {
        platform: 'github',
        url: 'https://github.com',
        login: 'bob',
        default: true,
        status: 'ok',
        addedAt: 1
      }
    ],
    gitPicks: [
      { repo: fs.realpathSync(path.join(env.workspaces.a, '.git')), account: 'github.com/bob' }
    ]
  })
  const keychain = fs.existsSync(env.keychainFile)
    ? (JSON.parse(fs.readFileSync(env.keychainFile, 'utf8')) as Record<string, unknown>)
    : {}
  keychain[GIT_ACCOUNT_KEYCHAIN_SERVICE] = { bob: LOCAL_BOB_TOKEN }
  fs.writeFileSync(env.keychainFile, JSON.stringify(keychain))
}

function machineSwitch(page: Page, name: string): Locator {
  return page.getByRole('group', { name: 'Machine' }).getByRole('button', { name, exact: true })
}

function accountRow(page: Page, login: string): Locator {
  return page.locator('.acct-row', {
    has: page.locator('.acct-name', { hasText: new RegExp(`^${login}$`) })
  })
}

async function onMachineInSettings(page: Page, alias: LabAlias): Promise<void> {
  await openConnectorsPane(page)
  await machineSwitch(page, alias).click()
  await expect(machineSwitch(page, alias)).toHaveAttribute('aria-pressed', 'true')
}

function erinsCard(page: Page): Locator {
  return page.locator('.inbox-page .ibx-item', {
    has: page.getByText('GitLab account expired: erin on kt-nonode', { exact: true })
  })
}

async function openInbox(page: Page): Promise<void> {
  await page.locator('.ibx-entry').click()
  await expect(page.locator('.inbox-page')).toBeVisible()
}

async function removeWorkspaceWithNoSession(page: Page, wsName: string): Promise<void> {
  const head = page.locator('.ws-head', { hasText: wsName })
  const menu = await openMenu(page, head)
  await menu.locator('.mi.danger', { hasText: 'Remove workspace' }).click()
  await expect(head).toHaveCount(0)
}

async function addOtherAccount(
  page: Page,
  url: string,
  login: string,
  token: string
): Promise<void> {
  await page.getByRole('button', { name: 'Add account', exact: true }).click()
  await page.getByRole('button', { name: 'Other server' }).click()
  await page.getByPlaceholder('Server URL (e.g. https://git.example.com)').fill(url)
  await page.getByRole('button', { name: 'Next', exact: true }).click()
  await page.getByPlaceholder('Your username on that server').fill(login)
  await page.getByPlaceholder('Paste a token').fill(token)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
}

async function pickInPanel(page: Page, alias: LabAlias, login: string): Promise<void> {
  const panel = await openGitPanel(page, alias)
  await panel.locator('.tbu-act', { hasText: /Pick account|change/ }).click()
  await expect(panel.locator('.tbu-pop-head', { hasText: `on ${alias}` })).toBeVisible()
  await panel.locator('.tbu-act', { hasText: new RegExp(`^${login}`) }).click()
  await expect(panel.locator('.tbu-act', { hasText: `${login} · ` })).toBeVisible({
    timeout: ACCOUNT_SHOWS_WITHIN_MS
  })
  await page.mouse.move(1, 1)
}

async function sessionShell(
  page: Page,
  alias: LabAlias
): Promise<(command: string) => Promise<string>> {
  await startSessionIn(page, alias, { remote: true })
  const tabId = (await wsRows(page, alias).first().getAttribute('data-tab-id'))!
  return agentShell(page, tabId, A_REMOTE_SHELL_STEP_FINISHES_WITHIN_MS)
}

function filesHolding(root: string, text: string): string[] {
  const out: string[] = []
  for (const rel of fs.readdirSync(root, { recursive: true }) as string[]) {
    const full = path.join(root, rel)
    if (rel.startsWith('ssh-lab') || !fs.statSync(full).isFile()) continue
    if (fs.readFileSync(full).includes(text)) out.push(rel)
  }
  return out
}

function machineFiles(lab: SshLab, container = lab.target): string {
  return runOnTarget(
    lab,
    'kuser',
    `cd ${GIT_ACCOUNTS_ON_THE_MACHINE} && for f in $(find . -type f | sort); do printf '== %s\\n' "$f"; cat "$f"; done`,
    container
  )
}

function machineRefusesNewTokens(lab: SshLab, container: string): void {
  runOnTarget(
    lab,
    'kuser',
    `cd ${GIT_ACCOUNTS_ON_THE_MACHINE} && mv secrets secrets-aside && : > secrets`,
    container
  )
}

function machineTakesNewTokensAgain(lab: SshLab, container: string): void {
  runOnTarget(
    lab,
    'kuser',
    `cd ${GIT_ACCOUNTS_ON_THE_MACHINE} && rm secrets && mv secrets-aside secrets`,
    container
  )
}

const SSH_SIDE_OF_GITLAB = `#!/bin/sh
[ -n "$SSH_ORIGINAL_COMMAND" ] || { echo "Welcome to GitLab, @$1!"; exit 0; }
repo="\${SSH_ORIGINAL_COMMAND#*\\'}"
exec "\${SSH_ORIGINAL_COMMAND%% *}" "$HOME\${repo%\\'}"
`

// PLATFORM§48
function gitlabAnswersOverSshOnTheMachineItself(env: E2EEnv, lab: SshLab): void {
  const program = path.join(env.home, 'ssh-side-of-gitlab')
  fs.writeFileSync(program, SSH_SIDE_OF_GITLAB)
  installOnTarget(lab, program, '/usr/local/bin/ssh-side-of-gitlab')
  repoOnTheMachine(lab, 'ssh://git@127.0.0.1/acme/app.git')
  runOnTarget(
    lab,
    'kuser',
    [
      'cd proj',
      'git symbolic-ref HEAD refs/heads/main',
      'git add -A',
      'git -c user.name=t -c user.email=t@t commit -qm first',
      'git update-ref refs/remotes/origin/main HEAD',
      'git clone -q --bare . /tmp/app.git',
      `printf '127.0.0.1 %s\\n' "$(cat /etc/ssh/ssh_host_ed25519_key.pub)" >> ~/.ssh/known_hosts`
    ].join(' && ')
  )
  runOnTargetAsRoot(
    lab,
    [
      'useradd -m -s /bin/sh git',
      "usermod -p '*' git",
      'mkdir -p /home/git/acme /home/git/.ssh',
      'mv /tmp/app.git /home/git/acme/app.git',
      'chown -R git:git /home/git',
      'chmod 700 /home/git/.ssh'
    ].join(' && ')
  )
}

function gitlabTakesTheKeyFor(lab: SshLab, login: string, publicKey: string): void {
  runOnTarget(
    lab,
    'git',
    `printf '%s\\n' 'command="/usr/local/bin/ssh-side-of-gitlab ${login}",restrict ${publicKey}' > .ssh/authorized_keys && chmod 600 .ssh/authorized_keys`
  )
}

function gitlabGetsACommit(lab: SshLab): void {
  runOnTarget(
    lab,
    'git',
    "cd acme/app.git && git update-ref refs/heads/main $(git -c user.name=t -c user.email=t@t commit-tree -p main -m second 'main^{tree}')"
  )
}

function forwardOnTheMachine(lab: SshLab, port: string): ChildProcess {
  return spawn(
    'docker',
    [
      'exec',
      lab.target,
      'node',
      '-e',
      `require('net').createServer((c)=>{const u=require('net').connect(${port},'${THE_MAC_REACHED_FROM_A_LAB_MACHINE}');c.pipe(u);u.pipe(c);u.on('error',()=>c.destroy());c.on('error',()=>u.destroy())}).listen(${port},'127.0.0.1')`
    ],
    { stdio: 'ignore' }
  )
}

function curlOnTheMachineReachesTheMacAt(lab: SshLab, container: string, url: string): void {
  const { host, port } = new URL(url)
  runOnTarget(
    lab,
    'kuser',
    `printf '%s\\n' 'connect-to = "${host}:${THE_MAC_REACHED_FROM_A_LAB_MACHINE}:${port}"' > .curlrc`,
    container
  )
}

function basicLogins(forge: FakeForge): { username: string; password: string }[] {
  return forge.hits.flatMap((h) => (h.basic ? [h.basic] : []))
}

async function signInToGithubOnTheMachine(page: Page, env: E2EEnv, alias: LabAlias): Promise<void> {
  await onMachineInSettings(page, alias)
  await page.getByRole('button', { name: 'Add account', exact: true }).click()
  await page.getByRole('button', { name: 'Next', exact: true }).click()
  await expect(page.getByText('ABCD-1234')).toBeVisible({ timeout: ACCOUNT_SHOWS_WITHIN_MS })
  fs.writeFileSync(path.join(env.home, 'approve-gh-login'), '')
  await expect(accountRow(page, 'bob')).toBeVisible({ timeout: ACCOUNT_SHOWS_WITHIN_MS })
  expect(filesHolding(env.home, REMOTE_GH_TOKEN)).toEqual([])
  await page.keyboard.press('Escape')
}

async function withGithubOnTheMachine(
  env: E2EEnv,
  ghAt: { dir: string; onPathOnlyIn?: string },
  body?: (ctx: { page: Page; lab: SshLab }) => Promise<void>
): Promise<void> {
  const github = await startFakeGithub()
  github.addUser(REMOTE_GH_TOKEN, { login: 'bob', id: 42, name: 'Bob Example' })
  env.launchEnv.KOLOFT_GITHUB_URL = github.url
  env.launchEnv.KOLOFT_GITHUB_API_URL = github.url
  env.launchEnv.KOLOFT_TEST_GH_LOGIN = FAKE_LOGIN
  env.launchEnv.KOLOFT_FAKE_GH_LOGIN_HOME = env.home
  seedSettings(env, { gitAutoFetch: false })
  try {
    await withLab(env, async ({ page, lab }) => {
      const fakeGh = path.join(env.home, 'remote-gh')
      fs.writeFileSync(
        fakeGh,
        '#!/bin/sh\nprintf \'%s %s %s\\n\' "$GH_HOST" "$GH_TOKEN" "$*" >> /tmp/gh-calls.txt\n' +
          'case "$1 $2" in "api graphql") echo \'{"data":{"repository":{"issues":{"totalCount":12},"pullRequests":{"totalCount":3}}}}\' ;; *) echo \'[]\' ;; esac\n'
      )
      if (ghAt.onPathOnlyIn)
        runOnTarget(
          lab,
          'kuser',
          `mkdir -p ${ghAt.dir} && printf '%s\\n' 'export PATH="${ghAt.dir}:$PATH"' >> ${ghAt.onPathOnlyIn}`
        )
      installOnTarget(lab, fakeGh, `${ghAt.dir}/gh`)
      repoOnTheMachine(lab, 'https://github.com/acme/widget.git')
      expect((await addWorkspace(page, remoteKeyFor('kt-key', 'kuser'))).code).toBe('added')

      await signInToGithubOnTheMachine(page, env, 'kt-key')

      await pickInPanel(page, 'kt-key', 'bob')
      await expect
        .poll(() => runOnTarget(lab, 'kuser', 'cat /tmp/gh-calls.txt 2>/dev/null || true'))
        .toContain(`github.com ${REMOTE_GH_TOKEN} api graphql`)
      const panel = await openGitPanel(page, 'kt-key')
      await expect(panel.locator('.tbu-act', { hasText: '12 open issues' })).toBeVisible()
      await expect(panel.locator('.tbu-pop-head', { hasText: 'GitHub' })).toContainText('as bob')
      await page.mouse.move(1, 1)
      await body?.({ page, lab })
    })
  } finally {
    await github.close()
  }
}

test.describe('Git accounts on a remote machine (Docker SSH lab)', () => {
  test("RGA-01: Settings switches to the machine and adds a token account there; it is kept only on the machine (0700/0600) and the Mac keeps no copy; picking it in the remote workspace's panel makes a session's git send it; a Mac account picked for a Mac repository never reaches the machine; removing it while the machine does not answer keeps it listed (Esc, a click outside and the machine switch leave the wait alone) and says Koloft could not reach the machine, and Try again once the machine is back deletes the token there", async ({
    env
  }) => {
    const forge = await startFakeForge('gitea')
    forge.addUser(REMOTE_CAROL_TOKEN, { login: 'carol' })
    const url = seenFromTheLab(forge.url)
    seedLocalBob(env)
    try {
      await withLab(env, async ({ page, lab }) => {
        repoOnTheMachine(lab, `${url}/acme/app.git`)
        expect((await addWorkspace(page, remoteKeyFor('kt-key', 'kuser'))).code).toBe('added')

        await onMachineInSettings(page, 'kt-key')
        await expect(page.getByText('No git accounts yet.')).toBeVisible()
        await addOtherAccount(page, url, 'carol', REMOTE_CAROL_TOKEN)
        await expect(accountRow(page, 'carol')).toBeVisible({ timeout: ACCOUNT_SHOWS_WITHIN_MS })
        await expect(accountRow(page, 'bob')).toHaveCount(0)
        await machineSwitch(page, 'This Mac').click()
        await expect(accountRow(page, 'bob')).toBeVisible()
        await expect(accountRow(page, 'carol')).toHaveCount(0)
        await page.keyboard.press('Escape')

        expect(filesHolding(env.home, REMOTE_CAROL_TOKEN)).toEqual([])
        expect(
          runOnTarget(
            lab,
            'kuser',
            `stat -c '%a %U' ${GIT_ACCOUNTS_ON_THE_MACHINE} ${GIT_ACCOUNTS_ON_THE_MACHINE}/secrets/*`
          )
        ).toBe('700 kuser\n600 kuser\n')

        await pickInPanel(page, 'kt-key', 'carol')
        const run = await sessionShell(page, 'kt-key')
        await run('cd ~/proj && git ls-remote origin')
        await expect
          .poll(() => basicLogins(forge))
          .toContainEqual({ username: 'carol', password: REMOTE_CAROL_TOKEN })

        const onMachine = machineFiles(lab)
        expect(onMachine).toContain(REMOTE_CAROL_TOKEN)
        expect(onMachine).not.toContain(LOCAL_BOB_TOKEN)
        expect(onMachine).not.toContain('github.com/bob')

        await onMachineInSettings(page, 'kt-key')
        const carol = accountRow(page, 'carol')
        freezeMachine(lab)
        try {
          await carol.locator('.acct-x').click()
          await carol.getByRole('button', { name: 'Remove', exact: true }).click()
          await expect(carol.locator('.acct-confirm')).toContainText('Removing carol from kt-key')
          await expect(machineSwitch(page, 'This Mac')).toBeDisabled()
          await page.keyboard.press('Escape')
          await page.locator('.set-grp', { hasText: /^Git accounts$/ }).click()
          await expect(carol.locator('.acct-confirm')).toContainText(
            'Koloft could not reach kt-key',
            { timeout: A_REMOTE_SHELL_STEP_FINISHES_WITHIN_MS }
          )
          await expect(carol.locator('.acct-confirm')).toContainText('carol is still there')
        } finally {
          thawMachine(lab)
        }
        expect(machineFiles(lab)).toContain(REMOTE_CAROL_TOKEN)
        await carol.getByRole('button', { name: 'Try again', exact: true }).click()
        await expect(carol).toHaveCount(0, { timeout: A_REMOTE_SHELL_STEP_FINISHES_WITHIN_MS })
        await expect.poll(() => machineFiles(lab)).not.toContain(REMOTE_CAROL_TOKEN)
      })
    } finally {
      await forge.close()
    }
  })

  test('RGA-02: signing in again to an account on the machine and finishing as someone else is refused and leaves nothing on either side; adding that someone else works: a Gitea browser sign-in for the machine runs on the Mac into a private folder that is moved whole to the machine and then deleted; the machine’s own sign-in tool answers git there', async ({
    env
  }) => {
    const forge = await startFakeForge('gitea')
    forge.addUser(REMOTE_GITEA_TOKEN, { login: 'dan' })
    env.launchEnv.KOLOFT_TEST_GCM = FAKE_GCM
    env.launchEnv.KOLOFT_FAKE_GCM_HOME = env.home
    seedSettings(env, {
      gitAutoFetch: false,
      gitMachines: {
        'kt-key': {
          accounts: [
            {
              platform: 'gitea',
              url: forge.url,
              login: 'erin',
              gcmNamespace: 'koloft-dev-git-e2e-erin',
              default: true,
              status: 'expired',
              addedAt: 1
            }
          ],
          picks: [],
          dismissed: []
        }
      }
    })
    const approveAsDan = (): void =>
      fs.writeFileSync(
        path.join(env.home, 'approve-gcm-login'),
        JSON.stringify({ username: 'OAUTH_USER', password: REMOTE_GITEA_TOKEN })
      )
    const port = new URL(forge.url).port
    let forward: ChildProcess | null = null
    try {
      await withLab(env, async ({ page, lab }) => {
        forward = forwardOnTheMachine(lab, port)
        runOnTarget(lab, 'kuser', 'mkdir -p .koloft/gcm')
        execFileSync('docker', [
          'cp',
          FAKE_GCM,
          `${lab.target}:/home/kuser/.koloft/gcm/git-credential-manager`
        ])
        execFileSync('docker', [
          'exec',
          lab.target,
          'chown',
          '-R',
          'kuser:kuser',
          '/home/kuser/.koloft'
        ])
        execFileSync('docker', [
          'exec',
          lab.target,
          'chmod',
          '755',
          '/home/kuser/.koloft/gcm/git-credential-manager'
        ])
        repoOnTheMachine(lab, `${forge.url}/acme/app.git`)
        expect((await addWorkspace(page, remoteKeyFor('kt-key', 'kuser'))).code).toBe('added')

        await onMachineInSettings(page, 'kt-key')
        const signInFolders = path.join(env.userData, 'git-accounts', 'machine-sign-in')
        const erin = accountRow(page, 'erin')
        await erin.locator('.acct-relogin', { hasText: 'Sign in again' }).click()
        await expect(page.getByText('Finish signing in in your browser.')).toBeVisible({
          timeout: ACCOUNT_SHOWS_WITHIN_MS
        })
        approveAsDan()
        await expect(page.locator('.acct-login-tail')).toHaveText(
          'You signed in as dan. This account is erin. Nothing was changed.',
          { timeout: ACCOUNT_SHOWS_WITHIN_MS }
        )
        await expect(accountRow(page, 'dan')).toHaveCount(0)
        await expect(erin.locator('.acct-status')).toHaveText('NEEDS SIGN-IN AGAIN')
        await expect.poll(() => fs.readdirSync(signInFolders)).toEqual([])
        expect(filesHolding(env.home, REMOTE_GITEA_TOKEN)).toEqual([])
        expect(
          runOnTarget(lab, 'kuser', `grep -rl ${REMOTE_GITEA_TOKEN} .koloft 2>/dev/null || true`)
        ).toBe('')
        await page.getByRole('button', { name: 'Cancel', exact: true }).click()

        await page.getByRole('button', { name: 'Add account', exact: true }).click()
        await page.getByRole('button', { name: 'Gitea / Forgejo / Codeberg' }).click()
        await page.getByPlaceholder('Server URL (e.g. https://codeberg.org)').fill(forge.url)
        await page.getByRole('button', { name: 'Next', exact: true }).click()
        await expect(page.getByText('Finish signing in in your browser.')).toBeVisible({
          timeout: ACCOUNT_SHOWS_WITHIN_MS
        })
        expect(fs.readdirSync(signInFolders)).toHaveLength(1)
        expect(
          fs.statSync(path.join(signInFolders, fs.readdirSync(signInFolders)[0])).mode & 0o777
        ).toBe(0o700)
        approveAsDan()
        await expect(accountRow(page, 'dan')).toBeVisible({ timeout: ACCOUNT_SHOWS_WITHIN_MS })
        expect(fs.readdirSync(signInFolders)).toEqual([])
        expect(filesHolding(env.home, REMOTE_GITEA_TOKEN)).toEqual([])
        await page.keyboard.press('Escape')

        await pickInPanel(page, 'kt-key', 'dan')
        const run = await sessionShell(page, 'kt-key')
        await run('cd ~/proj && git ls-remote origin')
        await expect
          .poll(() => basicLogins(forge))
          .toContainEqual({ username: 'dan', password: REMOTE_GITEA_TOKEN })
      })
    } finally {
      ;(forward as ChildProcess | null)?.kill()
      await forge.close()
    }
  })

  test("RGA-03: a GitHub sign-in for the machine goes through the Mac's sandboxed gh and lands only on the machine; the remote workspace's GitHub counts and its session's gh run on the machine with that token, and gh's own sign-in commands are refused there; gh repo delete typed plainly or as koloft gh waits for the owner, naming that account, and runs there only after a yes", async ({
    env
  }) => {
    await withGithubOnTheMachine(env, { dir: '/usr/local/bin' }, async ({ page, lab }) => {
      const run = await sessionShell(page, 'kt-key')
      expect(await run('cd ~/proj && gh auth status')).toContain('sh exit=1')
      await run('cd ~/proj && gh issue list')
      const calls = runOnTarget(lab, 'kuser', 'cat /tmp/gh-calls.txt')
      expect(calls).toContain(`github.com ${REMOTE_GH_TOKEN} issue list`)
      expect(calls).not.toContain('auth status')

      const ranOnTheMachine = `github.com ${REMOTE_GH_TOKEN} repo delete acme/doomed --yes\n`
      const deletesOnTheMachine = (): number =>
        runOnTarget(lab, 'kuser', 'cat /tmp/gh-calls.txt').split(ranOnTheMachine).length - 1
      const dialog = writeDialogs(page, 'GitHub')
      for (const [already, typed] of [DELETE_DOOMED, `koloft ${DELETE_DOOMED}`].entries()) {
        const declined = run(`cd ~/proj && ${typed}`)
        await expect(dialog).toContainText('using account bob', { timeout: ASK_APPEARS_MS })
        await ownerDeclinesDeletingDoomed(page, ASK_APPEARS_MS)
        expect((await declined).replace(/\n/g, '')).toMatch(TOLD_NOT_TO_RETRY_OR_GO_AROUND)
        expect(deletesOnTheMachine()).toBe(already)
        const allowed = run(`cd ~/proj && ${typed}`)
        await expect(dialog).toBeVisible({ timeout: ASK_APPEARS_MS })
        await dialog.getByRole('button', { name: 'Allow', exact: true }).click()
        await allowed
        expect(deletesOnTheMachine()).toBe(already + 1)
      }
    })
  })

  test("RGA-05: a gh only the user's own interactive login shell finds (a Linuxbrew folder, put on PATH at the end of ~/.bashrc) still gives the remote workspace its GitHub counts", async ({
    env
  }) => {
    await withGithubOnTheMachine(env, {
      dir: '/home/kuser/.linuxbrew/bin',
      onPathOnlyIn: '.bashrc'
    })
  })

  test('RGA-04: a machine with git 2.30 takes an account and its git sends it; a machine whose git is older than 2.13 is told so plainly and keeps no account', async ({
    env
  }) => {
    const forge = await startFakeForge('gitea')
    forge.addUser(REMOTE_CAROL_TOKEN, { login: 'carol' })
    const url = seenFromTheLab(forge.url)
    seedSettings(env, { gitAutoFetch: false })
    try {
      await withLab(
        env,
        async ({ page, lab }) => {
          expect(runOnTarget(lab, 'kuser', 'git --version', lab.oldGit)).toContain('2.30.')
          repoOnTheMachine(lab, `${url}/acme/app.git`, lab.oldGit)
          expect((await addWorkspace(page, remoteKeyFor('kt-oldgit', 'kuser'))).code).toBe('added')
          await onMachineInSettings(page, 'kt-oldgit')
          await addOtherAccount(page, url, 'carol', REMOTE_CAROL_TOKEN)
          await expect(accountRow(page, 'carol')).toBeVisible({ timeout: ACCOUNT_SHOWS_WITHIN_MS })
          await page.keyboard.press('Escape')
          await pickInPanel(page, 'kt-oldgit', 'carol')
          await runOnTargetWhileServing(
            lab,
            'kuser',
            `${REMOTE_ENV_LINES}\ncd proj && git ls-remote origin`,
            lab.oldGit
          )
          expect(basicLogins(forge)).toContainEqual({
            username: 'carol',
            password: REMOTE_CAROL_TOKEN
          })

          expect((await addWorkspace(page, remoteKeyFor('kt-few', 'muser'))).code).toBe('added')
          await onMachineInSettings(page, 'kt-few')
          await addOtherAccount(page, url, 'carol', REMOTE_CAROL_TOKEN)
          await expect(page.locator('.acct-add-err')).toHaveText(
            'git on kt-few is 2.12.0; git accounts need git 2.13 or newer there. Update git on kt-few, then add the account again.'
          )
          await expect(accountRow(page, 'carol')).toHaveCount(0)
        },
        {
          oldGit: true,
          beforeLaunch: (lab) =>
            runOnTarget(
              lab,
              'muser',
              'mkdir -p .local/bin && printf \'#!/bin/sh\\n[ "$1" = --version ] && { echo "git version 2.12.0"; exit 0; }\\nexec /usr/bin/git "$@"\\n\' > .local/bin/git && chmod 755 .local/bin/git'
            )
        }
      )
    } finally {
      await forge.close()
    }
  })

  test('RGA-06: an account on the machine whose token the server no longer takes is marked to sign in again the next time Settings opens and gets one High card in the Inbox that names the machine, still one after a restart, whose link opens Settings on that machine; removing its last workspace takes the card away and adding it again brings one back; a Sign in again that fails on the machine says so and changes nothing; Sign in again with a new token puts the account back to normal and takes the card away; neither token is kept on the Mac', async ({
    env
  }) => {
    const forge = await startFakeForge('gitlab')
    forge.addUser(REMOTE_ERIN_TOKEN, { login: 'erin' })
    seedSettings(env, { gitAutoFetch: false, hintsOff: true })
    const savesTheToken = async (page: Page, token: string): Promise<void> => {
      await page.getByPlaceholder('Paste a token (glpat-…)').fill(token)
      await page.getByRole('button', { name: 'Save', exact: true }).click()
    }
    try {
      await withLab(
        env,
        async ({ app, page: firstPage, lab }) => {
          const addTheWorkspace = async (page: Page): Promise<void> => {
            const added = await addWorkspace(page, remoteKeyFor('kt-nonode', 'kuser'))
            expect(added.code).toBe('added')
          }
          await addTheWorkspace(firstPage)
          await onMachineInSettings(firstPage, 'kt-nonode')
          await firstPage.getByRole('button', { name: 'Add account', exact: true }).click()
          await firstPage.getByRole('button', { name: 'GitLab', exact: true }).click()
          await firstPage
            .getByPlaceholder('Server URL — leave empty for gitlab.com')
            .fill(forge.url)
          await firstPage.getByRole('button', { name: 'Next', exact: true }).click()
          await savesTheToken(firstPage, REMOTE_ERIN_TOKEN)
          const added = accountRow(firstPage, 'erin')
          await expect(added).toBeVisible({ timeout: ACCOUNT_SHOWS_WITHIN_MS })
          await expect(added.locator('.acct-status')).toHaveCount(0)
          await closeSettings(firstPage)

          forge.removeToken(REMOTE_ERIN_TOKEN)
          await onMachineInSettings(firstPage, 'kt-nonode')
          await expect(added.locator('.acct-status')).toHaveText('NEEDS SIGN-IN AGAIN', {
            timeout: A_REMOTE_SHELL_STEP_FINISHES_WITHIN_MS
          })
          await closeSettings(firstPage)
          await openInbox(firstPage)
          await expect(erinsCard(firstPage)).toHaveCount(1)

          await afterARestart(env, app, async (page) => {
            const card = erinsCard(page)
            await openInbox(page)
            await expect(card).toHaveCount(1)
            await expect(card).toContainText('Git accounts')
            await expect(card.locator('.ibx-lvp')).toHaveText('High')

            await removeWorkspaceWithNoSession(page, 'kt-nonode')
            await expect(card).toHaveCount(0)
            await addTheWorkspace(page)
            await expect(card).toHaveCount(1)

            const cardId = (await card.getAttribute('data-cid')) ?? ''
            expect(cardId).not.toBe('')
            await card.locator('.ibx-link', { hasText: 'Open Connectors' }).click()
            await expect(machineSwitch(page, 'kt-nonode')).toHaveAttribute('aria-pressed', 'true')
            const erin = accountRow(page, 'erin')
            await expect(erin.locator('.acct-status')).toHaveText('NEEDS SIGN-IN AGAIN')

            forge.addUser(REMOTE_ERIN_NEW_TOKEN, { login: 'erin' })
            machineRefusesNewTokens(lab, lab.noNode)
            await erin.getByRole('button', { name: 'Sign in again' }).click()
            await savesTheToken(page, REMOTE_ERIN_NEW_TOKEN)
            await expect(page.locator('.acct-add-err')).toHaveText(
              'Koloft could not set the account up on kt-nonode.',
              { timeout: ACCOUNT_SHOWS_WITHIN_MS }
            )
            await expect(erin).toHaveCount(1)
            await expect(erin.locator('.acct-status')).toHaveText('NEEDS SIGN-IN AGAIN')
            await expect(card).toHaveCount(1)
            await expect(card).toHaveAttribute('data-cid', cardId)
            machineTakesNewTokensAgain(lab, lab.noNode)

            await erin.getByRole('button', { name: 'Sign in again' }).click()
            await savesTheToken(page, REMOTE_ERIN_NEW_TOKEN)
            await expect(erin.locator('.acct-status')).toHaveCount(0, {
              timeout: ACCOUNT_SHOWS_WITHIN_MS
            })
            await expect(erin).toHaveCount(1)
            await closeSettings(page)
            await expect(page.locator('.inbox-page')).toBeVisible()
            await expect(card).toHaveCount(0)
          })
          expect(machineFiles(lab, lab.noNode)).toContain(REMOTE_ERIN_NEW_TOKEN)
          for (const token of [REMOTE_ERIN_TOKEN, REMOTE_ERIN_NEW_TOKEN])
            expect(filesHolding(env.home, token)).toEqual([])
        },
        {
          noNode: true,
          beforeLaunch: (lab) => curlOnTheMachineReachesTheMacAt(lab, lab.noNode, forge.url)
        }
      )
    } finally {
      await forge.close()
    }
  })

  test("RGA-07: a GitHub account picked in a remote workspace whose organization blocks the app its token came from is shown with a warning naming that organization, and picked again while the organization wants its single sign-on, with a warning about that; the machine asks GitHub and the token is in no file of the Mac's home", async ({
    env
  }) => {
    const github = await startFakeGithub()
    github.addUser(REMOTE_GH_TOKEN, { login: 'bob', id: 42, name: 'Bob Example' })
    env.launchEnv.KOLOFT_GITHUB_API_URL = github.url
    env.launchEnv.KOLOFT_TEST_GH_LOGIN = FAKE_LOGIN
    env.launchEnv.KOLOFT_FAKE_GH_LOGIN_HOME = env.home
    seedSettings(env, { gitAutoFetch: false })
    try {
      await withLab(
        env,
        async ({ page, lab }) => {
          repoOnTheMachine(lab, 'https://github.com/acme/widget.git', lab.noNode)
          expect((await addWorkspace(page, remoteKeyFor('kt-nonode', 'kuser'))).code).toBe('added')
          await signInToGithubOnTheMachine(page, env, 'kt-nonode')

          const pickedBobIsWarnedAbout = async (text: string): Promise<void> => {
            await pickInPanel(page, 'kt-nonode', 'bob')
            const panel = await openGitPanel(page, 'kt-nonode')
            await expect(panel.locator('.fx-note.warn', { hasText: text })).toBeVisible({
              timeout: ACCOUNT_SHOWS_WITHIN_MS
            })
            await page.mouse.move(1, 1)
          }
          github.setAccess(REMOTE_GH_TOKEN, 'acme/widget', 'org-blocked')
          await pickedBobIsWarnedAbout('acme only lets apps it has approved')
          github.setAccess(REMOTE_GH_TOKEN, 'acme/widget', 'org-wants-sso')
          await pickedBobIsWarnedAbout('acme asks for its single sign-on')

          expect(machineFiles(lab, lab.noNode)).toContain(REMOTE_GH_TOKEN)
          expect(filesHolding(env.home, REMOTE_GH_TOKEN)).toEqual([])
        },
        {
          noNode: true,
          beforeLaunch: (lab) => curlOnTheMachineReachesTheMacAt(lab, lab.noNode, github.url)
        }
      )
    } finally {
      await github.close()
    }
  })

  test('RGA-08: a remote workspace whose GitLab allows SSH only says after Fetch now that bob has no SSH key on that machine and offers one; Make a key leaves it on the machine, for its owner only, and shows its public half; once GitLab greets that key as bob, Check again puts the account back, a session can push and Fetch now sees the newer commit; removing bob deletes the key there', async ({
    env
  }) => {
    const forge = await startFakeForge('gitlab')
    forge.refuseHttps()
    seedSettings(env, {
      gitAutoFetch: false,
      gitMachines: {
        'kt-key': {
          accounts: [
            {
              platform: 'gitlab',
              url: forge.url,
              login: 'bob',
              default: true,
              status: 'ok',
              addedAt: 1
            }
          ],
          picks: [],
          dismissed: []
        }
      }
    })
    const KEYS = `${GIT_ACCOUNTS_ON_THE_MACHINE}/ssh`
    let forward: ChildProcess | null = null
    try {
      await withLab(env, async ({ page, lab }) => {
        forward = forwardOnTheMachine(lab, new URL(forge.url).port)
        gitlabAnswersOverSshOnTheMachineItself(env, lab)
        expect((await addWorkspace(page, remoteKeyFor('kt-key', 'kuser'))).code).toBe('added')
        await pickInPanel(page, 'kt-key', 'bob')

        const panel = await openGitPanel(page, 'kt-key')
        const act = (text: string): Locator => panel.locator('.tbu-act', { hasText: text })
        const warning = (text: string): Locator => panel.locator('.fx-note.warn', { hasText: text })
        await expect(act('Fetch now')).toBeEnabled({ timeout: ACCOUNT_SHOWS_WITHIN_MS })
        await act('Fetch now').click()
        await expect(
          warning('This server allows SSH only — bob has no SSH key on kt-key yet.')
        ).toBeVisible({ timeout: A_REMOTE_SHELL_STEP_FINISHES_WITHIN_MS })
        await act('Make a key for bob').click()

        const shownKey = panel.locator('.acct-login-tail')
        await expect(shownKey).toHaveText(/^ssh-ed25519 \S+ bob@koloft$/, {
          timeout: ACCOUNT_SHOWS_WITHIN_MS
        })
        await expect(panel.locator('.fx-note', { hasText: 'Key for bob on kt-key.' })).toBeVisible()
        await expect(warning('GitLab does not know this key for bob yet.')).toBeVisible({
          timeout: ACCOUNT_SHOWS_WITHIN_MS
        })
        const publicKey = (await shownKey.textContent())!
        expect(runOnTarget(lab, 'kuser', `cat ${KEYS}/*.pub`).trim()).toBe(publicKey)
        expect(
          runOnTarget(
            lab,
            'kuser',
            `find ${KEYS} -type f ! -name '*.pub' -exec stat -c '%a %U' {} +`
          )
        ).toBe('600 kuser\n')
        const aLineOfThePrivateKey = runOnTarget(
          lab,
          'kuser',
          `find ${KEYS} -type f ! -name '*.pub' -exec sed -n 4p {} +`
        ).trim()
        expect(aLineOfThePrivateKey).toMatch(/^\S{40,}$/)
        expect(filesHolding(env.home, aLineOfThePrivateKey)).toEqual([])

        gitlabTakesTheKeyFor(lab, 'bob', publicKey)
        await act('Check again').click()
        await expect
          .poll(() => settingsOnDisk(env).gitMachines, { timeout: ACCOUNT_SHOWS_WITHIN_MS })
          .toMatchObject({ 'kt-key': { picks: [{ sshKey: 'works' }] } })
        await page.mouse.move(1, 1)
        await expect(panel).toHaveCount(0)
        await openGitPanel(page, 'kt-key')
        await expect(act('bob · ')).toBeVisible()
        await expect(shownKey).toHaveCount(0)
        await page.mouse.move(1, 1)

        const run = await sessionShell(page, 'kt-key')
        await run('cd ~/proj && git push origin HEAD:refs/heads/from-bob')
        expect(
          runOnTarget(lab, 'git', 'git -C acme/app.git for-each-ref --format="%(refname:short)"')
        ).toBe('from-bob\nmain\n')

        gitlabGetsACommit(lab)
        await fetchNowInGitPanel(page, 'kt-key')
        await expect(
          page.locator('.ws-head', { hasText: 'kt-key' }).locator('.ws-behind')
        ).toHaveText('1', { timeout: A_REMOTE_SHELL_STEP_FINISHES_WITHIN_MS })

        await onMachineInSettings(page, 'kt-key')
        const bob = accountRow(page, 'bob')
        await bob.locator('.acct-x').click()
        await bob.getByRole('button', { name: 'Remove', exact: true }).click()
        await expect(bob).toHaveCount(0, { timeout: A_REMOTE_SHELL_STEP_FINISHES_WITHIN_MS })
        expect(runOnTarget(lab, 'kuser', `ls -A ${KEYS}`)).toBe('')
      })
    } finally {
      ;(forward as ChildProcess | null)?.kill()
      await forge.close()
    }
  })
})
