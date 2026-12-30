import fs from 'fs'
import path from 'path'
import { randomUUID } from 'crypto'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { expect } from './app'
import type { E2EEnv } from './env'
import { everyApproverIn, whoApprovedInTheLastTurnIn } from './codexRollout'
import {
  centerTerm,
  closeActiveTab,
  newSessionInWith,
  oneStillRunning,
  openMenu,
  restoreOffered,
  runIn,
  sendShortcut,
  startSessionIn,
  switchToRow,
  termIds,
  terminalText,
  waitStartupTurnOver,
  wsRows
} from './p1'

const HELPER_OUTLASTS_THE_CASE_MS = 600_000
const A_HELPER_SHOWN_BY_MISTAKE_IS_ON_THE_ROW_WITHIN_MS = 3000

export interface CodexCall {
  pid: number
  program: string
  argv: string[]
  cwd: string
  effectiveCwd: string
  sessionId: string
  method: string
  cols: number | null
  codexHome: string | null
}

export function fakeCodexLog<T>(env: Pick<E2EEnv, 'home'>, name: string): T[] {
  const file = path.join(env.home, name)
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as T]
      } catch {
        return []
      }
    })
}

export function everythingTheStandInModelGot(messagesLog: string, prompt: string): string[] {
  return messagesLog
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const r = JSON.parse(line) as {
        instructions: string
        messages: { role: string; text: string }[]
      }
      return [r.instructions, ...r.messages.map((m) => m.text)].join('\n')
    })
    .filter((all) => all.includes(prompt))
}

export const outsideTheSandbox = (command: string): string => `outside the sandbox: ${command}`

export interface WriteOutsideTheSandbox {
  messagesLog: () => string
  fileIsThere: () => boolean
  removeTheFile: () => void
}

const ENTERS_BEFORE_GIVING_UP = 3
const PAST_CODEX_PASTE_BURST_THAT_SWALLOWS_AN_EARLY_ENTER_MS = 1_000

export async function whatAWriteOutsideTheSandboxMeets(
  page: Page,
  tabId: string,
  write: WriteOutsideTheSandbox
): Promise<string> {
  const typeIn = (text: string): Promise<void> =>
    page.evaluate(([id, typed]) => window.api.terminal.write(id, typed), [tabId, text])
  const asksThePerson = async (): Promise<boolean> =>
    (await page.evaluate(() => window.api.sessions.list())).find((s) => s.tabId === tabId)
      ?.status === 'approval'
  write.removeTheFile()
  const prompt = `write it, asked at ${Date.now()}`
  const modelGotIt = (): boolean =>
    everythingTheStandInModelGot(write.messagesLog(), prompt).length > 0
  await typeIn(prompt)
  for (let i = 0; i < ENTERS_BEFORE_GIVING_UP && !modelGotIt(); i++) {
    await page.waitForTimeout(PAST_CODEX_PASTE_BURST_THAT_SWALLOWS_AN_EARLY_ENTER_MS)
    await typeIn('\r')
    await expect
      .poll(modelGotIt, { timeout: 15_000 })
      .toBe(true)
      .catch(() => {})
  }
  let met = 'nothing'
  await expect
    .poll(
      async () => {
        if (await asksThePerson()) met = 'the person is asked'
        else if (write.fileIsThere()) met = 'nobody is asked'
        return met
      },
      { timeout: 60_000 }
    )
    .not.toBe('nothing')
  return met
}

export async function writesOnlyAfterThePersonSaysYes(
  page: Page,
  tabId: string,
  write: WriteOutsideTheSandbox
): Promise<void> {
  expect(await whatAWriteOutsideTheSandboxMeets(page, tabId, write)).toBe('the person is asked')
  const row = page.locator(`.ws-tab[data-tab-id="${tabId}"]`)
  await expect(row).toHaveClass(/\bst-approval\b/)
  await expect.poll(() => terminalText(page, tabId), { timeout: 15_000 }).toContain('Yes, proceed')
  expect(write.fileIsThere()).toBe(false)
  await page.evaluate((id) => window.api.terminal.write(id, 'y'), tabId)
  await expect.poll(write.fileIsThere, { timeout: 30_000 }).toBe(true)
  await expect(row).toHaveClass(/\bst-(waiting|idle)\b/, { timeout: 60_000 })
}

