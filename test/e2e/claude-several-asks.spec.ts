import type { Locator, Page } from '@playwright/test'
import { ONLY_IN_THE_TERMINAL } from '../../src/plugins/sessions/main/sessionAsks'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import type { E2EEnv } from './helpers/env'
import {
  boundSessionId,
  startSessionIn,
  terminalText,
  waitBooted,
  waitStartupTurnOver,
  wsRows
} from './helpers/p1'
import {
  addRemoteWorkspace,
  installFakeRemote,
  killFakeRemote,
  REMOTE_WS_NAME
} from './helpers/remote'
import { koloftInSession, typeIn } from './helpers/remoteTab'

const SHOWS_WITHIN_MS = 60_000
const within = { timeout: SHOWS_WITHIN_MS }

interface Ask {
  words: string
  rowSays: string
  ran: string
}

const command = (text: string): Ask => ({
  words: `approve Bash: ${text}`,
  rowSays: `Wants to run: ${text}`,
  ran: text
})
const read = (dir: string, name: string): Ask => ({
  words: `approve Read: ${dir}/${name}`,
  rowSays: `Wants to read: ${name}`,
  ran: `${dir}/${name}`
})

interface AskingTab {
  page: Page
  row: Locator
  rowSays: Locator
  tabId: string
  yesFromTheOtherSession(): Promise<string>
  whatTheOtherSessionWasTold(): Promise<string>
  ran(): Promise<string[]>
}

async function withAClaudeTabAndAnotherSession(
  env: E2EEnv,
  remote: boolean,
  body: (tab: AskingTab) => Promise<void>
): Promise<void> {
  if (remote) installFakeRemote(env)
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
    const other = await tabIn('ws-b', false)
    const ws = remote ? REMOTE_WS_NAME : 'ws-a'
    const tabId = await tabIn(ws, remote)
    const sessionId = await boundSessionId(page, tabId)
    const row = wsRows(page, ws).first()
    await body({
      page,
      row,
      rowSays: row.locator('.ws-tab-act'),
      tabId,
      yesFromTheOtherSession: () => koloftInSession(page, other, `session answer ${sessionId} yes`),
      whatTheOtherSessionWasTold: () => terminalText(page, other),
      ran: async () =>
        [...(await terminalText(page, tabId)).matchAll(/\[fake-claude\] Ran: (\S.*)/g)].map((m) =>
          m[1].trim()
        )
    })
  } finally {
    await quitAndClose(app)
    if (remote) killFakeRemote(env)
  }
}

async function theOneOnTheScreen({ page, tabId }: AskingTab, asks: Ask[]): Promise<Ask> {
  const onScreen = async (): Promise<Ask | undefined> => {
    const boxes = [
      ...(await terminalText(page, tabId)).matchAll(/dialog on screen: (approve \S.*)/g)
    ]
    return asks.find((a) => a.words === boxes.at(-1)?.[1].trim())
  }
  await expect.poll(onScreen, within).toBeTruthy()
  return (await onScreen())!
}

for (const { what, remote, line, asks } of [
  {
    what: 'two helpers of a Claude Code tab each ask to run a command',
    remote: false,
    line: '/helpers make a||make b',
    asks: [command('make a'), command('make b')]
  },
  {
    what: 'two helpers of a remote Claude Code tab each ask to run a command',
    remote: true,
    line: '/helpers make a||make b',
    asks: [command('make a'), command('make b')]
  },
  {
    what: 'one reply of a Claude Code tab asks to read two files',
    remote: false,
    line: '/reads /out/a.txt||/out/b.txt',
    asks: [read('/out', 'a.txt'), read('/out', 'b.txt')]
  }
])
  // CC§14
  test(`when ${what} at once, the row names the ask on the screen, koloft session answer yes from another session runs that one alone, the row then names the other, and a second yes runs it`, async ({
    env
  }) => {
    test.setTimeout(300_000)
    env.launchEnv.KOLOFT_FAKE_PROGRAM_STATUS = '1'
    await withAClaudeTabAndAnotherSession(env, remote, async (tab) => {
      const { page, row, rowSays, tabId, ran } = tab
      await typeIn(page, tabId, `${line}\r`)
      await expect(row).toHaveClass(/\bst-approval\b/, within)
      const first = await theOneOnTheScreen(tab, asks)
      const second = asks.find((a) => a !== first)!
      await expect(rowSays).toHaveText(first.rowSays, within)

      expect(await tab.yesFromTheOtherSession()).toBe('0')
      await expect.poll(ran, within).toEqual([first.ran])
      await expect(rowSays).toHaveText(second.rowSays, within)
      await expect(row).toHaveClass(/\bst-approval\b/)
      expect(await ran()).toEqual([first.ran])

      expect(await tab.yesFromTheOtherSession()).toBe('0')
      await expect.poll(ran, within).toEqual([first.ran, second.ran])
      await expect(row).toHaveClass(/\bst-waiting\b/, within)
    })
  })

// CC§12 CC§14
test('when two helpers of a Claude Code too old to report its dialog each ask to run a command, koloft session answer yes is refused for the terminal and runs neither, and the row still waits', async ({
  env
}) => {
  test.setTimeout(240_000)
  await withAClaudeTabAndAnotherSession(env, false, async (tab) => {
    const { page, row, rowSays, tabId, ran } = tab
    await typeIn(page, tabId, '/helpers make a||make b\r')
    await expect(row).toHaveClass(/\bst-approval\b/, within)
    await expect(rowSays).toHaveText(/^Wants to run: make [ab]$/)

    expect(await tab.yesFromTheOtherSession()).not.toBe('0')
    const withoutLineWraps = (text: string): string => text.replace(/\s/g, '')
    expect(withoutLineWraps(await tab.whatTheOtherSessionWasTold())).toContain(
      withoutLineWraps(ONLY_IN_THE_TERMINAL)
    )
    expect(await ran()).toEqual([])
    await expect(row).toHaveClass(/\bst-approval\b/)
    await expect(rowSays).toHaveText(/^Wants to run: make [ab]$/)
  })
})
