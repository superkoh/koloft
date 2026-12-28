import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { seedSettings, type E2EEnv } from './helpers/env'
import {
  butlerSessionOnDisk,
  discordOnDisk,
  pressNewSession,
  readAllCalls,
  resumedId,
  runIn,
  centerTerm,
  seedJsonl,
  settingsOnDisk,
  startSessionIn,
  waitBooted,
  waitForCalls
} from './helpers/p1'
import { answerCard, skipAsksQuestion, skipsAsks, YES_DONT_ASK } from './helpers/skipAsks'
import { startFakeDiscord, type FakeDiscord } from './helpers/fakeDiscord'
import { koloftOpensAgainWithNoTabToTakeBack } from './helpers/restartTabs'
import { installFakeRemote, killFakeRemote, remoteKey, seedRemoteWorkspace } from './helpers/remote'

test.setTimeout(180_000)

const OWNER = { id: '555', username: 'letian' }
const CHANNEL = { guildId: '111', channelId: '222', name: 'koloft-all' }
const ASSIST_STARTS_AND_ANSWERS_MS = 60_000
const FOLDER_HASH_CHARS = 16
const OFFLINE_REPLY = 'Koloft was offline, this message was not delivered.'
const V038_CODEX_KEY = 'codex:local:019a0000-0000-7000-8000-000000000001'

// ADR-0029
function assistFolder(env: E2EEnv, scope: string): string {
  if (scope === 'global') return path.join(env.userData, 'conductors', 'global')
  const hash = crypto.createHash('sha256').update(scope).digest('hex').slice(0, FOLDER_HASH_CHARS)
  return path.join(env.userData, 'conductors', hash)
}

function seedV038(
  env: E2EEnv,
  binding: { scope: string; backend: 'claude' | 'codex'; lastSessionKey?: string },
  extra: Record<string, unknown> = {}
): void {
  const keys = binding.lastSessionKey ? [binding.lastSessionKey] : []
  seedSettings(env, {
    hintsOff: true,
    ...extra,
    discord: {
      userId: OWNER.id,
      userName: OWNER.username,
      bindings: [
        {
          id: 'b1',
          scope: binding.scope,
          backend: binding.backend,
          channel: CHANNEL,
          sessionIds: keys,
          ...(binding.lastSessionKey ? { lastSessionKey: binding.lastSessionKey } : {}),
          touched: []
        }
      ]
    }
  })
}

function seedV051(env: E2EEnv, last: string, lastMessageId: string): void {
  seedSettings(env, {
    hintsOff: true,
    assist: { on: true, backend: 'claude' },
    discord: {
      userId: OWNER.id,
      userName: OWNER.username,
      bindings: [
        {
          id: 'b1',
          scope: 'global',
          backend: 'claude',
          channel: CHANNEL,
          lastMessageId,
          touched: [last],
          threads: [{ threadId: '900', keys: [last], name: 'An old session · ws-a' }]
        }
      ]
    },
    assistSessions: [{ scope: 'global', sessionIds: [last], lastSessionKey: last }]
  })
}

function said(fake: FakeDiscord): string[] {
  return fake.posted.filter((p) => p.channelId === CHANNEL.channelId).map((p) => p.content)
}

async function answersOnDiscord(fake: FakeDiscord, words: string): Promise<void> {
  fake.say(OWNER, words)
  await expect
    .poll(() => said(fake).some((text) => text.includes(words)), {
      timeout: ASSIST_STARTS_AND_ANSWERS_MS
    })
    .toBe(true)
}

function peerLinesReceived(env: E2EEnv): string {
  const file = path.join(env.home, 'fake-claude-peer.jsonl')
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
}

function assistCalls(env: E2EEnv, scope: string) {
  return readAllCalls(env).filter((c) => c.cwd === assistFolder(env, scope))
}

async function upgradedApp(env: E2EEnv, fake: FakeDiscord) {
  const app = await launchApp(env)
  const page = await app.firstWindow()
  await waitBooted(page)
  await expect.poll(() => fake.identifies).toBeGreaterThan(0)
  return { app, page }
}

