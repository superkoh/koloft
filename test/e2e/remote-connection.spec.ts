import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import type { Locator, Page } from '@playwright/test'
import {
  test,
  expect,
  expectNoToastAtAnyMomentOfAWindow,
  launchApp,
  ownerWatchesTheWindow,
  pendingAttention,
  quitAndClose,
  triggerRestart
} from './helpers/app'
import { TAB_IDS_KEPT_PER_TAB } from '../../src/main/tabIds'
import {
  aHeartbeatHangsConnecting,
  addRemoteWorkspace,
  breakConnection,
  breakLinkOnCallsNaming,
  linksBrokenSoFar,
  dropTabLinkWhileItsSessionLives,
  healConnection,
  holdCallsNamingAllOf,
  installFakeRemote,
  killFakeRemote,
  launchWithRemote,
  letNewConnectionsThrough,
  liveTmuxSessions,
  machineAgyCalls,
  machineClaudeTranscript,
  machineCodexLog,
  machineHome,
  makeConnectingHang,
  mirrorProjectDir,
  OTHER_AGENTS_ON_THE_MACHINE,
  promptContextsOnTheMachine,
  REMOTE_WS_NAME,
  remoteDir,
  seedRemoteWorkspace,
  sshCommands,
  tabScriptAttaches,
  tmuxClientsOf
} from './helpers/remote'
import {
  type AgentName,
  type ClaudeCall,
  boundSessionId,
  centerTerm,
  closeActiveTab,
  continuedInOf,
  FAKE_SESSION_TITLE,
  goBackFromTheListToTheConversation,
  killSession,
  listeningPortsOf,
  newSessionInWith,
  openSessionTerminal,
  panelTerm,
  processAlive,
  readCalls,
  runIn,
  sessionInRow,
  startSessionIn,
  switchToRow,
  terminalText,
  transcriptFile,
  waitBooted,
  waitForCalls,
  wsGroup,
  wsRows
} from './helpers/p1'
import { seedSettings, type E2EEnv } from './helpers/env'
import { codexCalls } from './helpers/codex'
import { portFreeOnTheMac } from './helpers/fixtureServer'
import { ownerWrites } from './helpers/instructions'
import { NOT_SENT_BY_KOLOFT } from '../../src/plugins/sessions/shared/hookRules'
import { THE_STANDING_INSTRUCTIONS_CHANGED } from '../../src/main/standingInstructions'

const LAYOUT_SAVE_DEBOUNCE_SETTLE_MS = 3000
const SEVERAL_FAILED_2S_HEARTBEATS_MS = 8000
const IDLE_20S_HEARTBEAT_ROUND_TIMEOUT_MS = 60_000
const GIVEN_UP_AFTER_10S_THEN_ONE_IDLE_20S_WAIT_AND_ROOM_MS = 45_000
const TMUX_ATTACH_SETTLE_MS = 2000
const TURN_LONGER_THAN_ONE_MIRROR_PULL = '/busy'
const WAITING_TO_IDLE_MS = 1000
const IDLE_TO_SLEEP_MS = 3000
const ONE_SLEEP_WINDOW_AND_A_STOP_THERE_MS = 5000

test.afterEach(({ env }) => killFakeRemote(env))

function layoutMembers(env: E2EEnv): string[] {
  const file = path.join(env.userData, 'layout.json')
  const layout = JSON.parse(fs.readFileSync(file, 'utf8')) as { members: string[] }
  return layout.members
}

const A_REPLY_OUTLASTING_SEVERAL_MIRROR_PULLS_MS = '15000'

function codexServersAliveThere(env: E2EEnv): string[] {
  const processes = execFileSync('ps', ['-eo', 'command='], { encoding: 'utf8' }).split('\n')
  const tabIds = machineCodexLog<{ argv: string[]; tabId: string | null }>(
    env,
    'fake-codex-server-calls.jsonl'
  )
    .filter((c) => c.argv.includes('--listen') && c.tabId)
    .map((c) => c.tabId!)
  return [...new Set(tabIds)].filter((tabId) =>
    processes.some(
      (line) => line.includes('--listen') && line.includes(machineHome(env)) && line.includes(tabId)
    )
  )
}

const busyTurn = (_env: E2EEnv, page: Page): Promise<void> =>
  runIn(page, centerTerm(page), TURN_LONGER_THAN_ONE_MIRROR_PULL)

const turnWithAReplyDelayedBy =
  (delayFile: string) =>
  async (env: E2EEnv, page: Page): Promise<void> => {
    fs.writeFileSync(
      path.join(machineHome(env), delayFile),
      A_REPLY_OUTLASTING_SEVERAL_MIRROR_PULLS_MS
    )
    await runIn(page, centerTerm(page), 'a longer turn')
  }

async function boundInTheRemoteRow(page: Page): Promise<string> {
  let id: string | undefined
  await expect
    .poll(async () => (id = await sessionInRow(page, wsRows(page, REMOTE_WS_NAME).first())), {
      timeout: 60_000
    })
    .toBeTruthy()
  return id!
}

const ON_THE_MACHINE: Record<
  AgentName,
  {
    longTurn: (env: E2EEnv, page: Page) => Promise<void>
    launches: (env: E2EEnv) => number
    launchesARestartAdds: number
    runningThere: (env: E2EEnv) => string[]
    afterARestart: string
    comesBackWithItsFolderGone: boolean
    isAskedWhichSessionRuns: boolean
    drawnOnlyOnceItTakesKeys: string
  }
