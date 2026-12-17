import { spawnSync } from 'child_process'
import type { ElectronApplication, Page } from '@playwright/test'
import { test, expect, launchApp, pendingAttention, quitAndClose } from './helpers/app'
import { agySessionCalls, installAgentFor, seedSettings, type E2EEnv } from './helpers/env'
import {
  type AgentName,
  type ClaudeCall,
  agyConversationOnceFirstTurnEnded,
  centerTerm,
  newSessionInWith,
  openSessionTerminal,
  panelShellPid,
  panelTerm,
  processAlive,
  readCalls,
  resumedId,
  runIn,
  startSessionIn,
  switchToRow,
  terminalText,
  termIds,
  waitBooted,
  waitForCalls,
  wsRows
} from './helpers/p1'
import {
  addRemoteWorkspace,
  agyReady,
  killLines,
  launchWithRemote,
  liveTmuxSessions,
  machineAgyCalls,
  machineCodexLog,
  machineHome,
  OTHER_AGENTS_ON_THE_MACHINE,
  REMOTE_WS_NAME,
  sshCommands,
  tmuxName
} from './helpers/remote'
import {
  codexAnswers,
  codexCalls,
  fakeCodexLog,
  startCodex,
  type CodexWireLine
} from './helpers/codex'
import { showCategory } from './helpers/workbench'

const ROOM_FOR_A_WRONG_FORCE_CLOSE_MODAL_MS = 1500
const WAITING_TO_IDLE_MS = 1000
const IDLE_TO_SLEEP_MS = 3000
const ROOM_FOR_A_WRONG_RESTART_MS = 2000
const ON_THE_MACHINE_WITHIN_MS = 60_000

async function screenModesOnceSettled(page: Page, tabId: string): Promise<Record<string, unknown>> {
  let last = JSON.stringify(await screenModes(page, tabId))
  await expect
    .poll(
      async () => {
        const now = JSON.stringify(await screenModes(page, tabId))
        const same = now === last
        last = now
        return same
      },
      { intervals: [500] }
    )
    .toBe(true)
  return JSON.parse(last)
}

function screenModes(page: Page, tabId: string): Promise<Record<string, unknown>> {
  return page.evaluate((id) => {
    const term = (
      window as unknown as {
        __koloftTerms: Record<
          string,
          { modes: Record<string, unknown>; buffer: { active: { type: string } } }
        >
      }
    ).__koloftTerms[id]
    const m = term.modes
    return {
      buffer: term.buffer.active.type,
      bracketedPasteMode: m.bracketedPasteMode,
      sendFocusMode: m.sendFocusMode,
      mouseTrackingMode: m.mouseTrackingMode,
      applicationCursorKeysMode: m.applicationCursorKeysMode,
      applicationKeypadMode: m.applicationKeypadMode
    }
  }, tabId)
}

// PLATFORM§18
function inRenderer<T>(app: ElectronApplication, expr: string): Promise<T> {
  return app.evaluate(
    ({ BrowserWindow }, js) =>
      BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(js) as Promise<T>,
    expr
  )
}

