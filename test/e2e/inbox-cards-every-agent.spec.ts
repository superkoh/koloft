import { execFileSync } from 'child_process'
import fs from 'fs'
import type { Page } from '@playwright/test'
import { BACKEND_LABEL, SESSION_BACKENDS } from '../../src/shared/sessionBackend'
import type { BackendId } from '../../src/shared/types'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { codexCalls } from './helpers/codex'
import { agySessionCalls, installAgentFor, seedSettings, type E2EEnv } from './helpers/env'
import {
  agyConversationOnceFirstTurnEnded,
  centerTerm,
  gitInit,
  newSessionInWith,
  readCalls,
  runIn,
  sessionThingsOnDisk,
  startSessionIn,
  waitBooted,
  wsRows,
  type AgentName,
  type SavedOnThings
} from './helpers/p1'
import {
  REMOTE_WS_NAME,
  addRemoteWorkspace,
  agyReady,
  installFakeRemote,
  killFakeRemote,
  launchWithRemote,
  machineAgyCalls,
  remoteDir
} from './helpers/remote'
import { installOnTheMachine, koloftInSession, startRemoteTab } from './helpers/remoteTab'

const A_CARD_SHOWS_WITHIN_MS = 30_000
const A_STARTED_AGENT_LOGS_ITS_LAUNCH_WITHIN_MS = 90_000
const A_SESSION_IS_SAVED_WITH_ITS_BRANCH_WITHIN_MS = 60_000
const A_LOCAL_AGENT_CASE_TAKES_MS = 150_000
const A_REMOTE_AGENT_CASE_TAKES_MS = 240_000

const OWNERS_DEFAULT_WHEN_THE_CARD_COMES_FROM: Record<BackendId, BackendId> = {
  claude: 'codex',
  codex: 'agy',
  agy: 'claude'
}

const LAUNCH_FOLDERS: Record<BackendId, (env: E2EEnv, remote: boolean) => string[]> = {
  claude: (env) => readCalls(env).map((c) => c.cwd),
  codex: (env) => codexCalls(env).map((c) => c.effectiveCwd),
  agy: (env, remote) => (remote ? machineAgyCalls(env) : agySessionCalls(env)).map((c) => c.cwd)
}

const agentName = (backend: BackendId): AgentName => BACKEND_LABEL[backend] as AgentName

function seedOwnersDefault(env: E2EEnv, backend: BackendId): void {
  seedSettings(env, { hintsOff: true, sessionMethods: { defaultBackend: backend } })
}

async function startLocalTab(page: Page, agent: AgentName): Promise<string> {
  if (agent === 'Claude') {
    await startSessionIn(page, 'ws-a', { method: 'Claude' })
    const row = wsRows(page, 'ws-a').first()
    await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
    return (await row.getAttribute('data-tab-id'))!
  }
  const row = wsRows(page, 'ws-a').first()
  await newSessionInWith(page, 'ws-a', agent)
  if (agent === 'Antigravity') {
    await agyReady(page)
    await runIn(page, centerTerm(page), 'warm up')
    await agyConversationOnceFirstTurnEnded(page)
  }
  await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
  return (await row.getAttribute('data-tab-id'))!
}

async function startTabOnTheMachine(page: Page, env: E2EEnv, backend: BackendId): Promise<string> {
  if (backend !== 'claude') return startRemoteTab(page, env, backend)
  await addRemoteWorkspace(page, env)
  await startSessionIn(page, REMOTE_WS_NAME, { remote: true, method: 'Claude' })
  const row = wsRows(page, REMOTE_WS_NAME).first()
  await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
  return (await row.getAttribute('data-tab-id'))!
}

const PULL_REQUEST_8 = 'github.com/acme/app#8'
const CHECKED_OUT = { repo: 'git.acme.test/acme/app', name: 'fix/login' }

function checkOutABranchOfARepoNoServerAnswersFor(dir: string): void {
  gitInit(dir)
  execFileSync('git', ['checkout', '-q', '-b', CHECKED_OUT.name], { cwd: dir })
  execFileSync('git', ['remote', 'add', 'origin', `https://${CHECKED_OUT.repo}.git`], { cwd: dir })
}

const savedOfAgent = (env: E2EEnv, backend: BackendId): SavedOnThings[] =>
  Object.entries(sessionThingsOnDisk(env))
    .filter(([session]) => session.startsWith(`${backend}:`))
    .map(([, saved]) => saved)

const CARD_V1 = JSON.stringify({
  title: 'Pull request 8 is ready to merge',
  level: 'high',
  actions: [
    {
      id: 'merge',
      label: 'Merge it',
      style: 'main',
      run: {
        type: 'new-session',
        name: 'Merge PR 8',
        task: 'Merge pull request 8.',
        startedFor: PULL_REQUEST_8
      }
    }
  ]
})

const CARD_V2 = JSON.stringify({
  title: 'Pull request 8 updated',
  level: 'normal'
})

function inboxCard(page: Page, title: string) {
  return page.locator('.inbox-page .ibx-item', {
    has: page.locator('.ibx-what', { hasText: title })
  })
}

interface CardWorkspace {
  name: string
  dir: string
  remote: boolean
}