> = {
  Claude: {
    longTurn: busyTurn,
    launches: (env) => readCalls(env).length,
    launchesARestartAdds: 0,
    runningThere: liveTmuxSessions,
    afterARestart: 'attached to the same claude there, never a second one',
    comesBackWithItsFolderGone: true,
    isAskedWhichSessionRuns: true,
    drawnOnlyOnceItTakesKeys: '[fake-claude] session'
  },
  Codex: {
    longTurn: busyTurn,
    launches: (env) => codexCalls(env).length,
    launchesARestartAdds: 1,
    runningThere: codexServersAliveThere,
    afterARestart: 'its thread resumed on one new app-server there, as the idle one ended at quit',
    comesBackWithItsFolderGone: false,
    isAskedWhichSessionRuns: false,
    drawnOnlyOnceItTakesKeys: 'Codex fixture ready'
  },
  Antigravity: {
    longTurn: turnWithAReplyDelayedBy('fake-agy-delay'),
    launches: (env) => machineAgyCalls(env).length,
    launchesARestartAdds: 0,
    runningThere: liveTmuxSessions,
    afterARestart: 'attached to the same agy there, never a second one',
    comesBackWithItsFolderGone: false,
    isAskedWhichSessionRuns: false,
    drawnOnlyOnceItTakesKeys: 'Antigravity CLI'
  }
}

const RUNS_A_COMMAND_IN_ITS_SESSION: Partial<Record<AgentName, (command: string) => string>> = {
  Claude: (command) => `/sh ${command}`,
  Codex: (command) => `/sh ${command}`,
  Antigravity: (command) => `!${command}`
}

const AGENT_PID_IN_A_TMUX_ON_THE_MACHINE: Partial<Record<AgentName, (env: E2EEnv) => number>> = {
  Claude: (env) => readCalls(env)[0].pid,
  Antigravity: (env) => machineAgyCalls(env)[0].pid
}

const EVERY_AGENT_ON_THE_MACHINE: {
  label: AgentName
  install?: (env: E2EEnv) => void
  bound?: (page: Page) => Promise<unknown>
}[] = [{ label: 'Claude' }, ...OTHER_AGENTS_ON_THE_MACHINE]

async function startOnTheMachine(
  page: Page,
  agent: (typeof EVERY_AGENT_ON_THE_MACHINE)[number]
): Promise<string> {
  if (agent.label === 'Claude') {
    await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
  } else {
    await newSessionInWith(page, REMOTE_WS_NAME, agent.label)
    await agent.bound?.(page)
  }
  await expect(wsRows(page, REMOTE_WS_NAME).first()).toHaveClass(/\bst-waiting\b/, {
    timeout: 60_000
  })
  return boundInTheRemoteRow(page)
}

const A_ROW_WHOSE_SESSION_RUNS_THERE_WITH_NO_TAB_HERE = /\b(cold|st-idle)\b/
const EVERY_CALL_FROM_THEN_ON = Number.MAX_SAFE_INTEGER
const RECONNECTS_THE_TERMINAL_OF_A_TAB = ['.koloft/tabs/', '.sh" attach']
const WHICH_SESSION_RUNS_UNDER_A_TAB = '#{session_name} #{pane_start_command}'

async function untilItCameBackOnTheMachine(
  env: E2EEnv,
  agent: AgentName,
  launchesBeforeQuit: number,
  attachesBeforeQuit = 0
): Promise<void> {
  const there = ON_THE_MACHINE[agent]
  if (there.launchesARestartAdds)
    await expect
      .poll(() => there.launches(env), { timeout: 60_000 })
      .toBe(launchesBeforeQuit + there.launchesARestartAdds)
  else
    await expect
      .poll(() => tabScriptAttaches(env), { timeout: 60_000 })
      .toBeGreaterThan(attachesBeforeQuit)
}

// PLATFORM§33
async function itsScreenTakesKeys(page: Page, agent: AgentName): Promise<void> {
  const [tabId] = await remoteTabIds(page)
  await expect
    .poll(() => terminalText(page, tabId), { timeout: 60_000 })
    .toContain(ON_THE_MACHINE[agent].drawnOnlyOnceItTakesKeys)
}

const remoteTabIds = (page: Page): Promise<string[]> =>
  wsRows(page, REMOTE_WS_NAME).evaluateAll((rows) =>
    rows.map((r) => r.getAttribute('data-tab-id') ?? '')
  )

const tabRow = (page: Page, tabId: string): Locator =>
  page.locator(`.ws .ws-tab[data-tab-id="${tabId}"]`)

async function startOneMoreOnTheMachine(
  page: Page,
  agent: (typeof EVERY_AGENT_ON_THE_MACHINE)[number]
): Promise<string> {
  const before = await remoteTabIds(page)
  if (agent.label === 'Claude') await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
  else await newSessionInWith(page, REMOTE_WS_NAME, agent.label)
  await expect(wsRows(page, REMOTE_WS_NAME)).toHaveCount(before.length + 1, { timeout: 60_000 })
  const tabId = (await remoteTabIds(page)).find((id) => !before.includes(id))!
  if (agent.label === 'Antigravity') {
    await expect
      .poll(() => terminalText(page, tabId), { timeout: 90_000 })
      .toContain('Antigravity CLI')
    await switchToRow(page, tabRow(page, tabId))
    await runIn(page, centerTerm(page), 'first words')
  }
  await expect.poll(() => boundSessionId(page, tabId), { timeout: 60_000 }).toBeTruthy()
  await expect(tabRow(page, tabId)).toHaveClass(/\bst-(waiting|idle)\b/, { timeout: 60_000 })
  return tabId
}

