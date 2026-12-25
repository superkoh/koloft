import fs from 'fs'
import path from 'path'
import type { Locator, Page } from '@playwright/test'
import { UNSENT_WORDS_IN_THE_WAY } from '../../src/plugins/sessions/main/sessionAsks'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import type { E2EEnv } from './helpers/env'
import { claudeDrawsItsMessageBox, messageBoxOn } from './helpers/messageBox'
import {
  boundSessionId,
  FAKE_SESSION_TITLE,
  startSessionIn,
  terminalText,
  transcriptFile,
  waitBooted,
  waitStartupTurnOver,
  wsRows
} from './helpers/p1'
import {
  addRemoteWorkspace,
  installFakeRemote,
  killFakeRemote,
  machineClaudeTranscript,
  machineHome,
  REMOTE_WS_NAME
} from './helpers/remote'
import { koloftInSession } from './helpers/remoteTab'
import { claudePrompts } from './helpers/workbench'

const DRAFT = 'half a message'
const CTRL_S = '\x13'
const CTRL_U = '\x15'
const WAITS_FOR_THE_DRAFT = 'Send or clear your message to answer'
const SHOWS_WITHIN_MS = 60_000
const LONGER_THAN_A_TOAST_THAT_GOES_BY_ITSELF_MS = 5_000

const withoutLineWraps = (text: string): string => text.replace(/\s/g, '')

interface AskingTab {
  page: Page
  row: Locator
  tabId: string
  type(keys: string): Promise<void>
  answerFromTheOtherSession(reply: string): Promise<string>
  whatTheOtherSessionWasTold(): Promise<string>
  prompts(): string[]
}

async function withAClaudeTabAndAnotherSession(
  env: E2EEnv,
  remote: boolean,
  body: (tab: AskingTab) => Promise<void>
): Promise<void> {
  if (remote) installFakeRemote(env)
  claudeDrawsItsMessageBox(remote ? machineHome(env) : env.home)
  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    if (remote) await addRemoteWorkspace(page, env)
    const tabIn = async (ws: string, onTheMachine: boolean): Promise<string> => {
      await startSessionIn(page, ws, { remote: onTheMachine })
      await waitStartupTurnOver(page, ws)
      return (await wsRows(page, ws).first().getAttribute('data-tab-id'))!
    }
    const helper = await tabIn('ws-b', false)
    const ws = remote ? REMOTE_WS_NAME : 'ws-a'
    const tabId = await tabIn(ws, remote)
    const sessionId = (await boundSessionId(page, tabId))!
    await body({
      page,
      row: wsRows(page, ws).first(),
      tabId,
      type: (keys) =>
        page.evaluate(([id, k]) => window.api.terminal.write(id, k), [tabId, keys] as const),
      answerFromTheOtherSession: (reply) =>
        koloftInSession(page, helper, `session answer ${sessionId} ${reply}`),
      whatTheOtherSessionWasTold: () => terminalText(page, helper),
      prompts: () =>
        claudePrompts(
          remote
            ? machineClaudeTranscript(env, sessionId)
            : transcriptFile(env.home, env.workspaces.a, sessionId)
        )
    })
  } finally {
    await quitAndClose(app)
    if (remote) killFakeRemote(env)
  }
}

async function asksWhileTheBoxHolds(
  { page, row, tabId, type }: AskingTab,
  claudeHome: string,
  asks: string,
  typed: string[]
): Promise<void> {
  await type(`/later ${asks}\r`)
  await expect
    .poll(() => terminalText(page, tabId), { timeout: SHOWS_WITHIN_MS })
    .toContain('[fake-claude] armed')
  for (const keys of typed) await type(keys)
  await expect
    .poll(() => messageBoxOn(page, tabId), { timeout: SHOWS_WITHIN_MS })
    .toEqual({ holds: typed.at(-1), aDraftIsPutAside: typed.includes(CTRL_S) })
  fs.writeFileSync(path.join(claudeHome, 'go-later'), '')
  await expect(row).toHaveClass(/\bst-approval\b/, { timeout: SHOWS_WITHIN_MS })
  expect(await terminalText(page, tabId)).toContain(WAITS_FOR_THE_DRAFT)
}

