import { dialog, type BrowserWindow } from 'electron'

const windowsWithASheet = new WeakSet<BrowserWindow>()

export function followSheets(win: BrowserWindow): void {
  win.on('sheet-begin', () => windowsWithASheet.add(win))
  win.on('sheet-end', () => windowsWithASheet.delete(win))
}

// PLATFORM§108
export async function pickInMacFileDialog(
  win: BrowserWindow,
  pick: 'openDirectory' | 'openFile',
  onNotOpened: () => void
): Promise<string | null> {
  const answer = dialog.showOpenDialog(win, { properties: [pick] })
  if (!windowsWithASheet.has(win)) {
    onNotOpened()
    return null
  }
  return (await answer).filePaths[0] ?? null
}
