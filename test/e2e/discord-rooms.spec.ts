import fs from 'fs'
import path from 'path'
import type { ElectronApplication, Page } from '@playwright/test'
import {
  test,
  expect,
  launchApp,
  ownerIsAtTheMac,
  pendingAttention,
  quitAndClose
} from './helpers/app'
import {
  asLiteralRegex,
  installAgy,
  installCodex,
  seedSettings,
  trustInAgy,
  type E2EEnv
} from './helpers/env'
import {
  centerTerm,
  crashesAndOpensAgain,
  killSession,
  koloftMessagesIn,
  messagingSocketIn,
  newSessionInWith,
  readAllCalls,
  REPLY_HANDED_OVER_BUT_IT_ECHOES_A_TAG,
  runIn,
  startSessionIn,
  terminalText,
  transcriptFile,
  waitBooted,
  waitConductorStarted,
  waitRemoteFakeClaudeStartupTurnsEnded,
  waitRemoteFakeClaudeTurnsEnded,
  waitStartupTurnOver,
  wsRows,
  type AgentName
} from './helpers/p1'
import {
  startFakeDiscord,
  type FakeDiscord,
  type FakePost,
  type FakeThread
} from './helpers/fakeDiscord'
import { fakeCodexLog, type CodexWireLine } from './helpers/codex'
import { FAILING_TURN, failingTurnShowsWorkingMs, holdTheFailingTurn } from './helpers/failingTurn'
import {
  addRemoteWorkspace,
  agyReady,
  installCodexOnFakeRemote,
  installFakeRemote,
  installRemoteAgy,
  killFakeRemote,
  machineClaudeTranscript,
  machineCodexLog,
  machineHome,
  mirrorProjectsRoot,
  promptContextsOnTheMachine,
  REMOTE_HOST,
  REMOTE_WS_NAME
} from './helpers/remote'
import { howTheButlerAnswers, howToAnswer } from './helpers/answerByCode'
import { koloftRunIn } from './helpers/remoteTab'
import type { BackendId, SessionInfo } from '../../src/shared/types'
import { crossSessionLine, writeLine } from '../../src/agents/claude/main/crossSessionMessage'
import { mirrorHookDir } from '../../src/main/remote/paths'
import { agentSessionId, identityOf } from '../../src/shared/sessionBackend'
import { agentManifest } from '../../src/core/agent/registry'
import { nudgeWords } from '../../src/plugins/sessions/main/stoppedNudge'
import { NO_TAKEN_WORDS_NOT_SENT } from '../../src/plugins/sessions/main/dialog'
import { CLOSED_IN_ROOM, STARTED_OVER_IN_ROOM } from '../../src/plugins/discord/main/rooms'
import { NOT_FROM_THE_RELAY } from '../../src/plugins/discord/shared/hookRules'
import { NOT_SENT_BY_KOLOFT } from '../../src/plugins/sessions/shared/hookRules'

test.setTimeout(180_000)

const OWNER = { id: '555', username: 'letian' }
const CHANNEL = '222'
const STARTS_AND_ANSWERS_MS = 90_000
const A_QUESTION_STILL_OWED_IS_ASKED_ON_OPENING_WITHIN_MS = 10_000
const ONE_DAY_MINUTES = 1440
const DISCORD_NO_PUSH_FLAG = 1 << 12
const AGENT_NAME: Record<BackendId, AgentName> = {
  claude: 'Claude',
  codex: 'Codex',
  agy: 'Antigravity'
}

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
  const app = await launchApp(env)
  const page = await app.firstWindow()
  await waitBooted(page)
  await expect.poll(() => fake.identifies).toBe(1)
  await waitConductorStarted(env, STARTS_AND_ANSWERS_MS)
  return { app, page }
}

function inRoom(fake: FakeDiscord, threadId: string): string[] {
  return fake.posted.filter((p) => p.channelId === threadId).map((p) => p.content)
}

function inLobby(fake: FakeDiscord): string[] {
  return fake.posted.filter((p) => p.channelId === CHANNEL).map((p) => p.content)
}

async function theRoom(fake: FakeDiscord): Promise<FakeThread> {
  await expect
    .poll(() => fake.threads.filter((t) => t.parent_id === CHANNEL).length, {
      timeout: STARTS_AND_ANSWERS_MS
    })
    .toBe(1)
  return fake.threads.find((t) => t.parent_id === CHANNEL)!
}

async function sessionOf(page: Page, backend: BackendId): Promise<SessionInfo> {
  let found: SessionInfo | undefined
  await expect
    .poll(
      async () => {
        const all = await page.evaluate(() => window.api.sessions.list())
        found = all.find((s) => s.alive && !s.overseer && s.backendId === backend && s.sessionId)
        return !!found
      },
      { timeout: STARTS_AND_ANSWERS_MS }
    )
    .toBe(true)
  return found!
}

async function itsTurnHasEnded(page: Page, sessionId: string): Promise<void> {
  await expect
    .poll(async () => (await pendingAttention(page)).some((e) => e.sessionId === sessionId), {
      timeout: STARTS_AND_ANSWERS_MS
    })
    .toBe(true)
}

const HELD_WHILE_THIS_FILE_IS_THERE: Record<BackendId, string> = {
  claude: 'fake-claude-peer-turn-held',
  codex: 'fake-codex-turn-held',
  agy: 'fake-agy-turn-held'
}

