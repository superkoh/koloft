import fs from 'fs'
import path from 'path'
import { execFileSync } from 'child_process'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { installAgentFor, installCodex, type E2EEnv } from './helpers/env'
import { startCodex } from './helpers/codex'
import {
  type AgentName,
  boundSessionId,
  centerTerm,
  clickAppMenuItem,
  nativeIdInRow,
  newSessionInWith,
  openWorktreeSession,
  runIn,
  sendShortcut,
  sessionInRow,
  setNextSessionTitle,
  startSessionIn,
  transcriptFile,
  untilTheRowHoldsANewSession,
  waitBooted,
  wsRows
} from './helpers/p1'
import { setupChangeFixture, seedBrowseTree } from './helpers/filesFixture'
import {
  WORKBENCH,
  claudePrompts,
  commentOnFirstHunk,
  countGitSpawns,
  expectOnePromptFromTheComment,
  filesMenu,
  filterBtn,
  installGitSpawnLog,
  installStallingGit,
  isAggregateDiff,
  layoutState,
  openFileTab,
  openInBrowse,
  pickChip,
  seedWorkbenchDefault,
  showBrowse,
  showChanges,
  showFilesTab,
  shownPaths,
  waitGitQuiet,
  wbTabs,
  workbenchIcon,
  workbenchPanel,
  filesHalf
} from './helpers/workbench'

const CV = {
  row: '.wb-panel .cv-row',
  stream: '.wb-panel .cv-stream',
  block: '.wb-panel .cv-blk',
  blockSeg: '.seg[aria-label="Block view"]',
  expand: '.cv-exp:not(.cv-cmt)',
  hunk: '.cv-hunk',
  diffRow: '.idiff-row',
  undrawn: '.cv-undrawn',
  token: '.idiff-code > span',
  special: '.cv-special',
  total: '.wb-panel .cv-total',
  banner: '.cv-banner',
  empty: '.wb-panel .cv-empty'
} as const

const previewLabel = (page: Page): Locator => page.locator(WORKBENCH.previewDiffLabel)

const badge = (page: Page): Locator =>
  page.locator('.wb-panel .wb-rb[data-category="changes"] .wb-rb-n')
const titleDelta = (page: Page): Locator => page.locator('.wb-panel .wb-changes-title .ft-delta')
const fileTabs = (page: Page): Locator => page.locator(`${WORKBENCH.tab}:not(.pinned)`)
const reloadBtn = (page: Page): Locator => page.locator('.wb-bar .icobtn[aria-label="Reload"]')
const baseBtn = (page: Page): Locator =>
  page.locator('.wb-bar .seg button', { hasText: /^(base|vs HEAD) ▾$/ })

const rows = (page: Page): Locator => page.locator(CV.row)
const blocks = (page: Page): Locator => page.locator(CV.block)
const rowOf = (page: Page, rel: string): Locator => page.locator(`${CV.row}[data-path="${rel}"]`)
const blockOf = (page: Page, rel: string): Locator =>
  page.locator(`${CV.block}[data-path="${rel}"]`)
const stream = (page: Page): Locator => page.locator(CV.stream)

const GIT_KILLED_AFTER_MS = 3000
const SNAPBACK_SETTLE_MS = 1500

function hangStatusReadsWhileFlagged(
  env: E2EEnv,
  root: string
): { hangFromNowOn: string; hung: string } {
  const hangFromNowOn = path.join(env.home, 'git-status-hangs')
  const hung = path.join(env.home, 'git-status-hung')
  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
  fs.writeFileSync(
    path.join(env.fakeBin, 'git'),
    `#!/usr/bin/env bash\n` +
      `if [ -e "${hangFromNowOn}" ] && [ "$1" = "-C" ] && [ "$2" = "${root}" ]; then\n` +
      `  case " $* " in\n` +
      `    *" --name-status "*|*" --numstat "*) : > "${hung}"; exec sleep 60 ;;\n` +
      `  esac\n` +
      `fi\n` +
      `exec "${realGit}" "$@"\n`,
    { mode: 0o755 }
  )
  env.launchEnv.KOLOFT_GIT_TIMEOUT_MS = String(GIT_KILLED_AFTER_MS)
  return { hangFromNowOn, hung }
}

const transientBlockNotesIncludingTheSettledLookingOne = /^(Loading…|No diff available\.)$/

async function waitStream(page: Page, n: number, timeout = 30_000): Promise<void> {
  await expect(rows(page)).toHaveCount(n, { timeout })
  await expect(page.locator(`${CV.block}:not([data-ready="1"])`)).toHaveCount(0, { timeout })
  await expect(
    page.locator('.wb-panel .cv-note', {
      hasText: transientBlockNotesIncludingTheSettledLookingOne
    })
  ).toHaveCount(0, { timeout })
}

async function activeView(page: Page): Promise<string | null> {
  const fv = page.locator(`${WORKBENCH.panel} .fv`)
  return (await fv.count()) === 0 ? null : fv.first().getAttribute('data-view')
}

const scrollTop = (page: Page): Promise<number> => stream(page).evaluate((el) => el.scrollTop)

function blockTop(page: Page, rel: string): Promise<number> {
  return blockOf(page, rel).evaluate((el) => (el as HTMLElement).offsetTop)
}

async function jumpToTheMiddleOfAndLetTheStreamSeeIt(page: Page, rel: string): Promise<void> {
  await stream(page).evaluate(async (el, rel) => {
    const block = el.querySelector<HTMLElement>(`.cv-blk[data-path="${rel}"]`)!
    el.scrollTop = block.offsetTop + block.offsetHeight / 2 - el.clientHeight / 2
    await new Promise<void>((seen) => {
      const notifiedAfterTheStreamsOwnObserver = new IntersectionObserver(
        () => {
          notifiedAfterTheStreamsOwnObserver.disconnect()
          seen()
        },
        { root: el }
      )
      notifiedAfterTheStreamsOwnObserver.observe(block)
    })
  }, rel)
}

function activeFindMatch(page: Page): Promise<{ line: string | null; inView: boolean } | null> {
  return page.evaluate(() => {
    const r = [...(CSS.highlights.get('find-active') ?? [])][0] as Range | undefined
    const s = document.querySelector('.wb-panel .cv-stream')
    if (!r || !s) return null
    const box = r.getBoundingClientRect()
    const view = s.getBoundingClientRect()
    return {
      line: r.startContainer.parentElement?.closest('.idiff-code')?.textContent ?? null,
      inView: box.height > 0 && box.top >= view.top && box.bottom <= view.bottom
    }
  })
}

async function openChanges(page: Page, ws = 'ws-a', method?: AgentName): Promise<void> {
  await startSessionIn(page, ws, { method })
  await expect(workbenchPanel(page)).toBeVisible({ timeout: 25_000 })
  await showChanges(page)
}

async function openChangesTyping(page: Page, agent: AgentName, line: string): Promise<void> {
  if (agent === 'Antigravity') {
    await newSessionInWith(page, 'ws-a', agent)
    await expect(wsRows(page, 'ws-a')).toHaveCount(1, { timeout: 30_000 })
    await runIn(page, centerTerm(page), line)
    await expect(workbenchPanel(page)).toBeVisible({ timeout: 30_000 })
    await showChanges(page)
  } else {
    await openChanges(page, 'ws-a', agent === 'Claude' ? undefined : agent)
    await runIn(page, centerTerm(page), line)
  }
}

async function relaunchWithGitLog(
  app: ElectronApplication,
  env: E2EEnv
): Promise<{ app: ElectronApplication; page: Page }> {
  await app.close().catch(() => {})
  installGitSpawnLog(env)
  const next = await launchApp(env)
  const page = await next.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await waitBooted(page)
  return { app: next, page }
}

