import fs from 'fs'
import path from 'path'
import type { Locator, Page } from '@playwright/test'
import { expect, test } from './app'
import type { E2EEnv, FakeGhCheck } from './env'
import {
  boundSessionId,
  centerTerm,
  encodeCwd,
  layoutOnDisk,
  transcriptFile,
  withMember,
  wsRows
} from './p1'
import { assertFixtureDir } from './fixtureGuard'
import { PNG_1X1 } from './filesFixture'
import type { LayoutV2, PersistedTab, SessionWorkbenchState } from '../../../src/shared/types'

export const WORKBENCH = {
  column: '.wb-col',
  panel: '.wb-panel',
  tabStrip: '.wb-panel .wb-tabs',
  dragHandle: '.wb-panel .wb-tabs .wb-drag',
  tab: '.wb-panel .wb-tab',
  tabLabel: '.lb',
  tabActive: '.wb-panel .wb-tab.on',
  tabFiles: '.wb-panel .wb-tab.pinned',
  tabUnread: '.wb-panel .wb-tab.agent',
  tabFrozen: '.wb-panel .wb-tab.frozen',
  tabClose: '.wb-panel .wb-tab .x',
  tabCloseIn: '.x',
  newTab: '.wb-new',
  newMenu: '.wb-newmenu',
  newMenuItem: '.wb-newmenu .mi',
  titlebarIcon: '.aux-ico[aria-label="Workbench"]',

  kindBar: '.wb-panel .wb-bar',
  artifactTitle: '.wb-panel .wb-bar .wb-title',
  viewSeg: '.wb-panel .wb-bar .seg[aria-label="View mode"]',
  viewSegOn: '.wb-panel .wb-bar .seg[aria-label="View mode"] .on',
  reload: '.wb-panel .wb-bar .icobtn[aria-label="Reload"]',
  outline: '.wb-panel .wb-bar .icobtn[aria-label="Outline"]',
  fullWidth: '.wb-panel .wb-bar .icobtn[aria-label^="Full width"]',
  restoreWidth: '.wb-panel .wb-bar .icobtn[aria-label^="Restore"]',
  artifact: '.wb-artifact',
  findBar: '.wb-panel .find-bar',
  stateButton: '.wb-state-btn',

  readingTitle: '.wb-panel .fv-artifact-hd .wb-title',
  readingBody: '.wb-panel .fv-read .wb-artifact',
  readingReload: '.wb-panel .fv-artifact-hd .icobtn[aria-label="Reload"]',
  readingState: '.wb-panel .fv-read .wb-artifact .code-state',

  browseSection: '.wb-panel .bv-sec',
  browseRows: '.wb-panel .bv-body .ft-node',

  rowMenu: '.ft-ctx[role="menu"]',
  rowMenuItem: '.ft-ctx .ft-ctx-it',

  previewCard: '.wb-peek',
  previewDiff: '.wb-peek .wb-tab.pinned',
  previewDiffLabel: '.wb-peek .wb-tab.pinned .lb',
  previewDocs: '.wb-peek .ft-node'
} as const

export const WELCOME_PAGE = '.w-empty'
const WELCOME_HAS_A_LIVE_WORKBENCH_TOO = 'a session is on screen, not a workspace welcome page'

export async function waitPanelAttached(page: Page, timeout = 60_000): Promise<void> {
  await expect(page.locator(WELCOME_PAGE), WELCOME_HAS_A_LIVE_WORKBENCH_TOO).toHaveCount(0, {
    timeout
  })
  await expect(workbenchIcon(page)).toHaveAttribute('aria-disabled', 'false', { timeout })
}

export async function layoutState(page: Page): Promise<'T1' | 'T2' | 'T3'> {
  return page.evaluate(() => {
    const panel = document.querySelector('.wb-panel') as HTMLElement | null
    if (!panel || getComputedStyle(panel).visibility === 'hidden' || panel.offsetWidth === 0) {
      return 'T1' as const
    }
    const tui = document.querySelector('.term-island') as HTMLElement | null
    return tui && tui.offsetWidth > 0 ? ('T2' as const) : ('T3' as const)
  })
}

export function artifactBody(page: Page): Locator {
  return page.locator(`${WORKBENCH.artifact}:visible`)
}

export async function activeKind(page: Page): Promise<string | null> {
  return page.locator(WORKBENCH.panel).first().getAttribute('data-kind')
}

