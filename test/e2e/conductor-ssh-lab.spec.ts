import fs from 'fs'
import path from 'path'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { installAgy, seedSettings, type E2EEnv } from './helpers/env'
import { defaultControlDir } from '../../src/main/remote/ssh'
import { ownerSays } from '../../src/shared/agentGuide'
import { STARTED_IN_THE_TERMINAL } from '../../src/plugins/sessions/main/sessionAsks'
import {
  addWorkspace,
  newSessionInWith,
  openMenu,
  startSessionIn,
  terminalText,
  termIds,
  waitBooted,
  waitStartupTurnOver,
  wsGroup
} from './helpers/p1'
import {
  FAKE_GEMINI_PORT,
  HAVE_LINUX_CLAUDE,
  NEEDS_LINUX_CLAUDE,
  agyTrustsTheProjectAndFindsKoloftsNode,
  dockerAvailable,
  everyLoginOnTargetGets,
  installCurlOnTarget,
  installLabSsh,
  remoteKeyFor,
  runOnTarget,
  startFakeGeminiOnTarget,
  startSshLab,
  stopSshLab,
  transcriptOnTarget,
  useRealClaudeOnTheMachine,
  type SshLab
} from './helpers/docker'
import { startFakeDiscord, type FakeDiscord } from './helpers/fakeDiscord'

const OWNER = { id: '555', username: 'letian' }
const CHANNEL = '222'
const CHANNEL_NAME = 'koloft-all'
const BACKGROUND_CONNECT_MS = 45_000
const A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS = 60_000
const A_REAL_MODEL_TURN_THROUGH_THE_MIRROR_MS = 180_000
const PAST_TWO_IDLE_MIRROR_PULLS_YET_BEFORE_CLAUDES_IDLE_NOTICE_MS = 45_000
const CONDUCTOR_SCREEN_DRAWS_AFTER_IT_IS_SHOWN_MS = 2000
const PAST_THE_PASTE_THAT_SWALLOWS_AN_EARLY_ENTER_MS = 1000
const PAST_THE_5_S_KOLOFT_WAITS_FOR_THE_LAST_WORDS_OF_A_TURN_ENDED_ON_A_TOOL_CALL_MS = 7000
const THE_FAKES_STARTUP_REPLY = 'Creating NOTES.md.'
const A_FIRST_AGY_DOWNLOAD_ON_THE_MACHINE_MS = 300_000
const HINT_UNDER_REAL_AGYS_INPUT_BOX = '? for shortcuts'
const STAND_IN_LOG = '/tmp/stand-in-model.jsonl'
const NEVER_MADE = 'never-made-by-a-refused-command.txt'
const RESULT_CARD_OF_A_FAKES_KOLOFT_LINE = '⌨️ **Alfred** ran /koloft session '
const ARROW_DOWN = '\x1b[B'

test.describe.configure({ timeout: 420_000 })
test.beforeAll(() =>
  test.skip(!dockerAvailable(), 'needs a running Docker (for example `colima start`)')
)

function said(fake: FakeDiscord): string[] {
  return fake.posted.filter((p) => p.channelId === CHANNEL).map((p) => p.content)
}

function handedToTheButler(env: E2EEnv): string[] {
  const file = path.join(env.home, 'fake-claude-peer.jsonl')
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => (JSON.parse(l) as { message: { content: string } }).message.content)
}

function mirroredOnThisMac(env: E2EEnv, sessionId: string): string {
  const projects = path.join(env.userData, 'remote', 'kt-key', 'projects')
  if (!fs.existsSync(projects)) return ''
  const file = fs
    .readdirSync(projects)
    .map((dir) => path.join(projects, dir, `${sessionId}.jsonl`))
    .find((f) => fs.existsSync(f))
  return file ? fs.readFileSync(file, 'utf8') : ''
}

function channelRow(dlg: Locator, name: string): Locator {
  return dlg.locator('.cb-row', {
    has: dlg.page().locator('.wt-name', { hasText: new RegExp(`^#${name}$`) })
  })
}

