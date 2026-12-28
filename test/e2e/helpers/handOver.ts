import path from 'path'
import type { Page } from '@playwright/test'
import type { BackendId } from '../../../src/shared/types'
import { expect } from './app'
import { agyTranscriptOf, ownersGemini, type E2EEnv } from './env'
import { hookContextsIn, readCalls, transcriptFile } from './p1'
import { machineClaudeTranscript, machineHome } from './remote'

const HANDOVER_STARTS = 'Koloft started you because '
const FIRST_TURN_WITHIN = { timeout: 60_000 }

export const TASK_THAT_RUNS_A_SKILL = '/review the docs'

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
  expect(readCalls(env).find((c) => c.sessionId === id)?.firstPrompt).toBe(TASK_THAT_RUNS_A_SKILL)
  await claudeIsToldTheHandoverOnce(
    kid.remote ? machineClaudeTranscript(env, id) : transcriptFile(env.home, env.workspaces.a, id),
    kid.parentId
  )
}
