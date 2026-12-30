import fs from 'fs'
import path from 'path'
import type { Locator, Page } from '@playwright/test'
import { ONLY_IN_THE_TERMINAL } from '../../src/plugins/sessions/main/sessionAsks'
import {
  aYesForNoOpenAskIsRefused,
  answerAsItsScreenSays,
  commandToAnswerIn,
  howToAnswer,
  withoutLineWraps
} from './helpers/answerByCode'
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
  machineHome,
  remoteDir,
  REMOTE_WS_NAME
} from './helpers/remote'
import { koloftRunIn, typeIn } from './helpers/remoteTab'

const SHOWS_WITHIN_MS = 60_000
const within = { timeout: SHOWS_WITHIN_MS }
const YES_KEY = '1'

interface Ask {
  words: string
  rowSays: string
  names: string
  hasRun(folder: string, terminal: string): boolean
}

const command = (text: string): Ask => ({
  words: `approve Bash: ${text}`,
  rowSays: `Wants to run: ${text}`,
  names: text,
  hasRun: (folder) => fs.existsSync(path.join(folder, text.replace('touch ', '')))
})
const read = (file: string): Ask => ({
  words: `approve Read: ${file}`,
  rowSays: `Wants to read: ${path.basename(file)}`,
  names: file,
  hasRun: (_, terminal) => terminal.includes(`[fake-claude] Ran: ${file}`)
})

interface AskingTab {
  page: Page
  row: Locator
  rowSays: Locator
  tabId: string
  sessionId: string
  otherTab: string
  ran(asks: Ask[]): Promise<string[]>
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
    const otherTab = await tabIn('ws-b', false)
    const ws = remote ? REMOTE_WS_NAME : 'ws-a'
    const tabId = await tabIn(ws, remote)
    const row = wsRows(page, ws).first()
    const folder = remote ? remoteDir(env) : env.workspaces.a
    await body({
      page,
      row,
      rowSays: row.locator('.ws-tab-act'),
      tabId,
      sessionId: (await boundSessionId(page, tabId))!,
      otherTab,
      ran: async (asks) => {
        const terminal = await terminalText(page, tabId)
        return asks.filter((a) => a.hasRun(folder, terminal)).map((a) => a.names)
      }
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
    what: 'three helpers of a Claude Code tab each ask to run a command',
    remote: false,
    line: '/helpers touch ran-a||touch ran-b||touch ran-c',
    asks: [command('touch ran-a'), command('touch ran-b'), command('touch ran-c')]
  },
  {
    what: 'three helpers of a remote Claude Code tab each ask to run a command',
    remote: true,
    line: '/helpers touch ran-a||touch ran-b||touch ran-c',
    asks: [command('touch ran-a'), command('touch ran-b'), command('touch ran-c')]
  },
  {
    what: 'one reply of a Claude Code tab asks to read three files',
    remote: false,
    line: '/reads /out/a.txt||/out/b.txt||/out/c.txt',
    asks: [read('/out/a.txt'), read('/out/b.txt'), read('/out/c.txt')]
  }
])
  // CC§14
  test(`when ${what} at once, the row names the ask on the screen; a yes from another session with no code runs none and is shown that ask with its command, which runs that one alone; a yes with the code of one the owner answered in the terminal meanwhile runs nothing of the next, and the command it is shown runs that one`, async ({
    env
  }) => {
    test.setTimeout(300_000)
    env.launchEnv.KOLOFT_FAKE_PROGRAM_STATUS = '1'
    await withAClaudeTabAndAnotherSession(env, remote, async (tab) => {
      const { page, row, rowSays, tabId, sessionId, otherTab } = tab
      const ran = (): Promise<string[]> => tab.ran(asks)
      const namesOf = (some: Ask[]): string[] =>
        asks.filter((a) => some.includes(a)).map((a) => a.names)
      const nextAfter = async (gone: Ask[]): Promise<Ask> => {
        const next = await theOneOnTheScreen(
          tab,
          asks.filter((a) => !gone.includes(a))
        )
        await expect(rowSays).toHaveText(next.rowSays, within)
        await expect(row).toHaveClass(/\bst-approval\b/, within)
        return next
      }
      const yesTo = async (how: string): Promise<string> =>
        (await koloftRunIn(page, otherTab, `${how} yes`)).exit

      await typeIn(page, tabId, `${line}\r`)
      const first = await nextAfter([])
      const forTheFirst = await aYesForNoOpenAskIsRefused(
        page,
        otherTab,
        `session answer ${sessionId}`,
        first.names
      )
      expect(await ran()).toEqual([])
      expect(await howToAnswer(page, otherTab, sessionId)).toBe(forTheFirst)
      expect(await yesTo(forTheFirst)).toBe('0')
      await expect.poll(ran, within).toEqual(namesOf([first]))

      const second = await nextAfter([first])
      const forTheSecond = await howToAnswer(page, otherTab, sessionId)
      expect(await ran()).toEqual(namesOf([first]))
      await typeIn(page, tabId, YES_KEY)
      await expect.poll(ran, within).toEqual(namesOf([first, second]))

      const third = await nextAfter([first, second])
      const forTheThird = await aYesForNoOpenAskIsRefused(page, otherTab, forTheSecond, third.names)
      await expect(rowSays).toHaveText(third.rowSays)
      await expect(row).toHaveClass(/\bst-approval\b/)
      expect(await ran()).toEqual(namesOf([first, second]))

      expect(await yesTo(forTheThird)).toBe('0')
      await expect.poll(ran, within).toEqual(namesOf(asks))
      await expect(row).toHaveClass(/\bst-waiting\b/, within)
    })
  })

