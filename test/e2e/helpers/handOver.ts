import fs from 'fs'
import path from 'path'
import type { Page } from '@playwright/test'
import type { BackendId } from '../../../src/shared/types'
import { expect } from './app'
import { agyTranscriptOf, ownersGemini, type E2EEnv } from './env'
import { fakeCodexLog, type CodexWireLine } from './codex'
import { hookContextsIn, koloftMessagesIn, readCalls, transcriptFile } from './p1'
import { machineClaudeTranscript, machineHome } from './remote'
import { rowOfTab, typeIn } from './remoteTab'

const HANDOVER_STARTS = 'Koloft started you because '
const FIRST_TURN_WITHIN = { timeout: 60_000 }

export const TASK_THAT_RUNS_A_SKILL = '/review the docs'
export const A_HELPERS_FIRST_TURN_RUNS_IN_PLACE_OF_ITS_TASK = 'fake-claude-task-line'
export const A_HELPERS_HELD_LINE_RUNS_ONCE_THIS_EXISTS = 'go-later'
export const A_SECOND_HAND_OVER_WOULD_ARRIVE_WITHIN_MS = 15_000
export const AN_ASK_AGAIN_WOULD_HAVE_BEEN_SENT_WITHIN_MS = 15_000

function toldOnceToSendItsResultTo(parentId: string, handover: string): void {
  expect(handover.split(HANDOVER_STARTS)).toHaveLength(2)
  expect(handover).toMatch(new RegExp(`koloft session send \\S*${parentId} "<your result>"`))
}

// CC§17
export async function claudeIsToldTheHandoverOnce(
  transcript: string,
  parentId: string
): Promise<void> {
  const handovers = (): string[] =>
    hookContextsIn(transcript).filter((c) => c.includes(HANDOVER_STARTS))
  await expect.poll(() => handovers().length, FIRST_TURN_WITHIN).toBe(1)
  toldOnceToSendItsResultTo(parentId, handovers()[0])
}

// AGY§31
async function agyIsToldTheHandoverOnceAfterItsTask(
  transcript: () => string,
  parentId: string
): Promise<void> {
  const typedWithAHandover = (): string[] =>
    transcript()
      .split('\n')
      .filter((l) => l.includes('"type":"USER_INPUT"') && l.includes(HANDOVER_STARTS))
      .map((l) => (JSON.parse(l) as { content: string }).content)
  await expect.poll(() => typedWithAHandover().length, FIRST_TURN_WITHIN).toBe(1)
  const [firstPrompt] = typedWithAHandover()
  expect(
    firstPrompt.startsWith(`<USER_REQUEST>\n${TASK_THAT_RUNS_A_SKILL}\n\n\n${HANDOVER_STARTS}`),
    firstPrompt
  ).toBe(true)
  toldOnceToSendItsResultTo(parentId, firstPrompt)
}

export async function itsSkillRunsAndItKnowsWhoStartedIt(
  page: Page,
  env: E2EEnv,
  kid: { backend: Exclude<BackendId, 'codex'>; tabId: string; parentId: string; remote: boolean }
): Promise<void> {
  const itsId = async (): Promise<string> => {
    const kids = await page.evaluate(() => window.api.sessions.list())
    const s = kids.find((x) => x.tabId === kid.tabId)
    return s?.nativeSessionId ?? (kid.backend === 'claude' ? (s?.sessionId ?? '') : '')
  }
  await expect.poll(itsId, FIRST_TURN_WITHIN).toBeTruthy()
  const id = await itsId()
  if (kid.backend === 'agy') {
    const gemini = kid.remote ? path.join(machineHome(env), '.gemini') : ownersGemini(env)
    await agyIsToldTheHandoverOnceAfterItsTask(() => agyTranscriptOf(env, id, gemini), kid.parentId)
    return
  }
  await expect
    .poll(() => readCalls(env).find((c) => c.sessionId === id)?.firstPrompt, FIRST_TURN_WITHIN)
    .toBe(TASK_THAT_RUNS_A_SKILL)
  await claudeIsToldTheHandoverOnce(
    kid.remote ? machineClaudeTranscript(env, id) : transcriptFile(env.home, env.workspaces.a, id),
    kid.parentId
  )
}

export const troublesLogged = (env: E2EEnv): string[] => {
  const file = path.join(env.userData, 'session-troubles.log')
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => line.slice(line.indexOf(' ') + 1))
}

const MAKES_ITS_NEXT_START_FAIL: Record<BackendId, string> = {
  claude: 'fake-claude-exit',
  codex: 'fake-codex-server-fails-to-start',
  agy: 'fake-agy-exit'
}
const AN_OPENING_THAT_FAILS_IS_TOLD_WITHIN = { timeout: 90_000 }
const NOT_DELIVERED = '[Koloft] Could not deliver to '

interface Sender {
  backend: BackendId
  tabId: string
  parentId: string
  remote: boolean
}

export function promptsKoloftGaveIt(
  env: E2EEnv,
  kid: Pick<Sender, 'backend' | 'remote'>,
  id: string
): string[] {
  const home = kid.remote ? machineHome(env) : env.home
  if (kid.backend === 'claude')
    return koloftMessagesIn(
      kid.remote ? machineClaudeTranscript(env, id) : transcriptFile(home, env.workspaces.a, id)
    ).read
  if (kid.backend === 'codex')
    return fakeCodexLog<CodexWireLine>({ home }, 'fake-codex-wire.jsonl').flatMap(
      ({ direction, frame: { method, params } }) =>
        direction === 'client' && method === 'thread/queue/add' && params?.threadId === id
          ? (params.input as { text: string }[]).map(({ text }) => text)
          : []
    )
  return agyTranscriptOf(env, id, kid.remote ? path.join(home, '.gemini') : ownersGemini(env))
    .split('\n')
    .filter((line) => line.includes('"type":"USER_INPUT"'))
    .map((line) => (JSON.parse(line) as { content: string }).content)
}

export async function hearsOnceOfEachMessageItsClosedStarterNeverGot(
  page: Page,
  env: E2EEnv,
  kid: Sender
): Promise<void> {
  const home = kid.remote ? machineHome(env) : env.home
  fs.writeFileSync(path.join(home, MAKES_ITS_NEXT_START_FAIL[kid.backend]), '1')
  const id = await page.evaluate(async (tabId) => {
    const s = (await window.api.sessions.list()).find((x) => x.tabId === tabId)
    return s?.nativeSessionId ?? s?.sessionId
  }, kid.tabId)
  const notices = (): string[] =>
    promptsKoloftGaveIt(env, kid, id!).filter((said) => said.includes(NOT_DELIVERED))
  for (const nth of [1, 2]) {
    await typeIn(page, kid.tabId, `/koloft session send ${kid.parentId} report ${nth}\r`)
    await expect.poll(() => notices().length, AN_OPENING_THAT_FAILS_IS_TOLD_WITHIN).toBe(nth)
    await expect(rowOfTab(page, kid.tabId)).toHaveClass(/\bst-waiting\b/, FIRST_TURN_WITHIN)
  }
  const told = notices()
  expect(told).toHaveLength(2)
  for (const notice of told)
    expect(notice).toMatch(/\(From Koloft:\) \[Koloft\] Could not deliver to .+: \S/)
  expect(troublesLogged(env)).toContainEqual(expect.stringMatching(/^Could not deliver to .+: \S/))
}