const CODEX_PRINTS_ONCE_ITS_TASK_ENDED = 'Worked for'
const CODEX_STARTS_EACH_PROMPT_AND_ITS_INPUT_BOX_WITH = /^› /m

// CODEX§21
export async function codexsOwnScreenShowsItsTurnEnded(page: Page, tabId: string): Promise<void> {
  const lastTurn = async (): Promise<string> => {
    const screen = await terminalText(page, tabId)
    return screen.split(CODEX_STARTS_EACH_PROMPT_AND_ITS_INPUT_BOX_WITH).at(-2) ?? ''
  }
  await expect.poll(lastTurn, { timeout: 60_000 }).toContain(CODEX_PRINTS_ONCE_ITS_TASK_ENDED)
}

export interface OldConversation {
  prompt: string
  approver?: 'user' | 'auto_review'
}

// CODEX§11
const A_MODEL_APPROVES_AS_THE_PROJECTS_FILE_SAID: OldConversation = {
  prompt: 'the one its project gave a model'
}
const A_MODEL_APPROVES: OldConversation = { prompt: 'the one to fork', approver: 'auto_review' }
const THE_PERSON_APPROVES: OldConversation = {
  prompt: 'the one that always asked',
  approver: 'user'
}

export function makeTheOldConversations(
  make: (old: OldConversation) => string,
  write: WriteOutsideTheSandbox
): void {
  for (const old of [
    A_MODEL_APPROVES_AS_THE_PROJECTS_FILE_SAID,
    A_MODEL_APPROVES,
    THE_PERSON_APPROVES
  ]) {
    write.removeTheFile()
    const { approver, asked } = JSON.parse(make(old)) as { approver: string; asked: boolean }
    expect({ approver, asked, wrote: write.fileIsThere() }).toEqual({
      approver: old.approver ?? 'auto_review',
      asked: old.approver === 'user',
      wrote: true
    })
  }
}

export interface RealCodexTabs {
  app: ElectronApplication
  page: Page
  wsName: string
  write: WriteOutsideTheSandbox
  theModelWritesOnceAfter: (commandsRunBefore: number) => Promise<void>
  threadOnceBound: (tabId: string) => Promise<string>
  rollout: (thread: string) => string
}

const THE_DIALOG_HAS_READ_ITS_ROWS_MS = 5_000

export async function restoreFrom(page: Page, wsName: string, title: string): Promise<void> {
  const dialog = page.getByRole('dialog', { name: /^Restore session · / })
  const row = dialog.getByRole('button').filter({ hasText: title })
  const showsItWhenOpenedAnew = async (): Promise<boolean> => {
    if (await dialog.isVisible()) await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    if (!(await restoreOffered(page, wsName))) return false
    await openMenu(page, page.locator('.ws-head', { hasText: wsName }))
    await page.locator('.menu .mi', { hasText: 'Restore session' }).click()
    return row.waitFor({ timeout: THE_DIALOG_HAS_READ_ITS_ROWS_MS }).then(
      () => true,
      () => false
    )
  }
  await expect.poll(showsItWhenOpenedAnew, { timeout: 90_000 }).toBe(true)
  await row.click()
}

export async function pickApproveForMe(page: Page, tabId: string): Promise<void> {
  const typeIn = (text: string): Promise<void> =>
    page.evaluate(([id, typed]) => window.api.terminal.write(id, typed), [tabId, text])
  const shows = (text: string): Promise<void> =>
    expect.poll(() => terminalText(page, tabId), { timeout: 30_000 }).toContain(text)
  await typeIn('/permissions')
  await page.waitForTimeout(PAST_CODEX_PASTE_BURST_THAT_SWALLOWS_AN_EARLY_ENTER_MS)
  await typeIn('\r')
  await shows('2. Approve for me')
  await typeIn('2')
  await shows('Permission selection requested: Approve for me')
}

