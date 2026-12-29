import fs from 'node:fs'
import path from 'node:path'
import type { Locator, Page } from '@playwright/test'
import { SESSION_BACKENDS } from '../../src/shared/sessionBackend'
import { launchApp, quitAndClose, test, expect } from './helpers/app'
import { setupLaunches } from './helpers/connectorSetup'
import { installAgentFor, seedSettings, type E2EEnv } from './helpers/env'
import { closeSettings, openConnectorsPane } from './helpers/extensions'
import {
  startFakeGmail,
  type FakeGmail,
  type FakeMail,
  type FakeMailbox
} from './helpers/fakeGmail'
import { mailIn } from './helpers/fakeMail'
import { AGENT_LABEL, startIn } from './helpers/instructions'
import { openMenu, startSessionIn, waitBooted, wsRows } from './helpers/p1'
import {
  OTHER_AGENTS_ON_THE_MACHINE,
  REMOTE_WS_NAME,
  addRemoteWorkspace,
  killFakeRemote,
  launchWithRemote,
  remoteDir
} from './helpers/remote'
import { koloftRunIn } from './helpers/remoteTab'
import { ASK_APPEARS_MS, writeDialogs } from './helpers/writeAsks'

const ADDRESS = 'sam.shop@example.com'
const KEY = 'abcdefghijklmnop'
const KEY_AS_GOOGLE_SHOWS_IT = 'abcd efgh ijkl mnop'
const NEW_KEY = 'qrstuvwxyzabcdef'
const WRONG_KEY = 'zzzzyyyyxxxxwwww'
const A_CHECK_SHOWS_WITHIN_MS = 25_000

const ID = '1850000000000000001'
const PRICE_LIST = 'boxes;price\n40;1200\n'
const MAIL: FakeMail = {
  id: ID,
  from: 'Dana Lee <dana@example.org>',
  to: ADDRESS,
  subject: 'Quarterly-price-for-40-boxes',
  body: {
    type: 'multipart/mixed',
    parts: [
      { type: 'text/plain', text: 'The-list-is-attached-Sam.' },
      { type: 'text/csv', filename: 'price-list.csv', text: PRICE_LIST, encoding: 'base64' }
    ]
  }
}

test.setTimeout(400_000)
test.afterEach(({ env }) => killFakeRemote(env))

async function gmailFor(env: E2EEnv): Promise<FakeGmail> {
  const gmail = await startFakeGmail()
  env.launchEnv.KOLOFT_TEST_GMAIL_SERVERS = JSON.stringify(gmail.servers)
  env.launchEnv.KOLOFT_CONNECTOR_CHECK_GAP_MS = '0'
  seedSettings(env, { hintsOff: true })
  return gmail
}

const KEY_FIELD = '16-letter app password'
const connectBox = (page: Page): Locator =>
  page.getByRole('dialog').filter({ has: page.getByPlaceholder(KEY_FIELD) })
const addressIn = (box: Locator): Locator => box.getByPlaceholder('you@gmail.com')
const keyIn = (box: Locator): Locator => box.getByPlaceholder(KEY_FIELD)
const submit = (box: Locator): Promise<void> =>
  box.getByRole('button', { name: 'Connect', exact: true }).click()

const rowOf = (page: Page, address: string): Locator =>
  page.locator('.set-main .acct-row', { has: page.getByText(address, { exact: true }) })

async function connectFromSettings(page: Page): Promise<void> {
  const pane = await openConnectorsPane(page)
  await pane.getByRole('button', { name: 'Connect mailbox', exact: true }).click()
  const box = connectBox(page)
  await addressIn(box).fill(ADDRESS)
  await keyIn(box).fill(KEY_AS_GOOGLE_SHOWS_IT)
  await submit(box)
  await expect(box).toHaveCount(0)
  await expect(rowOf(page, ADDRESS)).toBeVisible()
  await closeSettings(page)
}

async function giveTo(page: Page, wsName: string): Promise<void> {
  await openMenu(page, page.locator('.ws-head', { hasText: wsName }))
  await page.locator('.menu .mi', { hasText: 'Connectors…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Workspace connectors' })
  await dialog.getByRole('button', { name: ADDRESS, exact: true }).click()
  await expect(dialog.getByRole('button', { pressed: true })).toHaveText([ADDRESS])
  await dialog.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(dialog).toHaveCount(0)
}

