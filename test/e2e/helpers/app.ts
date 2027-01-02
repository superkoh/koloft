import {
  test as base,
  expect,
  type ElectronApplication,
  type Locator,
  type Page,
  type TestInfo
} from '@playwright/test'
import { _electron as electron } from 'playwright'
import fs from 'fs'
import path from 'path'
import { setupE2EEnv, type E2EEnv } from './env'
import { CH } from '../../../src/shared/ipcChannels'
import type { AttentionEvent, OsOutletsSeenByTests } from '../../../src/shared/types'

const REPO_ROOT = path.join(__dirname, '..', '..', '..')
export const MAIN_ENTRY = path.join(REPO_ROOT, 'out', 'main', 'index.js')

interface Fixtures {
  env: E2EEnv
  app: ElectronApplication
  page: Page
}

export const test = base.extend<Fixtures>({
  env: async ({}, use, testInfo) => {
    const env = setupE2EEnv()
    await use(env)
    if (testInfo.status !== testInfo.expectedStatus) keepWhatTheFakesWrote(env, testInfo)
    env.cleanup()
  },
  app: async ({ env }, use) => {
    const app = await launchApp(env)
    await use(app)
    await quitAndClose(app)
  },
  page: async ({ app }, use) => {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await use(page)
  }
})

export { expect }

const A_FAKES_LOG = /^fake-.+\.jsonl$/
const WHAT_MAIN_PRINTED = 'main-process.log'
const WHY_A_STOPPED_SESSION_WAS_TOLD_OR_NOT = 'nudges.log'

function keepWhatTheFakesWrote(env: E2EEnv, testInfo: TestInfo): void {
  const mainLog = path.join(env.home, WHAT_MAIN_PRINTED)
  if (fs.existsSync(mainLog)) fs.copyFileSync(mainLog, testInfo.outputPath(WHAT_MAIN_PRINTED))
  const nudges = path.join(env.userData, WHY_A_STOPPED_SESSION_WAS_TOLD_OR_NOT)
  if (fs.existsSync(nudges)) fs.copyFileSync(nudges, testInfo.outputPath(path.basename(nudges)))
  const sshLog = path.join(env.home, 'fake-ssh', 'log')
  if (fs.existsSync(sshLog)) fs.copyFileSync(sshLog, testInfo.outputPath('fake-ssh-log.jsonl'))
  const machine = path.join(env.home, 'fake-ssh', 'machine')
  for (const [home, prefix] of [
    [env.home, ''],
    [machine, 'machine-']
  ] as const) {
    if (!fs.existsSync(home)) continue
    for (const name of fs.readdirSync(home))
      if (A_FAKES_LOG.test(name))
        fs.copyFileSync(path.join(home, name), testInfo.outputPath(prefix + name))
  }
}

export async function quitAndClose(app: ElectronApplication): Promise<void> {
  await app.close().catch(() => {})
}

async function stopAllAndQuit(app: ElectronApplication): Promise<void> {
  const win = app.windows()[0]
  if (win) {
    const exitedArmedBeforeApprovalSinceMainQuitsInsideIt = app
      .waitForEvent('close', { timeout: 15_000 })
      .catch(() => {})
    const approved = await win
      .evaluate(() => window.api.app.approveQuit(false))
      .catch(() => approveQuitFromMain(app))
      .then(() => true)
      .catch(() => false)
    // ADR-0021
    if (approved) await exitedArmedBeforeApprovalSinceMainQuitsInsideIt
  }
}

function approveQuitFromMain(app: ElectronApplication): Promise<void> {
  return app.evaluate(({ ipcMain }, channel) => {
    setImmediate(() => ipcMain.emit(channel, {}, false))
  }, CH.app.quitApproved)
}

export async function launchApp(
  env: E2EEnv,
  { preloadInMain }: { preloadInMain?: string } = {}
): Promise<ElectronApplication> {
  if (!fs.existsSync(MAIN_ENTRY)) {
    throw new Error(`${MAIN_ENTRY} not found — run \`npm run build\` before test:e2e`)
  }
  const app = await electron.launch({
    // PLATFORM§4
    args: [
      ...(preloadInMain ? ['-r', preloadInMain] : []),
      MAIN_ENTRY,
      `--user-data-dir=${env.userData}`,
      ...(env.extraArgs ?? [])
    ],
    cwd: REPO_ROOT,
    env: env.launchEnv as Record<string, string>
  })
  const mainLog = path.join(env.home, WHAT_MAIN_PRINTED)
  const keep = (chunk: Buffer): void => {
    try {
      fs.appendFileSync(mainLog, chunk)
    } catch {}
  }
  app.process().stdout?.on('data', keep)
  app.process().stderr?.on('data', keep)
  const close = app.close.bind(app)
  app.close = async () => {
    await stopAllAndQuit(app)
    await close()
  }
  return app
}

