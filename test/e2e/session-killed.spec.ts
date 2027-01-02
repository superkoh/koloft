import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import type { SessionInfo } from '../../src/shared/types'
import { SESSIONS_ENDED_WITHIN_ARE_TOLD_TOGETHER_MS } from '../../src/main/endedTogether'
import { attentionReason } from '../../src/shared/types'
import {
  test,
  expect,
  clickOsNotification,
  launchApp,
  osOutlets,
  ownerLooksAway,
  ownerWatchesTheWindow,
  pendingAttention,
  quitAndClose
} from './helpers/app'
import { seedSettings, type E2EEnv } from './helpers/env'
import { promptsKoloftGaveIt } from './helpers/handOver'
import {
  ENDED_FROM_OUTSIDE,
  ENDED_ROW_NOTE,
  NO_KEY_PRESSED_LATELY_MS,
  closeKeptTab,
  endedBar,
  killSession,
  openSessionTerminal,
  panelTerm,
  processAlive,
  readCalls,
  resumedId,
  runIn,
  startSessionIn,
  switchToRow,
  termIds,
  waitBooted,
  wsGroup,
  wsRows
} from './helpers/p1'
import {
  addRemoteWorkspace,
  anotherKoloftAttachesToEverySession,
  installFakeRemote,
  itsFirstMessageIsInThere,
  killFakeRemote,
  machineHome,
  tmuxClientsOnTheMachine
} from './helpers/remote'
import { koloftRunIn, rowOfTab } from './helpers/remoteTab'
import { EVERY_KIND_OF_TAB, type SessionKind } from './helpers/sessionKinds'

const ONLY_ON_THE_KIDS_LINE = 'started by: you'
const WALK_MS = 300_000
const A_START_ENDS_ITS_FIRST_TURN = { timeout: 90_000 }
const AN_END_IS_SEEN_AND_TOLD = { timeout: 60_000 }
const KOLOFT_HAS_LOOKED_AT_THE_MACHINE = { timeout: 60_000 }

const endedNotice = (page: Page): Locator => page.locator('.toast.notice')

const squeezed = (text: string): string => text.replace(/\s+/g, '')

async function sessionIn(page: Page, tabId: string): Promise<SessionInfo> {
  return (await page.evaluate(() => window.api.sessions.list())).find((s) => s.tabId === tabId)!
}

interface StarterWithAKid {
  page: Page
  starterTab: string
  kidRow: Locator
  kidTab: string
  kidId: string
  run(args: string): Promise<string>
  kidInList(): Promise<{ lines: number; said: string }>
  toldOfAnEnd(): string[]
  kidRuns(launches: number): Promise<string>
}

async function starterWithAKid(
  app: ElectronApplication,
  env: E2EEnv,
  kind: SessionKind
): Promise<StarterWithAKid> {
  const page = await app.firstWindow()
  await waitBooted(page)
  if (kind.remote) await addRemoteWorkspace(page, env)
  await kind.start(page, env)
  const starterTab = (await wsRows(page, kind.ws).first().getAttribute('data-tab-id'))!
  const starter = await sessionIn(page, starterTab)
  const starterId = starter.nativeSessionId ?? starter.sessionId

  const run = async (args: string): Promise<string> => {
    const { exit, said } = await koloftRunIn(page, starterTab, args)
    expect(exit, said).toBe('0')
    return said
  }
  const kidRow = wsGroup(page, kind.ws).locator(
    `.ws-tab[data-tab-id="${starterTab}"] + .ws-subtabs > .ws-tab`
  )
  const kidRuns = async (launches: number): Promise<string> => {
    await expect.poll(() => kind.launches(env).length, A_START_ENDS_ITS_FIRST_TURN).toBe(launches)
    await expect(kidRow).toHaveClass(/\bst-waiting\b/, A_START_ENDS_ITS_FIRST_TURN)
    await expect(kidRow.locator('.ws-tab-sub', { hasText: ENDED_ROW_NOTE })).toHaveCount(0)
    return (await kidRow.getAttribute('data-tab-id'))!
  }

  await run('session new -- hello')
  const kidTab = await kidRuns(2)
  if (kind.remote) await itsFirstMessageIsInThere(env, kind.backend, 'hello')
  const kid = await sessionIn(page, kidTab)
  return {
    page,
    starterTab,
    kidRow,
    kidTab,
    kidId: kid.nativeSessionId ?? kid.sessionId,
    run,
    kidInList: async () => {
      const said = await run('session list')
      return { lines: said.split(squeezed(ONLY_ON_THE_KIDS_LINE)).length - 1, said }
    },
    toldOfAnEnd: () =>
      promptsKoloftGaveIt(env, kind, starterId).filter((m) => m.includes('ended unexpectedly')),
    kidRuns
  }
}