export async function openFileTab(page: Page, env: E2EEnv, absPath: string): Promise<void> {
  answerFileDialog(env, absPath)
  await page.locator(WORKBENCH.panel).click({ position: { x: 5, y: 5 } })
  await page.locator(WORKBENCH.newTab).click()
  await page.locator(WORKBENCH.newMenuItem, { hasText: 'Open file…' }).click()
  await expect.poll(() => pendingFileDialogAnswers(env)).toEqual([])
  await expect.poll(() => activeKind(page)).not.toBe('files')
}

export function workbenchPanel(page: Page): Locator {
  return page.locator(WORKBENCH.panel)
}

export function appRegion(page: Page, sel: string): Promise<string> {
  return page
    .locator(sel)
    .first()
    .evaluate((el) => getComputedStyle(el).getPropertyValue('app-region').trim())
}

export function workbenchIcon(page: Page): Locator {
  return page.locator(WORKBENCH.titlebarIcon)
}

export const filterBtn = (page: Page): Locator =>
  page.locator('.wb-bar .seg button', { hasText: 'Filter' })
export const filesMenu = (page: Page): Locator => page.locator('.wb-bar .fv-menu')

export async function showChanges(page: Page): Promise<void> {
  const panel = workbenchPanel(page)
  if (!(await panel.isVisible())) {
    await workbenchIcon(page).click()
    await expect(panel).toBeVisible({ timeout: 20_000 })
  }
  const pinned = page.locator(WORKBENCH.tabFiles)
  if (!(await pinned.getAttribute('class'))?.split(/\s+/).includes('on')) await pinned.click()
  const changes = page
    .locator(`${WORKBENCH.kindBar} .seg[aria-label="Files view"] button`)
    .filter({ hasText: 'Changes' })
  await expect(changes).toBeVisible({ timeout: 20_000 })
  if ((await changes.getAttribute('aria-pressed')) !== 'true') await changes.click()
  await expect(page.locator(`${WORKBENCH.panel} .fv`)).toHaveAttribute('data-view', 'changes', {
    timeout: 20_000
  })
}

export async function shownPaths(page: Page): Promise<string[]> {
  return (await page
    .locator('.wb-panel .cv-row')
    .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.path ?? ''))) as string[]
}

export async function pickChip(
  page: Page,
  group: 'Status' | 'Ownership' | 'Type',
  chip: string
): Promise<void> {
  const target = page.locator(
    `.fv-filters .fv-fgroup[aria-label="${group}"] .ft-chip[data-chip="${chip}"]`
  )
  if ((await filesMenu(page).count()) === 0) await filterBtn(page).click()
  await expect(filesMenu(page)).toBeVisible()
  await target.click()
  await expect(target).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('Escape')
  await expect(filesMenu(page)).toHaveCount(0)
}

export function wbTabs(page: Page): Locator {
  return page.locator(WORKBENCH.tab)
}

export function wbActiveTab(page: Page): Locator {
  return page.locator(WORKBENCH.tabActive)
}

export function wbUnreadTabs(page: Page): Locator {
  return page.locator(WORKBENCH.tabUnread)
}

export function wbFrozenTabs(page: Page): Locator {
  return page.locator(WORKBENCH.tabFrozen)
}

export function wbTabByTitle(page: Page, text: string | RegExp): Locator {
  return page.locator(WORKBENCH.tab).filter({ hasText: text })
}

export async function wbTabTitles(page: Page): Promise<string[]> {
  const texts = await page.locator(`${WORKBENCH.tab} ${WORKBENCH.tabLabel}`).allTextContents()
  return texts.map((t) => t.replace(/\s+/g, ' ').trim())
}

export function browseSection(page: Page, name: string): Locator {
  return page.locator(`${WORKBENCH.browseSection}[data-section="${name}"]`)
}

export function browseRow(page: Page, absPath: string, section = 'tree'): Locator {
  return browseSection(page, section).locator(`.ft-node[data-path="${absPath}"]`)
}

export function rowMenu(page: Page): Locator {
  return page.locator(WORKBENCH.rowMenu)
}

export function rowMenuItems(page: Page): Locator {
  return page.locator(WORKBENCH.rowMenuItem)
}

export function sessionWorkbenchOnDisk(
  env: E2EEnv,
  sessionId: string
): SessionWorkbenchState | null {
  return layoutOnDisk(env).panels?.[sessionId] ?? null
}

export function persistedTabsOnDisk(env: E2EEnv, sessionId: string): PersistedTab[] {
  return sessionWorkbenchOnDisk(env, sessionId)?.tabs ?? []
}

