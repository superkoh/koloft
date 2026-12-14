import { app, Menu, type BaseWindow, type MenuItemConstructorOptions } from 'electron'
import type { BrowserCommand, ShowCategoryShortcut } from '@shared/types'
import { WORKBENCH_CATEGORIES, type WorkbenchCategoryRow } from '@shared/workbenchCategories'

export type MenuShortcut =
  | 'new-session'
  | 'new-worktree-session'
  | 'close-tab'
  | 'close-session'
  | 'find'
  | 'find-files'
  | 'check-update'
  | 'restart-session'
  | 'add-workspace'
  | 'new-terminal-tab'
  | 'save'
  | 'toggle-keep-awake'
  | 'focus-notes'
  | 'next-waiting-session'
  | 'toggle-sidebar'
  | 'open-settings'
  | 'command-palette'

// PLATFORM§7
export function setupAppMenu(
  onShortcut: (action: MenuShortcut, from?: BaseWindow) => void,
  onBrowserCommand: (cmd: BrowserCommand, from?: BaseWindow) => void,
  onShowCategory: (cmd: ShowCategoryShortcut, from?: BaseWindow) => void,
  keepAwake = false
): void {
  const isMac = process.platform === 'darwin'
  const browserItem = (
    id: BrowserCommand,
    label: string,
    accelerator?: string
  ): MenuItemConstructorOptions => ({
    id,
    label,
    accelerator,
    click: (_item, win) => onBrowserCommand(id, win)
  })
  const categoryItem = ({
    command,
    menuLabel,
    digit
  }: WorkbenchCategoryRow): MenuItemConstructorOptions => ({
    id: command,
    label: menuLabel,
    accelerator: `CmdOrCtrl+${digit}`,
    click: (_item, win) => onShowCategory(command, win)
  })
  const shortcut =
    (action: MenuShortcut): MenuItemConstructorOptions['click'] =>
    (_item, win) =>
      onShortcut(action, win)

  // PLATFORM§7
  const appMenu: MenuItemConstructorOptions = {
    label: app.name,
    submenu: [
      { role: 'about' },
      { label: 'Check for Updates…', click: shortcut('check-update') },
      { type: 'separator' },
      {
        id: 'open-settings',
        label: 'Settings…',
        accelerator: 'CmdOrCtrl+,',
        click: shortcut('open-settings')
      },
      { type: 'separator' },
      { role: 'services' },
      { type: 'separator' },
      { role: 'hide' },
      { role: 'hideOthers' },
      { role: 'unhide' },
      { type: 'separator' },
      { role: 'quit' }
    ]
  }

  const fileMenu: MenuItemConstructorOptions = {
    label: 'File',
    submenu: [
      {
        id: 'new-session',
        label: 'New Session…',
        accelerator: 'CmdOrCtrl+N',
        click: shortcut('new-session')
      },
      {
        id: 'new-worktree-session',
        label: 'New Worktree Session…',
        accelerator: 'Shift+CmdOrCtrl+N',
        click: shortcut('new-worktree-session')
      },
      {
        id: 'add-workspace',
        label: 'Add Workspace…',
        accelerator: 'Shift+CmdOrCtrl+O',
        click: shortcut('add-workspace')
      },
      { type: 'separator' },
      {
        id: 'save',
        label: 'Save',
        accelerator: 'CmdOrCtrl+S',
        enabled: false,
        click: shortcut('save')
      },
      { type: 'separator' },
      {
        id: 'close-session',
        label: 'Close Session…',
        accelerator: 'CmdOrCtrl+W',
        click: shortcut('close-session')
      },
      {
        id: 'close-tab',
        label: 'Close Tab',
        click: shortcut('close-tab')
      },
      { type: 'separator' },
      {
        id: 'restart-session',
        label: 'Restart Session',
        accelerator: 'Shift+CmdOrCtrl+R',
        click: shortcut('restart-session')
      },
      { type: 'separator' },
      isMac
        ? { role: 'close', accelerator: 'Shift+CmdOrCtrl+W', label: 'Close Window' }
        : { role: 'quit' }
    ]
  }

  // PLATFORM§7
  const editMenu: MenuItemConstructorOptions = {
    label: 'Edit',
    submenu: [
      { role: 'undo' },
      { role: 'redo' },
      { type: 'separator' },
      { role: 'cut' },
      { role: 'copy' },
      { role: 'paste' },
      ...(isMac
        ? ([
            { role: 'pasteAndMatchStyle' },
            { role: 'delete' },
            { role: 'selectAll' },
            { type: 'separator' },
            { label: 'Speech', submenu: [{ role: 'startSpeaking' }, { role: 'stopSpeaking' }] }
          ] as MenuItemConstructorOptions[])
        : ([
            { role: 'delete' },
            { type: 'separator' },
            { role: 'selectAll' }
          ] as MenuItemConstructorOptions[])),
      { type: 'separator' },
      {
        id: 'find-in-page',
        label: 'Find',
        accelerator: isMac ? 'CmdOrCtrl+F' : undefined,
        click: shortcut('find')
      },
      {
        id: 'find-files',
        label: 'Search Files',
        accelerator: isMac ? 'Shift+CmdOrCtrl+F' : undefined,
        click: shortcut('find-files')
      }
    ]
  }

  // PLATFORM§7
  const viewMenu: MenuItemConstructorOptions = {
    label: 'View',
    submenu: [
      {
        id: 'command-palette',
        label: 'Command Palette…',
        accelerator: 'CmdOrCtrl+P',
        click: shortcut('command-palette')
      },
      { type: 'separator' },
      {
        id: 'new-terminal-tab',
        label: 'New Terminal Tab',
        accelerator: 'Control+`',
        enabled: false,
        click: shortcut('new-terminal-tab')
      },
      {
        id: 'toggle-sidebar',
        label: 'Toggle Sidebar',
        accelerator: 'CmdOrCtrl+B',
        click: shortcut('toggle-sidebar')
      },
      browserItem('toggle-browser', 'Toggle Workbench', 'Shift+CmdOrCtrl+B'),
      ...WORKBENCH_CATEGORIES.map((c) =>
        c.command === 'show-terminal' ? { ...categoryItem(c), enabled: false } : categoryItem(c)
      ),
      {
        id: 'focus-notes',
        label: 'Notes',
        accelerator: 'Alt+CmdOrCtrl+N',
        click: shortcut('focus-notes')
      },
      {
        id: 'next-waiting-session',
        label: 'Next Waiting Session',
        accelerator: 'CmdOrCtrl+J',
        click: shortcut('next-waiting-session')
      },
      { type: 'separator' },
      { ...browserItem('browser-new-tab', 'New Tab'), enabled: false },
      { ...browserItem('browser-close-tab', 'Close Workbench Tab'), enabled: false },
      browserItem('browser-focus-address', 'Focus Address Bar', 'CmdOrCtrl+L'),
      browserItem('browser-back', 'Back', 'CmdOrCtrl+['),
      browserItem('browser-forward', 'Forward', 'CmdOrCtrl+]'),
      { type: 'separator' },
      browserItem('browser-reload', 'Reload', 'CmdOrCtrl+R'),
      browserItem(
        'browser-devtools',
        'Toggle Developer Tools',
        isMac ? 'Alt+Command+I' : 'Ctrl+Shift+I'
      ),
      { type: 'separator' },
      browserItem('browser-zoom-reset', 'Actual Size', 'CmdOrCtrl+0'),
      browserItem('browser-zoom-in', 'Zoom In', 'CmdOrCtrl+Plus'),
      browserItem('browser-zoom-out', 'Zoom Out', 'CmdOrCtrl+-'),
      { type: 'separator' },
      { ...browserItem('toggle-focus-mode', 'Focus Mode', 'CmdOrCtrl+Return'), enabled: false },
      { role: 'togglefullscreen' },
      ...(isMac
        ? [
            { type: 'separator' as const },
            {
              id: 'keep-awake',
              label: 'Keep Mac Awake',
              type: 'checkbox' as const,
              checked: keepAwake,
              click: () => onShortcut('toggle-keep-awake')
            }
          ]
        : [])
    ]
  }

  // PLATFORM§7
  const windowMenu: MenuItemConstructorOptions = {
    label: 'Window',
    submenu: [
      { role: 'minimize' },
      { role: 'zoom' },
      ...(isMac ? [{ type: 'separator' as const }, { role: 'front' as const }] : [])
    ]
  }

  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [appMenu] : []),
    fileMenu,
    editMenu,
    viewMenu,
    windowMenu
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

export function setWorkbenchAvailable(
  available: boolean,
  terminal: boolean,
  newTab: boolean,
  closeTab: boolean
): void {
  const item = Menu.getApplicationMenu()?.getMenuItemById('toggle-focus-mode')
  if (item) item.enabled = available
  const tab = Menu.getApplicationMenu()?.getMenuItemById('browser-new-tab')
  if (tab) tab.enabled = newTab
  const close = Menu.getApplicationMenu()?.getMenuItemById('browser-close-tab')
  if (close) close.enabled = closeTab
  for (const id of ['new-terminal-tab', 'show-terminal']) {
    const term = Menu.getApplicationMenu()?.getMenuItemById(id)
    if (term) term.enabled = terminal
  }
}

export function setFindAvailable(available: boolean): void {
  const item = Menu.getApplicationMenu()?.getMenuItemById('find-in-page')
  if (item) item.enabled = available
}

export function setSaveAvailable(available: boolean): void {
  const item = Menu.getApplicationMenu()?.getMenuItemById('save')
  if (item) item.enabled = available
}

export function setKeepAwakeChecked(on: boolean): void {
  const item = Menu.getApplicationMenu()?.getMenuItemById('keep-awake')
  if (item) item.checked = on
}