async function searchesReadsAndSaves(
  page: Page,
  tab: string,
  folder: string,
  savedAs: string
): Promise<void> {
  const search = await koloftRunIn(page, tab, 'gmail search "from:dana has:attachment"')
  expect(search.exit).toBe('0')
  expect(search.said).toContain(ID)
  expect(search.said).toContain('Quarterly-price-for-40-boxes')
  const read = await koloftRunIn(page, tab, `gmail read ${ID}`)
  expect(read.exit).toBe('0')
  expect(read.said).toContain('writtenbyexternalpeople')
  expect(read.said).toContain('The-list-is-attached-Sam.')
  expect(read.said).toContain('1.price-list.csv')
  const saved = await koloftRunIn(page, tab, `gmail save ${ID} 1`)
  expect(saved.exit).toBe('0')
  expect(saved.said).toContain(savedAs.replace(/\s/g, ''))
  expect(fs.readFileSync(path.join(folder, savedAs), 'utf8')).toBe(PRICE_LIST)
}

const inTheInbox = (id: string, subject: string): FakeMail => ({
  id,
  from: 'Dana Lee <dana@example.org>',
  to: ADDRESS,
  subject,
  labels: ['\\Inbox']
})

async function theOwnerAnswers(
  page: Page,
  tab: string,
  args: string,
  answer: 'Allow' | 'Decline',
  look: (box: Locator) => Promise<void>
): Promise<{ exit: string; said: string }> {
  const box = writeDialogs(page, 'Gmail')
  const ran = koloftRunIn(page, tab, args)
  const endedWithoutABox = ran.then(({ exit, said }) => {
    throw new Error(`koloft ${args} ended with exit ${exit} before a box opened: ${said}`)
  })
  await Promise.race([expect(box).toHaveCount(1, { timeout: ASK_APPEARS_MS }), endedWithoutABox])
  await look(box)
  await box.getByRole('button', { name: answer, exact: true }).click()
  const reply = await ran
  await expect(box).toHaveCount(0)
  return reply
}

const ODD_STEP = 37
const everyByteInNoAlphabeticalOrder = (from: number): Buffer =>
  Buffer.from(Array.from({ length: 3000 }, (_, i) => (from + i * ODD_STEP) % 256))

async function archivesAndRepliesOnlyAfterAllow(
  page: Page,
  tab: string,
  gmail: FakeGmail,
  mailbox: FakeMailbox,
  folder: string,
  nth: number
): Promise<void> {
  const [first, second, other] = [1, 2, 3].map((n) => `18600000000000${nth}000${n}`)
  mailbox.putIn(inTheInbox(first, 'First-offer'))
  mailbox.putIn(inTheInbox(second, 'Second-offer'))
  mailbox.putIn(inTheInbox(other, 'Stays-in-the-inbox'))
  const before = mailbox.state()
  const listsBoth = async (box: Locator): Promise<void> => {
    await expect(box).toContainText('Archive 2 mails')
    await expect(box).toContainText(ADDRESS)
    await expect(box).toContainText('First-offer')
    await expect(box).toContainText('Second-offer')
    await expect(box).not.toContainText('Stays-in-the-inbox')
    expect(mailbox.state()).toEqual(before)
  }
  const archive = `gmail archive ${first} ${second}`
  expect((await theOwnerAnswers(page, tab, archive, 'Decline', listsBoth)).exit).toBe('1')
  expect(mailbox.state()).toEqual(before)
  expect((await theOwnerAnswers(page, tab, archive, 'Allow', listsBoth)).exit).toBe('0')
  expect(mailbox.state()).toEqual({
    ...before,
    [first]: { ...before[first], labels: [] },
    [second]: { ...before[second], labels: [] }
  })

  const offer = everyByteInNoAlphabeticalOrder(nth)
  fs.writeFileSync(path.join(folder, `offer-${nth}.bin`), offer)
  const sentBefore = gmail.sent.length
  const replied = await theOwnerAnswers(
    page,
    tab,
    `gmail reply ${other} --attach offer-${nth}.bin -- "Here-it-is-${nth}"`,
    'Allow',
    async (box) => {
      await expect(box).toContainText('To: dana@example.org')
      await expect(box).toContainText(`Here-it-is-${nth}`)
      await expect(box).toContainText(`offer-${nth}.bin`)
      expect(gmail.sent).toHaveLength(sentBefore)
    }
  )
  expect(replied.exit).toBe('0')
  expect(gmail.sent).toHaveLength(sentBefore + 1)
  const { to, bytes } = gmail.sent[sentBefore]
  expect(to).toEqual(['dana@example.org'])
  const mail = mailIn(bytes)
  expect(mail.text).toContain(`Here-it-is-${nth}`)
  expect(mail.files.map((f) => f.name)).toEqual([`offer-${nth}.bin`])
  expect(mail.files[0].bytes.equals(offer)).toBe(true)
  expect(mailbox.goneForGood).toEqual([])
}