export function workbenchDefaultOnDisk(env: E2EEnv): boolean | null {
  return layoutOnDisk(env).workbench?.defaultOpen ?? null
}

function patchLayout(env: E2EEnv, patch: (doc: Record<string, unknown>) => void): void {
  const file = path.join(env.userData, 'layout.json')
  const doc = fs.existsSync(file)
    ? (JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>)
    : { version: 6, workspaces: [], workbench: { defaultOpen: true }, members: [], panels: {} }
  patch(doc)
  fs.writeFileSync(file, JSON.stringify(doc, null, 2))
}

export function seedWorkbench(
  env: E2EEnv,
  sessionId: string,
  state: SessionWorkbenchState | Record<string, unknown>
): void {
  patchLayout(env, (doc) => {
    const panels = (doc.panels ?? {}) as Record<string, unknown>
    panels[sessionId] = state
    doc.panels = panels
    doc.members = withMember(doc.members, sessionId)
  })
}

export function seedWorkbenchDefault(env: E2EEnv, defaultOpen: boolean): void {
  patchLayout(env, (doc) => {
    doc.workbench = { defaultOpen }
  })
}

export function writeLegacyV2Layout(env: E2EEnv, doc: LayoutV2): void {
  fs.writeFileSync(path.join(env.userData, 'layout.json'), JSON.stringify(doc, null, 2))
}

export interface ScratchpadFixture {
  dir: string
  md: string
  png: string
  ts: string
  tasksDir: string
  tasksFile: string
  siblingTasksDir: string
  siblingTasksFile: string
  remove(): void
}

export function seedScratchpad(
  env: E2EEnv,
  bucketDir: string,
  sessionId: string
): ScratchpadFixture {
  const sessionDir = path.join(env.scratchpadBase, encodeCwd(bucketDir), sessionId)
  const dir = path.join(sessionDir, 'scratchpad')
  const siblingTasksDir = path.join(sessionDir, 'tasks')
  fs.mkdirSync(path.join(dir, 'tasks'), { recursive: true })
  fs.mkdirSync(siblingTasksDir, { recursive: true })
  assertFixtureDir('seedScratchpad', dir)
  const put = (base: string, rel: string, body: string | Buffer): string => {
    const abs = path.join(base, rel)
    fs.writeFileSync(abs, body)
    return abs
  }
  return {
    dir,
    md: put(dir, 'notes.md', '# Scratch notes\n\nkoloft-e2e-scratch-md\n'),
    png: put(dir, 'shot.png', Buffer.from(PNG_1X1, 'base64')),
    ts: put(dir, 'helper.ts', 'export const scratchHelper = 1\n'),
    tasksDir: path.join(dir, 'tasks'),
    tasksFile: put(dir, 'tasks/plan.md', '# plan\n\nkoloft-e2e-scratch-task\n'),
    siblingTasksDir,
    siblingTasksFile: put(
      siblingTasksDir,
      'subagent.md',
      '# subagent\n\nkoloft-e2e-tasks-transcript\n'
    ),
    remove: () => fs.rmSync(dir, { recursive: true, force: true })
  }
}

export function answerFileDialog(env: E2EEnv, ...paths: string[]): void {
  fs.writeFileSync(env.fileDialogFile, paths.length ? paths.join('\n') + '\n' : '')
}

export function cancelFileDialog(env: E2EEnv): void {
  fs.rmSync(env.fileDialogFile, { force: true })
}

export function pendingFileDialogAnswers(env: E2EEnv): string[] {
  if (!fs.existsSync(env.fileDialogFile)) return []
  return fs.readFileSync(env.fileDialogFile, 'utf8').split('\n').filter(Boolean)
}

export {
  installGitSpawnLog,
  installStallingGit,
  gitSpawns,
  countGitSpawns,
  parseGitSpawns,
  filterGitSpawns,
  isAggregateDiff,
  WORKBENCH_GIT,
  waitGitQuiet
} from './gitSpawnLog'
export type { GitSpawn, GitSpawnFilter } from './gitSpawnLog'

export { setGuestLimit } from './env'

