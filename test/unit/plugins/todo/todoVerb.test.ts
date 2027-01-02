import { describe, it, expect } from 'vitest'
import {
  todoVerb,
  TODO_ONLY_FOR_THE_BUTLER,
  type TodoVerbDeps
} from '../../../../src/plugins/todo/main/todoVerb'
import type { TodoPull, TodoPulls } from '../../../../src/plugins/todo/main/pulls'
import { GITHUB_NOT_ASKED, type WorkLeft } from '../../../../src/plugins/sessions/api'
import { listTodoPulls } from '../../../../src/plugins/todo/main/pulls'
import type { GhResult } from '../../../../src/core/gh'
import { formatRemoteKey } from '../../../../src/shared/remoteKey'
import { butlersFolderClaim } from '../../../../src/plugins/butler/api'
import type {
  BackendId,
  McpServer,
  SessionInfo,
  SessionRow,
  WorkspaceRows
} from '../../../../src/shared/types'

const NOW = Date.parse('2026-10-22T12:00:00Z')
const DAY = 86_400_000
const SHOP = '/work/shop'
const SHOP_COPY = '/work/shop-2'
const NOTES_WS = '/work/notes'
const REMOTE = formatRemoteKey('box', '/srv/app')
const USER_DATA = '/data'
const BUTLER_FOLDER = butlersFolderClaim(USER_DATA).path
const BUTLER_TAB = 'tab-butler'

const changes = (...lines: string[]): WorkLeft => ({ head: 'Changes not committed', lines })
const commits = (...lines: string[]): WorkLeft => ({
  head: 'Commits on no other branch and no remote branch',
  lines
})
const notAsked = (...lines: string[]): WorkLeft => ({ ...commits(...lines), githubNotAsked: true })
const problem = (head: string): WorkLeft => ({ head, lines: [] })

function row(id: string, over: Partial<SessionRow> = {}): SessionRow {
  return {
    id,
    title: `${id} title`,
    cwd: SHOP,
    worktree: 'main',
    running: false,
    invalidCwd: false,
    mtime: NOW - 2 * DAY,
    backendId: 'claude',
    host: 'local',
    ...over
  }
}

function live(r: SessionRow, status: SessionInfo['status']): SessionInfo {
  return {
    tabId: `tab-${r.id}`,
    backendId: r.backendId,
    host: 'local',
    sessionId: r.id,
    title: r.title,
    cwd: r.cwd,
    treeRoot: r.cwd,
    alive: true,
    updatedAt: 1,
    status
  }
}

function pull(number: number, over: Partial<TodoPull> = {}): TodoPull {
  return {
    number,
    title: `PR ${number}`,
    author: 'alice',
    reviewers: [],
    branch: `branch-${number}`,
    draft: false,
    checks: 'passing',
    files: 1,
    closes: [],
    openedAt: new Date(NOW - 5 * DAY).toISOString(),
    ...over
  }
}

interface World {
  sidebar: WorkspaceRows[]
  sessions: SessionInfo[]
  asking?: string[]
  asleep?: string[]
  endedUnexpectedly?: string[]
  left?: Record<string, WorkLeft[] | null>
  checkFails?: string[]
  deleting?: string[]
  startsDeletingDuringCheck?: string[]
  asksMerged?: string[]
  merged?: Map<string, string[]> | null
  mergedOne?: Record<string, string[]>
  worktrees?: Record<string, { dir: string; branch?: string }[]>
  repos?: Record<string, string>
  pulls?: TodoPulls
  files?: Record<string, Record<string, string>>
  outOfReach?: string[]
  gitSilent?: string[]
  servers?: McpServer[]
  notes?: Record<string, string>
}

