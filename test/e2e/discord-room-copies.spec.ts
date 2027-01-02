import fs from 'fs'
import path from 'path'
import type { ServerResponse } from 'http'
import type { ElectronApplication, Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { installAgy, installCodex, seedSettings, type E2EEnv } from './helpers/env'
import { terminalText, waitBooted, waitConductorStarted } from './helpers/p1'
import {
  OPEN_A_FORM,
  startFakeDiscord,
  type FakeDiscord,
  type FakePost,
  type FakeThread
} from './helpers/fakeDiscord'
import {
  addRemoteWorkspace,
  installCodexOnFakeRemote,
  installFakeRemote,
  installRemoteAgy,
  killFakeRemote,
  machineHome,
  remoteDir,
  REMOTE_WS_NAME
} from './helpers/remote'
import { runGit } from './helpers/gitFixture'
import { hostResolverSwitch, startEchoServer, type FixtureServer } from './helpers/fixtureServer'
import { FAILING_TURN, holdTheFailingTurn } from './helpers/failingTurn'
import type { BackendId, SessionInfo } from '../../src/shared/types'

test.setTimeout(240_000)

const OWNER = { id: '555', username: 'letian' }
const CHANNEL = '222'
const STARTS_AND_ANSWERS_MS = 90_000
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const PNG_HEIGHT_AT = 20
const PLAN_PAGE_HEIGHT_PX = 2000
const A_FAILING_TURN_WELL_WITHIN_THE_TIME_A_PAGE_HAS_TO_LOAD_MS = 1000
const A_HELD_CARD_IS_CHECKED_AGAIN_QUICKLY_IN_TESTS_MS = 500

const isPng = (data: Buffer): boolean =>
  data.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)

const pngHeight = (data: Buffer): number => data.readUInt32BE(PNG_HEIGHT_AT)

const unwrapped = (s: string): string => s.replace(/\s/g, '')

function seedButler(env: E2EEnv): void {
  seedSettings(env, {
    hintsOff: true,
    assist: { backend: 'claude' },
    discord: {
      userId: OWNER.id,
      userName: OWNER.username,
      channel: { guildId: '111', channelId: CHANNEL, name: 'koloft-all' }
    }
  })
}

async function connected(
  env: E2EEnv,
  fake: FakeDiscord
): Promise<{ app: ElectronApplication; page: Page }> {
  env.launchEnv.KOLOFT_HELD_ASKS_CHECK_MS = String(A_HELD_CARD_IS_CHECKED_AGAIN_QUICKLY_IN_TESTS_MS)
  const app = await launchApp(env)
  const page = await app.firstWindow()
  await waitBooted(page)
  await expect.poll(() => fake.identifies).toBe(1)
  await waitConductorStarted(env, STARTS_AND_ANSWERS_MS)
  return { app, page }
}

async function roomOfANewSession(
  page: Page,
  fake: FakeDiscord,
  workspace: string,
  backend: BackendId = 'claude'
): Promise<{ room: FakeThread; session: SessionInfo }> {
  fake.say(OWNER, `/koloft session new --workspace ${workspace} --backend ${backend} -- warm up`)
  await expect
    .poll(() => fake.threads.filter((t) => t.parent_id === CHANNEL).length, {
      timeout: STARTS_AND_ANSWERS_MS
    })
    .toBe(1)
  const room = fake.threads.find((t) => t.parent_id === CHANNEL)!
  let session: SessionInfo | undefined
  await expect
    .poll(
      async () => {
        const all = await page.evaluate(() => window.api.sessions.list())
        session = all.find((s) => s.alive && !s.overseer && s.backendId === backend && s.sessionId)
        return !!session
      },
      { timeout: STARTS_AND_ANSWERS_MS }
    )
    .toBe(true)
  await expect
    .poll(() =>
      fake.posted.some((p) => p.channelId === room.id && p.content.includes('where it is'))
    )
    .toBe(true)
  return { room, session: session! }
}

function shows(page: Page, fake: FakeDiscord, room: FakeThread, session: SessionInfo) {
  return async (args: string, reply: string): Promise<FakePost> => {
    const before = fake.posted.filter((p) => p.files.length).length
    fake.say(OWNER, `/koloft ${args}`, { channelId: room.id })
    await expect
      .poll(async () => unwrapped(await terminalText(page, session.tabId)), {
        timeout: STARTS_AND_ANSWERS_MS
      })
      .toContain(unwrapped(reply))
    const uploads = fake.posted.filter((p) => p.files.length)
    expect(uploads).toHaveLength(before + 1)
    expect(uploads[before].channelId).toBe(room.id)
    return uploads[before]
  }
}