export async function showBrowse(page: Page, onWelcomePage = false): Promise<void> {
  if (!onWelcomePage) await waitPanelAttached(page)
  const panel = page.locator(WORKBENCH.panel)
  if (!(await panel.isVisible())) {
    await workbenchIcon(page).click()
    await expect(panel).toBeVisible({ timeout: 20_000 })
  }
  const pinned = page.locator(WORKBENCH.tabFiles)
  if (!(await pinned.getAttribute('class'))?.split(/\s+/).includes('on')) await pinned.click()
  const browse = page
    .locator(`${WORKBENCH.kindBar} .seg[aria-label="Files view"] button`)
    .filter({ hasText: 'Browse' })
  await expect(browse).toBeVisible({ timeout: 20_000 })
  if ((await browse.getAttribute('aria-pressed')) !== 'true') await browse.click()
  await expect(page.locator(`${WORKBENCH.panel} .fv`)).toHaveAttribute('data-view', 'browse', {
    timeout: 20_000
  })
}

export async function openInBrowse(
  page: Page,
  absPath: string,
  onWelcomePage = false
): Promise<void> {
  await showBrowse(page, onWelcomePage)
  const rootRow = page.locator(`${WORKBENCH.browseRows}.ft-root`)
  await expect(rootRow).toBeVisible({ timeout: 30_000 })
  const root = (await rootRow.getAttribute('data-path')) ?? ''
  if (absPath.startsWith(root + '/')) {
    const segs = absPath.slice(root.length + 1).split('/')
    let dir = root
    for (const seg of segs.slice(0, -1)) {
      dir += '/' + seg
      const row = browseRow(page, dir)
      await expect(row).toBeVisible({ timeout: 30_000 })
      if (!(await row.getAttribute('class'))?.split(/\s+/).includes('open')) await row.click()
      await expect(row).toHaveClass(/\bopen\b/, { timeout: 20_000 })
    }
  }
  await page
    .locator(`${WORKBENCH.browseRows}.ft-file[data-path="${absPath}"]`)
    .click({ timeout: 30_000 })
}

const TYPED_AFTER_THE_PASTE = ' and typed after the paste'

export async function putCommentOnFirstHunkInSession(
  page: Page,
  rel: string,
  note: string
): Promise<string> {
  const block = page.locator(`${WORKBENCH.panel} .cv-blk[data-path="${rel}"]`)
  const button = block.locator('.cv-cmt').first()
  await expect(button).toBeEnabled({ timeout: 60_000 })
  const header = (await block.locator('.cv-hunk-hd').first().textContent()) ?? ''
  await button.click()
  const box = block.locator('.cv-comment textarea')
  await box.fill(note)
  await box.press('Enter')
  await expect(block.locator('.cv-comment')).toHaveCount(0)
  await expect
    .poll(() => page.evaluate(() => !!document.activeElement?.closest('.term-island')))
    .toBe(true)
  return `${rel}\n\`\`\`diff\n${header}\n`
}

export async function commentOnFirstHunk(page: Page, rel: string, note: string): Promise<string> {
  const head = await putCommentOnFirstHunkInSession(page, rel, note)
  await page.keyboard.type(TYPED_AFTER_THE_PASTE)
  await page.keyboard.press('Enter')
  return head
}

export async function expectOnePromptFromTheComment(
  prompts: () => string[],
  head: string,
  note: string
): Promise<void> {
  const fromNote = (): string[] => prompts().filter((p) => p.includes(note))
  await expect.poll(fromNote, { timeout: 30_000 }).toHaveLength(1)
  const [prompt] = fromNote()
  expect(prompt.startsWith(head)).toBe(true)
  expect(prompt.endsWith('\n```\n\n' + note + TYPED_AFTER_THE_PASTE)).toBe(true)
}

export const PLAN_REL = 'docs/plan.md'
export const PLAN_WORDS = 'Give up after 3 tries'
const PLAN_LINE = '- Give up after 3 tries and post a note in the log.'
const PLAN = [
  '# Retry plan',
  '',
  'The sync job fails about once a day.',
  '',
  '- Wait 30 s before the second try.',
  PLAN_LINE,
  '- Keep the old token while waiting.',
  ''
].join('\n')

export function writePlan(dir: string, linesAbove = ''): string {
  const full = path.join(dir, PLAN_REL)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, linesAbove + PLAN)
  return full
}

export function passagePaste(
  place: string,
  lang: 'markdown' | 'html',
  source: string,
  words: string
): string {
  return `${place}\n\`\`\`${lang}\n${source}\n\`\`\`\nSelected: “${words}”\n\n`
}

export function planPassagePaste(line = 6): string {
  return passagePaste(`${PLAN_REL}:${line}`, 'markdown', PLAN_LINE, PLAN_WORDS)
}

interface Spot {
  x: number
  y: number
}

