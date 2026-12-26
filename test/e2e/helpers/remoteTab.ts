import type { Locator, Page } from '@playwright/test'
import { BACKEND_LABEL, SESSION_BACKENDS } from '../../../src/shared/sessionBackend'
import type { BackendId } from '../../../src/shared/types'
import { expect } from './app'
import { installAgentFor, seedSettings, type E2EEnv } from './env'
import { newSessionInWith, startSessionIn, terminalText, wsRows, type AgentName } from './p1'
import { OTHER_AGENTS_ON_THE_MACHINE, REMOTE_WS_NAME, addRemoteWorkspace } from './remote'

const KOLOFT_SHIM_WAITS_UP_TO_60S_ON_A_CLOSE_PLUS_ROOM_MS = 80_000

export interface TabKind {
  backend: BackendId
  remote: boolean
  install: (env: E2EEnv) => void
}

export const EVERY_TAB_KIND_BUT_LOCAL_CLAUDE: TabKind[] = [
  ...SESSION_BACKENDS.filter((backend) => backend !== 'claude').map((backend) => ({
    backend,
    remote: false,
    install: (env: E2EEnv) =>
      installAgentFor(env, BACKEND_LABEL[backend] as AgentName, env.workspaces.a)
  })),
  { backend: 'claude', remote: true, install: () => {} },
  ...OTHER_AGENTS_ON_THE_MACHINE.map((agent) => ({
    backend: SESSION_BACKENDS.find((b) => BACKEND_LABEL[b] === agent.label)!,
    remote: true,
    install: agent.install
  }))
]

export const kindName = (kind: TabKind): string =>
  `${kind.remote ? 'remote' : 'local'} ${BACKEND_LABEL[kind.backend]}`

export function onTheMachine(backend: Exclude<BackendId, 'claude'>) {
  return OTHER_AGENTS_ON_THE_MACHINE.find((a) => a.label === BACKEND_LABEL[backend])!
}

export function installOnTheMachine(env: E2EEnv, backend: BackendId): void {
  if (backend !== 'claude') onTheMachine(backend).install(env)
  seedSettings(env, { hintsOff: true })
}

export async function startRemoteTab(page: Page, env: E2EEnv, backend: BackendId): Promise<string> {
  await addRemoteWorkspace(page, env)
  const row = wsRows(page, REMOTE_WS_NAME).first()
  if (backend === 'claude') await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
  else {
    const agent = onTheMachine(backend)
    await newSessionInWith(page, REMOTE_WS_NAME, agent.label)
    await agent.bound?.(page)
  }
  await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
  return (await row.getAttribute('data-tab-id'))!
}

export const rowOfTab = (page: Page, tabId: string): Locator =>
  page.locator(`.ws .ws-tab[data-tab-id="${tabId}"]`)

export const typeIn = (page: Page, tabId: string, keys: string): Promise<void> =>
  page.evaluate(([tab, typed]) => window.api.terminal.write(tab, typed), [tabId, keys])

async function koloftExits(page: Page, tabId: string): Promise<string[]> {
  return [
    ...(await terminalText(page, tabId)).matchAll(
      /\[fake-(?:claude|codex|agy)\] koloft exit=(\d+)/g
    )
  ].map((m) => m[1])
}

export async function koloftInSession(page: Page, tabId: string, args: string): Promise<string> {
  const before = (await koloftExits(page, tabId)).length
  await page.evaluate(
    ([tab, line]) => window.api.terminal.write(tab, line + '\r'),
    [tabId, `/koloft ${args}`]
  )
  await expect
    .poll(async () => (await koloftExits(page, tabId)).length, {
      timeout: KOLOFT_SHIM_WAITS_UP_TO_60S_ON_A_CLOSE_PLUS_ROOM_MS
    })
    .toBe(before + 1)
  return (await koloftExits(page, tabId))[before]
}