async function sessionNow(page: Page, session: SessionInfo): Promise<SessionInfo | undefined> {
  const all = await page.evaluate(() => window.api.sessions.list())
  return all.find((s) => s.tabId === session.tabId)
}

async function onePictureThenTheCard(fake: FakeDiscord, room: FakeThread): Promise<void> {
  const inRoom = (): FakePost[] => fake.posted.filter((p) => p.channelId === room.id)
  const cardAt = (): number => inRoom().findIndex((p) => /is waiting for you/.test(p.content))
  await expect.poll(cardAt, { timeout: STARTS_AND_ANSWERS_MS }).toBeGreaterThan(-1)
  const uploads = inRoom().filter((p) => p.files.length)
  expect(uploads).toHaveLength(1)
  expect(isPng(uploads[0].files[0].data)).toBe(true)
  expect(inRoom().indexOf(uploads[0])).toBeLessThan(cardAt())
}

const LOCAL: { backend: BackendId; install: (env: E2EEnv) => void }[] = [
  { backend: 'claude', install: () => {} },
  { backend: 'codex', install: installCodex },
  { backend: 'agy', install: installAgy }
]

const REMOTE: { backend: BackendId; install: (env: E2EEnv) => void; tuiOnTheMac?: true }[] = [
  { backend: 'claude', install: () => {} },
  { backend: 'codex', install: installCodexOnFakeRemote, tuiOnTheMac: true },
  {
    backend: 'agy',
    install: (env) => {
      installAgy(env)
      installRemoteAgy(env)
    }
  }
]

async function withPresence(
  env: E2EEnv,
  body: (page: Page, fake: FakeDiscord, presence: string) => Promise<void>
): Promise<void> {
  seedButler(env)
  const presence = path.join(env.home, 'presence.txt')
  env.launchEnv.KOLOFT_TEST_PRESENCE_FILE = presence
  const fake = await startFakeDiscord(env)
  const { app, page } = await connected(env, fake)
  try {
    await body(page, fake, presence)
  } finally {
    await quitAndClose(app)
    await fake.close()
  }
}

async function shownAtTheMacThenAsked(
  page: Page,
  fake: FakeDiscord,
  presence: string,
  backend: BackendId,
  workspace: string,
  agentHome: string,
  tuiHome: string,
  dir: string
): Promise<void> {
  const { room, session } = await roomOfANewSession(page, fake, workspace, backend)
  const said = (): Promise<string> => terminalText(page, session.tabId)
  if (backend === 'claude') {
    fake.say(OWNER, '/later /ask Ship it?|Yes|No', { channelId: room.id })
    await expect.poll(said, { timeout: STARTS_AND_ANSWERS_MS }).toContain('armed /ask')
  }
  fake.say(OWNER, 'hello there', { channelId: room.id })
  await expect
    .poll(
      () => fake.posted.some((p) => p.channelId === room.id && p.content.includes('hello there')),
      { timeout: STARTS_AND_ANSWERS_MS }
    )
    .toBe(true)

  fs.writeFileSync(presence, 'active')
  fs.writeFileSync(
    path.join(agentHome, `fake-${backend}-open-before-ask`),
    path.join(dir, 'plan.html')
  )
  fs.writeFileSync(
    path.join(tuiHome, backend === 'claude' ? 'go-later' : `fake-${backend}-ask-later`),
    ''
  )
  await expect
    .poll(async () => unwrapped(await said()), { timeout: STARTS_AND_ANSWERS_MS })
    .toContain(unwrapped("in this session's Workbench."))
  expect(await said()).not.toContain('Sent')
  await expect
    .poll(async () => (await sessionNow(page, session))?.status, {
      timeout: STARTS_AND_ANSWERS_MS
    })
    .toBe('approval')
  expect(fake.posted.some((p) => p.channelId === room.id && p.files.length)).toBe(false)

  fs.writeFileSync(presence, 'idle')
  await onePictureThenTheCard(fake, room)
}

const PAGE_HOST_THAT_IS_NOT_THE_MAC = 'remote-page.test'

function pageThatLoadsOnceLetGo(
  site: FixtureServer,
  pathname: string
): { url: string; letGo: () => void } {
  const held: ServerResponse[] = []
  let isLetGo = false
  site.route(pathname, (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' })
    res.write('<!doctype html><title>plan</title><h1>The plan</h1>')
    if (isLetGo) res.end()
    else held.push(res)
  })
  return {
    url: site.hostUrl(PAGE_HOST_THAT_IS_NOT_THE_MAC, pathname),
    letGo: () => {
      isLetGo = true
      for (const res of held) res.end()
    }
  }
}