async function dragAcross(page: Page, from: Spot, to: Spot): Promise<void> {
  await page.mouse.move(from.x + 1, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x - 1, to.y, { steps: 6 })
  await page.mouse.up()
}

export async function selectFromTo(first: Locator, last = first): Promise<void> {
  await first.scrollIntoViewIfNeeded()
  const a = await first.boundingBox()
  const z = await last.boundingBox()
  if (!a || !z) throw new Error('the words to select are not on the page')
  await dragAcross(
    first.page(),
    { x: a.x, y: a.y + a.height / 2 },
    { x: z.x + z.width, y: z.y + z.height / 2 }
  )
}

export async function selectWords(page: Page, words: string, upTo = words): Promise<void> {
  const body = artifactBody(page).locator('.md-body')
  await expect(body).toContainText(upTo, { timeout: 30_000 })
  const at = await body.evaluate(
    (el, [first, last]) => {
      window.getSelection()?.removeAllRanges()
      const find = (w: string, scroll = false): DOMRect | null => {
        const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        while (walk.nextNode()) {
          const n = walk.currentNode as Text
          const i = n.data.indexOf(w)
          if (i < 0) continue
          if (scroll) n.parentElement?.scrollIntoView({ block: 'start' })
          const r = document.createRange()
          r.setStart(n, i)
          r.setEnd(n, i + w.length)
          return r.getBoundingClientRect()
        }
        return null
      }
      find(first, true)
      const a = find(first)
      const z = find(last)
      return a && z
        ? {
            from: { x: a.left, y: a.top + a.height / 2 },
            to: { x: z.right, y: z.top + z.height / 2 }
          }
        : null
    },
    [words, upTo]
  )
  if (!at) throw new Error(`"${words}" … "${upTo}" is not in the rendered text`)
  await dragAcross(page, at.from, at.to)
}

export function passageCommentButton(page: Page): Locator {
  return artifactBody(page).locator('.md-cmt')
}

export async function putPassageCommentInSession(
  page: Page,
  words: string,
  note: string
): Promise<string> {
  await selectWords(page, words)
  const button = passageCommentButton(page)
  await expect(button).toBeEnabled({ timeout: 60_000 })
  await button.click()
  const form = artifactBody(page).locator('.cv-comment')
  const head = (await form.locator('.cv-hunk-hd').textContent()) ?? ''
  await form.locator('textarea').fill(note)
  await putInSession(page, form, () => form.locator('textarea').press('Enter'))
  return head
}

export async function putInSession(
  page: Page,
  form: Locator,
  put: () => Promise<void>
): Promise<void> {
  await put()
  await expect(form).toHaveCount(0)
  await expect
    .poll(() => page.evaluate(() => !!document.activeElement?.closest('.term-island')))
    .toBe(true)
}

export async function typeAfterThePasteAndSend(page: Page): Promise<void> {
  await page.keyboard.type(TYPED_AFTER_THE_PASTE)
  await page.keyboard.press('Enter')
}

export async function commentOnPlan(page: Page, note: string): Promise<void> {
  await putPassageCommentInSession(page, PLAN_WORDS, note)
  await typeAfterThePasteAndSend(page)
}

export async function expectOnePromptFromThePassage(
  prompts: () => string[],
  note: string,
  paste = planPassagePaste()
): Promise<void> {
  const fromNote = (): string[] => prompts().filter((p) => p.includes(note))
  await expect.poll(fromNote, { timeout: 30_000 }).toHaveLength(1)
  expect(fromNote()[0]).toBe(paste + note + TYPED_AFTER_THE_PASTE)
}

export async function mentionPlanThenAsk(
  page: Page,
  planPath: string,
  words: string
): Promise<void> {
  await openInBrowse(page, planPath)
  await browseRow(page, planPath).click({ button: 'right' })
  await rowMenu(page).getByText('@ Inject into terminal', { exact: true }).click()
  await expect(rowMenu(page)).toHaveCount(0)
  await centerTerm(page).click()
  await page.keyboard.type(words)
  await page.keyboard.press('Enter')
}

export async function expectOnePromptFromTheMention(
  prompts: () => string[],
  words: string
): Promise<void> {
  const fromWords = (): string[] => prompts().filter((p) => p.includes(words))
  await expect.poll(fromWords, { timeout: 30_000 }).toHaveLength(1)
  expect(fromWords()[0]).toBe(`@${PLAN_REL} ${words}`)
}