test.describe("a renderer reload re-adopts main's live ptys instead of orphaning them, proven on process boundaries rather than DOM", () => {
  test('T-REL-01: a reload re-adopts the session — same pty, one claude, repaint, the terminal modes it set, typing works', async ({
    page,
    env
  }) => {
    test.setTimeout(180_000)
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    const [launch] = await waitForCalls(env, 1)
    const idsBefore = await termIds(page)
    expect(idsBefore).toHaveLength(1)
    const row = wsRows(page, 'ws-a').first()
    const modesBefore = await screenModes(page, idsBefore[0])
    expect(modesBefore).toMatchObject({ bracketedPasteMode: true })

    await page.reload()
    await waitBooted(page)
    await expect.poll(() => termIds(page), { timeout: 30_000 }).toEqual(idsBefore)
    await expect(centerTerm(page)).toContainText('[fake-claude] winch', { timeout: 30_000 })
    expect(await screenModes(page, idsBefore[0])).toEqual(modesBefore)

    await expect(row).not.toHaveClass(/\bcold\b/)
    await row.click()
    await page.waitForTimeout(ROOM_FOR_A_WRONG_FORCE_CLOSE_MODAL_MS)
    await expect(page.locator('.modal')).toHaveCount(0)

    await runIn(page, centerTerm(page), 'after-reload-marker')
    await expect(centerTerm(page)).toContainText('handled: after-reload-marker', {
      timeout: 30_000
    })
    expect(readCalls(env)).toHaveLength(1)
    expect(processAlive(launch.pid)).toBe(true)
  })

  test('T-REL-02: attention markers and the active tab survive the reload — the tab the user was on is reselected, not the last one adopted', async ({
    page,
    env
  }) => {
    test.setTimeout(180_000)
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    await waitForCalls(env, 1)
    await runIn(page, centerTerm(page), 'marker-a')
    await expect(centerTerm(page)).toContainText('handled: marker-a', { timeout: 30_000 })
    await startSessionIn(page, 'ws-b')
    await waitForCalls(env, 2)
    await runIn(page, centerTerm(page), 'marker-b')
    await expect(centerTerm(page)).toContainText('handled: marker-b', { timeout: 30_000 })
    await expect.poll(() => pendingAttention(page), { timeout: 15_000 }).toHaveLength(2)
    const rowA = wsRows(page, 'ws-a').first()
    await rowA.click()
    await expect(rowA).toHaveClass(/\bactive\b/)
    const ids = await termIds(page)
    expect(ids).toHaveLength(2)

    await page.reload()
    await waitBooted(page)
    await expect.poll(() => termIds(page), { timeout: 30_000 }).toEqual(ids)
    await expect(rowA).toHaveClass(/\bactive\b/, { timeout: 30_000 })
    await expect(wsRows(page, 'ws-b').first()).not.toHaveClass(/\bactive\b/)
    await expect.poll(() => pendingAttention(page), { timeout: 15_000 }).toHaveLength(2)
  })

  test('T-REL-03: a crashed renderer auto-recovers and re-adopts (the production path), its Workbench shell with the text it showed too', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(180_000)
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    const [launch] = await waitForCalls(env, 1)
    await openSessionTerminal(app, page)
    const shellPid = await panelShellPid(page, 'REL03')
    const idsBefore = await termIds(page)
    expect(idsBefore).toHaveLength(2)

    const crashed = page.waitForEvent('crash')
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.webContents.forcefullyCrashRenderer()
    })
    await crashed
    // PLATFORM§18
    await page.waitForEvent('domcontentloaded', { timeout: 30_000 })
    await expect
      .poll(
        () =>
          inRenderer<boolean>(
            app,
            '!!(window.__koloftShortcutsReady && window.__koloftRowsReady)'
          ).catch(() => false),
        { timeout: 30_000 }
      )
      .toBe(true)
    await expect
      .poll(() => inRenderer<string[]>(app, 'Object.keys(window.__koloftTerms ?? {})'), {
        timeout: 30_000
      })
      .toEqual(idsBefore)
    await inRenderer<void>(
      app,
      `window.api.terminal.write(${JSON.stringify(idsBefore[0])}, 'after-crash-marker\\r')`
    )
    const textOf = (id: string) => (): Promise<string> =>
      inRenderer<string>(
        app,
        `(() => { const t = (window.__koloftTerms ?? {})[${JSON.stringify(id)}];
         if (!t) return '';
         const b = t.buffer.active; const out = [];
         for (let i = 0; i < b.length; i++) out.push(b.getLine(i)?.translateToString(true) ?? '');
         return out.join('\\n') })()`
      )
    await expect
      .poll(textOf(idsBefore[0]), { timeout: 30_000 })
      .toContain('handled: after-crash-marker')
    expect(readCalls(env)).toHaveLength(1)
    expect(processAlive(launch.pid)).toBe(true)
    expect(processAlive(shellPid)).toBe(true)
    await expect.poll(textOf(idsBefore[1]), { timeout: 30_000 }).toContain(`REL03_${shellPid}`)
  })

  test('T-REL-05: a renderer that crashed past its reload limit is closed for real by the red button, and the Dock opens a new window that brings back the tab the user was on, though that path runs the renderer teardown twice', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(180_000)
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    await waitForCalls(env, 1)
    await startSessionIn(page, 'ws-b')
    await waitForCalls(env, 2)
    const rowA = wsRows(page, 'ws-a').first()
    await rowA.click()
    await expect(rowA).toHaveClass(/\bactive\b/)
    const ids = await termIds(page)
    expect(ids).toHaveLength(2)
    const crash = (): Promise<void> =>
      app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.webContents.forcefullyCrashRenderer()
      })
    await app.evaluate(({ BrowserWindow }) => {
      const seen = { crashes: 0, reloads: 0 }
      ;(globalThis as { rendererSeen?: typeof seen }).rendererSeen = seen
      const contents = BrowserWindow.getAllWindows()[0]!.webContents
      contents.on('did-start-navigation', (details) => {
        if (details.isMainFrame && !details.isSameDocument) seen.reloads += 1
      })
      contents.on('render-process-gone', () => {
        seen.crashes += 1
      })
    })
    const rendererSeen = (): Promise<{ crashes: number; reloads: number } | undefined> =>
      app.evaluate(
        () => (globalThis as { rendererSeen?: { crashes: number; reloads: number } }).rendererSeen
      )
    for (const [round, reloads] of [true, true, false].entries()) {
      await crash()
      await expect.poll(async () => (await rendererSeen())?.crashes).toBe(round + 1)
      if (!reloads) {
        expect((await rendererSeen())?.reloads).toBe(round)
        continue
      }
      await expect
        .poll(
          () =>
            inRenderer<boolean>(
              app,
              '!!(window.__koloftShortcutsReady && window.__koloftRowsReady)'
            ).catch(() => false),
          { timeout: 30_000 }
        )
        .toBe(true)
    }

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close())
    await expect
      .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length))
      .toBe(0)
    const opened = app.waitForEvent('window')
    await app.evaluate(({ app }) => app.emit('activate'))
    const reopened = await opened
    await waitBooted(reopened)
    await expect.poll(() => termIds(reopened), { timeout: 30_000 }).toEqual(ids)
    await expect(wsRows(reopened, 'ws-a').first()).toHaveClass(/\bactive\b/, { timeout: 30_000 })
    await expect(wsRows(reopened, 'ws-b').first()).not.toHaveClass(/\bactive\b/)
    expect(readCalls(env)).toHaveLength(2)
  })

  test('T-REL-06: a reload keeps a sleeping tab asleep — its row stays running, nothing restarts, and clicking it wakes the same session', async ({
    env
  }) => {
    test.setTimeout(180_000)
    env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
    env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_SLEEP_MS)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')
      await startSessionIn(page, 'ws-b')
      const [a] = await waitForCalls(env, 2)
      const rowA = wsRows(page, 'ws-a').first()
      await expect.poll(() => pendingAttention(page), { timeout: 25_000 }).toHaveLength(2)
      await rowA.click()
      await wsRows(page, 'ws-b').first().click()
      await expect.poll(() => processAlive(a.pid), { timeout: 40_000 }).toBe(false)
      const asleepTab = await rowA.getAttribute('data-tab-id')

      await page.reload()
      await waitBooted(page)
      await expect.poll(() => termIds(page), { timeout: 30_000 }).toContain(asleepTab)
      await expect(rowA).toHaveClass(/\bst-idle\b/)
      await page.waitForTimeout(ROOM_FOR_A_WRONG_RESTART_MS)
      expect(readCalls(env)).toHaveLength(2)

      await rowA.click()
      const calls = await waitForCalls(env, 3)
      expect(resumedId(calls[2])).toBe(a.sessionId)
      await expect(rowA).toHaveClass(/\bst-(working|waiting|idle)\b/, { timeout: 30_000 })
    } finally {
      await quitAndClose(app)
    }
  })
})

