import fs from 'fs'
import path from 'path'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import {
  agyCalls,
  installAgy,
  installCodex,
  seedSettings,
  trustInAgy,
  type E2EEnv
} from './helpers/env'
import { codexCalls } from './helpers/codex'
import {
  centerTerm,
  chooseBackend,
  closeActiveTab,
  newSessionInWith,
  openMenu,
  openPicker,
  processAlive,
  readAllCalls,
  readCalls,
  runIn,
  sendShortcut,
  settingsOnDisk,
  startSessionIn,
  switchToRow,
  transcriptFile,
  waitBooted,
  waitForCalls,
  wsRows,
  type AgentName,
  type ClaudeCall
} from './helpers/p1'
import { closeSettings, openSettings } from './helpers/extensions'
import {
  OTHER_AGENTS_ON_THE_MACHINE,
  REMOTE_WS_NAME,
  addRemoteWorkspace,
  agyReady,
  itsFirstTurnHasEndedOnItsRow,
  killFakeRemote,
  launchWithRemote,
  machineAgyCalls,
  machineHome
} from './helpers/remote'
import { COLD_STATUS_LINE_DRAW_TIMEOUT_MS, statusLineDrawnInto } from './helpers/statusline'

test.afterEach(({ env }) => killFakeRemote(env))

interface Pick {
  agent: AgentName
  model?: string
  thinking?: string
}

const CLAUDE_PICK: Pick = { agent: 'Claude', model: 'Opus', thinking: 'High' }
const OWN_PICKS: Pick[] = [
  CLAUDE_PICK,
  { agent: 'Codex', model: 'Sol', thinking: 'High' },
  { agent: 'Antigravity', model: 'Neon', thinking: 'High' }
]

const exact = (text: string): RegExp => new RegExp(`^${text}$`)

function defaultsDialog(page: Page): Locator {
  return page.getByRole('dialog', { name: 'Session defaults' })
}

async function openDefaults(page: Page, wsName: string): Promise<Locator> {
  await openMenu(page, page.locator('.ws-head', { hasText: wsName }))
  await page.locator('.menu .mi', { hasText: 'Session defaults…' }).click()
  const dlg = defaultsDialog(page)
  await expect(dlg.getByRole('textbox', { name: 'Instructions' })).toBeVisible({
    timeout: 30_000
  })
  return dlg
}

async function setDefaults(page: Page, wsName: string, picks = OWN_PICKS): Promise<void> {
  const dlg = await openDefaults(page, wsName)
  for (const pick of picks) {
    await dlg.locator('.chip', { hasText: exact(pick.agent) }).click()
    if (pick.model) await dlg.locator('.chip', { hasText: exact(pick.model) }).click()
    if (pick.thinking) await dlg.locator('.chip', { hasText: exact(pick.thinking) }).click()
  }
  const unset = OWN_PICKS.map((p) => p.agent).filter((a) => !picks.some((p) => p.agent === a))
  const unsetLine =
    unset.length === 0
      ? ''
      : ` ${unset.join(' and ')} ${unset.length === 1 ? 'starts on its' : 'start on their'} Settings ▸ Sessions ▸ Default model.`
  await expect(dlg.locator('.field-hint').first()).toHaveText(
    `Set now: ${picks.map((p) => [p.agent, p.model, p.thinking].join(' · ')).join('; ')}.${unsetLine}`
  )
  await dlg.locator('.btn-primary', { hasText: 'Save' }).click()
  await expect(dlg).toHaveCount(0)
}

function flagAfter(argv: string[], flag: string): string | undefined {
  const i = argv.indexOf(flag)
  return i < 0 ? undefined : argv[i + 1]
}

async function newClaudeCall(env: E2EEnv, before: number): Promise<ClaudeCall> {
  return (await waitForCalls(env, before + 1, 60_000))[before]
}

const claudeResumes = (env: E2EEnv): ClaudeCall[] =>
  readAllCalls(env).filter((c) => c.argv.includes('--resume'))

async function closeFromItsTabAndOpenAgainFromItsRow(
  app: ElectronApplication,
  page: Page,
  row: Locator
): Promise<void> {
  await tabOf(row)
  await switchToRow(page, row)
  await closeActiveTab(app, page)
  await expect(row).toHaveClass(/\bcold\b/, { timeout: 60_000 })
  await row.click()
}