async function exerciseInboxCommands(
  page: Page,
  env: E2EEnv,
  tabId: string,
  ws: CardWorkspace,
  backend: BackendId,
  ownersDefault: BackendId
): Promise<void> {
  expect(await koloftInSession(page, tabId, `inbox post pr-8 -- '${CARD_V1}'`)).toBe('0')
  expect(await koloftInSession(page, tabId, `inbox post pr-9 -- '${CARD_V2}'`)).toBe('0')
  expect(await koloftInSession(page, tabId, `inbox list needs-you`)).toBe('0')
  expect(await koloftInSession(page, tabId, `inbox move pr-8 in-progress`)).not.toBe('0')

  await page.locator('.ibx-entry').click()
  const pr8 = inboxCard(page, 'Pull request 8 is ready to merge')
  await expect(pr8.locator('.ibx-lvp')).toHaveText('High', { timeout: A_CARD_SHOWS_WITHIN_MS })

  const rowsBefore = await wsRows(page, ws.name).count()
  const launchesBefore = Object.fromEntries(
    SESSION_BACKENDS.map((b) => [b, LAUNCH_FOLDERS[b](env, ws.remote).length])
  ) as Record<BackendId, number>
  await pr8.locator('.ibx-btn', { hasText: 'Merge it' }).click()
  await expect(pr8).toHaveCount(0, { timeout: A_CARD_SHOWS_WITHIN_MS })
  await expect(wsRows(page, ws.name)).toHaveCount(rowsBefore + 1, {
    timeout: A_CARD_SHOWS_WITHIN_MS
  })
  await expect
    .poll(() => LAUNCH_FOLDERS[ownersDefault](env, ws.remote).length, {
      timeout: A_STARTED_AGENT_LOGS_ITS_LAUNCH_WITHIN_MS
    })
    .toBe(launchesBefore[ownersDefault] + 1)
  const launchedIn = LAUNCH_FOLDERS[ownersDefault](env, ws.remote)[launchesBefore[ownersDefault]]
  expect(fs.realpathSync(launchedIn)).toBe(fs.realpathSync(ws.dir))
  for (const other of SESSION_BACKENDS.filter((b) => b !== ownersDefault))
    expect(
      LAUNCH_FOLDERS[other](env, ws.remote),
      `${BACKEND_LABEL[other]} started nothing`
    ).toHaveLength(launchesBefore[other])
  await expect
    .poll(
      () => ({
        startedFromTheCard: savedOfAgent(env, ownersDefault),
        postedTheCard: savedOfAgent(env, backend)
      }),
      { timeout: A_SESSION_IS_SAVED_WITH_ITS_BRANCH_WITHIN_MS }
    )
    .toEqual({
      startedFromTheCard: [{ startedFor: PULL_REQUEST_8, branch: CHECKED_OUT }],
      postedTheCard: [{ branch: CHECKED_OUT }]
    })

  await page.locator('.ibx-seg button[data-tab="closed"]').click()
  await expect(
    inboxCard(page, 'Pull request 8 is ready to merge').locator('.ibx-dstat')
  ).toContainText('Handed to “Merge PR 8”')

  expect(await koloftInSession(page, tabId, `inbox close pr-9 -- "Done elsewhere"`)).toBe('0')
  await expect(inboxCard(page, 'Pull request 8 updated').locator('.ibx-dstat')).toContainText(
    'Done elsewhere',
    { timeout: A_CARD_SHOWS_WITHIN_MS }
  )

  expect(await koloftInSession(page, tabId, `inbox delete pr-9`)).toBe('0')
  await expect(inboxCard(page, 'Pull request 8 updated')).toHaveCount(0, {
    timeout: A_CARD_SHOWS_WITHIN_MS
  })
}

test.describe(() => {
  test.setTimeout(A_LOCAL_AGENT_CASE_TAKES_MS)

  for (const backend of SESSION_BACKENDS as readonly BackendId[]) {
    const ownersDefault = OWNERS_DEFAULT_WHEN_THE_CARD_COMES_FROM[backend]
    test(`a local ${backend} session uses koloft inbox post/list/close/delete, rejects legacy move, and pressing a card button that names no agent starts a ${ownersDefault} session, the owner’s default, in ws-a at once, saved as started for the pull request the button names; both sessions are saved on the repository and branch of their folder`, async ({
      env
    }) => {
      checkOutABranchOfARepoNoServerAnswersFor(env.workspaces.a)
      installAgentFor(env, agentName(backend), env.workspaces.a)
      installAgentFor(env, agentName(ownersDefault), env.workspaces.a)
      seedOwnersDefault(env, ownersDefault)
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        const tabId = await startLocalTab(page, agentName(backend))
        await exerciseInboxCommands(
          page,
          env,
          tabId,
          { name: 'ws-a', dir: env.workspaces.a, remote: false },
          backend,
          ownersDefault
        )
      } finally {
        await quitAndClose(app)
      }
    })
  }
})

test.describe(() => {
  test.describe.configure({ mode: 'parallel' })
  test.setTimeout(A_REMOTE_AGENT_CASE_TAKES_MS)
  test.afterEach(({ env }) => killFakeRemote(env))

  for (const backend of SESSION_BACKENDS as readonly BackendId[]) {
    const ownersDefault = OWNERS_DEFAULT_WHEN_THE_CARD_COMES_FROM[backend]
    test(`a remote ${backend} session uses koloft inbox post/list/close/delete, rejects legacy move, and pressing a card button that names no agent starts a ${ownersDefault} session, the owner’s default, in that remote workspace, saved as started for the pull request the button names; both sessions are saved on the repository and branch of their folder on the machine`, async ({
      env
    }) => {
      installFakeRemote(env)
      checkOutABranchOfARepoNoServerAnswersFor(remoteDir(env))
      installOnTheMachine(env, backend)
      installOnTheMachine(env, ownersDefault)
      seedOwnersDefault(env, ownersDefault)
      const { app, page } = await launchWithRemote(env)
      try {
        const tabId = await startTabOnTheMachine(page, env, backend)
        await exerciseInboxCommands(
          page,
          env,
          tabId,
          { name: REMOTE_WS_NAME, dir: remoteDir(env), remote: true },
          backend,
          ownersDefault
        )
      } finally {
        await quitAndClose(app)
      }
    })
  }
})
