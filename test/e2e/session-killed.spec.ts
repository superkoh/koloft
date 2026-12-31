import { execFileSync } from 'child_process'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import type { SessionInfo } from '../../src/shared/types'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { seedSettings, type E2EEnv } from './helpers/env'
import { promptsKoloftGaveIt } from './helpers/handOver'
import {
  ENDED_ROW_NOTE,
  killSession,
  processAlive,
  termIds,
  waitBooted,
  wsGroup,
  wsRows
} from './helpers/p1'
import { addRemoteWorkspace, installFakeRemote, killFakeRemote } from './helpers/remote'
import { koloftRunIn, rowOfTab } from './helpers/remoteTab'
import { EVERY_KIND_OF_TAB, type SessionKind } from './helpers/sessionKinds'

const ONLY_ON_THE_KIDS_LINE = 'started by: you'
const WALK_MS = 300_000
const A_START_ENDS_ITS_FIRST_TURN = { timeout: 90_000 }
const AN_END_IS_SEEN_AND_TOLD = { timeout: 60_000 }
const KOLOFT_HAS_LOOKED_AT_THE_MACHINE = { timeout: 60_000 }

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
  test(`${kind.name}: when the agent of a session that koloft session new started is killed, its tab stays, koloft session list says it ended unexpectedly and how to resume it, and its starter is told once for each end; the command in that message resumes it, listed once as running; koloft session close then takes the ended one off the list, its row and its tab`, async ({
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

      await kidIsKilled(kidTab, 1)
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