function rememberedPicks(env: E2EEnv): unknown[] {
  const file = path.join(env.userData, 'session-own-picks.json')
  return fs.existsSync(file) ? Object.values(JSON.parse(fs.readFileSync(file, 'utf8'))) : []
}

async function thinkingRaisedFromLowWithShiftUp(
  env: E2EEnv,
  page: Page,
  claudesHome: string,
  levels: string[]
): Promise<void> {
  const shown = (): string =>
    statusLineDrawnInto(path.join(claudesHome, 'fake-claude-statusline.out'))
  const drawn = { timeout: COLD_STATUS_LINE_DRAW_TIMEOUT_MS }
  await expect.poll(shown, drawn).toContain('low')
  await centerTerm(page).click()
  for (const level of levels) {
    await page.keyboard.press('Shift+ArrowUp')
    await expect.poll(shown, drawn).toContain(level)
  }
  await expect
    .poll(() => rememberedPicks(env), { timeout: 30_000 })
    .toEqual([{ effort: levels.at(-1) }])
}

async function tabOf(row: Locator): Promise<string> {
  await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
  return (await row.getAttribute('data-tab-id'))!
}

async function shInTab(page: Page, env: E2EEnv, tabId: string, cmd: string): Promise<string> {
  const out = path.join(env.home, `sh-${Date.now()}.txt`)
  await page.evaluate(([tab, line]) => window.api.terminal.write(tab, line + '\r'), [
    tabId,
    `/sh ${cmd} > ${out} 2>&1; touch ${out}.done`
  ] as const)
  await expect.poll(() => fs.existsSync(`${out}.done`), { timeout: 30_000 }).toBe(true)
  return fs.readFileSync(out, 'utf8')
}

function installAll(env: E2EEnv): void {
  seedSettings(env, { hintsOff: true })
  installCodex(env)
  installAgy(env)
  trustInAgy(env, env.workspaces.a)
}