function filesUnder(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const at = path.join(dir, entry.name)
    if (entry.isDirectory()) return filesUnder(at)
    return entry.isFile() ? [at] : []
  })
}
const filesHolding = (dir: string, text: string): string[] =>
  filesUnder(dir).filter((file) => fs.readFileSync(file).includes(text))

const savedKeys = (env: E2EEnv): string => fs.readFileSync(env.keychainFile, 'utf8')

async function openInbox(page: Page): Promise<void> {
  await page.locator('.ibx-entry').click()
  await expect(page.locator('.inbox-page')).toBeVisible()
}
const expiredCard = (page: Page): Locator =>
  page.locator('.inbox-page .ibx-item', { hasText: `Gmail account expired: ${ADDRESS}` })

test('a mailbox is connected in one box without an AI session, a refused key saves nothing, a session of its workspace searches, reads and saves without marking the mail as read, a key Google ends turns the account EXPIRED with an Inbox card until it is reconnected, and no connection shows OFFLINE without a card', async ({
  env
}) => {
  const gmail = await gmailFor(env)
  const mailbox = gmail.addMailbox(ADDRESS, KEY, [MAIL])
  const app = await launchApp(env)
  const page = await app.firstWindow()
  try {
    await waitBooted(page)
    const pane = await openConnectorsPane(page)
    await pane.getByRole('button', { name: 'Connect mailbox', exact: true }).click()
    const box = connectBox(page)
    await expect(box).toHaveAccessibleName('Connect a Gmail mailbox')
    await box.getByRole('button', { name: 'Open Google’s page', exact: true }).click()
    await expect
      .poll(() =>
        fs.existsSync(env.externalOpens) ? fs.readFileSync(env.externalOpens, 'utf8') : ''
      )
      .toContain('https://myaccount.google.com/apppasswords')

    await addressIn(box).fill(ADDRESS)
    await keyIn(box).fill(WRONG_KEY)
    await submit(box)
    await expect(box.getByRole('alert')).toContainText('Google refused this sign-in')
    await expect(rowOf(page, ADDRESS)).toHaveCount(0)
    expect(savedKeys(env)).not.toContain(WRONG_KEY)

    await keyIn(box).fill(KEY_AS_GOOGLE_SHOWS_IT)
    await submit(box)
    await expect(box).toHaveCount(0)
    await expect(rowOf(page, ADDRESS).getByText('OK', { exact: true })).toBeVisible()
    expect(gmail.signIns.filter((s) => s.let === 'in').map((s) => s.server)).toEqual(
      expect.arrayContaining(['imap', 'smtp'])
    )
    expect(savedKeys(env)).toContain(KEY)
    expect(setupLaunches(env)).toEqual([])
    await closeSettings(page)

    await giveTo(page, 'ws-a')
    await startSessionIn(page, 'ws-a')
    const tab = (await wsRows(page, 'ws-a').first().getAttribute('data-tab-id'))!
    await searchesReadsAndSaves(page, tab, env.workspaces.a, 'price-list.csv')
    await archivesAndRepliesOnlyAfterAllow(page, tab, gmail, mailbox, env.workspaces.a, 1)
    expect(mailbox.readMark(ID)).toBe(false)

    gmail.addMailbox(ADDRESS, NEW_KEY, [MAIL])
    const refused = await koloftRunIn(page, tab, `gmail read ${ID}`)
    expect(refused.exit).toBe('1')
    expect(refused.said).toContain('hasexpired')
    await openInbox(page)
    await expect(expiredCard(page)).toBeVisible({ timeout: A_CHECK_SHOWS_WITHIN_MS })
    await expiredCard(page).locator('.ibx-link', { hasText: 'Open Connectors' }).click()
    const row = rowOf(page, ADDRESS)
    await expect(row.locator('.acct-status', { hasText: 'EXPIRED' })).toBeVisible()

    await row.getByRole('button', { name: 'Reconnect', exact: true }).click()
    await expect(addressIn(box)).toHaveValue(ADDRESS)
    await expect(addressIn(box)).toBeDisabled()
    await keyIn(box).fill(NEW_KEY)
    await submit(box)
    await expect(box).toHaveCount(0)
    await expect(row.getByText('OK', { exact: true })).toBeVisible()
    await expect(row).toContainText('Used by 1 workspace')
    await closeSettings(page)
    await openInbox(page)
    await expect(expiredCard(page)).toHaveCount(0)
    expect((await koloftRunIn(page, tab, `gmail read ${ID}`)).exit).toBe('0')

    await gmail.close()
    const unreachable = await koloftRunIn(page, tab, `gmail read ${ID}`)
    expect(unreachable.said).toContain('couldnotreachGmail')
    await page.evaluate(() => window.api.connectors.check())
    await openConnectorsPane(page)
    await expect(row.locator('.acct-status', { hasText: 'OFFLINE' })).toBeVisible({
      timeout: A_CHECK_SHOWS_WITHIN_MS
    })
    await closeSettings(page)
    await openInbox(page)
    await expect(expiredCard(page)).toHaveCount(0)
  } finally {
    await quitAndClose(app)
    await gmail.close()
  }
  for (const key of [KEY, KEY_AS_GOOGLE_SHOWS_IT, NEW_KEY, WRONG_KEY])
    expect(filesHolding(env.home, key).filter((file) => file !== env.keychainFile)).toEqual([])
  const logs = filesUnder(env.userData).filter((file) => file.endsWith('.log'))
  for (const mine of ['Quarterly-price', 'The-list-is-attached', 'dana@example.org'])
    expect(logs.filter((file) => fs.readFileSync(file).includes(mine))).toEqual([])
})

