import fs from 'fs'
import path from 'path'
import type { Page } from '@playwright/test'
import { expect } from './app'
import { agyApiCalls, agyTranscriptOf, type E2EEnv } from './env'
import { startSessionIn, terminalText, wsRows } from './p1'
import { koloftInSession, rowOfTab, typeIn } from './remoteTab'

const ESC = '\x1b'
const within = { timeout: 60_000 }
const A_SHORT_TURN_MS = '300'
const A_TURN_ONLY_ESC_ENDS_MS = '600000'
const SETTLES_WELL_AFTER_IT_SAYS_IDLE_MS = '1000'
const A_WRONG_START_WOULD_HAVE_SHOWN_MS = 8_000
const ESCS_IN_THE_FLOW = 4
const FROM_THE_SENDER = /\(From the session ".+?", id \S+:\) /g

export interface AgyTabWithASender {
  page: Page
  env: E2EEnv
  home: string
  agyTab: string
  agyId: string
  senderTab: string
}

export async function aClaudeTabToSendFrom(page: Page, wsName = 'ws-b'): Promise<string> {
  await startSessionIn(page, wsName)
  const sender = wsRows(page, wsName).first()
  await expect(sender).toHaveClass(/\bst-waiting\b/, { timeout: 30_000 })
  return (await sender.getAttribute('data-tab-id'))!
}

const itsTurnsTake = (home: string, ms: string): void =>
  fs.writeFileSync(path.join(home, 'fake-agy-delay'), ms)

const said = ({ env, home, agyId }: AgyTabWithASender): string[] =>
  agyTranscriptOf(env, agyId, path.join(home, '.gemini'))
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { type: string; content?: string })
    .flatMap(({ type, content = '' }) => {
      const words = content.replace(FROM_THE_SENDER, '')
      if (type === 'USER_INPUT')
        return [`owner: ${/<USER_REQUEST>\n([\s\S]*?)\n<\/USER_REQUEST>/.exec(words)?.[1]}`]
      return type === 'PLANNER_RESPONSE' && words ? [`agy: ${words}`] : []
    })

// AGY§16
const startsAsked = ({ env, home }: AgyTabWithASender): number =>
  agyApiCalls(env, home).filter(
    ({ method, body }) =>
      method === 'SendUserCascadeMessage' &&
      (body as { continueExecution?: boolean }).continueExecution === true
  ).length

// AGY§16
function unreadInAgy({ home, agyId }: AgyTabWithASender): string[] {
  const messages = path.join(
    home,
    '.gemini/antigravity-cli/brain',
    agyId,
    '.system_generated/messages'
  )
  const undelivered = path.join(messages, 'undelivered')
  if (!fs.existsSync(undelivered)) return []
  return fs.readdirSync(undelivered).map((id) => {
    const { content } = JSON.parse(fs.readFileSync(path.join(messages, `${id}.json`), 'utf8'))
    return (content as string).replace(FROM_THE_SENDER, '')
  })
}

async function isSentAndWaitsUnreadInAgy(tab: AgyTabWithASender, words: string): Promise<void> {
  const { page, agyId, senderTab } = tab
  expect(await koloftInSession(page, senderTab, `session send ${agyId} ${words}`)).toBe('0')
  await expect.poll(() => unreadInAgy(tab), within).toContain(words)
}

const stopsSaidByAgy = async ({ page, agyTab }: AgyTabWithASender): Promise<number> =>
  (await terminalText(page, agyTab)).split('Interrupted').length - 1

async function aTurnOnlyEscEndsRuns(tab: AgyTabWithASender): Promise<void> {
  itsTurnsTake(tab.home, A_TURN_ONLY_ESC_ENDS_MS)
  await typeIn(tab.page, tab.agyTab, 'a long turn\r')
  await expect.poll(() => said(tab).at(-1), within).toBe('owner: a long turn')
  await shows(tab, 'st-working')
}

async function shows(
  { page, agyTab }: AgyTabWithASender,
  state: 'st-working' | 'st-approval' | 'st-waiting'
): Promise<void> {
  await expect(rowOfTab(page, agyTab)).toHaveClass(new RegExp(`\\b${state}\\b`), within)
}

// AGY§16
export async function messagesRunAtOnceAfterAnEscAndTheStoppedTurnNeverAgain(
  tab: AgyTabWithASender
): Promise<void> {
  const { page, home, agyTab } = tab
  const before = said(tab).length
  const since = (): string[] => said(tab).slice(before)
  const type = (keys: string): Promise<void> => typeIn(page, agyTab, keys)

  fs.writeFileSync(path.join(home, 'fake-agy-settles-ms'), SETTLES_WELL_AFTER_IT_SAYS_IDLE_MS)
  await aTurnOnlyEscEndsRuns(tab)
  await isSentAndWaitsUnreadInAgy(tab, 'sent while it works')
  await isSentAndWaitsUnreadInAgy(tab, 'sent while it works too')
  expect(since()).toEqual(['owner: a long turn'])
  itsTurnsTake(home, A_SHORT_TURN_MS)
  await type(ESC)
  const afterTheFirstEsc = [
    'owner: a long turn',
    'owner: sent while it works',
    'owner: sent while it works too',
    'agy: Answer to: sent while it works + sent while it works too'
  ]
  await expect.poll(since, within).toEqual(afterTheFirstEsc)
  await shows(tab, 'st-waiting')

  await type('/bash echo asked\r')
  await shows(tab, 'st-approval')
  await isSentAndWaitsUnreadInAgy(tab, 'sent while it asks')
  await shows(tab, 'st-approval')
  itsTurnsTake(home, A_TURN_ONLY_ESC_ENDS_MS)
  await type(ESC)
  const afterTheEscOnTheApproval = [
    ...afterTheFirstEsc,
    'owner: /bash echo asked',
    'owner: sent while it asks'
  ]
  await expect.poll(since, within).toEqual(afterTheEscOnTheApproval)
  await shows(tab, 'st-working')

  await isSentAndWaitsUnreadInAgy(tab, 'sent while that one runs')
  await type(ESC)
  const everyMessageOnce = [...afterTheEscOnTheApproval, 'owner: sent while that one runs']
  await expect.poll(since, within).toEqual(everyMessageOnce)
  expect(startsAsked(tab)).toBe(3)

  await type(ESC)
  await expect.poll(() => stopsSaidByAgy(tab), within).toBe(ESCS_IN_THE_FLOW)
  itsTurnsTake(home, A_SHORT_TURN_MS)
  await page.waitForTimeout(A_WRONG_START_WOULD_HAVE_SHOWN_MS)
  await shows(tab, 'st-waiting')
  expect(since()).toEqual(everyMessageOnce)
  expect(startsAsked(tab)).toBe(3)

  await type('typed after it\r')
  await expect
    .poll(since, within)
    .toEqual([...everyMessageOnce, 'owner: typed after it', 'agy: Answer to: typed after it'])
}

// AGY§16
export async function aMessageWaitsForATurnOnlyEscEnds(tab: AgyTabWithASender): Promise<void> {
  await aTurnOnlyEscEndsRuns(tab)
  await isSentAndWaitsUnreadInAgy(tab, 'sent while it works')
}

export function noneOfItRan(tab: AgyTabWithASender): void {
  expect(startsAsked(tab)).toBe(0)
  expect(said(tab).at(-1)).toBe('owner: a long turn')
}