test.describe("a workspace's session defaults: the model and thinking its own sessions start on", () => {
  test('set in the dialog, which has no box for how agents pick, they reach Claude from the + button, Codex from ⌘N, Antigravity from ⌘P — each on the newest model of the short name picked from what its account lists — and a session an agent starts naming no model, ahead of Koloft’s default; one naming only a model takes the thinking from them, one naming both keeps its own, and a resume takes neither from them: it names the newest version of the model its conversation last ran on and the thinking it was opened with', async ({
    env
  }) => {
    test.setTimeout(300_000)
    installAll(env)
    seedSettings(env, { koloftPicks: { claude: { model: 'sonnet', effort: 'low' } } })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await setDefaults(page, 'ws-a')

      const again = await openDefaults(page, 'ws-a')
      await expect(again.locator('.chip.on', { hasText: exact('Opus') })).toHaveCount(1)
      await expect(again.getByRole('textbox', { name: 'How agents pick' })).toHaveCount(0)
      await expect(again.getByText('When an agent starts one')).toHaveCount(0)
      await again.locator('.mini', { hasText: 'Cancel' }).click()
      await expect(again).toHaveCount(0)

      await page.locator('.ws-head', { hasText: 'ws-a' }).locator('.hact').click()
      const claude = await newClaudeCall(env, 0)
      expect(flagAfter(claude.argv, '--model')).toBe('opus')
      expect(flagAfter(claude.argv, '--effort')).toBe('high')

      await openPicker(app, page)
      await chooseBackend(page, 'Codex')
      await expect.poll(() => codexCalls(env).length, { timeout: 60_000 }).toBe(1)
      const codex = codexCalls(env)[0].argv
      expect(flagAfter(codex, '-m')).toBe('gpt-6.1-sol')
      expect(codex).toContain('model_reasoning_effort="high"')

      await askAgy(app, page, '@ws-a tidy the readme')
      await expect.poll(() => agySessions(env).length, { timeout: 60_000 }).toBe(1)
      const agy = agySessions(env)[0].argv
      expect(flagAfter(agy, '--model')).toBe('gemini-4-neon')
      expect(flagAfter(agy, '--effort')).toBe('high')

      const claudeRow = wsRows(page, 'ws-a')
        .filter({ has: page.getByRole('img', { name: 'Claude', exact: true }) })
        .first()
      const claudeTab = await tabOf(claudeRow)
      const kidOf = async (cmd: string): Promise<ClaudeCall> => {
        const before = readCalls(env).length
        await shInTab(page, env, claudeTab, cmd)
        return newClaudeCall(env, before)
      }
      const plain = await kidOf('koloft session new -- go')
      expect(flagAfter(plain.argv, '--model')).toBe('opus')
      expect(flagAfter(plain.argv, '--effort')).toBe('high')
      const modelOnly = await kidOf('koloft session new --model sonnet -- go')
      expect(flagAfter(modelOnly.argv, '--model')).toBe('sonnet')
      expect(flagAfter(modelOnly.argv, '--effort')).toBe('high')
      const both = await kidOf('koloft session new --model sonnet --effort medium -- go')
      expect(flagAfter(both.argv, '--model')).toBe('sonnet')
      expect(flagAfter(both.argv, '--effort')).toBe('medium')

      const endThenResume = async (
        tab: string,
        pid: number,
        sessionId: string,
        cwd: string,
        whileClosed: () => void
      ): Promise<void> => {
        await page.evaluate((id) => window.api.terminal.kill(id), tab)
        await expect.poll(() => processAlive(pid), { timeout: 30_000 }).toBe(false)
        whileClosed()
        await page.evaluate((req) => window.api.sessions.resume(req), { sessionId, cwd })
      }

      await endThenResume(claudeTab, claude.pid, claude.sessionId, claude.cwd, () =>
        fs.appendFileSync(
          transcriptFile(env.home, claude.cwd, claude.sessionId),
          JSON.stringify({
            type: 'assistant',
            message: { role: 'assistant', model: 'claude-sonnet-5', content: [] }
          }) + '\n'
        )
      )
      await expect.poll(() => claudeResumes(env).length, { timeout: 60_000 }).toBe(1)
      const [resumed] = claudeResumes(env)
      expect(flagAfter(resumed.argv, '--model')).toBe('sonnet')
      expect(flagAfter(resumed.argv, '--effort')).toBe('high')

      const firstCodex = codexCalls(env)[0]
      const codexTab = await tabOf(
        wsRows(page, 'ws-a').filter({
          has: page.getByRole('img', { name: 'Codex', exact: true })
        })
      )
      const thread = path.join(firstCodex.codexHome!, 'sessions', `${firstCodex.sessionId}.json`)
      await endThenResume(
        codexTab,
        firstCodex.pid,
        `codex:local:${firstCodex.sessionId}`,
        env.workspaces.a,
        () =>
          fs.writeFileSync(
            thread,
            JSON.stringify({
              ...JSON.parse(fs.readFileSync(thread, 'utf8')),
              model: 'gpt-5.5-luna',
              reasoningEffort: 'low'
            })
          )
      )
      await expect.poll(() => codexCalls(env).length, { timeout: 60_000 }).toBe(2)
      const codexAgain = codexCalls(env)[1].argv
      expect(codexAgain).toContain('resume')
      expect(flagAfter(codexAgain, '-m')).toBe('gpt-6-luna')
      expect(codexAgain).toContain('model_reasoning_effort="low"')
    } finally {
      await quitAndClose(app)
    }
  })

  test('a scheduled job left on Default runs on the workspace’s model and thinking, as its form says; one with a model of its own keeps it and takes only the thinking', async ({
    env
  }) => {
    test.setTimeout(180_000)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await setDefaults(page, 'ws-a', [CLAUDE_PICK])
      await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
      await page.locator('.menu .mi', { hasText: 'Scheduled jobs…' }).click()
      const dlg = page.locator('.modal.cronjobs')
      for (const job of [
        { name: 'Plain', model: undefined },
        { name: 'Own', model: 'Sonnet' }
      ]) {
        await dlg.locator('button.mini', { hasText: 'New job' }).click()
        await dlg.locator('input[aria-label="Name"]').fill(job.name)
        await dlg.locator('[aria-label="What to run"]').fill(`/${job.name.toLowerCase()}`)
        await dlg.locator('input[aria-label="at"]').fill('21:00')
        if (job.model) await dlg.locator('.chip', { hasText: exact(job.model) }).click()
        await dlg.locator('.modal-foot .btn-primary').click()
        await expect(dlg.locator('.fgrid')).toHaveCount(0)
        const before = readCalls(env).length
        await dlg
          .locator('.job-row', { hasText: job.name })
          .locator('button.mini', { hasText: 'Run now' })
          .click()
        await newClaudeCall(env, before)
      }
      const byTask = (t: string): ClaudeCall => readCalls(env).find((c) => c.firstPrompt === t)!
      expect(flagAfter(byTask('/plain').argv, '--model')).toBe('opus')
      expect(flagAfter(byTask('/plain').argv, '--effort')).toBe('high')
      expect(flagAfter(byTask('/own').argv, '--model')).toBe('sonnet')
      expect(flagAfter(byTask('/own').argv, '--effort')).toBe('high')
    } finally {
      await quitAndClose(app)
    }
  })

  test('a helper ⌘P hands the owner’s words about a workspace to starts on Koloft’s default, not on that workspace’s model and thinking', async ({
    env
  }) => {
    test.setTimeout(240_000)
    seedSettings(env, {
      hintsOff: true,
      koloftPicks: { claude: { model: 'opus', effort: 'high' } }
    })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await setDefaults(page, 'ws-a', [{ agent: 'Claude', model: 'Sonnet', thinking: 'Low' }])
      fs.writeFileSync(
        path.join(env.home, 'fake-claude-assist-reply'),
        JSON.stringify({ hand: 'assist', workspace: 1, title: 'Ask ws-a' })
      )
      await askPalette(app, page, 'ask ws-a about the release')
      const firstMessage = (c: ClaudeCall): string => c.argv[c.argv.indexOf('--') + 1] ?? ''
      const helperCall = (): ClaudeCall | undefined =>
        readAllCalls(env).find((c) => firstMessage(c).includes('ask ws-a about the release'))
      await expect.poll(helperCall, { timeout: 60_000 }).toBeTruthy()
      const helper = helperCall()!
      expect(flagAfter(helper.argv, '--model')).toBe('opus')
      expect(flagAfter(helper.argv, '--effort')).toBe('high')
    } finally {
      await quitAndClose(app)
    }
  })

  test('on a remote workspace each of the three agents starts on what was set there, and a Claude and an Antigravity session closed and opened again from its row come back on it', async ({
    env
  }) => {
    test.setTimeout(300_000)
    seedSettings(env, { hintsOff: true })
    for (const agent of OTHER_AGENTS_ON_THE_MACHINE) agent.install(env)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await setDefaults(page, REMOTE_WS_NAME)
      const rows = wsRows(page, REMOTE_WS_NAME)

      await openMenu(page, page.locator('.ws-head', { hasText: REMOTE_WS_NAME }))
      await page.locator('.menu .mi', { hasText: 'New Claude session' }).click()
      const claude = await newClaudeCall(env, 0)
      expect(flagAfter(claude.argv, '--model')).toBe('opus')
      expect(flagAfter(claude.argv, '--effort')).toBe('high')

      for (const [i, agent] of OTHER_AGENTS_ON_THE_MACHINE.entries()) {
        await newSessionInWith(page, REMOTE_WS_NAME, agent.label)
        await agent.bound?.(page)
        await expect(rows).toHaveCount(i + 2, { timeout: 60_000 })
        await expect(rows.and(page.locator('.st-pending'))).toHaveCount(0, { timeout: 60_000 })
      }
      await expect.poll(() => codexCalls(env).length, { timeout: 60_000 }).toBe(1)
      const codex = codexCalls(env)[0].argv
      expect(flagAfter(codex, '-m')).toBe('gpt-6.1-sol')
      expect(codex).toContain('model_reasoning_effort="high"')
      await expect.poll(() => machineAgyCalls(env).length, { timeout: 60_000 }).toBe(1)
      expect(flagAfter(machineAgyCalls(env)[0].argv, '--model')).toBe('gemini-4-neon')
      expect(flagAfter(machineAgyCalls(env)[0].argv, '--effort')).toBe('high')

      const closeAndOpenAgain = (agent: AgentName): Promise<void> =>
        closeFromItsTabAndOpenAgainFromItsRow(
          app,
          page,
          rows.filter({ has: page.getByRole('img', { name: agent, exact: true }) })
        )
      await closeAndOpenAgain('Antigravity')
      await expect.poll(() => machineAgyCalls(env).length, { timeout: 90_000 }).toBe(2)
      const agyAgain = machineAgyCalls(env)[1].argv
      expect(agyAgain.join(' ')).toContain('--conversation=')
      expect(flagAfter(agyAgain, '--model')).toBe('gemini-4-neon')
      expect(flagAfter(agyAgain, '--effort')).toBe('high')

      await closeAndOpenAgain('Claude')
      await expect.poll(() => claudeResumes(env).length, { timeout: 90_000 }).toBe(1)
      expect(flagAfter(claudeResumes(env)[0].argv, '--model')).toBe('opus')
      expect(flagAfter(claudeResumes(env)[0].argv, '--effort')).toBe('high')
    } finally {
      await quitAndClose(app)
    }
  })
})