function shellOnThisMacOf(tabId: string): number {
  const itsSsh = execFileSync('ps', ['-axww', '-o', 'ppid=,command='], { encoding: 'utf8' })
    .split('\n')
    .filter((line) => line.includes('fake-ssh.js -tt ') && line.includes(`tabs/${tabId}.sh`))
  expect(itsSsh).toHaveLength(1)
  const shell = Number(itsSsh[0].trim().split(/\s+/)[0])
  expect(shell).toBeGreaterThan(1)
  return shell
}

test.afterEach(({ env }) => killFakeRemote(env))

for (const kind of EVERY_KIND_OF_TAB)
  test(`${kind.name}: when the agent of a session that koloft session new started is ended by another program, its row says that something outside Koloft ended it and so does one message that stays until its Show opens the tab, under a bar that offers to start it again; koloft session list says it ended unexpectedly and how to resume it, and its starter is told once for each end; the command in that message resumes it, listed once as running; koloft session close then takes the ended one off the list, its row and its tab`, async ({
    env
  }) => {
    test.setTimeout(WALK_MS)
    seedSettings(env, { hintsOff: true })
    kind.install(env)
    if (kind.remote) installFakeRemote(env)
    const app = await launchApp(env)
    try {
      const { page, starterTab, kidRow, kidTab, kidId, run, kidInList, toldOfAnEnd, kidRuns } =
        await starterWithAKid(app, env, kind)
      const kidIsKilled = async (
        tab: string,
        nthEnd: number,
        signal: NodeJS.Signals
      ): Promise<void> => {
        killSession(kind.launches(env).at(-1)!.pid, env, signal)
        await expect(kidRow.locator('.ws-tab-sub')).toHaveText(
          ENDED_ROW_NOTE,
          AN_END_IS_SEEN_AND_TOLD
        )
        await expect(kidRow.locator('.ws-tab-act')).toHaveText(ENDED_FROM_OUTSIDE)
        await expect(kidRow).toHaveAttribute('data-tab-id', tab)
        expect(await termIds(page)).toContain(tab)
        await expect.poll(() => toldOfAnEnd().length, AN_END_IS_SEEN_AND_TOLD).toBe(nthEnd)
        await expect(rowOfTab(page, starterTab)).toHaveClass(
          /\bst-waiting\b/,
          A_START_ENDS_ITS_FIRST_TURN
        )
      }

      await page.waitForTimeout(NO_KEY_PRESSED_LATELY_MS)
      await kidIsKilled(kidTab, 1, 'SIGTERM')
      await expect(kidRow.locator('.ws-tab-unread.just-done')).toHaveAttribute(
        'title',
        attentionReason({ kind: 'exited' }),
        AN_END_IS_SEEN_AND_TOLD
      )
      const title = await kidRow.locator('.ws-tab-title').innerText()
      await expect(endedNotice(page)).toContainText(
        `“${title}” was ended by something outside Koloft`
      )
      await endedNotice(page).getByRole('button', { name: 'Show' }).click()
      await expect(kidRow).toHaveClass(/\bactive\b/)
      await expect(endedNotice(page)).toHaveCount(0)
      await expect(endedBar(page)).toContainText('Something outside Koloft ended this session')
      await expect(endedBar(page).getByRole('button', { name: 'Start again' })).toBeVisible()
      const ended = await kidInList()
      expect(ended.lines, ended.said).toBe(1)
      expect(ended.said).toContain(
        squeezed(`ended unexpectedly (resume it: koloft session resume ${kidId})`)
      )

      const [message] = toldOfAnEnd()
      const [, resume] = /koloft (session resume \S+ -- )/.exec(message)!
      expect(resume).toContain(kidId)
      await run(`${resume}carry on`)
      const secondTab = await kidRuns(3)
      const running = await kidInList()
      expect(running.lines, running.said).toBe(1)
      expect(running.said).not.toContain('endedunexpectedly')
      expect(toldOfAnEnd()).toHaveLength(1)

      await kidIsKilled(secondTab, 2, 'SIGKILL')
      await run(`session close ${kidId}`)
      await expect(kidRow).toHaveCount(0, AN_END_IS_SEEN_AND_TOLD)
      await expect.poll(() => termIds(page)).toEqual([starterTab])
      const closed = await kidInList()
      expect(closed.lines, closed.said).toBe(0)
      expect(closed.said).not.toContain(kidId)
      expect(toldOfAnEnd()).toHaveLength(2)
    } finally {
      await quitAndClose(app)
    }
  })

