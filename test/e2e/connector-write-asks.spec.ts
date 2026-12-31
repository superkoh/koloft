import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { Locator, Page } from '@playwright/test'
import { test, expect, launchApp, osOutlets, quitAndClose } from './helpers/app'
import { seedSettings, trustInAgy, type E2EEnv } from './helpers/env'
import { startIn } from './helpers/instructions'
import {
  centerTerm,
  newSessionInWith,
  runIn,
  startSessionIn,
  switchToRow,
  terminalText,
  waitBooted,
  waitConductorStarted,
  wsRows
} from './helpers/p1'
import {
  OTHER_AGENTS_ON_THE_MACHINE,
  REMOTE_WS_NAME,
  addRemoteWorkspace,
  itsFirstTurnHasEndedOnItsRow,
  killFakeRemote,
  launchWithRemote,
  machineHome,
  remoteKey,
  sshCommands
} from './helpers/remote'
import { startFakeDiscord } from './helpers/fakeDiscord'
import {
  A_LOST_LINE_IS_TYPED_AGAIN_AFTER_MS,
  ASK_APPEARS_MS,
  STARTS_AND_ANSWERS_MS,
  discordCardsFor,
  discordFilesIn,
  expectCardEnded,
  pressCard,
  seedDiscordBinding,
  waitDiscordCard,
  writeDialogs as dialogsOf,
  writeLineTo
} from './helpers/writeAsks'
import { WRITE_DECLINED_REFUSAL, type ConnectorStoreFile } from '../../src/core/connector'
import { TEST_CONNECTOR_ID } from '../../src/main/connectors/testConnector'
import {
  WRITE_ALLOWED,
  WRITE_BODY_PREVIEW_LIMIT,
  WRITE_DECLINED,
  WRITE_DECLINED_ON_THE_COMPUTER,
  WRITE_STOPPED_WAITING
} from '../../src/plugins/discord/main/writeCards'

test.setTimeout(240_000)
test.afterEach(({ env }) => killFakeRemote(env))

const ACCOUNT_ID = 'test-acc-1'
const ACCOUNT_LABEL = 'work@acme.com'
const NO_CARD_WINDOW_MS = 3000
const ROOM_FOR_A_CLICK_TO_ANSWER_AN_ASK_MS = 1000

interface SentRecord {
  connectorId: string
  accountId: string
  accountLabel: string
  workspaceKey: string
  target: string
  body: string
  attachments: string[]
  at: number
}

function seedConnectorStore(env: E2EEnv, workspaceKeys: string[]): string {
  const logFile = path.join(env.home, 'test-connector-sent.jsonl')
  const store: ConnectorStoreFile = {
    version: 1,
    accounts: [
      {
        id: ACCOUNT_ID,
        connectorId: TEST_CONNECTOR_ID,
        identityKey: ACCOUNT_LABEL,
        label: ACCOUNT_LABEL,
        status: 'ok',
        offline: false,
        authEpoch: 1,
        createdAt: 1,
        updatedAt: 1
      }
    ],
    bindings: Object.fromEntries(
      workspaceKeys.map((ws) => [
        ws.startsWith('ssh://') ? ws : fs.realpathSync(ws),
        { [TEST_CONNECTOR_ID]: [ACCOUNT_ID] }
      ])
    )
  }
  fs.mkdirSync(env.userData, { recursive: true })
  fs.writeFileSync(path.join(env.userData, 'connectors.json'), JSON.stringify(store, null, 2))
  env.launchEnv.KOLOFT_TEST_CONNECTOR = '1'
  env.launchEnv.KOLOFT_TEST_CONNECTOR_LOG = logFile
  return logFile
}

function sentRecords(logFile: string): SentRecord[] {
  if (!fs.existsSync(logFile)) return []
  return fs
    .readFileSync(logFile, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as SentRecord)
}

const writeDialogs = (page: Page): Locator => dialogsOf(page, 'Test Service')

const tabIdOf = async (page: Page, wsName: string): Promise<string> =>
  (await wsRows(page, wsName).first().getAttribute('data-tab-id'))!

