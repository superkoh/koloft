import fs from 'fs'
import path from 'path'
import type { ElectronApplication, Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { installAgy, installCodex, seedSettings, trustInAgy, type E2EEnv } from './helpers/env'
import { codexCalls } from './helpers/codex'
import {
  bringsItsOwnCodexSettings,
  ITS_SERVER,
  projectQuestion,
  startCodexInAProject,
  serversTheScreenJoins,
  startedWithoutTheProject
} from './helpers/projectSettings'
import {
  clickAppMenuItem,
  closeActiveTab,
  settingsOnDisk,
  startSessionIn,
  terminalText,
  waitBooted,
  waitConductorStarted,
  wsRows
} from './helpers/p1'
import {
  OTHER_AGENTS_ON_THE_MACHINE,
  REMOTE_WS_NAME,
  addRemoteWorkspace,
  killFakeRemote,
  launchWithRemote
} from './helpers/remote'
import {
  agentProposes,
  askDialog,
  butlerVersions,
  ownerWrites,
  startIn,
  versionsOnDisk
} from './helpers/instructions'
import {
  callbackText,
  startFakeDiscord,
  type FakeDiscord,
  type FakePost
} from './helpers/fakeDiscord'
import type { BackendId, SessionInfo } from '../../src/shared/types'
import type { InstructionsVersion } from '../../src/core/ownerInstructions'
import {
  CHANGED,
  CHANGED_MEANWHILE,
  CHANGED_ON_THE_COMPUTER,
  NOT_CHANGED,
  STOPPED_WAITING
} from '../../src/plugins/discord/main/instructionCards'
import { SESSION_CLOSED } from '../../src/plugins/discord/main/buttons'
import {
  USE_THEM,
  usesThemFromItsNextStart
} from '../../src/plugins/sessions/shared/projectSettingsAsk'
import { INSTRUCTIONS_CHANGED_MEANWHILE } from '../../src/plugins/sessions/shared/instructionAsks'

test.setTimeout(240_000)
test.afterEach(({ env }) => killFakeRemote(env))

const OWNER = { id: '555', username: 'letian' }
const CHANNEL = '222'
const STARTS_AND_ANSWERS_MS = 90_000
const A_CARD_WOULD_HAVE_LANDED_MS = 3000
const KOLOFT_LOOKS_AGAIN_AFTER_MS = 500
const WRITTEN = 'Answer in Chinese.'

function seedBinding(env: E2EEnv, more: Parameters<typeof seedSettings>[1] = {}): void {
  seedSettings(env, {
    hintsOff: true,
    assist: { backend: 'claude' },
    discord: {
      userId: OWNER.id,
      userName: OWNER.username,
      channel: { guildId: '111', channelId: CHANNEL, name: 'koloft-all' }
    },
    ...more
  })
}

type Launch = () => Promise<{ app: ElectronApplication; page: Page }>
type Body = (page: Page, fake: FakeDiscord, app: ElectronApplication) => Promise<void>

const onThisMac =
  (env: E2EEnv): Launch =>
  async () => {
    const app = await launchApp(env)
    return { app, page: await app.firstWindow() }
  }

async function withDiscord(env: E2EEnv, body: Body, launch = onThisMac(env)): Promise<void> {
  const fake = await startFakeDiscord(env)
  const { app, page } = await launch()
  try {
    await waitBooted(page)
    await expect.poll(() => fake.identifies).toBe(1)
    await waitConductorStarted(env, STARTS_AND_ANSWERS_MS)
    await body(page, fake, app)
  } finally {
    await quitAndClose(app)
    await fake.close()
  }
}

const cardsFor = (fake: FakeDiscord, line: string, channelId: string): FakePost[] =>
  fake.posted.filter((p) => p.channelId === channelId && p.content.includes(`+ ${line}`))

async function cardFor(fake: FakeDiscord, line: string, channelId = CHANNEL): Promise<FakePost> {
  await expect
    .poll(() => cardsFor(fake, line, channelId).length, { timeout: STARTS_AND_ANSWERS_MS })
    .toBe(1)
  return cardsFor(fake, line, channelId)[0]
}

const endOf = (fake: FakeDiscord, card: FakePost): string =>
  fake.edits
    .filter((e) => e.id === card.id)
    .map((e) => e.content)
    .join('\n')

async function endsAs(fake: FakeDiscord, card: FakePost, footer: string): Promise<void> {
  await expect.poll(() => endOf(fake, card)).toContain(`-# ${footer}`)
  expect(fake.edits.filter((e) => e.id === card.id).at(-1)?.buttons ?? []).toEqual([])
}

async function liveSession(page: Page, wanted: (s: SessionInfo) => boolean): Promise<SessionInfo> {
  let found: SessionInfo | undefined
  await expect
    .poll(
      async () => {
        const all = await page.evaluate(() => window.api.sessions.list())
        found = all.find((s) => s.alive && !s.overseer && !!s.sessionId && wanted(s))
        return !!found
      },
      { timeout: STARTS_AND_ANSWERS_MS }
    )
    .toBe(true)
  return found!
}

function typeIn(page: Page, tabId: string, line: string): Promise<void> {
  return page.evaluate(([id, l]) => window.api.terminal.write(id, l + '\r'), [tabId, line])
}

function press(fake: FakeDiscord, card: FakePost, label: string): void {
  fake.press(
    OWNER,
    card.buttons!.find((b) => b.label === label)!,
    card.channelId
  )
}

async function phoneDeclinesThenAgrees(
  page: Page,
  env: E2EEnv,
  fake: FakeDiscord,
  wsName: string,
  backend: BackendId
): Promise<void> {
  const before = versionsOnDisk(env)
  const declined = `${backend} asked first: lint before pushing.`
  await agentProposes(page, declined)
  const first = await cardFor(fake, declined)
  expect(first.content).toMatch(/^❓ \*\*.+ · .+\*\* is waiting for you\./)
  expect(first.content.split('\n')[0]).toContain(wsName)
  press(fake, first, "Don't change")
  await expect(askDialog(page)).toHaveCount(0)
  await endsAs(fake, first, NOT_CHANGED)
  expect(versionsOnDisk(env)).toEqual(before)

  const agreed = `${backend} says: run npm test first.`
  await agentProposes(page, agreed)
  const second = await cardFor(fake, agreed)
  press(fake, second, 'Change them')
  await expect(askDialog(page)).toHaveCount(0)
  await expect
    .poll(() => versionsOnDisk(env).at(-1)?.text)
    .toBe(`${before.at(-1)?.text ?? ''}\n${agreed}`)
  await endsAs(fake, second, CHANGED)
}

const withOneSession = (env: E2EEnv, body: Body): Promise<void> =>
  withDiscord(env, async (page, fake, app) => {
    await ownerWrites(page, 'ws-a', WRITTEN)
    await startSessionIn(page, 'ws-a')
    await body(page, fake, app)
  })

// ADR-0069
test('a Codex tab in a project whose own .codex folder starts a program asks on a card while the owner is away; “Use them” there closes the question at the Mac, leaves the running Codex as it is and says the settings count from the next start, and the next start has them', async ({
  env
}) => {
  seedBinding(env, { skipPermissions: false })
  installCodex(env)
  const folder = env.workspaces.a
  bringsItsOwnCodexSettings(folder)
  const withoutTheProject = (): boolean[] =>
    serversTheScreenJoins(env).map((server) => startedWithoutTheProject(server, folder))
  await withDiscord(env, async (page, fake, app) => {
    await startCodexInAProject(
      { page, wsName: 'ws-a', screens: () => codexCalls(env) },
      'st-approval'
    )
    const itsCards = (): FakePost[] =>
      fake.posted.filter((p) => p.content.includes("Use this project's Codex settings?"))
    await expect.poll(() => itsCards().length, { timeout: STARTS_AND_ANSWERS_MS }).toBe(1)
    const [card] = itsCards()
    expect(card.channelId).toBe(CHANNEL)
    expect(card.content.split('\n')[0]).toContain('ws-a')
    expect(card.content).toContain('ws-a brings settings')
    expect(card.content).toContain(ITS_SERVER)
    await expect(projectQuestion(page)).toBeVisible()

    press(fake, card, USE_THEM)
    await endsAs(fake, card, `✅ ${usesThemFromItsNextStart('codex')}`)
    await expect(projectQuestion(page)).toHaveCount(0)
    expect(withoutTheProject()).toEqual([true])

    await clickAppMenuItem(app, page, 'restart-session')
    await expect.poll(() => codexCalls(env).length, { timeout: STARTS_AND_ANSWERS_MS }).toBe(2)
    expect(withoutTheProject()).toEqual([true, false])
    await expect(projectQuestion(page)).toHaveCount(0)
  })
})

test.describe('Discord: the owner agrees on the phone to an agent’s proposed change to the Instructions', () => {
  test('on this Mac, a Claude Code, Codex and Antigravity session with no room each post their change to the butler’s channel, naming the session and its workspace; Don’t change writes nothing, Change them writes the line, and the box at the Mac goes either way', async ({
    env
  }) => {
    seedBinding(env)
    installCodex(env)
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    await withDiscord(env, async (page, fake) => {
      await ownerWrites(page, 'ws-a', WRITTEN)
      for (const backend of ['claude', 'codex', 'agy'] as const) {
        await startIn(page, 'ws-a', backend)
        await phoneDeclinesThenAgrees(page, env, fake, 'ws-a', backend)
      }
    })
  })

  test('on a remote workspace, a Claude Code, Codex and Antigravity session each post their change the same way, and Change them writes that workspace’s own instructions', async ({
    env
  }) => {
    seedBinding(env)
    for (const agent of OTHER_AGENTS_ON_THE_MACHINE) agent.install(env)
    await withDiscord(
      env,
      async (page, fake) => {
        await addRemoteWorkspace(page, env)
        await ownerWrites(page, REMOTE_WS_NAME, WRITTEN)
        for (const backend of ['claude', 'codex', 'agy'] as const) {
          await startIn(page, REMOTE_WS_NAME, backend)
          await phoneDeclinesThenAgrees(page, env, fake, REMOTE_WS_NAME, backend)
        }
      },
      () => launchWithRemote(env)
    )
  })

  test('the butler’s own change, asked from Discord, comes as a card in its channel under its name, and Change them there writes its instructions', async ({
    env
  }) => {
    seedBinding(env)
    await withDiscord(env, async (_page, fake) => {
      const line = 'Ask me before any session merges a pull request.'
      fake.say(OWNER, `/koloft instructions add -- ${line}`)
      const card = await cardFor(fake, line)
      expect(card.content).toMatch(/^❓ \*\*Alfred\*\* is waiting for you\./)
      expect(card.content).toContain("Alfred wants to change Alfred's instructions: 1 line added.")
      expect(butlerVersions(env)).toEqual([])
      press(fake, card, 'Change them')
      await expect
        .poll(() => butlerVersions(env).at(-1))
        .toMatchObject({ text: line, by: 'Alfred' })
      await endsAs(fake, card, CHANGED)
    })
  })

  test('a helper the butler started proposes a line for the butler’s instructions: its card in the butler’s channel names it as the butler’s helper', async ({
    env
  }) => {
    seedBinding(env)
    await withDiscord(env, async (page, fake) => {
      const line = 'Keep helpers short.'
      fake.say(OWNER, '/koloft session new --name Tidy -- sort it')
      const helper = await liveSession(page, (s) => s.title === 'Tidy')
      await typeIn(page, helper.tabId, `/koloft instructions add -- ${line}`)
      const card = await cardFor(fake, line)
      expect(card.content).toMatch(/^❓ \*\*Tidy \(Alfred's helper\)\*\* is waiting for you\./)
      press(fake, card, 'Change them')
      await expect.poll(() => butlerVersions(env).at(-1)).toMatchObject({ text: line, by: 'Tidy' })
      await endsAs(fake, card, CHANGED)
    })
  })

  test('a session with no room proposes a line for the instructions for every workspace: its card in the butler’s channel says so in its first sentence and in its last, and Change them writes that block, not the workspace’s', async ({
    env
  }) => {
    seedBinding(env)
    await withOneSession(env, async (page, fake) => {
      const line = 'Answer every message in Chinese.'
      const session = await liveSession(page, (s) => !!s.sessionId)
      await typeIn(page, session.tabId, `/koloft instructions add --every-workspace -- ${line}`)
      const card = await cardFor(fake, line)
      expect(card.content.split('\n')[0]).toContain('ws-a')
      expect(card.content).toMatch(
        /wants to change the instructions for every workspace: 1 line added\./
      )
      expect(card.content).toContain(
        '-# Nothing changes until you agree. Sessions started afterwards, in every workspace that does not leave them out, follow the new text.'
      )
      press(fake, card, 'Change them')
      await expect
        .poll(() =>
          (settingsOnDisk(env).everyWorkspaceInstructions as InstructionsVersion[]).at(-1)
        )
        .toMatchObject({ text: line })
      expect(versionsOnDisk(env).at(-1)?.text).toBe(WRITTEN)
      await endsAs(fake, card, CHANGED)
    })
  })

  test('a session with a room of its own posts its change in that room, under its own name, and not in the butler’s channel', async ({
    env
  }) => {
    seedBinding(env)
    await withDiscord(env, async (page, fake) => {
      const line = 'Rooms ask here.'
      await startSessionIn(page, 'ws-a')
      const session = await liveSession(page, (s) => !!s.sessionId)
      await typeIn(page, session.tabId, `/later /koloft instructions add -- ${line}`)
      fake.say(OWNER, `/koloft discord thread open ${session.sessionId}`)
      await expect
        .poll(() => fake.threads.filter((t) => t.parent_id === CHANNEL).length, {
          timeout: STARTS_AND_ANSWERS_MS
        })
        .toBe(1)
      const room = fake.threads.find((t) => t.parent_id === CHANNEL)!
      fs.writeFileSync(path.join(env.home, 'go-later'), '')
      const card = await cardFor(fake, line, room.id)
      expect(card.content).toMatch(/^❓ \*\*[^·*]+\*\* is waiting for you\./)
      expect(cardsFor(fake, line, CHANNEL)).toEqual([])
      press(fake, card, 'Change them')
      await expect.poll(() => versionsOnDisk(env).at(-1)?.text).toBe(line)
      await endsAs(fake, card, CHANGED)
    })
  })

  test('answered at the Mac first, the card loses its buttons and says what was answered there', async ({
    env
  }) => {
    seedBinding(env)
    await withOneSession(env, async (page, fake) => {
      const line = 'Answered at the Mac.'
      await agentProposes(page, line)
      const card = await cardFor(fake, line)
      await askDialog(page).getByRole('button', { name: 'Change them' }).click()
      await endsAs(fake, card, CHANGED_ON_THE_COMPUTER)
      expect(versionsOnDisk(env).at(-1)?.text).toBe(`${WRITTEN}\n${line}`)
      press(fake, card, 'Change them')
      await expect
        .poll(() => fake.callbacks.map(callbackText))
        .toContain('Koloft is no longer waiting for this.')
    })
  })

  test('when nobody answers in time, the card says Koloft stopped waiting and nothing changed, and the agent is told', async ({
    env
  }) => {
    seedBinding(env)
    env.launchEnv.KOLOFT_INSTRUCTIONS_ASK_MS = '8000'
    await withOneSession(env, async (page, fake) => {
      const line = 'Nobody answers this.'
      await agentProposes(page, line)
      const card = await cardFor(fake, line)
      await endsAs(fake, card, STOPPED_WAITING)
      await expect(askDialog(page)).toHaveCount(0)
      expect(versionsOnDisk(env).at(-1)?.text).toBe(WRITTEN)
    })
  })

  test('closing the session ends its card with The session closed', async ({ env }) => {
    seedBinding(env)
    await withOneSession(env, async (page, fake, app) => {
      const line = 'Closed before an answer.'
      await agentProposes(page, line)
      const card = await cardFor(fake, line)
      await closeActiveTab(app, page)
      await endsAs(fake, card, SESSION_CLOSED)
      expect(versionsOnDisk(env).at(-1)?.text).toBe(WRITTEN)
    })
  })

  test('agreed on the phone after the owner rewrote the text at the Mac: nothing is written, the card says the instructions changed meanwhile, and the Mac shows it too', async ({
    env
  }) => {
    seedBinding(env)
    await withOneSession(env, async (page, fake) => {
      const line = 'Lost to a rewrite.'
      await agentProposes(page, line)
      const card = await cardFor(fake, line)
      await ownerWrites(page, 'ws-a', 'The owner rewrote it.')
      press(fake, card, 'Change them')
      await expect(page.locator('.toast-msg')).toContainText(INSTRUCTIONS_CHANGED_MEANWHILE)
      await endsAs(fake, card, CHANGED_MEANWHILE)
      expect(versionsOnDisk(env).at(-1)?.text).toBe('The owner rewrote it.')
    })
  })

  test('while the owner is away, a session whose Instructions card is already in the butler’s channel gets no room for it, and another session that asks a question gets one', async ({
    env
  }) => {
    seedBinding(env)
    env.launchEnv.KOLOFT_AWAY_LOOK_MS = String(KOLOFT_LOOKS_AGAIN_AFTER_MS)
    await withOneSession(env, async (page, fake) => {
      await startSessionIn(page, 'ws-b')
      const tabIn = async (ws: string): Promise<string> =>
        (await wsRows(page, ws).first().getAttribute('data-tab-id'))!
      const [wsA, wsB] = [await tabIn('ws-a'), await tabIn('ws-b')]
      const line = 'Asked while away.'
      await typeIn(page, wsA, `/koloft instructions add -- ${line}`)
      await cardFor(fake, line)
      const rooms = (): typeof fake.threads => fake.threads.filter((t) => t.parent_id === CHANNEL)
      await typeIn(page, wsB, '/ask Which colour?|Red|Green')
      await expect.poll(() => rooms().length, { timeout: STARTS_AND_ANSWERS_MS }).toBe(1)
      await expect
        .poll(
          () =>
            fake.posted
              .filter((p) => p.channelId === rooms()[0].id)
              .map((p) => p.content)
              .join('\n'),
          { timeout: STARTS_AND_ANSWERS_MS }
        )
        .toContain('Which colour?')
      expect(rooms()).toHaveLength(1)
    })
  })

  test('while the owner is at the Mac the ask shows only there; once the owner is away, its card follows', async ({
    env
  }) => {
    seedBinding(env)
    const presence = path.join(env.home, 'presence.txt')
    fs.writeFileSync(presence, 'active')
    env.launchEnv.KOLOFT_TEST_PRESENCE_FILE = presence
    await withOneSession(env, async (page, fake) => {
      const line = 'Asked while at the Mac.'
      await agentProposes(page, line)
      await page.waitForTimeout(A_CARD_WOULD_HAVE_LANDED_MS)
      expect(cardsFor(fake, line, CHANNEL)).toEqual([])
      fs.writeFileSync(presence, 'idle')
      const card = await cardFor(fake, line)
      press(fake, card, "Don't change")
      await endsAs(fake, card, NOT_CHANGED)
      await expect(askDialog(page)).toHaveCount(0)
    })
  })

  test('with Discord turned off in Settings ▸ Plugins, no card is posted and the box at the Mac works as before', async ({
    env
  }) => {
    seedBinding(env, { pluginsOn: { discord: false } })
    const fake = await startFakeDiscord(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await ownerWrites(page, 'ws-a', WRITTEN)
      await startSessionIn(page, 'ws-a')
      const tab = (await page.evaluate(() => window.api.sessions.list())).find(
        (s) => s.alive && !s.overseer
      )!.tabId
      const line = 'Discord is off.'
      await agentProposes(page, line)
      await askDialog(page).getByRole('button', { name: 'Change them' }).click()
      await expect
        .poll(() => terminalText(page, tab), { timeout: STARTS_AND_ANSWERS_MS })
        .toContain('The owner agreed')
      expect(versionsOnDisk(env).at(-1)?.text).toBe(`${WRITTEN}\n${line}`)
      expect(fake.posted.filter((p) => p.content.includes(line))).toEqual([])
    } finally {
      await quitAndClose(app)
      await fake.close()
    }
  })
})
