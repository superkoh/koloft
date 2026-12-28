import fs from 'fs'
import path from 'path'
import type { Locator, Page } from '@playwright/test'
import { withoutLineWraps } from './answerByCode'
import { expect } from './app'
import { fakeCodexLog, type CodexWireLine } from './codex'
import type { E2EEnv } from './env'
import { newSessionInWith, openMenu, startSessionIn, terminalText, wsRows } from './p1'
import { koloftInSession } from './remoteTab'
import {
  sessionsStartedFromNowOn,
  START_WITHOUT_THEM,
  USE_THEM
} from '../../../src/plugins/sessions/shared/projectSettingsAsk'

const ITS_AGENTS_MD = 'Name every branch after a river.'
export const ITS_SERVER = '[mcp_servers.probe]\ncommand = "probe-mcp"'
const A_QUESTION_WOULD_HAVE_OPENED_MS = 3000
const STARTS_WITHIN = { timeout: 90_000 }

interface ServerStart {
  argv: string[]
  codexHome: string
}

export interface CodexInAProject {
  page: Page
  wsName: string
  folder: string
  servers(): ServerStart[]
  screens(): { sessionId: string; method: string }[]
  wire(): CodexWireLine[]
}

export function bringsItsOwnCodexSettings(folder: string): void {
  fs.mkdirSync(path.join(folder, '.codex'), { recursive: true })
  fs.writeFileSync(path.join(folder, '.codex', 'config.toml'), `${ITS_SERVER}\n`)
  fs.writeFileSync(path.join(folder, 'AGENTS.md'), `${ITS_AGENTS_MD}\n`)
}

const trustTable = (folder: string): string =>
  `[projects.${JSON.stringify(fs.realpathSync(folder))}]\ntrust_level = "trusted"\n`

export function codexTrustsItAlready(home: string, folder: string): void {
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true })
  fs.writeFileSync(path.join(home, '.codex', 'config.toml'), trustTable(folder))
}

export const serversTheScreenJoins = (env: E2EEnv): ServerStart[] =>
  fakeCodexLog<ServerStart>(env, 'fake-codex-server-calls.jsonl').filter(({ argv }) =>
    argv.includes('--listen')
  )

export const projectQuestion = (page: Page): Locator =>
  page.getByRole('dialog', { name: "Use this project's Codex settings?" })

export const startedWithoutTheProject = ({ argv }: ServerStart, folder: string): boolean =>
  argv.some(
    (arg) =>
      arg.startsWith('projects=') &&
      arg.includes(`${JSON.stringify(fs.realpathSync(folder))} = { trust_level = "untrusted" }`)
  )

function trusts({ codexHome }: ServerStart, folder: string): boolean {
  const file = path.join(codexHome, 'config.toml')
  return fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes(trustTable(folder))
}

const KOLOFTS_KEEPER_JOINS_A_THREAD_ALREADY_OPEN = 'koloft-keeps-'

const koloftHandsItTheAgentsMd = (wire: CodexWireLine[]): boolean[] =>
  wire.flatMap(({ direction, frame }) => {
    const { id, method, params } = frame as CodexWireLine['frame'] & { id?: unknown }
    return direction === 'client' &&
      (method === 'thread/start' || method === 'thread/resume') &&
      !String(id).startsWith(KOLOFTS_KEEPER_JOINS_A_THREAD_ALREADY_OPEN)
      ? [String(params?.developerInstructions ?? '').includes(ITS_AGENTS_MD)]
      : []
  })

export async function startCodexInAProject(
  { page, wsName, screens }: Pick<CodexInAProject, 'page' | 'wsName' | 'screens'>,
  itsRowThenReads: 'st-approval' | 'st-waiting'
): Promise<void> {
  const before = screens().length
  await newSessionInWith(page, wsName, 'Codex')
  await expect.poll(() => screens().length, STARTS_WITHIN).toBe(before + 1)
  await expect(wsRows(page, wsName).and(page.locator('.active'))).toHaveClass(
    new RegExp(`\\b${itsRowThenReads}\\b`),
    STARTS_WITHIN
  )
}

async function startsWithoutAndIsAsked(codex: CodexInAProject): Promise<void> {
  const { page, folder, servers, screens, wire } = codex
  await startCodexInAProject(codex, 'st-approval')
  const question = projectQuestion(page)
  await expect(question).toBeVisible()
  await expect(page.locator('.term-wrap').getByRole('dialog')).toHaveCount(1)
  await expect(question.getByLabel("The project's settings")).toContainText(ITS_SERVER)
  expect(servers()).toHaveLength(1)
  expect(startedWithoutTheProject(servers()[0], folder)).toBe(true)
  expect(koloftHandsItTheAgentsMd(wire())).toEqual([true])
  expect(screens()).toHaveLength(1)
}

// ADR-0069 CODEX§11
export async function aYesStartsItAgainWithTheProjectsSettings(
  codex: CodexInAProject
): Promise<void> {
  const { page, folder, servers, screens, wire } = codex
  await startSessionIn(page, 'ws-b')
  await startsWithoutAndIsAsked(codex)
  expect(trusts(servers()[0], folder)).toBe(false)

  const all = await page.evaluate(() => window.api.sessions.list())
  const codexId = all.find((s) => s.backendId === 'codex')!.sessionId
  const senderTab = all.find((s) => s.backendId === 'claude' && s.alive)!.tabId
  expect(await koloftInSession(page, senderTab, `session answer ${codexId} yes`)).not.toBe('0')
  expect(withoutLineWraps(await terminalText(page, senderTab))).toContain(
    withoutLineWraps('Koloft sees no question or approval in it right now.')
  )
  await expect(projectQuestion(page)).toHaveCount(1)
  expect(screens()).toHaveLength(1)

  await projectQuestion(page).getByRole('button', { name: USE_THEM }).click()
  await expect(projectQuestion(page)).toHaveCount(0)
  await expect.poll(() => screens().length, STARTS_WITHIN).toBe(2)
  const [first, second] = screens()
  expect(second).toMatchObject({ sessionId: first.sessionId, method: 'thread/resume' })
  expect(servers()).toHaveLength(2)
  expect(startedWithoutTheProject(servers()[1], folder)).toBe(false)
  expect(trusts(servers()[1], folder)).toBe(true)
  expect(koloftHandsItTheAgentsMd(wire())).toEqual([true, false])
}

// ADR-0069 CODEX§11
export async function aNoIsNotAskedAgainAndTheWorkspaceMenuTakesItBack(
  codex: CodexInAProject
): Promise<void> {
  const { page, wsName, folder, servers, screens } = codex
  const question = projectQuestion(page)
  await startsWithoutAndIsAsked(codex)
  await question.getByRole('button', { name: START_WITHOUT_THEM }).click()
  await expect(question).toHaveCount(0)

  await startCodexInAProject(codex, 'st-waiting')
  await page.waitForTimeout(A_QUESTION_WOULD_HAVE_OPENED_MS)
  await expect(question).toHaveCount(0)
  expect(screens().map(({ method }) => method)).toEqual(['thread/start', 'thread/start'])
  expect(startedWithoutTheProject(servers()[1], folder)).toBe(true)

  await openMenu(page, page.locator('.ws-head', { hasText: wsName }))
  await page.locator('.menu .mi', { hasText: "Project's settings…" }).click()
  await question.getByRole('button', { name: USE_THEM }).click()
  await expect(page.locator('.toast-msg')).toHaveText(sessionsStartedFromNowOn('codex', true))
  await startCodexInAProject(codex, 'st-waiting')
  expect(startedWithoutTheProject(servers()[2], folder)).toBe(false)
}