async function talkedToInItsRoom(
  page: Page,
  fake: FakeDiscord,
  agentHome: string,
  backend: BackendId,
  workspace: string,
  onTheMachine?: (session: SessionInfo, messageId: string) => Promise<void>
): Promise<void> {
  fake.say(OWNER, `/koloft session new --workspace ${workspace} --backend ${backend} -- warm up`)
  const room = await theRoom(fake)
  expect(room.auto_archive_duration).toBe(ONE_DAY_MINUTES)
  await expect
    .poll(() => fake.threadMembers)
    .toContainEqual({ threadId: room.id, userId: OWNER.id })
  const butler = (await page.evaluate(() => window.api.sessions.list())).find((s) => s.overseer)!
  await expect
    .poll(() => terminalText(page, butler.tabId), { timeout: STARTS_AND_ANSWERS_MS })
    .toContain(`<#${room.id}>`)
  await expect.poll(() => inRoom(fake, room.id).some((p) => p.includes('where it is'))).toBe(true)
  const session = await sessionOf(page, backend)
  const onTheMachineToo =
    session.remote?.host === REMOTE_HOST || identityOf(session.sessionId)?.sourceId === REMOTE_HOST
  expect(onTheMachineToo).toBe(workspace === REMOTE_WS_NAME)

  await expect
    .poll(async () => (await sessionOf(page, backend)).status, { timeout: STARTS_AND_ANSWERS_MS })
    .toBe('waiting')
  const asked = fake.say(OWNER, 'how is the room', { channelId: room.id })
  await expect
    .poll(() => inRoom(fake, room.id).some((p) => p.includes('how is the room')), {
      timeout: STARTS_AND_ANSWERS_MS
    })
    .toBe(true)
  await onTheMachine?.(session, asked)
  expect(inLobby(fake).some((p) => p.includes('how is the room'))).toBe(false)

  const stillAnswers = path.join(agentHome, HELD_WHILE_THIS_FILE_IS_THERE[backend])
  const statusIs = (status: SessionInfo['status']): Promise<void> =>
    expect
      .poll(async () => (await sessionOf(page, backend)).status, { timeout: STARTS_AND_ANSWERS_MS })
      .toBe(status)
  const archivedTimes = (): number => fake.archived.filter((id) => id === room.id).length
  const answers = (): FakePost[] =>
    fake.posted.filter((p) => p.channelId === room.id && p.content.includes('are the links fine'))
  await statusIs('waiting')
  fs.writeFileSync(stillAnswers, '')
  fake.say(OWNER, 'are the links fine', { channelId: room.id })
  await statusIs('working')
  expect(archivedTimes()).toBe(0)
  await page.evaluate((id) => window.api.terminal.write(id, 'x'), session.tabId)
  await expect.poll(archivedTimes).toBe(1)
  expect(answers()).toEqual([])
  fs.rmSync(stillAnswers)
  await expect.poll(() => answers().length, { timeout: STARTS_AND_ANSWERS_MS }).toBe(1)
  await expect.poll(archivedTimes).toBe(2)
  expect(fake.postsBeforeArchive[fake.archived.lastIndexOf(room.id)]).toBeGreaterThan(
    fake.posted.indexOf(answers()[0])
  )
  expect(inRoom(fake, room.id)).not.toContain(CLOSED_IN_ROOM)

  await page.evaluate((id) => window.api.terminal.kill(id), session.tabId)
  await closedWithoutAPushThenArchived(fake, room.id, 3)
  expect(answers()).toHaveLength(1)
}

async function closedWithoutAPushThenArchived(
  fake: FakeDiscord,
  threadId: string,
  archivedTimes: number
): Promise<void> {
  const closing = (): FakePost[] =>
    fake.posted.filter((p) => p.channelId === threadId && p.content === CLOSED_IN_ROOM)
  await expect
    .poll(() => closing().map((p) => p.flags), { timeout: STARTS_AND_ANSWERS_MS })
    .toEqual([DISCORD_NO_PUSH_FLAG])
  await expect.poll(() => fake.archived.filter((id) => id === threadId).length).toBe(archivedTimes)
  const closedAt = fake.posted.indexOf(closing()[0])
  expect(fake.postsBeforeArchive[fake.archived.lastIndexOf(threadId)]).toBeGreaterThan(closedAt)
}

async function withTheButler(
  env: E2EEnv,
  body: (page: Page, fake: FakeDiscord, app: ElectronApplication) => Promise<void>
): Promise<void> {
  seedButler(env)
  const fake = await startFakeDiscord(env)
  const { app, page } = await connected(env, fake)
  try {
    await body(page, fake, app)
  } finally {
    await quitAndClose(app)
    await fake.close()
  }
}

async function withTheButlerAndARemoteWorkspace(
  env: E2EEnv,
  body: (page: Page, fake: FakeDiscord, app: ElectronApplication) => Promise<void>
): Promise<void> {
  installFakeRemote(env)
  try {
    await withTheButler(env, async (page, fake, app) => {
      await addRemoteWorkspace(page, env)
      await body(page, fake, app)
    })
  } finally {
    killFakeRemote(env)
  }
}

const promptsQueued = (wire: CodexWireLine[]): string[] =>
  wire.flatMap(({ frame }) =>
    frame.method === 'thread/queue/add'
      ? (frame.params as unknown as { input: { text: string }[] }).input.map((part) => part.text)
      : []
  )

const promptsRun = (wire: CodexWireLine[]): string[] =>
  wire.flatMap(({ frame }) =>
    frame.method === 'item/completed' && frame.params?.item?.type === 'userMessage'
      ? (frame.params.item as { content: { text: string }[] }).content.map((part) => part.text)
      : []
  )

const OWNERS_NO = 'no, use pnpm'
const THE_WORDS = 'check the links'
const FROM_ANOTHER_SESSION = `run the unit tests and ${THE_WORDS}`
const SENT_AS_THE_WORDS = `:) ${THE_WORDS}`

interface ClaudeWhereAMessageWaits {
  session: SessionInfo
  queued(): string[]
  read(): string[]
  theWaitingOneEnds(): void
}

// CC§13 CC§14
async function claudeAsksWhileAMessageWaits(
  page: Page,
  env: E2EEnv,
  remote: boolean
): Promise<ClaudeWhereAMessageWaits> {
  const within = { timeout: STARTS_AND_ANSWERS_MS }
  await startSessionIn(page, remote ? REMOTE_WS_NAME : 'ws-a', { remote })
  const session = await sessionOf(page, 'claude')
  const { sessionId, tabId } = session
  const statusIs = (status: SessionInfo['status']): Promise<void> =>
    expect.poll(async () => (await sessionOf(page, 'claude')).status, within).toBe(status)
  await statusIs('waiting')
  if (remote)
    await waitRemoteFakeClaudeStartupTurnsEnded(page, mirrorProjectsRoot(env), [sessionId])

  await page.evaluate((id) => window.api.terminal.write(id, '/bash npm i\r'), tabId)
  await statusIs('approval')
  const hooks = remote
    ? mirrorHookDir(env.userData, REMOTE_HOST)
    : path.join(env.userData, 'hook-sessions')
  await expect
    .poll(() => fs.readFileSync(path.join(hooks, `${tabId}.status.jsonl`), 'utf8'), within)
    .toContain('"event":"notify"')

  const claudeHome = remote ? machineHome(env) : env.home
  const messages = (): ReturnType<typeof koloftMessagesIn> =>
    koloftMessagesIn(
      remote
        ? machineClaudeTranscript(env, sessionId)
        : transcriptFile(env.home, env.workspaces.a, sessionId)
    )
  const before = messages().queued.length
  const runsWhile = path.join(claudeHome, 'fake-claude-peer-turn-held')
  fs.writeFileSync(runsWhile, '')
  await writeLine(
    messagingSocketIn(claudeHome, sessionId)!,
    crossSessionLine('prompting', FROM_ANOTHER_SESSION, 'from-another-session')
  )
  const queued = (): string[] => messages().queued.slice(before)
  await expect.poll(queued, within).toEqual([FROM_ANOTHER_SESSION])
  expect(messages().read).toEqual([])
  return {
    session,
    queued,
    read: () => messages().read,
    theWaitingOneEnds: () => fs.rmSync(runsWhile)
  }
}

async function anotherSessionIsStarted(page: Page, asks: SessionInfo): Promise<SessionInfo> {
  await startSessionIn(page, 'ws-b')
  await waitStartupTurnOver(page, 'ws-b')
  const all = await page.evaluate(() => window.api.sessions.list())
  return all.find((s) => s.alive && !s.overseer && s.tabId !== asks.tabId)!
}

