import { createRequire } from 'module'

export interface ClaudeDialog {
  rows: string[]
  isAPlan?: boolean
  takeKeys(keys: string): void
}

export interface ClaudeLook {
  dialogsWaitForADraft?: boolean
  fullscreen?: boolean
  columns?: number
  windowRows?: number
  conversation?: string[]
  aMessageIsQueued?: boolean
}

export interface ClaudeMessageBox {
  press(keys: string): void
  openDialog(dialog: ClaudeDialog): void
  closeDialog(): void
  rows(): string[]
  draft(): string
  putAside(): string | undefined
}

export const claudeMessageBox = createRequire(import.meta.url)(
  '../../e2e/fixtures/claude-message-box.js'
) as (options: ClaudeLook & { sent?: (line: string) => void }) => ClaudeMessageBox
