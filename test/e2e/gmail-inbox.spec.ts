import fs from 'node:fs'
import path from 'node:path'
import type { ElectronApplication, Page } from '@playwright/test'
import { BACKEND_LABEL, SESSION_BACKENDS } from '../../src/shared/sessionBackend'
import type { BackendId } from '../../src/shared/types'
import { expect, launchApp, osOutlets, quitAndClose, test } from './helpers/app'
import { installAgentFor, seedSettings, type E2EEnv } from './helpers/env'
import { closeSettings } from './helpers/extensions'
import { startFakeDiscord } from './helpers/fakeDiscord'
import type { FakeGmail, FakeMail } from './helpers/fakeGmail'
import { connectFromSettings, connectInThePane, gmailFor, rowOf } from './helpers/gmailMailbox'
import {
  SHOWS_WITHIN_MS,
  aLineMinuteIsShort,
  card,
  cards,
  expectCards,
  nothingIsInDone,
  openInboxPage,
  openInboxSettings,
  showTab,
  theAiRanks,
  turnInTheInbox,
  type Rank
} from './helpers/inboxPage'
import { tabIds } from './helpers/instructions'
import { terminalText, waitBooted, wsRows, type AgentName } from './helpers/p1'
import {
  REMOTE_HOST,
  REMOTE_WS_NAME,
  addRemoteWorkspace,
  installFakeRemote,
  killFakeRemote,
  launchWithRemote
} from './helpers/remote'
import { installOnTheMachine, koloftRunIn, rowOfTab } from './helpers/remoteTab'
import { EVERY_KIND_OF_TAB } from './helpers/sessionKinds'

const ADDRESS = 'sam.shop@example.com'
const KEY = 'abcdefghijklmnop'
const OTHER_ADDRESS = 'sam.home@example.com'
const OTHER_KEY = 'qrstuvwxyzabcdef'
const DANA = 'Dana Lee <dana@example.org>'
const KIM = 'Kim Fox <kim@example.org>'
const OWNER = `Sam <${ADDRESS}>`
const WHAT_THE_SWITCHES_DO =
  'Koloft reads the mails in the inbox of each one that is on, and sends them to your signed-in AI tools to find what needs you. It changes nothing in Gmail.'
const MINUTE_MS = 60_000
const DAY_IN_MINUTES = 24 * 60
const A_CASE_WITHOUT_A_SESSION_TAKES_MS = 150_000
const A_CASE_THAT_STARTS_EVERY_AGENT_TAKES_MS = 400_000
const A_STARTED_SESSION_ENDS_ITS_FIRST_TURN_WITHIN_MS = 90_000

let lastId = 1870000000000000000n
const nextId = (): string => String(++lastId)

function mail(about: Partial<FakeMail> & { text: string; minutesAgo: number }): FakeMail {
  const { text, minutesAgo, ...rest } = about
  return {
    id: nextId(),
    folder: 'inbox',
    from: DANA,
    to: OWNER,
    date: new Date(Date.now() - minutesAgo * MINUTE_MS).toISOString(),
    body: { type: 'text/plain', text },
    ...rest
  }
}

const theAiSays = (env: E2EEnv, asked: [FakeMail, Rank][]): void =>
  theAiRanks(
    env,
    asked.map(([newest, rank]) => [{ at: Date.parse(newest.date!) }, rank])
  )

const whatTheAiGot = (env: E2EEnv): string =>
  fs.readFileSync(path.join(env.home, 'fake-claude-assist-asked.txt'), 'utf8')

const expectNoFilterForTheSender = (page: Page): Promise<void> =>
  expect(page.locator('.ibx-fbar .ibx-pill .fk')).toHaveText(['Sort', 'Source', 'Account'])

const withoutSpaces = (text: string): string => text.replace(/\s+/g, '')

async function inAnApp(
  env: E2EEnv,
  gmail: FakeGmail,
  body: (page: Page, app: ElectronApplication) => Promise<void>
): Promise<void> {
  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    await body(page, app)
  } finally {
    await quitAndClose(app)
    await gmail.close()
  }
}

async function connectAndTurnOn(page: Page): Promise<void> {
  await connectFromSettings(page, ADDRESS, KEY)
  await turnInTheInbox(page, ADDRESS, { on: true })
  await openInboxPage(page)
}

test.setTimeout(A_CASE_WITHOUT_A_SESSION_TAKES_MS)