// ADR-0065 CODEX§11
export async function oldConversationsGoBackToThePerson({
  app,
  page,
  wsName,
  write,
  theModelWritesOnceAfter,
  threadOnceBound,
  rollout
}: RealCodexTabs): Promise<void> {
  const within = { timeout: 60_000 }
  const tabOpenedBy = async (open: () => Promise<void>): Promise<string> => {
    const known = await termIds(page)
    const others = async (): Promise<string[]> =>
      (await termIds(page)).filter((id) => !known.includes(id))
    await open()
    await expect.poll(others, within).toHaveLength(1)
    return (await others())[0]
  }
  const restored = async ({ prompt }: OldConversation): Promise<string> => {
    const tabId = await tabOpenedBy(() => restoreFrom(page, wsName, prompt))
    await threadOnceBound(tabId)
    return tabId
  }
  const asksThePerson = async (tabId: string, commandsRunBefore: number): Promise<void> => {
    await theModelWritesOnceAfter(commandsRunBefore)
    await writesOnlyAfterThePersonSaysYes(page, tabId, write)
    expect(whoApprovedInTheLastTurnIn(rollout(await threadOnceBound(tabId)))).toBe('user')
  }

  const first = await restored(A_MODEL_APPROVES_AS_THE_PROJECTS_FILE_SAID)
  const thread = await threadOnceBound(first)
  await asksThePerson(first, 1)
  await codexsOwnScreenShowsItsTurnEnded(page, first)
  await pickApproveForMe(page, first)
  await closeActiveTab(app, page)
  await expect.poll(() => termIds(page), within).not.toContain(first)
  const again = await tabOpenedBy(() =>
    wsRows(page, wsName).and(page.locator('.cold')).click(within)
  )
  expect(await threadOnceBound(again)).toBe(thread)
  await theModelWritesOnceAfter(2)
  expect(await whatAWriteOutsideTheSandboxMeets(page, again, write)).toBe('nobody is asked')
  expect(whoApprovedInTheLastTurnIn(rollout(thread))).toBe('auto_review')

  const forked = await restored(A_MODEL_APPROVES)
  const parent = await threadOnceBound(forked)
  await asksThePerson(forked, 1)
  await codexsOwnScreenShowsItsTurnEnded(page, forked)
  await page.evaluate((id) => window.api.terminal.write(id, '/fork'), forked)
  await page.waitForTimeout(PAST_CODEX_PASTE_BURST_THAT_SWALLOWS_AN_EARLY_ENTER_MS)
  await page.evaluate((id) => window.api.terminal.write(id, '\r'), forked)
  await expect.poll(() => threadOnceBound(forked), within).not.toBe(parent)
  await asksThePerson(forked, 2)

  const untouched = await restored(THE_PERSON_APPROVES)
  await asksThePerson(untouched, 1)
  expect(everyApproverIn(rollout(await threadOnceBound(untouched)))).toEqual(['user'])
}

const AN_OLD_SESSION = 'started before Koloft named who approves'

// CODEX§11
export function seedAnOldCodexSessionWhereAModelApproves(codexHome: string, cwd: string): void {
  const sessions = path.join(codexHome, 'sessions')
  fs.mkdirSync(sessions, { recursive: true })
  const id = randomUUID()
  const now = Math.floor(Date.now() / 1000)
  const thread = {
    id,
    cwd: fs.realpathSync(cwd),
    path: path.join(sessions, `${id}.jsonl`),
    name: null,
    preview: AN_OLD_SESSION,
    createdAt: now,
    updatedAt: now,
    cliVersion: '0.180.0',
    source: 'cli',
    threadSource: 'user',
    ephemeral: false,
    status: { type: 'notLoaded' },
    turns: []
  }
  fs.writeFileSync(path.join(sessions, `${id}.approver`), 'auto_review')
  fs.writeFileSync(path.join(sessions, `${id}.json`), JSON.stringify(thread))
}

