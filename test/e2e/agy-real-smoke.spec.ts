import fs from 'fs'
import path from 'path'
import { execFileSync, spawn } from 'child_process'
import type { Locator, Page } from '@playwright/test'
import type { SessionUsage } from '../../src/shared/types'
import { TESTED_AGY_VERSION } from '../../src/agents/agy/main/agyMinimum'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { listMade, startListServer } from './helpers/agentVersionList'
import {
  agySessionCalls,
  E2E_AGY_ACCOUNT,
  ownersGemini,
  processesNaming,
  seedSettings,
  type E2EEnv
} from './helpers/env'
import { portFreeOnTheMac } from './helpers/fixtureServer'
import {
  koloftReadsItsListFrom,
  koloftsCopyIs,
  thePersonsOwnAgyIsOnTheirPath
} from './helpers/ownCopy'
import {
  agyConversationOnceFirstTurnEnded,
  centerTerm,
  handedFromKoloft,
  newSessionInWith,
  runIn,
  sendShortcut,
  startSessionIn,
  terminalText,
  waitBooted,
  wsRows
} from './helpers/p1'
import { answerAsItsScreenSays } from './helpers/answerByCode'
import { koloftInSession, rowOfTab } from './helpers/remoteTab'
import { aClaudeTabToSendFrom } from './helpers/agyUnread'
import {
  realAgysAsksOfOneReplyAreAnsweredOneByOne,
  rowNamesTheAsk,
  theAskNamedTakes
} from './helpers/agyAsksAtOnce'

const REAL_AGY = process.env.KOLOFT_SMOKE_AGY ?? ''
test.skip(
  !fs.existsSync(REAL_AGY),
  'set KOLOFT_SMOKE_AGY to the absolute path of a real agy for this Mac; it runs with a made-up key against a stand-in model, so it needs no account and spends nothing'
)
test.setTimeout(240_000)

const OLDER_THAN_ANY = '0.0.1'
const NEWER_THAN_ANY = '999.0.0'
const READY = '? for shortcuts'
const REPLY = 'PLUM from the stand-in model'
const TITLE = 'Stand-in title'
const LONG_ENOUGH_TO_SEE_WORKING_MS = 3000
const NEON_LOW = 'Gemini 4 Neon (Low)'
// AGY§21
const ONE_TOKEN_IN_AND_ONE_OUT_ON_NEON_USD = (3 + 15) / 1_000_000

interface ModelCall {
  model: string
  tools: number
  everyUserText: string[]
  ran?: string
}

const versionOfRealAgy = (home: string): string =>
  execFileSync(REAL_AGY, ['--version'], {
    env: { HOME: home, PATH: '/usr/bin:/bin', WSL_INTEROP: 'koloft' },
    encoding: 'utf8'
  }).trim()

async function realAgyIsKoloftsCopy(
  env: E2EEnv,
  thePersonsOwn: string,
  koloftPicks = {}
): Promise<{
  version: string
  folder: string
  turns(): ModelCall[]
  stop(): Promise<void>
}> {
  thePersonsOwnAgyIsOnTheirPath(env, thePersonsOwn)
  seedSettings(env, { hintsOff: true, skipPermissions: false, koloftPicks })
  env.launchEnv.WSL_INTEROP = 'koloft'

  const version = versionOfRealAgy(env.home)
  const folder = path.join(env.userData, 'agy-cli', version)
  fs.mkdirSync(folder, { recursive: true })
  fs.copyFileSync(REAL_AGY, path.join(folder, 'agy'), fs.constants.COPYFILE_FICLONE)
  const list = await startListServer()
  list.serves(
    listMade(Date.now(), {
      agy: [{ version, koloft: '0.1.0' }],
      bad: { agy: version === TESTED_AGY_VERSION ? [] : [TESTED_AGY_VERSION] }
    })
  )
  koloftReadsItsListFrom(list, env)

  const port = await portFreeOnTheMac()
  const log = path.join(env.home, 'stand-in-model.jsonl')
  const model = spawn(
    process.execPath,
    [
      path.join(__dirname, 'fixtures', 'fake-gemini.js'),
      String(port),
      TITLE,
      REPLY,
      log,
      String(LONG_ENOUGH_TO_SEE_WORKING_MS)
    ],
    { stdio: 'ignore' }
  )
  env.launchEnv.GOOGLE_GEMINI_BASE_URL = `http://127.0.0.1:${port}`
  return {
    version,
    folder,
    turns: () =>
      (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [])
        .map((line) => JSON.parse(line) as ModelCall)
        .filter((call) => call.tools > 0),
    stop: async () => {
      model.kill()
      await list.stop()
    }
  }
}