test.describe('losing and regaining the machine: Koloft never invents an ending for a remote session', () => {
  test('E-RW-07: heartbeats failing does not cool a remote row or close its tab', async ({
    env
  }) => {
    test.setTimeout(240_000)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      const [first] = await waitForCalls(env, 1)
      const row = wsRows(page, REMOTE_WS_NAME).first()

      breakConnection(env)
      await page.waitForTimeout(SEVERAL_FAILED_2S_HEARTBEATS_MS)

      await expect(row).not.toHaveClass(/\bcold\b/)
      await expect(centerTerm(page)).toBeVisible()
      expect(processAlive(first.pid)).toBe(true)

      healConnection(env)
      await page.waitForTimeout(6000)
      await expect(row).not.toHaveClass(/\bcold\b/)
      expect(liveTmuxSessions(env)).toContain(`k-${first.sessionId}`)
    } finally {
      await quitAndClose(app)
    }
  })

  test('a machine whose connection hangs while Koloft opens shows connected soon after it can be reached again, as Koloft gives the hung attempt up after 10 s and tries again', async ({
    env
  }) => {
    installFakeRemote(env)
    seedRemoteWorkspace(env)
    makeConnectingHang(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await expect.poll(() => aHeartbeatHangsConnecting(env), { timeout: 30_000 }).toBe(true)

      letNewConnectionsThrough(env)

      await expect(wsGroup(page, REMOTE_WS_NAME).locator('.ws-conn')).toHaveClass(/\bon\b/, {
        timeout: GIVEN_UP_AFTER_10S_THEN_ONE_IDLE_20S_WAIT_AND_ROOM_MS
      })
    } finally {
      await quitAndClose(app)
    }
  })

  test('reaching a machine removes the owner-asleep switch file an older Koloft left in its hook folder, and no other file there, so a session still running there is no longer told the owner sleeps', async ({
    env
  }) => {
    const { app, page } = await launchWithRemote(env)
    try {
      const hooks = path.join(machineHome(env), '.koloft', 'hook-sessions')
      const left = path.join(hooks, 'owner-asleep')
      const anotherTabsNotice = path.join(hooks, 'pty-other-1.notice')
      fs.mkdirSync(hooks, { recursive: true })
      fs.writeFileSync(left, '')
      fs.writeFileSync(anotherTabsNotice, '')
      await addRemoteWorkspace(page, env)
      await expect
        .poll(() => fs.existsSync(left), { timeout: IDLE_20S_HEARTBEAT_ROUND_TIMEOUT_MS })
        .toBe(false)
      expect(fs.existsSync(anotherTabsNotice)).toBe(true)
    } finally {
      await quitAndClose(app)
    }
  })

  test('E-RW-08: after a Koloft restart the remote session that was open is attached again by itself — the same claude, never a second one — and its hooks still reach the attached tab', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    let first!: ClaudeCall
    try {
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      ;[first] = await waitForCalls(env, 1)
      await page.waitForTimeout(LAYOUT_SAVE_DEBOUNCE_SETTLE_MS)
    } finally {
      await quitAndClose(app)
    }

    expect(processAlive(first.pid)).toBe(true)
    expect(liveTmuxSessions(env)).toContain(`k-${first.sessionId}`)

    const app2 = await launchApp(env)
    try {
      const page2 = await app2.firstWindow()
      await page2.waitForLoadState('domcontentloaded')
      await waitBooted(page2)

      const row = wsRows(page2, REMOTE_WS_NAME).first()
      await expect(row).toBeVisible({ timeout: 30_000 })
      await expect(row).not.toHaveClass(/\bcold\b/, {
        timeout: IDLE_20S_HEARTBEAT_ROUND_TIMEOUT_MS
      })

      await expect.poll(() => tabScriptAttaches(env), { timeout: 60_000 }).toBeGreaterThanOrEqual(1)
      await expect(row).toHaveClass(/\bactive\b/, { timeout: 30_000 })
      await expect(centerTerm(page2)).toBeVisible({ timeout: 30_000 })
      expect(processAlive(first.pid)).toBe(true)
      await page2.waitForTimeout(TMUX_ATTACH_SETTLE_MS)
      const starts = sshCommands(env).filter((c) => /tabs\/[^"]+\.sh"?\s+start/.test(c))
      expect(starts).toHaveLength(1)

      await runIn(page2, centerTerm(page2), TURN_LONGER_THAN_ONE_MIRROR_PULL)
      await expect(row).toHaveClass(/\bst-working\b/, { timeout: 60_000 })
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 90_000 })
    } finally {
      await quitAndClose(app2)
    }
  })

  // ADR-0028 ADR-0063
  test('after a Koloft restart takes a remote Claude tab back, a koloft session send to it from another tab is taken as sent by Koloft, never flagged as not sent by Koloft, and the first of two such turns, that one alone, brings the claude still running there the instructions the owner saved before the restart', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const WRITTEN = 'Answer in Chinese from now on.'
    seedSettings(env, { hintsOff: true })
    const claude = EVERY_AGENT_ON_THE_MACHINE.find((a) => a.label === 'Claude')!
    let id = ''
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      id = await startOnTheMachine(page, claude)
      await ownerWrites(page, REMOTE_WS_NAME, WRITTEN)
      await page.waitForTimeout(LAYOUT_SAVE_DEBOUNCE_SETTLE_MS)
    } finally {
      await quitAndClose(app)
    }

    const app2 = await launchApp(env)
    try {
      const page2 = await app2.firstWindow()
      await waitBooted(page2)
      await untilItCameBackOnTheMachine(env, claude.label, 0)
      await expect(wsRows(page2, REMOTE_WS_NAME).first()).toHaveClass(/\bst-(waiting|idle)\b/, {
        timeout: IDLE_20S_HEARTBEAT_ROUND_TIMEOUT_MS
      })
      await startSessionIn(page2, 'ws-a')
      const sender = (await wsRows(page2, 'ws-a').first().getAttribute('data-tab-id'))!
      const transcript = machineClaudeTranscript(env, id)
      const answered = (): number =>
        (fs.existsSync(transcript) ? fs.readFileSync(transcript, 'utf8') : '').split('Peer said:')
          .length - 1
      for (const [turns, message] of [
        [1, 'reached the tab taken back'],
        [2, 'reached it again']
      ] as const) {
        await page2.evaluate(
          ([t, l]) => window.api.terminal.write(t, l + '\r'),
          [sender, `/koloft session send ${id} ${message}`]
        )
        await expect.poll(answered, { timeout: 90_000 }).toBe(turns)
        const handed = promptContextsOnTheMachine(env, 'claude', id)
        expect(handed.filter((c) => c.includes(NOT_SENT_BY_KOLOFT))).toEqual([])
        expect(handed.filter((c) => c.includes(THE_STANDING_INSTRUCTIONS_CHANGED))).toEqual([
          expect.stringContaining(WRITTEN)
        ])
      }
    } finally {
      await quitAndClose(app2)
    }
  })

  // ADR-0028
  test('a remote Claude tab restarted with ⇧⌘R and then taken back by enough Koloft restarts that its ids outgrow what the tab keeps still takes a koloft session send to it as sent by Koloft', async ({
    env
  }) => {
    test.setTimeout(600_000)
    seedSettings(env, { hintsOff: true })
    const claude = EVERY_AGENT_ON_THE_MACHINE.find((a) => a.label === 'Claude')!
    const tabStarts = (): number =>
      sshCommands(env).filter((c) => /tabs\/[^"]+\.sh"?\s+start/.test(c)).length
    let id = ''
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      id = await startOnTheMachine(page, claude)
      await triggerRestart(app)
      await expect.poll(tabStarts, { timeout: 60_000 }).toBe(2)
      await expect(wsRows(page, REMOTE_WS_NAME).first()).toHaveClass(/\bst-waiting\b/, {
        timeout: 60_000
      })
      await page.waitForTimeout(LAYOUT_SAVE_DEBOUNCE_SETTLE_MS)
    } finally {
      await quitAndClose(app)
    }

    for (let restart = 1; restart < TAB_IDS_KEPT_PER_TAB - 1; restart++) {
      const attachesBefore = tabScriptAttaches(env)
      const again = await launchApp(env)
      try {
        const p = await again.firstWindow()
        await waitBooted(p)
        await expect
          .poll(() => tabScriptAttaches(env), { timeout: 60_000 })
          .toBe(attachesBefore + 1)
        await expect(wsRows(p, REMOTE_WS_NAME).first()).toHaveClass(/\bst-(waiting|idle)\b/, {
          timeout: IDLE_20S_HEARTBEAT_ROUND_TIMEOUT_MS
        })
        await p.waitForTimeout(LAYOUT_SAVE_DEBOUNCE_SETTLE_MS)
      } finally {
        await quitAndClose(again)
      }
    }

    const attachesBefore = tabScriptAttaches(env)
    const last = await launchApp(env)
    try {
      const p = await last.firstWindow()
      await waitBooted(p)
      await expect.poll(() => tabScriptAttaches(env), { timeout: 60_000 }).toBe(attachesBefore + 1)
      await expect(wsRows(p, REMOTE_WS_NAME).first()).toHaveClass(/\bst-(waiting|idle)\b/, {
        timeout: IDLE_20S_HEARTBEAT_ROUND_TIMEOUT_MS
      })
      expect(tabStarts()).toBe(2)
      await startSessionIn(p, 'ws-a')
      const sender = (await wsRows(p, 'ws-a').first().getAttribute('data-tab-id'))!
      await p.evaluate(
        ([t, l]) => window.api.terminal.write(t, l + '\r'),
        [sender, `/koloft session send ${id} reached the tab restarted long ago`]
      )
      const transcript = machineClaudeTranscript(env, id)
      await expect
        .poll(() => (fs.existsSync(transcript) ? fs.readFileSync(transcript, 'utf8') : ''), {
          timeout: 90_000
        })
        .toContain('Peer said:')
      expect(
        promptContextsOnTheMachine(env, 'claude', id).filter((c) => c.includes(NOT_SENT_BY_KOLOFT))
      ).toEqual([])
    } finally {
      await quitAndClose(last)
    }
  })

  test('E-RW-38: a remote conversation Claude Code moved to a new session id, with Koloft restarted before the next prompt in it, is attached again under its title — the same claude and tmux session, never a second --resume beside it — and its row follows it at that prompt', async ({
    env
  }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    let first!: ClaudeCall
    let moved = ''
    try {
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      ;[first] = await waitForCalls(env, 1)
      const row = wsRows(page, REMOTE_WS_NAME).first()
      const tabId = await row.getAttribute('data-tab-id')
      const boundOf = (): Promise<string | undefined> => boundSessionId(page, tabId)
      await expect.poll(boundOf, { timeout: 60_000 }).toBe(first.sessionId)
      const beforeTranscript = transcriptFile(machineHome(env), remoteDir(env), first.sessionId)

      await runIn(page, centerTerm(page), '/move-to-background')
      await expect.poll(() => continuedInOf(beforeTranscript), { timeout: 30_000 }).toBeTruthy()
      moved = continuedInOf(beforeTranscript)!
      const itsTitleOnThisMac = path.join(mirrorProjectDir(env), `${moved}.jsonl`)
      await expect.poll(() => fs.existsSync(itsTitleOnThisMac), { timeout: 60_000 }).toBe(true)
      await page.waitForTimeout(LAYOUT_SAVE_DEBOUNCE_SETTLE_MS)
      expect(await boundOf()).toBe(first.sessionId)
      expect(layoutMembers(env)).toEqual([first.sessionId])
      expect(liveTmuxSessions(env)).toEqual([`k-${first.sessionId}`])
    } finally {
      await quitAndClose(app)
    }

    expect(processAlive(first.pid)).toBe(true)

    const app2 = await launchApp(env)
    try {
      const page2 = await app2.firstWindow()
      await page2.waitForLoadState('domcontentloaded')
      await waitBooted(page2)

      const rows = wsRows(page2, REMOTE_WS_NAME)
      const row = rows.first()
      await expect(row).toBeVisible({ timeout: 30_000 })
      await expect(row).not.toHaveClass(/\bcold\b/, {
        timeout: IDLE_20S_HEARTBEAT_ROUND_TIMEOUT_MS
      })
      await expect
        .poll(
          () => sshCommands(env).filter((c) => /tabs\/[^"]+\.sh"?\s+(attach|start)/.test(c)).length,
          { timeout: 60_000 }
        )
        .toBeGreaterThanOrEqual(2)
      await page2.waitForTimeout(TMUX_ATTACH_SETTLE_MS)
      await expect(rows).toHaveCount(1)
      await expect(row).toContainText(FAKE_SESSION_TITLE)

      await switchToRow(page2, row)
      await goBackFromTheListToTheConversation(page2)
      await runIn(page2, centerTerm(page2), TURN_LONGER_THAN_ONE_MIRROR_PULL)
      await expect.poll(() => sessionInRow(page2, row), { timeout: 60_000 }).toBe(moved)
      await expect(row).toHaveClass(/\bst-working\b/, { timeout: 60_000 })
      await expect(rows).toHaveCount(1)
      await expect(row).toContainText(FAKE_SESSION_TITLE)

      await expect.poll(() => liveTmuxSessions(env), { timeout: 30_000 }).toEqual([`k-${moved}`])
      expect(sshCommands(env).filter((c) => /tabs\/[^"]+\.sh"?\s+start/.test(c))).toHaveLength(1)
      expect(readCalls(env).map((c) => c.sessionId)).toEqual([first.sessionId])
      expect(processAlive(first.pid)).toBe(true)
    } finally {
      await quitAndClose(app2)
    }
  })

  test('E-RW-39: when the link of a remote tab whose conversation Claude Code moved to a new session id drops, the tab reconnects to that tmux session and the same claude', async ({
    env
  }) => {
    test.setTimeout(240_000)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      const [first] = await waitForCalls(env, 1)
      const row = wsRows(page, REMOTE_WS_NAME).first()
      const tabId = await row.getAttribute('data-tab-id')
      await expect
        .poll(() => boundSessionId(page, tabId), { timeout: 60_000 })
        .toBe(first.sessionId)
      const beforeTranscript = transcriptFile(machineHome(env), remoteDir(env), first.sessionId)

      await runIn(page, centerTerm(page), '/move-to-background')
      await expect.poll(() => continuedInOf(beforeTranscript), { timeout: 30_000 }).toBeTruthy()
      const moved = `k-${continuedInOf(beforeTranscript)}`
      await goBackFromTheListToTheConversation(page)
      await runIn(page, centerTerm(page), 'go on after the move')
      await expect.poll(() => liveTmuxSessions(env), { timeout: 30_000 }).toEqual([moved])

      dropTabLinkWhileItsSessionLives(env, `k-${first.sessionId}`)
      await expect.poll(() => tmuxClientsOf(moved), { timeout: 30_000 }).toHaveLength(1)
      await page.waitForTimeout(TMUX_ATTACH_SETTLE_MS)
      expect(tmuxClientsOf(moved)).toHaveLength(1)
      await expect(row).not.toHaveClass(/\bcold\b/)
      expect(processAlive(first.pid)).toBe(true)
      expect(readCalls(env)).toHaveLength(1)
    } finally {
      await quitAndClose(app)
    }
  })

  for (const agent of EVERY_AGENT_ON_THE_MACHINE) {
    const there = ON_THE_MACHINE[agent.label]

    test(`the hollow ring of a remote ${agent.label} turn nobody saw survives a Koloft restart, goes out when the row is clicked in a focused window with the owner at the Mac, and its mark goes once the session works again`, async ({
      env
    }) => {
      test.setTimeout(300_000)
      agent.install?.(env)
      seedSettings(env, { hintsOff: true })
      const { app, page } = await launchWithRemote(env)
      let id = ''
      let launches = 0
      try {
        await addRemoteWorkspace(page, env)
        id = await startOnTheMachine(page, agent)
        const row = wsRows(page, REMOTE_WS_NAME).first()
        const unread = row.locator('.ws-tab-unread.just-done')
        await there.longTurn(env, page)
        await expect(row).toHaveClass(/\bst-working\b/, { timeout: 60_000 })
        await expect(unread).toHaveCount(0)
        await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 90_000 })
        await expect(unread).toHaveCount(1)
        launches = there.launches(env)
      } finally {
        await quitAndClose(app)
      }

      const app2 = await launchApp(env)
      try {
        const page2 = await app2.firstWindow()
        await page2.waitForLoadState('domcontentloaded')
        await waitBooted(page2)
        const row = wsRows(page2, REMOTE_WS_NAME).first()
        await untilItCameBackOnTheMachine(env, agent.label, launches)
        await expect(row).toHaveClass(/\bst-(waiting|idle)\b/, {
          timeout: IDLE_20S_HEARTBEAT_ROUND_TIMEOUT_MS
        })
        expect(await boundInTheRemoteRow(page2)).toBe(id)
        await expect(row.locator('.ws-tab-unread.just-done')).toHaveCount(1)

        await ownerWatchesTheWindow(app2, env)
        await switchToRow(page2, row)
        await expect(row.locator('.ws-tab-unread')).toHaveCount(0)
        expect(await pendingAttention(page2)).toMatchObject([{ kind: 'turn-done', seen: true }])
        await itsScreenTakesKeys(page2, agent.label)
        await there.longTurn(env, page2)
        await expect.poll(() => pendingAttention(page2), { timeout: 60_000 }).toEqual([])
      } finally {
        await quitAndClose(app2)
      }
    })

    test(`a remote ${agent.label} session marked Keep running comes back by itself after a Koloft restart on the same conversation, ${there.afterARestart}; also when the machine is away as Koloft opens, through a quit meanwhile, and answers again later${there.isAskedWhichSessionRuns ? ', or is there but does not say which session runs, which is said once' : ''}; ${there.comesBackWithItsFolderGone ? 'also with its folder gone by then' : 'when its folder is gone by then, that is said once and not again at the next reconnect'}`, async ({
      env
    }) => {
      test.setTimeout(300_000)
      agent.install?.(env)
      seedSettings(env, { hintsOff: true })
      const { app, page } = await launchWithRemote(env)
      let id = ''
      let launches = 0
      try {
        await addRemoteWorkspace(page, env)
        id = await startOnTheMachine(page, agent)
        const row = wsRows(page, REMOTE_WS_NAME).first()
        await row.click({ button: 'right' })
        await page.locator('.menu .mi', { hasText: 'Keep running' }).click()
        await expect(row.locator('.ws-tab-resident')).toBeVisible()
        launches = there.launches(env)
        await page.waitForTimeout(LAYOUT_SAVE_DEBOUNCE_SETTLE_MS)
      } finally {
        await quitAndClose(app)
      }

      let attaches = 0
      const opensAgain = async (then: (page: Page) => Promise<void>): Promise<void> => {
        attaches = tabScriptAttaches(env)
        const again = await launchApp(env)
        try {
          const page = await again.firstWindow()
          await waitBooted(page)
          await then(page)
        } finally {
          await quitAndClose(again)
        }
      }
      const waitsForItsMachine = async (page: Page, itsRowIs = /\bcold\b/): Promise<void> => {
        await expect(page.locator('.toast-msg', { hasText: 'Could not start' })).toBeVisible({
          timeout: 60_000
        })
        await expect(wsRows(page, REMOTE_WS_NAME)).toHaveCount(1)
        await expect(wsRows(page, REMOTE_WS_NAME)).toHaveClass(itsRowIs)
        await expect(wsRows(page, REMOTE_WS_NAME)).not.toHaveAttribute('data-tab-id', /.+/)
        expect(there.launches(env)).toBe(launches)
      }
      const isBack = async (page: Page): Promise<void> => {
        const row = wsRows(page, REMOTE_WS_NAME).first()
        await untilItCameBackOnTheMachine(env, agent.label, launches, attaches)
        await expect(row).toHaveClass(/\bst-(working|waiting|idle)\b/, {
          timeout: IDLE_20S_HEARTBEAT_ROUND_TIMEOUT_MS
        })
        await expect(row.locator('.ws-tab-resident')).toBeVisible()
        expect(await boundInTheRemoteRow(page)).toBe(id)
        await expect.poll(() => there.runningThere(env), { timeout: 30_000 }).toHaveLength(1)
        await page.waitForTimeout(TMUX_ATTACH_SETTLE_MS)
        launches += there.launchesARestartAdds
        expect(there.launches(env)).toBe(launches)
        expect(there.runningThere(env)).toHaveLength(1)
      }

      breakLinkOnCallsNaming(env, WHICH_SESSION_RUNS_UNDER_A_TAB, 1, EVERY_CALL_FROM_THEN_ON)
      await opensAgain(async (page) => {
        if (!there.isAskedWhichSessionRuns) return isBack(page)
        await waitsForItsMachine(page, A_ROW_WHOSE_SESSION_RUNS_THERE_WITH_NO_TAB_HERE)
        const saysItCouldNot = page.locator('.toast-msg', { hasText: 'Could not start' })
        await expect(saysItCouldNot).toHaveCount(0, { timeout: 30_000 })
        const before = linksBrokenSoFar(env)
        await expect
          .poll(() => linksBrokenSoFar(env), { timeout: IDLE_20S_HEARTBEAT_ROUND_TIMEOUT_MS })
          .toBeGreaterThan(before)
        await page.waitForTimeout(TMUX_ATTACH_SETTLE_MS)
        expect(await saysItCouldNot.count()).toBe(0)
        healConnection(env)
        await isBack(page)
      })
      healConnection(env)
      breakConnection(env)
      await opensAgain(waitsForItsMachine)
      await opensAgain(async (page) => {
        await waitsForItsMachine(page)
        healConnection(env)
        await isBack(page)
      })

      breakConnection(env)
      await opensAgain(async (page) => {
        await waitsForItsMachine(page)
        fs.renameSync(remoteDir(env), `${remoteDir(env)}-moved-away`)
        healConnection(env)
        if (there.comesBackWithItsFolderGone) return isBack(page)
        const saysItsFolderIsGone = page.locator('.toast-msg', { hasText: 'its folder is gone' })
        await expect(saysItsFolderIsGone).toBeVisible({ timeout: 60_000 })
        await expect(saysItsFolderIsGone).toHaveCount(0, { timeout: 30_000 })
        const dot = page.locator('.ws-conn')
        breakConnection(env)
        await expect(dot).not.toHaveClass(/\bon\b/, { timeout: 60_000 })
        healConnection(env)
        await expect(dot).toHaveClass(/\bon\b/, { timeout: 60_000 })
        await page.waitForTimeout(TMUX_ATTACH_SETTLE_MS)
        expect(await saysItsFolderIsGone.count()).toBe(0)
        expect(there.launches(env)).toBe(launches)
      })
    })

    test(`a remote ${agent.label} session marked Keep running never goes to sleep for being idle — it keeps running on the machine, never stopped and started again — while an ordinary one beside it does`, async ({
      env
    }) => {
      test.setTimeout(300_000)
      env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
      env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_SLEEP_MS)
      agent.install?.(env)
      seedSettings(env, { hintsOff: true })
      const { app, page } = await launchWithRemote(env)
      try {
        await addRemoteWorkspace(page, env)
        const resident = tabRow(page, await startOneMoreOnTheMachine(page, agent))
        await resident.click({ button: 'right' })
        await page.locator('.menu .mi', { hasText: 'Keep running' }).click()
        await expect(resident.locator('.ws-tab-resident')).toBeVisible()
        await expect.poll(() => there.runningThere(env), { timeout: 30_000 }).toHaveLength(1)
        const kept = there.runningThere(env)

        const ordinary = tabRow(page, await startOneMoreOnTheMachine(page, agent))
        await expect.poll(() => there.runningThere(env), { timeout: 30_000 }).toHaveLength(2)

        await startSessionIn(page, 'ws-a', agent.install ? { method: 'Claude' } : {})
        const launches = there.launches(env)

        await expect.poll(() => there.runningThere(env), { timeout: 60_000 }).toEqual(kept)
        await expect(ordinary).toHaveClass(/\bst-idle\b/)
        await page.waitForTimeout(ONE_SLEEP_WINDOW_AND_A_STOP_THERE_MS)
        expect(there.runningThere(env)).toEqual(kept)
        expect(there.launches(env)).toBe(launches)
      } finally {
        await quitAndClose(app)
      }
    })
  }

  for (const agent of EVERY_AGENT_ON_THE_MACHINE) {
    const pidThere = AGENT_PID_IN_A_TMUX_ON_THE_MACHINE[agent.label]
    if (!pidThere) continue

    // PLATFORM§35
    test(`a remote ${agent.label} tab taken back after a Koloft restart whose agent then dies says the agent's exit code and keeps its tab, as it would had Koloft never restarted`, async ({
      env
    }) => {
      test.setTimeout(300_000)
      agent.install?.(env)
      seedSettings(env, { hintsOff: true })
      const { app, page } = await launchWithRemote(env)
      try {
        await addRemoteWorkspace(page, env)
        await startOnTheMachine(page, agent)
        await page.waitForTimeout(LAYOUT_SAVE_DEBOUNCE_SETTLE_MS)
      } finally {
        await quitAndClose(app)
      }

      const app2 = await launchApp(env)
      try {
        const page2 = await app2.firstWindow()
        await waitBooted(page2)
        await untilItCameBackOnTheMachine(env, agent.label, 0)
        const row = wsRows(page2, REMOTE_WS_NAME).first()
        await expect(row).toHaveClass(/\bst-(waiting|idle)\b/, {
          timeout: IDLE_20S_HEARTBEAT_ROUND_TIMEOUT_MS
        })
        const tabId = (await row.getAttribute('data-tab-id'))!

        killSession(pidThere(env), env)

        await expect
          .poll(() => terminalText(page2, tabId), { timeout: 30_000 })
          .toContain('stopped with exit code 137')
        await expect(row.locator('.ws-tab-sub')).toContainText('exited (code 137)')
        expect(await remoteTabIds(page2)).toEqual([tabId])
      } finally {
        await quitAndClose(app2)
      }
    })
  }

  for (const agent of EVERY_AGENT_ON_THE_MACHINE) {
    const pidThere = AGENT_PID_IN_A_TMUX_ON_THE_MACHINE[agent.label]
    if (!pidThere) continue

    // ADR-0044
    test(`closing a remote ${agent.label} tab taken back after a Koloft restart, before its terminal reached the machine again, ends its agent there and says nothing`, async ({
      env
    }) => {
      test.setTimeout(300_000)
      agent.install?.(env)
      seedSettings(env, { hintsOff: true })
      const { app, page } = await launchWithRemote(env)
      try {
        await addRemoteWorkspace(page, env)
        await startOnTheMachine(page, agent)
        await page.waitForTimeout(LAYOUT_SAVE_DEBOUNCE_SETTLE_MS)
      } finally {
        await quitAndClose(app)
      }
      expect(liveTmuxSessions(env)).toHaveLength(1)
      expect(processAlive(pidThere(env))).toBe(true)

      holdCallsNamingAllOf(env, RECONNECTS_THE_TERMINAL_OF_A_TAB)
      const app2 = await launchApp(env)
      try {
        const page2 = await app2.firstWindow()
        await waitBooted(page2)
        await expect
          .poll(() => sshCommands(env, 'held').length, { timeout: 60_000 })
          .toBeGreaterThan(0)
        await expect.poll(async () => (await remoteTabIds(page2))[0]).toBeTruthy()
        const [tabId] = await remoteTabIds(page2)
        await switchToRow(page2, tabRow(page2, tabId))

        await closeActiveTab(app2, page2)

        await expect.poll(() => liveTmuxSessions(env), { timeout: 30_000 }).toEqual([])
        await expect.poll(() => processAlive(pidThere(env)), { timeout: 30_000 }).toBe(false)
        await expectNoToastAtAnyMomentOfAWindow(page2)
        const whatAReconnectWrites = path.join(
          ...[machineHome(env), '.koloft', 'tabs', `${tabId}.started-by`]
        )
        expect(fs.existsSync(whatAReconnectWrites)).toBe(false)
      } finally {
        await quitAndClose(app2)
      }
    })
  }

  for (const agent of EVERY_AGENT_ON_THE_MACHINE) {
    const typedToRun = RUNS_A_COMMAND_IN_ITS_SESSION[agent.label]
    if (!typedToRun) continue

    // PLATFORM§67
    test(`after a Koloft restart brings a remote ${agent.label} tab back, its listening ports still list the server the session started before the restart, and one it starts after`, async ({
      env
    }) => {
      test.setTimeout(300_000)
      agent.install?.(env)
      seedSettings(env, { hintsOff: true })
      const [before, after] = [await portFreeOnTheMac(), await portFreeOnTheMac()]
      const pids = path.join(machineHome(env), 'servers.pid')
      let launchesBeforeQuit = 0
      const startServer = (page: Page, port: number): Promise<void> =>
        runIn(
          page,
          centerTerm(page),
          typedToRun(
            `nohup python3 -m http.server ${port} --bind 127.0.0.1 --directory ${machineHome(env)} >/dev/null 2>&1 & echo $! >> ${pids}`
          )
        )
      try {
        const { app, page } = await launchWithRemote(env)
        try {
          await addRemoteWorkspace(page, env)
          await startOnTheMachine(page, agent)
          const [tab] = await remoteTabIds(page)
          await startServer(page, before)
          await expect
            .poll(() => listeningPortsOf(page, tab), { timeout: 60_000 })
            .toEqual([before])
          await page.waitForTimeout(LAYOUT_SAVE_DEBOUNCE_SETTLE_MS)
          launchesBeforeQuit = ON_THE_MACHINE[agent.label].launches(env)
        } finally {
          await quitAndClose(app)
        }

        const app2 = await launchApp(env)
        try {
          const page2 = await app2.firstWindow()
          await waitBooted(page2)
          await untilItCameBackOnTheMachine(env, agent.label, launchesBeforeQuit)
          const row = wsRows(page2, REMOTE_WS_NAME).first()
          await expect(row).toHaveClass(/\bst-(waiting|idle)\b/, {
            timeout: IDLE_20S_HEARTBEAT_ROUND_TIMEOUT_MS
          })
          const [tab] = await remoteTabIds(page2)
          await expect
            .poll(() => listeningPortsOf(page2, tab), { timeout: 60_000 })
            .toEqual([before])
          await switchToRow(page2, row)
          await startServer(page2, after)
          await expect
            .poll(() => listeningPortsOf(page2, tab), { timeout: 60_000 })
            .toEqual([before, after].sort((a, b) => a - b))
        } finally {
          await quitAndClose(app2)
        }
      } finally {
        for (const pid of fs.existsSync(pids) ? fs.readFileSync(pids, 'utf8').split('\n') : [])
          if (pid) killSession(Number(pid), env)
      }
    })
  }

  for (const agent of EVERY_AGENT_ON_THE_MACHINE) {
    // PLATFORM§67
    test(`after a Koloft restart brings a remote ${agent.label} tab back, its listening ports still list the server started from its Workbench shell before the restart`, async ({
      env
    }) => {
      test.setTimeout(300_000)
      agent.install?.(env)
      seedSettings(env, { hintsOff: true })
      const port = await portFreeOnTheMac()
      const pids = path.join(machineHome(env), 'servers.pid')
      let launchesBeforeQuit = 0
      try {
        const { app, page } = await launchWithRemote(env)
        try {
          await addRemoteWorkspace(page, env)
          await startOnTheMachine(page, agent)
          const [tab] = await remoteTabIds(page)
          await openSessionTerminal(app, page)
          await runIn(
            page,
            panelTerm(page),
            `nohup python3 -m http.server ${port} --bind 127.0.0.1 --directory ${machineHome(env)} >/dev/null 2>&1 & echo $! >> ${pids}`
          )
          await expect.poll(() => listeningPortsOf(page, tab), { timeout: 60_000 }).toEqual([port])
          await page.waitForTimeout(LAYOUT_SAVE_DEBOUNCE_SETTLE_MS)
          launchesBeforeQuit = ON_THE_MACHINE[agent.label].launches(env)
        } finally {
          await quitAndClose(app)
        }

        const app2 = await launchApp(env)
        try {
          const page2 = await app2.firstWindow()
          await waitBooted(page2)
          await untilItCameBackOnTheMachine(env, agent.label, launchesBeforeQuit)
          await expect(wsRows(page2, REMOTE_WS_NAME).first()).toHaveClass(/\bst-(waiting|idle)\b/, {
            timeout: IDLE_20S_HEARTBEAT_ROUND_TIMEOUT_MS
          })
          const [tab] = await remoteTabIds(page2)
          await expect.poll(() => listeningPortsOf(page2, tab), { timeout: 60_000 }).toEqual([port])
        } finally {
          await quitAndClose(app2)
        }
      } finally {
        for (const pid of fs.existsSync(pids) ? fs.readFileSync(pids, 'utf8').split('\n') : [])
          if (pid) killSession(Number(pid), env)
      }
    })
  }

  test('E-RW-16: /exit after an attach drops the row from the working set', async ({ env }) => {
    test.setTimeout(300_000)
    const { app, page } = await launchWithRemote(env)
    let first!: ClaudeCall
    try {
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      ;[first] = await waitForCalls(env, 1)
      await page.waitForTimeout(LAYOUT_SAVE_DEBOUNCE_SETTLE_MS)
    } finally {
      await quitAndClose(app)
    }
    expect(layoutMembers(env)).toContain(first.sessionId)

    const app2 = await launchApp(env)
    try {
      const page2 = await app2.firstWindow()
      await page2.waitForLoadState('domcontentloaded')
      await waitBooted(page2)

      const row = wsRows(page2, REMOTE_WS_NAME).first()
      await expect(row).toBeVisible({ timeout: 30_000 })
      await expect(row).not.toHaveClass(/\bcold\b/, { timeout: 60_000 })
      await row.click()
      await expect.poll(() => tabScriptAttaches(env), { timeout: 60_000 }).toBeGreaterThanOrEqual(1)
      await expect(centerTerm(page2)).toBeVisible({ timeout: 30_000 })
      await page2.waitForTimeout(TMUX_ATTACH_SETTLE_MS)

      await runIn(page2, centerTerm(page2), '/exit')

      await expect.poll(() => processAlive(first.pid), { timeout: 60_000 }).toBe(false)
      await expect(wsRows(page2, REMOTE_WS_NAME)).toHaveCount(0, { timeout: 60_000 })
      await expect
        .poll(() => layoutMembers(env), { timeout: 30_000 })
        .not.toContain(first.sessionId)
    } finally {
      await quitAndClose(app2)
    }
  })
})