test('Settings ▸ Inbox sends me to Connectors while no mailbox is connected; each connected one then has a switch there, off at first, and only one that is on is read and has cards; turning it off takes its cards away without waiting for the next look, leaves those of my other mailbox and puts nothing into Done', async ({
  env
}) => {
  const gmail = await gmailFor(env)
  aLineMinuteIsShort(env)
  delete env.launchEnv.KOLOFT_INBOX_LINE_MINUTE_MS
  const shop = mail({ subject: 'The checkout is broken', text: 'Nobody can pay.', minutesAgo: 20 })
  const home = mail({ subject: 'Your lease ends', text: 'Do you stay?', minutesAgo: 10 })
  const shopMailbox = gmail.addMailbox(ADDRESS, KEY, [shop])
  gmail.addMailbox(OTHER_ADDRESS, OTHER_KEY, [home])

  await inAnApp(env, gmail, async (page) => {
    const settings = await openInboxSettings(page)
    await expect(settings).toContainText('No mailbox connected yet.')
    await expect(settings).toContainText(WHAT_THE_SWITCHES_DO)
    await settings.getByRole('button', { name: 'Connect one in Connectors' }).click()
    await expect(settings.locator('.set-ph h3')).toHaveText('Connectors')
    await connectInThePane(page, ADDRESS, KEY)
    await connectInThePane(page, OTHER_ADDRESS, OTHER_KEY)
    await closeSettings(page)

    await openInboxSettings(page)
    await expect(settings).not.toContainText('No mailbox connected yet.')
    await expect(settings).toContainText(WHAT_THE_SWITCHES_DO)
    for (const address of [ADDRESS, OTHER_ADDRESS])
      await expect(rowOf(page, address).getByRole('switch')).toBeChecked({ checked: false })
    await closeSettings(page)
    await openInboxPage(page)
    const commandsBeforeItIsOn = [...shopMailbox.commands]

    theAiSays(env, [[home, { score: 40 }]])
    await turnInTheInbox(page, OTHER_ADDRESS, { on: true })
    await expectCards(page, ['Your lease ends'])
    expect(shopMailbox.commands).toEqual(commandsBeforeItIsOn)
    expect(whatTheAiGot(env)).not.toContain('The checkout is broken')

    theAiSays(env, [[shop, { score: 80 }]])
    await turnInTheInbox(page, ADDRESS, { on: true })
    await expectCards(page, ['The checkout is broken', 'Your lease ends'])

    await turnInTheInbox(page, ADDRESS, { on: false })
    await expectCards(page, ['Your lease ends'])
    await nothingIsInDone(page)
  })
})

test('a conversation in my inbox that needs me is one card with the mailbox and the person, its subject, the new words of its newest mail, “Open in Gmail” and the button the AI wrote, and brings no filter for the person; a newsletter gets none; what is old, archived, in spam or in the trash, or only from me never reaches the AI; and the mailbox stays as it was, unread mails too', async ({
  env
}) => {
  const gmail = await gmailFor(env)
  aLineMinuteIsShort(env)
  const first = mail({ subject: 'Checkout is broken', text: 'Card payments fail.', minutesAgo: 90 })
  const newest = mail({
    thread: first.id,
    from: KIM,
    subject: 'Re: Checkout is broken',
    text: 'It fails for every customer since noon.\r\n\r\nOn Mon, 28 Dec 2026 at 10:00, Dana Lee <dana@example.org> wrote:\r\n> Card payments fail.',
    minutesAgo: 30
  })
  const newsletter = mail({ subject: 'Ten tips for shops', text: 'Tip one.', minutesAgo: 10 })
  const stayOut = [
    mail({ subject: 'Forty days old', text: 'x', minutesAgo: 40 * DAY_IN_MINUTES }),
    mail({ subject: 'Already archived', text: 'x', minutesAgo: 5, folder: 'mail' }),
    mail({ subject: 'You won a phone', text: 'x', minutesAgo: 5, folder: 'spam' }),
    mail({ subject: 'Thrown away', text: 'x', minutesAgo: 5, folder: 'trash' }),
    mail({
      subject: 'Only from me',
      text: 'x',
      minutesAgo: 5,
      folder: 'sent',
      from: OWNER,
      to: KIM
    })
  ]
  const mailbox = gmail.addMailbox(ADDRESS, KEY, [first, newest, newsletter, ...stayOut])
  const before = mailbox.state()
  theAiSays(env, [
    [newsletter, { score: 5, skip: true }],
    [newest, { score: 80, why: 'customers cannot pay', do: 'Fix the checkout', where: 'w2' }]
  ])

  await inAnApp(env, gmail, async (page) => {
    await connectAndTurnOn(page)
    await expectCards(page, ['Checkout is broken'])
    const its = card(page, 'Checkout is broken')
    await expect(its.locator('.ibx-tag')).toHaveText(`Gmail · ${ADDRESS} · Kim Fox`)
    await expectNoFilterForTheSender(page)
    await expect(its.locator('.ibx-what')).toHaveText('Checkout is broken')
    await expect(its).toContainText('Here because: customers cannot pay')
    await expect(its.locator('.ibx-quote')).toHaveText(
      'Kim FoxIt fails for every customer since noon.'
    )
    await expect(its.locator('.ibx-acts').getByRole('button')).toHaveText([
      'Open in Gmail ›',
      'Starts in ws-b ▾',
      'Fix the checkout'
    ])

    await its.getByRole('button', { name: 'Open in Gmail' }).click()
    await expect
      .poll(() =>
        fs.existsSync(env.externalOpens) ? fs.readFileSync(env.externalOpens, 'utf8') : ''
      )
      .toContain(
        `https://mail.google.com/mail/?authuser=${encodeURIComponent(ADDRESS)}#all/${BigInt(first.id).toString(16)}`
      )

    const asked = whatTheAiGot(env)
    expect(asked).toContain('Ten tips for shops')
    for (const { subject } of stayOut) expect(asked).not.toContain(subject)
    expect(mailbox.state()).toEqual(before)
    expect(gmail.sent).toEqual([])
  })
})

