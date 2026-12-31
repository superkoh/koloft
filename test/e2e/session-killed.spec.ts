import type { Page } from '@playwright/test'
import type { SessionInfo } from '../../src/shared/types'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { seedSettings } from './helpers/env'
import { promptsKoloftGaveIt } from './helpers/handOver'
import { ENDED_ROW_NOTE, killSession, termIds, waitBooted, wsGroup, wsRows } from './helpers/p1'
import { addRemoteWorkspace, installFakeRemote, killFakeRemote } from './helpers/remote'
import { koloftRunIn, rowOfTab } from './helpers/remoteTab'
import { EVERY_KIND_OF_TAB } from './helpers/sessionKinds'

const ONLY_ON_THE_KIDS_LINE = 'started by: you'
const WALK_MS = 300_000
const A_START_ENDS_ITS_FIRST_TURN = { timeout: 90_000 }
const AN_END_IS_SEEN_AND_TOLD = { timeout: 60_000 }

const squeezed = (text: string): string => text.replace(/\s+/g, '')

async function sessionIn(page: Page, tabId: string): Promise<SessionInfo> {
  return (await page.evaluate(() => window.api.sessions.list())).find((s) => s.tabId === tabId)!
}

test.afterEach(({ env }) => killFakeRemote(env))

for (const kind of EVERY_KIND_OF_TAB)
  test(`${kind.name}: when the agent of a session that koloft session new started is killed, its tab stays, koloft session list says it ended unexpectedly and how to resume it, and its starter is told once for each end; the command in that message resumes it, listed once as running; koloft session close then takes the ended one off the list, its row and its tab`, async ({
    env
  }) => {
    test.setTimeout(WALK_MS)
    seedSettings(env, { hintsOff: true })
    kind.install(env)
    if (kind.remote) installFakeRemote(env)
    const app = await launchApp(env)
    try {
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
      const kidInList = async (): Promise<{ lines: number; said: string }> => {
        const said = await run('session list')
        return { lines: said.split(squeezed(ONLY_ON_THE_KIDS_LINE)).length - 1, said }
      }
      const toldOfAnEnd = (): string[] =>
        promptsKoloftGaveIt(env, kind, starterId).filter((m) => m.includes('ended unexpectedly'))
      const kidRow = wsGroup(page, kind.ws).locator(
        `.ws-tab[data-tab-id="${starterTab}"] + .ws-subtabs > .ws-tab`
      )
      const kidRuns = async (launches: number): Promise<string> => {
        await expect
          .poll(() => kind.launches(env).length, A_START_ENDS_ITS_FIRST_TURN)
          .toBe(launches)
        await expect(kidRow).toHaveClass(/\bst-waiting\b/, A_START_ENDS_ITS_FIRST_TURN)
        await expect(kidRow.locator('.ws-tab-sub', { hasText: ENDED_ROW_NOTE })).toHaveCount(0)
        return (await kidRow.getAttribute('data-tab-id'))!
      }
      const kidIsKilled = async (tab: string, nthEnd: number): Promise<void> => {
        killSession(kind.launches(env).at(-1)!.pid, env)
        await expect(kidRow.locator('.ws-tab-sub')).toHaveText(
          ENDED_ROW_NOTE,
          AN_END_IS_SEEN_AND_TOLD
        )
        await expect(kidRow).toHaveAttribute('data-tab-id', tab)
        expect(await termIds(page)).toContain(tab)
        await expect.poll(() => toldOfAnEnd().length, AN_END_IS_SEEN_AND_TOLD).toBe(nthEnd)
        await expect(rowOfTab(page, starterTab)).toHaveClass(
          /\bst-waiting\b/,
          A_START_ENDS_ITS_FIRST_TURN
        )
      }

      await run('session new -- hello')
      const firstTab = await kidRuns(2)
      const kid = await sessionIn(page, firstTab)
      const kidId = kid.nativeSessionId ?? kid.sessionId
      await kidIsKilled(firstTab, 1)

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

      await kidIsKilled(secondTab, 2)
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