export async function anOldSessionAsksAgainUntilThePersonPicksTheModel(
  { app, page }: { app: ElectronApplication; page: Page },
  wsName: string,
  folder: string,
  wire: () => CodexWireLine[]
): Promise<void> {
  const within = { timeout: 60_000 }
  const row = wsRows(page, wsName)
  const written = path.join(folder, 'approved.txt')
  const runsARiskyCommand = (): Promise<void> =>
    runIn(page, centerTerm(page), 'approve and run touch approved.txt')
  const screen = async (): Promise<string> =>
    terminalText(page, (await row.getAttribute('data-tab-id'))!)
  const timesAsked = (): number =>
    wire().filter(({ frame }) => frame.method === 'item/commandExecution/requestApproval').length

  const itsScreenTakesKeys = (): Promise<void> =>
    expect.poll(screen, within).toContain('Codex fixture ready')

  await restoreFrom(page, wsName, AN_OLD_SESSION)
  await expect(row).not.toHaveClass(/cold/, within)
  await itsScreenTakesKeys()

  await runsARiskyCommand()
  await expect(row).toHaveClass(/st-approval/, within)
  expect(fs.existsSync(written)).toBe(false)
  await runIn(page, centerTerm(page), 'y')
  await expect.poll(() => fs.existsSync(written), within).toBe(true)
  await expect(row).toHaveClass(/st-waiting|st-idle/, within)
  expect(timesAsked()).toBe(1)
  fs.rmSync(written)

  await thePersonPicksInPermissions(
    page,
    (await row.getAttribute('data-tab-id'))!,
    'Approve for me'
  )
  await sendShortcut(app, 'shortcut:close-tab')
  await expect(row).toHaveClass(/cold/, within)
  await row.click()
  await expect(row).not.toHaveClass(/cold/, within)
  await itsScreenTakesKeys()

  await runsARiskyCommand()
  await expect.poll(() => fs.existsSync(written), within).toBe(true)
  expect(timesAsked()).toBe(1)
}

export const CODEX_HOOK_OUTPUT_LOG = 'fake-codex-hook-output.jsonl'

export interface CodexHookOutput {
  event: string
  stdout: string
}

export function codexPromptContexts(hookOutputs: CodexHookOutput[]): string[] {
  return hookOutputs
    .filter((r) => r.event === 'UserPromptSubmit' && r.stdout.trim())
    .map((r) => JSON.parse(r.stdout).hookSpecificOutput.additionalContext as string)
}

export interface CodexWireLine {
  direction: 'client' | 'server'
  frame: {
    method?: string
    params?: { item?: { type?: string; text?: string } } & Record<string, unknown>
  }
}

export interface ThreadOpenedWith {
  method: string
  approvalPolicy?: unknown
  sandbox?: unknown
  permissions?: unknown
}

export function threadsOpenedWith(wire: CodexWireLine[]): ThreadOpenedWith[] {
  return wire.flatMap(({ direction, frame: { method, params } }) =>
    direction === 'client' && (method === 'thread/start' || method === 'thread/resume')
      ? [
          {
            method,
            approvalPolicy: params?.approvalPolicy ?? undefined,
            sandbox: params?.sandbox ?? undefined,
            permissions: params?.permissions ?? undefined
          }
        ]
      : []
  )
}

export async function thePersonPicksInPermissions(
  page: Page,
  tabId: string,
  row: 'Ask for approval' | 'Approve for me' | 'Full Access'
): Promise<void> {
  const within = { timeout: 60_000 }
  const screen = (): Promise<string> => terminalText(page, tabId)
  const listsShown = async (): Promise<number> => (await screen()).split('3. Full Access').length
  const before = await listsShown()
  await runIn(page, centerTerm(page), '/permissions')
  await expect.poll(listsShown, within).toBe(before + 1)
  await page.keyboard.press(
    { 'Ask for approval': '1', 'Approve for me': '2', 'Full Access': '3' }[row]
  )
  await expect.poll(screen, within).toContain(`Permissions set: ${row}`)
}

const A_NEW_TAB_THAT_NEVER_ASKS = {
  method: 'thread/start',
  approvalPolicy: 'never',
  sandbox: 'danger-full-access'
}