async function koloftTakes(page: Page, from: SessionInfo, command: string): Promise<void> {
  const { exit, said } = await koloftRunIn(page, from.tabId, command)
  expect(exit, said).toBe('0')
}

function repliesHandedTo(env: E2EEnv, { sessionId }: SessionInfo, opening: string): string[] {
  const { cwd } = readAllCalls(env).find((call) => call.sessionId === sessionId)!
  const { read } = koloftMessagesIn(transcriptFile(env.home, cwd, sessionId))
  return read.filter((said) => said.includes(opening))
}

async function roomThatShowsItsApproval(
  page: Page,
  fake: FakeDiscord,
  { sessionId }: SessionInfo
): Promise<FakeThread> {
  fake.say(OWNER, `/koloft discord thread open ${sessionId}`)
  const room = await theRoom(fake)
  const butler = (await page.evaluate(() => window.api.sessions.list())).find((s) => s.overseer)!
  await expect
    .poll(() => terminalText(page, butler.tabId), { timeout: STARTS_AND_ANSWERS_MS })
    .toContain(`<#${room.id}>`)
  await expect
    .poll(() => inRoom(fake, room.id).some((p) => p.includes('Claude asks to run')), {
      timeout: STARTS_AND_ANSWERS_MS
    })
    .toBe(true)
  return room
}

function installCodexItsScreenReconnects(env: E2EEnv): void {
  installCodex(env)
  fs.writeFileSync(path.join(env.home, 'fake-codex-reconnects'), '')
}

const LOCAL: { backend: BackendId; install: (env: E2EEnv) => void }[] = [
  { backend: 'claude', install: () => {} },
  { backend: 'codex', install: installCodex },
  { backend: 'agy', install: installAgy }
]

const REMOTE: { backend: BackendId; install: (env: E2EEnv) => void }[] = [
  { backend: 'claude', install: () => {} },
  { backend: 'codex', install: installCodexOnFakeRemote },
  {
    backend: 'agy',
    install: (env) => {
      installAgy(env)
      installRemoteAgy(env)
    }
  }
]