interface Place {
  row: string
  name: string
  where: string
  remote: boolean
}

const saidToEachAtItsLaunch = (env: E2EEnv, backend: BackendId, remote: boolean): string =>
  EVERY_KIND_OF_TAB.filter((kind) => kind.backend === backend && kind.remote === remote)
    .flatMap((kind) => kind.launches(env))
    .flatMap((launch) => launch.argv)
    .join('\n')

async function everyAgentReadsTheConversationItsButtonIsAbout(
  page: Page,
  env: E2EEnv,
  gmail: FakeGmail,
  { row: ws, name, where, remote }: Place
): Promise<void> {
  const about = SESSION_BACKENDS.map((backend, i) => {
    const subject = `A question for ${BACKEND_LABEL[backend]}`
    const first = mail({ subject, text: `First-words-${backend}`, minutesAgo: 90 + i })
    const newest = mail({
      subject: `Re: ${subject}`,
      thread: first.id,
      text: `Newest-words-${backend}`,
      minutesAgo: 30 + i
    })
    return { backend, subject, first, newest, button: `Answer ${BACKEND_LABEL[backend]}` }
  })
  const mailbox = gmail.addMailbox(
    ADDRESS,
    KEY,
    about.flatMap(({ first, newest }) => [first, newest])
  )
  const before = mailbox.state()
  theAiSays(
    env,
    about.map(({ newest, button }, i) => [newest, { score: 90 - i, do: button, where }])
  )
  await connectAndTurnOn(page)
  await expectCards(
    page,
    about.map(({ subject }) => subject)
  )

  for (const [i, { backend, subject, first, newest, button }] of about.entries()) {
    await page.evaluate(
      (defaultBackend) =>
        window.api.settings.set({
          sessionMethods: { defaultBackend, enabled: { claude: true, codex: true, agy: true } }
        }),
      backend
    )
    const its = card(page, subject)
    const known = await tabIds(page, ws)
    await expect(its).toContainText(`Starts in ${name}`)
    await its.getByRole('button', { name: button, exact: true }).click()
    if (i === 0) {
      await expect(its).toContainText('Start the session in which workspace?')
      await expect(its.locator('.ibx-places .on')).toHaveText(name)
      await its.getByRole('button', { name: `Always use ${ADDRESS} in ${name}` }).click()
      await its.getByRole('button', { name: 'Start', exact: true }).click()
    }
    await expect(wsRows(page, ws)).toHaveCount(known.length + 1, {
      timeout: A_STARTED_SESSION_ENDS_ITS_FIRST_TURN_WITHIN_MS
    })
    const newTab = async (): Promise<string | undefined> =>
      (await tabIds(page, ws)).find((id) => !known.includes(id))
    await expect
      .poll(newTab, { timeout: A_STARTED_SESSION_ENDS_ITS_FIRST_TURN_WITHIN_MS })
      .toBeTruthy()
    const tab = (await newTab())!
    await expect(rowOfTab(page, tab)).toHaveClass(/\bst-waiting\b/, {
      timeout: A_STARTED_SESSION_ENDS_ITS_FIRST_TURN_WITHIN_MS
    })
    const command = `gmail read ${newest.id} --conversation --account ${ADDRESS}`
    await expect
      .poll(async () =>
        withoutSpaces(saidToEachAtItsLaunch(env, backend, remote) + (await terminalText(page, tab)))
      )
      .toContain(withoutSpaces(`koloft ${command}`))
    const read = await koloftRunIn(page, tab, command)
    expect(read.exit, read.said).toBe('0')
    expect(read.said).toContain(first.body!.text)
    expect(read.said).toContain(newest.body!.text)

    await openInboxPage(page)
    await expect(its).toHaveCount(0)
  }
  await expect(cards(page)).toHaveCount(0)
  await showTab(page, 'closed')
  for (const { subject } of about)
    await expect(card(page, subject).locator('.ibx-dstat')).toContainText('Handed to')
  expect(mailbox.state()).toEqual(before)
  expect(gmail.sent).toEqual([])
}