export async function eachNewGoesByTheSwitchOfThatMomentUntilThePersonPicks(
  { app, page }: { app: ElectronApplication; page: Page },
  wsName: string,
  home: string,
  wire: () => CodexWireLine[],
  asTheAccountSays: { approvalPolicy: string; sandbox: string }
): Promise<void> {
  const within = { timeout: 60_000 }
  const row = wsRows(page, wsName)
  const skipPermissionPrompts = (on: boolean): Promise<unknown> =>
    page.evaluate((skipPermissions) => window.api.settings.set({ skipPermissions }), on)
  const sentByTheScreen = ({ frame }: CodexWireLine): boolean =>
    typeof (frame as { id?: unknown }).id === 'number'
  const opened = (): ThreadOpenedWith[] => threadsOpenedWith(wire().filter(sentByTheScreen))
  const typesNew = async (title: string): Promise<ThreadOpenedWith | undefined> => {
    const before = opened().length
    fs.writeFileSync(path.join(home, 'fake-codex-next-title'), title)
    await runIn(page, centerTerm(page), '/new')
    await waitStartupTurnOver(page, wsName, title)
    expect(opened()).toHaveLength(before + 1)
    return opened().at(-1)
  }

  const openedInTheFirstTab = opened().length
  await sendShortcut(app, 'shortcut:close-tab')
  await expect(row).toHaveClass(/cold/, within)
  await row.click()
  await expect(row).toHaveClass(/st-waiting|st-idle/, within)
  await expect.poll(() => opened().length, within).toBe(openedInTheFirstTab + 1)
  expect(opened().at(-1)).toEqual({ method: 'thread/resume' })

  await skipPermissionPrompts(true)
  expect(await typesNew('Switched on')).toEqual(A_NEW_TAB_THAT_NEVER_ASKS)
  await skipPermissionPrompts(false)
  expect(await typesNew('Switched off')).toEqual({ method: 'thread/start', ...asTheAccountSays })

  const tabId = (await row.getAttribute('data-tab-id'))!
  await thePersonPicksInPermissions(page, tabId, 'Full Access')
  expect(await typesNew('Picked full access')).toEqual({
    method: 'thread/start',
    approvalPolicy: 'never',
    permissions: ':danger-full-access'
  })
  await thePersonPicksInPermissions(page, tabId, 'Ask for approval')
  await skipPermissionPrompts(true)
  expect(await typesNew('Picked asking')).toEqual({
    method: 'thread/start',
    approvalPolicy: 'on-request',
    permissions: ':workspace'
  })
}

export function codexAnswers(wire: CodexWireLine[]): string[] {
  return wire.flatMap(({ frame }) =>
    frame.method === 'item/completed' && frame.params?.item?.type === 'agentMessage'
      ? [frame.params.item.text ?? '']
      : []
  )
}

export function backgroundTerminalsEnded(wire: CodexWireLine[]): unknown[] {
  const asked = new Set(
    wire.flatMap(({ direction, frame }) =>
      direction === 'client' && frame.method === 'thread/backgroundTerminals/terminate'
        ? [(frame as { id?: unknown }).id]
        : []
    )
  )
  return wire.flatMap(({ direction, frame }) => {
    const { id, result } = frame as { id?: unknown; result?: { terminated?: unknown } }
    return direction === 'server' && asked.has(id) ? [result?.terminated] : []
  })
}

export function threadsLetGo(wire: CodexWireLine[]): unknown[] {
  return wire.flatMap(({ direction, frame }) =>
    direction === 'server' && frame.method === 'thread/closed' ? [frame.params?.threadId] : []
  )
}

export const CODEX_KEEPS_A_THREAD_NOBODY_FOLLOWS_MS = 5000

// CODEX§4
export async function aHelperFinishes(page: Page, row: Locator, home: string): Promise<void> {
  fs.writeFileSync(path.join(home, 'fake-codex-child-ms'), '1000')
  await runIn(page, centerTerm(page), 'spawn child')
  const badge = row.locator('.ws-tab-parked')
  await expect(badge).toHaveText('⏸ 1', { timeout: 30_000 })
  await expect(badge).toHaveAttribute('title', /^agent · Agent [0-9a-f]{8} · waiting$/m)
  await expect(row).toHaveClass(/st-waiting|st-idle/)
}