const ASKS_ON_ITS_OWN = undefined
const RUNS_A_COMMAND_OUTSIDE_A_TURN = undefined
const KOLOFT_MAY_STOP_THE_COMMANDS_TURN_BEFORE_IT_REPLIES = undefined

const IN_THE_ROOM: Record<
  BackendId,
  {
    asks: string | typeof ASKS_ON_ITS_OWN
    answered: string
    repliesWith: string
    openTurnSays: string | undefined
  }
> = {
  claude: {
    asks: '/ask Ship it?|Yes|No',
    answered: 'Picked: Yes',
    repliesWith: 'Peer said:',
    openTurnSays: RUNS_A_COMMAND_OUTSIDE_A_TURN
  },
  codex: {
    asks: 'ask me',
    answered: 'Codex fixture answered: [Discord] ask me',
    repliesWith: 'Codex fixture answered: [Discord]',
    openTurnSays: 'Codex fixture answered: /koloft open'
  },
  agy: {
    asks: ASKS_ON_ITS_OWN,
    answered: 'Picked: Yes',
    repliesWith: 'Answer to: [Discord]',
    openTurnSays: KOLOFT_MAY_STOP_THE_COMMANDS_TURN_BEFORE_IT_REPLIES
  }
}

async function slowPicturesBeforeTheCardAndTheWords(
  env: E2EEnv,
  backend: BackendId,
  workspace: string,
  agentHome: string,
  beforeTheSession?: (page: Page) => Promise<unknown>
): Promise<void> {
  const { asks, answered, repliesWith, openTurnSays } = IN_THE_ROOM[backend]
  seedButler(env)
  env.extraArgs.push(hostResolverSwitch([PAGE_HOST_THAT_IS_NOT_THE_MAC]))
  const site = await startEchoServer()
  const shownBeforeTheCard = pageThatLoadsOnceLetGo(site, '/before-the-card')
  const shownBeforeTheWords = pageThatLoadsOnceLetGo(site, '/before-the-words')
  const fake = await startFakeDiscord(env)
  const { app, page } = await connected(env, fake)
  try {
    await beforeTheSession?.(page)
    const { room, session } = await roomOfANewSession(page, fake, workspace, backend)
    const stillSendingIsSaid = async (times: number): Promise<void> => {
      const line = unwrapped("Koloft is still sending a copy to this session's room")
      await expect
        .poll(
          async () => unwrapped(await terminalText(page, session.tabId)).split(line).length - 1,
          { timeout: STARTS_AND_ANSWERS_MS }
        )
        .toBe(times)
    }
    fs.writeFileSync(
      path.join(agentHome, `fake-${backend}-open-before-ask`),
      shownBeforeTheCard.url
    )
    if (asks === ASKS_ON_ITS_OWN)
      fs.writeFileSync(path.join(agentHome, `fake-${backend}-ask-later`), '')
    else fake.say(OWNER, asks, { channelId: room.id })
    await stillSendingIsSaid(1)
    await expect
      .poll(async () => (await sessionNow(page, session))?.asking, {
        timeout: STARTS_AND_ANSWERS_MS
      })
      .toBeTruthy()
    shownBeforeTheCard.letGo()
    await onePictureThenTheCard(fake, room)

    const inRoom = (): FakePost[] => fake.posted.filter((p) => p.channelId === room.id)
    const uploads = (): FakePost[] => inRoom().filter((p) => p.files.length)
    const card = inRoom().find((p) => /is waiting for you/.test(p.content))!
    fake.press(OWNER, card.buttons![0], room.id)
    await expect
      .poll(() => inRoom().some((p) => p.content.includes(answered)), {
        timeout: STARTS_AND_ANSWERS_MS
      })
      .toBe(true)
    holdTheFailingTurn(
      backend,
      agentHome,
      A_FAILING_TURN_WELL_WITHIN_THE_TIME_A_PAGE_HAS_TO_LOAD_MS
    )
    if (backend === 'agy')
      fs.writeFileSync(path.join(agentHome, 'fake-agy-runs-koloft-in-a-turn'), '')
    fake.say(OWNER, `/koloft open '${shownBeforeTheWords.url}'`, { channelId: room.id })
    await stillSendingIsSaid(2)
    await expect
      .poll(async () => (await sessionNow(page, session))?.status, {
        timeout: STARTS_AND_ANSWERS_MS
      })
      .toBe('waiting')
    fake.say(OWNER, 'see the picture above', { channelId: room.id })
    fake.say(OWNER, FAILING_TURN[backend].line, { channelId: room.id })
    const theTurnAfterTheWordsFailed = (): boolean =>
      inRoom().some((p) => p.content.includes('⚠ Turn failed'))
    await expect.poll(theTurnAfterTheWordsFailed, { timeout: STARTS_AND_ANSWERS_MS }).toBe(true)
    const wordsAt = (): number =>
      inRoom().findIndex(
        (p) => p.content.startsWith(repliesWith) && p.content.includes('see the picture above')
      )
    const reportAt = (): number => inRoom().findIndex((p) => p.content.includes('ran /koloft open'))
    expect(uploads()).toHaveLength(1)
    expect(wordsAt()).toBe(-1)
    expect(reportAt()).toBe(-1)
    shownBeforeTheWords.letGo()
    await expect.poll(wordsAt, { timeout: STARTS_AND_ANSWERS_MS }).toBeGreaterThan(-1)
    await expect.poll(reportAt, { timeout: STARTS_AND_ANSWERS_MS }).toBeGreaterThan(-1)
    expect(uploads()).toHaveLength(2)
    const secondPictureAt = inRoom().indexOf(uploads()[1])
    expect(secondPictureAt).toBeLessThan(wordsAt())
    expect(secondPictureAt).toBeLessThan(reportAt())
    if (openTurnSays)
      expect(secondPictureAt).toBeLessThan(
        inRoom().findIndex((p) => p.content.startsWith(openTurnSays))
      )
  } finally {
    await quitAndClose(app)
    await fake.close()
    await site.close()
  }
}