test.describe('Upgrade continuity: what v0.38.0 left on disk keeps working after the upgrade', () => {
  test('the global Assist on Claude, Assist never chosen, becomes the butler: it resumes the same conversation, answers in Discord, and does again after a restart; the settings it writes keep its channel', async ({
    env
  }) => {
    const last = crypto.randomUUID()
    seedV038(env, { scope: 'global', backend: 'claude', lastSessionKey: last })
    seedJsonl(env, assistFolder(env, 'global'), { id: last })
    const fake = await startFakeDiscord(env)
    try {
      const first = await upgradedApp(env, fake)
      await expect
        .poll(() => assistCalls(env, 'global').map(resumedId), {
          timeout: ASSIST_STARTS_AND_ANSWERS_MS
        })
        .toEqual([last])
      await answersOnDiscord(fake, 'hello after the upgrade')
      await expect.poll(() => butlerSessionOnDisk(env)?.lastSessionKey).toBe(last)
      expect(discordOnDisk(env).channel).toEqual(CHANNEL)
      await quitAndClose(first.app)

      const again = await upgradedApp(env, fake)
      await expect
        .poll(() => assistCalls(env, 'global').map(resumedId), {
          timeout: ASSIST_STARTS_AND_ANSWERS_MS
        })
        .toEqual([last, last])
      await answersOnDiscord(fake, 'hello after a restart')
      await quitAndClose(again.app)
    } finally {
      await fake.close()
    }
  })

  for (const where of ['workspace', 'remote workspace'] as const) {
    test(`an owner who bound only a ${where}’s channel finds the butler answering in that channel: a new conversation in the butler’s own folder, the workspace Assist’s own left behind`, async ({
      env
    }) => {
      if (where === 'remote workspace') {
        installFakeRemote(env)
        seedRemoteWorkspace(env)
      }
      const scope = where === 'workspace' ? env.workspaces.a : remoteKey(env)
      const last = crypto.randomUUID()
      seedV038(env, { scope, backend: 'claude', lastSessionKey: last })
      seedJsonl(env, assistFolder(env, scope), { id: last })
      const fake = await startFakeDiscord(env)
      try {
        const first = await upgradedApp(env, fake)
        await expect
          .poll(() => assistCalls(env, 'global').map(resumedId), {
            timeout: ASSIST_STARTS_AND_ANSWERS_MS
          })
          .toEqual([undefined])
        await answersOnDiscord(fake, 'hello after the upgrade')
        expect(assistCalls(env, scope)).toEqual([])
        await expect.poll(() => discordOnDisk(env)?.channel).toEqual(CHANNEL)
        expect(butlerSessionOnDisk(env)?.sessionIds ?? []).not.toContain(last)
        await quitAndClose(first.app)
      } finally {
        await fake.close()
        if (where === 'remote workspace') killFakeRemote(env)
      }
    })
  }

  test('an Assist that ran on Codex while new sessions default to Claude starts a new conversation on Claude and still answers in Discord', async ({
    env
  }) => {
    seedV038(env, { scope: 'global', backend: 'codex', lastSessionKey: V038_CODEX_KEY })
    const fake = await startFakeDiscord(env)
    try {
      const { app } = await upgradedApp(env, fake)
      await expect
        .poll(() => assistCalls(env, 'global').length, { timeout: ASSIST_STARTS_AND_ANSWERS_MS })
        .toBe(1)
      expect(resumedId(assistCalls(env, 'global')[0])).toBeUndefined()
      await answersOnDiscord(fake, 'hello from a Codex Assist')
      await expect.poll(() => butlerSessionOnDisk(env)?.lastSessionKey).not.toBe(V038_CODEX_KEY)
      await quitAndClose(app)
    } finally {
      await fake.close()
    }
  })

  test('when new sessions default to Codex but Codex is not on this Mac, the butler runs on Claude and answers in Discord', async ({
    env
  }) => {
    seedV038(
      env,
      { scope: 'global', backend: 'codex' },
      { sessionMethods: { defaultBackend: 'codex', enabled: { claude: true, codex: true } } }
    )
    const fake = await startFakeDiscord(env)
    try {
      const { app } = await upgradedApp(env, fake)
      await expect
        .poll(() => assistCalls(env, 'global').length, { timeout: ASSIST_STARTS_AND_ANSWERS_MS })
        .toBe(1)
      await answersOnDiscord(fake, 'hello with Codex missing')
      await quitAndClose(app)
    } finally {
      await fake.close()
    }
  })

  test('a session started before the upgrade still reaches the butler by its old names, Global-conductor and Global-Assist', async ({
    env
  }) => {
    seedV038(env, { scope: 'global', backend: 'claude' })
    const fake = await startFakeDiscord(env)
    try {
      const { app, page } = await upgradedApp(env, fake)
      await expect
        .poll(() => butlerSessionOnDisk(env)?.sessionIds.length ?? 0, {
          timeout: ASSIST_STARTS_AND_ANSWERS_MS
        })
        .toBeGreaterThan(0)
      await startSessionIn(page, 'ws-a')
      await runIn(page, centerTerm(page), '/koloft session send Global-conductor "report: done"')
      await expect
        .poll(() => peerLinesReceived(env), { timeout: ASSIST_STARTS_AND_ANSWERS_MS })
        .toContain('report: done')
      await runIn(page, centerTerm(page), '/koloft session send Global-Assist "report: again"')
      await expect
        .poll(() => peerLinesReceived(env), { timeout: ASSIST_STARTS_AND_ANSWERS_MS })
        .toContain('report: again')
      await quitAndClose(app)
    } finally {
      await fake.close()
    }
  })
})