// CODEX§4
export async function aHelperBroughtBackKeepsItAwakeUntilClosed({
  page,
  row,
  home,
  otherRow,
  pastItsSleepTimeMs,
  alive
}: {
  page: Page
  row: Locator
  home: string
  otherRow: Locator
  pastItsSleepTimeMs: number
  alive: () => boolean
}): Promise<void> {
  fs.writeFileSync(path.join(home, 'fake-codex-child-ms'), String(HELPER_OUTLASTS_THE_CASE_MS))
  await runIn(page, centerTerm(page), 'bring child back')
  const running = oneStillRunning(row)
  await expect(running).toBeVisible({ timeout: 30_000 })
  await expect(row).toHaveClass(/\bst-working\b/)
  await running.click()
  await expect(page.locator('.tbu-pop.parked')).toContainText(/agent · Agent [0-9a-f]{8} · working/)
  await page.keyboard.press('Escape')

  await switchToRow(page, otherRow)
  await page.waitForTimeout(pastItsSleepTimeMs)
  expect(alive()).toBe(true)
  await expect(row).toHaveClass(/\bst-working\b/)
  await expect(running).toBeVisible()

  await switchToRow(page, row)
  await runIn(page, centerTerm(page), 'close child')
  await expect(row.locator('.ws-tab-parked')).toHaveCount(0, { timeout: 30_000 })
}

// CODEX§4
export const SESSIONS_THAT_SPAWN_A_HELPER = [
  { title: 'Spawned a child', line: 'spawn child', onceItEnds: 'waits' },
  { title: 'Spawned a task', line: 'spawn task lint_checker', onceItEnds: 'leaves the row' }
] as const

export interface HelperAtWork {
  row: Locator
  name: string
  onceItEnds: (typeof SESSIONS_THAT_SPAWN_A_HELPER)[number]['onceItEnds']
  itsSessionIsAwake: () => boolean
}

export async function startsAHelperThatOutlastsTheCase(
  page: Page,
  row: Locator,
  home: string,
  line: string
): Promise<string> {
  fs.writeFileSync(path.join(home, 'fake-codex-child-ms'), String(HELPER_OUTLASTS_THE_CASE_MS))
  const tabId = (await row.getAttribute('data-tab-id'))!
  await page.evaluate(([id, typed]) => window.api.terminal.write(id, typed), [tabId, `${line}\r`])
  await expect(oneStillRunning(row)).toHaveAttribute('title', /^agent · .+ · working$/m, {
    timeout: 30_000
  })
  const itsTurnIsOverAndTheHelperStillWorks = /\bst-bg-run\b/
  await expect(row).toHaveClass(itsTurnIsOverAndTheHelperStillWorks, { timeout: 30_000 })
  const shown = await oneStillRunning(row).getAttribute('title')
  return /^agent · (.+) · working$/m.exec(shown!)![1]
}

// CODEX§4
export async function aFinishedHelperShowsForNewWorkButNotForAMessage(
  page: Page,
  row: Locator,
  home: string
): Promise<HelperAtWork['name']> {
  const badge = row.locator('.ws-tab-parked')
  const atRest = async (): Promise<void> => {
    await expect(badge).toHaveCount(0, { timeout: 30_000 })
    await expect(row).not.toHaveClass(/\bst-(working|bg-run)\b/, { timeout: 30_000 })
  }
  const spawned = await startsAHelperThatOutlastsTheCase(page, row, home, 'spawn task lint_checker')
  fs.writeFileSync(path.join(home, 'fake-codex-child-ms'), '0')
  await atRest()

  await runIn(page, centerTerm(page), 'message task')
  await expect
    .poll(() => codexAnswers(fakeCodexLog({ home }, 'fake-codex-wire.jsonl')), { timeout: 30_000 })
    .toContain('Codex fixture answered: message task')
  await page.waitForTimeout(A_HELPER_SHOWN_BY_MISTAKE_IS_ON_THE_ROW_WITHIN_MS)
  await atRest()

  const again = await startsAHelperThatOutlastsTheCase(page, row, home, 'follow up task')
  expect(again).toBe(spawned)
  return again
}