async function bindButlerChannel(page: Page): Promise<void> {
  await openMenu(page, page.locator('.isl-butler > .ws-tab'))
  await page.locator('.menu .mi', { hasText: 'Bind Discord channel…' }).click()
  const dlg = page.getByRole('dialog', { name: 'Bind a Discord channel' })
  await expect(dlg).toBeVisible()
  await channelRow(dlg, CHANNEL_NAME).click()
  await dlg.locator('.modal-foot .btn-primary').click()
  await expect(dlg).toHaveCount(0)
}

async function allTerminals(page: Page): Promise<string> {
  await page
    .locator('.isl-butler > .ws-tab')
    .click({ timeout: 5000 })
    .catch(() => undefined)
  await page.waitForTimeout(CONDUCTOR_SCREEN_DRAWS_AFTER_IT_IS_SHOWN_MS)
  return page
    .evaluate(() => {
      const terms =
        (
          window as unknown as {
            __koloftTerms?: Record<
              string,
              {
                buffer: {
                  active: {
                    length: number
                    getLine(i: number): { translateToString(trim?: boolean): string } | undefined
                  }
                }
              }
            >
          }
        ).__koloftTerms ?? {}
      return Object.entries(terms)
        .map(([id, t]) => {
          const b = t.buffer.active
          const lines: string[] = []
          for (let i = 0; i < b.length; i++) lines.push(b.getLine(i)?.translateToString(true) ?? '')
          return `── ${id}\n${lines.join('\n').trimEnd()}`
        })
        .join('\n\n')
    })
    .catch(() => '(no terminals)')
}

interface ConductorLab {
  page: Page
  lab: SshLab
  fake: FakeDiscord
}

async function withRemoteWorkspaceConductor(
  env: E2EEnv,
  beforeLaunch: (lab: SshLab, fake: FakeDiscord) => void,
  body: (ctx: ConductorLab) => Promise<void>
): Promise<void> {
  seedSettings(env, {
    hintsOff: true,
    assist: { backend: 'claude' },
    discord: { userId: OWNER.id, userName: OWNER.username }
  })
  const fake = await startFakeDiscord(env)
  const lab = await startSshLab(env)
  let app: ElectronApplication | null = null
  let page: Page | null = null
  try {
    installLabSsh(env, lab)
    beforeLaunch(lab, fake)
    app = await launchApp(env)
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await waitBooted(page)
    expect((await addWorkspace(page, remoteKeyFor('kt-key', 'kuser'))).code).toBe('added')
    await expect(wsGroup(page, 'kt-key').locator('.ws-conn')).toHaveClass(/\bon\b/, {
      timeout: BACKGROUND_CONNECT_MS
    })
    await bindButlerChannel(page)
    await body({ page, lab, fake })
  } finally {
    await test.info().attach('channel', { body: said(fake).join('\n────\n') || '(nothing)' })
    if (page) await test.info().attach('terminals', { body: await allTerminals(page) })
    if (app) await quitAndClose(app)
    stopSshLab(lab, defaultControlDir())
    await fake.close()
  }
}

async function typeIntoRemote(page: Page, tabId: string, text: string): Promise<void> {
  await page.evaluate(([id, line]) => window.api.terminal.write(id, line), [tabId, text])
  await page.waitForTimeout(PAST_THE_PASTE_THAT_SWALLOWS_AN_EARLY_ENTER_MS)
  await page.evaluate((id) => window.api.terminal.write(id, '\r'), tabId)
}