test('a Claude session whose thinking was changed with /effort and an Antigravity one whose model was changed with /model come back on that change after Koloft is quit and opened again, with nothing sent since, not on what they were opened with nor on the Koloft default set since', async ({
  env
}) => {
  test.setTimeout(300_000)
  installAgy(env)
  trustInAgy(env, env.workspaces.b)
  seedSettings(env, {
    hintsOff: true,
    koloftPicks: {
      claude: { model: 'opus', effort: 'low' },
      agy: { model: 'neon', effort: 'high' }
    }
  })
  let app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    await startSessionIn(page, 'ws-a', { method: 'Claude' })
    const [claude] = await waitForCalls(env, 1, 60_000)
    expect(flagAfter(claude.argv, '--effort')).toBe('low')
    await tabOf(wsRows(page, 'ws-a').first())
    await runIn(page, centerTerm(page), '/effort max')

    await newSessionInWith(page, 'ws-b', 'Antigravity')
    await agyReady(page)
    await runIn(page, centerTerm(page), 'tidy the readme')
    expect(flagAfter(agySessions(env)[0].argv, '--model')).toBe('gemini-4-neon')
    await itsFirstTurnHasEndedOnItsRow(page, await tabOf(wsRows(page, 'ws-b').first()))
    await runIn(page, centerTerm(page), '/model gemini-3.8-flash-low')

    await expect
      .poll(() => rememberedPicks(env), { timeout: 30_000 })
      .toEqual(
        expect.arrayContaining([{ effort: 'max' }, { model: 'gemini-3.8-flash', effort: 'low' }])
      )
    const setSince = {
      claude: { model: 'sonnet', effort: 'medium' },
      agy: { model: 'argon', effort: 'medium' }
    } as const
    await page.evaluate((koloftPicks) => window.api.settings.set({ koloftPicks }), setSince)
    await expect.poll(() => settingsOnDisk(env).koloftPicks).toEqual(setSince)
    await quitAndClose(app)

    app = await launchApp(env)
    await waitBooted(await app.firstWindow())
    await expect.poll(() => claudeResumes(env).length, { timeout: 60_000 }).toBe(1)
    expect(flagAfter(claudeResumes(env)[0].argv, '--model')).toBe('opus')
    expect(flagAfter(claudeResumes(env)[0].argv, '--effort')).toBe('max')
    await expect.poll(() => agySessions(env).length, { timeout: 60_000 }).toBe(2)
    const agyAgain = agySessions(env)[1].argv
    expect(agyAgain.join(' ')).toContain('--conversation=')
    expect(flagAfter(agyAgain, '--model')).toBe('gemini-3.8-flash')
    expect(flagAfter(agyAgain, '--effort')).toBe('low')
  } finally {
    await quitAndClose(app)
  }
})