async function startRemoteAgyBesideALocalOne(page: Page): Promise<string> {
  const remoteTabIds = (): Promise<string[]> =>
    wsRows(page, REMOTE_WS_NAME).evaluateAll((rows) =>
      rows.map((r) => r.getAttribute('data-tab-id') ?? '')
    )
  const known = await remoteTabIds()
  await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
  let tab = ''
  await expect
    .poll(async () => (tab = (await remoteTabIds()).find((id) => !known.includes(id)) ?? ''))
    .not.toBe('')
  await expect
    .poll(() => terminalText(page, tab), { timeout: STARTS_AND_ANSWERS_MS })
    .toContain('Antigravity CLI')
  await writeLineTo(page, tab, 'first words')
  await itsFirstTurnHasEndedOnItsRow(page, tab)
  return tab
}

function waitingRemoteShim(env: E2EEnv, marker: string): { pid: number; file: string } {
  const dir = path.join(machineHome(env), '.koloft', 'hook-sessions')
  for (const name of fs.readdirSync(dir)) {
    if (!/^req-.+\.json$/.test(name)) continue
    const file = path.join(dir, name)
    const req = JSON.parse(fs.readFileSync(file, 'utf8')) as { argv: string[]; pid: number }
    if (req.argv.join(' ').includes(marker)) return { pid: req.pid, file }
  }
  throw new Error(`no remote shim waiting with: ${marker}`)
}

function stopRemoteShim(env: E2EEnv, pid: number, signal: NodeJS.Signals): void {
  const cmd = spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' })
  // PLATFORM§3
  expect(cmd.stdout).toContain(env.home)
  process.kill(pid, signal)
}

