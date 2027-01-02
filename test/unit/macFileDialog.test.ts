import { EventEmitter } from 'events'
import type { BrowserWindow } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mac = vi.hoisted(() => ({
  canMakeTheDialog: true,
  sheetIsUp: false,
  askedFor: [] as string[][],
  personPicks: (_paths: string[]): void => {}
}))

// PLATFORM§109
vi.mock('electron', () => ({
  dialog: {
    showOpenDialog: (win: EventEmitter, { properties }: { properties: string[] }) => {
      mac.askedFor.push(properties)
      if (!mac.canMakeTheDialog || mac.sheetIsUp) return new Promise(() => {})
      mac.sheetIsUp = true
      win.emit('sheet-begin')
      return new Promise((answer) => {
        mac.personPicks = (filePaths) => {
          mac.sheetIsUp = false
          win.emit('sheet-end')
          answer({ canceled: filePaths.length === 0, filePaths })
        }
      })
    }
  }
}))

const { followSheets, pickInMacFileDialog } = await import('../../src/main/macFileDialog')

const sayItDidNotOpen = vi.fn()
let win: BrowserWindow

beforeEach(() => {
  mac.canMakeTheDialog = true
  mac.sheetIsUp = false
  mac.askedFor.length = 0
  sayItDidNotOpen.mockClear()
  win = new EventEmitter() as unknown as BrowserWindow
  followSheets(win)
})

describe('pickInMacFileDialog', () => {
  it.each(['openDirectory', 'openFile'] as const)(
    'gives back what the person picked in an %s dialog, and says nothing',
    async (kind) => {
      const picked = pickInMacFileDialog(win, kind, sayItDidNotOpen)
      mac.personPicks(['/picked/here'])
      expect(await picked).toBe('/picked/here')
      expect(mac.askedFor).toEqual([[kind]])
      expect(sayItDidNotOpen).not.toHaveBeenCalled()
    }
  )

  it('says so and answers with no pick when macOS cannot make the dialog, also after one that did open', async () => {
    const cancelled = pickInMacFileDialog(win, 'openDirectory', sayItDidNotOpen)
    mac.personPicks([])
    expect(await cancelled).toBeNull()
    expect(sayItDidNotOpen).not.toHaveBeenCalled()

    mac.canMakeTheDialog = false
    expect(await pickInMacFileDialog(win, 'openDirectory', sayItDidNotOpen)).toBeNull()
    expect(sayItDidNotOpen).toHaveBeenCalledTimes(1)
  })

  it('says nothing when asked again while a dialog is up, and that dialog still gives its pick', async () => {
    const first = pickInMacFileDialog(win, 'openDirectory', sayItDidNotOpen)
    void pickInMacFileDialog(win, 'openDirectory', sayItDidNotOpen)
    mac.personPicks(['/picked/here'])
    expect(await first).toBe('/picked/here')
    expect(sayItDidNotOpen).not.toHaveBeenCalled()
  })
})