export async function koloftRunIn(
  page: Page,
  tabId: string,
  args: string
): Promise<{ exit: string; said: string }> {
  const before = (await terminalText(page, tabId)).length
  const since = async (): Promise<string> => (await terminalText(page, tabId)).slice(before)
  await page.evaluate(
    ([id, line]) => window.api.terminal.write(id, line),
    [tabId, `/koloft ${args}\r`]
  )
  await expect.poll(since, { timeout: 90_000 }).toMatch(/koloft exit=\d+/)
  const text = await since()
  return { exit: /koloft exit=(\d+)/.exec(text)![1], said: text.replace(/\s+/g, '') }
}

export async function closeRefusedSinceGitCannotReadItsFolder(
  page: Page,
  closerTab: string,
  sessionId: string,
  worktree: string
): Promise<void> {
  const { exit, said } = await koloftRunIn(page, closerTab, `session close ${sessionId}`)
  expect(exit).toBe('1')
  expect(said).toContain('gitcouldnotread')
  expect(said).toContain(`.claude/worktrees/${worktree}`)
  expect(said).toContain('maystillbethere')
  expect(said).not.toMatch(/commit/i)
}

const COLOUR = 'Which colour do you prefer?'
// CC§2
const A_SLASH_LINE_WITH_NO_ORIGIN_IS_NOT_PRINTED: string[] = []
const ASKS_WHICH_COLOUR: Record<
  BackendId,
  { line: string; printed: string[]; options: string[]; reply: string }
> = {
  claude: {
    printed: A_SLASH_LINE_WITH_NO_ORIGIN_IS_NOT_PRINTED,
    line: `/ask ${COLOUR}|Red|Green`,
    options: ['1. Red — The Red one', '2. Green — The Green one'],
    reply: 'Picked: Green'
  },
  codex: {
    line: 'ask me',
    printed: ['owner: ask me'],
    options: ['1. Red — Choose red.', '2. Green — Choose green.'],
    reply: 'Codex fixture answered: ask me'
  },
  agy: {
    line: `/ask ${COLOUR}|Red|Green`,
    printed: [`owner: /ask ${COLOUR}|Red|Green`],
    options: ['1. Red', '2. Green'],
    reply: 'Picked: Green'
  }
}
const A_QUESTION_SHOWS_OR_ITS_TURN_ENDS_WITHIN_MS = 60_000

export async function aClaudeSessionBesideItReadsTheQuestionTheOwnerAnswered(
  page: Page,
  wsName: string,
  askingTab: string,
  backend: BackendId
): Promise<void> {
  const sessions = () => page.evaluate(() => window.api.sessions.list())
  const type = (keys: string): Promise<void> =>
    page.evaluate(([id, k]) => window.api.terminal.write(id, k), [askingTab, keys])
  const row = page.locator(`.ws .ws-tab[data-tab-id="${askingTab}"]`)
  const { line, printed, options, reply } = ASKS_WHICH_COLOUR[backend]
  const within = { timeout: A_QUESTION_SHOWS_OR_ITS_TURN_ENDS_WITHIN_MS }

  await type(line + '\r')
  await expect(row).toHaveClass(/\bst-approval\b/, within)
  await type('2')
  await expect(row).toHaveClass(/\bst-waiting\b/, within)

  await startSessionIn(page, wsName, {
    remote: wsName === REMOTE_WS_NAME,
    ...(backend !== 'claude' && { method: 'Claude' as const })
  })
  const open = (await sessions()).filter((s) => s.alive)
  const reader = open.find((s) => s.tabId !== askingTab)!.tabId
  const asker = open.find((s) => s.tabId === askingTab)!
  const id = asker.nativeSessionId ?? asker.sessionId
  await expect
    .poll(async () => {
      await koloftInSession(page, reader, `session read ${id}`)
      return terminalText(page, reader)
    }, within)
    .toContain(
      [...printed, `question: ${COLOUR}`, ...options, 'owner: Green', `assistant: ${reply}`].join(
        '\n'
      )
    )
}