interface RunningTab {
  tabId: string
  launches: () => number
  holders: () => number[]
  answers: () => string | Promise<string>
  asleep: () => boolean
  lastLaunchResumesIt: () => boolean
}

interface TabKind {
  agent: AgentName
  remote: boolean
  replyPrefix: string
  modesItSets: Record<string, boolean>
  start: (page: Page, env: E2EEnv, ws: string) => Promise<RunningTab>
}

const SET_BY_THE_AGENT = { bracketedPasteMode: true }
const SET_BY_CODEX = { bracketedPasteMode: true, sendFocusMode: true }
const SET_BY_THE_AGENT_AND_ITS_TMUX_CLIENT = {
  ...SET_BY_THE_AGENT,
  applicationCursorKeysMode: true,
  applicationKeypadMode: true
}

const kindName = (kind: TabKind): string => `${kind.remote ? 'remote' : 'local'} ${kind.agent}`

async function tabOf(page: Page, ws: string): Promise<string> {
  const tabId = await wsRows(page, ws).first().getAttribute('data-tab-id')
  expect(tabId).toBeTruthy()
  return tabId!
}

// PLATFORM§3
function stillThisTestsProcess(env: E2EEnv, pid: number): boolean {
  const res = spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' })
  return processAlive(pid) && res.stdout.includes(env.home)
}