test.describe('Upgrade continuity: what v0.51.0 left on disk keeps working after the upgrade', () => {
  test('the butler’s channel in discord.bindings and its conversation in assistSessions carry over: it resumes that conversation, answers in that channel, says "not delivered" only to owner messages after the last one it saw, and the settings it writes hold both in the new shape', async ({
    env
  }) => {
    const last = crypto.randomUUID()
    seedV051(env, last, '100')
    seedJsonl(env, assistFolder(env, 'global'), { id: last })
    const fake = await startFakeDiscord(env)
    fake.history[CHANNEL.channelId] = [
      { id: '99', content: 'already handled', author: OWNER },
      { id: '101', content: 'while you were away', author: OWNER }
    ]
    try {
      const { app } = await upgradedApp(env, fake)
      await expect
        .poll(() => assistCalls(env, 'global').map(resumedId), {
          timeout: ASSIST_STARTS_AND_ANSWERS_MS
        })
        .toEqual([last])
      await expect
        .poll(() => fake.posted.filter((p) => p.content === OFFLINE_REPLY).map((p) => p.replyTo))
        .toEqual(['101'])
      await answersOnDiscord(fake, 'hello after the upgrade')
      await expect.poll(() => discordOnDisk(env)?.channel).toEqual(CHANNEL)
      expect(discordOnDisk(env)).not.toHaveProperty('bindings')
      expect(butlerSessionOnDisk(env)?.lastSessionKey).toBe(last)
      expect(butlerSessionOnDisk(env)?.sessionIds).toContain(last)
      expect(settingsOnDisk(env)).not.toHaveProperty('assistSessions')
      await quitAndClose(app)
    } finally {
      await fake.close()
    }
  })
})

test.describe('settings from before Koloft kept the answer about skipping permission asks', () => {
  test('an owner whose sessions skip them, who never picked an Assist agent, is asked once, at the next session they start; after Yes it starts skipping them as before, and neither the next one nor one after Koloft opens again is asked about', async ({
    env
  }) => {
    seedSettings(env, {
      hintsOff: true,
      assist: undefined,
      skipPermissions: true,
      skipPermissionsAgreed: undefined
    })
    const skippedByTheLastOf = async (count: number): Promise<boolean> =>
      skipsAsks('claude', (await waitForCalls(env, count))[count - 1].argv)

    const updated = await launchApp(env)
    try {
      const page = await updated.firstWindow()
      await waitBooted(page)
      await pressNewSession(page, 'ws-a')
      await answerCard(skipAsksQuestion(page), YES_DONT_ASK).click()
      expect(await skippedByTheLastOf(1)).toBe(true)
      expect(settingsOnDisk(env).skipPermissionsAgreed).toBe(true)
      await startSessionIn(page, 'ws-b')
      expect(await skippedByTheLastOf(2)).toBe(true)
    } finally {
      await quitAndClose(updated)
    }

    koloftOpensAgainWithNoTabToTakeBack(env)
    const openedAgain = await launchApp(env)
    try {
      const page = await openedAgain.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')
      expect(await skippedByTheLastOf(3)).toBe(true)
    } finally {
      await quitAndClose(openedAgain)
    }
  })

  test('an owner who had turned skipping off is never asked: the session they start asks, as before', async ({
    env
  }) => {
    seedSettings(env, { hintsOff: true, skipPermissions: false, skipPermissionsAgreed: undefined })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')
      const [call] = await waitForCalls(env, 1)
      expect(skipsAsks('claude', call.argv)).toBe(false)
      await expect(skipAsksQuestion(page)).toHaveCount(0)
    } finally {
      await quitAndClose(app)
    }
  })
})