function fixtureFiles(dir: string): void {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'plan.html'),
    `<!doctype html><title>plan</title><h1 style="height:${PLAN_PAGE_HEIGHT_PX}px">The plan</h1>`
  )
  fs.writeFileSync(
    path.join(dir, 'plan.md'),
    '# Plan\n\n| step | who |\n|---|---|\n| ship | me |\n\n```mermaid\ngraph TD; A-->B\n```\n'
  )
  fs.writeFileSync(path.join(dir, 'notes.bin'), 'some bytes')
  fs.writeFileSync(path.join(dir, 'app.ts'), 'const a = 1\n')
  if (!fs.existsSync(path.join(dir, '.git'))) runGit(dir, 'init', '-q')
  runGit(dir, 'add', 'app.ts')
  runGit(dir, 'commit', '-q', '-m', 'app')
  fs.writeFileSync(path.join(dir, 'app.ts'), 'const a = 2\n')
}

test.describe('Discord rooms: what a session shows the owner at the Mac also reaches its room on the phone', () => {
  test('in a local session’s room, koloft open sends an HTML file as a picture, Markdown as text with the file and a line for each diagram, any other file as itself, and koloft diff a picture of the changes, none of it in the butler’s channel; its sudo password card goes to the room too, and the password typed there reaches sudo', async ({
    env
  }) => {
    seedButler(env)
    const dir = path.join(env.home, 'shown')
    fixtureFiles(dir)
    const fake = await startFakeDiscord(env)
    const { app, page } = await connected(env, fake)
    try {
      const { room, session } = await roomOfANewSession(page, fake, 'ws-a')
      const show = shows(page, fake, room, session)
      const where = "this session's room on the owner's Discord"

      const picture = await show(
        `open ${path.join(dir, 'plan.html')}`,
        `Sent a picture of the page to ${where}.`
      )
      expect(isPng(picture.files[0].data)).toBe(true)

      const doc = await show(`open ${path.join(dir, 'plan.md')}`, `Sent it to ${where} as text`)
      expect(doc.content).toContain('**ship**\n> who: me')
      expect(doc.content).toContain('see it on the Mac')
      expect(doc.files.map((f) => f.name)).toEqual(['plan.md'])

      const file = await show(`open ${path.join(dir, 'notes.bin')}`, `Sent the file to ${where}.`)
      expect(file.files).toEqual([
        expect.objectContaining({ name: 'notes.bin', text: 'some bytes' })
      ])

      const diff = await show(
        `diff ${path.join(dir, 'app.ts')}`,
        `Sent a picture of its changes to ${where}.`
      )
      expect(isPng(diff.files[0].data)).toBe(true)
      expect(fake.posted.some((p) => p.channelId === CHANNEL && p.files.length)).toBe(false)

      fake.say(
        OWNER,
        `/sh "$(dirname "$(command -v koloft)")/koloft-askpass" 'Password:' && echo got-it`,
        { channelId: room.id }
      )
      const sudoCard = (): FakePost | undefined =>
        fake.posted.find((p) => /asks for your sudo password/.test(p.content))
      await expect.poll(sudoCard, { timeout: STARTS_AND_ANSWERS_MS }).toBeTruthy()
      const card = sudoCard()!
      expect(card.channelId).toBe(room.id)
      fake.press(OWNER, card.buttons![0], room.id)
      await expect
        .poll(() => fake.callbacks.find((c) => c.type === OPEN_A_FORM)?.data.custom_id)
        .toBe(card.buttons![0].id)
      fake.submit(OWNER, card.buttons![0].id, 'hunter2-room', room.id)
      await expect
        .poll(() => terminalText(page, session.tabId), { timeout: STARTS_AND_ANSWERS_MS })
        .toContain('hunter2-room\ngot-it')
    } finally {
      await quitAndClose(app)
      await fake.close()
    }
  })

  for (const { backend, install } of LOCAL)
    test(`a picture a local ${backend} session shows while the owner is at the Mac, in the turn that asks them, reaches its room once, just before the question card that goes out after the owner left`, async ({
      env
    }) => {
      install(env)
      const dir = path.join(env.home, 'shown')
      fixtureFiles(dir)
      await withPresence(env, (page, fake, presence) =>
        shownAtTheMacThenAsked(page, fake, presence, backend, 'ws-a', env.home, env.home, dir)
      )
    })

  for (const { backend, install } of LOCAL)
    test(`a page whose picture takes longer than koloft open waits, shown by a local ${backend} session in the turn that asks the owner away, reaches its room before the question card; shown while no question is open, it reaches the room before the words of a turn that ends while it is still sending`, async ({
      env
    }) => {
      install(env)
      await slowPicturesBeforeTheCardAndTheWords(env, backend, 'ws-a', env.home)
    })

  for (const { backend, install } of REMOTE)
    test(`a page whose picture takes longer than koloft open waits, shown by a ${backend} session on another machine in the turn that asks the owner away, reaches its room before the question card; shown while no question is open, it reaches the room before the words of a turn that ends while it is still sending`, async ({
      env
    }) => {
      test.setTimeout(300_000)
      installFakeRemote(env)
      install(env)
      try {
        await slowPicturesBeforeTheCardAndTheWords(
          env,
          backend,
          REMOTE_WS_NAME,
          machineHome(env),
          (page) => addRemoteWorkspace(page, env)
        )
      } finally {
        killFakeRemote(env)
      }
    })

  for (const { backend, install, tuiOnTheMac } of REMOTE)
    test(`a picture a ${backend} session on another machine shows while the owner is at the Mac, in the turn that asks them, reaches its room once, just before the question card that goes out after the owner left`, async ({
      env
    }) => {
      test.setTimeout(300_000)
      installFakeRemote(env)
      install(env)
      const dir = remoteDir(env)
      fixtureFiles(dir)
      try {
        await withPresence(env, async (page, fake, presence) => {
          await addRemoteWorkspace(page, env)
          await shownAtTheMacThenAsked(
            page,
            fake,
            presence,
            backend,
            REMOTE_WS_NAME,
            machineHome(env),
            tuiOnTheMac ? env.home : machineHome(env),
            dir
          )
        })
      } finally {
        killFakeRemote(env)
      }
    })

  test('in the room of a session on another machine, its files are pulled from there and sent, and an HTML file there goes as a picture of the whole page, as from a session on this Mac', async ({
    env
  }) => {
    test.setTimeout(300_000)
    seedButler(env)
    installFakeRemote(env)
    const dir = remoteDir(env)
    fixtureFiles(dir)
    const fake = await startFakeDiscord(env)
    const { app, page } = await connected(env, fake)
    try {
      await addRemoteWorkspace(page, env)
      const { room, session } = await roomOfANewSession(page, fake, REMOTE_WS_NAME)
      const show = shows(page, fake, room, session)
      const where = "this session's room on the owner's Discord"

      const doc = await show(`open ${path.join(dir, 'plan.md')}`, `Sent it to ${where} as text`)
      expect(doc.content).toContain('**ship**\n> who: me')
      expect(doc.files.map((f) => f.name)).toEqual(['plan.md'])

      const picture = await show(
        `open ${path.join(dir, 'plan.html')}`,
        `Sent a picture of the page to ${where}.`
      )
      expect(isPng(picture.files[0].data)).toBe(true)
      expect(pngHeight(picture.files[0].data)).toBeGreaterThanOrEqual(PLAN_PAGE_HEIGHT_PX)

      const diff = await show(
        `diff ${path.join(dir, 'app.ts')}`,
        `Sent a picture of its changes to ${where}.`
      )
      expect(isPng(diff.files[0].data)).toBe(true)
    } finally {
      await quitAndClose(app)
      await fake.close()
      killFakeRemote(env)
    }
  })
})
