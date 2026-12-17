import type { BrowserCommand, WorkbenchShortcut } from '@shared/types'

type MenuCommand = Exclude<BrowserCommand, 'toggle-browser' | 'toggle-focus-mode'>

export type WorkbenchCommand =
  | MenuCommand
  | WorkbenchShortcut
  | 'find'
  | 'find-files'
  | 'save'
  | 'escape'
  | 'next-change'
  | 'prev-change'

export interface WorkbenchCommandSignal {
  id: WorkbenchCommand
  nonce: number
}

export type EscapeOutcome = 'consumed' | 'fell-through'