// CC§18
export function outsideThePaste(prompt: string): string {
  return prompt.replace(/<pasted_content id="([^"]+)">[\s\S]*?<\/pasted_content id="\1">/g, '')
}

interface TranscriptRecord {
  type?: string
  subtype?: string
  isMeta?: boolean
  message?: { content?: unknown }
  attachment?: { type?: string; content?: unknown; hookEvent?: string }
}

function jsonlRecords(jsonl: string): TranscriptRecord[] {
  return jsonl.split('\n').flatMap((line) => {
    try {
      const record = JSON.parse(line)
      return record && typeof record === 'object' ? [record as TranscriptRecord] : []
    } catch {
      return []
    }
  })
}

export function claudePromptsIn(jsonl: string): string[] {
  return jsonlRecords(jsonl).flatMap((record) => {
    const content = record.type === 'user' ? record.message?.content : undefined
    return typeof content === 'string' ? [content] : []
  })
}

// CC§13
export function claudeSkillListingsIn(jsonl: string): string[] {
  return jsonlRecords(jsonl).flatMap(({ attachment }) =>
    attachment?.type === 'skill_listing' && typeof attachment.content === 'string'
      ? [attachment.content]
      : []
  )
}

function replyTextsOf(record: TranscriptRecord): string[] {
  const content = record.type === 'assistant' ? record.message?.content : undefined
  return Array.isArray(content)
    ? content.flatMap((part: { type?: string; text?: unknown }) =>
        part?.type === 'text' && typeof part.text === 'string' ? [part.text] : []
      )
    : []
}

export function claudeRepliesIn(jsonl: string): string[] {
  return jsonlRecords(jsonl).flatMap(replyTextsOf)
}

const CLAUDE_QUESTION_TOOL = 'AskUserQuestion'

function questionsAskedIn(record: TranscriptRecord): [string, string][] {
  const content = record.type === 'assistant' ? record.message?.content : undefined
  return Array.isArray(content)
    ? content.flatMap(
        (part: {
          type?: string
          id?: string
          name?: string
          input?: { questions?: { question?: unknown }[] }
        }) =>
          part?.type === 'tool_use' && part.name === CLAUDE_QUESTION_TOOL && part.id
            ? [
                [
                  part.id,
                  (part.input?.questions ?? [])
                    .map((q) => (typeof q?.question === 'string' ? q.question : ''))
                    .join('\n')
                ] as [string, string]
              ]
            : []
      )
    : []
}

function declinedQuestionIn(
  record: TranscriptRecord,
  asked: Map<string, string>
): string | undefined {
  const content = record.type === 'user' ? record.message?.content : undefined
  if (!Array.isArray(content)) return undefined
  const declined = content.find(
    (part: { type?: string; tool_use_id?: string; is_error?: boolean }) =>
      part?.type === 'tool_result' && part.is_error === true && asked.has(part.tool_use_id ?? '')
  ) as { tool_use_id: string } | undefined
  return declined && asked.get(declined.tool_use_id)
}

const CLAUDE_TOOL_INTERRUPT = '[Request interrupted by user for tool use]'

function isToolInterrupt(record: TranscriptRecord): boolean {
  const content = record.type === 'user' ? record.message?.content : undefined
  return (
    Array.isArray(content) &&
    content.some(
      (part: { type?: string; text?: unknown }) =>
        part?.type === 'text' && part.text === CLAUDE_TOOL_INTERRUPT
    )
  )
}

// CC§2 CC§14 CC§21 CC§37
export function claudeLastRepliesOfEndedTurnsIn(jsonl: string): string[] {
  const ended: string[] = []
  let lastReply = ''
  let stopWasBlocked = false
  const asked = new Map<string, string>()
  let declinedBeforeItsInterrupt: string | undefined
  for (const record of jsonlRecords(jsonl)) {
    for (const [id, question] of questionsAskedIn(record)) asked.set(id, question)
    const declined = declinedQuestionIn(record, asked)
    if (declined !== undefined) {
      declinedBeforeItsInterrupt = declined
      continue
    }
    if (declinedBeforeItsInterrupt !== undefined && isToolInterrupt(record)) {
      ended.push(lastReply || declinedBeforeItsInterrupt)
      declinedBeforeItsInterrupt = undefined
      continue
    }
    if (record.type === 'user' && !record.isMeta && typeof record.message?.content === 'string') {
      lastReply = ''
      declinedBeforeItsInterrupt = undefined
    } else if (
      record.attachment?.type === 'hook_blocking_error' &&
      record.attachment.hookEvent === 'Stop'
    )
      stopWasBlocked = true
    else if (record.type === 'system' && record.subtype === 'stop_hook_summary') {
      if (!stopWasBlocked) ended.push(lastReply)
      stopWasBlocked = false
      declinedBeforeItsInterrupt = undefined
    } else lastReply = replyTextsOf(record).at(-1) ?? lastReply
  }
  return ended
}

