import fs from 'fs'
import path from 'path'
import type { Locator, Page } from '@playwright/test'
import { test, expect, launchApp } from './helpers/app'
import {
  sendShortcut,
  snap,
  startSessionIn,
  waitBooted,
  workspaceNames,
  wsRows
} from './helpers/p1'
import { answerFileDialog, pendingFileDialogAnswers } from './helpers/workbench'

const head = (page: Page, wsName: string): Locator => page.locator('.ws-head', { hasText: wsName })

type NotingWindow = Window & { foldersShown: string[] }

const noteEveryFolderTheCentreShows = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const noted: string[] = []
    ;(window as unknown as NotingWindow).foldersShown = noted
    const note = (): void => {
      const name = document.querySelector('.w-empty .big')?.textContent ?? 'none'
      if (name !== noted[noted.length - 1]) noted.push(name)
    }
    note()
    new MutationObserver(note).observe(document.body, {
      childList: true,
      characterData: true,
      subtree: true
    })
  })

const foldersTheCentreShowed = (page: Page): Promise<string[]> =>
  page.evaluate(() => (window as unknown as NotingWindow).foldersShown)

test.describe('Picking a workspace: its head picks it and shows its welcome panel, running sessions keep running, and folding moved to the folder icon', () => {
  test('N11: clicking a workspace head picks it and the centre shows its welcome panel', async ({
    env
  }) => {
    test.setTimeout(120_000)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)

      const panel = page.locator('.w-empty')
      await expect(panel.locator('.big')).toHaveText('ws-a', { timeout: 20_000 })
      await expect(head(page, 'ws-b')).not.toHaveClass(/\bactive\b/)

      await head(page, 'ws-b').locator('.ws-name').click()

      await expect(head(page, 'ws-b')).toHaveClass(/\bactive\b/)
      await expect(head(page, 'ws-a')).not.toHaveClass(/\bactive\b/)
      await expect(panel.locator('.big')).toHaveText('ws-b')
      await expect(panel.locator('.quiet').first()).toHaveText('No running session')
      await snap(page, 'N11')
    } finally {
      await app.close().catch(() => {})
    }
  })

  test('N12: picking another workspace leaves the running session mounted, and going back restores it', async ({
    env
  }) => {
    test.setTimeout(240_000)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')

      const rowA = wsRows(page, 'ws-a').first()
      await expect(rowA).toHaveClass(/\bactive\b/)
      const terms = page.locator('.term-wrap')
      await expect(terms).toHaveCount(1)
      await expect(page.locator('.w-empty')).toHaveCount(0)

      await head(page, 'ws-b').locator('.ws-name').click()
      const panel = page.locator('.w-empty')
      await expect(panel.locator('.big')).toHaveText('ws-b')
      await expect(head(page, 'ws-b')).toHaveClass(/\bactive\b/)
      await expect(rowA).not.toHaveClass(/\bactive\b/)
      await expect(terms).toHaveCount(1)

      await rowA.click()
      await expect(rowA).toHaveClass(/\bactive\b/)
      await expect(head(page, 'ws-b')).not.toHaveClass(/\bactive\b/)
      await expect(page.locator('.w-empty')).toHaveCount(0)
      await expect(terms).toHaveCount(1)
      await snap(page, 'N12')
    } finally {
      await app.close().catch(() => {})
    }
  })

  test('N13: the folder icon folds the group and never changes the pick', async ({ env }) => {
    test.setTimeout(240_000)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)
      await startSessionIn(page, 'ws-a')

      const rowA = wsRows(page, 'ws-a').first()
      await expect(rowA).toHaveClass(/\bactive\b/)
      const group = page
        .locator('.ws')
        .filter({ has: head(page, 'ws-a') })
        .locator('.ws-tabs')
      await expect(group).toHaveCount(1)

      const fico = head(page, 'ws-a').locator('.fico')
      await fico.click()
      await expect(group).toHaveCount(0)
      await expect(head(page, 'ws-a')).not.toHaveClass(/\bactive\b/)
      await expect(page.locator('.w-empty')).toHaveCount(0)

      await fico.click()
      await expect(group).toHaveCount(1)
      await expect(rowA).toHaveClass(/\bactive\b/)
      await expect(head(page, 'ws-a')).not.toHaveClass(/\bactive\b/)
      await snap(page, 'N13')
    } finally {
      await app.close().catch(() => {})
    }
  })

  test('N14: a folder added with ⇧⌘O is picked and shows in the centre as it turns up, with no other folder in between, and adding a listed folder moves nothing', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(120_000)
    await waitBooted(page)
    await head(page, 'ws-b').locator('.ws-name').click()
    const shown = page.locator('.w-empty .big')
    await expect(shown).toHaveText('ws-b')
    await noteEveryFolderTheCentreShows(page)

    const added = path.join(env.home, 'ws-new')
    fs.mkdirSync(added)
    answerFileDialog(env, env.workspaces.a, added)
    await sendShortcut(app, 'shortcut:add-workspace')
    await expect.poll(() => pendingFileDialogAnswers(env)).toEqual([added])
    await sendShortcut(app, 'shortcut:add-workspace')

    await expect(head(page, 'ws-new')).toHaveClass(/\bactive\b/, { timeout: 20_000 })
    await expect(shown).toHaveText('ws-new')
    await expect(page.locator('.ws-head.active')).toHaveCount(1)
    expect(await foldersTheCentreShowed(page)).toEqual(['ws-b', 'ws-new'])
    expect((await workspaceNames(page)).sort()).toEqual(['ws-a', 'ws-b', 'ws-new'])
    await snap(page, 'N14')
  })

  test('+ > Local folder… says so in a toast when macOS cannot make its file dialog, and adds the picked folder once it can', async ({
    env
  }) => {
    test.setTimeout(120_000)
    env.launchEnv.KOLOFT_FILE_DIALOG_FILE = ''
    const added = path.join(env.home, 'ws-new')
    fs.mkdirSync(added)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      // PLATFORM§109
      await app.evaluate(({ dialog }) => {
        dialog.showOpenDialog = () => new Promise(() => {})
      })
      const addLocalFolder = async (): Promise<void> => {
        await page.locator('.tb-ico[aria-label="Add workspace"]').click()
        await page.locator('.menu .mi', { hasText: 'Local folder' }).click()
      }

      await addLocalFolder()
      await expect(page.locator('.toast-msg')).toHaveText(
        'macOS could not open the file dialog. Restart the Mac and try again.'
      )
      await page
        .locator('.toast')
        .evaluate((toast) =>
          Promise.all(toast.getAnimations().map((a) => a.finished)).then(() => {})
        )
      await snap(page, 'N15')
      expect((await workspaceNames(page)).sort()).toEqual(['ws-a', 'ws-b'])

      await app.evaluate(({ BrowserWindow, dialog }, folder) => {
        dialog.showOpenDialog = () => {
          const win = BrowserWindow.getAllWindows()[0] as unknown as NodeJS.EventEmitter
          win.emit('sheet-begin')
          return new Promise((answer) =>
            setImmediate(() => {
              win.emit('sheet-end')
              answer({ canceled: false, filePaths: [folder] })
            })
          )
        }
      }, added)
      await addLocalFolder()
      await expect(head(page, 'ws-new')).toHaveClass(/\bactive\b/, { timeout: 20_000 })
    } finally {
      await app.close().catch(() => {})
    }
  })
})