async function startRealAgy(page: Page): Promise<{ row: Locator; tabId: string }> {
  await newSessionInWith(page, 'ws-a', 'Antigravity')
  const tabId = (await wsRows(page, 'ws-a')
    .and(page.locator(':not(.cold)'))
    .first()
    .getAttribute('data-tab-id'))!
  const row = wsRows(page, 'ws-a').first()
  await expect.poll(() => terminalText(page, tabId), { timeout: 60_000 }).toContain(READY)
  return { row, tabId }
}

const sessionOf = (
  page: Page,
  id: string
): Promise<{ tabId: string; alive: boolean; usage?: SessionUsage } | undefined> =>
  page.evaluate(
    async (native) => (await window.api.sessions.list()).find((s) => s.nativeSessionId === native),
    id
  )

function saysItDoesNotUpdateItself(env: E2EEnv): boolean {
  const logs = path.join(env.userData, 'agy-homes', E2E_AGY_ACCOUNT, 'antigravity-cli', 'log')
  return fs
    .readdirSync(logs)
    .some((f) => fs.readFileSync(path.join(logs, f), 'utf8').includes('Auto-update disabled'))
}

// ADR-0066 AGY§43
test('real Antigravity, signed by Google, runs as Koloft’s own copy and does not update itself: a prompt shows its row working and then done under the title its model gave, on the model Koloft picked and at that model’s price; the closed session opens again with its history, on the same model, and takes the next prompt', async ({
  env
}) => {
  const agy = await realAgyIsKoloftsCopy(env, OLDER_THAN_ANY, {
    agy: { model: 'neon', effort: 'low' }
  })
  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    await koloftsCopyIs(page, 'agy', agy.version)
    const { row, tabId } = await startRealAgy(page)

    await runIn(page, centerTerm(page), 'say the word')
    await expect(row).toHaveClass(/\bst-working\b/, { timeout: 30_000 })
    await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
    await expect(row.locator('.ws-tab-title')).toHaveText(TITLE)
    expect(await terminalText(page, tabId)).toContain(REPLY)
    const { id } = await agyConversationOnceFirstTurnEnded(page, tabId)
    await expect
      .poll(async () => (await sessionOf(page, id))?.usage, { timeout: 30_000 })
      .toMatchObject({
        model: NEON_LOW,
        inTok: 1,
        outTok: 1,
        costUsd: expect.closeTo(ONE_TOKEN_IN_AND_ONE_OUT_ON_NEON_USD, 8)
      })
    expect(agy.turns().map((t) => t.model)).toEqual(['gemini-4-neon'])

    await sendShortcut(app, 'shortcut:close-tab')
    await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })
    await expect.poll(() => processesNaming(agy.folder), { timeout: 30_000 }).toEqual([])
    await row.click()
    await expect
      .poll(async () => (await sessionOf(page, id))?.alive, { timeout: 60_000 })
      .toBe(true)
    const reopened = (await sessionOf(page, id))!.tabId
    await expect.poll(() => terminalText(page, reopened), { timeout: 60_000 }).toContain(REPLY)
    await expect.poll(() => terminalText(page, reopened), { timeout: 60_000 }).toContain(READY)
    await runIn(page, centerTerm(page), 'and once more')
    await expect.poll(() => agy.turns().length, { timeout: 60_000 }).toBe(2)
    const [, next] = agy.turns()
    expect(next.model).toBe('gemini-4-neon')
    expect(next.everyUserText.join('\n')).toContain('say the word')
    expect(next.everyUserText.join('\n')).toContain('and once more')
    await expect
      .poll(async () => (await sessionOf(page, id))?.usage, { timeout: 60_000 })
      .toMatchObject({
        model: NEON_LOW,
        costUsd: expect.closeTo(2 * ONE_TOKEN_IN_AND_ONE_OUT_ON_NEON_USD, 8)
      })

    expect(saysItDoesNotUpdateItself(env)).toBe(true)
    expect(fs.readdirSync(agy.folder)).toEqual(['agy'])
    expect(agySessionCalls(env)).toEqual([])
  } finally {
    await quitAndClose(app)
    await agy.stop()
  }
})