test.describe('The butler on this Mac looking after a Claude session on an SSH machine (Docker)', () => {
  test('E-SSH-C1: the butler’s message reaches the remote session on its message socket there; the session’s question shows its row waiting for approval and is answered by the butler with koloft session answer, and the next with koloft session keys, pressed through ssh and tmux; a Bash command it asks to run is allowed by koloft session answer yes, and the session goes on to run it; a question answered in the butler’s own words takes those words; other words to a Bash command it asks to run next press Esc alone through ssh and tmux, and reach it as the butler’s message once that turn is over, so the command never runs; and a dialog of two questions, the second taking several picks, with one koloft session answer line per question; the reply that ends that turn is handed to the butler, whose answer reaches the channel; the only cards that reach it are ⌨️ result cards of the fake’s /koloft lines, the one of its session send among them (the fake’s /koloft runs no model turn, unlike the real claude’s koloft skill, whose answer takes that card’s place)', async ({
    env
  }) => {
    await withRemoteWorkspaceConductor(
      env,
      () => undefined,
      async ({ page, lab, fake }) => {
        await startSessionIn(page, 'kt-key', { remote: true })
        await waitStartupTurnOver(page, 'kt-key')
        const remote = (await page.evaluate(() => window.api.sessions.list())).find(
          (s) => s.alive && !s.overseer
        )!
        await expect
          .poll(() => mirroredOnThisMac(env, remote.sessionId), {
            timeout: A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS
          })
          .toContain(THE_FAKES_STARTUP_REPLY)
        await page.waitForTimeout(
          PAST_THE_5_S_KOLOFT_WAITS_FOR_THE_LAST_WORDS_OF_A_TURN_ENDED_ON_A_TOOL_CALL_MS
        )
        const transcript = (): string => transcriptOnTarget(lab, remote.sessionId)
        const remoteStatus = async (): Promise<string | undefined> =>
          (await page.evaluate(() => window.api.sessions.list())).find(
            (s) => s.sessionId === remote.sessionId
          )?.status

        fake.say(OWNER, `/koloft session send ${remote.sessionId} hello from Discord`)
        await expect
          .poll(transcript, { timeout: A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS })
          .toContain(ownerSays('hello from Discord'))
        await expect
          .poll(remoteStatus, { timeout: A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS })
          .toMatch(/^(waiting|idle)$/)

        await page.evaluate(
          ([id, line]) => window.api.terminal.write(id, line),
          [remote.tabId, '/ask Which colour?|Red|Green\r']
        )
        await expect
          .poll(remoteStatus, { timeout: A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS })
          .toBe('approval')
        fake.say(OWNER, `/koloft session answer ${remote.sessionId} 2`)
        await expect
          .poll(transcript, { timeout: A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS })
          .toContain('Picked: Green')
        await expect
          .poll(remoteStatus, { timeout: A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS })
          .toMatch(/^(waiting|idle)$/)

        await page.evaluate(
          ([id, line]) => window.api.terminal.write(id, line),
          [remote.tabId, '/ask Which size?|Small|Large\r']
        )
        await expect
          .poll(remoteStatus, { timeout: A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS })
          .toBe('approval')
        fake.say(OWNER, `/koloft session keys ${remote.sessionId} 1`)
        await expect
          .poll(transcript, { timeout: A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS })
          .toContain('Picked: Small')
        await expect
          .poll(
            () => said(fake).some((s) => s.includes(`, id ${remote.sessionId}:) Picked: Small`)),
            { timeout: A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS }
          )
          .toBe(true)

        await expect
          .poll(remoteStatus, { timeout: A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS })
          .toMatch(/^(waiting|idle)$/)
        for (const [line, reply, result] of [
          ['/bash make test', 'yes', '"Ran: make test"'],
          ['/ask Which drink?|Tea|Coffee', '"Hot water please"', '"Picked: Hot water please"']
        ] as const) {
          await page.evaluate(
            ([id, l]) => window.api.terminal.write(id, l + '\r'),
            [remote.tabId, line]
          )
          await expect
            .poll(remoteStatus, { timeout: A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS })
            .toBe('approval')
          fake.say(OWNER, `/koloft session answer ${remote.sessionId} ${reply}`)
          await expect
            .poll(transcript, { timeout: A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS })
            .toContain(result)
          await expect
            .poll(remoteStatus, { timeout: A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS })
            .toMatch(/^(waiting|idle)$/)
        }

        await page.evaluate(
          ([id, line]) => window.api.terminal.write(id, line),
          [remote.tabId, '/bash make lint\r']
        )
        await expect
          .poll(remoteStatus, { timeout: A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS })
          .toBe('approval')
        fake.say(OWNER, `/koloft session answer ${remote.sessionId} "use pnpm instead"`)
        await expect
          .poll(transcript, { timeout: A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS })
          .toContain('use pnpm instead')
        const turnEndedByEsc = transcript().indexOf('[Request interrupted by user for tool use]')
        expect(turnEndedByEsc).toBeGreaterThan(0)
        expect(turnEndedByEsc).toBeLessThan(transcript().indexOf('use pnpm instead'))
        expect(transcript()).not.toContain('Ran: make lint')
        await expect
          .poll(remoteStatus, { timeout: A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS })
          .toMatch(/^(waiting|idle)$/)

        await page.evaluate(
          ([id, line]) => window.api.terminal.write(id, line),
          [remote.tabId, '/ask Which colour?|Red|Green||+Which fruits?|Apple|Banana|Cherry\r']
        )
        await expect
          .poll(remoteStatus, { timeout: A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS })
          .toBe('approval')
        fake.say(OWNER, `/koloft session answer ${remote.sessionId} "$(printf '2\\n1, 3')"`)
        await expect
          .poll(transcript, { timeout: A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS })
          .toContain('Picked: Green, Apple, Cherry')
        const cards = fake.posted.filter((p) => p.card).map((p) => p.content.split('\n')[0])
        expect(cards).toContain(
          `⌨️ **Alfred** ran /koloft session send ${remote.sessionId} hello from Discord:`
        )
        expect(cards.filter((c) => !c.startsWith(RESULT_CARD_OF_A_FAKES_KOLOFT_LINE))).toEqual([])
      }
    )
  })

  // AGY§11 AGY§29
  test('E-SSH-C4: a REAL agy on the machine asks to run a command, and other words from the butler’s koloft session answer press its no key alone through ssh and tmux and reach its model as the next prompt once that turn is over, the command never run; it then asks questions there, each showing its row waiting for approval; the butler’s koloft session answer, said from Discord, answers one; one the owner already pressed a key on in its tab is left to the owner, who answers it there; and one is answered on its Inbox card (downloads agy, spends nothing)', async ({
    env
  }) => {
    test.setTimeout(A_FIRST_AGY_DOWNLOAD_ON_THE_MACHINE_MS + 300_000)
    await withRemoteWorkspaceConductor(
      env,
      (lab) => {
        seedSettings(env, { skipPermissions: false })
        installAgy(env)
        installCurlOnTarget(lab)
        startFakeGeminiOnTarget(lab, { title: 'Lab', reply: 'Done' }, STAND_IN_LOG, 0)
        everyLoginOnTargetGets(
          lab,
          'GOOGLE_GEMINI_BASE_URL',
          `http://127.0.0.1:${FAKE_GEMINI_PORT}`
        )
        agyTrustsTheProjectAndFindsKoloftsNode(lab, 'kuser')
      },
      async ({ page, lab, fake }) => {
        const before = await termIds(page)
        await newSessionInWith(page, 'kt-key', 'Antigravity')
        let tabId = ''
        await expect
          .poll(
            async () => (tabId = (await termIds(page)).find((t) => !before.includes(t)) ?? ''),
            {
              timeout: A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS
            }
          )
          .not.toBe('')
        const list = () => page.evaluate(() => window.api.sessions.list())
        await expect
          .poll(() => terminalText(page, tabId), {
            timeout: A_FIRST_AGY_DOWNLOAD_ON_THE_MACHINE_MS
          })
          .toContain(HINT_UNDER_REAL_AGYS_INPUT_BOX)
        const row = async (): Promise<{ status?: string; sessionId?: string } | undefined> =>
          (await list()).find((s) => s.tabId === tabId)
        const answers = (): string[] =>
          runOnTarget(lab, 'kuser', `cat ${STAND_IN_LOG}`)
            .split('\n')
            .filter(Boolean)
            .flatMap((l) => (JSON.parse(l) as { ran?: string }).ran ?? [])
        const asks = async (question: string): Promise<string> => {
          await typeIntoRemote(page, tabId, `ask_question: ${question}`)
          await expect
            .poll(async () => (await row())?.status, {
              timeout: A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS
            })
            .toBe('approval')
          return (await row())!.sessionId!
        }
        const doneWith = async (pick: string): Promise<void> => {
          await expect
            .poll(() => answers().some((a) => a.includes(pick)), {
              timeout: A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS
            })
            .toBe(true)
          await expect
            .poll(async () => (await row())?.status, {
              timeout: A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS
            })
            .toMatch(/^(waiting|idle)$/)
        }

        // AGY§14
        await typeIntoRemote(page, tabId, `run_command: touch ${NEVER_MADE}`)
        await expect
          .poll(async () => (await row())?.status, {
            timeout: A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS
          })
          .toBe('approval')
        const id = (await row())!.sessionId!
        fake.say(OWNER, `/koloft session answer ${id} "use pnpm instead"`)
        const saidToTheModel = (): string[] =>
          runOnTarget(lab, 'kuser', `cat ${STAND_IN_LOG}`)
            .split('\n')
            .filter(Boolean)
            .flatMap((l) => (JSON.parse(l) as { everyUserText: string[] }).everyUserText)
        await expect
          .poll(() => saidToTheModel().some((said) => said.includes('use pnpm instead')), {
            timeout: A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS
          })
          .toBe(true)
        await expect
          .poll(async () => (await row())?.status, {
            timeout: A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS
          })
          .toMatch(/^(waiting|idle)$/)
        expect(runOnTarget(lab, 'kuser', `find "$HOME" -name ${NEVER_MADE}`).trim()).toBe('')

        await asks('Which colour?|Red|Green')
        fake.say(OWNER, `/koloft session answer ${id} Green`)
        await doneWith('Green')

        await asks('Which size?|Small|Large')
        await page.evaluate(([t, key]) => window.api.terminal.write(t, key), [tabId, ARROW_DOWN])
        fake.say(OWNER, `/koloft session answer ${id} Small`)
        await expect
          .poll(() => said(fake).join('').replace(/\n/g, ''), {
            timeout: A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS
          })
          .toContain(STARTED_IN_THE_TERMINAL)
        expect(answers().some((a) => a.includes('Small'))).toBe(false)
        await page.evaluate((t) => window.api.terminal.write(t, '\r'), tabId)
        await doneWith('Large')

        await asks('Which drink?|Tea|Coffee')
        await page.locator('.ibx-entry').click()
        await page
          .locator('.inbox-page .ibx-item', {
            has: page.locator('.ibx-q', { hasText: 'Which drink?' })
          })
          .locator('.ibx-choice', { hasText: 'Coffee' })
          .click({ timeout: A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS })
        await doneWith('Coffee')
      }
    )
  })

  test('E-SSH-C3: the butler’s koloft session command types /context and /compact into the remote session, and what it printed comes back to the butler through the mirror', async ({
    env
  }) => {
    await withRemoteWorkspaceConductor(
      env,
      () => undefined,
      async ({ page, fake }) => {
        await startSessionIn(page, 'kt-key', { remote: true })
        const remote = (await page.evaluate(() => window.api.sessions.list())).find(
          (s) => s.alive && !s.overseer
        )!

        fake.say(OWNER, `/koloft session command ${remote.sessionId} /context`)
        await expect
          .poll(() => handedToTheButler(env), {
            timeout: A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS
          })
          .toContainEqual(
            expect.stringMatching(/\(From Koloft:\) ⌨️ .+ ran \/context:\n## Context Usage/)
          )

        fake.say(OWNER, `/koloft session command ${remote.sessionId} /compact`)
        await expect
          .poll(() => handedToTheButler(env), {
            timeout: A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS
          })
          .toContainEqual(expect.stringMatching(/\(From Koloft:\) ⌨️ .+ ran \/compact:\nCompacted/))
      }
    )
  })

  test('E-SSH-C2: the same with a REAL claude on the machine (opt-in, spends real money): a message, which reaches that claude as one from another session, is answered, its own question is answered by koloft session answer, and after a /compact it shows done again, not working', async ({
    env
  }) => {
    test.skip(!HAVE_LINUX_CLAUDE, NEEDS_LINUX_CLAUDE)
    test.setTimeout(5 * A_REAL_MODEL_TURN_THROUGH_THE_MIRROR_MS + 180_000)
    await withRemoteWorkspaceConductor(
      env,
      (lab) => useRealClaudeOnTheMachine(env, lab),
      async ({ page, lab, fake }) => {
        await openMenu(page, page.locator('.ws-head', { hasText: 'kt-key' }))
        await page.locator('.menu .mi', { hasText: 'New session' }).click()
        await expect
          .poll(
            async () =>
              (await page.evaluate(() => window.api.sessions.list())).find(
                (s) => s.alive && !s.overseer && s.sessionId
              )?.sessionId ?? '',
            { timeout: A_REAL_MODEL_TURN_THROUGH_THE_MIRROR_MS }
          )
          .not.toBe('')
        const remote = (await page.evaluate(() => window.api.sessions.list())).find(
          (s) => s.alive && !s.overseer
        )!
        const transcript = (): string => transcriptOnTarget(lab, remote.sessionId)
        const remoteStatus = async (): Promise<string | undefined> =>
          (await page.evaluate(() => window.api.sessions.list())).find(
            (s) => s.sessionId === remote.sessionId
          )?.status

        fake.say(
          OWNER,
          `/koloft session send ${remote.sessionId} Say the word MANGO and nothing else.`
        )
        await expect
          .poll(transcript, { timeout: A_REAL_MODEL_TURN_THROUGH_THE_MIRROR_MS })
          .toContain(ownerSays('Say the word MANGO'))
        expect(transcript()).toMatch(/"origin":\{"kind":"peer"[^}]*Say the word MANGO/)
        await expect
          .poll(transcript, { timeout: A_REAL_MODEL_TURN_THROUGH_THE_MIRROR_MS })
          .toMatch(/"type":"text","text":"MANGO/)

        await typeIntoRemote(
          page,
          remote.tabId,
          'Call your AskUserQuestion tool once, with the single question "Which colour?" and exactly two options, Red then Green. After I answer, reply with only the colour I picked, in capitals.'
        )
        await expect
          .poll(remoteStatus, { timeout: A_REAL_MODEL_TURN_THROUGH_THE_MIRROR_MS })
          .toBe('approval')
        fake.say(OWNER, `/koloft session answer ${remote.sessionId} 2`)
        await expect
          .poll(transcript, { timeout: A_REAL_MODEL_TURN_THROUGH_THE_MIRROR_MS })
          .toMatch(/"type":"text","text":"GREEN/)
        await expect
          .poll(remoteStatus, { timeout: A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS })
          .toMatch(/^(waiting|idle)$/)

        fake.say(OWNER, `/koloft session command ${remote.sessionId} /compact`)
        await expect
          .poll(() => handedToTheButler(env), {
            timeout: A_REAL_MODEL_TURN_THROUGH_THE_MIRROR_MS
          })
          .toContainEqual(
            expect.stringMatching(/ran \/compact:\nCompacted \(ctrl\+o to see full summary\)/)
          )
        await expect
          .poll(remoteStatus, { timeout: A_LINE_THROUGH_SSH_AND_BACK_BY_THE_MIRROR_MS })
          .toMatch(/^(waiting|idle)$/)
        await page.waitForTimeout(PAST_TWO_IDLE_MIRROR_PULLS_YET_BEFORE_CLAUDES_IDLE_NOTICE_MS)
        expect(await remoteStatus()).toMatch(/^(waiting|idle)$/)
      }
    )
  })
})