function harness(world: World) {
  const notes = { ...(world.notes ?? {}) }
  const checked: string[] = []
  const repoAsked: string[] = []
  const mergedAsked: string[] = []
  const mergedAskedOne: string[] = []
  const mergedAnswers: Record<string, string[] | null> = {}
  const deleting = new Set(world.deleting)
  const deps: TodoVerbDeps = {
    allowed: (tabId) => tabId === BUTLER_TAB,
    sidebar: () => world.sidebar,
    pinnedWorkspaces: async () =>
      world.sidebar
        .filter((w) => !w.workspace.claim)
        .map((w) => ({ path: w.workspace.path, missing: w.workspace.missing })),
    sessions: () => world.sessions,
    asking: (tabId) => world.asking?.includes(tabId) ?? false,
    asleep: (sessionId) => world.asleep?.includes(sessionId) ?? false,
    endedUnexpectedly: (sessionId) => world.endedUnexpectedly?.includes(sessionId) ?? false,
    workLeft: async (r, merged) => {
      checked.push(r.id)
      if (world.startsDeletingDuringCheck?.includes(r.id)) deleting.add(r.id)
      if (world.checkFails?.includes(r.id)) throw new Error('git timed out')
      if (world.asksMerged?.includes(r.id)) mergedAnswers[r.id] = await merged(r.cwd, r.id)
      return world.left && r.id in world.left ? world.left[r.id] : []
    },
    deleting: (r) => deleting.has(r.id),
    worktrees: async (ws) => world.worktrees?.[ws] ?? [],
    repoOf: async (ws) => {
      repoAsked.push(ws)
      if (world.gitSilent?.includes(ws)) throw new Error('git gave no answer')
      const knownFromBefore = world.repos?.[ws]
      if (!knownFromBefore && world.outOfReach?.includes(ws)) throw new Error('Operation timed out')
      return knownFromBefore ?? null
    },
    pulls: async () => world.pulls ?? null,
    mergedHeadsByBranch: async (ws) => {
      mergedAsked.push(ws)
      return world.merged === undefined ? new Map() : world.merged
    },
    mergedHeads: async (_dir, branch) => {
      mergedAskedOne.push(branch)
      return world.mergedOne?.[branch] ?? []
    },
    notes: () => ({ ...notes }),
    saveNote: (key, text) => {
      if (text) notes[key] = text
      else delete notes[key]
    },
    projectFiles: async (ws) => {
      if (world.outOfReach?.includes(ws)) throw new Error('Operation timed out')
      return Object.keys(world.files?.[ws] ?? {}).map((name) => ({ name, path: `${ws}/${name}` }))
    },
    readText: async (file) => {
      const [ws, name] = [file.slice(0, file.lastIndexOf('/')), file.split('/').at(-1)!]
      return world.files?.[ws]?.[name] ?? ''
    },
    servers: async () => world.servers ?? [],
    butlerFolder: () => BUTLER_FOLDER,
    now: () => NOW
  }
  const verb = todoVerb(deps)
  const run = (args: string[], tabId = BUTLER_TAB, backendId: BackendId = 'codex') =>
    Promise.resolve(
      verb(args, {
        tabId,
        cwd: BUTLER_FOLDER,
        session: { ...live(row('butler'), 'waiting'), tabId, backendId }
      })
    )
  return { run, notes, checked, repoAsked, mergedAsked, mergedAskedOne, mergedAnswers }
}

function sidebarOf(
  entries: [string, SessionRow[]][],
  butlerRows: SessionRow[] = []
): WorkspaceRows[] {
  return [
    ...entries.map(([path, rows]) => ({
      workspace: { path, missing: false, isGit: true, hasHistory: true },
      rows
    })),
    {
      workspace: {
        path: BUTLER_FOLDER,
        missing: false,
        isGit: false,
        hasHistory: true,
        claim: butlersFolderClaim(USER_DATA)
      },
      rows: butlerRows
    }
  ]
}