// AGY§14 AGY§26
test('real Antigravity asking to run a command, and then asking a question, shows its row as needing the owner, and koloft session answer from another session answers both: the command runs, and the picked answer reaches the model', async ({
  env
}) => {
  const agy = await realAgyIsKoloftsCopy(env, OLDER_THAN_ANY)
  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    await koloftsCopyIs(page, 'agy', agy.version)
    await startSessionIn(page, 'ws-b')
    const helperTab = (await wsRows(page, 'ws-b').first().getAttribute('data-tab-id'))!
    const { row, tabId } = await startRealAgy(page)
    await runIn(page, centerTerm(page), 'say the word')
    const { id } = await agyConversationOnceFirstTurnEnded(page, tabId, 60_000)
    await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })

    await runIn(page, centerTerm(page), 'run_command: touch plum')
    await expect(row).toHaveClass(/\bst-approval\b/, { timeout: 60_000 })
    await expect(row.locator('.ws-tab-act')).toHaveText('Wants to run: touch plum')
    const plum = path.join(env.workspaces.a, 'plum')
    expect(fs.existsSync(plum)).toBe(false)
    expect(await answerAsItsScreenSays(page, helperTab, id, 'yes')).toBe('0')
    await expect.poll(() => fs.existsSync(plum), { timeout: 30_000 }).toBe(true)
    await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })

    await runIn(page, centerTerm(page), 'ask_question: Which colour?|Red|Green')
    await expect(row).toHaveClass(/\bst-approval\b/, { timeout: 60_000 })
    await expect(row.locator('.ws-tab-act')).toHaveText('Asks: Which colour?')
    expect(await answerAsItsScreenSays(page, helperTab, id, 'Green')).toBe('0')
    await expect.poll(() => agy.turns().at(-1)?.ran, { timeout: 60_000 }).toContain('A1: Green')
    await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
  } finally {
    await quitAndClose(app)
    await agy.stop()
  }
})

async function aRealAgyBesideAClaudeTab(
  page: Page
): Promise<{ page: Page; agyTab: string; agyId: string; senderTab: string }> {
  const senderTab = await aClaudeTabToSendFrom(page)
  const { row, tabId } = await startRealAgy(page)
  await runIn(page, centerTerm(page), 'say the word')
  const { id } = await agyConversationOnceFirstTurnEnded(page, tabId, 60_000)
  await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
  return { page, agyTab: tabId, agyId: id, senderTab }
}

// AGY§10 AGY§16
test('real Antigravity whose model asks for four commands in one reply is answered one by one from another session: the row names the command in the box on the screen each time, a yes runs that one alone, a yes with the code of one answered in the terminal meanwhile runs nothing and is shown the command that answers the next, and the one told no never runs', async ({
  env
}) => {
  const agy = await realAgyIsKoloftsCopy(env, OLDER_THAN_ANY)
  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    await koloftsCopyIs(page, 'agy', agy.version)
    await realAgysAsksOfOneReplyAreAnsweredOneByOne(
      await aRealAgyBesideAClaudeTab(page),
      (files) => files.filter((file) => fs.existsSync(path.join(env.workspaces.a, file))),
      'no'
    )
  } finally {
    await quitAndClose(app)
    await agy.stop()
  }
})

// AGY§13 AGY§16
test('a command a subagent of real Antigravity asks to run is named on the row of its session, and a yes from another session runs it', async ({
  env
}) => {
  const agy = await realAgyIsKoloftsCopy(env, OLDER_THAN_ANY)
  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    await koloftsCopyIs(page, 'agy', agy.version)
    const tab = await aRealAgyBesideAClaudeTab(page)
    await runIn(page, centerTerm(page), 'at_once: subagent_runs: touch by-subagent')
    await rowNamesTheAsk(tab, 'Wants to run: touch by-subagent')
    const made = path.join(env.workspaces.a, 'by-subagent')
    expect(fs.existsSync(made)).toBe(false)
    await theAskNamedTakes(tab, 'Wants to run: touch by-subagent', 'yes')
    await expect.poll(() => fs.existsSync(made), { timeout: 30_000 }).toBe(true)
    await expect(rowOfTab(page, tab.agyTab)).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
  } finally {
    await quitAndClose(app)
    await agy.stop()
  }
})