// CC§3
test('a Claude session whose thinking was moved up twice with Shift+Up comes back on that level after Koloft is quit and opened again, with nothing sent since', async ({
  env
}) => {
  test.setTimeout(240_000)
  seedSettings(env, { hintsOff: true, koloftPicks: { claude: { model: 'opus', effort: 'low' } } })
  let app = await launchApp(env)
  try {
    const page = await app.firstWindow()
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    const [claude] = await waitForCalls(env, 1, 60_000)
    expect(flagAfter(claude.argv, '--effort')).toBe('low')
    await tabOf(wsRows(page, 'ws-a').first())
    await thinkingRaisedFromLowWithShiftUp(env, page, env.home, ['medium', 'high'])
    await quitAndClose(app)

    app = await launchApp(env)
    await waitBooted(await app.firstWindow())
    await expect.poll(() => claudeResumes(env).length, { timeout: 60_000 }).toBe(1)
    expect(flagAfter(claudeResumes(env)[0].argv, '--effort')).toBe('high')
  } finally {
    await quitAndClose(app)
  }
})

// CC§3
test('a remote Claude session whose thinking was moved up with Shift+Up comes back on that level when its tab is closed and it is opened again from its row', async ({
  env
}) => {
  test.setTimeout(300_000)
  seedSettings(env, { hintsOff: true, koloftPicks: { claude: { model: 'opus', effort: 'low' } } })
  const { app, page } = await launchWithRemote(env)
  try {
    await addRemoteWorkspace(page, env)
    await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
    const claude = await newClaudeCall(env, 0)
    expect(flagAfter(claude.argv, '--effort')).toBe('low')
    const row = wsRows(page, REMOTE_WS_NAME).first()
    await tabOf(row)
    await thinkingRaisedFromLowWithShiftUp(env, page, machineHome(env), ['medium'])
    await closeFromItsTabAndOpenAgainFromItsRow(app, page, row)
    await expect.poll(() => claudeResumes(env).length, { timeout: 90_000 }).toBe(1)
    expect(flagAfter(claudeResumes(env)[0].argv, '--effort')).toBe('medium')
  } finally {
    await quitAndClose(app)
  }
})