test('the button on a mail starts a session on this Mac where the AI says; the first asks once to use the mailbox there, the next start at once; and Claude Code, Codex and Antigravity are each told to read the whole conversation, and can', async ({
  env
}) => {
  test.setTimeout(A_CASE_THAT_STARTS_EVERY_AGENT_TAKES_MS)
  const gmail = await gmailFor(env)
  aLineMinuteIsShort(env)
  for (const backend of SESSION_BACKENDS)
    installAgentFor(env, BACKEND_LABEL[backend] as AgentName, env.workspaces.b)
  await inAnApp(env, gmail, (page) =>
    everyAgentReadsTheConversationItsButtonIsAbout(page, env, gmail, {
      row: 'ws-b',
      name: 'ws-b',
      where: 'w2',
      remote: false
    })
  )
})

test('the button on a mail starts a session in a workspace on another machine where the AI says; the first asks once to use the mailbox there, the next start at once; and Claude Code, Codex and Antigravity are each told to read the whole conversation, and can', async ({
  env
}) => {
  test.setTimeout(A_CASE_THAT_STARTS_EVERY_AGENT_TAKES_MS)
  const gmail = await gmailFor(env)
  aLineMinuteIsShort(env)
  installFakeRemote(env)
  for (const backend of SESSION_BACKENDS) installOnTheMachine(env, backend)
  const { app, page } = await launchWithRemote(env)
  try {
    await addRemoteWorkspace(page, env)
    await everyAgentReadsTheConversationItsButtonIsAbout(page, env, gmail, {
      row: REMOTE_WS_NAME,
      name: `${REMOTE_HOST}:${REMOTE_WS_NAME}`,
      where: 'w3',
      remote: true
    })
  } finally {
    await quitAndClose(app)
    await gmail.close()
    killFakeRemote(env)
  }
})

test('the first look at a mailbox rings for nothing, not even for a High card; a High mail that comes in later rings on this Mac and on my phone with its subject, the sender and the mailbox, and none of its words', async ({
  env
}) => {
  const CHANNEL = '222'
  const gmail = await gmailFor(env)
  aLineMinuteIsShort(env)
  seedSettings(env, {
    assist: { backend: 'claude' },
    discord: {
      userId: '555',
      userName: 'sam',
      channel: { guildId: '111', channelId: CHANNEL, name: 'koloft-all' }
    }
  })
  const discord = await startFakeDiscord(env)
  const waiting = mail({ subject: 'The domain runs out', text: 'Renew it today.', minutesAgo: 60 })
  const mailbox = gmail.addMailbox(ADDRESS, KEY, [waiting])
  theAiSays(env, [[waiting, { score: 95, level: 'high' }]])

  try {
    await inAnApp(env, gmail, async (page, app) => {
      await expect.poll(() => discord.identifies, { timeout: SHOWS_WITHIN_MS }).toBe(1)
      await connectAndTurnOn(page)
      await expectCards(page, ['The domain runs out'])
      await expect(card(page, 'The domain runs out').locator('.ibx-lvp')).toHaveText('High')

      const secret = 'The vault code is giraffe-4711.'
      const urgent = mail({ from: KIM, subject: 'The shop is down', text: secret, minutesAgo: 0 })
      theAiSays(env, [[urgent, { score: 99, level: 'high' }]])
      mailbox.putIn(urgent)
      await expectCards(page, ['The domain runs out', 'The shop is down'])
      await expect(card(page, 'The shop is down')).toContainText(secret)

      const highCards = (): string[] =>
        discord.posted.filter((p) => p.content.includes('Inbox · High')).map((p) => p.content)
      await expect.poll(highCards, { timeout: SHOWS_WITHIN_MS }).toHaveLength(1)
      expect(highCards()[0]).toContain('**Inbox · High** · Gmail')
      expect(highCards()[0]).toContain(`The shop is down\n-# ${ADDRESS} · Kim Fox`)
      expect(JSON.stringify(discord.posted)).not.toContain('giraffe')
      expect((await osOutlets(app)).notifications).toEqual([
        { title: 'The shop is down', body: `Gmail · ${ADDRESS} · Kim Fox` }
      ])
    })
  } finally {
    await discord.close()
  }
})