for (const remote of [false, true]) {
  // CC§14
  test(`koloft session answer reaches the question of a ${remote ? 'remote ' : ''}Claude Code tab whose message box holds an unsent message, and that message is back in the box, not sent until the owner presses Enter`, async ({
    env
  }) => {
    test.setTimeout(300_000)
    await withAClaudeTabAndAnotherSession(env, remote, async (tab) => {
      const { page, tabId, type, prompts } = tab
      const claudeHome = remote ? machineHome(env) : env.home
      await asksWhileTheBoxHolds(tab, claudeHome, '/ask Which colour?|Red|Green', [DRAFT])

      expect(await tab.answerFromTheOtherSession('2')).toBe('0')

      await expect
        .poll(() => terminalText(page, tabId), { timeout: SHOWS_WITHIN_MS })
        .toContain('Picked: Green')
      await expect
        .poll(() => messageBoxOn(page, tabId), { timeout: SHOWS_WITHIN_MS })
        .toEqual({ holds: DRAFT, aDraftIsPutAside: false })
      expect(prompts().filter((p) => p.includes(DRAFT))).toEqual([])

      await type('\r')
      await expect
        .poll(() => prompts().filter((p) => p.includes(DRAFT)), { timeout: SHOWS_WITHIN_MS })
        .toEqual([DRAFT])
    })
  })
}

// CC§14
test('koloft session answer to a Claude Code question, while one unsent message is put aside and another is in the box, says so and leaves both; once the owner clears the box, the same answer goes in', async ({
  env
}) => {
  test.setTimeout(240_000)
  await withAClaudeTabAndAnotherSession(env, false, async (tab) => {
    const { page, row, tabId, type } = tab
    await asksWhileTheBoxHolds(tab, env.home, '/ask Which colour?|Red|Green', [
      'an earlier message',
      CTRL_S,
      DRAFT
    ])

    expect(await tab.answerFromTheOtherSession('2')).not.toBe('0')
    expect(withoutLineWraps(await tab.whatTheOtherSessionWasTold())).toContain(
      withoutLineWraps(UNSENT_WORDS_IN_THE_WAY)
    )
    expect(await messageBoxOn(page, tabId)).toEqual({ holds: DRAFT, aDraftIsPutAside: true })
    await expect(row).toHaveClass(/\bst-approval\b/)

    await type(CTRL_U)
    expect(await tab.answerFromTheOtherSession('2')).toBe('0')
    await expect.poll(() => terminalText(page, tabId)).toContain('Picked: Green')
    await expect
      .poll(() => messageBoxOn(page, tabId))
      .toEqual({ holds: '', aDraftIsPutAside: true })
  })
})

// CC§14
test('when the owner types new words before Koloft can bring the unsent message back, a notice that stays until closed names the session and says Ctrl+S brings it back, and the new words are untouched', async ({
  env
}) => {
  test.setTimeout(240_000)
  await withAClaudeTabAndAnotherSession(env, false, async (tab) => {
    const { page, tabId, type } = tab
    await asksWhileTheBoxHolds(tab, env.home, '/bash slow make test', [DRAFT])
    expect(await tab.answerFromTheOtherSession('yes')).toBe('0')
    await expect
      .poll(() => messageBoxOn(page, tabId))
      .toEqual({ holds: '', aDraftIsPutAside: true })
    await type('new words')
    fs.writeFileSync(path.join(env.home, 'go-run'), '')

    const notice = page.locator('.toast.notice')
    await expect(notice).toContainText(FAKE_SESSION_TITLE, { timeout: SHOWS_WITHIN_MS })
    await expect(notice).toContainText('Ctrl+S')
    await page.waitForTimeout(LONGER_THAN_A_TOAST_THAT_GOES_BY_ITSELF_MS)
    await expect(notice).toBeVisible()
    expect(await messageBoxOn(page, tabId)).toEqual({ holds: 'new words', aDraftIsPutAside: true })
    await notice.getByRole('button', { name: 'Close' }).click()
    await expect(notice).toHaveCount(0)
  })
})