for (const kind of EVERY_KIND_OF_TAB.filter((k) => k.backend === 'claude'))
  test(`${kind.name}: when a session that koloft session new started is ended by another program before its first message was saved, the session it had started stays under its ended row; Start again keeps it under the new one, in the same place, and once the ended tab is closed it moves under the session above`, async ({
    env
  }) => {
    test.setTimeout(WALK_MS)
    seedSettings(env, { hintsOff: true })
    if (kind.remote) installFakeRemote(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      if (kind.remote) await addRemoteWorkspace(page, env)
      await kind.start(page, env)
      const top = (await wsRows(page, kind.ws).first().getAttribute('data-tab-id'))!
      const under = (...tabs: string[]): Locator =>
        wsGroup(page, kind.ws).locator(
          tabs.map((tab) => `.ws-tab[data-tab-id="${tab}"]`).join(' + .ws-subtabs > ')
        )
      const begunIn = async (launches: number, known: string[]): Promise<string> => {
        await expect
          .poll(() => kind.launches(env).length, A_START_ENDS_ITS_FIRST_TURN)
          .toBe(launches)
        const isNew = (s: SessionInfo): boolean =>
          s.alive && !!s.sessionId && !known.includes(s.tabId)
        const sessions = (): Promise<SessionInfo[]> =>
          page.evaluate(() => window.api.sessions.list())
        await expect
          .poll(async () => (await sessions()).filter(isNew).length, A_START_ENDS_ITS_FIRST_TURN)
          .toBe(1)
        return (await sessions()).find(isNew)!.tabId
      }
      const diesAndLeavesKoloftsList = async (tab: string, nthLaunch: number): Promise<void> => {
        const { sessionId } = await sessionIn(page, tab)
        killSession(kind.launches(env)[nthLaunch - 1].pid, env)
        await expect(rowOfTab(page, tab).locator('.ws-tab-sub')).toHaveText(
          ENDED_ROW_NOTE,
          AN_END_IS_SEEN_AND_TOLD
        )
        await expect
          .poll(
            async () =>
              (await page.evaluate(() => window.api.workspace.rows())).flatMap((w) =>
                w.rows.map((r) => r.id)
              ),
            AN_END_IS_SEEN_AND_TOLD
          )
          .not.toContain(sessionId)
      }

      fs.writeFileSync(path.join(kind.remote ? machineHome(env) : env.home, 'fake-claude-lazy'), '')
      const started = await koloftRunIn(page, top, 'session new --name between -- hello')
      expect(started.exit, started.said).toBe('0')
      const between = await begunIn(2, [top])
      await switchToRow(page, rowOfTab(page, between))
      await openSessionTerminal(app, page)
      await runIn(page, panelTerm(page), 'koloft session new --name below -- hello')
      const below = await begunIn(3, [top, between])
      await expect(under(top, between, below)).toHaveCount(1)

      await diesAndLeavesKoloftsList(between, 2)
      await expect(under(top, between, below)).toHaveCount(1)

      await endedBar(page).getByRole('button', { name: 'Start again' }).click()
      const again = await begunIn(4, [top, between, below])
      await expect(under(top, again, below)).toHaveCount(1)
      await expect(wsRows(page, kind.ws)).toHaveCount(3)

      await diesAndLeavesKoloftsList(again, 4)
      await expect(under(top, again, below)).toHaveCount(1)
      await closeKeptTab(page, rowOfTab(page, again))
      await expect(under(top, below)).toHaveCount(1)
      await expect(wsRows(page, kind.ws)).toHaveCount(2)
    } finally {
      await quitAndClose(app)
    }
  })