test.describe('connector external-write confirmations (WriteAsks)', () => {
  test('enforces desktop confirmation even with skipPermissions on: expands long body, lists attachments, declines with refusal text, allows and logs, surfaces execution failures, handles concurrent asks independently, and leaves an ask that waited in a session off screen unanswered by the second click of the double click that shows that session', async ({
    env
  }) => {
    seedSettings(env, { hintsOff: true, skipPermissions: true })
    const logFile = seedConnectorStore(env, [env.workspaces.a])
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')
      const tab = await tabIdOf(page, 'ws-a')
      const row = wsRows(page, 'ws-a').and(page.locator(`[data-tab-id="${tab}"]`))

      await runIn(page, centerTerm(page), '/koloft test-connector read')
      await expect.poll(() => terminalText(page, tab)).toContain(`Read as ${ACCOUNT_LABEL}`)
      await expect(writeDialogs(page)).toHaveCount(0)

      const tailMarker = 'LONG_BODY_TAIL_MARKER'
      const longBody = `${'hello '.repeat(75)}${tailMarker}`
      await runIn(
        page,
        centerTerm(page),
        `/koloft test-connector send bob@partner.com --attach q4.pdf --attach notes.txt -- ${longBody}`
      )

      const dlg = writeDialogs(page).first()
      await expect(dlg).toBeVisible({ timeout: ASK_APPEARS_MS })
      await expect(row).toHaveClass(/\bst-approval\b/)
      await expect
        .poll(async () => (await osOutlets(app)).notifications.map((n) => n.body))
        .toContain('waiting for your approval · ws-a')

      await expect(dlg).toContainText('Test Service')
      await expect(dlg).toContainText(ACCOUNT_LABEL)
      await expect(dlg).toContainText('bob@partner.com')
      await expect(dlg).toContainText('q4.pdf')
      await expect(dlg).toContainText('notes.txt')
      await expect(dlg).not.toContainText(tailMarker)

      await dlg.getByRole('button', { name: 'Show full text' }).click()
      await expect(dlg).toContainText(tailMarker)

      await dlg.getByRole('button', { name: 'Decline' }).click()
      await expect(writeDialogs(page)).toHaveCount(0)
      await expect(row).not.toHaveClass(/\bst-approval\b/)
      await expect
        .poll(async () => (await terminalText(page, tab)).replace(/\s+/g, ''))
        .toContain(WRITE_DECLINED_REFUSAL.replace(/\s+/g, ''))
      expect(sentRecords(logFile)).toEqual([])

      await startSessionIn(page, 'ws-b')
      await writeLineTo(page, tab, '/koloft test-connector send bob@partner.com -- Ship it')
      const askInThePage = page.locator('.write-ask-card')
      await expect(askInThePage).toHaveCount(1, { timeout: ASK_APPEARS_MS })
      await expect(askInThePage).toBeHidden()
      await switchToRow(page, row)
      const allow = dlg.getByRole('button', { name: 'Allow' })
      await allow.hover()
      await page.mouse.down({ clickCount: 2 })
      await page.mouse.up({ clickCount: 2 })
      await page.waitForTimeout(ROOM_FOR_A_CLICK_TO_ANSWER_AN_ASK_MS)
      await expect(allow).toBeVisible()
      expect(sentRecords(logFile)).toEqual([])
      await allow.click()
      await expect(writeDialogs(page)).toHaveCount(0)
      await expect.poll(() => sentRecords(logFile).length).toBe(1)
      expect(sentRecords(logFile)[0]).toMatchObject({
        accountLabel: ACCOUNT_LABEL,
        target: 'bob@partner.com',
        body: 'Ship it'
      })
      await expect.poll(() => terminalText(page, tab)).toContain('Sent to bob@partner.com')

      await runIn(
        page,
        centerTerm(page),
        '/koloft test-connector send bob@partner.com --fail 429-rate-limited -- Retry later'
      )
      await expect(dlg).toBeVisible({ timeout: ASK_APPEARS_MS })
      await dlg.getByRole('button', { name: 'Allow' }).click()
      await expect(dlg.getByRole('alert')).toContainText('429-rate-limited')
      await expect.poll(() => terminalText(page, tab)).toContain('429-rate-limited')
      await dlg.getByRole('button', { name: 'Dismiss' }).click()
      await expect(writeDialogs(page)).toHaveCount(0)

      await runIn(
        page,
        centerTerm(page),
        '/sh koloft test-connector send first@acme.com -- One & koloft test-connector send second@acme.com -- Two & wait'
      )
      await expect(writeDialogs(page)).toHaveCount(2, { timeout: ASK_APPEARS_MS })
      const firstCard = writeDialogs(page).filter({ hasText: 'first@acme.com' })
      const secondCard = writeDialogs(page).filter({ hasText: 'second@acme.com' })
      await expect(firstCard).toBeVisible()
      await expect(secondCard).toBeVisible()

      await firstCard.getByRole('button', { name: 'Decline' }).click()
      await expect(writeDialogs(page)).toHaveCount(1)
      await expect(secondCard).toBeVisible()
      await expect(row).toHaveClass(/\bst-approval\b/)

      await secondCard.getByRole('button', { name: 'Allow' }).click()
      await expect(writeDialogs(page)).toHaveCount(0)
      await expect(row).not.toHaveClass(/\bst-approval\b/)
      await expect.poll(() => sentRecords(logFile).length).toBe(2)
      expect(sentRecords(logFile)[1].target).toBe('second@acme.com')
    } finally {
      await quitAndClose(app)
    }
  })

  test('works across Codex and Antigravity locally, and for Claude Code, Codex and Antigravity over remote SSH, each cancelling automatically when its remote caller disconnects', async ({
    env
  }) => {
    test.setTimeout(480_000)
    seedSettings(env, { hintsOff: true, skipPermissions: true })
    for (const agent of OTHER_AGENTS_ON_THE_MACHINE) agent.install(env)
    trustInAgy(env, env.workspaces.a)
    const logFile = seedConnectorStore(env, [env.workspaces.a, remoteKey(env)])

    const { app, page } = await launchWithRemote(env)
    try {
      for (const backend of ['codex', 'agy'] as const) {
        const tab = await startIn(page, 'ws-a', backend)
        await writeLineTo(
          page,
          tab,
          `/koloft test-connector send ${backend}@local.test -- From ${backend}`
        )
        const dlg = writeDialogs(page).first()
        await expect(dlg).toBeVisible({ timeout: ASK_APPEARS_MS })
        await dlg.getByRole('button', { name: 'Allow' }).click()
        await expect(writeDialogs(page)).toHaveCount(0)
        await expect
          .poll(() => sentRecords(logFile).some((r) => r.target === `${backend}@local.test`))
          .toBe(true)
      }

      await addRemoteWorkspace(page, env)
      for (const backend of ['claude', 'codex', 'agy'] as const) {
        const remoteTab =
          backend === 'agy'
            ? await startRemoteAgyBesideALocalOne(page)
            : await startIn(page, REMOTE_WS_NAME, backend)
        const remoteRow = wsRows(page, REMOTE_WS_NAME).and(
          page.locator(`[data-tab-id="${remoteTab}"]`)
        )
        const typeInRemoteTab = (line: string): Promise<void> => writeLineTo(page, remoteTab, line)
        await expect
          .poll(
            async () => {
              if ((await terminalText(page, remoteTab)).includes('koloft exit=0')) return true
              await typeInRemoteTab('/koloft test-connector read')
              return false
            },
            { timeout: STARTS_AND_ANSWERS_MS, intervals: [A_LOST_LINE_IS_TYPED_AGAIN_AFTER_MS] }
          )
          .toBe(true)

        await typeInRemoteTab(
          `/koloft test-connector send remote-${backend}@partner.test -- Remote hello`
        )
        const remoteDlg = writeDialogs(page).first()
        await expect(remoteDlg).toBeVisible({ timeout: ASK_APPEARS_MS })
        await expect(remoteRow).toHaveClass(/\bst-approval\b/)
        await remoteDlg.getByRole('button', { name: 'Allow' }).click()
        await expect(writeDialogs(page)).toHaveCount(0)
        await expect
          .poll(() =>
            sentRecords(logFile).some((r) => r.target === `remote-${backend}@partner.test`)
          )
          .toBe(true)
        await expect
          .poll(() => terminalText(page, remoteTab))
          .toContain(`Sent to remote-${backend}@partner.test`)

        const countBeforeDisconnect = sentRecords(logFile).length
        const callerChecksBefore = sshCommands(env, 'end').filter((c) =>
          c.includes('ps -o args=')
        ).length
        await typeInRemoteTab(
          `/koloft test-connector send dropped-${backend}@partner.test -- Never send this`
        )
        await expect(remoteDlg).toBeVisible({ timeout: ASK_APPEARS_MS })
        await expect(remoteRow).toHaveClass(/\bst-approval\b/)
        const shim = waitingRemoteShim(env, `dropped-${backend}@partner.test`)
        await expect
          .poll(() => sshCommands(env, 'end').filter((c) => c.includes('ps -o args=')).length)
          .toBeGreaterThan(callerChecksBefore)

        stopRemoteShim(env, shim.pid, 'SIGTERM')
        await expect(writeDialogs(page)).toHaveCount(0, { timeout: ASK_APPEARS_MS })
        await expect(remoteRow).not.toHaveClass(/\bst-approval\b/)
        expect(sentRecords(logFile).length).toBe(countBeforeDisconnect)
      }
    } finally {
      await quitAndClose(app)
    }
  })

  test('posts Discord approval cards when away, syncs Allow/Decline/failures/timeouts in both directions, keeps key fields intact when truncating a long body, sends the whole of it first as a file, and offers no Allow on the phone when that file cannot be sent', async ({
    env
  }) => {
    seedDiscordBinding(env)
    const logFile = seedConnectorStore(env, [env.workspaces.a])
    const presenceFile = path.join(env.home, 'presence.txt')
    fs.writeFileSync(presenceFile, 'active')
    env.launchEnv.KOLOFT_TEST_PRESENCE_FILE = presenceFile
    env.launchEnv.KOLOFT_CONNECTOR_WRITE_ASK_MS = '120000'

    const fake = await startFakeDiscord(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await expect.poll(() => fake.identifies).toBe(1)
      await waitConductorStarted(env, STARTS_AND_ANSWERS_MS)
      await startSessionIn(page, 'ws-a')

      const longBody = 'z'.repeat(WRITE_BODY_PREVIEW_LIMIT + 120)
      await runIn(
        page,
        centerTerm(page),
        `/koloft test-connector send phone@partner.com --attach spec.pdf -- ${longBody}`
      )
      await expect(writeDialogs(page)).toHaveCount(1, { timeout: ASK_APPEARS_MS })
      await page.waitForTimeout(NO_CARD_WINDOW_MS)
      expect(discordCardsFor(fake, 'phone@partner.com')).toEqual([])
      expect(discordFilesIn(fake)).toEqual([])

      fs.writeFileSync(presenceFile, 'idle')
      const phoneCard = await waitDiscordCard(fake, 'phone@partner.com')
      expect(phoneCard.content).toContain(`**Account:** ${ACCOUNT_LABEL}`)
      expect(phoneCard.content).toContain('**Target:** phone@partner.com')
      expect(phoneCard.content).toContain('**Attachments:** spec.pdf')
      expect(phoneCard.content).toContain('truncated — 120 more characters')
      const [filePost, ...otherFiles] = discordFilesIn(fake)
      expect(otherFiles).toEqual([])
      expect(fake.posted.indexOf(filePost)).toBeLessThan(fake.posted.indexOf(phoneCard))
      expect(filePost.files).toHaveLength(1)
      const [fullText] = filePost.files
      expect(fullText.name).toMatch(/\.txt$/)
      expect(phoneCard.content).toContain(fullText.name)
      expect(fullText.text.split('\n')).toEqual(
        expect.arrayContaining([
          `Account: ${ACCOUNT_LABEL}`,
          'Target: phone@partner.com',
          'Attachments: spec.pdf',
          longBody
        ])
      )

      pressCard(fake, phoneCard, 'Allow')
      await expect(writeDialogs(page)).toHaveCount(0)
      await expectCardEnded(fake, phoneCard, WRITE_ALLOWED)
      await expect.poll(() => sentRecords(logFile).length).toBe(1)
      expect(sentRecords(logFile)[0]).toMatchObject({
        target: 'phone@partner.com',
        body: longBody
      })

      fake.refuseFiles = true
      await runIn(
        page,
        centerTerm(page),
        `/koloft test-connector send too-long@partner.com -- ${longBody}`
      )
      const macOnlyCard = await waitDiscordCard(fake, 'too-long@partner.com')
      expect(fake.failedPosts).toEqual([{ channelId: macOnlyCard.channelId, how: 'forbidden' }])
      expect(macOnlyCard.buttons?.map((b) => b.label)).toEqual(['Decline'])
      expect(macOnlyCard.content).toContain('open it on your Mac')
      await expect(writeDialogs(page).first().getByRole('button', { name: 'Allow' })).toBeVisible()
      pressCard(fake, macOnlyCard, 'Decline')
      await expect(writeDialogs(page)).toHaveCount(0)
      await expectCardEnded(fake, macOnlyCard, WRITE_DECLINED)
      expect(sentRecords(logFile).length).toBe(1)
      fake.refuseFiles = false

      await runIn(
        page,
        centerTerm(page),
        '/koloft test-connector send desktop-decline@partner.com -- Stop here'
      )
      const declineCard = await waitDiscordCard(fake, 'desktop-decline@partner.com')
      await writeDialogs(page).first().getByRole('button', { name: 'Decline' }).click()
      await expect(writeDialogs(page)).toHaveCount(0)
      await expectCardEnded(fake, declineCard, WRITE_DECLINED_ON_THE_COMPUTER)
      expect(sentRecords(logFile).length).toBe(1)

      await runIn(
        page,
        centerTerm(page),
        '/koloft test-connector send fail@partner.com --fail 503-upstream -- Fail on phone'
      )
      const failCard = await waitDiscordCard(fake, 'fail@partner.com')
      pressCard(fake, failCard, 'Allow')
      await expectCardEnded(fake, failCard, '⚠ Failed: 503-upstream')
      await expect(writeDialogs(page).first().getByRole('alert')).toContainText('503-upstream')
      await writeDialogs(page).first().getByRole('button', { name: 'Dismiss' }).click()
      await expect(writeDialogs(page)).toHaveCount(0)
      expect(discordFilesIn(fake)).toEqual([filePost])
    } finally {
      await quitAndClose(app)
      await fake.close()
    }
  })

  test('times out and removes buttons on both desktop and Discord without executing the write', async ({
    env
  }) => {
    seedDiscordBinding(env)
    const logFile = seedConnectorStore(env, [env.workspaces.a])
    env.launchEnv.KOLOFT_CONNECTOR_WRITE_ASK_MS = '6000'

    const fake = await startFakeDiscord(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await expect.poll(() => fake.identifies).toBe(1)
      await waitConductorStarted(env, STARTS_AND_ANSWERS_MS)
      await startSessionIn(page, 'ws-a')

      await runIn(
        page,
        centerTerm(page),
        '/koloft test-connector send nobody@partner.com -- Wait until timeout'
      )
      const card = await waitDiscordCard(fake, 'nobody@partner.com')
      await expectCardEnded(fake, card, WRITE_STOPPED_WAITING)
      await expect(writeDialogs(page)).toHaveCount(0)
      expect(sentRecords(logFile)).toEqual([])
    } finally {
      await quitAndClose(app)
      await fake.close()
    }
  })
})