interface CodexServerCall {
  pid: number
  argv: string[]
}

const codexServersOnTheMachine = (env: E2EEnv): CodexServerCall[] =>
  machineCodexLog<CodexServerCall>(env, 'fake-codex-server-calls.jsonl').filter((c) =>
    c.argv.includes('--listen')
  )

const remoteClaudeCalls = (env: E2EEnv): ClaudeCall[] =>
  readCalls(env).filter((c) => c.cwd.startsWith(machineHome(env)))

const tmuxTabGone = (env: E2EEnv, id: string): boolean =>
  !liveTmuxSessions(env).includes(tmuxName(id)) && killLines(env, id).length > 0

const sshLinksToTab = (env: E2EEnv, tabId: string): number =>
  sshCommands(env).filter((c) => new RegExp(`tabs/${tabId}\\.sh"?\\s+(attach|start)`).test(c))
    .length

const onScreen = (page: Page, tabId: string) => (): Promise<string> => terminalText(page, tabId)

const TAB_KINDS: TabKind[] = [
  {
    agent: 'Claude',
    remote: true,
    replyPrefix: 'handled: ',
    modesItSets: SET_BY_THE_AGENT_AND_ITS_TMUX_CLIENT,
    start: async (page, env, ws) => {
      await startSessionIn(page, ws, { remote: true })
      await expect.poll(() => remoteClaudeCalls(env).length).toBe(1)
      const [first] = remoteClaudeCalls(env)
      const tabId = await tabOf(page, ws)
      return {
        tabId,
        launches: () => remoteClaudeCalls(env).length,
        holders: () => [first.pid],
        answers: onScreen(page, tabId),
        asleep: () => tmuxTabGone(env, first.sessionId),
        lastLaunchResumesIt: () => resumedId(remoteClaudeCalls(env).at(-1)!) === first.sessionId
      }
    }
  },
  {
    agent: 'Codex',
    remote: false,
    replyPrefix: 'Codex fixture answered: ',
    modesItSets: SET_BY_CODEX,
    start: async (page, env, ws) => {
      const first = await startCodex(page, env)
      return {
        tabId: await tabOf(page, ws),
        launches: () => codexCalls(env).length,
        holders: () => [first.pid],
        answers: () =>
          codexAnswers(fakeCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl')).join('\n'),
        asleep: () => !stillThisTestsProcess(env, first.pid),
        lastLaunchResumesIt: () => {
          const last = codexCalls(env).at(-1)!
          return last.method === 'thread/resume' && last.sessionId === first.sessionId
        }
      }
    }
  },
  {
    agent: 'Codex',
    remote: true,
    replyPrefix: 'Codex fixture answered: ',
    modesItSets: SET_BY_CODEX,
    start: async (page, env, ws) => {
      await newSessionInWith(page, ws, 'Codex')
      await expect
        .poll(() => codexServersOnTheMachine(env).length, { timeout: ON_THE_MACHINE_WITHIN_MS })
        .toBe(1)
      await expect(wsRows(page, ws).filter({ hasText: 'Codex fixture session' })).toHaveClass(
        /st-waiting/,
        { timeout: ON_THE_MACHINE_WITHIN_MS }
      )
      const server = codexServersOnTheMachine(env)[0]
      const [tui] = codexCalls(env)
      return {
        tabId: await tabOf(page, ws),
        launches: () => codexCalls(env).length + codexServersOnTheMachine(env).length,
        holders: () => [tui.pid, server.pid],
        answers: () =>
          codexAnswers(machineCodexLog<CodexWireLine>(env, 'fake-codex-wire.jsonl')).join('\n'),
        asleep: () => !stillThisTestsProcess(env, server.pid),
        lastLaunchResumesIt: () => {
          const last = codexCalls(env).at(-1)!
          return last.method === 'thread/resume' && last.sessionId === tui.sessionId
        }
      }
    }
  },
  {
    agent: 'Antigravity',
    remote: false,
    replyPrefix: 'Answer to: ',
    modesItSets: SET_BY_THE_AGENT,
    start: async (page, env, ws) => {
      await newSessionInWith(page, ws, 'Antigravity')
      await expect.poll(() => agySessionCalls(env).length).toBe(1)
      const [first] = agySessionCalls(env)
      await agyReady(page)
      await runIn(page, centerTerm(page), 'first words')
      const { tabId, id } = await agyConversationOnceFirstTurnEnded(page)
      return {
        tabId,
        launches: () => agySessionCalls(env).length,
        holders: () => [first.pid],
        answers: onScreen(page, tabId),
        asleep: () => !stillThisTestsProcess(env, first.pid),
        lastLaunchResumesIt: () =>
          agySessionCalls(env).at(-1)!.argv.includes(`--conversation=${id}`)
      }
    }
  },
  {
    agent: 'Antigravity',
    remote: true,
    replyPrefix: 'Answer to: ',
    modesItSets: SET_BY_THE_AGENT_AND_ITS_TMUX_CLIENT,
    start: async (page, env, ws) => {
      await newSessionInWith(page, ws, 'Antigravity')
      const { tabId, id } = (await OTHER_AGENTS_ON_THE_MACHINE.find(
        (a) => a.label === 'Antigravity'
      )!.bound!(page)) as { tabId: string; id: string }
      const [first] = machineAgyCalls(env)
      return {
        tabId,
        launches: () => machineAgyCalls(env).length,
        holders: () => [first.pid],
        answers: onScreen(page, tabId),
        asleep: () => tmuxTabGone(env, id),
        lastLaunchResumesIt: () =>
          machineAgyCalls(env).at(-1)!.argv.includes(`--conversation=${id}`)
      }
    }
  }
]

const THE_MOMENT_IT_FALLS_ASLEEP_MS = 20

async function launchFor(
  kind: TabKind,
  env: E2EEnv
): Promise<{ app: ElectronApplication; page: Page; ws: string }> {
  seedSettings(env, { hintsOff: true })
  if (kind.remote) {
    OTHER_AGENTS_ON_THE_MACHINE.find((a) => a.label === kind.agent)?.install(env)
    const { app, page } = await launchWithRemote(env)
    await addRemoteWorkspace(page, env)
    return { app, page, ws: REMOTE_WS_NAME }
  }
  installAgentFor(env, kind.agent, env.workspaces.a)
  const app = await launchApp(env)
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await waitBooted(page)
  return { app, page, ws: 'ws-a' }
}

async function startAndSleep(
  kind: TabKind,
  env: E2EEnv,
  page: Page,
  ws: string,
  atTheMoment: boolean
): Promise<RunningTab> {
  await startSessionIn(page, 'ws-b', kind.agent === 'Claude' ? {} : { method: 'Claude' })
  const parked = wsRows(page, 'ws-b').first()
  await expect(parked).toHaveClass(/\bst-(waiting|idle)\b/, { timeout: 30_000 })
  const tab = await kind.start(page, env, ws)
  await switchToRow(page, wsRows(page, ws).first())
  await runIn(page, centerTerm(page), 'before sleep')
  await expect
    .poll(tab.answers, { timeout: ON_THE_MACHINE_WITHIN_MS })
    .toContain(`${kind.replyPrefix}before sleep`)
  const awake = tab.holders()
  expect(awake.every((pid) => stillThisTestsProcess(env, pid))).toBe(true)
  await parked.click()
  if (atTheMoment) {
    expect(tab.asleep(), 'still awake when the watch for the moment starts').toBe(false)
    await expect
      .poll(tab.asleep, {
        timeout: ON_THE_MACHINE_WITHIN_MS,
        intervals: [THE_MOMENT_IT_FALLS_ASLEEP_MS]
      })
      .toBe(true)
    return tab
  }
  await expect.poll(tab.asleep, { timeout: ON_THE_MACHINE_WITHIN_MS }).toBe(true)
  await expect
    .poll(() => awake.some((pid) => stillThisTestsProcess(env, pid)), { timeout: 30_000 })
    .toBe(false)
  return tab
}

async function reloadKeepsItAsleepAndAClickWakesIt(
  page: Page,
  ws: string,
  tab: RunningTab
): Promise<void> {
  const row = wsRows(page, ws).first()
  const launches = tab.launches()

  await page.reload()
  await waitBooted(page)
  await expect.poll(() => termIds(page), { timeout: 30_000 }).toContain(tab.tabId)
  await expect(row).toHaveClass(/\bst-idle\b/, { timeout: 30_000 })
  await expect(row).not.toHaveClass(/\bcold\b/)
  await page.waitForTimeout(ROOM_FOR_A_WRONG_RESTART_MS)
  expect(tab.launches()).toBe(launches)
  expect(tab.asleep()).toBe(true)

  await row.click()
  await expect.poll(tab.launches, { timeout: ON_THE_MACHINE_WITHIN_MS }).toBeGreaterThan(launches)
  await expect.poll(tab.lastLaunchResumesIt, { timeout: ON_THE_MACHINE_WITHIN_MS }).toBe(true)
  await expect(row).toHaveClass(/\bst-(working|waiting|idle)\b/, { timeout: 30_000 })
}

test.describe('every other kind of session tab is re-adopted by a reload just as a local Claude Code tab is', () => {
  for (const kind of TAB_KINDS) {
    test(`T-REL-07: a reload re-adopts a ${kindName(kind)} tab — same terminal, the same agent process, nothing launched or attached again, the terminal modes it set, and typing reaches the agent`, async ({
      env
    }) => {
      test.setTimeout(240_000)
      const { app, page, ws } = await launchFor(kind, env)
      try {
        const tab = await kind.start(page, env, ws)
        const row = wsRows(page, ws).first()
        const idsBefore = await termIds(page)
        expect(idsBefore).toEqual([tab.tabId])
        const launches = tab.launches()
        const links = sshLinksToTab(env, tab.tabId)
        expect(links).toBe(kind.remote ? 1 : 0)
        const holders = tab.holders()
        expect(holders.every((pid) => stillThisTestsProcess(env, pid))).toBe(true)
        const modesBefore = await screenModesOnceSettled(page, tab.tabId)
        expect(modesBefore).toMatchObject(kind.modesItSets)

        await page.reload()
        await waitBooted(page)
        await expect.poll(() => termIds(page), { timeout: 30_000 }).toEqual(idsBefore)
        await expect(row).not.toHaveClass(/\bcold\b/)
        await switchToRow(page, row)
        await expect.poll(() => screenModes(page, tab.tabId)).toEqual(modesBefore)
        await page.waitForTimeout(ROOM_FOR_A_WRONG_FORCE_CLOSE_MODAL_MS)
        await expect(page.locator('.modal')).toHaveCount(0)

        await runIn(page, centerTerm(page), 'after reload')
        await expect
          .poll(tab.answers, { timeout: ON_THE_MACHINE_WITHIN_MS })
          .toContain(`${kind.replyPrefix}after reload`)
        expect(tab.launches()).toBe(launches)
        expect(sshLinksToTab(env, tab.tabId)).toBe(links)
        expect(tab.holders()).toEqual(holders)
        expect(holders.every((pid) => stillThisTestsProcess(env, pid))).toBe(true)
      } finally {
        await quitAndClose(app)
      }
    })

    test(`T-REL-08: a reload once its old processes have exited keeps a sleeping ${kindName(kind)} tab asleep — its row stays, nothing starts again, and clicking it wakes the same session`, async ({
      env
    }) => {
      test.setTimeout(300_000)
      env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
      env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_SLEEP_MS)
      const { app, page, ws } = await launchFor(kind, env)
      try {
        const tab = await startAndSleep(kind, env, page, ws, false)
        await reloadKeepsItAsleepAndAClickWakesIt(page, ws, tab)
      } finally {
        await quitAndClose(app)
      }
    })

    if (kind.remote)
      test(`T-REL-09: a reload the moment a ${kindName(kind)} tab falls asleep on the machine keeps it asleep — its row stays, nothing starts again, and clicking it wakes the same session`, async ({
        env
      }) => {
        test.setTimeout(300_000)
        env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
        env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_SLEEP_MS)
        const { app, page, ws } = await launchFor(kind, env)
        try {
          const tab = await startAndSleep(kind, env, page, ws, true)
          await reloadKeepsItAsleepAndAClickWakesIt(page, ws, tab)
        } finally {
          await quitAndClose(app)
        }
      })

    test(`T-REL-10: a reload brings back a ${kindName(kind)} tab's Workbench shell — the same shell process, the text it showed, and typing reaches it — and quitting Koloft then ends it`, async ({
      env
    }) => {
      test.setTimeout(300_000)
      const { app, page, ws } = await launchFor(kind, env)
      let pid = 0
      try {
        await kind.start(page, env, ws)
        const row = wsRows(page, ws).first()
        await openSessionTerminal(app, page)
        const shell = page.locator('.wb-panel .wb-term')
        const shellId = (await shell.first().getAttribute('data-pty'))!
        pid = await panelShellPid(page, 'REL10')

        await page.reload()
        await waitBooted(page)
        await switchToRow(page, row)

        await expect(shell).toHaveCount(1, { timeout: 40_000 })
        expect(await shell.getAttribute('data-pty')).toBe(shellId)
        await expect
          .poll(() => terminalText(page, shellId), { timeout: 25_000 })
          .toContain(`REL10_${pid}`)
        await showCategory(page, 'terminal')
        await page.locator('.wb-panel .wb-tab:not(.pinned)').last().click()
        await runIn(page, panelTerm(page), 'echo REL10_AFTER_$$')
        await expect
          .poll(() => terminalText(page, shellId), { timeout: ON_THE_MACHINE_WITHIN_MS })
          .toContain(`REL10_AFTER_${pid}`)
      } finally {
        await quitAndClose(app)
      }
      await expect.poll(() => processAlive(pid), { timeout: 40_000 }).toBe(false)
    })
  }
})