function section(text: string, title: string): string {
  const start = text.indexOf(`\n${title}`)
  const rest = text.slice(start + 1)
  const end = rest.search(/\n\n[A-Z][A-Z -]+[A-Z](\s\(|\n)/)
  return end < 0 ? rest : rest.slice(0, end)
}

describe('koloft todo', () => {
  it('is only for the butler and the helpers in its folder; anyone else is refused', async () => {
    const { run } = harness({ sidebar: sidebarOf([]), sessions: [] })
    expect(await run([], 'tab-project-session')).toEqual({
      text: TODO_ONLY_FOR_THE_BUTLER,
      exit: 1
    })
    expect(TODO_ONLY_FOR_THE_BUTLER).toBe(
      'koloft todo: only the butler and the helpers it starts in its own folder can use it.'
    )
  })

  it('prints the way to sort out to-dos, then the sessions waiting on the owner by kind, leaving out working ones and the butler’s own folder; a session whose tab is asleep is listed, on this Mac or another machine, while one running with no tab here is left out as working; every idle local open or asleep session is checked for work left, a closed one only in a listed worktree, and an open or asleep one not asking the owner says when nothing is left in its worktree or closing it deletes no worktree; one whose agent was killed at work is not taken for a working one but listed among the closed, saying it ended unexpectedly', async () => {
    const asking = row('asking', { running: true, mtime: NOW - DAY })
    const done = row('done', { running: true, backendId: 'codex' })
    const clean = row('clean', { running: true, cwd: `${SHOP}/.claude/worktrees/tidy` })
    const rested = row('rested', {
      running: true,
      backendId: 'codex',
      cwd: `${SHOP}/.claude/worktrees/rest`
    })
    const working = row('working', { running: true, cwd: `${SHOP}/.claude/worktrees/busy` })
    const asleep = row('asleep', {
      running: true,
      backendId: 'agy',
      cwd: `${SHOP}/.claude/worktrees/nap`
    })
    const dirty = row('dirty', { cwd: `${SHOP}/.claude/worktrees/fix`, mtime: NOW - 3 * DAY })
    const old = row('old', { mtime: NOW - 40 * DAY })
    const killed = row('killed', { backendId: 'codex' })
    const helper = row('helper', { cwd: BUTLER_FOLDER })
    const onBox = row('on-box', { running: true, backendId: 'agy', cwd: '/srv/app' })
    const noTabHere = row('no-tab-here', { running: true, cwd: `${SHOP}/.claude/worktrees/away` })
    const { run, checked } = harness({
      sidebar: sidebarOf(
        [
          [SHOP, [asking, done, clean, working, asleep, rested, noTabHere, dirty, old, killed]],
          [REMOTE, [onBox]]
        ],
        [helper]
      ),
      sessions: [
        live(asking, 'waiting'),
        live(done, 'idle'),
        live(clean, 'idle'),
        live(working, 'working'),
        { ...live(killed, 'working'), alive: false }
      ],
      asking: ['tab-asking'],
      asleep: ['asleep', 'rested', 'on-box'],
      endedUnexpectedly: ['killed', 'dirty'],
      worktrees: {
        [SHOP]: [
          { dir: `${SHOP}/.claude/worktrees/tidy`, branch: 'tidy' },
          { dir: `${SHOP}/.claude/worktrees/rest`, branch: 'rest' },
          { dir: `${SHOP}/.claude/worktrees/busy`, branch: 'busy' },
          { dir: `${SHOP}/.claude/worktrees/nap`, branch: 'nap' },
          { dir: `${SHOP}/.claude/worktrees/away`, branch: 'away' },
          { dir: `${SHOP}/.claude/worktrees/fix`, branch: 'fix' }
        ]
      },
      left: {
        done: null,
        asleep: [changes(' M c.ts')],
        dirty: [changes(' M a.ts', '?? b.ts'), commits('abc1 fix')]
      }
    })
    const { text } = await run([])
    expect(text.startsWith('SORTING OUT THE TO-DOS')).toBe(true)
    const sessions = section(text, 'SESSIONS')
    expect(sessions).toContain('Asking the owner a question:\n- "asking title" · Claude')
    expect(sessions).toMatch(
      /Open, finished its turn:\n- "done title" · Codex .* · id: done · closing it deletes no worktree\n- "clean title" · Claude .* · branch: tidy · nothing left in its worktree\n/
    )
    expect(sessions).toMatch(
      /Closed, with work left in its worktree.*:\n- "dirty title" .* · ended unexpectedly, so its work may be cut off .* · Changes not committed: 2; Commits on no other branch and no remote branch: 1/
    )
    expect(sessions).toMatch(
      /Closed, nothing left in a worktree .*\n- "old title" .*last active 40 days ago · id: old\n- "killed title" · Codex .* · id: killed · ended unexpectedly, so its work may be cut off$/
    )
    expect(sessions).toMatch(
      /Open, asleep: .*\n- "asleep title" · Antigravity .* · branch: nap · Changes not committed: 1\n- "rested title" · Codex .* · branch: rest · nothing left in its worktree\n- "on-box title" · Antigravity · .* · box · /
    )
    expect(sessions).not.toContain('working title')
    expect(sessions).not.toContain('no-tab-here title')
    expect(sessions).not.toContain('helper title')
    expect(sessions.match(/nothing left in its worktree/g)).toHaveLength(2)
    expect([...checked].sort()).toEqual(['asking', 'asleep', 'clean', 'dirty', 'done', 'rested'])
  })

  // CODEX§21
  it('sorts a session that runs in the background with no tab by what it does there: one at work is left out, one that asks is asking the owner, one at rest finished its turn', async () => {
    const works = row('works', { inBackground: { status: 'working' } })
    const asks = row('asks', { inBackground: { status: 'approval', asks: 'Bash: npm test' } })
    const rests = row('rests', { inBackground: { status: 'waiting' } })
    const { run } = harness({
      sidebar: sidebarOf([[SHOP, [works, asks, rests]]]),
      sessions: []
    })
    const sessions = section((await run([])).text, 'SESSIONS')
    expect(sessions).toContain('Asking the owner a question:\n- "asks title"')
    expect(sessions).toContain('Open, finished its turn:\n- "rests title"')
    expect(sessions).not.toContain('works title')
    expect(sessions).not.toContain('Closed')
  })

  it('leaves out a conversation that works on in a tab showing another one, and lists one that asks there as asking the owner', async () => {
    const shown = row('shown', { running: true, backendId: 'codex' })
    const works = row('works', { backendId: 'codex' })
    const asks = row('asks', { backendId: 'codex' })
    const { run } = harness({
      sidebar: sidebarOf([[SHOP, [shown, works, asks]]]),
      sessions: [
        {
          ...live(shown, 'idle'),
          unseen: [
            { sessionId: 'works', title: works.title, status: 'working' },
            { sessionId: 'asks', title: asks.title, status: 'approval' }
          ]
        }
      ]
    })
    const sessions = section((await run([])).text, 'SESSIONS')
    expect(sessions).toContain('Asking the owner a question:\n- "asks title" · Codex')
    expect(sessions).not.toContain('works title')
    expect(sessions).not.toContain('Closed')
  })

  it('never calls a worktree clean, or a closed session’s worktree empty, when Koloft could not check it', async () => {
    const stuck = row('stuck', { running: true, cwd: `${SHOP}/.claude/worktrees/stuck` })
    const gone = row('gone', { cwd: `${SHOP}/.claude/worktrees/gone` })
    const { run } = harness({
      sidebar: sidebarOf([[SHOP, [stuck, gone]]]),
      sessions: [live(stuck, 'idle')],
      worktrees: {
        [SHOP]: [
          { dir: `${SHOP}/.claude/worktrees/stuck`, branch: 'stuck' },
          { dir: `${SHOP}/.claude/worktrees/gone`, branch: 'gone' }
        ]
      },
      checkFails: ['stuck', 'gone']
    })
    const sessions = section((await run([])).text, 'SESSIONS')
    expect(sessions).toContain(
      'branch: stuck · Koloft could not check what is left in its worktree'
    )
    expect(sessions).toMatch(
      /Closed, with work left in its worktree, or Koloft could not check it:\n- "gone title" .* · branch: gone · Koloft could not check/
    )
    expect(sessions).not.toContain('nothing left')
  })

  it('says Koloft is deleting the worktree, among the closed sessions, when a removal is under way before, during or by the end of the check, or after git let go of the worktree, never naming the half-deleted files as work left or the check as failed', async () => {
    const tree = (name: string): string => `${SHOP}/.claude/worktrees/${name}`
    const before = row('before', { cwd: tree('before') })
    const during = row('during', { cwd: tree('during') })
    const broke = row('broke', { cwd: tree('broke') })
    const unlisted = row('unlisted', { cwd: tree('unlisted') })
    const { run } = harness({
      sidebar: sidebarOf([[SHOP, [before, during, broke, unlisted]]]),
      sessions: [],
      worktrees: {
        [SHOP]: [
          { dir: before.cwd, branch: 'before' },
          { dir: during.cwd, branch: 'during' },
          { dir: broke.cwd, branch: 'broke' }
        ]
      },
      left: {
        before: [changes(' D src/a.ts')],
        during: [changes(' D src/b.ts')]
      },
      checkFails: ['broke'],
      deleting: ['before', 'unlisted'],
      startsDeletingDuringCheck: ['during', 'broke']
    })
    const sessions = section((await run([])).text, 'SESSIONS')
    expect(sessions).toMatch(
      /Closed, nothing left in a worktree[^\n]*:\n- "before title" .* · branch: before · Koloft is deleting its worktree\n- "during title" .* · branch: during · Koloft is deleting its worktree\n- "broke title" .* · branch: broke · Koloft is deleting its worktree\n- "unlisted title" .* · Koloft is deleting its worktree/
    )
    expect(sessions).not.toContain('Changes not committed')
    expect(sessions).not.toContain('could not check')
  })

  it('tells the work-left check which commits merged pull requests hold from one list per repository, asking about one branch alone only when it is not in that list', async () => {
    const tree = (name: string, ws = SHOP) => `${ws}/.claude/worktrees/${name}`
    const shipped = row('shipped', { cwd: tree('shipped') })
    const older = row('older', { cwd: tree('older') })
    const copied = row('copied', { cwd: tree('copied', SHOP_COPY) })
    const { run, mergedAsked, mergedAskedOne, mergedAnswers } = harness({
      sidebar: sidebarOf([
        [SHOP, [shipped, older]],
        [SHOP_COPY, [copied]]
      ]),
      sessions: [],
      repos: { [SHOP]: 'acme/shop', [SHOP_COPY]: 'acme/shop' },
      worktrees: {
        [SHOP]: [
          { dir: tree('shipped'), branch: 'shipped' },
          { dir: tree('older'), branch: 'older' }
        ],
        [SHOP_COPY]: [{ dir: tree('copied', SHOP_COPY), branch: 'copied' }]
      },
      asksMerged: ['shipped', 'older', 'copied'],
      merged: new Map([
        ['shipped', ['aaa1']],
        ['copied', ['ccc3']]
      ]),
      mergedOne: { older: ['bbb2'] }
    })
    await run([])
    expect(mergedAnswers).toEqual({ shipped: ['aaa1'], older: ['bbb2'], copied: ['ccc3'] })
    expect(mergedAsked).toHaveLength(1)
    expect(mergedAskedOne).toEqual(['older'])
  })

  it('when GitHub could not be asked about merged pull requests, the work-left check is told so, and the summary counts only the commits and keeps the note', async () => {
    const stray = row('stray', { cwd: `${SHOP}/.claude/worktrees/stray` })
    const { run, mergedAskedOne, mergedAnswers } = harness({
      sidebar: sidebarOf([[SHOP, [stray]]]),
      sessions: [],
      worktrees: { [SHOP]: [{ dir: `${SHOP}/.claude/worktrees/stray`, branch: 'stray' }] },
      asksMerged: ['stray'],
      merged: null,
      left: {
        stray: [notAsked('ddd4 work')]
      }
    })
    const sessions = section((await run([])).text, 'SESSIONS')
    expect(mergedAnswers).toEqual({ stray: null })
    expect(mergedAskedOne).toEqual([])
    expect(sessions).toContain(
      `branch: stray · Commits on no other branch and no remote branch: 1 (${GITHUB_NOT_ASKED})`
    )
  })

  it('lists the owner’s open pull requests with what decides them; one on a listed worktree session’s branch goes with that session, one on a working session’s stays here and says so, the others are only counted, and the issues pull requests close are named', async () => {
    const fixing = row('fixing', { running: true, cwd: `${SHOP}/.claude/worktrees/fix-login` })
    const busy = row('busy', { running: true, cwd: `${SHOP}/.claude/worktrees/busy` })
    const asleep = row('asleep', { running: true, cwd: `${SHOP}/.claude/worktrees/refine` })
    const { run } = harness({
      sidebar: sidebarOf([
        [SHOP, [fixing, busy, asleep]],
        [SHOP_COPY, []]
      ]),
      sessions: [live(fixing, 'waiting'), live(busy, 'working')],
      asleep: ['asleep'],
      worktrees: {
        [SHOP]: [
          { dir: `${SHOP}/.claude/worktrees/fix-login`, branch: 'fix-login' },
          { dir: `${SHOP}/.claude/worktrees/busy`, branch: 'busy' },
          { dir: `${SHOP}/.claude/worktrees/refine`, branch: 'refine' }
        ]
      },
      repos: { [SHOP]: 'octo/shop', [SHOP_COPY]: 'octo/shop' },
      pulls: {
        state: 'ok',
        me: 'alice',
        closesUnknown: false,
        pulls: [
          pull(41, { title: 'Bump vite', closes: [12] }),
          pull(42, { author: 'bob', reviewers: ['alice'], checks: 'failing', files: 3 }),
          pull(43, { author: 'bob' }),
          pull(44, { branch: 'fix-login' }),
          pull(45, { branch: 'busy' }),
          pull(46, { branch: 'refine' })
        ]
      }
    })
    const { text } = await run([])
    expect(section(text, 'SESSIONS')).toMatch(
      /"fixing title" .* · branch: fix-login · .*its pull request: #44 /
    )
    expect(section(text, 'SESSIONS')).toMatch(
      /"asleep title" .* · branch: refine · .*its pull request: #46 /
    )
    const pulls = section(text, 'PULL REQUESTS')
    expect(pulls).not.toMatch(/- #46/)
    expect(pulls.match(/octo\/shop \(/g)).toHaveLength(1)
    expect(pulls).toContain(
      '- #41 "Bump vite" · opened by the owner · checks: passing · 1 file changed · open 5 days · closes #12'
    )
    expect(pulls).toContain(
      '- #42 "PR 42" · opened by bob · asks the owner to review · checks: failing · 3 files changed'
    )
    expect(pulls).toContain('other open pull requests, not tied to a session: #43 ')
    expect(pulls).not.toMatch(/- #44/)
    expect(pulls).toMatch(/- #45 .* · its session "busy title" is working/)
    expect(pulls).toContain('issues an open pull request says it closes: #12 (#41)')
  })

  it('says so when the gh that lists pull requests cannot tell which issues they close', async () => {
    const { run } = harness({
      sidebar: sidebarOf([[SHOP, []]]),
      sessions: [],
      repos: { [SHOP]: 'octo/shop' },
      pulls: { state: 'ok', me: 'alice', closesUnknown: true, pulls: [pull(41)] }
    })
    expect(section((await run([])).text, 'PULL REQUESTS')).toContain('too old to tell')
  })

  it('shows each workspace with its to-do note, or, with none yet, the instruction and TODO files to look at', async () => {
    const { run } = harness({
      sidebar: sidebarOf([
        [SHOP, [row('s', { mtime: NOW - DAY })]],
        [NOTES_WS, []]
      ]),
      sessions: [],
      repos: { [SHOP]: 'octo/shop' },
      notes: { 'octo/shop': 'Issues assigned to alice.' },
      files: {
        [NOTES_WS]: {
          'AGENTS.md': '',
          'CLAUDE.md': '',
          'GEMINI.md': '',
          'TODO.md': '',
          'README.md': ''
        }
      }
    })
    const workspaces = section((await run([])).text, 'WORKSPACES')
    expect(workspaces).toContain(
      'shop · /work/shop · GitHub octo/shop · last used 1 day ago · to-do note (for every workspace of octo/shop): "Issues assigned to alice."'
    )
    expect(workspaces).toContain(
      'notes · /work/notes · no GitHub repository · no sessions yet · no to-do note yet · files: AGENTS.md, CLAUDE.md, GEMINI.md, TODO.md'
    )
  })

  it('for a workspace whose machine it could not reach, says so and why, among the pull requests too, and calls neither its GitHub repository nor its note absent, and gives the note saved for its folder if there is one; with the repository known from before, names it and says it has no note yet; one on a machine that answers is told like any other', async () => {
    const noted = formatRemoteKey('box', '/srv/noted')
    const known = formatRemoteKey('box', '/srv/known')
    const answers = formatRemoteKey('hut', '/srv/answers')
    const { run } = harness({
      sidebar: sidebarOf([
        [REMOTE, []],
        [noted, []],
        [known, []],
        [answers, []]
      ]),
      sessions: [],
      repos: { [known]: 'octo/known' },
      notes: { 'octo/app': 'Issues assigned to alice.', [noted]: 'The TODO.md file.' },
      outOfReach: [REMOTE, noted, known],
      files: { [answers]: { 'TODO.md': '' } }
    })
    const { text } = await run([])
    const lines = section(text, 'WORKSPACES').split('\n')
    const lineOf = (name: string): string => lines.find((l) => l.startsWith(`${name} · `)) ?? ''
    const why = /could not reach box .*Operation timed out/

    expect(lineOf('app')).toMatch(why)
    expect(lineOf('app')).toMatch(/does not know.* GitHub repository.* to-do note/)
    expect(lineOf('app')).not.toMatch(/no GitHub repository|no to-do note/)
    expect(lineOf('noted')).toMatch(why)
    expect(lineOf('noted')).toContain('The TODO.md file.')
    expect(lineOf('noted')).not.toMatch(/no GitHub repository|no to-do note/)
    expect(lineOf('known')).toMatch(why)
    expect(lineOf('known')).toMatch(/ · GitHub octo\/known · .*no to-do note yet/)
    expect(lineOf('answers')).toMatch(
      / · no GitHub repository · .* · no to-do note yet · files: TODO\.md$/
    )
    const pulls = section(text, 'PULL REQUESTS')
    expect(pulls).toMatch(why)
    expect(pulls).not.toContain('No workspace is on GitHub.')
  })

  it('for a workspace on this Mac whose git gave no answer, says so, still lists its instruction and TODO files, and calls neither its GitHub repository nor its note absent', async () => {
    const { run } = harness({
      sidebar: sidebarOf([[NOTES_WS, []]]),
      sessions: [],
      gitSilent: [NOTES_WS],
      files: { [NOTES_WS]: { 'AGENTS.md': '', 'TODO.md': '' } }
    })
    const workspaces = section((await run([])).text, 'WORKSPACES')
    expect(workspaces).toContain('git gave no answer')
    expect(workspaces).toMatch(/ · files: AGENTS\.md, TODO\.md$/)
    expect(workspaces).not.toMatch(/no GitHub repository|no to-do note/)
  })

  it('names each MCP server, which agents reach it and from where, once even when two project files above one workspace set it up, and which ones the butler’s own agent can use from its folder', async () => {
    const { run } = harness({
      sidebar: sidebarOf([]),
      sessions: [],
      servers: [
        { name: 'linear', backend: 'codex' },
        { name: 'linear', backend: 'claude' },
        { name: 'jira', backend: 'claude', onlyIn: SHOP },
        { name: 'jira', backend: 'claude', onlyIn: SHOP }
      ]
    })
    const tools = section((await run([])).text, 'TOOLS SET UP')
    expect(tools).toMatch(/^- jira: Claude \(only in \/work\/shop\)$/m)
    expect(tools).toContain('- linear: Claude (everywhere), Codex (everywhere)')
    expect(tools).toContain('You and your helpers run on Codex, so you can use: linear.')
  })

  it('with nothing set up, prints the way to sort out to-dos and each section, word for word', async () => {
    const { run } = harness({ sidebar: sidebarOf([]), sessions: [] })
    const { text } = await run([])
    expect(text.slice(text.indexOf('\n\nWORKSPACES\n'))).toBe(
      [
        '',
        '',
        'WORKSPACES',
        '',
        '',
        'SESSIONS (every workspace; the butler and its helpers left out; working sessions left out; a session on another machine shows no work left, which Koloft cannot check there)',
        '',
        'None.',
        '',
        "PULL REQUESTS (a pull request whose branch is a listed worktree session's is listed with that session above)",
        '',
        'No workspace is on GitHub.',
        '',
        'TOOLS SET UP FOR THE AGENTS (MCP servers; to-do tools such as Linear or Jira are among them)',
        '',
        'No agent has an MCP server set up.'
      ].join('\n')
    )
  })

  it('answers wrong arguments with its usage, word for word', async () => {
    const { run } = harness({ sidebar: sidebarOf([[NOTES_WS, []]]), sessions: [] })
    expect(await run(['list'])).toEqual({
      text: 'koloft todo: run it alone, or: koloft todo note <workspace> [-- "<note>"] | koloft todo file <workspace> <file>',
      exit: 2
    })
    expect(await run(['note'])).toEqual({
      text: 'koloft todo note: give a workspace, and a note after -- to save it, like: koloft todo note koloft -- "To-dos are GitHub issues assigned to me."',
      exit: 2
    })
    expect(await run(['file', 'notes'])).toEqual({
      text: 'koloft todo file: give a workspace and one of the files koloft todo listed for it, like: koloft todo file koloft CLAUDE.md',
      exit: 2
    })
    expect(await run(['file', 'notes', '.env'])).toEqual({
      text: 'koloft todo file: .env is not one of the files koloft todo reads there.',
      exit: 1
    })
  })

  it('names the workspaces to pick from when one is unknown or two share a name, word for word, says a note was removed, and cuts a long file where a turn ends', async () => {
    const { run } = harness({
      sidebar: sidebarOf([
        [SHOP, []],
        ['/other/shop', []],
        [NOTES_WS, []]
      ]),
      sessions: [],
      files: { [NOTES_WS]: { 'TODO.md': 'x'.repeat(20_001) } }
    })
    expect((await run(['note', 'nope'])).text).toBe(
      'koloft todo note: there is no workspace "nope" in Koloft\'s sidebar. Give the folder name or full path of one of these:\n  /work/shop\n  /other/shop\n  /work/notes'
    )
    expect((await run(['note', 'shop'])).text).toBe(
      'koloft todo note: 2 workspaces are named "shop". Give the full path:\n  /work/shop\n  /other/shop'
    )
    expect((await run(['note', 'notes', '--'])).text).toBe(
      'Removed the to-do note of the workspace /work/notes.'
    )
    expect((await run(['file', 'notes', 'TODO.md'])).text).toBe(
      `${'x'.repeat(20_000)}\n[koloft: cut at 20000 characters]`
    )
  })
})

describe('koloft todo note', () => {
  it('keeps one note per GitHub repository, shared by its workspaces, and one per workspace otherwise; an empty note removes it', async () => {
    const { run, notes } = harness({
      sidebar: sidebarOf([
        [SHOP, []],
        [SHOP_COPY, []],
        [NOTES_WS, []]
      ]),
      sessions: [],
      repos: { [SHOP]: 'octo/shop', [SHOP_COPY]: 'octo/shop' }
    })
    expect((await run(['note', 'shop'])).text).toBe(
      'The repository octo/shop has no to-do note yet.'
    )
    expect((await run(['note', 'shop', '--', 'Issues assigned to alice.'])).text).toBe(
      'Saved the to-do note of the repository octo/shop.'
    )
    expect((await run(['note', 'shop-2'])).text).toBe('Issues assigned to alice.')
    await run(['note', 'notes', '--', 'The TODO.md file.'])
    expect(notes).toEqual({
      'octo/shop': 'Issues assigned to alice.',
      [NOTES_WS]: 'The TODO.md file.'
    })
    await run(['note', 'notes', '--'])
    expect(notes).toEqual({ 'octo/shop': 'Issues assigned to alice.' })
  })

  it('while the machine of a workspace is out of reach and its repository is not known, reading, saving and removing its note each say so and why, and change no note; once the machine is back the note goes to the repository', async () => {
    const before = { [REMOTE]: 'The TODO.md file.' }
    const world: World = {
      sidebar: sidebarOf([[REMOTE, []]]),
      sessions: [],
      notes: before,
      outOfReach: [REMOTE]
    }
    const { run, notes } = harness(world)
    for (const args of [[], ['--', 'Issues assigned to alice.'], ['--']]) {
      const { text, exit } = await run(['note', 'app', ...args])
      expect(exit).toBe(1)
      expect(text).toMatch(/could not reach box .*Operation timed out/)
      expect(notes).toEqual(before)
    }

    Object.assign(world, { outOfReach: [], repos: { [REMOTE]: 'octo/app' } })
    await run(['note', 'app', '--', 'Issues assigned to alice.'])
    expect(notes).toEqual({ 'octo/app': 'Issues assigned to alice.' })
  })

  it('while another workspace that may be of the same repository is out of reach with a note saved for its folder, a repository with no note of its own is not said to have none: the answer says Koloft does not know, why, and that note; removing says so too, and a repository with its own note reads as usual', async () => {
    const world: World = {
      sidebar: sidebarOf([
        [SHOP, []],
        [REMOTE, []]
      ]),
      sessions: [],
      repos: { [SHOP]: 'octo/shop' },
      notes: { [REMOTE]: 'The TODO.md file.' },
      outOfReach: [REMOTE]
    }
    const why = /could not reach box .*Operation timed out/
    const { run, notes } = harness(world)
    const read = (await run(['note', 'shop'])).text
    expect(read).toMatch(/does not know/)
    expect(read).toMatch(why)
    expect(read).toContain('The TODO.md file.')
    expect(read).not.toContain('no to-do note')

    await run(['note', 'shop', '--', 'Issues assigned to alice.'])
    expect((await run(['note', 'shop'])).text).toBe('Issues assigned to alice.')

    const removed = (await run(['note', 'shop', '--'])).text
    expect(removed).toContain('Removed the to-do note of the repository octo/shop.')
    expect(removed).toMatch(why)
    expect(removed).toContain('The TODO.md file.')
    expect(notes).toEqual({ [REMOTE]: 'The TODO.md file.' })
  })

  it('reading asks for the repository of another workspace only when the note is absent and that workspace has a note saved for its folder, so a silent machine is not waited for', async () => {
    const { run, repoAsked } = harness({
      sidebar: sidebarOf([
        [SHOP, []],
        [NOTES_WS, []],
        [REMOTE, []]
      ]),
      sessions: [],
      repos: { [SHOP]: 'octo/shop' },
      notes: { [NOTES_WS]: 'The TODO.md file.' },
      outOfReach: [REMOTE]
    })
    expect((await run(['note', 'shop'])).text).toBe(
      'The repository octo/shop has no to-do note yet.'
    )
    expect(repoAsked).toEqual([SHOP, NOTES_WS])

    await run(['note', 'shop', '--', 'Issues assigned to alice.'])
    repoAsked.length = 0
    expect((await run(['note', 'shop'])).text).toBe('Issues assigned to alice.')
    expect(repoAsked).toEqual([SHOP])
  })

  const folderNoteBeforeTheRepo = (notes: Record<string, string>) =>
    harness({
      sidebar: sidebarOf([
        [SHOP, []],
        [SHOP_COPY, []],
        [NOTES_WS, []]
      ]),
      sessions: [],
      repos: { [SHOP]: 'octo/shop', [SHOP_COPY]: 'octo/shop' },
      notes
    })

  it('a note written for a folder before it had a GitHub repository becomes the note of that repository, for every workspace of it, once Koloft sees the repository', async () => {
    const shared = 'to-do note (for every workspace of octo/shop): "Issues assigned to alice."'
    const listed = folderNoteBeforeTheRepo({
      [SHOP]: 'Issues assigned to alice.',
      [NOTES_WS]: 'The TODO.md file.'
    })
    expect((await listed.run([])).text.split(shared)).toHaveLength(3)
    expect(listed.notes).toEqual({
      'octo/shop': 'Issues assigned to alice.',
      [NOTES_WS]: 'The TODO.md file.'
    })
    const asked = folderNoteBeforeTheRepo({ [SHOP]: 'Issues assigned to alice.' })
    expect((await asked.run(['note', 'shop-2'])).text).toBe('Issues assigned to alice.')
    expect(asked.notes).toEqual({ 'octo/shop': 'Issues assigned to alice.' })
  })

  it('when two folders of one repository each kept a different older note, the first becomes the note of the repository and the line of the other workspace shows its own older note as well; an older note that says the same is not shown twice, and a workspace with no older note gets nothing extra', async () => {
    const linesWith = async (notes: Record<string, string>) => {
      const { run } = folderNoteBeforeTheRepo({ [NOTES_WS]: 'The plan.md file.', ...notes })
      const lines = section((await run([])).text, 'WORKSPACES').split('\n')
      return [SHOP, SHOP_COPY, NOTES_WS].map((ws) => lines.find((l) => l.includes(` ${ws} · `)))
    }
    const shared = 'to-do note (for every workspace of octo/shop): "Issues assigned to alice."'
    const noOlderNoteLeft = await linesWith({ [SHOP]: 'Issues assigned to alice.' })
    const [shop, copy, other] = await linesWith({
      [SHOP]: 'Issues assigned to alice.',
      [SHOP_COPY]: 'The TODO.md file.'
    })
    expect(copy).toContain(shared)
    expect(copy).toContain('The TODO.md file.')
    expect([shop, other]).toEqual([noOlderNoteLeft[0], noOlderNoteLeft[2]])
    expect(shop).toContain(shared)
    expect(other?.split('The plan.md file.')).toHaveLength(2)

    expect(
      await linesWith({
        [SHOP]: 'Issues assigned to alice.',
        [SHOP_COPY]: 'Issues assigned to alice.'
      })
    ).toEqual(noOlderNoteLeft)
    expect(noOlderNoteLeft[1]?.split('Issues assigned to alice.')).toHaveLength(2)
  })

  it('removing the note of a repository also removes the older notes its folders kept from before it had the repository, so none of them comes back', async () => {
    const { run, notes } = folderNoteBeforeTheRepo({
      [SHOP]: 'Issues assigned to alice.',
      [SHOP_COPY]: 'The TODO.md file.',
      'octo/shop': 'Issues and pull requests assigned to alice.'
    })
    expect((await run(['note', 'shop'])).text).toBe('Issues and pull requests assigned to alice.')
    await run(['note', 'shop', '--'])
    expect(notes).toEqual({})
    await run([])
    expect((await run(['note', 'shop-2'])).text).toBe(
      'The repository octo/shop has no to-do note yet.'
    )
  })
})

describe('the text of koloft todo about work left and pull requests it could not list, pinned so that moving it changes no character', () => {
  it('sums up each kind of work a closed worktree holds', async () => {
    const at = (name: string) => `${SHOP}/.claude/worktrees/${name}`
    const rows = ['changes', 'commits', 'unasked', 'unlisted', 'gone'].map((id) =>
      row(id, { cwd: at(id) })
    )
    const { run } = harness({
      sidebar: sidebarOf([[SHOP, rows]]),
      sessions: [],
      worktrees: { [SHOP]: rows.map((r) => ({ dir: r.cwd, branch: r.id })) },
      left: {
        changes: [changes(' M a.ts', '?? b.ts')],
        commits: [commits('abc1 fix', 'abc2 more')],
        unasked: [notAsked('ddd4 work')],
        unlisted: [problem(`git could not list the commits in ${at('unlisted')}.`)],
        gone: [problem(`git could not read ${at('gone')}: its .git file is gone.`)]
      }
    })
    await expect(section((await run([])).text, 'SESSIONS') + '\n').toMatchFileSnapshot(
      './text/work-left.txt'
    )
  })

  it('says why it could not list the pull requests of a repository', async () => {
    const said = async (gh: Parameters<typeof listTodoPulls>[0]) =>
      JSON.stringify(await listTodoPulls(gh, { owner: 'octo', repo: 'shop' }))
    const result = (over: Partial<GhResult>): GhResult => ({
      code: 1,
      stdout: '',
      stderr: '',
      missing: false,
      ...over
    })
    const lines = [
      await said(async () => result({ missing: true, code: null })),
      await said(async () => result({ code: 4 })),
      await said(async (args) =>
        args[0] === 'api'
          ? result({ code: 0, stdout: 'alice\n' })
          : result({ stderr: 'HTTP 502\n' })
      ),
      await said(async () => result({}))
    ]
    await expect(lines.join('\n') + '\n').toMatchFileSnapshot('./text/pulls-failed.txt')
  })
})

describe('koloft todo file', () => {
  it('prints an instruction or TODO file of a workspace, and nothing else', async () => {
    const { run } = harness({
      sidebar: sidebarOf([[NOTES_WS, []]]),
      sessions: [],
      files: {
        [NOTES_WS]: { 'CLAUDE.md': 'Mark decisions with Needs decision.', '.env': 'SECRET=1' }
      }
    })
    expect((await run(['file', 'notes', 'CLAUDE.md'])).text).toBe(
      'Mark decisions with Needs decision.'
    )
    expect(await run(['file', 'notes', '.env'])).toMatchObject({ exit: 1 })
  })

  it('says it could not reach the machine, and why, when it could not look; that a file is not one of the files there, only when the machine listed them', async () => {
    const world = { sidebar: sidebarOf([[REMOTE, []]]), sessions: [] }
    const notThere = 'is not one of the files'

    const unseen = await harness({ ...world, outOfReach: [REMOTE] }).run(['file', 'app', 'TODO.md'])
    expect(unseen.exit).toBe(1)
    expect(unseen.text).toMatch(/could not reach box .*Operation timed out/)
    expect(unseen.text).not.toContain(notThere)

    const listed = harness({ ...world, files: { [REMOTE]: { 'AGENTS.md': '' } } })
    expect((await listed.run(['file', 'app', 'TODO.md'])).text).toContain(notThere)
  })
})