const EDITORS_THE_PERSON_CAN_PICK = {
  'the default editor': {},
  'Vim mode': { editorMode: 'vim' },
  'Vim mode with Insert First on': { editorMode: 'vim', vimInsertFirst: true }
}

// AGY§15 AGY§23
for (const [editor, picked] of Object.entries(EDITORS_THE_PERSON_CAN_PICK))
  test(`in ${editor} of real Antigravity, a /plan with words that another session has Koloft type is sent, and after a command agy refuses the next /plan is sent as typed, with nothing of the refused one in front`, async ({
    env
  }) => {
    const agy = await realAgyIsKoloftsCopy(env, OLDER_THAN_ANY)
    const settings = path.join(ownersGemini(env), 'antigravity-cli', 'settings.json')
    const seeded = JSON.parse(fs.readFileSync(settings, 'utf8'))
    fs.writeFileSync(settings, JSON.stringify({ ...seeded, ...picked }))
    const promptsTheModelGot = (): string[] =>
      [
        ...(agy.turns().at(-1)?.everyUserText.join('\n') ?? '').matchAll(
          /<USER_REQUEST>\n([\s\S]*?)\n<\/USER_REQUEST>/g
        )
      ].map((m) => m[1])
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await koloftsCopyIs(page, 'agy', agy.version)
      const senderTab = await aClaudeTabToSendFrom(page, 'ws-a')
      const koloft = async (args: string): Promise<void> =>
        expect(await koloftInSession(page, senderTab, args)).toBe('0')

      await koloft('session new --backend agy -- say the word')
      const { id } = await agyConversationOnceFirstTurnEnded(page, undefined, 60_000)
      const [firstPrompt] = promptsTheModelGot()

      await koloft(`session command ${id} /plan look around`)
      await expect
        .poll(promptsTheModelGot, { timeout: 60_000 })
        .toEqual([firstPrompt, '/plan look around'])

      await koloft(`session command ${id} /stauts`)
      await expect
        .poll(() => handedFromKoloft(env).join('\n'), { timeout: 60_000 })
        .toContain('Unknown command: /stauts')
      await koloft(`session command ${id} /plan now the tests`)
      await expect
        .poll(promptsTheModelGot, { timeout: 60_000 })
        .toEqual([firstPrompt, '/plan look around', '/plan now the tests'])
    } finally {
      await quitAndClose(app)
      await agy.stop()
    }
  })

// AGY§43
test('real Antigravity as Koloft’s copy, older than the person’s own: while their settings hold a value it does not know, a tab runs theirs, and once every value is one it knows, Koloft opened again runs the copy and its tab gets ready with no settings error', async ({
  env
}) => {
  const agy = await realAgyIsKoloftsCopy(env, NEWER_THAN_ANY)
  const settings = path.join(ownersGemini(env), 'antigravity-cli', 'settings.json')
  const known = fs.readFileSync(settings, 'utf8')
  fs.writeFileSync(
    settings,
    JSON.stringify({ ...JSON.parse(known), toolPermission: 'a value of a later agy' })
  )
  let app = await launchApp(env)
  try {
    let page = await app.firstWindow()
    await waitBooted(page)
    await newSessionInWith(page, 'ws-a', 'Antigravity')
    await expect.poll(() => agySessionCalls(env).length, { timeout: 60_000 }).toBe(1)

    await quitAndClose(app)
    fs.writeFileSync(settings, known)
    app = await launchApp(env)
    page = await app.firstWindow()
    await waitBooted(page)
    await koloftsCopyIs(page, 'agy', agy.version)
    const { tabId } = await startRealAgy(page)
    expect(await terminalText(page, tabId)).not.toContain('Settings Error')
  } finally {
    await quitAndClose(app)
    await agy.stop()
  }
})