export async function theHelpersKeepTheirSessionsAwakeUntilTheyEnd({
  page,
  home,
  helpers,
  pastTheirSleepTimeMs
}: {
  page: Page
  home: string
  helpers: HelperAtWork[]
  pastTheirSleepTimeMs: number
}): Promise<void> {
  const within = { timeout: 60_000 }
  const badgeSays = (badge: Locator, name: string, state: string): Promise<void> =>
    expect(badge).toHaveAttribute('title', new RegExp(`^agent · ${name} · ${state}$`, 'm'), within)
  const allShownAtWork = async (): Promise<void> => {
    for (const { row, name } of helpers) {
      await badgeSays(oneStillRunning(row), name, 'working')
      await expect(row).toHaveClass(/\bst-working\b/)
    }
  }
  const awake = (): boolean[] => helpers.map(({ itsSessionIsAwake }) => itsSessionIsAwake())

  await allShownAtWork()
  await page.waitForTimeout(pastTheirSleepTimeMs)
  expect(awake()).toEqual(helpers.map(() => true))
  await allShownAtWork()

  fs.writeFileSync(path.join(home, 'fake-codex-child-ms'), '0')
  for (const { row, name, onceItEnds } of helpers) {
    const badge = row.locator('.ws-tab-parked')
    if (onceItEnds === 'waits') await badgeSays(badge, name, 'waiting')
    else await expect(badge).toHaveCount(0, within)
    await expect(row).not.toHaveClass(/\bst-(working|bg-run)\b/, within)
  }
  await expect.poll(awake, within).toEqual(helpers.map(() => false))
}

export async function leavesTwoConversationsUntilCodexClosesTheSecond({
  page,
  row,
  screens,
  wire
}: {
  page: Page
  row: Locator
  screens: () => { sessionId: string }[]
  wire: () => CodexWireLine[]
}): Promise<void> {
  const within = { timeout: 30_000 }
  const badge = row.locator('.ws-tab-parked')
  await expect(badge).toHaveText(/2$/, within)
  const conversations = screens().length
  await runIn(page, centerTerm(page), '/new')
  await expect.poll(() => screens().length, within).toBe(conversations + 1)
  const second = screens()[conversations].sessionId
  const itsScreen = async (): Promise<string> => {
    const shown = (await terminalText(page, (await termIds(page))[0])).replace(/\s/g, '')
    return shown.slice(shown.lastIndexOf(second))
  }
  await expect.poll(itsScreen, within).toContain('Codexdone')
  await runIn(page, centerTerm(page), '/new')
  await expect.poll(() => threadsLetGo(wire()), within).toContain(second)
  await expect(badge).toHaveText(/2$/)
}

export async function stopsFromItsCard(
  page: Page,
  badge: Locator,
  commands: string[]
): Promise<void> {
  const card = page.locator('.tbu-pop.parked')
  for (const command of commands) {
    const stop = card.getByRole('button', { name: `Stop ${command}` })
    if (!(await card.isVisible())) await badge.click()
    await stop.click()
    await expect(stop).toHaveCount(0, { timeout: 30_000 })
  }
  await expect(badge).toHaveCount(0, { timeout: 30_000 })
}

export function codexPromptsSent(wire: CodexWireLine[]): unknown[] {
  return wire.flatMap(({ direction, frame }) =>
    direction === 'client' && frame.method === 'turn/start'
      ? [(frame.params as { input?: { text?: string }[] }).input?.[0]?.text]
      : []
  )
}

const ON_TWO_STATUS_PAGES = [
  '  Server:       unix:///codex.sock',
  '  Model:        fake-codex-paged'
]
const STATUS_REPORT_PAGES = [
  [...ON_TWO_STATUS_PAGES, '  Limits:       80% left'],
  [...ON_TWO_STATUS_PAGES, '  Permissions:  Workspace', '  Agents.md:    AGENTS.md'],
  ['  Thread name:  paged thread', '  Session:      01a2a53f-fb7f']
]

export function codexOpensStatusAsAReportInPages(env: E2EEnv): void {
  fs.writeFileSync(
    path.join(env.home, 'fake-codex-status-report'),
    JSON.stringify(STATUS_REPORT_PAGES)
  )
}

