import fs from 'fs'
import path from 'path'
import type { Page } from '@playwright/test'
import { AGY_COST_ENV } from '../../../src/agents/agy/main/agyHooks'
import { expect } from './app'
import type { AgyCall } from './env'
import { centerTerm, runIn, terminalText } from './p1'

export const COLD_STATUS_LINE_DRAW_TIMEOUT_MS = 60_000

const PROMPT_AFTER_THE_FOLDER_WENT = 'next words after the folder went'

export const EFFORT_KOLOFT_STARTS_CLAUDE_ON = 'high'

export const CACHE_SEGMENT = /\bcache\s(\d+m|cold)\b/

const AGYS_OWN_EFFORT = /\blow\b/

const CLAUDES_OWN_EFFORT_LEVEL = 'max'

export function statusLineDrawnInto(out: string): string {
  try {
    return fs.readFileSync(out, 'utf8')
  } catch {
    return ''
  }
}

export function promptCacheAfterAReply(home: string, expiresAt: number): void {
  fs.writeFileSync(
    path.join(home, 'fake-claude-prompt-cache'),
    JSON.stringify({ warm: true, caching_observed: true, expires_at: expiresAt, miss_causes: {} })
  )
}

export function claudeSettingsNameAnotherEffort(home: string): void {
  const file = path.join(home, '.claude', 'settings.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ effortLevel: CLAUDES_OWN_EFFORT_LEVEL }))
}

export async function claudeStatusLineDrawnAgainAfterItsFolderIsRemoved(
  page: Page,
  out: string,
  folder: string
): Promise<void> {
  const drawn = (): Promise<void> =>
    expect
      .poll(() => statusLineDrawnInto(out), { timeout: COLD_STATUS_LINE_DRAW_TIMEOUT_MS })
      .toContain(EFFORT_KOLOFT_STARTS_CLAUDE_ON)
  await drawn()
  fs.rmSync(out)
  fs.rmSync(folder, { recursive: true, force: true })
  await runIn(page, centerTerm(page), PROMPT_AFTER_THE_FOLDER_WENT)
  await drawn()
}

const INPUT_TOKENS_OF_A_TURN_COSTING_DOLLARS = '1000000'

const A_COST_OF_A_DOLLAR_OR_MORE = /\$[1-9]\d*\.\d\d/

function costKeptForTheStatusLineOf(agy: AgyCall): number {
  try {
    return Number(fs.readFileSync(String(agy.env[AGY_COST_ENV]), 'utf8'))
  } catch {
    return 0
  }
}

export async function agyStatusLineShowsTheSessionCostOnTheNextTurn(
  page: Page,
  tabId: string,
  agyHome: string,
  agy: AgyCall
): Promise<void> {
  fs.writeFileSync(
    path.join(agyHome, 'fake-agy-input-tokens'),
    INPUT_TOKENS_OF_A_TURN_COSTING_DOLLARS
  )
  const first = 'a turn that costs something'
  await runIn(page, centerTerm(page), first)
  await expect
    .poll(() => terminalText(page, tabId), { timeout: COLD_STATUS_LINE_DRAW_TIMEOUT_MS })
    .toContain(`Answer to: ${first}`)
  await expect
    .poll(() => costKeptForTheStatusLineOf(agy), {
      message: 'the first turn’s cost is in the file the status line reads',
      timeout: COLD_STATUS_LINE_DRAW_TIMEOUT_MS
    })
    .toBeGreaterThanOrEqual(1)
  await runIn(page, centerTerm(page), 'the turn after it')
  await expect
    .poll(() => terminalText(page, tabId), { timeout: COLD_STATUS_LINE_DRAW_TIMEOUT_MS })
    .toMatch(A_COST_OF_A_DOLLAR_OR_MORE)
}

// AGY§21
export function agyNamesItsModelsWithNoVersion(agyHome: string): void {
  fs.writeFileSync(path.join(agyHome, 'fake-agy-model-names-without-version'), '')
}

export async function agyRunsOnNeon(page: Page, tabId: string): Promise<void> {
  await runIn(page, centerTerm(page), '/model gemini-4-neon-low')
  await expect
    .poll(() => terminalText(page, tabId), { timeout: COLD_STATUS_LINE_DRAW_TIMEOUT_MS })
    .toContain('Model: Gemini 4 Neon (Low)')
}

export async function agyStatusLineDrawnAgainAfterItsFolderIsRemoved(
  page: Page,
  tabId: string,
  folder: string
): Promise<void> {
  const claudes = new RegExp(`\\b${CLAUDES_OWN_EFFORT_LEVEL}\\b`)
  await expect
    .poll(() => terminalText(page, tabId), { timeout: COLD_STATUS_LINE_DRAW_TIMEOUT_MS })
    .toMatch(AGYS_OWN_EFFORT)
  expect(await terminalText(page, tabId)).not.toMatch(claudes)
  fs.rmSync(folder, { recursive: true, force: true })
  await runIn(page, centerTerm(page), PROMPT_AFTER_THE_FOLDER_WENT)
  const sinceThePrompt = async (): Promise<string> => {
    const text = await terminalText(page, tabId)
    const at = text.indexOf(PROMPT_AFTER_THE_FOLDER_WENT)
    return at < 0 ? '' : text.slice(at)
  }
  const answer = `Answer to: ${PROMPT_AFTER_THE_FOLDER_WENT}`
  await expect
    .poll(
      async () => {
        const since = await sinceThePrompt()
        const at = since.indexOf(answer)
        return at < 0 ? '' : since.slice(at + answer.length)
      },
      { timeout: COLD_STATUS_LINE_DRAW_TIMEOUT_MS }
    )
    .toMatch(AGYS_OWN_EFFORT)
  const since = await sinceThePrompt()
  expect(since).not.toContain('Statusline Error')
  expect(since).not.toMatch(claudes)
}