const ON_KOLOFT = 'Settings ▸ Sessions ▸ Default model'

function koloftDefault(page: Page, agent: AgentName): Locator {
  return page.getByRole('button', { name: new RegExp(`^${agent} default model: `) })
}

function openedDefault(page: Page): Locator {
  return page.locator('.set-main .set-row.child .fgrid')
}

async function openSessionsSettings(page: Page): Promise<void> {
  await openSettings(page)
  await page.locator('.set-ni', { hasText: 'Sessions' }).click()
  await expect(page.locator('.set-grp', { hasText: /^Default model$/ })).toBeVisible()
}

async function pickKoloftDefault(page: Page, agent: AgentName, chips: string[]): Promise<void> {
  await koloftDefault(page, agent).click()
  for (const chip of chips)
    await openedDefault(page)
      .locator('.chip', { hasText: exact(chip) })
      .click()
  await koloftDefault(page, agent).click()
  await expect(openedDefault(page)).toHaveCount(0)
}

function savedKoloftPicks(page: Page): Promise<unknown> {
  return page.evaluate(() => window.api.settings.get().then((s) => s.koloftPicks))
}

test.describe("Koloft's own default model of each agent, in Settings ▸ Sessions ▸ Default model: what a session starts on when its workspace's session defaults leave a part unset", () => {
  test('an owner updating from a Koloft that had no such setting finds every agent on its own; a pick there saves at once and reaches Claude from the + button, Codex from ⌘N and leaves Antigravity from ⌘P on its own; a workspace that sets only the model takes the thinking from it; an agent switched off loses its row but keeps its pick', async ({
    env
  }) => {
    test.setTimeout(300_000)
    installAll(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await openSessionsSettings(page)
      await expect(koloftDefault(page, 'Claude')).toHaveText("Claude's own")
      await expect(koloftDefault(page, 'Codex')).toHaveText("Codex's own")
      await expect(koloftDefault(page, 'Antigravity')).toHaveText("Antigravity's own")

      await pickKoloftDefault(page, 'Claude', ['Sonnet', 'Low'])
      await pickKoloftDefault(page, 'Codex', ['Sol', 'Low'])
      await expect(koloftDefault(page, 'Claude')).toHaveText('Sonnet · Low')
      await expect(koloftDefault(page, 'Codex')).toHaveText('Sol · Low')
      await expect
        .poll(() => savedKoloftPicks(page))
        .toEqual({
          claude: { model: 'sonnet', effort: 'low' },
          codex: { model: 'sol', effort: 'low' }
        })

      const codexSwitch = page.getByRole('switch', { name: 'Enable Codex', exact: true })
      await codexSwitch.click()
      await expect(koloftDefault(page, 'Codex')).toHaveCount(0)
      await expect(koloftDefault(page, 'Claude')).toHaveText('Sonnet · Low')
      await codexSwitch.click()
      await expect(koloftDefault(page, 'Codex')).toHaveText('Sol · Low')
      await closeSettings(page)

      const dlg = await openDefaults(page, 'ws-a')
      await expect(dlg.locator('.field-hint').first()).toContainText(ON_KOLOFT)
      await dlg.locator('.chip', { hasText: exact('Claude') }).click()
      const modelHint = dlg.locator('.field-hint', { hasText: /^Default = / })
      await expect(modelHint).toContainText(ON_KOLOFT)
      await expect(modelHint).toContainText('Sonnet')
      const thinkingHint = dlg.locator('.field-hint', { hasText: /^How hard Claude thinks/ })
      await expect(thinkingHint).toContainText(ON_KOLOFT)
      await expect(thinkingHint).toContainText('Low')
      await dlg.locator('.chip', { hasText: exact('Opus') }).click()
      await expect(dlg.locator('.field-hint').first()).toContainText('Claude · Opus')
      await dlg.locator('.btn-primary', { hasText: 'Save' }).click()
      await expect(dlg).toHaveCount(0)

      await page.locator('.ws-head', { hasText: 'ws-a' }).locator('.hact').click()
      const claude = await newClaudeCall(env, 0)
      expect(flagAfter(claude.argv, '--model')).toBe('opus')
      expect(flagAfter(claude.argv, '--effort')).toBe('low')

      await openPicker(app, page)
      await chooseBackend(page, 'Codex')
      await expect.poll(() => codexCalls(env).length, { timeout: 60_000 }).toBe(1)
      const codex = codexCalls(env)[0].argv
      expect(flagAfter(codex, '-m')).toBe('gpt-6.1-sol')
      expect(codex).toContain('model_reasoning_effort="low"')

      await askAgy(app, page, '@ws-a tidy the readme')
      await expect.poll(() => agySessions(env).length, { timeout: 60_000 }).toBe(1)
      const agy = agySessions(env)[0].argv
      expect(agy).not.toContain('--model')
      expect(agy).not.toContain('--effort')
    } finally {
      await quitAndClose(app)
    }
  })

  test('an owner whose settings hold the Opus · High an earlier Koloft filled in still finds it there; set back to its own it stays so after a restart, and Claude then starts with no model and no thinking named', async ({
    env
  }) => {
    test.setTimeout(180_000)
    seedSettings(env, {
      hintsOff: true,
      koloftPicks: { claude: { model: 'opus', effort: 'high' } }
    })
    const first = await launchApp(env)
    try {
      const page = await first.firstWindow()
      await waitBooted(page)
      await openSessionsSettings(page)
      await expect(koloftDefault(page, 'Claude')).toHaveText('Opus · High')
      await pickKoloftDefault(page, 'Claude', ['Default', 'Same as usual'])
      await expect(koloftDefault(page, 'Claude')).toHaveText("Claude's own")
      await expect.poll(() => settingsOnDisk(env).koloftPicks).toEqual({})
    } finally {
      await quitAndClose(first)
    }

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await openSessionsSettings(page)
      await expect(koloftDefault(page, 'Claude')).toHaveText("Claude's own")
      await closeSettings(page)
      await page.locator('.ws-head', { hasText: 'ws-a' }).locator('.hact').click()
      const claude = await newClaudeCall(env, 0)
      expect(claude.argv).not.toContain('--model')
      expect(claude.argv).not.toContain('--effort')
    } finally {
      await quitAndClose(app)
    }
  })

  test('a scheduled job left on Default in a workspace with no session defaults runs on Koloft’s model and thinking; one with a model of its own keeps it and takes only the thinking', async ({
    env
  }) => {
    test.setTimeout(180_000)
    seedSettings(env, {
      hintsOff: true,
      koloftPicks: { claude: { model: 'sonnet', effort: 'low' } }
    })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
      await page.locator('.menu .mi', { hasText: 'Scheduled jobs…' }).click()
      const dlg = page.locator('.modal.cronjobs')
      for (const job of [
        { name: 'Plain', model: undefined },
        { name: 'Own', model: 'Opus' }
      ]) {
        await dlg.locator('button.mini', { hasText: 'New job' }).click()
        await dlg.locator('input[aria-label="Name"]').fill(job.name)
        await dlg.locator('[aria-label="What to run"]').fill(`/${job.name.toLowerCase()}`)
        await dlg.locator('input[aria-label="at"]').fill('21:00')
        if (job.model) await dlg.locator('.chip', { hasText: exact(job.model) }).click()
        await dlg.locator('.modal-foot .btn-primary').click()
        await expect(dlg.locator('.fgrid')).toHaveCount(0)
        const before = readCalls(env).length
        await dlg
          .locator('.job-row', { hasText: job.name })
          .locator('button.mini', { hasText: 'Run now' })
          .click()
        await newClaudeCall(env, before)
      }
      const byTask = (t: string): ClaudeCall => readCalls(env).find((c) => c.firstPrompt === t)!
      expect(flagAfter(byTask('/plain').argv, '--model')).toBe('sonnet')
      expect(flagAfter(byTask('/plain').argv, '--effort')).toBe('low')
      expect(flagAfter(byTask('/own').argv, '--model')).toBe('opus')
      expect(flagAfter(byTask('/own').argv, '--effort')).toBe('low')
    } finally {
      await quitAndClose(app)
    }
  })

  test("on a remote workspace with no session defaults, Claude and Codex start on this Mac's Koloft default; Antigravity's Carbon, which no account has, opens no session and a notice that stays says so, its Pick again opening that default", async ({
    env
  }) => {
    test.setTimeout(300_000)
    seedSettings(env, {
      hintsOff: true,
      koloftPicks: {
        claude: { model: 'sonnet', effort: 'low' },
        codex: { model: 'sol', effort: 'low' },
        agy: { model: 'carbon', effort: 'high' }
      }
    })
    for (const agent of OTHER_AGENTS_ON_THE_MACHINE) agent.install(env)
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      const rows = wsRows(page, REMOTE_WS_NAME)

      await openMenu(page, page.locator('.ws-head', { hasText: REMOTE_WS_NAME }))
      await page.locator('.menu .mi', { hasText: 'New Claude session' }).click()
      const claude = await newClaudeCall(env, 0)
      expect(flagAfter(claude.argv, '--model')).toBe('sonnet')
      expect(flagAfter(claude.argv, '--effort')).toBe('low')

      await newSessionInWith(page, REMOTE_WS_NAME, 'Codex')
      await expect(rows).toHaveCount(2, { timeout: 60_000 })
      await expect(rows.and(page.locator('.st-pending'))).toHaveCount(0, { timeout: 60_000 })
      await expect.poll(() => codexCalls(env).length, { timeout: 60_000 }).toBe(1)
      const codex = codexCalls(env)[0].argv
      expect(flagAfter(codex, '-m')).toBe('gpt-6.1-sol')
      expect(codex).toContain('model_reasoning_effort="low"')

      await newSessionInWith(page, REMOTE_WS_NAME, 'Antigravity')
      const notice = page.locator('.toast.notice')
      await expect(
        notice.locator('.toast-msg', {
          hasText: 'No Antigravity account has Carbon (set in: Koloft settings)'
        })
      ).toBeVisible({ timeout: 60_000 })
      await expect(rows).toHaveCount(2)
      expect(machineAgyCalls(env).filter((c) => c.argv.includes('--model'))).toEqual([])
      await notice.getByRole('button', { name: 'Pick again' }).click()
      await expect(notice).toHaveCount(0)
      await expect(koloftDefault(page, 'Antigravity')).toHaveAttribute('aria-expanded', 'true')
      await expect(koloftDefault(page, 'Antigravity')).toHaveClass(/\bdanger\b/)
    } finally {
      await quitAndClose(app)
    }
  })
})

function agySessions(env: E2EEnv): { argv: string[] }[] {
  return agyCalls(env).filter(
    (c) => !c.argv.includes('-p') && !c.argv.includes('--version') && !c.argv.includes('models')
  )
}

async function askAgy(app: ElectronApplication, page: Page, text: string): Promise<void> {
  await page.evaluate(() =>
    window.api.settings.set({
      sessionMethods: {
        defaultBackend: 'agy',
        enabled: { claude: true, codex: true, agy: true }
      }
    })
  )
  await askPalette(app, page, text)
}

async function askPalette(app: ElectronApplication, page: Page, text: string): Promise<void> {
  await sendShortcut(app, 'shortcut:command-palette')
  const box = page.locator('.modal.palette').getByRole('textbox', { name: 'Ask or jump' })
  await expect(box).toBeFocused()
  await box.fill(text)
  await box.press('Enter')
}
