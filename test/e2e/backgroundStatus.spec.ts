import fs from 'fs'
import path from 'path'
import type { Locator, Page, TestInfo } from '@playwright/test'
import { test, expect, launchApp, pendingAttention, quitAndClose } from './helpers/app'
import { ONLY_WAITING_CHECKED_EVERY_MS } from '../../src/plugins/sessions/main/onlyWaiting'
import {
  centerTerm,
  crashesAndOpensAgain,
  oneStillRunning,
  outputOfTheOneBackgroundCommand,
  pidsStillWritingTheBackgroundCommand,
  runIn,
  sessionInRow,
  startSessionIn,
  untilTheRowHoldsANewSession,
  waitBooted
} from './helpers/p1'

const SLOW_BACKGROUND_RUN_WORTH_A_DUMP_MS = 20_000
const DRAIN_MAY_LAND_ON_THE_26S_BACKSTOP_MS = 60_000
const QUIET_WINDOW_LONGER_THAN_HALF_THE_5S_SCAN_MS = 6_000
const ONLY_WAITS_MS = 2 * QUIET_WINDOW_LONGER_THAN_HALF_THE_5S_SCAN_MS
const OUTLASTS_THE_CASE_MS = 150_000
const SILENCE_CAP_MS = 4_000
const PAST_THE_CAP_AND_TWO_5S_SCANS_MS = 14_000

interface Step {
  name: string
  at: number
}

function stamp(steps: Step[], name: string): void {
  steps.push({ name, at: Date.now() })
}

async function dumpState(page: Page, steps: Step[], info: TestInfo, home: string): Promise<void> {
  const out: string[] = []
  const t0 = steps[0]?.at ?? Date.now()
  steps.forEach((s, i) => {
    const prev = i === 0 ? t0 : steps[i - 1].at
    out.push(`+${s.at - t0}ms (this step ${s.at - prev}ms) ${s.name}`)
  })
  try {
    const rows = await page.locator('.ws .ws-tab').evaluateAll((els) => els.map((e) => e.className))
    out.push(`rows: ${JSON.stringify(rows)}`)
    out.push(`attention: ${JSON.stringify(await pendingAttention(page))}`)
    const term = await page.evaluate(() => {
      const seam = (
        window as unknown as {
          __koloftTerms?: Record<
            string,
            {
              buffer: {
                active: {
                  length: number
                  getLine(i: number): { translateToString(t?: boolean): string } | undefined
                }
              }
            }
          >
        }
      ).__koloftTerms
      if (!seam) return '<no terminal seam>'
      const seen: string[] = []
      for (const one of Object.values(seam)) {
        const b = one.buffer.active
        for (let i = 0; i < b.length; i++) {
          const l = b.getLine(i)?.translateToString(true) ?? ''
          if (l.trim()) seen.push(l)
        }
      }
      return seen.slice(-12).join('\n')
    })
    out.push(`terminal tail:\n${term}`)
    const projects = `${home}/.claude/projects`
    const sizes: string[] = []
    const walk = (dir: string): void => {
      for (const n of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
        const full = `${dir}/${n}`
        if (fs.statSync(full).isDirectory()) walk(full)
        else if (n.endsWith('.jsonl'))
          sizes.push(`${fs.statSync(full).size}b ${full.slice(projects.length)}`)
      }
    }
    walk(projects)
    out.push(`transcripts:\n${sizes.join('\n')}`)
  } catch (e) {
    out.push(`(state read failed: ${String(e).slice(0, 200)})`)
  }
  const fileSinceListReporterDropsAttachments = info.outputPath('session-state.txt')
  fs.writeFileSync(fileSinceListReporterDropsAttachments, out.join('\n'))
  await info.attach('session-state', {
    path: fileSinceListReporterDropsAttachments,
    contentType: 'text/plain'
  })
}

const workingLampWithRunningMarker = (page: Page) =>
  oneStillRunning(page.locator('.ws .ws-tab.st-working.st-bg-run'))

async function expectWorkingLampAndRunningThroughTheFixtures5sBackgroundWindow(
  page: Page
): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await page.waitForTimeout(700)
    await expect(page.locator('.ws .ws-tab.st-working:not(.st-bg-run)')).toHaveCount(0)
    expect(await pendingAttention(page)).toHaveLength(0)
    await expect(workingLampWithRunningMarker(page)).toBeVisible()
  }
}