test('a mail I answered goes to Done as “You answered it” once nothing is owed, and one I archived as “No longer in your inbox”, also when I did it while Koloft was closed; one I did not touch stays, and the archived one comes back as the same card when they write again', async ({
  env
}) => {
  const gmail = await gmailFor(env)
  aLineMinuteIsShort(env)
  const [answered, archived, answeredLater, archivedLater, untouched] = [
    'The price for ten',
    'The old invoice',
    'The date for lunch',
    'The parking permit',
    'The broken lamp'
  ].map((subject, i) => mail({ subject, text: `About: ${subject}`, minutesAgo: 60 - i }))
  const all = [answered, archived, answeredLater, archivedLater, untouched]
  const mailbox = gmail.addMailbox(ADDRESS, KEY, all)
  const answer = ({ id, subject }: FakeMail): void => {
    const mine = mail({
      thread: id,
      folder: 'sent',
      from: OWNER,
      to: DANA,
      subject: `Re: ${subject}`,
      text: 'Yes, all done.',
      minutesAgo: 0
    })
    theAiSays(env, [[mine, { score: 5, skip: true }]])
    mailbox.putIn(mine)
  }
  const inDone = async (page: Page, expected: Record<string, string>): Promise<void> => {
    await showTab(page, 'closed')
    await expectCards(page, Object.keys(expected))
    await expectNoFilterForTheSender(page)
    for (const [subject, why] of Object.entries(expected))
      await expect(card(page, subject).locator('.ibx-dstat')).toContainText(why)
    await showTab(page, 'needs-you')
  }
  const whileOpen = {
    [answered.subject!]: 'You answered it',
    [archived.subject!]: 'No longer in your inbox'
  }
  theAiSays(
    env,
    all.map((one, i) => [one, { score: 90 - i }])
  )

  let app = await launchApp(env)
  try {
    let page = await app.firstWindow()
    await waitBooted(page)
    await connectAndTurnOn(page)
    await expectCards(
      page,
      all.map(({ subject }) => subject!)
    )
    const itsCard = await card(page, archived.subject!).getAttribute('data-cid')
    answer(answered)
    mailbox.archive(archived.id)
    await expectCards(
      page,
      [answeredLater, archivedLater, untouched].map(({ subject }) => subject!)
    )
    await inDone(page, whileOpen)
    await app.close()

    answer(answeredLater)
    mailbox.archive(archivedLater.id)
    app = await launchApp(env)
    page = await app.firstWindow()
    await waitBooted(page)
    await openInboxPage(page)
    await expectCards(page, [untouched.subject!])
    await inDone(page, {
      ...whileOpen,
      [answeredLater.subject!]: 'You answered it',
      [archivedLater.subject!]: 'No longer in your inbox'
    })

    const again = mail({
      thread: archived.id,
      subject: `Re: ${archived.subject}`,
      text: 'You still owe us.',
      minutesAgo: 0
    })
    theAiSays(env, [[again, { score: 70 }]])
    mailbox.putIn(again)
    await expectCards(page, [archived.subject!, untouched.subject!])
    await expect(card(page, archived.subject!)).toHaveAttribute('data-cid', itsCard!)
  } finally {
    await quitAndClose(app)
    await gmail.close()
  }
})