export async function expectNoToastAtAnyMomentOfAWindow(
  page: Page,
  toast: Locator = page.locator('.toast')
): Promise<void> {
  for (let i = 0; i < 8; i++) {
    expect(await toast.count()).toBe(0)
    await page.waitForTimeout(200)
  }
}

export async function everyDialogAndToastFromNowOn(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const shown = new Set<string>()
    const w = window as unknown as { dialogsAndToastsShown: Set<string> }
    w.dialogsAndToastsShown = shown
    new MutationObserver(() => {
      for (const el of document.querySelectorAll('.modal, .toast-msg'))
        shown.add(el.textContent ?? '')
    }).observe(document.body, { childList: true, subtree: true, characterData: true })
  })
  return () =>
    page.evaluate(() => [
      ...(window as unknown as { dialogsAndToastsShown: Set<string> }).dialogsAndToastsShown
    ])
}

export async function fillsItsTrack(bar: Locator): Promise<boolean> {
  return bar.evaluate(
    (el) => Math.abs(el.getBoundingClientRect().width - el.parentElement!.clientWidth) < 1
  )
}

export async function pendingAttention(page: Page): Promise<AttentionEvent[]> {
  return page.evaluate(() => window.api.attention.list())
}

export async function osOutlets(app: ElectronApplication): Promise<OsOutletsSeenByTests> {
  return app.evaluate(
    () => (globalThis as { __koloftOsOutlets?: OsOutletsSeenByTests }).__koloftOsOutlets!
  )
}

export async function clickOsNotification(
  app: ElectronApplication,
  title: string
): Promise<boolean> {
  return app.evaluate(
    (_electron, targetTitle) =>
      (
        globalThis as { __koloftClickOsNotification?: (t: string) => boolean }
      ).__koloftClickOsNotification?.(targetTitle) ?? false,
    title
  )
}

export async function triggerRestart(app: ElectronApplication, times = 1): Promise<void> {
  await app.evaluate(({ Menu }, count) => {
    for (let i = 0; i < count; i++) {
      const item = Menu.getApplicationMenu()?.getMenuItemById('restart-session')
      if (!item) throw new Error('no application-menu item with id "restart-session"')
      item.click()
    }
  }, times)
}

export function ownerIsAtTheMac(env: E2EEnv): void {
  fs.writeFileSync(env.launchEnv.KOLOFT_TEST_PRESENCE_FILE!, 'active')
}

export async function ownerWatchesTheWindow(app: ElectronApplication, env: E2EEnv): Promise<void> {
  ownerIsAtTheMac(env)
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.isFocused = () => true
    win.emit('focus')
  })
}

// PLATFORM§60
export async function ownerMovesTheMouseInTheWindowStillInFront(
  app: ElectronApplication,
  page: Page,
  env: E2EEnv
): Promise<void> {
  await app.evaluate(({ BrowserWindow, powerMonitor }) => {
    BrowserWindow.getAllWindows()[0].isFocused = () => true
    powerMonitor.emit('lock-screen')
    powerMonitor.getSystemIdleTime = () => 0
  })
  ownerIsAtTheMac(env)
  const { width, height } = await page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight
  }))
  await page.mouse.move(width / 2, height / 2)
}

export async function ownerLooksAway(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.isFocused = () => false
    win.emit('blur')
  })
}

export async function runInTerminal(page: Page, cmd: string): Promise<void> {
  const term = page.locator('.term-wrap:visible .xterm').first()
  await term.click()
  await page.keyboard.type(cmd)
  await page.keyboard.press('Enter')
}

// PLATFORM§2
export function withOpenPath(env: E2EEnv, cmd: string): string {
  return `export PATH="${env.shimDir}:${env.fakeBin}:$PATH"; hash -r; ${cmd}`
}