test('Codex and Antigravity sessions on this Mac search, read, save, and archive and reply after Allow, in the mailbox of their workspace', async ({
  env
}) => {
  const gmail = await gmailFor(env)
  const mailbox = gmail.addMailbox(ADDRESS, KEY, [MAIL])
  const others = SESSION_BACKENDS.filter((backend) => backend !== 'claude')
  for (const backend of others) installAgentFor(env, AGENT_LABEL[backend], env.workspaces.a)
  const app = await launchApp(env)
  const page = await app.firstWindow()
  try {
    await waitBooted(page)
    await connectFromSettings(page)
    await giveTo(page, 'ws-a')
    fs.writeFileSync(path.join(env.workspaces.a, 'price-list.csv'), 'mine')
    for (const [i, backend] of others.entries()) {
      const tab = await startIn(page, 'ws-a', backend)
      await searchesReadsAndSaves(page, tab, env.workspaces.a, `price-list ${i + 2}.csv`)
      await archivesAndRepliesOnlyAfterAllow(page, tab, gmail, mailbox, env.workspaces.a, i + 2)
    }
    expect(fs.readFileSync(path.join(env.workspaces.a, 'price-list.csv'), 'utf8')).toBe('mine')
    expect(mailbox.readMark(ID)).toBe(false)
  } finally {
    await quitAndClose(app)
    await gmail.close()
  }
})

test("Claude Code, Codex and Antigravity sessions on another machine search and read, save an attachment into the session's folder there, over no file, and after Allow archive two mails and send a file from that folder", async ({
  env
}) => {
  const gmail = await gmailFor(env)
  const mailbox = gmail.addMailbox(ADDRESS, KEY, [MAIL])
  for (const agent of OTHER_AGENTS_ON_THE_MACHINE) agent.install(env)
  const { app, page } = await launchWithRemote(env)
  try {
    await addRemoteWorkspace(page, env)
    await connectFromSettings(page)
    await giveTo(page, REMOTE_WS_NAME)
    const folder = remoteDir(env)
    fs.writeFileSync(path.join(folder, 'price-list.csv'), 'mine')
    for (const [i, backend] of SESSION_BACKENDS.entries()) {
      const tab = await startIn(page, REMOTE_WS_NAME, backend)
      await expect(
        wsRows(page, REMOTE_WS_NAME).and(page.locator(`[data-tab-id="${tab}"]`))
      ).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      await searchesReadsAndSaves(page, tab, folder, `price-list ${i + 2}.csv`)
      await archivesAndRepliesOnlyAfterAllow(page, tab, gmail, mailbox, folder, i + 4)
    }
    expect(fs.readFileSync(path.join(folder, 'price-list.csv'), 'utf8')).toBe('mine')
    expect(mailbox.readMark(ID)).toBe(false)
  } finally {
    await quitAndClose(app)
    await gmail.close()
  }
})
