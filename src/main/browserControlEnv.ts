import { realpathSync } from 'fs'
import { tmpdir } from 'os'
import { basename, join } from 'path'
import { PLAYWRIGHT_OUTPUT_FOLDER, playwrightCliSession } from '@shared/browserTabEnv'

export const playwrightMcpEnv = (endpoint: string): Record<string, string> => ({
  PLAYWRIGHT_MCP_CDP_ENDPOINT: endpoint,
  PLAYWRIGHT_MCP_ALLOW_UNRESTRICTED_FILE_ACCESS: '1'
})

const isPlaywrightMcpWord = (word: unknown): boolean =>
  typeof word === 'string' &&
  (word.includes('@playwright/mcp') || basename(word) === 'playwright-mcp')

export const runsPlaywrightMcp = (command: unknown, args: unknown): boolean =>
  [command, ...(Array.isArray(args) ? args : [])].some(isPlaywrightMcpWord)

export const playwrightOutputDir = (tabId: string): string =>
  join(tmpdir(), PLAYWRIGHT_OUTPUT_FOLDER, tabId)

export const everyTabsPlaywrightOutputRealPath = (): string =>
  join(realpathSync(tmpdir()), PLAYWRIGHT_OUTPUT_FOLDER)

// PLATFORM§17
export const browserControlEnv = (tabId: string, endpoint: string): Record<string, string> => ({
  PLAYWRIGHT_CLI_SESSION: playwrightCliSession(tabId),
  PLAYWRIGHT_MCP_OUTPUT_DIR: playwrightOutputDir(tabId),
  ...(endpoint && { ...playwrightMcpEnv(endpoint), KOLOFT_BROWSER_CDP: endpoint })
})