const A_QUESTION_ON_A_ROW_IS_LOOKED_FOR_EVERY_MS = 1_000
const A_QUESTION_LINE = 'Asks: '
const A_QUESTION_WITH_NO_TEXT_LINE = 'Asks you a question'
const A_PLAN_LINE = 'Asks: Approve this plan?'

// CC§14 CC§37
export function declineEachQuestionThatEndsATurn(page: Page): () => void {
  let looking = true
  const escSent = new Set<string>()
  void (async () => {
    while (looking) {
      const asking = await page
        .evaluate(() =>
          window.api.sessions
            .list()
            .then((all) => all.flatMap((s) => (s.asking ? [[s.tabId, s.asking]] : [])))
        )
        .catch((): string[][] => [])
      if (!looking || page.isClosed()) return
      const questions = asking.filter(
        ([, line]) =>
          (line.startsWith(A_QUESTION_LINE) && line !== A_PLAN_LINE) ||
          line === A_QUESTION_WITH_NO_TEXT_LINE
      )
      const open = new Set(questions.map(([tabId, line]) => `${tabId}\n${line}`))
      for (const key of escSent) if (!open.has(key)) escSent.delete(key)
      for (const [tabId, line] of questions) {
        const key = `${tabId}\n${line}`
        if (escSent.has(key)) continue
        escSent.add(key)
        test.info().annotations.push({ type: 'declined with Esc', description: line })
        await page
          .evaluate((id) => window.api.terminal.write(id, '\x1b'), tabId)
          .catch(() => undefined)
      }
      await new Promise((r) => setTimeout(r, A_QUESTION_ON_A_ROW_IS_LOOKED_FOR_EVERY_MS))
    }
  })()
  return () => {
    looking = false
  }
}

export function claudeToolResultsIn(jsonl: string): string[] {
  return jsonlRecords(jsonl).flatMap((record) => {
    const content = record.type === 'user' ? record.message?.content : undefined
    return Array.isArray(content)
      ? content.flatMap((part: { type?: string; content?: unknown }) => {
          if (part?.type !== 'tool_result') return []
          if (typeof part.content === 'string') return [part.content]
          return Array.isArray(part.content)
            ? [
                part.content
                  .map((c: { text?: unknown }) => (typeof c?.text === 'string' ? c.text : ''))
                  .join('')
              ]
            : []
        })
      : []
  })
}

export const ONE_FAILING_OF_FIVE: FakeGhCheck[] = [
  {
    name: 'check',
    bucket: 'fail',
    link: 'https://github.com/acme/widgets/actions/runs/36829650571/job/110263090912',
    workflow: 'CI'
  },
  ...['lint', 'build', 'docs', 'e2e'].map((name): FakeGhCheck => ({
    name,
    bucket: 'pass',
    link: 'https://github.com/acme/widgets/actions/runs/36829650571/job/1',
    workflow: 'CI'
  }))
]

export const FAILED_LOG =
  'check\tRun npm test\t2026-10-07T13:25:40.0000000Z AssertionError: expected 1 to be 2\n' +
  'check\tRun npm test\t2026-10-07T13:25:40.1000000Z ##[error]Process completed with exit code 1.\n'

export const FAILING_CHECK_PASTE_HEAD =
  'CI check "check" (workflow CI) failed on pull request #265 of acme/widgets.\n' +
  'Full log: https://github.com/acme/widgets/actions/runs/36829650571/job/110263090912\n\n' +
  '--- log excerpt (around the first error) ---\n' +
  'AssertionError: expected 1 to be 2\n' +
  '##[error]Process completed with exit code 1.'

export const PR_3_OF_KOLOFT = {
  owner: 'superkoh',
  repo: 'koloft',
  branch: 'dependabot/npm_and_yarn/vitejs/plugin-react-6.1.1',
  pr: 3
}

export const PR_3_CHECKS_LINE = 'Checks · 1 failing of 2'