test.describe('Workbench files tab: the Changes half — one diff stream beside a file list', () => {
  test('WB-C01: clicking a row scrolls the stream to its anchor, mints no tab, and leaves every other block mounted as the same DOM node', async ({
    page,
    env
  }) => {
    const fx = setupChangeFixture(env.workspaces.a)
    fx.modifyTracked(5)
    await openChanges(page)
    await waitStream(page, 5)

    const tabsBefore = await wbTabs(page).count()
    expect(await shownPaths(page)).toEqual([
      'src/change-1.ts',
      'src/change-2.ts',
      'src/change-3.ts',
      'src/change-4.ts',
      'src/change-5.ts'
    ])

    await page.evaluate(() => {
      const el = document.querySelector('.cv-blk[data-path="src/change-3.ts"]') as
        (HTMLElement & { __koloftProbe?: string }) | null
      if (el) el.__koloftProbe = 'block-3'
    })
    expect(await blockOf(page, 'src/change-3.ts').locator(CV.diffRow).count()).toBeGreaterThan(0)

    await rowOf(page, 'src/change-4.ts').click()

    const want4 = await blockTop(page, 'src/change-4.ts')
    await expect
      .poll(async () => {
        const [top, max] = await stream(page).evaluate((el) => [
          el.scrollTop,
          el.scrollHeight - el.clientHeight
        ])
        return top === Math.min(want4, max)
      })
      .toBe(true)
    expect(await scrollTop(page)).toBeGreaterThan(0)
    expect(await wbTabs(page).count()).toBe(tabsBefore)

    await stream(page).evaluate((el) => {
      el.scrollTop = 0
    })
    await expect(blockOf(page, 'src/change-3.ts').locator(CV.diffRow).first()).toBeVisible()
    const survived = await page.evaluate(
      () =>
        (
          document.querySelector('.cv-blk[data-path="src/change-3.ts"]') as
            (HTMLElement & { __koloftProbe?: string }) | null
        )?.__koloftProbe ?? null
    )
    expect(survived).toBe('block-3')
  })

  test('WB-C02: a changed .md is diff-only in the stream, and ↗ splits it out as Rendered', async ({
    page,
    env
  }) => {
    const fx = setupChangeFixture(env.workspaces.a)
    fx.modifyMarkdown()
    await openChanges(page)
    await waitStream(page, 1)

    const blk = blockOf(page, 'docs/guide.md')
    await expect(blk.locator(CV.diffRow).first()).toBeVisible()
    expect(await blk.locator('.md-body').count()).toBe(0)
    expect(await blk.locator('.wb-artifact').count()).toBe(0)

    const seg = blk.locator(CV.blockSeg)
    expect(await seg.locator('button').allTextContents()).toEqual(['Diff', 'Source', '↗ New tab'])

    await seg.locator('button', { hasText: '↗ New tab' }).click()
    await expect(workbenchPanel(page)).toHaveAttribute('data-category', 'files')
    await expect(fileTabs(page)).toHaveCount(1)
    await expect(page.locator(WORKBENCH.viewSegOn)).toHaveText('Rendered', { timeout: 20_000 })
  })

  test('WB-C03: ⤢ expands one file to full context, leaves the others alone, and ↻ collapses it', async ({
    page,
    env
  }) => {
    const fx = setupChangeFixture(env.workspaces.a)
    fx.modifyTracked(2)
    await openChanges(page)
    await waitStream(page, 2)

    const x = blockOf(page, 'src/change-1.ts')
    const y = blockOf(page, 'src/change-2.ts')
    const compactX = await x.locator(CV.diffRow).count()
    const compactY = await y.locator(CV.diffRow).count()
    const rowCeilingAtGitDefaultContextFor40LineFile = 12
    const rowFloorAtFullContextFor40LineFile = 30
    expect(compactX).toBeLessThan(rowCeilingAtGitDefaultContextFor40LineFile)
    expect(compactY).toBeLessThan(rowCeilingAtGitDefaultContextFor40LineFile)

    await x.locator(CV.expand).click()
    await expect(x.locator(CV.expand)).toHaveAttribute('aria-pressed', 'true')
    await expect
      .poll(() => x.locator(CV.diffRow).count())
      .toBeGreaterThan(rowFloorAtFullContextFor40LineFile)
    expect(await y.locator(CV.diffRow).count()).toBe(compactY)

    await reloadBtn(page).click()
    await expect.poll(() => x.locator(CV.diffRow).count(), { timeout: 20_000 }).toBe(compactX)
    await expect(x.locator(CV.expand)).toHaveAttribute('aria-pressed', 'false')
    expect(await y.locator(CV.diffRow).count()).toBe(compactY)
  })

  test('a ⤢ expanded file that leaves the change set is forgotten: later polls pull no full diff for it, and it comes back folded', async ({
    app,
    env
  }) => {
    const fx = setupChangeFixture(env.workspaces.a)
    fx.modifyTracked(2)
    const [leaves, stays] = fx.paths.changeable
    const relaunched = await relaunchWithGitLog(app, env)
    const p = relaunched.page
    const fullDiffsOf = (abs: string): number =>
      countGitSpawns(env, {
        subcommand: 'diff',
        argv: (argv) => argv.includes(abs) && argv.some((a) => a.startsWith('-U'))
      })
    const aggregates = (): number => countGitSpawns(env, { argv: isAggregateDiff })
    try {
      await openChanges(p)
      await waitStream(p, 2)
      const x = blockOf(p, 'src/change-1.ts')
      await x.locator(CV.expand).click()
      await expect(x.locator(CV.expand)).toHaveAttribute('aria-pressed', 'true')
      await expect.poll(() => fullDiffsOf(leaves), { timeout: 20_000 }).toBeGreaterThan(0)

      fx.git('checkout', '--', leaves)
      await expect(rows(p)).toHaveCount(1, { timeout: 30_000 })
      await waitGitQuiet(env)

      const fullBefore = fullDiffsOf(leaves)
      const aggBefore = aggregates()
      fx.editTracked(stays)
      await expect.poll(aggregates, { timeout: 30_000 }).toBeGreaterThan(aggBefore)
      await waitGitQuiet(env)
      expect(fullDiffsOf(leaves)).toBe(fullBefore)

      fx.editTracked(leaves)
      await waitStream(p, 2)
      await waitGitQuiet(env)
      await expect(x.locator(CV.expand)).toHaveAttribute('aria-pressed', 'false')
      expect(fullDiffsOf(leaves)).toBe(fullBefore)
    } finally {
      await relaunched.app.close().catch(() => {})
    }
  })

  test('WB-C19: ✎ comment pastes the path and the hunk in a diff fence into the session’s input box and types the note after it, unsent, with the caret in the session; it is greyed while an approval is up', async ({
    page,
    env
  }) => {
    const fx = setupChangeFixture(env.workspaces.a)
    fx.modifyTracked(1)
    await openChanges(page)
    await waitStream(page, 1)
    const tabId = await wsRows(page, 'ws-a').first().getAttribute('data-tab-id')
    const sessionId = (await boundSessionId(page, tabId)) ?? ''
    const transcript = transcriptFile(env.home, env.workspaces.a, sessionId)

    const note = 'WB-C19 keep the old name'
    const head = await commentOnFirstHunk(page, 'src/change-1.ts', note)
    await expectOnePromptFromTheComment(() => claudePrompts(transcript), head, note)

    const comment = blockOf(page, 'src/change-1.ts').locator('.cv-cmt').first()
    await runIn(page, centerTerm(page), '/need-approval')
    await expect(comment).toBeDisabled({ timeout: 30_000 })
    await runIn(page, centerTerm(page), 'back to work')
    await expect(comment).toBeEnabled({ timeout: 30_000 })
  })

  test('WB-C04: merge-base lists the committed and the uncommitted change; vs HEAD lists only the uncommitted', async ({
    page,
    env
  }) => {
    const fx = setupChangeFixture(env.workspaces.a)
    const fb = fx.featureBranch()
    expect(fx.rel(fb.committed)).toBe('src/change-1.ts')
    expect(fx.rel(fb.uncommitted)).toBe('src/change-2.ts')

    await openChanges(page)
    await waitStream(page, 2)
    await expect(baseBtn(page)).toHaveText(/^base ▾$/)
    expect(await shownPaths(page)).toEqual(['src/change-1.ts', 'src/change-2.ts'])

    await baseBtn(page).click()
    await filesMenu(page).getByRole('menuitemradio', { name: 'vs HEAD' }).click()
    await expect(baseBtn(page)).toHaveText(/^vs HEAD ▾$/)

    await waitStream(page, 1)
    expect(await shownPaths(page)).toEqual(['src/change-2.ts'])
    await expect(blockOf(page, 'src/change-2.ts').locator(CV.diffRow).first()).toBeVisible()
  })

  test('at the narrowest Workbench, vs HEAD with 10+ changes, the Changes bar keeps Reload and full width inside it, and full width still clicks', async ({
    page,
    env
  }) => {
    const fx = setupChangeFixture(env.workspaces.a)
    fx.modifyTracked(7)
    fx.modifyMarkdown()
    fx.modifyHtml()
    fx.addUntracked('src/new-1.ts')
    fx.addUntracked('src/new-2.ts')
    fx.addUntracked('src/new-3.ts')

    await openChanges(page)
    const gutter = page.locator('.center-row .gutter-v').last()
    const grip = (await gutter.boundingBox())!
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
    await page.mouse.down()
    await page.mouse.move(grip.x + 4000, grip.y + grip.height / 2, { steps: 12 })
    await page.mouse.up()
    expect((await workbenchPanel(page).boundingBox())!.width).toBeLessThan(470)

    await baseBtn(page).click()
    await filesMenu(page).getByRole('menuitemradio', { name: 'vs HEAD' }).click()
    await expect(baseBtn(page)).toHaveText(/^vs HEAD ▾$/)
    await waitStream(page, 12)

    const bar = page.locator(`${WORKBENCH.kindBar}.wb-changes-bar`)
    expect(await bar.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    const barBox = (await bar.boundingBox())!
    for (const button of [reloadBtn(page), page.locator(WORKBENCH.fullWidth)]) {
      const box = (await button.boundingBox())!
      expect(box.x).toBeGreaterThanOrEqual(barBox.x)
      expect(box.x + box.width).toBeLessThanOrEqual(barBox.x + barBox.width)
    }
    await page.locator(WORKBENCH.fullWidth).click()
    await expect.poll(() => layoutState(page)).toBe('T3')
  })

  test('WB-C06: the three filter groups AND together, and Docs is markdown + html', async ({
    page,
    env
  }) => {
    const fx = setupChangeFixture(env.workspaces.a)
    const mixed = fx.mixedOwnershipSet()

    await openChanges(page)
    await runIn(page, centerTerm(page), `/write ${mixed.agentTsRel}`)
    await runIn(page, centerTerm(page), `/write ${mixed.agentMdRel}`)
    await showChanges(page)
    await waitStream(page, 4)
    expect(await shownPaths(page)).toEqual([
      'docs/agent-notes.md',
      'src/agent-notes.ts',
      'src/change-1.ts',
      'src/legacy.ts'
    ])
    expect(fx.rel(mixed.external)).toBe('src/change-1.ts')
    expect(fx.rel(mixed.deleted)).toBe('src/legacy.ts')

    await pickChip(page, 'Ownership', 'session')
    await expect
      .poll(() => shownPaths(page), { timeout: 30_000 })
      .toEqual(['docs/agent-notes.md', 'src/agent-notes.ts'])

    await pickChip(page, 'Type', 'docs')
    await expect.poll(() => shownPaths(page)).toEqual(['docs/agent-notes.md'])

    await pickChip(page, 'Ownership', 'all')
    await pickChip(page, 'Type', 'all')
    await expect.poll(() => shownPaths(page)).toHaveLength(4)

    await pickChip(page, 'Status', 'deleted')
    await expect.poll(() => shownPaths(page)).toEqual(['src/legacy.ts'])
    await filterBtn(page).click()
    await expect(
      page.locator('.fv-fgroup[aria-label="Status"] .ft-chip[data-chip="all"]')
    ).toHaveAttribute('aria-checked', 'false')
    await page.keyboard.press('Escape')
  })

  test('WB-C07: rename / binary / deleted / conflict are one summary row each, and only the rename opens', async ({
    page,
    env
  }) => {
    const fx = setupChangeFixture(env.workspaces.a)
    const st = fx.specialStates()
    expect(fx.unmergedPaths()).toContain('src/conflict.ts')

    await openChanges(page)
    await waitStream(page, 4)

    const kinds = Object.fromEntries(
      (await blocks(page).evaluateAll((els) =>
        els.map((e) => [(e as HTMLElement).dataset.path, (e as HTMLElement).dataset.kind])
      )) as [string, string][]
    )
    expect(kinds).toEqual({
      'assets/logo.png': 'binary',
      'src/conflict.ts': 'conflict',
      'src/legacy.ts': 'deleted',
      'src/newname.ts': 'renamed'
    })
    expect(fx.rel(st.renamed.to)).toBe('src/newname.ts')
    expect(fx.rel(st.binary)).toBe('assets/logo.png')
    expect(fx.rel(st.deleted)).toBe('src/legacy.ts')
    expect(fx.rel(st.conflicted)).toBe('src/conflict.ts')

    for (const rel of ['assets/logo.png', 'src/conflict.ts', 'src/legacy.ts']) {
      const blk = blockOf(page, rel)
      await expect(blk.locator(CV.special)).toHaveCount(1)
      expect(await blk.locator(CV.diffRow).count()).toBe(0)
      await blk.locator(CV.special).click()
      expect(await blk.locator(CV.diffRow).count()).toBe(0)
    }

    const ren = blockOf(page, 'src/newname.ts')
    await expect(ren.locator('.cv-rename')).toHaveAttribute('aria-expanded', 'false')
    await expect(ren.locator('.cv-rename')).toHaveText(/Renamed from src\/oldname\.ts/)
    expect(await ren.locator(CV.diffRow).count()).toBe(0)
    await ren.locator('.cv-rename').click()
    await expect(ren.locator('.cv-rename')).toHaveAttribute('aria-expanded', 'true')
    const paired = await ren.locator(CV.diffRow).count()
    expect(paired).toBeGreaterThan(0)
    expect(paired, 'an unpaired rename degrades into a whole-file delete plus add').toBeLessThan(20)
  })

  test('WB-C08: untracked and binary rows show a status letter but no ±N', async ({
    page,
    env
  }) => {
    const fx = setupChangeFixture(env.workspaces.a)
    fx.modifyTracked(1)
    fx.addUntracked()
    fx.changeBinary()

    await openChanges(page)
    await waitStream(page, 3)

    const untracked = rowOf(page, 'src/brand-new.ts')
    const binary = rowOf(page, 'assets/logo.png')
    const tracked = rowOf(page, 'src/change-1.ts')

    await expect(untracked.locator('.ft-gbadge')).toHaveText('U')
    expect(await untracked.locator('.ft-delta').count()).toBe(0)
    await expect(binary.locator('.ft-gbadge')).toHaveText('M')
    expect(await binary.locator('.ft-delta').count()).toBe(0)
    await expect(tracked.locator('.ft-delta .add')).toHaveText('+1')
    await expect(tracked.locator('.ft-delta .del')).toHaveText('−1')
  })

  test('the file list totals the change set, and the total follows the filter', async ({
    page,
    env
  }) => {
    const fx = setupChangeFixture(env.workspaces.a)
    fx.modifyTracked(3)
    fx.modifyMarkdown()
    fx.addUntracked()

    await openChanges(page)
    await waitStream(page, 5)

    const total = page.locator(CV.total)
    await expect(total.locator('.cv-total-n')).toHaveText('5 files · 1 not counted')
    await expect(total.locator('.ft-delta .add')).toHaveText('+4')
    await expect(total.locator('.ft-delta .del')).toHaveText('−4')
    await expect(total).toHaveAttribute(
      'title',
      '5 files listed · 4 added, 4 removed. 1 of them brings no line count (new, binary, or git gave none).'
    )
    await expect(total).toHaveAttribute('data-partial', '1')

    await pickChip(page, 'Type', 'docs')
    await expect.poll(() => shownPaths(page)).toEqual(['docs/guide.md'])
    await expect(total.locator('.cv-total-n')).toHaveText('1 file')
    await expect(total.locator('.ft-delta .add')).toHaveText('+1')
    await expect(total.locator('.ft-delta .del')).toHaveText('−1')
    await expect(badge(page)).toHaveText('5')
    await expect(titleDelta(page)).toHaveText('+4−4')
    await expect(total).not.toHaveAttribute('data-partial', '1')

    fx.editTracked(fx.paths.markdown)
    await expect(total.locator('.ft-delta .add')).toHaveText('+2', { timeout: 30_000 })
  })

  test('the change-set summary stays put while the file list scrolls', async ({ page, env }) => {
    const fx = setupChangeFixture(env.workspaces.a)
    const p = fx.paths
    const tracked = [
      ...p.changeable,
      p.markdown,
      p.html,
      p.htm,
      p.agentTs,
      p.agentTsB,
      p.agentMd,
      p.deepFile,
      p.readme,
      p.deletable,
      p.renameSource,
      p.conflictFile,
      p.huge,
      ...p.bulk
    ]
    for (const abs of tracked) fx.editTracked(abs)
    for (let i = 0; i < 4; i++) fx.addUntracked(`src/extra-${i}.ts`)

    await openChanges(page)
    await expect(rows(page)).toHaveCount(tracked.length + 4, { timeout: 60_000 })

    const list = page.locator('.wb-panel .cv-list')
    const total = page.locator(CV.total)
    await expect(total).toBeVisible()
    const room = await list.evaluate((el) => el.scrollHeight - el.clientHeight)
    expect(room).toBeGreaterThan(0)

    const topInPanelSoTheIslandRiseInMovesBothAlike = (): Promise<number> =>
      total.evaluate((el) => {
        const panel = el.closest('.wb-panel')!.getBoundingClientRect()
        return Math.round(el.getBoundingClientRect().y - panel.y)
      })
    const before = await topInPanelSoTheIslandRiseInMovesBothAlike()
    await list.evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
    expect(await list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
    expect(await topInPanelSoTheIslandRiseInMovesBothAlike()).toBe(before)
  })

  test('a directory split by its subdirectory leaves no orphaned rows — across a poll, or a session switch', async ({
    page,
    env
  }) => {
    const fx = setupChangeFixture(env.workspaces.a)
    fx.modifyTracked(2)
    fx.addUntracked('src/lib/util.ts')
    fx.addUntracked('src/zz-late.ts')

    await openChanges(page)
    await waitStream(page, 4)

    fx.modifyMarkdown()
    await expect(rowOf(page, 'docs/guide.md')).toHaveCount(1, { timeout: 30_000 })
    expect
      .soft(await shownPaths(page))
      .toEqual([
        'docs/guide.md',
        'src/change-1.ts',
        'src/change-2.ts',
        'src/zz-late.ts',
        'src/lib/util.ts'
      ])

    const fb = setupChangeFixture(env.workspaces.b)
    fb.modifyTracked(1)
    await startSessionIn(page, 'ws-b')
    await showChanges(page)
    await expect.poll(() => shownPaths(page), { timeout: 30_000 }).toEqual(['src/change-1.ts'])
  })

  test('WB-C09: an external write updates one block and the badge without moving the viewport', async ({
    page,
    env
  }) => {
    const fx = setupChangeFixture(env.workspaces.a)
    fx.modifyTracked(5)

    await openChanges(page)
    await waitStream(page, 5)
    await expect(badge(page)).toHaveText('5')

    await rowOf(page, 'src/change-4.ts').click()
    const anchoredTop = await scrollTop(page)
    expect(anchoredTop).toBeGreaterThan(0)
    const anchorOffset = await blockTop(page, 'src/change-4.ts')

    const y = blockOf(page, 'src/change-5.ts')
    expect(await y.locator(CV.hunk).count()).toBe(1)

    fx.editTracked(fx.paths.changeable[4])
    await expect.poll(() => y.locator(CV.hunk).count(), { timeout: 30_000 }).toBe(2)
    await expect(rowOf(page, 'src/change-5.ts').locator('.ft-delta .add')).toHaveText('+2')
    await expect(rowOf(page, 'src/change-5.ts').locator('.ft-delta .del')).toHaveText('−2')

    expect(await scrollTop(page)).toBe(anchoredTop)
    expect(await blockTop(page, 'src/change-4.ts')).toBe(anchorOffset)

    fx.addUntracked('src/zz-late.ts')
    await expect(badge(page)).toHaveText('6', { timeout: 30_000 })
    await expect(rowOf(page, 'src/zz-late.ts')).toHaveCount(1)
    expect(await scrollTop(page)).toBe(anchoredTop)
  })

  test('⌥⌘↓ and ⌥⌘↑ step the stream to the next and the previous changed file while the caret stays in the session terminal, and the key never reaches the session', async ({
    page,
    env
  }) => {
    setupChangeFixture(env.workspaces.a).modifyTracked(5)
    await openChanges(page)
    await waitStream(page, 5)

    const topOf = async (rel: string): Promise<number> => {
      await rowOf(page, rel).click()
      return scrollTop(page)
    }
    const second = await topOf('src/change-2.ts')
    const third = await topOf('src/change-3.ts')
    expect(third).toBeGreaterThan(second)
    expect(await topOf('src/change-1.ts')).toBe(0)

    await centerTerm(page).click()
    const screenBefore = await centerTerm(page).innerText()
    await page.keyboard.press('Alt+Meta+ArrowDown')
    await expect.poll(() => scrollTop(page)).toBe(second)
    await page.keyboard.press('Alt+Meta+ArrowDown')
    await expect.poll(() => scrollTop(page)).toBe(third)
    await page.keyboard.press('Alt+Meta+ArrowUp')
    await expect.poll(() => scrollTop(page)).toBe(second)

    for (const _press of [3, 4, 5, 'one past the last']) {
      await page.keyboard.press('Alt+Meta+ArrowDown')
    }
    await expect(rowOf(page, 'src/change-5.ts')).toHaveClass(/\bactive\b/)
    await page.keyboard.press('Alt+Meta+ArrowUp')
    await expect(rowOf(page, 'src/change-4.ts')).toHaveClass(/\bactive\b/)

    expect(await page.evaluate(() => !!document.activeElement?.closest('.term-island'))).toBe(true)
    expect(await centerTerm(page).innerText()).toBe(screenBefore)
  })

  test('WB-C10: the badge counts every change, not the filtered ones, and survives ↻', async ({
    page,
    env
  }) => {
    const fx = setupChangeFixture(env.workspaces.a)
    fx.modifyTracked(4)
    fx.modifyMarkdown()
    fx.modifyHtml()

    await openChanges(page)
    await waitStream(page, 6)
    await expect(badge(page)).toHaveText('6')

    await pickChip(page, 'Type', 'docs')
    await expect.poll(() => shownPaths(page)).toEqual(['docs/guide.md', 'docs/report.html'])
    await expect(badge(page)).toHaveText('6')

    fx.editTracked(fx.paths.changeable[4])
    await expect(badge(page)).toHaveText('7', { timeout: 30_000 })
    expect(await shownPaths(page)).toEqual(['docs/guide.md', 'docs/report.html'])

    await reloadBtn(page).click()
    await expect(badge(page)).toHaveText('7')
    await expect.poll(() => shownPaths(page)).toEqual(['docs/guide.md', 'docs/report.html'])
    await expect(blockOf(page, 'docs/guide.md').locator(CV.diffRow).first()).toBeVisible()

    await pickChip(page, 'Type', 'all')
    await expect.poll(() => shownPaths(page)).toHaveLength(7)
    await expect(badge(page)).toHaveText('7')
  })

  test('WB-C11: an over-sized change set shows the truncation banner and labels what was cut off', async ({
    page,
    env
  }) => {
    test.slow()
    test.setTimeout(240_000)
    const fx = setupChangeFixture(env.workspaces.a)
    fx.overflowAggregateDiff()
    fx.modifyTracked(1)

    await openChanges(page)
    await expect(rows(page)).toHaveCount(2, { timeout: 180_000 })

    const banner = page.locator(CV.banner)
    await expect(banner).toHaveCount(1, { timeout: 180_000 })
    await expect(banner).toHaveText(/^Change set too large — showing the first \d+ files\.$/)

    const huge = blockOf(page, 'bulk/huge.txt')
    await expect(huge.locator('.cv-bigdiff')).toBeVisible({ timeout: 60_000 })
    await expect(huge.locator(CV.diffRow)).toHaveCount(0)
    await huge.locator('.cv-bigdiff').click()
    await expect(huge.locator(CV.diffRow).first()).toBeVisible({ timeout: 60_000 })
    await expect(blockOf(page, 'src/change-1.ts').locator('.cv-note')).toHaveText(
      'Not shown — the change set was truncated.'
    )
  })

  test('WB-C12: a clean repo shows the empty state with the base and filter controls still usable', async ({
    page,
    env
  }) => {
    const fx = setupChangeFixture(env.workspaces.a)
    expect(fx.isClean()).toBe(true)

    await openChanges(page)
    await expect(page.locator(CV.empty)).toHaveText('No changes against the base.', {
      timeout: 30_000
    })
    expect(await rows(page).count()).toBe(0)
    await expect(badge(page)).toHaveCount(0)
    await expect(page.locator('.wb-panel .wb-changes-title')).toHaveText('Changes')

    await baseBtn(page).click()
    await expect(filesMenu(page)).toBeVisible()
    await filesMenu(page).getByRole('menuitemradio', { name: 'vs HEAD' }).click()
    await expect(baseBtn(page)).toHaveText(/^vs HEAD ▾$/)
    await expect(page.locator(CV.empty)).toHaveText('No changes against the base.')

    await filterBtn(page).click()
    await expect(page.locator('.fv-filters .fv-fgroup')).toHaveCount(3)
    await page.keyboard.press('Escape')
  })

  test('WB-C13: a non-git workspace fails Changes only — no whole-tab placeholder, and Browse still lists and opens files', async ({
    page,
    env
  }) => {
    const paths = seedBrowseTree(env.workspaces.a)
    expect(fs.existsSync(`${env.workspaces.a}/.git`)).toBe(false)

    await openChanges(page)
    await expect(page.locator(CV.empty)).toHaveText('Not a git repository.', { timeout: 30_000 })
    expect(await page.locator('.wb-panel .fv.fv-empty').count()).toBe(0)

    await openInBrowse(page, paths.deepFile)
    await expect(page.locator(WORKBENCH.readingTitle)).toContainText('beacon.ts', {
      timeout: 30_000
    })
    await expect(page.locator(WORKBENCH.readingBody)).toBeVisible()
  })

  test('WB-C14: a deleted worktree shows the placeholder, keeps other tabs readable, and stops polling', async ({
    app,
    page,
    env
  }) => {
    const fx = setupChangeFixture(env.workspaces.a)
    fx.modifyTracked(2)
    const relaunched = await relaunchWithGitLog(app, env)
    const p = relaunched.page
    try {
      await openChanges(p)
      await waitStream(p, 2)

      await openFileTab(p, env, `${env.workspaces.b}/README.md`)
      await expect(p.locator(`${WORKBENCH.artifact}:visible`)).toContainText('koloft-e2e-bravo', {
        timeout: 30_000
      })
      await filesHalf(p, 'Changes').click()
      await expect(workbenchPanel(p)).toHaveAttribute('data-category', 'changes')

      const errors: string[] = []
      p.on('pageerror', (e) => errors.push(String(e)))

      fs.rmSync(env.workspaces.a, { recursive: true, force: true })

      await expect(p.locator('.wb-panel .fv.fv-empty')).toHaveText(
        'This directory no longer exists.',
        { timeout: 60_000 }
      )
      await showFilesTab(p)
      await expect(p.locator('.wb-panel .fv.fv-empty')).toHaveText(
        'This directory no longer exists.'
      )

      const quiet = await waitGitQuiet(env, { root: env.workspaces.a })
      await p.waitForTimeout(10_000)
      expect(countGitSpawns(env, { root: env.workspaces.a })).toBe(quiet)
      expect(errors).toEqual([])

      await p.locator(WORKBENCH.tab).filter({ hasText: 'README.md' }).click()
      await expect(p.locator(`${WORKBENCH.artifact}:visible`)).toContainText('koloft-e2e-bravo')
    } finally {
      await relaunched.app.close().catch(() => {})
    }
  })

  test('WB-C15: two sessions on one worktree share the change set and differ only by ownership', async ({
    page,
    env
  }) => {
    const fx = setupChangeFixture(env.workspaces.a)

    setNextSessionTitle(env, 'Session A')
    await openChanges(page)
    await runIn(page, centerTerm(page), `/write ${fx.rel(fx.paths.agentTs)}`)

    setNextSessionTitle(env, 'Session B')
    await startSessionIn(page, 'ws-a')
    await expect(workbenchPanel(page)).toBeVisible({ timeout: 25_000 })
    await runIn(page, centerTerm(page), `/write ${fx.rel(fx.paths.agentTsB)}`)

    const rowFor = (title: string): Locator =>
      page.locator('.ws .ws-tab').filter({ has: page.locator('.ws-tab-title', { hasText: title }) })
    await expect(rowFor('Session A')).toHaveCount(1, { timeout: 40_000 })
    await expect(rowFor('Session B')).toHaveCount(1, { timeout: 40_000 })
    const rowA = rowFor('Session A')
    const rowB = rowFor('Session B')

    await rowB.click()
    await showChanges(page)
    await expect
      .poll(() => shownPaths(page), { timeout: 30_000 })
      .toEqual(['src/agent-notes-b.ts', 'src/agent-notes.ts'])
    await pickChip(page, 'Ownership', 'session')
    await expect.poll(() => shownPaths(page), { timeout: 30_000 }).toEqual(['src/agent-notes-b.ts'])

    await rowA.click()
    await showChanges(page)
    await expect
      .poll(() => shownPaths(page), { timeout: 30_000 })
      .toEqual(['src/agent-notes-b.ts', 'src/agent-notes.ts'])
    await pickChip(page, 'Ownership', 'session')
    await expect.poll(() => shownPaths(page), { timeout: 30_000 }).toEqual(['src/agent-notes.ts'])
  })

  test('a file a Codex turn wrote shows in its Changes with its text, and the Ownership filter keeps it while dropping a change the session did not make', async ({
    env
  }) => {
    const fx = setupChangeFixture(env.workspaces.a)
    fx.modifyTracked(1)
    installCodex(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startCodex(page, env)
      await showChanges(page)
      await waitStream(page, 1)

      await runIn(page, centerTerm(page), '/write src/codex-notes.ts')
      await expect
        .poll(() => shownPaths(page), { timeout: 30_000 })
        .toEqual(['src/change-1.ts', 'src/codex-notes.ts'])
      await waitStream(page, 2)
      await expect(rowOf(page, 'src/codex-notes.ts').locator('.ft-gbadge')).toHaveText('U')
      await expect(blockOf(page, 'src/codex-notes.ts')).toContainText('written by Codex')

      await pickChip(page, 'Ownership', 'session')
      await expect.poll(() => shownPaths(page), { timeout: 30_000 }).toEqual(['src/codex-notes.ts'])
    } finally {
      await quitAndClose(app)
    }
  })

  const SHELL_LINE: Record<AgentName, string> = {
    Claude: '/run',
    Codex: '/sh',
    Antigravity: '/bash'
  }
  for (const agent of ['Claude', 'Codex', 'Antigravity'] as const)
    test(`a file a shell command in a ${agent} tab made shows under the Ownership filter's session choice, and a change the session did not make stays out`, async ({
      env
    }) => {
      const fx = setupChangeFixture(env.workspaces.a)
      fx.modifyTracked(1)
      installAgentFor(env, agent, env.workspaces.a)
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await openChangesTyping(page, agent, `${SHELL_LINE[agent]} printf made > src/shell-made.ts`)
        await expect
          .poll(() => shownPaths(page), { timeout: 30_000 })
          .toEqual(['src/change-1.ts', 'src/shell-made.ts'])
        await pickChip(page, 'Ownership', 'session')
        await expect
          .poll(() => shownPaths(page), { timeout: 30_000 })
          .toEqual(['src/shell-made.ts'])
      } finally {
        await quitAndClose(app)
      }
    })

  for (const agent of ['Claude', 'Codex', 'Antigravity'] as const)
    test(`after /clear in a ${agent} tab the Ownership filter's session choice drops the files the old session wrote and lists only what the new session writes, and a /resume back to the old session lists its files again before it writes anything`, async ({
      env
    }) => {
      const fx = setupChangeFixture(env.workspaces.a)
      installAgentFor(env, agent, env.workspaces.a)
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await openChangesTyping(page, agent, `/write ${fx.rel(fx.paths.agentTs)}`)
        await pickChip(page, 'Ownership', 'session')
        await expect
          .poll(() => shownPaths(page), { timeout: 30_000 })
          .toEqual(['src/agent-notes.ts'])

        const tabId = await wsRows(page, 'ws-a').first().getAttribute('data-tab-id')
        const row = page.locator(`.ws-tab[data-tab-id="${tabId}"]`)
        const old = await sessionInRow(page, row)
        const oldNative = await nativeIdInRow(page, row)
        expect(oldNative).toBeTruthy()
        await runIn(page, centerTerm(page), '/clear')
        await untilTheRowHoldsANewSession(page, row, old)
        await expect.poll(() => shownPaths(page), { timeout: 30_000 }).toEqual([])

        await runIn(page, centerTerm(page), `/write ${fx.rel(fx.paths.agentTsB)}`)
        await expect
          .poll(() => shownPaths(page), { timeout: 30_000 })
          .toEqual(['src/agent-notes-b.ts'])

        const cleared = await sessionInRow(page, row)
        await runIn(page, centerTerm(page), `/resume ${oldNative}`)
        await untilTheRowHoldsANewSession(page, row, cleared)
        await expect
          .poll(() => shownPaths(page), { timeout: 30_000 })
          .toEqual(['src/agent-notes.ts'])
      } finally {
        await quitAndClose(app)
      }
    })

  test('WB-C16: only the blocks that have been scrolled to draw their rows and get syntax-highlighted — an unscrolled block has ZERO rows and tokens, yet ⌘F still finds its text — and nothing is truncated or dropped to afford it', async ({
    app,
    page,
    env
  }) => {
    test.slow()
    const fx = setupChangeFixture(env.workspaces.a)
    fx.bigChange()

    await openChanges(page)
    await waitStream(page, 6, 60_000)

    const first = blockOf(page, 'bulk/part-1.ts')
    const far = blockOf(page, 'bulk/part-6.ts')

    await expect(first.locator(CV.diffRow).first()).toBeVisible()
    await expect.poll(() => first.locator(CV.token).count(), { timeout: 60_000 }).toBeGreaterThan(0)

    expect(await far.locator(CV.diffRow).count()).toBe(0)
    expect(await far.locator(CV.token).count()).toBe(0)
    await expect(far.locator(CV.undrawn)).toHaveCount(1)
    const farRows = Number(await far.getAttribute('data-rows'))
    expect(farRows).toBeGreaterThan(0)
    expect(await page.locator(CV.banner).count()).toBe(0)
    expect(await page.locator('.wb-panel .idiff-hint').count()).toBe(0)

    await first.locator(CV.diffRow).first().click()
    await sendShortcut(app, 'shortcut:find')
    const bar = page.locator('.find-bar')
    await expect(bar.locator('.find-input')).toBeFocused()
    await page.keyboard.type('part6rewritten_')
    await expect(bar.locator('.find-count')).toHaveText(/^1\/900$/)
    await expect.poll(() => far.locator(CV.diffRow).count(), { timeout: 30_000 }).toBe(farRows)
    const firstHit = far.locator(CV.diffRow, { hasText: /part6rewritten_/ }).first()
    await expect
      .poll(async () => {
        const view = await stream(page).boundingBox()
        const hit = await firstHit.boundingBox()
        return !!view && !!hit && hit.y >= view.y && hit.y + hit.height <= view.y + view.height
      })
      .toBe(true)

    const top = await blockTop(page, 'bulk/part-6.ts')
    await stream(page).evaluate((el, y) => {
      el.scrollTop = y
    }, top)
    await expect.poll(() => far.locator(CV.token).count(), { timeout: 60_000 }).toBeGreaterThan(0)
    expect(await far.locator(CV.diffRow).count()).toBe(farRows)
    await expect(bar.locator('.find-count')).toHaveText(/\/900$/)
  })

  test('with ⌘F on a match in the first block, scrolling down to a far block that then draws leaves the stream where it was scrolled to', async ({
    app,
    page,
    env
  }) => {
    test.slow()
    setupChangeFixture(env.workspaces.a).bigChange()
    await openChanges(page)
    await waitStream(page, 6, 60_000)

    const first = blockOf(page, 'bulk/part-1.ts')
    const far = blockOf(page, 'bulk/part-6.ts')
    await expect(first.locator(CV.diffRow).first()).toBeVisible()
    await expect(far.locator(CV.diffRow)).toHaveCount(0)

    await first.locator(CV.diffRow).first().click()
    await sendShortcut(app, 'shortcut:find')
    const bar = page.locator('.find-bar')
    await expect(bar.locator('.find-input')).toBeFocused()
    await page.keyboard.type('part1rewritten_')
    await expect(bar.locator('.find-count')).toHaveText(/^1\/\d+$/)
    await expect.poll(() => scrollTop(page)).toBeGreaterThan(0)

    const top = await blockTop(page, 'bulk/part-6.ts')
    await stream(page).evaluate((el, y) => {
      el.scrollTop = y
    }, top)
    await expect.poll(() => far.locator(CV.token).count(), { timeout: 60_000 }).toBeGreaterThan(0)
    await page.waitForTimeout(SNAPBACK_SETTLE_MS)
    const view = await stream(page).boundingBox()
    const farBox = await far.boundingBox()
    expect(farBox!.y).toBeLessThan(view!.y + view!.height)
    expect(farBox!.y + farBox!.height).toBeGreaterThan(view!.y)
    await expect(bar.locator('.find-count')).toHaveText(/^1\/\d+$/)
  })

  test('⌘F on a match in a block not drawn yet moves the stream once, straight to the matched line — not first to the middle of the block and again once it draws', async ({
    app,
    page,
    env
  }) => {
    test.slow()
    setupChangeFixture(env.workspaces.a).bigChange()
    await openChanges(page)
    await waitStream(page, 6, 60_000)

    const first = blockOf(page, 'bulk/part-1.ts')
    const far = blockOf(page, 'bulk/part-6.ts')
    await expect(first.locator(CV.diffRow).first()).toBeVisible()
    await expect(far.locator(CV.undrawn)).toHaveCount(1)

    await first.locator(CV.diffRow).first().click()
    await sendShortcut(app, 'shortcut:find')
    const bar = page.locator('.find-bar')
    await expect(bar.locator('.find-input')).toBeFocused()

    await stream(page).evaluate((el) => {
      const tops: number[] = []
      ;(window as unknown as { __streamTops: number[] }).__streamTops = tops
      el.addEventListener('scroll', () => tops.push(el.scrollTop))
    })
    const tops = (): Promise<number[]> =>
      page.evaluate(() => (window as unknown as { __streamTops: number[] }).__streamTops)

    const lastRowFarFromTheBlockMiddle = 'export const part6rewritten_900 = 900'
    await bar.locator('.find-input').fill(lastRowFarFromTheBlockMiddle)
    await expect(bar.locator('.find-count')).toHaveText('1/1')
    await expect
      .poll(() => activeFindMatch(page), { timeout: 30_000 })
      .toEqual({ line: lastRowFarFromTheBlockMiddle, inView: true })
    await expect(far.locator(CV.undrawn)).toHaveCount(0)
    await expect
      .poll(async () => {
        const seen = await tops()
        return seen.length > 0 && seen[seen.length - 1] === (await scrollTop(page))
      })
      .toBe(true)

    expect([...new Set(await tops())]).toEqual([await scrollTop(page)])
  })

  test('with ⌘F on a match in a lower block, an edit to a file above that adds a match and then removes it, and one that drops a line above it in its own file, keep the same match current', async ({
    app,
    page,
    env
  }) => {
    test.slow()
    const parts = setupChangeFixture(env.workspaces.a).bigChange()
    await openChanges(page)
    await waitStream(page, 6, 60_000)

    const first = blockOf(page, 'bulk/part-1.ts')
    await expect(first.locator(CV.diffRow).first()).toBeVisible()
    await first.locator(CV.diffRow).first().click()
    await sendShortcut(app, 'shortcut:find')
    const bar = page.locator('.find-bar')
    await expect(bar.locator('.find-input')).toBeFocused()
    await page.keyboard.type('rewritten_7 = ')
    await expect(bar.locator('.find-count')).toHaveText('1/6')
    for (let i = 0; i < 3; i++) await page.keyboard.press('Enter')
    await expect(bar.locator('.find-count')).toHaveText('4/6')

    const current = async (): Promise<{ count: string; line: string | null }> => ({
      count: (await bar.locator('.find-count').textContent()) ?? '',
      line: await page.evaluate(() => {
        const r = [...(CSS.highlights.get('find-active') ?? [])][0] as Range | undefined
        return r?.startContainer.parentElement?.closest('.idiff-code')?.textContent ?? null
      })
    })
    const userIsOn = 'export const part4rewritten_7 = 7'
    await expect.poll(current).toEqual({ count: '4/6', line: userIsOn })

    const part1 = fs.readFileSync(parts[0], 'utf8')
    fs.writeFileSync(parts[0], part1 + 'export const morerewritten_7 = 7\n')
    await expect.poll(current, { timeout: 30_000 }).toEqual({ count: '5/7', line: userIsOn })

    const part4 = fs.readFileSync(parts[3], 'utf8')
    fs.writeFileSync(parts[3], part4.slice(part4.indexOf('\n') + 1))
    await expect.poll(current, { timeout: 30_000 }).toEqual({ count: '5/7', line: userIsOn })

    fs.writeFileSync(parts[0], part1)
    await expect.poll(current, { timeout: 30_000 }).toEqual({ count: '4/6', line: userIsOn })
  })

  test('with ⌘F on a match in a file’s second diff block, a new block appearing above it in the same file, that block going away again, and an edit in the top context of the match’s own block keep the same match current', async ({
    app,
    page,
    env
  }) => {
    const fx = setupChangeFixture(env.workspaces.a)
    const rel = 'src/find-hold.ts'
    const file = path.join(fx.root, rel)
    const plain = (n: number): string => `export const hold_${n} = ${n}`
    const found = (n: number): string => `export const hold_${n} = 'keepme ${n}'`
    const body = (edits: Record<number, string>): string =>
      Array.from({ length: 120 }, (_, i) => edits[i + 1] ?? plain(i + 1)).join('\n') + '\n'
    fs.writeFileSync(file, body({}))
    fx.commitAll('find-hold baseline')
    const twoBlocks = {
      50: found(50),
      52: found(52),
      88: found(88),
      90: found(90),
      92: found(92)
    }
    fs.writeFileSync(file, body(twoBlocks))

    await openChanges(page)
    await waitStream(page, 1)
    const block = blockOf(page, rel)
    const hunkHeads = block.locator('.cv-hunk-hd')
    await expect(hunkHeads).toHaveCount(2)
    await expect(hunkHeads.nth(1)).toHaveText(/^@@ -85,/)

    await block.locator(CV.diffRow).first().click()
    await sendShortcut(app, 'shortcut:find')
    const bar = page.locator('.find-bar')
    await expect(bar.locator('.find-input')).toBeFocused()
    await page.keyboard.type('keepme')
    await expect(bar.locator('.find-count')).toHaveText('1/5')
    for (let i = 0; i < 3; i++) await page.keyboard.press('Enter')

    const current = async (): Promise<{ count: string; line: string | null }> => ({
      count: (await bar.locator('.find-count').textContent()) ?? '',
      line: await page.evaluate(() => {
        const r = [...(CSS.highlights.get('find-active') ?? [])][0] as Range | undefined
        return r?.startContainer.parentElement?.closest('.idiff-code')?.textContent ?? null
      })
    })
    const userIsOn = found(90)
    await expect.poll(current).toEqual({ count: '4/5', line: userIsOn })

    fs.writeFileSync(file, body({ ...twoBlocks, 10: `export const hold_10 = 'moved'` }))
    await expect(hunkHeads).toHaveCount(3, { timeout: 30_000 })
    await expect(hunkHeads.nth(0)).toHaveText(/^@@ -7,/)
    await expect.poll(current, { timeout: 30_000 }).toEqual({ count: '4/5', line: userIsOn })

    fs.writeFileSync(file, body(twoBlocks))
    await expect(hunkHeads).toHaveCount(2, { timeout: 30_000 })
    await expect.poll(current, { timeout: 30_000 }).toEqual({ count: '4/5', line: userIsOn })

    fs.writeFileSync(file, body({ ...twoBlocks, 86: found(86) }))
    await expect(hunkHeads.nth(1)).toHaveText(/^@@ -83,/, { timeout: 30_000 })
    await expect(hunkHeads).toHaveCount(2)
    await expect.poll(current, { timeout: 30_000 }).toEqual({ count: '5/6', line: userIsOn })
  })

  test('scrolling through more changed rows than the stream keeps drawn forgets the earliest blocks, and a forgotten block keeps the height it was drawn at, so scrolling back does not move the stream', async ({
    page,
    env
  }) => {
    test.slow()
    setupChangeFixture(env.workspaces.a).bigChange()
    await openChanges(page)
    await waitStream(page, 6, 60_000)

    const r = await stream(page).evaluate(async (el) => {
      const settle = (): Promise<void> => new Promise((res) => setTimeout(res, 500))
      const blocks = [...el.querySelectorAll<HTMLElement>('.cv-blk')]
      const drawn: number[] = []
      for (const b of blocks) {
        el.scrollTop = b.offsetTop
        await settle()
        drawn.push(b.querySelector('.idiff-row') ? b.offsetHeight : -1)
      }
      const forgotten = blocks.filter((b) => b.querySelector('.cv-undrawn')).length
      const after = blocks.map((b) => {
        b.style.contentVisibility = 'visible'
        return b.offsetHeight
      })
      return { drawn, after, forgotten }
    })
    expect(r.drawn).not.toContain(-1)
    expect(r.forgotten).toBeGreaterThan(0)
    expect(r.after).toEqual(r.drawn)
  })

  test('past the drawn-row budget the stream forgets the block looked at longest ago: a block scrolled back to stays drawn when the stream jumps on past it, and a block passed once is the one forgotten', async ({
    page,
    env
  }) => {
    test.slow()
    const fx = setupChangeFixture(env.workspaces.a)
    const linesSoThreeBlocksFitTheBudgetAndFourDoNot = 650
    fx.paths.bulk
      .slice(0, 4)
      .forEach((abs, i) =>
        fs.writeFileSync(
          abs,
          Array.from(
            { length: linesSoThreeBlocksFitTheBudgetAndFourDoNot },
            (_, n) => `export const part${i + 1}looked_${n + 1} = ${n + 1}`
          ).join('\n') + '\n'
        )
      )
    await openChanges(page)
    await waitStream(page, 4, 60_000)

    const [b1, b2, b3, b4] = [1, 2, 3, 4].map((n) => blockOf(page, `bulk/part-${n}.ts`))
    await expect(b1.locator(CV.diffRow).first()).toBeVisible()
    for (const b of [b2, b3, b4]) await expect(b.locator(CV.undrawn)).toHaveCount(1)

    await jumpToTheMiddleOfAndLetTheStreamSeeIt(page, 'bulk/part-2.ts')
    await expect(b2.locator(CV.undrawn)).toHaveCount(0)
    await jumpToTheMiddleOfAndLetTheStreamSeeIt(page, 'bulk/part-3.ts')
    await expect(b3.locator(CV.undrawn)).toHaveCount(0)
    for (const b of [b1, b2]) await expect(b.locator(CV.undrawn)).toHaveCount(0)

    await jumpToTheMiddleOfAndLetTheStreamSeeIt(page, 'bulk/part-1.ts')
    await b1
      .locator('.idiff')
      .first()
      .evaluate((el) => {
        ;(el as HTMLElement & { __koloftProbe?: string }).__koloftProbe = 'drawn before'
      })

    await jumpToTheMiddleOfAndLetTheStreamSeeIt(page, 'bulk/part-4.ts')
    await expect(b4.locator(CV.undrawn)).toHaveCount(0)
    await expect(b1.locator(CV.undrawn)).toHaveCount(0)
    await expect(b2.locator(CV.undrawn)).toHaveCount(1)
    await expect(b3.locator(CV.undrawn)).toHaveCount(0)

    await jumpToTheMiddleOfAndLetTheStreamSeeIt(page, 'bulk/part-1.ts')
    expect(
      await b1
        .locator('.idiff')
        .first()
        .evaluate((el) => (el as HTMLElement & { __koloftProbe?: string }).__koloftProbe ?? null)
    ).toBe('drawn before')
  })

  test('select all and copy in the stream copies the text of every block, the blocks not drawn yet too, each of their lines on its own line', async ({
    page,
    env
  }) => {
    test.slow()
    setupChangeFixture(env.workspaces.a).bigChange()
    await openChanges(page)
    await waitStream(page, 6, 60_000)
    await expect(blockOf(page, 'bulk/part-1.ts').locator(CV.diffRow).first()).toBeVisible()

    const r = await stream(page).evaluate((el) => {
      document.getSelection()!.selectAllChildren(el)
      const undrawn = [...el.querySelectorAll<HTMLElement>('.cv-blk')].filter((b) =>
        b.querySelector('.cv-undrawn')
      )
      let copied = ''
      const whatTheCopyPuts = (e: ClipboardEvent): void => {
        copied = e.defaultPrevented
          ? (e.clipboardData?.getData('text/plain') ?? '')
          : (document.getSelection()?.toString() ?? '')
      }
      window.addEventListener('copy', whatTheCopyPuts)
      el.dispatchEvent(
        new ClipboardEvent('copy', {
          bubbles: true,
          cancelable: true,
          clipboardData: new DataTransfer()
        })
      )
      window.removeEventListener('copy', whatTheCopyPuts)
      return {
        undrawn: undrawn.map((b) => b.dataset.path),
        undrawnRows: undrawn.reduce((n, b) => n + Number(b.dataset.rows), 0),
        copied,
        codeStillHidden: [...el.querySelectorAll<HTMLElement>('.cv-undrawn-code')].every(
          (c) => c.hidden
        )
      }
    })

    expect(r.undrawn).toEqual([2, 3, 4, 5, 6].map((n) => `bulk/part-${n}.ts`))
    expect(r.codeStillHidden).toBe(true)
    expect(r.copied).toContain('export const part1rewritten_1 = 1')
    const lines = r.copied.split('\n')
    for (const n of [2, 3, 4, 5, 6]) {
      expect(lines).toContain(`export const part${n}_1 = 1`)
      expect(lines).toContain(`export const part${n}rewritten_900 = 900`)
    }
    expect(
      lines.filter((l) => /^export const part[2-6](rewritten)?_\d+ = \d+$/.test(l))
    ).toHaveLength(r.undrawnRows)
  })

  test('a jump of the stream’s scroll position, as a fast scrollbar drag makes, lands on a block whose rows are already drawn in the first frame painted there', async ({
    page,
    env
  }) => {
    test.slow()
    setupChangeFixture(env.workspaces.a).bigChange()
    await openChanges(page)
    await waitStream(page, 6, 60_000)
    const far = blockOf(page, 'bulk/part-5.ts')
    await expect(blockOf(page, 'bulk/part-1.ts').locator(CV.diffRow).first()).toBeVisible()
    await expect(far.locator(CV.undrawn)).toHaveCount(1)

    const inTheFirstFrame = await stream(page).evaluate((el) => {
      const block = el.querySelector<HTMLElement>('.cv-blk[data-path="bulk/part-5.ts"]')!
      el.scrollTop = block.offsetTop + block.offsetHeight / 2 - el.clientHeight / 2
      return new Promise<{ rows: boolean; placeholder: boolean }>((painted) =>
        requestAnimationFrame(() =>
          painted({
            rows: !!block.querySelector('.idiff-row'),
            placeholder: !!block.querySelector('.cv-undrawn')
          })
        )
      )
    })
    expect(inTheFirstFrame).toEqual({ rows: true, placeholder: false })
  })

  test('WB-C17: one Changes refresh resolves the baseline exactly once — also when a file tab watches a changed file — and a no-op directory event reruns no aggregate diff', async ({
    app,
    page,
    env
  }) => {
    const fx = setupChangeFixture(env.workspaces.a)
    fx.modifyTracked(3)
    fx.addUntracked()
    const ws = env.workspaces.a

    const relaunched = await relaunchWithGitLog(app, env)
    const p = relaunched.page
    const mergeBases = (): number => countGitSpawns(env, { root: ws, subcommand: 'merge-base' })
    const aggregates = (): number => countGitSpawns(env, { root: ws, argv: isAggregateDiff })
    try {
      await openChanges(p)
      await waitStream(p, 4)
      await expect(blockOf(p, 'src/brand-new.ts').locator(CV.diffRow).first()).toBeVisible({
        timeout: 30_000
      })
      await waitGitQuiet(env, { root: ws })

      let baseBefore = mergeBases()
      let aggBefore = aggregates()
      await reloadBtn(p).click()
      await expect.poll(aggregates, { timeout: 30_000 }).toBe(aggBefore + 1)
      await waitGitQuiet(env, { root: ws })
      expect(mergeBases()).toBe(baseBefore + 1)

      expect(await shownPaths(p)).toEqual([
        'src/brand-new.ts',
        'src/change-1.ts',
        'src/change-2.ts',
        'src/change-3.ts'
      ])
      await expect(rowOf(p, 'src/change-1.ts').locator('.ft-delta .add')).toHaveText('+1')
      await expect(blockOf(p, 'src/change-1.ts').locator(CV.diffRow).first()).toBeVisible()

      await openFileTab(p, env, fx.paths.changeable[0])
      await expect(p.locator(WORKBENCH.viewSegOn)).toHaveText('Diff', { timeout: 30_000 })
      await filesHalf(p, 'Changes').click()
      await expect.poll(() => activeView(p), { timeout: 20_000 }).toBe('changes')
      await waitGitQuiet(env, { root: ws })

      baseBefore = mergeBases()
      aggBefore = aggregates()
      fx.editTracked(fx.paths.changeable[0])

      await expect.poll(aggregates, { timeout: 30_000 }).toBe(aggBefore + 1)
      await expect
        .poll(
          () =>
            countGitSpawns(env, {
              root: ws,
              subcommand: 'diff',
              argv: (argv) => argv.includes(fx.paths.changeable[0])
            }),
          { timeout: 30_000 }
        )
        .toBeGreaterThan(0)
      await waitGitQuiet(env, { root: ws })

      expect(mergeBases()).toBe(baseBefore + 1)
      await expect(rowOf(p, 'src/change-1.ts').locator('.ft-delta .add')).toHaveText('+2')

      aggBefore = aggregates()
      const lsBefore = countGitSpawns(env, { root: ws, subcommand: 'ls-files' })
      fs.writeFileSync(fx.paths.changeable[0], fs.readFileSync(fx.paths.changeable[0]))
      await expect
        .poll(() => countGitSpawns(env, { root: ws, subcommand: 'ls-files' }), { timeout: 30_000 })
        .toBeGreaterThan(lsBefore)
      await waitGitQuiet(env, { root: ws })
      expect(aggregates()).toBe(aggBefore)
    } finally {
      await relaunched.app.close().catch(() => {})
    }
  })

  test('WB-R08: ↗ New tab splits the block out with its view and its scroll offset', async ({
    page,
    env
  }) => {
    const fx = setupChangeFixture(env.workspaces.a)
    fx.editTracked(fx.paths.bulk[0])
    fx.modifyTracked(1)
    const subject = 'bulk/part-1.ts'

    await openChanges(page)
    await waitStream(page, 2)

    const blk = blockOf(page, subject)
    const seg = blk.locator(CV.blockSeg)
    await seg.locator('button', { hasText: 'Source' }).click()
    await expect(seg.locator('button[aria-pressed="true"]')).toHaveText('Source')
    await expect(blk.locator('.cv-src')).toBeVisible({ timeout: 20_000 })

    const top = await blockTop(page, subject)
    const offsetIntoBlock = 120
    await stream(page).evaluate((el, y) => {
      el.scrollTop = y
    }, top + offsetIntoBlock)
    expect((await scrollTop(page)) - top).toBe(offsetIntoBlock)

    const hd = await blk.locator('.cv-blk-hd').boundingBox()
    const view = await stream(page).boundingBox()
    const blockHeaderStuckOnScreenWithoutPlaywrightScrollingIt = !!(
      hd &&
      view &&
      hd.y + hd.height > view.y
    )
    expect(blockHeaderStuckOnScreenWithoutPlaywrightScrollingIt).toBe(true)

    await seg.locator('button', { hasText: '↗ New tab' }).click()
    await expect(workbenchPanel(page)).toHaveAttribute('data-category', 'files')
    await expect(fileTabs(page)).toHaveCount(1)

    await expect(page.locator(WORKBENCH.tabActive)).toContainText('part-1.ts')
    await expect(page.locator(WORKBENCH.viewSegOn)).toHaveText('Source', { timeout: 20_000 })
    await expect
      .poll(
        () =>
          page
            .locator(`${WORKBENCH.artifact}:visible .code-body`)
            .evaluate((el) => (el as HTMLElement).scrollTop),
        { timeout: 20_000 }
      )
      .toBe(offsetIntoBlock)

    await filesHalf(page, 'Changes').click()
    await expect(blockOf(page, subject)).toHaveCount(1)
    await expect(blockOf(page, subject).locator('.cv-src')).toBeVisible()
  })

  test('WB-K08: a collapsed panel keeps the total diff live on its preview card, and expanding shows the same change set', async ({
    app,
    page,
    env
  }) => {
    const fx = setupChangeFixture(env.workspaces.a)
    fx.modifyTracked(2)
    await openChanges(page)
    await waitStream(page, 2)
    await expect(page.locator(CV.total)).toContainText('2 files')

    await clickAppMenuItem(app, page, 'toggle-browser')
    await expect.poll(() => layoutState(page)).toBe('T1')
    await expect(previewLabel(page)).toHaveText('2 files')

    fx.addUntracked('src/while-collapsed.ts')
    await expect(previewLabel(page)).toHaveText('3 files')
    expect(await page.locator(WORKBENCH.previewDiff).textContent()).toBe('3 files+2−2')

    await clickAppMenuItem(app, page, 'toggle-browser')
    await expect.poll(() => layoutState(page)).toBe('T2')
    await expect(page.locator(WORKBENCH.previewCard)).toHaveCount(0)
    await expect(badge(page)).toHaveText('3')
    await expect(titleDelta(page)).toHaveText('+2−2')
    await showChanges(page)
    await waitStream(page, 3)
    await expect(page.locator(CV.total)).toContainText('3 files')
  })

  test('WB-K08b: a session whose panel starts collapsed shows its total diff on the card without opening the panel', async ({
    app,
    env
  }) => {
    const fx = setupChangeFixture(env.workspaces.a)
    fx.modifyTracked(2)

    await app.close().catch(() => {})
    seedWorkbenchDefault(env, false)

    const relaunched = await relaunchWithGitLog(app, env)
    const p = relaunched.page
    try {
      await startSessionIn(p, 'ws-a')
      await expect.poll(() => layoutState(p)).toBe('T1')
      await expect(previewLabel(p)).toHaveText('2 files')
      await expect(p.locator(`${WORKBENCH.previewDiff} .ft-delta .add`)).toHaveText('+2')

      await p.locator(WORKBENCH.previewDiff).click()
      await expect.poll(() => layoutState(p)).toBe('T2')
      await expect(p.locator(`${WORKBENCH.panel} .fv`)).toHaveAttribute('data-view', 'changes')
      await waitStream(p, 2)
    } finally {
      await relaunched.app.close().catch(() => {})
    }
  })

  test('WB-C18: a collapsed panel forgets its change set, so a new session reads afresh', async ({
    app,
    page,
    env
  }) => {
    test.setTimeout(180_000)
    const fx = setupChangeFixture(env.workspaces.a)
    fx.modifyTracked(2)
    await openChanges(page)
    await waitStream(page, 2)

    await clickAppMenuItem(app, page, 'toggle-browser')
    await expect.poll(() => layoutState(page)).toBe('T1')
    await expect(rows(page)).toHaveCount(0)

    fx.commitAll('while collapsed')
    fx.addUntracked('src/next-session.ts')

    await startSessionIn(page, 'ws-a')
    await showChanges(page)
    await waitStream(page, 1)
    expect(await shownPaths(page)).toEqual(['src/next-session.ts'])
  })

  test('the file list drags wider, both halves and a relaunch keep the width, and a clipped name slides under the pointer', async ({
    app,
    page,
    env
  }) => {
    test.slow()
    const fx = setupChangeFixture(env.workspaces.a)
    const LONG = 'src/a-very-long-file-name-that-the-column-cannot-show-in-full-at-all.ts'
    fx.addUntracked(LONG)
    await openChanges(page)
    await waitStream(page, 1)

    const width = (loc: Locator): Promise<number> =>
      loc.evaluate((el) => Math.round(el.getBoundingClientRect().width))
    const DEFAULT_LIST_WIDTH_PX = 230
    const READING_COLUMN_MIN_PX = 240
    const DRAG_PX = 60
    const side = page.locator('.wb-panel .cv-side')
    expect(await width(side)).toBe(DEFAULT_LIST_WIDTH_PX)

    const fv = (await page.locator('.wb-panel .fv').boundingBox())!
    const grip = page.locator('.wb-panel .fv-gutter')
    const box = (await grip.boundingBox())!
    const gx = Math.round(box.x + box.width / 2)
    const gy = Math.round(box.y + box.height / 2)
    const want = Math.min(
      Math.round(gx + DRAG_PX - fv.x),
      Math.round(fv.width) - READING_COLUMN_MIN_PX
    )
    await page.mouse.move(gx, gy)
    await page.mouse.down()
    await page.mouse.move(gx + DRAG_PX, gy, { steps: 6 })
    await page.mouse.up()
    await expect.poll(() => width(side)).toBe(want)

    await showBrowse(page)
    expect(await width(page.locator('.wb-panel .fv-tree'))).toBe(want)

    await app.close().catch(() => {})
    const next = await launchApp(env)
    const page2 = await next.firstWindow()
    await page2.waitForLoadState('domcontentloaded')
    await waitBooted(page2)
    await openChanges(page2)
    await waitStream(page2, 1)
    expect(await width(page2.locator('.wb-panel .cv-side'))).toBe(want)

    const name = rowOf(page2, LONG).locator('.ft-name')
    expect(await name.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
    await rowOf(page2, LONG).hover()
    await expect(name).toHaveClass(/\bfs-slide\b/)
    expect(
      await name.evaluate((el) => parseFloat(el.style.getPropertyValue('--fs-shift')))
    ).toBeLessThan(0)
    await page2.locator('.wb-panel .cv-total').hover()
    await expect(name).not.toHaveClass(/\bfs-slide\b/)

    await next.close().catch(() => {})
  })

  test('the file-list grip starts at the border line, so a press on the list scrollbar’s outer pixels never resizes the column', async ({
    page,
    env
  }) => {
    test.slow()
    const fx = setupChangeFixture(env.workspaces.a)
    const ENOUGH_ROWS_TO_SCROLL = 40
    for (let i = 0; i < ENOUGH_ROWS_TO_SCROLL; i++) fx.addUntracked(`src/extra-${i}.ts`)
    await openChanges(page)
    await expect(rows(page)).toHaveCount(ENOUGH_ROWS_TO_SCROLL, { timeout: 60_000 })

    const list = page.locator('.wb-panel .cv-list')
    const side = page.locator('.wb-panel .cv-side')
    expect(
      await list.evaluate(
        (el) =>
          el.scrollHeight > el.clientHeight && (el as HTMLElement).offsetWidth > el.clientWidth
      )
    ).toBe(true)
    const listBox = (await list.boundingBox())!
    const grip = (await page.locator('.wb-panel .fv-gutter').boundingBox())!
    expect(listBox.x + listBox.width).toBeLessThanOrEqual(grip.x)

    const sideWidth = (): Promise<number> => side.evaluate((el) => el.getBoundingClientRect().width)
    const before = await sideWidth()
    const x = Math.round(grip.x) - 1
    const y = Math.round(listBox.y + listBox.height - 20)
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 40, y, { steps: 4 })
    await page.mouse.up()
    expect(await sideWidth()).toBe(before)
  })

  test('a clipped directory header slides with no ellipsis: while it slides its text-overflow is clip', async ({
    page,
    env
  }) => {
    setupChangeFixture(env.workspaces.a).addUntracked(
      'src/a-directory-name-far-too-long-for-the-file-list-column/and-deeper-still/x.ts'
    )
    await openChanges(page)
    await waitStream(page, 1)

    const header = page.locator('.wb-panel .cv-grp', {
      hasText: 'a-directory-name-far-too-long-for-the-file-list-column'
    })
    expect(await header.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
    await header.hover()
    await expect(header).toHaveClass(/\bfs-slide\b/)
    expect(await header.evaluate((el) => getComputedStyle(el).textOverflow)).toBe('clip')
  })

  test('⌘F on Changes searches the missing-worktree placeholder that replaced the stream, not the stream it replaced', async ({
    app,
    page,
    env
  }) => {
    setupChangeFixture(env.workspaces.a).modifyTracked(2)
    await openChanges(page)
    await waitStream(page, 2)

    fs.rmSync(env.workspaces.a, { recursive: true, force: true })
    const placeholder = page.locator('.wb-panel .fv.fv-empty')
    await expect(placeholder).toHaveText('This directory no longer exists.', { timeout: 60_000 })

    await placeholder.click()
    await sendShortcut(app, 'shortcut:find')
    const bar = page.locator('.find-bar')
    await expect(bar.locator('.find-input')).toBeFocused()
    await page.keyboard.type('directory')
    await expect(bar.locator('.find-count')).toHaveText('1/1')
  })

  test('a git status/numstat refresh that fails keeps the last good status letters, ±N and badge instead of blanking them', async ({
    app,
    env
  }) => {
    test.setTimeout(180_000)
    const fx = setupChangeFixture(env.workspaces.a)
    fx.modifyTracked(2)
    const { hangFromNowOn, hung } = hangStatusReadsWhileFlagged(env, fx.root)
    await app.close().catch(() => {})
    const next = await launchApp(env)
    try {
      const page = await next.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)
      await openChanges(page)
      await waitStream(page, 2)
      await expect(badge(page)).toHaveText('2')
      await expect(rowOf(page, 'src/change-1.ts').locator('.ft-gbadge')).toHaveText('M')
      const good = await rows(page).allInnerTexts()

      fs.writeFileSync(hangFromNowOn, '')
      await reloadBtn(page).click()
      await expect.poll(() => fs.existsSync(hung), { timeout: 30_000 }).toBe(true)
      await page.waitForTimeout(2 * GIT_KILLED_AFTER_MS)

      expect(await rows(page).allInnerTexts()).toEqual(good)
      await expect(badge(page)).toHaveText('2')
    } finally {
      await next.close().catch(() => {})
    }
  })

  test('a git status that hangs on the very first read shows the retry banner once git is killed, and Retry reads the change set again', async ({
    app,
    env
  }) => {
    test.setTimeout(180_000)
    const fx = setupChangeFixture(env.workspaces.a)
    fx.modifyTracked(2)
    const { hangFromNowOn } = hangStatusReadsWhileFlagged(env, fx.root)
    fs.writeFileSync(hangFromNowOn, '')
    await app.close().catch(() => {})
    const next = await launchApp(env)
    try {
      const page = await next.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)
      await openChanges(page)
      const banner = page.locator(CV.banner)
      await expect(banner).toContainText('Repo too large or git unresponsive — retry.', {
        timeout: 30_000
      })
      await expect(page.locator(CV.empty)).toHaveCount(0)

      fs.rmSync(hangFromNowOn)
      await banner.getByRole('button', { name: 'Retry' }).click()
      await waitStream(page, 2)
      await expect(badge(page)).toHaveText('2')
      await expect(banner).toHaveCount(0)
    } finally {
      await next.close().catch(() => {})
    }
  })

  test('the stream keeps saying "Reading the change set…" while the aggregate diff has files but the status rows have not arrived', async ({
    app,
    env
  }) => {
    test.setTimeout(180_000)
    const fx = setupChangeFixture(env.workspaces.a)
    fx.modifyTracked(2)
    const statusAnswered = installStallingGit(env, {
      root: fx.root,
      subcommand: 'ls-files',
      ms: 8000
    })
    await app.close().catch(() => {})
    const next = await launchApp(env)
    try {
      const page = await next.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await waitBooted(page)
      await openChanges(page)

      const seen = new Set<string>()
      const deadline = Date.now() + 30_000
      while (!fs.existsSync(statusAnswered) && Date.now() < deadline) {
        const shown = await page
          .locator(CV.empty)
          .evaluateAll((els) => els.map((e) => (e.textContent ?? '').trim()))
        for (const s of shown) seen.add(s)
        await page.waitForTimeout(100)
      }
      expect(fs.existsSync(statusAnswered)).toBe(true)
      expect([...seen]).toContain('Reading the change set…')
      expect([...seen]).not.toContain('No changes against the base.')
      await waitStream(page, 2)
    } finally {
      await next.close().catch(() => {})
    }
  })

  test('WB-K08c: switching to a session with a collapsed panel reads git for that session only, never for the one left behind', async ({
    app,
    env
  }) => {
    test.setTimeout(240_000)
    setupChangeFixture(env.workspaces.a).modifyTracked(1)
    setupChangeFixture(env.workspaces.b).modifyTracked(1)
    const { app: p1app, page } = await relaunchWithGitLog(app, env)
    try {
      setNextSessionTitle(env, 'S1')
      await startSessionIn(page, 'ws-a')
      await showChanges(page)
      await waitStream(page, 1)
      setNextSessionTitle(env, 'S2')
      await startSessionIn(page, 'ws-b')
      if (await workbenchPanel(page).isVisible()) await workbenchIcon(page).click()
      await expect.poll(() => layoutState(page)).toBe('T1')
      await page
        .locator('.ws-tab', { has: page.locator('.ws-tab-title', { hasText: 'S1' }) })
        .click()
      await expect.poll(() => layoutState(page)).toBe('T2')
      await waitStream(page, 1)

      await page
        .locator('.ws-tab', { has: page.locator('.ws-tab-title', { hasText: 'S2' }) })
        .click()
      await expect.poll(() => layoutState(page)).toBe('T1')
      await expect(previewLabel(page)).toHaveText('1 file')
      const before = await waitGitQuiet(env, { root: env.workspaces.a })
      await page.waitForTimeout(3000)
      expect(countGitSpawns(env, { root: env.workspaces.a })).toBe(before)
    } finally {
      await p1app.close().catch(() => {})
    }
  })

  const COMMIT_EVERYTHING = 'git -c user.email=e2e@koloft.test -c user.name=e2e commit -qam done'

  test('WB-C21: a commit the session makes in its worktree clears vs HEAD by itself, with no Reload, though the commit writes nothing inside the worktree', async ({
    env
  }) => {
    const fx = setupChangeFixture(env.workspaces.a)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const dlg = await openWorktreeSession(page, 'ws-a')
      await dlg.getByRole('textbox').click()
      await page.keyboard.type('wt270')
      await page.keyboard.press('Enter')
      await expect(dlg).toHaveCount(0)
      await expect(page.locator('.ws .ws-tab.st-pending')).toHaveCount(0, { timeout: 60_000 })
      await expect(workbenchPanel(page)).toBeVisible({ timeout: 25_000 })
      await showChanges(page)
      const wtDir = fs.realpathSync(path.join(env.workspaces.a, '.claude', 'worktrees', 'wt270'))
      const rel = fx.rel(fx.paths.changeable[0])
      fs.appendFileSync(path.join(wtDir, rel), '// made in the worktree\n')
      await baseBtn(page).click()
      await filesMenu(page).getByRole('menuitemradio', { name: 'vs HEAD' }).click()
      await expect(baseBtn(page)).toHaveText(/^vs HEAD ▾$/)
      await expect.poll(() => shownPaths(page), { timeout: 30_000 }).toEqual([rel])

      await runIn(page, centerTerm(page), `/sh ${COMMIT_EVERYTHING}`)
      await expect(page.locator(CV.empty)).toHaveText('No changes against the base.', {
        timeout: 15_000
      })
    } finally {
      await quitAndClose(app)
    }
  })

  test('WB-C22: a commit the session makes in a plain checkout clears the change set by itself, with no Reload', async ({
    page,
    env
  }) => {
    setupChangeFixture(env.workspaces.a).modifyTracked(1)
    await openChanges(page)
    await waitStream(page, 1)

    await runIn(page, centerTerm(page), `/sh ${COMMIT_EVERYTHING}`)
    await expect(page.locator(CV.empty)).toHaveText('No changes against the base.', {
      timeout: 15_000
    })
  })
})
