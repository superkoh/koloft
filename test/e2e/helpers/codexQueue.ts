import fs from 'fs'
import path from 'path'
import type { Locator, Page } from '@playwright/test'
import { NOT_SENT_BY_KOLOFT } from '../../../src/plugins/sessions/shared/hookRules'
import { expect } from './app'
import {
  CODEX_HOOK_OUTPUT_LOG,
  codexAnswers,
  codexPromptContexts,
  fakeCodexLog,
  type CodexHookOutput,
  type CodexWireLine
} from './codex'
import { koloftInSession } from './remoteTab'

const ESC = '\x1b'
const within = { timeout: 60_000 }
const ANSWER = /^Codex fixture answered: (?:\(From the session ".+", id \S+:\) )?(.*)$/s
const SENT_BEFORE_THE_CUT = ['sent before the cut', 'sent before the cut too']
const SENT_AFTER_IT = 'sent once it was open again'

export interface CodexTabWithASender {
  page: Page
  home: string
  codexTab: string
  codexId: string
  senderTab: string
}

// CODEX§17
export const WAYS_A_CUT_LEAVES_THE_QUEUE = [
  { left: 'by an end that has Codex hold its queue', holdsItsQueue: true },
  { left: 'by an end after which Codex runs its queue by itself', holdsItsQueue: false }
]

export const holdTheQueueOfTurnsCutOffIn = (home: string): void =>
  fs.writeFileSync(path.join(home, 'fake-codex-cut-turns-count-as-interrupted'), '')

export const promptsAnswered = (home: string): string[] =>
  codexAnswers(fakeCodexLog<CodexWireLine>({ home }, 'fake-codex-wire.jsonl')).flatMap(
    (text) => ANSWER.exec(text)?.[1] ?? []
  )

const flaggedAsNotSentByKoloft = (home: string): string[] =>
  codexPromptContexts(fakeCodexLog<CodexHookOutput>({ home }, CODEX_HOOK_OUTPUT_LOG)).filter(
    (context) => context.includes(NOT_SENT_BY_KOLOFT)
  )

const rowOfTab = (page: Page, tabId: string): Locator =>
  page.locator(`.ws .ws-tab[data-tab-id="${tabId}"]`)

const typeIn = (page: Page, tabId: string, keys: string): Promise<void> =>
  page.evaluate(([tab, typed]) => window.api.terminal.write(tab, typed), [tabId, keys])

const isSent = async (
  { page, codexId, senderTab }: CodexTabWithASender,
  words: string
): Promise<void> =>
  expect(await koloftInSession(page, senderTab, `session send ${codexId} ${words}`)).toBe('0')

async function asksForAnApproval({ page, codexTab }: CodexTabWithASender): Promise<void> {
  await typeIn(page, codexTab, 'approve it\r')
  await expect(rowOfTab(page, codexTab)).toHaveClass(/\bst-approval\b/, within)
}

async function theTabsOnceTheyAreBack(
  page: Page,
  home: string,
  codexId: string
): Promise<CodexTabWithASender> {
  const tabs = async (): Promise<{ codexTab?: string; senderTab?: string }> => {
    const alive = (await page.evaluate(() => window.api.sessions.list())).filter((s) => s.alive)
    return {
      codexTab: alive.find((s) => s.nativeSessionId === codexId)?.tabId,
      senderTab: alive.find((s) => s.backendId === 'claude')?.tabId
    }
  }
  await expect
    .poll(tabs, { timeout: 120_000 })
    .toEqual({ codexTab: expect.any(String), senderTab: expect.any(String) })
  const { codexTab, senderTab } = await tabs()
  await expect(rowOfTab(page, senderTab!)).toHaveClass(/\bst-waiting\b/, within)
  return { page, home, codexId, codexTab: codexTab!, senderTab: senderTab! }
}

export async function messagesWaitForATurnAndRunByThemselvesOnceItEndsOrIsStoppedWithEsc(
  tab: CodexTabWithASender
): Promise<void> {
  const { page, home, codexTab } = tab
  const row = rowOfTab(page, codexTab)
  const before = promptsAnswered(home).length
  const answered = (): string[] => promptsAnswered(home).slice(before)

  await asksForAnApproval(tab)
  await isSent(tab, 'sent while it asks')
  await expect(row).toHaveClass(/\bst-approval\b/)
  expect(answered()).toEqual([])
  await typeIn(page, codexTab, 'y')
  await expect.poll(answered, within).toEqual(['approve it', 'sent while it asks'])
  await expect(row).toHaveClass(/\bst-waiting\b/, within)

  await typeIn(page, codexTab, 'hold on\r')
  await expect(row).toHaveClass(/\bst-working\b/, within)
  await isSent(tab, 'sent while it works')
  await isSent(tab, 'sent while it works too')
  await typeIn(page, codexTab, ESC)
  const answeredAfterTheEsc = [
    'approve it',
    'sent while it asks',
    'sent while it works',
    'sent while it works too'
  ]
  await expect.poll(answered, within).toEqual(answeredAfterTheEsc)
  await expect(row).toHaveClass(/\bst-waiting\b/, within)

  await asksForAnApproval(tab)
  await isSent(tab, 'sent while it asks again')
  await typeIn(page, codexTab, ESC)
  await expect.poll(answered, within).toEqual([...answeredAfterTheEsc, 'sent while it asks again'])
}

export async function messagesWaitForAnApproval(tab: CodexTabWithASender): Promise<void> {
  await asksForAnApproval(tab)
  for (const words of SENT_BEFORE_THE_CUT) await isSent(tab, words)
}

export async function onceOpenAgainTheyRunAndThenTheNextOne(
  page: Page,
  home: string,
  codexId: string,
  answeredBeforeTheCut: number
): Promise<void> {
  const answered = (): string[] => promptsAnswered(home).slice(answeredBeforeTheCut)
  const tab = await theTabsOnceTheyAreBack(page, home, codexId)
  await expect.poll(answered, within).toEqual(SENT_BEFORE_THE_CUT)
  await isSent(tab, SENT_AFTER_IT)
  await expect.poll(answered, within).toEqual([...SENT_BEFORE_THE_CUT, SENT_AFTER_IT])
  expect(flaggedAsNotSentByKoloft(home)).toEqual([])
}