async function expectDrainedThenTurnDone(page: Page, timeout: number): Promise<void> {
  await expect(page.locator('.ws .ws-tab .ws-tab-parked')).toHaveCount(0, { timeout })
  await expect(page.locator('.ws .ws-tab.st-waiting')).toBeVisible()
  await expect(page.locator('.ws .ws-tab.st-bg-run')).toHaveCount(0)
  await expect
    .poll(() => pendingAttention(page), { timeout: 10_000 })
    .toMatchObject([{ kind: 'turn-done' }])
}

test.describe('background work (subagents, shells, CC-reported tasks) after the turn ends: the lamp breathes as working with a ↻ marker, and turn-done waits until it drains', () => {
  test('background subagent work shows the working lamp with ↻, with no turn-done attention, until it drains', async ({
    page,
    env
  }) => {
    test.setTimeout(120_000)
    const steps: Step[] = []
    stamp(steps, 'start')
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    stamp(steps, 'claude launched')

    await expect(page.locator('.ws .ws-tab.st-waiting')).toBeVisible({ timeout: 25_000 })
    stamp(steps, 'startup turn rested')

    await runIn(page, centerTerm(page), '/bg-work')
    await expect(workingLampWithRunningMarker(page)).toBeVisible({ timeout: 15_000 })
    stamp(steps, 'running marker up')

    await expectWorkingLampAndRunningThroughTheFixtures5sBackgroundWindow(page)

    stamp(steps, 'sampling done')
    try {
      await expectDrainedThenTurnDone(page, DRAIN_MAY_LAND_ON_THE_26S_BACKSTOP_MS)
      stamp(steps, 'drained, turn-done pending')
    } catch (e) {
      stamp(steps, 'GAVE UP waiting for the work to drain')
      await dumpState(page, steps, test.info(), env.home)
      throw e
    }
    if (steps[steps.length - 1].at - steps[0].at > SLOW_BACKGROUND_RUN_WORTH_A_DUMP_MS) {
      await dumpState(page, steps, test.info(), env.home)
    }
  })

  test('a background shell the Stop lists shows the working lamp with ↻ while the OS still sees its process, until it drains', async ({
    page
  }) => {
    test.setTimeout(120_000)
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')

    await expect(page.locator('.ws .ws-tab.st-waiting')).toBeVisible({ timeout: 25_000 })

    await runIn(page, centerTerm(page), '/bg-shell')
    await expect(workingLampWithRunningMarker(page)).toBeVisible({ timeout: 15_000 })

    await expectWorkingLampAndRunningThroughTheFixtures5sBackgroundWindow(page)

    await expectDrainedThenTurnDone(page, 30_000)
  })

  // CC§8
  test('a background command that sends its output to a file with exec, so that Koloft finds no process of it, shows the working lamp with ↻ past the silence cap, and as long again after a /clear and then a crash of Koloft, until Claude says in the new conversation, before its first turn, that it was stopped', async ({
    env
  }) => {
    test.setTimeout(180_000)
    env.launchEnv.KOLOFT_BG_SILENCE_MS = String(SILENCE_CAP_MS)
    fs.writeFileSync(path.join(env.home, 'fake-claude-bg-ms'), String(OUTLASTS_THE_CASE_MS))
    let app = await launchApp(env)
    try {
      let page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')
      await expect(page.locator('.ws .ws-tab.st-waiting')).toBeVisible({ timeout: 25_000 })

      await runIn(page, centerTerm(page), '/bg-shell exec to a file')
      const isRunning = (timeout: number): Promise<void> =>
        expect(workingLampWithRunningMarker(page)).toBeVisible({ timeout })
      await isRunning(15_000)
      expect(pidsStillWritingTheBackgroundCommand(env.home)).toBe('')
      const expectItStaysRunningPastTheCap = async (): Promise<void> => {
        const seenFrom = Date.now()
        while (Date.now() - seenFrom < PAST_THE_CAP_AND_TWO_5S_SCANS_MS) {
          await isRunning(1)
          await page.waitForTimeout(500)
        }
      }
      await expectItStaysRunningPastTheCap()
      await workingLampWithRunningMarker(page).click()
      const card = page.locator('.tbu-pop.parked')
      await expect(card).toContainText('Turn done · still running')
      await expect(card).toContainText(/command · exec sleep \d+ > run\.log 2>&1 · working/)
      await page.keyboard.press('Escape')

      const tabId = await page.locator('.ws .ws-tab.st-working').getAttribute('data-tab-id')
      const row = page.locator(`.ws .ws-tab[data-tab-id="${tabId}"]`)
      const before = await sessionInRow(page, row)
      await runIn(page, centerTerm(page), '/clear')
      await untilTheRowHoldsANewSession(page, row, before)
      await expectItStaysRunningPastTheCap()

      ;({ app, page } = await crashesAndOpensAgain(app, env))
      await isRunning(30_000)
      await expectItStaysRunningPastTheCap()

      await runIn(page, centerTerm(page), '/tasks x')
      await expectDrainedThenTurnDone(page, 15_000)
    } finally {
      await quitAndClose(app)
    }
  })

  test('a background command that only waits, quiet past the mark, holds the turn until Koloft tells the session once to check it; what the session keeps is parked: the dot rests and the ⏸ card says how long it has been quiet, also after a crash of Koloft, which does not tell it again', async ({
    env
  }) => {
    test.setTimeout(180_000)
    env.launchEnv.KOLOFT_SERVER_QUIET_MS = String(QUIET_WINDOW_LONGER_THAN_HALF_THE_5S_SCAN_MS)
    env.launchEnv.KOLOFT_ONLY_WAITS_MS = String(ONLY_WAITS_MS)
    fs.writeFileSync(path.join(env.home, 'fake-claude-bg-ms'), String(OUTLASTS_THE_CASE_MS))
    const peer = path.join(env.home, 'fake-claude-peer.jsonl')
    const timesTold = (): number =>
      fs.existsSync(peer)
        ? fs.readFileSync(peer, 'utf8').split('These background commands').length - 1
        : 0
    let app = await launchApp(env)
    try {
      let page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')
      await expect(page.locator('.ws .ws-tab.st-waiting')).toBeVisible({ timeout: 25_000 })

      await runIn(page, centerTerm(page), '/bg-shell')
      await expect(workingLampWithRunningMarker(page)).toBeVisible({ timeout: 15_000 })
      expect(timesTold()).toBe(0)

      await expect.poll(timesTold, { timeout: 60_000 }).toBe(1)
      const taskId = path.basename(outputOfTheOneBackgroundCommand(env.home), '.output')
      expect(fs.readFileSync(peer, 'utf8')).toContain(`- ${taskId} · npm test`)
      const badge = (): Locator => page.locator('.ws .ws-tab .ws-tab-parked')
      await expect(badge()).toHaveText('⏸ 1', { timeout: 15_000 })
      await expect(page.locator('.ws .ws-tab.st-waiting')).toBeVisible({ timeout: 15_000 })
      await badge().click()
      const card = (): Locator => page.locator('.tbu-pop.parked')
      await expect(card()).toContainText('waiting · npm test · quiet <1m')
      await expect(card()).toContainText('These commands only wait. Stop any you no longer need.')
      await page.keyboard.press('Escape')

      await page.waitForTimeout(ONLY_WAITING_CHECKED_EVERY_MS * 2)
      expect(timesTold()).toBe(1)
      await expect(page.locator('.ws .ws-tab.st-waiting')).toBeVisible()

      ;({ app, page } = await crashesAndOpensAgain(app, env))
      await expect(badge()).toHaveText('⏸ 1', { timeout: 30_000 })
      const seenFrom = Date.now()
      while (Date.now() - seenFrom < ONLY_WAITS_MS + ONLY_WAITING_CHECKED_EVERY_MS) {
        await expect(page.locator('.ws .ws-tab.st-waiting')).toBeVisible({ timeout: 1 })
        await expect(badge()).toHaveText('⏸ 1', { timeout: 1 })
        await page.waitForTimeout(500)
      }
      expect(timesTold()).toBe(1)

      expect(pidsStillWritingTheBackgroundCommand(env.home)).not.toBe('')
      await badge().click()
      await card().getByRole('button', { name: 'Stop npm test' }).click()
      await expect(badge()).toHaveCount(0, { timeout: 15_000 })
      expect(pidsStillWritingTheBackgroundCommand(env.home)).toBe('')
    } finally {
      await quitAndClose(app)
    }
  })

  // CC§8
  test('a turn-end whose Stop payload reports its own live background_tasks shows the working lamp with ↻ naming the task, with no ack on disk', async ({
    page
  }) => {
    test.setTimeout(120_000)
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')

    await expect(page.locator('.ws .ws-tab.st-waiting')).toBeVisible({ timeout: 25_000 })

    await runIn(page, centerTerm(page), '/bg-reported')
    await expect(workingLampWithRunningMarker(page)).toBeVisible({ timeout: 15_000 })
    await workingLampWithRunningMarker(page).click()
    const card = page.locator('.tbu-pop.parked')
    await expect(card).toContainText('Turn done · still running')
    await expect(card).toContainText('agent · subagent · working')
    await page.keyboard.press('Escape')
    await expect(card).toHaveCount(0)

    await expectWorkingLampAndRunningThroughTheFixtures5sBackgroundWindow(page)

    await expectDrainedThenTurnDone(page, 30_000)
  })

  // CC§8
  for (const [line, reportedAs] of [
    ['/bg-monitor', 'a shell, as up to 2.1.328'],
    ['/bg-monitor 2.1.329', 'a monitor, as since 2.1.329']
  ]) {
    test(`a Monitor left running, reported as ${reportedAs}, is parked: the dot rests, the row shows a ⏸ badge whose click opens its card, not the row menu, and the turn that left it leaves no mark`, async ({
      page
    }) => {
      test.setTimeout(120_000)
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')

      await expect(page.locator('.ws .ws-tab.st-waiting')).toBeVisible({ timeout: 25_000 })

      await runIn(page, centerTerm(page), line)
      const badge = page.locator('.ws .ws-tab .ws-tab-parked')
      await expect(badge).toHaveText('⏸ 1', { timeout: 15_000 })
      await badge.click()
      const card = page.locator('.tbu-pop.parked')
      await expect(card).toContainText('monitor · tail -f bot.log')
      await expect(card).toContainText('ctrl+b')
      await expect(page.locator('.menu')).toHaveCount(0)
      await page.keyboard.press('Escape')
      await expect(card).toHaveCount(0)
      await expect(page.locator('.ws .ws-tab.st-waiting')).toBeVisible({ timeout: 15_000 })
      expect(await pendingAttention(page)).toEqual([])
    })
  }

  // CC§8
  test('a wakeup Claude scheduled for itself (a /loop) is parked as its schedule and prompt, the turn that left it leaves no mark, and the badge goes once a turn-end lists none', async ({
    page
  }) => {
    test.setTimeout(120_000)
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    await expect(page.locator('.ws .ws-tab.st-waiting')).toBeVisible({ timeout: 25_000 })

    await runIn(page, centerTerm(page), '/loop check the build')
    const badge = page.locator('.ws .ws-tab .ws-tab-parked')
    await expect(badge).toHaveText('⏸ 1', { timeout: 15_000 })
    await badge.click()
    const card = page.locator('.tbu-pop.parked')
    await expect(card).toContainText('monitor · Once (4 15 * * *): /loop check the build')
    await page.keyboard.press('Escape')
    await expect(card).toHaveCount(0)
    await expect(page.locator('.ws .ws-tab.st-waiting')).toBeVisible()
    expect(await pendingAttention(page)).toEqual([])

    await runIn(page, centerTerm(page), '/loop-stop')
    await expect(badge).toHaveCount(0, { timeout: 15_000 })
  })

  // CC§8
  test('a Monitor a plugin started, known only by its event notices, is parked too, so the turn that left it ends with no mark and no Assist asked', async ({
    page
  }) => {
    test.setTimeout(120_000)
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')

    await expect(page.locator('.ws .ws-tab.st-waiting')).toBeVisible({ timeout: 25_000 })

    await runIn(page, centerTerm(page), '/bg-plugin-monitor')
    await expect(page.locator('.ws .ws-tab .ws-tab-parked')).toHaveText('⏸ 1', { timeout: 15_000 })
    await expect(page.locator('.ws .ws-tab.st-waiting')).toBeVisible({ timeout: 15_000 })
    expect(await pendingAttention(page)).toEqual([])
  })
})