for (const remote of [false, true])
  // CC§14
  test(`when a ${remote ? 'remote' : 'local'} Claude Code session asks to read a file, the row says which file it wants to read; a no from another session leaves the file unread and the session waits for the owner, and a yes to its next ask reads it`, async ({
    env
  }) => {
    test.setTimeout(240_000)
    env.launchEnv.KOLOFT_FAKE_PROGRAM_STATUS = '1'
    const ask = read('/out/notes.txt')
    await withAClaudeTabAndAnotherSession(env, remote, async (tab) => {
      const { page, row, rowSays, tabId, sessionId, otherTab, ran } = tab
      for (const [answer, itShows, hasRead] of [
        ['no', `Denied: ${ask.names}`, []],
        ['yes', `Ran: ${ask.names}`, [ask.names]]
      ] as const) {
        await typeIn(page, tabId, `/reads ${ask.names}\r`)
        await expect(row).toHaveClass(/\bst-approval\b/, within)
        await expect(rowSays).toHaveText(ask.rowSays, within)
        expect(await answerAsItsScreenSays(page, otherTab, sessionId, answer)).toBe('0')
        await expect.poll(() => terminalText(page, tabId), within).toContain(itShows)
        await expect(row).toHaveClass(/\bst-waiting\b/, within)
        expect(await ran([ask])).toEqual(hasRead)
      }
    })
  })

for (const { answered, ownersKey, itShows, runs } of [
  {
    answered: 'yes from another session',
    ownersKey: undefined,
    itShows: 'running: slow make test',
    runs: true
  },
  {
    answered: 'no with Esc in the terminal',
    ownersKey: '\x1b',
    itShows: 'Interrupted',
    runs: false
  }
])
  // CC§12 CC§14
  test(`a long command of a remote Claude Code too old to report its dialog, once answered ${answered}, is not offered for an answer again: session screen and session read print no command to answer it, and a yes with its old code types nothing into the session`, async ({
    env
  }) => {
    test.setTimeout(240_000)
    await withAClaudeTabAndAnotherSession(env, true, async (tab) => {
      const { page, row, rowSays, tabId, sessionId, otherTab } = tab
      const itsTerminal = (): Promise<string> => terminalText(page, tabId)
      await typeIn(page, tabId, '/bash slow make test\r')
      await expect(rowSays).toHaveText('Wants to run: slow make test', within)
      const answerIt = await howToAnswer(page, otherTab, sessionId)
      if (ownersKey) await typeIn(page, tabId, ownersKey)
      else expect((await koloftRunIn(page, otherTab, `${answerIt} yes`)).exit).toBe('0')
      await expect.poll(itsTerminal, within).toContain(itShows)
      if (!runs) await expect(row).toHaveClass(/\bst-waiting\b/, within)

      for (const verb of ['screen', 'read']) {
        const { exit, said } = await koloftRunIn(page, otherTab, `session ${verb} ${sessionId}`)
        expect(exit, said).toBe('0')
        expect(said).not.toContain(withoutLineWraps('is waiting for an answer to this now'))
        expect(commandToAnswerIn(said)).toBeUndefined()
      }
      const again = await koloftRunIn(page, otherTab, `${answerIt} yes`)
      expect(again.exit, again.said).toBe('1')
      expect(commandToAnswerIn(again.said)).toBeUndefined()
      expect(await itsTerminal()).not.toContain('Ran: slow make test')

      if (runs) {
        fs.writeFileSync(path.join(machineHome(env), 'go-run'), '')
        await expect.poll(itsTerminal, within).toContain('Ran: slow make test')
      }
      await expect(row).toHaveClass(/\bst-waiting\b/, within)
      await typeIn(page, tabId, '/answer typed after nothing\r')
      await expect.poll(itsTerminal, within).toContain('answered: typed after nothing')
    })
  })

// CC§12 CC§14
test('when two helpers of a Claude Code too old to report its dialog each ask to run a command, koloft session answer yes is refused for the terminal and runs neither, and the row still waits', async ({
  env
}) => {
  test.setTimeout(240_000)
  const asks = [command('touch ran-a'), command('touch ran-b')]
  await withAClaudeTabAndAnotherSession(env, false, async (tab) => {
    const { page, row, rowSays, tabId, sessionId, otherTab, ran } = tab
    await typeIn(page, tabId, '/helpers touch ran-a||touch ran-b\r')
    await expect(row).toHaveClass(/\bst-approval\b/, within)
    await expect(rowSays).toHaveText(/^Wants to run: touch ran-[ab]$/)

    expect(await answerAsItsScreenSays(page, otherTab, sessionId, 'yes')).not.toBe('0')
    expect(withoutLineWraps(await terminalText(page, otherTab))).toContain(
      withoutLineWraps(ONLY_IN_THE_TERMINAL)
    )
    expect(await ran(asks)).toEqual([])
    await expect(row).toHaveClass(/\bst-approval\b/)
    await expect(rowSays).toHaveText(/^Wants to run: touch ran-[ab]$/)
  })
})