export const PR_3_FAILING_CHECK_PASTE_HEAD =
  'CI check "check" (workflow CI) failed on pull request #3 of superkoh/koloft.\n' +
  'Full log: https://github.com/superkoh/koloft/actions/runs/35815732286/job/107036731098\n\n' +
  '--- log excerpt (around the first error) ---\n' +
  '##[group]Run npm ci\n' +
  'npm ci\n'

export const PR_3_NPM_ERROR = 'npm error code ERESOLVE'
export const PR_3_FIRST_ERROR_LINE = '##[error]Process completed with exit code 1.'

export async function sendFailingChecks(page: Page): Promise<void> {
  await page.locator('.wb-gh').click({ button: 'right' })
  await page.locator('.wb-ghmenu .mi', { hasText: 'Send failing checks' }).click()
  await expect
    .poll(() => page.evaluate(() => !!document.activeElement?.closest('.term-island')))
    .toBe(true)
  await page.keyboard.type(TYPED_AFTER_THE_PASTE)
  await page.keyboard.press('Enter')
}

export async function expectOnePromptFromTheChecks(
  prompts: () => string[],
  head = FAILING_CHECK_PASTE_HEAD
): Promise<string> {
  const fromChecks = (): string[] => prompts().filter((p) => p.startsWith(head))
  await expect.poll(fromChecks, { timeout: 30_000 }).toHaveLength(1)
  const [prompt] = fromChecks()
  expect(prompt.endsWith('\n\n' + TYPED_AFTER_THE_PASTE)).toBe(true)
  return prompt
}

export function claudePrompts(transcript: string): string[] {
  return fs.existsSync(transcript) ? claudePromptsIn(fs.readFileSync(transcript, 'utf8')) : []
}

export async function claudeTranscriptOf(page: Page, env: E2EEnv): Promise<string> {
  const tabId = await wsRows(page, 'ws-a').first().getAttribute('data-tab-id')
  await expect.poll(() => boundSessionId(page, tabId), { timeout: 30_000 }).toBeTruthy()
  return transcriptFile(env.home, env.workspaces.a, (await boundSessionId(page, tabId)) ?? '')
}

export const REPORT_REL = 'docs/report.html'
export const REPORT_WORDS = 'Give up after 3 tries'
const REPORT_LINE = `  <li><b id="limit">${REPORT_WORDS}</b> and post a note in the log.</li>`
const REPORT_NEXT_LINE = '  <li><span id="log">Clear the log</span> after a week.</li>'
const report = (moreOnThePage: string): string =>
  [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<title>Retry report</title>',
    '<style>',
    '  body { font: 16px/1.6 sans-serif; margin: 24px; }',
    '</style>',
    '</head>',
    '<body>',
    '<h1>Retry report</h1>',
    '<p>The sync job fails about once a day. In short:</p>',
    '<ul>',
    '  <li>Wait 30 s before the second try.</li>',
    `  <li>${REPORT_WORDS}.</li>`,
    '</ul>',
    '<h2>Steps</h2>',
    '<ol>',
    '  <li>Save the answer of the server.</li>',
    '  <li>Wait 30 s.</li>',
    '  <li>Try again with the same token.</li>',
    '  <li>Wait 60 s, then try once more.</li>',
    '  <li>Keep the old token while waiting.</li>',
    REPORT_LINE,
    REPORT_NEXT_LINE,
    '</ol>',
    '<p>Typed here: <input id="field"></p>',
    '<p><span id="made"></span></p>',
    '<script>document.getElementById("made").textContent = ["Built", "on", "Friday"].join(" ")</script>',
    moreOnThePage,
    '<div style="height: 3000px"></div>',
    '</body>',
    '</html>',
    ''
  ].join('\n')

export function writeReport(dir: string, rel = REPORT_REL, moreOnThePage = ''): string {
  const full = path.join(dir, rel)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, report(moreOnThePage))
  return full
}

export function reportPassagePaste(rel = REPORT_REL): string {
  return passagePaste(`${rel}:24`, 'html', REPORT_LINE, REPORT_WORDS)
}

export const REPORT_TWO_LINES = {
  place: `${REPORT_REL}:24-25`,
  words: `${REPORT_WORDS} and post a note in the log. Clear the log`,
  source: `${REPORT_LINE}\n${REPORT_NEXT_LINE}`
}

export function pageCommentButton(page: Page): Locator {
  return page.locator(`${WORKBENCH.panel} .wb-body > .md-cmt`)
}

export function pageCommentBox(page: Page): Locator {
  return page.locator(`${WORKBENCH.panel} .cv-comment:visible`)
}