test.describe('Discord rooms: a session the owner carries on the phone has a room of its own under the butler’s channel', () => {
  for (const { backend, install } of LOCAL)
    test(`a local ${backend} session the butler starts while answering the owner on Discord gets its room at once: a thread on a card in the butler’s channel that folds after a day, the owner added to it, its link in the butler’s answer and a card of where it is; what the owner writes there reaches that session alone and its reply comes back there; a key the owner presses in its terminal at the Mac while it still answers a message from the room puts the room down, the answer still comes there once and the room is archived again after it, and closing the session at the Mac then still closes the room: it says it closed, with no push to the phone, and is archived again`, async ({
      env
    }) => {
      install(env)
      await withTheButler(env, (page, fake) =>
        talkedToInItsRoom(page, fake, env.home, backend, 'ws-a')
      )
    })

  for (const { backend, install } of REMOTE)
    test(`a ${backend} session on another machine gets its room the same way, and what the owner writes there reaches it on that machine, a Claude or Codex one told it is the owner’s words and never that Koloft did not send it, and its reply comes back there; a key pressed in it at the Mac while it still answers puts the room down, the answer still comes there once and the room is archived again after it, and closing it at the Mac then closes the room with a closing line that does not push to the phone`, async ({
      env
    }) => {
      test.setTimeout(300_000)
      install(env)
      await withTheButlerAndARemoteWorkspace(env, (page, fake) =>
        talkedToInItsRoom(
          page,
          fake,
          machineHome(env),
          backend,
          REMOTE_WS_NAME,
          async (session, messageId) => {
            const marks = path.join(machineHome(env), '.koloft', 'hook-sessions', session.tabId)
            if (backend === 'claude')
              expect(fs.readFileSync(`${marks}.discord-ids`, 'utf8')).toContain(
                `koloft-discord-${messageId}`
              )
            if (backend !== 'agy') {
              const contexts = (): string[] =>
                promptContextsOnTheMachine(env, backend, agentSessionId(session.sessionId))
              await expect
                .poll(() => contexts().some((c) => c.includes('«how is the room»')))
                .toBe(true)
              expect(
                contexts().filter(
                  (c) => c.includes(NOT_FROM_THE_RELAY) || c.includes(NOT_SENT_BY_KOLOFT)
                )
              ).toEqual([])
            }
          }
        )
      )
    })

  test('a session started at the Mac keeps the same room each time the butler opens it, and the room stays carried through a restart, a /branch and a /clear typed in the room, of which only the /clear is told there; closing the session posts that it closed, with no push to the phone, before the room is archived, and writing in the room of the closed session resumes it and hands it the words', async ({
    env
  }) => {
    await withTheButler(env, async (page, fake, app) => {
      await startSessionIn(page, 'ws-a')
      const first = await sessionOf(page, 'claude')
      fake.say(OWNER, `/koloft discord thread open ${first.sessionId}`)
      const room = await theRoom(fake)
      await expect
        .poll(() => inRoom(fake, room.id).filter((p) => p.includes('where it is')).length, {
          timeout: STARTS_AND_ANSWERS_MS
        })
        .toBe(1)
      fake.say(OWNER, `/koloft discord thread open ${first.sessionId}`)
      await expect
        .poll(() => inRoom(fake, room.id).filter((p) => p.includes('where it is')).length, {
          timeout: STARTS_AND_ANSWERS_MS
        })
        .toBe(2)
      expect(fake.threads).toHaveLength(1)

      await app.evaluate(({ Menu }) =>
        Menu.getApplicationMenu()?.getMenuItemById('restart-session')?.click()
      )
      await expect
        .poll(async () => (await sessionOf(page, 'claude')).tabId, {
          timeout: STARTS_AND_ANSWERS_MS
        })
        .not.toBe(first.tabId)
      const session = await sessionOf(page, 'claude')
      expect(session.sessionId).toBe(first.sessionId)
      fake.say(OWNER, 'after the restart', { channelId: room.id })
      await expect
        .poll(() => inRoom(fake, room.id).some((p) => p.includes('after the restart')), {
          timeout: STARTS_AND_ANSWERS_MS
        })
        .toBe(true)
      expect(inRoom(fake, room.id)).not.toContain(CLOSED_IN_ROOM)

      fake.say(OWNER, '/branch', { channelId: room.id })
      await expect
        .poll(() => inRoom(fake, room.id).some((p) => p.includes('ran /branch:')), {
          timeout: STARTS_AND_ANSWERS_MS
        })
        .toBe(true)
      const branch = await sessionOf(page, 'claude')
      expect(branch.tabId).toBe(session.tabId)
      expect(branch.sessionId).not.toBe(session.sessionId)
      fake.say(OWNER, 'after the branch', { channelId: room.id })
      await expect
        .poll(() => inRoom(fake, room.id).some((p) => p.includes('after the branch')), {
          timeout: STARTS_AND_ANSWERS_MS
        })
        .toBe(true)
      expect((await sessionOf(page, 'claude')).sessionId).toBe(branch.sessionId)
      expect(inRoom(fake, room.id)).not.toContain(STARTED_OVER_IN_ROOM)

      fake.say(OWNER, '/clear', { channelId: room.id })
      await expect
        .poll(() => inRoom(fake, room.id), { timeout: STARTS_AND_ANSWERS_MS })
        .toContain(STARTED_OVER_IN_ROOM)
      await expect
        .poll(async () => (await sessionOf(page, 'claude')).sessionId)
        .not.toBe(branch.sessionId)
      const cleared = await sessionOf(page, 'claude')

      fake.say(OWNER, '/koloft session stop ' + cleared.sessionId)
      await closedWithoutAPushThenArchived(fake, room.id, 1)

      fake.say(OWNER, 'back to work', { channelId: room.id })
      await expect
        .poll(() => inRoom(fake, room.id).some((p) => p.includes('back to work')), {
          timeout: STARTS_AND_ANSWERS_MS
        })
        .toBe(true)
      const resumed = await sessionOf(page, 'claude')
      expect(resumed.tabId).not.toBe(session.tabId)
    })
  })

  for (const { backend, install, remote } of [
    ...LOCAL.map((kind) => ({ ...kind, remote: false })),
    ...REMOTE.map((kind) => ({ ...kind, remote: true }))
  ]) {
    const startsOver = backend === 'codex' ? '/new' : '/clear'
    const where = remote ? 'on another machine' : 'at the Mac'
    const title = `a ${startsOver} in a ${backend} tab ${where} while Discord is turned off still carries the room, after a turn in the new conversation too: once Discord is on again and the session restarts, what the owner writes in the room reaches the new conversation, not the old one`
    const run = backend === 'codex' ? test.fixme : test
    run(
      backend === 'codex'
        ? `${title} (#2280: a Codex /new leaves the room behind even with Discord on)`
        : title,
      async ({ env }) => {
        install(env)
        if (!remote && backend === 'agy') trustInAgy(env, env.workspaces.a)
        const ws = remote ? REMOTE_WS_NAME : 'ws-a'
        await (remote ? withTheButlerAndARemoteWorkspace : withTheButler)(
          env,
          async (page, fake, app) => {
            if (backend === 'claude') await startSessionIn(page, ws, { remote })
            else await newSessionInWith(page, ws, AGENT_NAME[backend])
            if (backend === 'agy') {
              await agyReady(page)
              await runIn(page, centerTerm(page), 'warm up')
            }
            const first = await sessionOf(page, backend)
            await itsTurnHasEnded(page, first.sessionId)
            await expect
              .poll(async () => (await sessionOf(page, backend)).status, {
                timeout: STARTS_AND_ANSWERS_MS
              })
              .toBe('waiting')
            fake.say(OWNER, `/koloft discord thread open ${first.sessionId}`)
            const room = await theRoom(fake)
            await expect
              .poll(() => inRoom(fake, room.id).some((p) => p.includes('where it is')), {
                timeout: STARTS_AND_ANSWERS_MS
              })
              .toBe(true)

            await page.evaluate(() => window.api.settings.set({ pluginsOn: { discord: false } }))
            await page.evaluate(({ id, line }) => window.api.terminal.write(id, `${line}\r`), {
              id: first.tabId,
              line: startsOver
            })
            const turnWhileOff = (): Promise<void> =>
              page.evaluate(
                (id) => window.api.terminal.write(id, 'while it was off\r'),
                first.tabId
              )
            const idComesWithTheFirstTurn = backend === 'agy'
            if (idComesWithTheFirstTurn) await turnWhileOff()
            await expect
              .poll(async () => (await sessionOf(page, backend)).sessionId, {
                timeout: STARTS_AND_ANSWERS_MS
              })
              .not.toBe(first.sessionId)
            const cleared = await sessionOf(page, backend)
            if (!idComesWithTheFirstTurn) await turnWhileOff()
            await itsTurnHasEnded(page, cleared.sessionId)

            await page.evaluate(() => window.api.settings.set({ pluginsOn: { discord: true } }))
            await expect.poll(() => fake.identifies, { timeout: STARTS_AND_ANSWERS_MS }).toBe(2)
            await app.evaluate(({ Menu }) =>
              Menu.getApplicationMenu()?.getMenuItemById('restart-session')?.click()
            )
            await expect
              .poll(async () => (await sessionOf(page, backend)).tabId, {
                timeout: STARTS_AND_ANSWERS_MS
              })
              .not.toBe(first.tabId)
            const restarted = await sessionOf(page, backend)
            expect(restarted.sessionId).toBe(cleared.sessionId)

            fake.say(OWNER, 'after the switch', { channelId: room.id })
            await expect
              .poll(() => inRoom(fake, room.id).some((p) => p.includes('after the switch')), {
                timeout: STARTS_AND_ANSWERS_MS
              })
              .toBe(true)
            const live = (await page.evaluate(() => window.api.sessions.list())).filter(
              (s) => s.alive && !s.overseer
            )
            expect(live.map((s) => s.sessionId)).toEqual([cleared.sessionId])
            expect(fake.threads).toHaveLength(1)
          }
        )
      }
    )
  }

  for (const { backend, install, remote } of [
    ...LOCAL.map((kind) => ({ ...kind, remote: false })),
    ...REMOTE.map((kind) => ({ ...kind, remote: true }))
  ])
    test(`what the owner writes in the room of a ${backend} session ${remote ? 'on another machine' : 'at the Mac'} reaches it alone while the owner has words half typed in its input box at the Mac: the reply in the room answers the room's words and never holds the half-typed ones`, async ({
      env
    }) => {
      if (remote) test.setTimeout(300_000)
      install(env)
      if (!remote && backend === 'agy') trustInAgy(env, env.workspaces.a)
      const ws = remote ? REMOTE_WS_NAME : 'ws-a'
      await (remote ? withTheButlerAndARemoteWorkspace : withTheButler)(env, async (page, fake) => {
        if (backend === 'claude') await startSessionIn(page, ws, { remote })
        else await newSessionInWith(page, ws, AGENT_NAME[backend])
        if (backend === 'agy') await runIn(page, centerTerm(page), 'warm up')
        const session = await sessionOf(page, backend)
        await expect
          .poll(async () => (await sessionOf(page, backend)).status, {
            timeout: STARTS_AND_ANSWERS_MS
          })
          .toBe('waiting')
        if (remote && backend === 'claude')
          await waitRemoteFakeClaudeStartupTurnsEnded(page, mirrorProjectsRoot(env), [
            session.sessionId
          ])
        await page.evaluate((id) => window.api.terminal.write(id, 'half written'), session.tabId)
        fake.say(OWNER, `/koloft discord thread open ${session.sessionId}`)
        const room = await theRoom(fake)
        await expect
          .poll(() => inRoom(fake, room.id).some((p) => p.includes('where it is')), {
            timeout: STARTS_AND_ANSWERS_MS
          })
          .toBe(true)

        fake.say(OWNER, 'sent from the phone', { channelId: room.id })
        await expect
          .poll(() => inRoom(fake, room.id).some((p) => p.includes('sent from the phone')), {
            timeout: STARTS_AND_ANSWERS_MS
          })
          .toBe(true)
        expect(inRoom(fake, room.id).filter((p) => p.includes('half written'))).toEqual([])
      })
    })

  for (const { backend, install, remote } of [
    ...LOCAL.map((kind) => ({ ...kind, remote: false })),
    ...REMOTE.map((kind) => ({ ...kind, remote: true }))
  ])
    test(`a turn of a ${backend} session ${remote ? 'on another machine' : 'at the Mac'} that the owner starts from its room and that stops on an error is told in the room as a failed turn, with the reason`, async ({
      env
    }) => {
      if (remote) test.setTimeout(300_000)
      install(env)
      if (!remote && backend === 'agy') trustInAgy(env, env.workspaces.a)
      const failing = FAILING_TURN[backend]
      const ws = remote ? REMOTE_WS_NAME : 'ws-a'
      await (remote ? withTheButlerAndARemoteWorkspace : withTheButler)(env, async (page, fake) => {
        if (backend === 'claude') await startSessionIn(page, ws, { remote })
        else await newSessionInWith(page, ws, AGENT_NAME[backend])
        if (backend === 'agy') {
          await agyReady(page)
          await runIn(page, centerTerm(page), 'warm up')
        }
        const session = await sessionOf(page, backend)
        if (backend !== 'codex') await itsTurnHasEnded(page, session.sessionId)
        await expect
          .poll(async () => (await sessionOf(page, backend)).status, {
            timeout: STARTS_AND_ANSWERS_MS
          })
          .toBe('waiting')
        if (remote && backend === 'claude')
          await waitRemoteFakeClaudeStartupTurnsEnded(page, mirrorProjectsRoot(env), [
            session.sessionId
          ])
        fake.say(OWNER, `/koloft discord thread open ${session.sessionId}`)
        const room = await theRoom(fake)
        await expect
          .poll(() => inRoom(fake, room.id).some((p) => p.includes('where it is')), {
            timeout: STARTS_AND_ANSWERS_MS
          })
          .toBe(true)

        holdTheFailingTurn(
          backend,
          remote ? machineHome(env) : env.home,
          failingTurnShowsWorkingMs(remote)
        )
        fake.say(OWNER, failing.line, { channelId: room.id })
        await expect
          .poll(() => inRoom(fake, room.id).join('\n'), { timeout: STARTS_AND_ANSWERS_MS })
          .toMatch(new RegExp(`⚠ Turn failed: .*${asLiteralRegex(failing.reason)}`))
      })
    })

  // CODEX§3 CODEX§17
  for (const { install, remote, koloftRestarts } of [
    { install: installCodex, remote: false, koloftRestarts: false },
    { install: installCodexOnFakeRemote, remote: true, koloftRestarts: false },
    { install: installCodexItsScreenReconnects, remote: false, koloftRestarts: true },
    { install: installCodexOnFakeRemote, remote: true, koloftRestarts: true }
  ])
    test(`other words the owner writes in the room of a Codex session ${remote ? 'on another machine' : 'at the Mac'} to its approval${koloftRestarts ? ', once Koloft is back after a crash' : ''}, while a message from the butler already waits there, reach it behind that message and run once after it, their reply comes back in the room, and the room is never told they were not sent`, async ({
      env
    }) => {
      if (remote) test.setTimeout(300_000)
      install(env)
      const ws = remote ? REMOTE_WS_NAME : 'ws-a'
      const withKoloft = remote ? withTheButlerAndARemoteWorkspace : withTheButler
      await withKoloft(env, async (page, fake, app) => {
        const within = { timeout: STARTS_AND_ANSWERS_MS }
        await newSessionInWith(page, ws, 'Codex')
        const { sessionId } = await sessionOf(page, 'codex')
        const statusIs = (status: SessionInfo['status']): Promise<void> =>
          expect.poll(async () => (await sessionOf(page, 'codex')).status, within).toBe(status)
        await statusIs('waiting')
        fake.say(OWNER, `/koloft discord thread open ${sessionId}`)
        const room = await theRoom(fake)
        const roomSays = (words: string) => () =>
          inRoom(fake, room.id).some((p) => p.includes(words))
        await expect.poll(roomSays('where it is'), within).toBe(true)
        const wire = (): CodexWireLine[] =>
          remote
            ? machineCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl')
            : fakeCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl')
        const before = promptsRun(wire()).length
        const run = (): string[] => promptsRun(wire()).slice(before)

        fake.say(OWNER, 'approve it', { channelId: room.id })
        await expect.poll(roomSays('Codex asks to run'), within).toBe(true)
        fake.say(OWNER, `/koloft session send ${sessionId} hold on`)
        const endsInHoldOn = expect.stringMatching(/ hold on$/)
        await expect.poll(() => promptsQueued(wire()).at(-1), within).toEqual(endsInHoldOn)
        try {
          if (koloftRestarts) {
            ;({ app, page } = await crashesAndOpensAgain(app, env))
            await expect.poll(() => fake.identifies, within).toBe(2)
            await statusIs('approval')
          }
          fake.say(OWNER, 'use pnpm instead', { channelId: room.id })
          await expect
            .poll(() => promptsQueued(wire()).at(-1), within)
            .toBe('[Discord] use pnpm instead')
          await expect.poll(run, within).toEqual(['[Discord] approve it', endsInHoldOn])

          fake.say(OWNER, `/koloft session keys ${sessionId} esc`)
          await expect
            .poll(roomSays('Codex fixture answered: [Discord] use pnpm instead'), within)
            .toBe(true)
          expect(run()).toEqual([
            '[Discord] approve it',
            endsInHoldOn,
            '[Discord] use pnpm instead'
          ])
          expect(roomSays(NO_TAKEN_WORDS_NOT_SENT)()).toBe(false)
        } finally {
          await quitAndClose(app)
        }
      })
    })

  // CODEX§3 CODEX§17
  for (const { answers, remote, install } of [
    { answers: 'another session', remote: false, install: installCodex },
    { answers: 'another session', remote: true, install: installCodexOnFakeRemote },
    { answers: 'the butler', remote: false, install: installCodex }
  ])
    test(`when ${answers} answers the approval of a Codex session ${remote ? 'on another machine' : 'at the Mac'} with a no and some words, while a message that holds the same words already waits there, it is handed the reply to its words, once, and never the reply to that message`, async ({
      env
    }) => {
      test.setTimeout(300_000)
      install(env)
      const withKoloft = remote ? withTheButlerAndARemoteWorkspace : withTheButler
      await withKoloft(env, async (page) => {
        const within = { timeout: STARTS_AND_ANSWERS_MS }
        await newSessionInWith(page, remote ? REMOTE_WS_NAME : 'ws-a', 'Codex')
        const codex = await sessionOf(page, 'codex')
        await expect
          .poll(async () => (await sessionOf(page, 'codex')).status, within)
          .toBe('waiting')
        const other = await anotherSessionIsStarted(page, codex)
        const butler = (await page.evaluate(() => window.api.sessions.list())).find(
          (s) => s.overseer
        )!
        const [answerer, sender] = answers === 'the butler' ? [butler, other] : [other, butler]
        const wire = (): CodexWireLine[] =>
          remote
            ? machineCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl')
            : fakeCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl')
        const lastQueued = (): string | undefined => promptsQueued(wire()).at(-1)
        const lastRun = (): string | undefined => promptsRun(wire()).at(-1)

        await koloftTakes(page, other, `session send ${codex.sessionId} approve it`)
        const answer = await howToAnswer(page, answerer.tabId, codex.sessionId)
        await koloftTakes(page, sender, `session send ${codex.sessionId} ${FROM_ANOTHER_SESSION}`)
        const theWaitingOne = expect.stringContaining(`:) ${FROM_ANOTHER_SESSION}`)
        await expect.poll(lastQueued, within).toEqual(theWaitingOne)
        const runsWhile = path.join(
          remote ? machineHome(env) : env.home,
          HELD_WHILE_THIS_FILE_IS_THERE.codex
        )
        fs.writeFileSync(runsWhile, '')
        await koloftTakes(page, answerer, `${answer} ${THE_WORDS}`)
        const itsWords = expect.stringContaining(SENT_AS_THE_WORDS)
        await expect.poll(lastQueued, within).toEqual(itsWords)
        await expect.poll(lastRun, within).toEqual(theWaitingOne)

        fs.rmSync(runsWhile)
        await expect.poll(lastRun, within).toEqual(itsWords)
        await expect
          .poll(() => repliesHandedTo(env, answerer, 'Codex fixture answered: '), within)
          .toEqual([itsWords])
      })
    })

  // CC§13 CC§14
  for (const { remote, endsAtOnce } of [false, true].flatMap((endsAtOnce) =>
    [false, true].map((remote) => ({ remote, endsAtOnce }))
  ))
    test(`when another session answers the approval of a Claude session ${remote ? 'on another machine' : 'at the Mac'} with a no and some words, while a message that holds the same words already waits there, whose turn ${endsAtOnce ? 'ends at once' : 'still runs when the words arrive'}, it is handed the reply to its words, once, and never the reply to that message`, async ({
      env
    }) => {
      test.setTimeout(300_000)
      env.launchEnv.KOLOFT_FAKE_PROGRAM_STATUS = '1'
      const withKoloft = remote ? withTheButlerAndARemoteWorkspace : withTheButler
      await withKoloft(env, async (page) => {
        const within = { timeout: STARTS_AND_ANSWERS_MS }
        const claude = await claudeAsksWhileAMessageWaits(page, env, remote)
        const { sessionId } = claude.session
        const claudeHome = remote ? machineHome(env) : env.home
        fs.writeFileSync(path.join(claudeHome, 'fake-claude-repeats-no-tags'), '')
        const theWordsRunWhile = path.join(claudeHome, 'fake-claude-peer-turn-held-for-the-words')
        fs.writeFileSync(theWordsRunWhile, SENT_AS_THE_WORDS)
        const answerer = await anotherSessionIsStarted(page, claude.session)

        const answer = await howToAnswer(page, answerer.tabId, sessionId)
        if (endsAtOnce) claude.theWaitingOneEnds()
        await koloftTakes(page, answerer, `${answer} ${THE_WORDS}`)
        const itsWords = expect.stringContaining(SENT_AS_THE_WORDS)
        await expect.poll(claude.queued, within).toEqual([FROM_ANOTHER_SESSION, itsWords])
        if (!endsAtOnce) {
          expect(claude.read()).toEqual([FROM_ANOTHER_SESSION])
          claude.theWaitingOneEnds()
        }
        await expect.poll(claude.read, within).toEqual([FROM_ANOTHER_SESSION, itsWords])
        if (remote)
          await waitRemoteFakeClaudeTurnsEnded(
            page,
            mirrorProjectsRoot(env),
            [sessionId],
            `Peer said: ${FROM_ANOTHER_SESSION}`
          )
        fs.rmSync(theWordsRunWhile)
        await expect
          .poll(() => repliesHandedTo(env, answerer, 'Peer said: '), within)
          .toEqual([itsWords])
      })
    })

  for (const { backend, install, remote } of [
    ...LOCAL.map((kind) => ({ ...kind, remote: false })),
    { backend: 'claude' as const, install: () => {}, remote: true }
  ])
    test(`when another session answers the approval of a ${backend} session ${remote ? 'on another machine' : 'at the Mac'} with a plain yes while a message from the butler waits there, the butler is handed the reply to its message, once`, async ({
      env
    }) => {
      test.setTimeout(300_000)
      install(env)
      env.launchEnv.KOLOFT_FAKE_PROGRAM_STATUS = '1'
      if (backend === 'agy') {
        trustInAgy(env, env.workspaces.a)
        seedSettings(env, { skipPermissions: false })
      }
      await (remote ? withTheButlerAndARemoteWorkspace : withTheButler)(env, async (page) => {
        const within = { timeout: STARTS_AND_ANSWERS_MS }
        const ws = remote ? REMOTE_WS_NAME : 'ws-a'
        const statusIs = (status: SessionInfo['status']): Promise<void> =>
          expect.poll(async () => (await sessionOf(page, backend)).status, within).toBe(status)
        if (backend === 'claude') {
          await startSessionIn(page, ws, { remote })
          const claudeHome = remote ? machineHome(env) : env.home
          fs.writeFileSync(path.join(claudeHome, 'fake-claude-repeats-no-tags'), '')
        } else await newSessionInWith(page, ws, AGENT_NAME[backend])
        if (backend === 'agy') await agyReady(page)
        else await statusIs('waiting')
        await runIn(page, centerTerm(page), backend === 'codex' ? 'approve it' : '/bash echo hi')
        await statusIs('approval')
        const asks = await sessionOf(page, backend)
        const answerer = await anotherSessionIsStarted(page, asks)
        const butler = (await page.evaluate(() => window.api.sessions.list())).find(
          (s) => s.overseer
        )!
        const repliesTheButlerGot = (): string[] => repliesHandedTo(env, butler, THE_WORDS)

        const answer = await howToAnswer(page, answerer.tabId, asks.sessionId)
        await koloftTakes(page, butler, `session send ${asks.sessionId} ${THE_WORDS}`)
        await koloftTakes(page, answerer, `${answer} yes`)
        const theReply = expect.stringContaining(THE_WORDS)
        await expect.poll(repliesTheButlerGot, within).toEqual([theReply])

        await koloftTakes(page, butler, `session send ${asks.sessionId} ${THE_WORDS} again`)
        const theNextReply = expect.stringContaining(`${THE_WORDS} again`)
        await expect.poll(repliesTheButlerGot, within).toEqual([theReply, theNextReply])
      })
    })

  test('when the butler and then its helper write to a session that is busy, each is handed the reply to its own message, once', async ({
    env
  }) => {
    installCodex(env)
    await withTheButler(env, async (page) => {
      const within = { timeout: STARTS_AND_ANSWERS_MS }
      const statusIs = (backend: BackendId, status: SessionInfo['status']): Promise<void> =>
        expect.poll(async () => (await sessionOf(page, backend)).status, within).toBe(status)
      await newSessionInWith(page, 'ws-a', 'Codex')
      await statusIs('codex', 'waiting')
      const busy = await sessionOf(page, 'codex')
      const butler = (await page.evaluate(() => window.api.sessions.list())).find(
        (s) => s.overseer
      )!
      await koloftTakes(page, butler, 'session new -- sort it')
      await statusIs('claude', 'waiting')
      const helper = await sessionOf(page, 'claude')

      const busyWhile = path.join(env.home, HELD_WHILE_THIS_FILE_IS_THERE.codex)
      fs.writeFileSync(busyWhile, '')
      await page.evaluate((id) => window.api.terminal.write(id, 'look around\r'), busy.tabId)
      await statusIs('codex', 'working')
      await koloftTakes(page, butler, `session send ${busy.sessionId} ${THE_WORDS}`)
      await koloftTakes(page, helper, `session send ${busy.sessionId} run the unit tests`)
      fs.rmSync(busyWhile)

      const repliesTo = (session: SessionInfo): string[] =>
        repliesHandedTo(env, session, 'Codex fixture answered: ')
      await expect
        .poll(() => ({ butler: repliesTo(butler), helper: repliesTo(helper) }), within)
        .toEqual({
          butler: [expect.stringContaining(THE_WORDS)],
          helper: [expect.stringContaining('run the unit tests')]
        })
    })
  })

  // CC§13 CC§14
  test('“no, use pnpm” from the butler to the approval of a Claude session at the Mac, while a message from another session waits there and then runs longer than Koloft waits for a turn to end, is read once, behind that message; the command never runs, and koloft session answer reports no error', async ({
    env
  }) => {
    env.launchEnv.KOLOFT_FAKE_PROGRAM_STATUS = '1'
    await withTheButler(env, async (page) => {
      const within = { timeout: STARTS_AND_ANSWERS_MS }
      const claude = await claudeAsksWhileAMessageWaits(page, env, false)
      const { sessionId, tabId } = claude.session
      const butler = (await page.evaluate(() => window.api.sessions.list())).find(
        (s) => s.overseer
      )!
      const answer = `${await howTheButlerAnswers(page, sessionId)} "${OWNERS_NO}"`

      const { exit, said } = await koloftRunIn(page, butler.tabId, answer)
      expect(exit, said).toBe('0')
      const theNo = expect.stringMatching(new RegExp(` ${OWNERS_NO}$`))
      expect(claude.queued()).toEqual([FROM_ANOTHER_SESSION, theNo])
      expect(claude.read()).toEqual([FROM_ANOTHER_SESSION])

      claude.theWaitingOneEnds()
      await expect.poll(claude.read, within).toEqual([FROM_ANOTHER_SESSION, theNo])
      expect(claude.queued()).toHaveLength(2)
      expect(await terminalText(page, tabId)).not.toContain('Ran: npm i')
    })
  })

  // CC§13 CC§14
  test('“no, use pnpm” the owner writes in the room of a Claude session on another machine to its approval, while a message from another session waits there and then runs longer than Koloft waits for a turn to end, is read once, behind that message; the command never runs, the reply comes back in the room, and the room is never told the words were not sent', async ({
    env
  }) => {
    test.setTimeout(300_000)
    env.launchEnv.KOLOFT_FAKE_PROGRAM_STATUS = '1'
    await withTheButlerAndARemoteWorkspace(env, async (page, fake) => {
      const within = { timeout: STARTS_AND_ANSWERS_MS }
      const claude = await claudeAsksWhileAMessageWaits(page, env, true)
      const room = await roomThatShowsItsApproval(page, fake, claude.session)
      const theNo = `[Discord] ${OWNERS_NO}`

      fake.say(OWNER, OWNERS_NO, { channelId: room.id })
      await expect.poll(claude.queued, within).toEqual([FROM_ANOTHER_SESSION, theNo])
      expect(claude.read()).toEqual([FROM_ANOTHER_SESSION])

      claude.theWaitingOneEnds()
      await expect.poll(claude.read, within).toEqual([FROM_ANOTHER_SESSION, theNo])
      await expect
        .poll(() => inRoom(fake, room.id).some((p) => p.includes(theNo)), within)
        .toBe(true)
      expect(claude.queued()).toHaveLength(2)
      expect(inRoom(fake, room.id).join('\n')).not.toContain(NO_TAKEN_WORDS_NOT_SENT)
      expect(await terminalText(page, claude.session.tabId)).not.toContain('Ran: npm i')
    })
  })

  for (const { ends, remote, crashes } of [
    { ends: 'the owner closes a Claude session at the Mac', remote: false, crashes: false },
    { ends: 'the owner closes a Claude session on another machine', remote: true, crashes: false },
    { ends: 'a Claude session at the Mac crashes', remote: false, crashes: true }
  ])
    // CC§14
    test(`when ${ends} while a message that waited there runs, “no, use pnpm” from its room to the approval before is not sent, the room is told so, and the session is not opened again`, async ({
      env
    }) => {
      test.setTimeout(300_000)
      env.launchEnv.KOLOFT_FAKE_PROGRAM_STATUS = '1'
      await (remote ? withTheButlerAndARemoteWorkspace : withTheButler)(env, async (page, fake) => {
        const within = { timeout: STARTS_AND_ANSWERS_MS }
        const claude = await claudeAsksWhileAMessageWaits(page, env, remote)
        const room = await roomThatShowsItsApproval(page, fake, claude.session)
        fake.say(OWNER, OWNERS_NO, { channelId: room.id })
        await expect.poll(claude.read, within).toEqual([FROM_ANOTHER_SESSION])
        const { sessionId, tabId } = claude.session
        if (crashes) killSession(readAllCalls(env).find((c) => c.sessionId === sessionId)!.pid, env)
        else await page.evaluate((id) => window.api.terminal.kill(id), tabId)

        await expect
          .poll(() => inRoom(fake, room.id).join('\n'), within)
          .toContain(NO_TAKEN_WORDS_NOT_SENT)
        expect(claude.queued()).toEqual([FROM_ANOTHER_SESSION])
        const open = (await page.evaluate(() => window.api.sessions.list())).filter(
          (s) => s.alive && !s.overseer
        )
        expect(open).toEqual([])
      })
    })

  for (const { who, words, saidInTheRoom, stillOwed } of [
    {
      who: 'a message the butler sends it leaves that question marked, and it is asked again once the owner opens the tab',
      words: 'check the docs',
      saidInTheRoom: false,
      stillOwed: true
    },
    {
      who: 'the owner’s own words in its room let that question go, and it is not asked again once the owner opens the tab',
      words: 'never mind the question',
      saidInTheRoom: true,
      stillOwed: false
    }
  ])
    test(`a session that was asking a question when Koloft quit, back in a tab the owner is not at: ${who}`, async ({
      env
    }) => {
      seedButler(env)
      const fake = await startFakeDiscord(env)
      let sessionId = ''
      let room: FakeThread
      const markOf = async (page: Page) =>
        (await pendingAttention(page)).find((e) => e.sessionId === sessionId)
      const first = await connected(env, fake)
      try {
        const { page } = first
        await startSessionIn(page, 'ws-a')
        const session = await sessionOf(page, 'claude')
        sessionId = session.sessionId
        await itsTurnHasEnded(page, sessionId)
        fake.say(OWNER, `/koloft discord thread open ${sessionId}`)
        room = await theRoom(fake)
        await page.evaluate(
          (id) => window.api.terminal.write(id, '/ask Ship it?|Yes|No\r'),
          session.tabId
        )
        await expect
          .poll(async () => (await markOf(page))?.questionInFull, {
            timeout: STARTS_AND_ANSWERS_MS
          })
          .toContain('Ship it?')
        await startSessionIn(page, 'ws-b')
      } finally {
        await quitAndClose(first.app)
      }

      fs.writeFileSync(path.join(env.home, 'fake-claude-resume-runs-no-turn'), '')
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await expect.poll(() => fake.identifies, { timeout: STARTS_AND_ANSWERS_MS }).toBe(2)
        const row = wsRows(page, 'ws-a').first()
        await expect(row).toHaveClass(/\bst-(waiting|idle)\b/, { timeout: STARTS_AND_ANSWERS_MS })
        const owed = { wasAsking: true, questionInFull: expect.stringContaining('Ship it?') }
        expect(await markOf(page)).toMatchObject(owed)

        if (saidInTheRoom) fake.say(OWNER, words, { channelId: room.id })
        else fake.say(OWNER, `/koloft session send ${sessionId} ${words}`)
        const peerLog = path.join(env.home, 'fake-claude-peer.jsonl')
        const peerMessagesSoFar = (): string =>
          fs.existsSync(peerLog) ? fs.readFileSync(peerLog, 'utf8') : ''
        const itsTurnIsOver = (): boolean =>
          saidInTheRoom
            ? inRoom(fake, room.id).some((p) => p.includes(words))
            : inLobby(fake).some((p) => p.includes(REPLY_HANDED_OVER_BUT_IT_ECHOES_A_TAG))
        await expect.poll(itsTurnIsOver, { timeout: STARTS_AND_ANSWERS_MS }).toBe(true)
        await expect(row).toHaveClass(/\bst-(waiting|idle)\b/, { timeout: STARTS_AND_ANSWERS_MS })

        if (stillOwed) expect(await markOf(page)).toMatchObject(owed)
        else await expect.poll(async () => (await markOf(page))?.wasAsking).toBeUndefined()

        const timesToldToAskAgain = (): number =>
          peerMessagesSoFar().split(
            nudgeWords({ ask: 'again' }, agentManifest('claude').questionToolName)
          ).length - 1
        expect(timesToldToAskAgain()).toBe(0)
        ownerIsAtTheMac(env)
        await row.click()
        await expect(row).toHaveClass(/\bactive\b/)
        if (stillOwed)
          await expect.poll(timesToldToAskAgain, { timeout: STARTS_AND_ANSWERS_MS }).toBe(1)
        else {
          await page.waitForTimeout(A_QUESTION_STILL_OWED_IS_ASKED_ON_OPENING_WITHIN_MS)
          expect(timesToldToAskAgain()).toBe(0)
        }
      } finally {
        await quitAndClose(app)
        await fake.close()
      }
    })

  test('the butler opens the room of a session started at the Mac with koloft discord thread open, and prints its link; a helper in its own folder gets none', async ({
    env
  }) => {
    await withTheButler(env, async (page, fake) => {
      await startSessionIn(page, 'ws-a')
      const session = await sessionOf(page, 'claude')
      await expect
        .poll(async () => (await sessionOf(page, 'claude')).status, {
          timeout: STARTS_AND_ANSWERS_MS
        })
        .toBe('waiting')
      fake.say(OWNER, `/koloft discord thread open ${session.sessionId}`)
      const room = await theRoom(fake)
      const butler = (await page.evaluate(() => window.api.sessions.list())).find(
        (s) => s.overseer
      )!
      const butlerSaid = async (): Promise<string> =>
        (await terminalText(page, butler.tabId)).replace(/\n/g, '')
      await expect
        .poll(butlerSaid, { timeout: STARTS_AND_ANSWERS_MS })
        .toContain(
          `Opened the room of Fake session: project notes: <#${room.id}>. Give the owner that link exactly as written; Discord shows it as a link to the room.`
        )
      await expect
        .poll(() => inRoom(fake, room.id), { timeout: STARTS_AND_ANSWERS_MS })
        .toContain(
          '📍 **Fake session: project notes**: where it is\n-# ws-a · Claude\n\nIt finished its turn.\n\nIt last said: “Creating NOTES.md.”'
        )
      await expect
        .poll(() => fake.threadMembers)
        .toContainEqual({ threadId: room.id, userId: OWNER.id })

      fake.say(OWNER, '/koloft session new --name Tidy -- sort it')
      await expect
        .poll(
          async () =>
            (await page.evaluate(() => window.api.sessions.list())).some(
              (s) => s.alive && s.title === 'Tidy' && s.sessionId
            ),
          { timeout: STARTS_AND_ANSWERS_MS }
        )
        .toBe(true)
      fake.say(OWNER, '/koloft discord thread open Tidy')
      await expect
        .poll(butlerSaid, { timeout: STARTS_AND_ANSWERS_MS })
        .toContain(
          'koloft discord thread open: a helper in your own folder gets no room; its questions already come to your channel.'
        )
      expect(fake.threads).toHaveLength(1)
    })
  })

  test('the owner’s words in the butler’s channel go to the butler alone, never to a session whose room is open', async ({
    env
  }) => {
    await withTheButler(env, async (page, fake) => {
      fake.say(OWNER, '/koloft session new --workspace ws-a -- warm up')
      const room = await theRoom(fake)
      await sessionOf(page, 'claude')
      fake.say(OWNER, 'only for the butler')
      await expect
        .poll(() => inLobby(fake).some((p) => p.includes('only for the butler')), {
          timeout: STARTS_AND_ANSWERS_MS
        })
        .toBe(true)
      expect(inRoom(fake, room.id).some((p) => p.includes('only for the butler'))).toBe(false)
      const sessionHeard = fs.readFileSync(path.join(env.home, 'fake-claude-peer.jsonl'), 'utf8')
      expect(
        sessionHeard.split('\n').filter((l) => l.includes('only for the butler'))
      ).toHaveLength(1)
    })
  })
})