export function expectEveryStatusPageOnceAndNoChat(answer: string): void {
  const lines = answer.split('\n').map((line) => line.trim())
  const rows = [...new Set(STATUS_REPORT_PAGES.flat().map((row) => row.trim()))]
  expect(rows.filter((row) => lines.filter((line) => line === row).length !== 1)).toEqual([])
  expect(answer).not.toMatch(/Codex fixture ready|Codex done|not .*every page/)
}

export const ASKS_TO_RUN_AN_MCP_TOOL = 'call the probe tool'
export const MCP_TOOL_APPROVAL_LINE =
  'Asks: Allow the probe MCP server to run tool "ping"? host: example.com'

export function toolApprovalAnswers(wire: CodexWireLine[]): unknown[] {
  return wire.flatMap(({ direction, frame }) => {
    const { id, result } = frame as { id?: unknown; result?: unknown }
    return direction === 'client' && String(id).startsWith('tool-approval-') ? [result] : []
  })
}

// CODEX§49
export async function eachAnswerReachesTheAskTheRowNames(
  page: Page,
  codex: { row: Locator; id: string; folder: string; home: string; wire: () => CodexWireLine[] },
  answerFromOutside: (reply: string) => Promise<string>
): Promise<void> {
  const within = { timeout: 60_000 }
  const names = (file: string): Promise<void> =>
    expect(codex.row.locator('.ws-tab-act')).toHaveText(`Wants to run: touch ${file}`, within)
  const made = (): string[] => fs.readdirSync(codex.folder).filter((name) => /^ask-/.test(name))
  const asked = (): unknown[] =>
    codex.wire().flatMap(({ direction, frame }) => {
      const asks = frame.method === 'item/commandExecution/requestApproval'
      return direction === 'server' && asks ? [frame.params?.command] : []
    })

  await runIn(
    page,
    centerTerm(page),
    'several ask to run touch ask-1 | touch ask-2 | touch ask-3-of-the-main-agent'
  )
  await names('ask-1')
  expect(await answerFromOutside('no')).toBe('0')
  await names('ask-2')
  fs.writeFileSync(path.join(codex.home, 'fake-codex-one-more-helper-asks'), 'touch ask-4')
  await expect.poll(asked, within).toContain('touch ask-4')

  const ran: string[] = []
  for (const file of ['ask-2', 'ask-3-of-the-main-agent', 'ask-4']) {
    await names(file)
    expect(await answerFromOutside('yes')).toBe('0')
    ran.push(file)
    await expect.poll(made, within).toEqual(ran)
  }
  await expect(codex.row).toHaveClass(/st-waiting/, within)
  await runIn(page, centerTerm(page), 'all answered')
  await expect.poll(() => codexPromptsSent(codex.wire()), within).toContain('all answered')
}

export function codexCalls(env: E2EEnv): CodexCall[] {
  return fakeCodexLog<CodexCall>(env, 'fake-codex-calls.jsonl')
}

export function modelPicks(env: E2EEnv): { pid: number; kept: boolean }[] {
  return fakeCodexLog(env, 'fake-codex-model-picks.jsonl')
}

export function codexRows(page: Page): Locator {
  return wsRows(page, 'ws-a').filter({
    hasNot: page.getByRole('img', { name: 'Claude', exact: true })
  })
}

export function claudeRows(page: Page): Locator {
  return wsRows(page, 'ws-a').filter({
    has: page.getByRole('img', { name: 'Claude', exact: true })
  })
}

export async function startCodex(page: Page, env: E2EEnv): Promise<CodexCall> {
  const before = codexCalls(env).length
  await newSessionInWith(page, 'ws-a', 'Codex')
  await expect.poll(() => codexCalls(env).length).toBe(before + 1)
  await expect(codexRows(page).filter({ hasText: 'Starting…' })).toHaveCount(0)
  await expect(codexRows(page).and(page.locator('.active'))).toHaveClass(/st-waiting/)
  return codexCalls(env)[before]
}

export async function startLocalSession(
  page: Page,
  env: E2EEnv,
  backend: 'claude' | 'codex'
): Promise<void> {
  if (backend === 'codex') return void (await startCodex(page, env))
  await startSessionIn(page, 'ws-a')
  await waitStartupTurnOver(page, 'ws-a')
}
