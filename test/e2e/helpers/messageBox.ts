import fs from 'fs'
import path from 'path'
import type { Page } from '@playwright/test'
import { terminalText } from './p1'

const MESSAGE_BOX_FIXTURE = path.join(__dirname, '..', 'fixtures', 'claude-message-box.js')
const BOX_AT_THE_BOTTOM = /\n─+\n❯ ?(.*)\n─+\n {2}\? for shortcuts(\n {2}draft stashed)?\n*$/

export function claudeDrawsItsMessageBox(claudeHome: string): void {
  fs.writeFileSync(path.join(claudeHome, 'fake-claude-message-box'), MESSAGE_BOX_FIXTURE)
}

export async function messageBoxOn(
  page: Page,
  tabId: string
): Promise<{ holds: string; aDraftIsPutAside: boolean } | 'no box'> {
  const box = BOX_AT_THE_BOTTOM.exec(await terminalText(page, tabId))
  return box ? { holds: box[1], aDraftIsPutAside: box[2] !== undefined } : 'no box'
}