test('remote Claude Code: when only the terminal on this Mac of a session that koloft session new started is killed and its agent works on there, koloft session list, once Koloft has looked at the machine, does not say it ended unexpectedly, and its starter is told nothing', async ({
  env
}) => {
  test.setTimeout(WALK_MS)
  const kind = EVERY_KIND_OF_TAB.find((k) => k.remote && k.backend === 'claude')!
  seedSettings(env, { hintsOff: true })
  installFakeRemote(env)
  const app = await launchApp(env)
  try {
    const { kidRow, kidTab, kidInList, toldOfAnEnd } = await starterWithAKid(app, env, kind)
    const agentThere = kind.launches(env)[1].pid

    process.kill(shellOnThisMacOf(kidTab), 'SIGKILL')
    await expect(kidRow.locator('.ws-tab-sub')).toHaveText(ENDED_ROW_NOTE, AN_END_IS_SEEN_AND_TOLD)
    let listed = await kidInList()
    await expect
      .poll(async () => {
        listed = await kidInList()
        return listed.said
      }, KOLOFT_HAS_LOOKED_AT_THE_MACHINE)
      .not.toContain('endedunexpectedly')
    expect(listed.lines, listed.said).toBe(1)
    expect(toldOfAnEnd()).toEqual([])
    expect(processAlive(agentThere)).toBe(true)
  } finally {
    await quitAndClose(app)
  }
})

test('when three sessions, two Claude Code and one Antigravity, are ended by another program at the same moment, one message and one macOS notification count them, each row says why, and the session still at work is untouched; with the Workbench at full width over one of them, Show brings the ended session back on screen, its bar uncovered; Show and then the notification each open one not yet looked at, the message goes once all three were, and Start again above the screen resumes that same session; one that ends later and is looked at before its macOS notification went out gets none', async ({
  env
}) => {
  test.setTimeout(WALK_MS)
  seedSettings(env, { hintsOff: true })
  const agy = EVERY_KIND_OF_TAB.find((k) => k.name === 'local Antigravity')!
  agy.install(env)
  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    await agy.start(page, env)
    const claudes = wsRows(page, 'ws-b')
    for (const nth of [1, 2, 3]) {
      await startSessionIn(page, 'ws-b')
      await expect(claudes).toHaveCount(nth)
      await expect(claudes.and(page.locator('.st-waiting'))).toHaveCount(
        nth,
        A_START_ENDS_ITS_FIRST_TURN
      )
    }
    await expect.poll(async () => (await pendingAttention(page)).length).toBe(4)
    await page.waitForTimeout(NO_KEY_PRESSED_LATELY_MS)
    const noticesBefore = (await osOutlets(app)).notifications.length
    const claudeCalls = readCalls(env)
    const [atWork, alsoEnded, onScreen] = claudeCalls
    const active = async (): Promise<string> =>
      (await page.locator('.ws .ws-tab.active').getAttribute('data-tab-id')) ?? ''
    const onScreenTab = await active()
    expect((await sessionIn(page, onScreenTab)).sessionId).toBe(onScreen.sessionId)
    const workingTab = (await page.evaluate(() => window.api.sessions.list())).find(
      (s) => s.sessionId === atWork.sessionId
    )!.tabId!
    await page.locator('.wb-bar [aria-label^="Full width"]').click()

    const ended = page.locator('.ws .ws-tab.failed')
    killSession(onScreen.pid, env, 'SIGTERM')
    await expect(ended).toHaveCount(1, AN_END_IS_SEEN_AND_TOLD)
    for (const { pid } of [alsoEnded, ...agy.launches(env)]) killSession(pid, env, 'SIGTERM')

    await expect(ended).toHaveCount(3, AN_END_IS_SEEN_AND_TOLD)
    await expect(ended.locator('.ws-tab-act')).toHaveText(Array(3).fill(ENDED_FROM_OUTSIDE))
    await expect(page.locator('.toast')).toHaveCount(1)
    await expect(endedNotice(page)).toContainText(
      '3 sessions were ended by something outside Koloft'
    )
    await expect
      .poll(async () => (await osOutlets(app)).notifications.slice(noticesBefore), {
        timeout: 15_000
      })
      .toEqual([{ title: '3 sessions ended', body: 'Something outside Koloft ended them' }])
    await expect(rowOfTab(page, workingTab)).toHaveClass(/\bst-waiting\b/)

    const endedTabs = await ended.evaluateAll((rows) =>
      rows.map((r) => r.getAttribute('data-tab-id')!)
    )
    const seen = [onScreenTab]
    const opensOneNotSeenYet = async (): Promise<void> => {
      const left = endedTabs.filter((id) => !seen.includes(id))
      await expect.poll(async () => left.includes(await active())).toBe(true)
      seen.push(await active())
    }
    const show = endedNotice(page).getByRole('button', { name: 'Show' })
    await expect(endedBar(page)).toBeHidden()
    await ownerWatchesTheWindow(app, env)
    await show.click()
    await expect(endedBar(page)).toBeVisible()
    expect(await active()).toBe(onScreenTab)
    const bar = (await endedBar(page).boundingBox())!
    expect((await endedNotice(page).boundingBox())!.y).toBeGreaterThanOrEqual(bar.y + bar.height)
    await show.click()
    await opensOneNotSeenYet()
    await expect(endedNotice(page)).toBeVisible()
    expect(await clickOsNotification(app, '3 sessions ended')).toBe(true)
    await opensOneNotSeenYet()
    await expect(endedNotice(page)).toHaveCount(0)

    const aClaudeRow = claudes.and(ended).first()
    await switchToRow(page, aClaudeRow)
    await endedBar(page).getByRole('button', { name: 'Start again' }).click()
    await expect.poll(() => readCalls(env).length, AN_END_IS_SEEN_AND_TOLD).toBe(4)
    expect(claudeCalls.map((c) => c.sessionId)).toContain(resumedId(readCalls(env)[3]))
    await expect(ended).toHaveCount(2)
    await expect(endedBar(page)).toHaveCount(0)

    await ownerLooksAway(app)
    const toldBefore = (await osOutlets(app)).notifications.length
    killSession(atWork.pid, env, 'SIGTERM')
    await expect(rowOfTab(page, workingTab)).toHaveClass(/\bfailed\b/, AN_END_IS_SEEN_AND_TOLD)
    await switchToRow(page, rowOfTab(page, workingTab))
    await ownerWatchesTheWindow(app, env)
    await expect
      .poll(async () => (await pendingAttention(page)).find((m) => m.tabId === workingTab))
      .toMatchObject({ kind: 'exited', seen: true })
    await ownerLooksAway(app)
    await page.waitForTimeout(2 * SESSIONS_ENDED_WITHIN_ARE_TOLD_TOGETHER_MS)
    const toldSince = (await osOutlets(app)).notifications.slice(toldBefore)
    expect(toldSince.map((n) => n.body)).not.toContain('ended by something outside Koloft · ws-b')
  } finally {
    await quitAndClose(app)
  }
})

// AGY§1
test('a remote Antigravity session that Koloft on another Mac takes over while nobody presses a key is not reported as ended by something outside Koloft: its tab here closes, with no message and no mark', async ({
  env
}) => {
  test.setTimeout(WALK_MS)
  seedSettings(env, { hintsOff: true })
  const kind = EVERY_KIND_OF_TAB.find((k) => k.name === 'remote Antigravity')!
  kind.install(env)
  installFakeRemote(env)
  const app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    await addRemoteWorkspace(page, env)
    await kind.start(page, env)
    const tab = (await wsRows(page, kind.ws).first().getAttribute('data-tab-id'))!
    expect(tmuxClientsOnTheMachine(env)).toHaveLength(1)
    await page.waitForTimeout(NO_KEY_PRESSED_LATELY_MS)

    anotherKoloftAttachesToEverySession(env)

    await expect.poll(() => termIds(page), AN_END_IS_SEEN_AND_TOLD).not.toContain(tab)
    await expect(wsGroup(page, kind.ws).getByText(ENDED_FROM_OUTSIDE)).toHaveCount(0)
    await expect(endedNotice(page)).toHaveCount(0)
    expect((await pendingAttention(page)).map((a) => a.kind)).not.toContain('exited')
  } finally {
    await quitAndClose(app)
  }
})
