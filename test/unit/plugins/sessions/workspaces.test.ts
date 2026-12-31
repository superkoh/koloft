import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import os from 'os'
import { execFileSync } from 'child_process'
import { EventEmitter } from 'events'
import {
  WorkspaceManager,
  scratchRootsAround,
  type WorkspaceManagerDeps
} from '../../../../src/plugins/sessions/main/workspaces'
import {
  ClaudeSessionStore,
  type ClaudeSessionStoreDeps,
  type LiveSession
} from '../../../../src/agents/claude/main/claudeSessionStore'
import { rowsKeptInMemory } from '../../../../src/agents/kit/main/rowsKeptInMemory'
import { BackgroundFile } from '../../../../src/main/backgroundFile'
import { rowsOfEveryAgent } from '../../../../src/core/agent/sessionRows'
import { projectInfoFor } from '../../../../src/main/projectInfo'
import { skipSameSend } from '../../../../src/main/skipSameSend'
import { encodeCwd } from '@shared/cwdKey'
import {
  PENDING_SESSION_TITLE,
  type BackendId,
  type BackendSessionRow,
  type DiscoveredFolder,
  type InBackground,
  type LayoutV6,
  type SessionRow,
  type SessionWorkbenchState,
  type WorkspaceRows
} from '@shared/types'
import { workspaceWorkbenchKey } from '@shared/workbenchState'

const A_LIST_COMES_WITHIN_ON_A_CROWDED_MAC_MS = 8000
const eventually = (check: () => void): Promise<void> =>
  vi.waitFor(check, { timeout: A_LIST_COMES_WITHIN_ON_A_CROWDED_MAC_MS })

let root: string
let projectsRoot: string
let repo: string
let plain: string
let layout: LayoutV6
let bindings: Map<string, string>
let pushed: WorkspaceRows[][]
let saves: number
let dropped: string[]
let mgr: WorkspaceManager
let everyMgr: WorkspaceManager[] = []
let claude: ClaudeSessionStore
let conductorIds: Set<string>

const SEEDED: SessionWorkbenchState = { open: false, tabs: [] }

type AsTheEntryFileWiresThem = Omit<
  WorkspaceManagerDeps,
  'agents' | 'sessionsRunningOnTheMachine'
> &
  Pick<
    ClaudeSessionStoreDeps,
    | 'projectsRoot'
    | 'headCache'
    | 'remoteProjectsRoot'
    | 'liveSessions'
    | 'sessionsOnDiskOrRunning'
    | 'memberDropped'
  > & {
    additionalRows?(workspacePath: string): (BackendSessionRow & { backendId: BackendId })[]
    additionalMembers?(): Set<string>
    additionalFolders?(): Promise<DiscoveredFolder[]>
    additionalRunningOnTheMachine?(workspacePath: string): string[]
    agentThatDidNotLoad?: BackendId
  }

function managerAndStore({
  projectsRoot,
  headCache,
  remoteProjectsRoot,
  liveSessions,
  sessionsOnDiskOrRunning,
  memberDropped,
  additionalRows,
  additionalMembers,
  additionalFolders,
  additionalRunningOnTheMachine,
  agentThatDidNotLoad,
  ...managers
}: AsTheEntryFileWiresThem): WorkspaceManager {
  const OTHER_AGENTS: BackendId[] = ['codex', 'agy']
  const others = OTHER_AGENTS.filter((id) => id !== agentThatDidNotLoad).map((id) => ({
    id,
    rows: rowsKeptInMemory({
      rows: (ws) => (additionalRows?.(ws) ?? []).filter((r) => r.backendId === id),
      members: () => additionalMembers?.() ?? new Set<string>(),
      localHistoryFolders: async () =>
        id === OTHER_AGENTS[0] ? ((await additionalFolders?.()) ?? []) : []
    })
  }))
  const manager: WorkspaceManager = new WorkspaceManager({
    ...managers,
    agents: rowsOfEveryAgent(() => [{ id: 'claude', rows: store }, ...others]),
    sessionsRunningOnTheMachine: (ws) => [
      ...store.sessionsRunningOnTheMachine(ws),
      ...(additionalRunningOnTheMachine?.(ws) ?? [])
    ]
  })
  const store: ClaudeSessionStore = new ClaudeSessionStore({
    projectsRoot,
    headCache,
    remoteProjectsRoot,
    liveSessions,
    sessionsOnDiskOrRunning,
    memberDropped,
    pinnedPaths: () => manager.pinnedPathList(),
    listedPaths: () => manager.listedPathList(),
    remoteTargets: () => manager.remoteTargets(),
    kept: manager.keptInLayout,
    rereadRows: () => manager.refresh(),
    rereadGrownRows: () => manager.rescanForGrowth(),
    runningBindings: managers.runningBindings,
    remoteRunning: managers.remoteRunning
  })
  claude = store
  everyMgr.push(manager)
  return manager
}

function startRows(): void {
  claude.start()
  mgr.start()
}

function disposeRows(): void {
  mgr.dispose()
  claude.dispose()
}

async function scansUnderWayEnd(): Promise<void> {
  const scanning = everyMgr.splice(0) as unknown as { scanning: boolean }[]
  await eventually(() => expect(scanning.filter((m) => m.scanning)).toHaveLength(0))
}

function own(...ids: string[]): void {
  for (const id of ids) {
    layout.members.push(id)
    layout.panels[id] = SEEDED
  }
}

function writeJsonl(cwd: string, id: string, timestamp = '2026-08-08T11:00:00.000Z'): void {
  const dir = path.join(projectsRoot, encodeCwd(cwd))
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, id + '.jsonl'),
    JSON.stringify({ type: 'summary', summary: 'a session' }) +
      '\n' +
      JSON.stringify({ type: 'user', cwd, timestamp, sessionId: id }) +
      '\n'
  )
}

function setMtime(cwd: string, id: string, epochSec: number): void {
  const f = path.join(projectsRoot, encodeCwd(cwd), id + '.jsonl')
  fs.utimesSync(f, epochSec, epochSec)
}

function gitRepoWithWorktree(name: string): { repoDir: string; wtDir: string } {
  const repoDir = path.join(root, 'gitrepo')
  const git = (...args: string[]): void => {
    execFileSync('git', ['-C', repoDir, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
      stdio: 'ignore'
    })
  }
  execFileSync('git', ['init', '-q', repoDir], { stdio: 'ignore' })
  git('commit', '--allow-empty', '-q', '-m', 'init')
  const wtDir = path.join(repoDir, '.claude', 'worktrees', name)
  git('worktree', 'add', '-q', '-b', 'worktree-' + name, wtDir)
  return { repoDir, wtDir }
}

function latest(wsPath: string): WorkspaceRows {
  const last = pushed[pushed.length - 1]
  const entry = last?.find((e) => e.workspace.path === wsPath)
  if (!entry) throw new Error(`no push carrying ${wsPath} yet`)
  return entry
}

async function withFailingGitOnPath(
  run: (gitCalls: () => string[]) => Promise<void>
): Promise<void> {
  const bin = path.join(root, 'fakebin')
  const log = path.join(root, 'argv.log')
  fs.mkdirSync(bin)
  fs.writeFileSync(
    path.join(bin, 'git'),
    '#!/bin/sh\nprintf "%s\\n" "$*" >> ' + JSON.stringify(log) + '\nexit 1\n',
    { mode: 0o755 }
  )
  const realPath = process.env.PATH ?? ''
  process.env.PATH = bin + ':' + realPath
  try {
    await run(() =>
      (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '').split('\n').filter(Boolean)
    )
  } finally {
    process.env.PATH = realPath
  }
}

async function holdNextRescan(
  at: 'worktreeDirs' | 'listJsonlIds' = 'worktreeDirs'
): Promise<() => void> {
  let release!: () => void
  const held = new Promise<void>((r) => (release = r))
  type Internals = Record<typeof at, (...a: unknown[]) => Promise<unknown>>
  const internals = mgr as unknown as Internals & { rescan(): Promise<void> }
  const holder = at === 'listJsonlIds' ? (claude as unknown as Internals) : internals
  const real = holder[at].bind(holder)
  const spy = vi.spyOn(holder, at).mockImplementationOnce(async (...a) => {
    await held
    return real(...a)
  })
  void internals.rescan()
  await eventually(() => expect(spy).toHaveBeenCalled())
  return release
}

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-wsmgr-')))
  projectsRoot = path.join(root, 'projects')
  repo = path.join(root, 'repo')
  plain = path.join(root, 'plain')
  fs.mkdirSync(projectsRoot)
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true })
  fs.mkdirSync(plain)
  layout = {
    version: 6,
    workspaces: [{ path: repo }, { path: plain }],
    workbench: { defaultOpen: false },
    members: [],
    panels: {}
  }
  bindings = new Map()
  pushed = []
  saves = 0
  conductorIds = new Set()
  dropped = []
  mgr = managerAndStore({
    projectsRoot,
    remoteProjectsRoot: (host: string) => path.join(root, 'remote', host, 'projects'),
    loadLayout: () => layout,
    saveLayout: (l) => {
      saves++
      layout = l
    },
    projectInfo: projectInfoFor,
    runningBindings: () => bindings,
    killTab: () => {},
    pushRows: (p) => pushed.push(p),
    hiddenRow: (id) => conductorIds.has(id),
    conductorsRoot: path.join(root, 'userData', 'conductors'),
    memberDropped: (id, why) => dropped.push(`${id}: ${why}`)
  })
})

describe('pinned paths before the first rescan', () => {
  it('lists every pin, with missing derived, before rows() has anything', async () => {
    expect(mgr.rows()).toEqual([])
    expect(await mgr.pinnedPathsCheckedOffTheMainThread()).toEqual([
      { path: repo, missing: false },
      { path: plain, missing: false }
    ])
  })

  it('marks a pin whose directory is gone as missing', async () => {
    fs.rmSync(plain, { recursive: true, force: true })
    expect(await mgr.pinnedPathsCheckedOffTheMainThread()).toEqual([
      { path: repo, missing: false },
      { path: plain, missing: true }
    ])
  })
})

afterEach(async () => {
  disposeRows()
  await scansUnderWayEnd()
  await BackgroundFile.whenAllWritten()
  fs.rmSync(root, { recursive: true, force: true })
})

describe('WorkspaceManager: isGit', () => {
  it('flags each pinned workspace by its own .git marker', async () => {
    startRows()
    await mgr.firstScan
    expect(latest(repo).workspace).toEqual({
      path: repo,
      missing: false,
      isGit: true,
      hasHistory: false
    })
    expect(latest(plain).workspace).toEqual({
      path: plain,
      missing: false,
      isGit: false,
      hasHistory: false
    })
  })
})

describe('WorkspaceManager: move (the sidebar drag order)', () => {
  const lastOrder = (): string[] => pushed[pushed.length - 1].map((e) => e.workspace.path)
  const savedOrder = (): string[] => layout.workspaces.map((w) => w.path)

  it('puts a workspace before another or at the end, saved and pushed at once; an unknown path changes nothing', async () => {
    const third = path.join(root, 'third')
    fs.mkdirSync(third)
    layout.workspaces.push({ path: third })
    startRows()
    await mgr.firstScan
    const pushes = pushed.length
    const saved = saves

    mgr.move(third, repo)
    expect(savedOrder()).toEqual([third, repo, plain])
    expect(saves).toBe(saved + 1)
    expect(pushed.length).toBe(pushes + 1)
    expect(lastOrder()).toEqual([third, repo, plain])

    mgr.move(third, null)
    expect(savedOrder()).toEqual([repo, plain, third])
    expect(lastOrder()).toEqual([repo, plain, third])

    mgr.move(path.join(root, 'gone'), repo)
    mgr.move(repo, path.join(root, 'gone'))
    expect(savedOrder()).toEqual([repo, plain, third])
    expect(saves).toBe(saved + 2)
  })

  it('a scan already running when the move lands pushes its rows in the new order', async () => {
    startRows()
    await mgr.firstScan
    const release = await holdNextRescan()

    mgr.move(plain, repo)
    const afterMove = pushed.length
    release()
    await eventually(() => expect(pushed.length).toBeGreaterThan(afterMove))
    for (const push of pushed.slice(afterMove - 1)) {
      expect(push.map((e) => e.workspace.path)).toEqual([plain, repo])
    }
  })
})

describe('WorkspaceManager: a row whose folder moved to a new home', () => {
  const tabsIn = (ws: string, encoded: string, typed: string): SessionWorkbenchState => ({
    open: true,
    tabs: [
      { kind: 'file', title: 'a.md', path: `${ws}/a.md` },
      { kind: 'web', title: 'Page', url: `${encoded}/docs/index.html#top` },
      { kind: 'web', title: 'Typed', url: `${typed}/docs/index.html` },
      { kind: 'web', title: 'Issues', url: 'https://example.test/issues' },
      { kind: 'file', title: 'hosts', path: '/etc/hosts' }
    ]
  })
  const ENCODED = '%E6%88%91%E7%9A%84%20R%26D%2Bapp'
  const TYPED = '%E6%88%91%E7%9A%84%20R&D+app'
  const under = (home: string): [string, string, string] => [
    `${home}/我的 R&D+app`,
    `file://${home}/${ENCODED}`,
    `file://${home}/${TYPED}`
  ]
  const atOld = under('/Users/alice')
  const atNew = under('/Users/bob')
  const [FROM] = atOld
  const [TO] = atNew

  it('keeps its place in the sidebar and its Workbench tabs, each leading to the new path however its address is written, and moving it again changes nothing', () => {
    layout.workspaces = [{ path: FROM }, { path: plain }, { path: TO }]
    layout.workspacePanels = { [FROM]: tabsIn(...atOld), [plain]: tabsIn(...atOld) }

    mgr.moveToItsNewPath({ from: FROM, to: TO })
    mgr.moveToItsNewPath({ from: FROM, to: TO })

    expect(layout.workspaces).toEqual([{ path: TO }, { path: plain }])
    expect(layout.workspacePanels).toEqual({
      [TO]: tabsIn(...atNew),
      [plain]: tabsIn(...atOld)
    })
  })

  it('with Workbench tabs at both paths, keeps those of the new path first and then those of the old one that are not open there yet', () => {
    const [oldFile, ...otherOldTabs] = tabsIn(...atNew).tabs
    const opened: SessionWorkbenchState = {
      open: true,
      tabs: [{ kind: 'web', title: 'New', url: 'https://example.test/new' }, oldFile]
    }
    layout.workspaces = [{ path: FROM }, { path: TO }]
    layout.workspacePanels = { [FROM]: tabsIn(...atOld), [TO]: opened }

    mgr.moveToItsNewPath({ from: FROM, to: TO })

    expect(mgr.workbenchState(workspaceWorkbenchKey(TO))).toEqual({
      open: true,
      tabs: [...opened.tabs, ...otherOldTabs]
    })
  })
})

describe('WorkspaceManager: freshness stamping', () => {
  it('reads the engine at the moment it writes the rows, for every workspace', async () => {
    const base = {
      state: 'ok' as const,
      ahead: 0,
      branch: 'main',
      head: 'a'.repeat(40),
      defRef: 'origin/main',
      onDefault: true,
      dirty: false,
      linked: false,
      hasSubmodules: false,
      fetchedAt: 1,
      lastAttemptAt: 1
    }
    let behind = 0
    own('ghost')
    disposeRows()
    mgr = managerAndStore({
      projectsRoot,
      remoteProjectsRoot: (host: string) => path.join(root, 'remote', host, 'projects'),
      loadLayout: () => layout,
      saveLayout: (l) => {
        layout = l
        behind = 7
      },
      projectInfo: projectInfoFor,
      runningBindings: () => bindings,
      killTab: () => {},
      pushRows: (p) => pushed.push(p),
      freshness: () => ({ ...base, behind })
    })
    startRows()
    await mgr.firstScan
    expect(latest(repo).workspace.freshness?.behind).toBe(7)
    expect(latest(plain).workspace.freshness?.behind).toBe(7)
  })
})

describe('WorkspaceManager: which pushes reach the window', () => {
  const freshness = {
    state: 'ok' as const,
    behind: 0,
    ahead: 0,
    branch: 'main',
    head: 'a'.repeat(40),
    defRef: 'origin/main',
    onDefault: true,
    dirty: false,
    linked: false,
    hasSubmodules: false,
    fetchedAt: 1,
    lastAttemptAt: 1
  }
  let sent: WorkspaceRows[][]
  const order = (): string[] => sent[sent.length - 1].map((e) => e.workspace.path)

  beforeEach(async () => {
    freshness.behind = 0
    sent = []
    const sendToWindow = skipSameSend<WorkspaceRows[]>((rows) => sent.push(structuredClone(rows)))
    writeJsonl(repo, 'first')
    own('first')
    mgr = managerAndStore({
      projectsRoot,
      remoteProjectsRoot: (host: string) => path.join(root, 'remote', host, 'projects'),
      loadLayout: () => layout,
      saveLayout: (l) => {
        layout = l
      },
      projectInfo: projectInfoFor,
      runningBindings: () => bindings,
      killTab: () => {},
      pushRows: (p) => {
        pushed.push(p)
        sendToWindow(p)
      },
      freshness: () => freshness
    })
    startRows()
    await mgr.firstScan
  })

  it('sends the first list, and nothing for a rescan or a restamp that finds it as it was', async () => {
    expect(sent).toHaveLength(1)
    expect(sent[0].map((e) => e.rows.map((r) => r.id))).toEqual([['first'], []])

    const pushes = pushed.length
    mgr.refresh()
    await eventually(() => expect(pushed.length).toBeGreaterThan(pushes))
    mgr.restampLive()
    expect(sent).toHaveLength(1)
  })

  it('sends a changed detail, a new session, and a workspace moved, moved back, added or removed', async () => {
    freshness.behind = 3
    mgr.restampLive()
    expect(sent).toHaveLength(2)
    expect(sent[1][0].workspace.freshness?.behind).toBe(3)

    writeJsonl(repo, 'second')
    claude.onSessionBound('second')
    await eventually(() =>
      expect(sent[sent.length - 1][0].rows.map((r) => r.id).sort()).toEqual(['first', 'second'])
    )

    mgr.move(plain, repo)
    expect(order()).toEqual([plain, repo])
    mgr.move(repo, plain)
    expect(order()).toEqual([repo, plain])

    const third = path.join(root, 'third')
    fs.mkdirSync(third)
    mgr.add(third)
    await eventually(() => expect(order()).toEqual([repo, plain, third]))
    mgr.removeConfirmed(third)
    await eventually(() => expect(order()).toEqual([repo, plain]))
  })
})

describe('WorkspaceManager: owned-only sidebar (decided 2026-08-09)', () => {
  it('an external jsonl stays invisible until its session is bound once', async () => {
    writeJsonl(repo, 'ext-1')
    startRows()
    await mgr.firstScan
    expect(latest(repo).rows).toEqual([])
    expect(layout.panels['ext-1']).toBeUndefined()

    claude.onSessionBound('ext-1')
    await eventually(() => expect(latest(repo).rows.map((r) => r.id)).toEqual(['ext-1']))
    expect(layout.members).toEqual(['ext-1'])
    expect(layout.panels['ext-1']).toEqual(SEEDED)
  })

  it('finds a session whose transcript folder appears after start on a machine that had no projects folder yet', async () => {
    fs.rmSync(projectsRoot, { recursive: true })
    own('first-1')
    bindings.set('first-1', 'tab-1')
    startRows()
    await mgr.firstScan
    expect(latest(repo).rows).toEqual([])

    writeJsonl(repo, 'first-1')
    await eventually(() => expect(latest(repo).rows.map((r) => r.id)).toEqual(['first-1']))
  })

  // PLATFORM§40
  it('finds a transcript folder that appears while the projects folder watcher reports nothing', async () => {
    const realWatch = fs.watch
    vi.spyOn(fs, 'watch').mockImplementation(((dir: fs.PathLike, ...rest: never[]) =>
      dir === projectsRoot
        ? Object.assign(new EventEmitter(), { close: () => {} })
        : realWatch(dir, ...rest)) as typeof fs.watch)
    try {
      own('missed-1')
      bindings.set('missed-1', 'tab-1')
      startRows()
      await mgr.firstScan
      await new Promise((r) => setTimeout(r, 200))
      expect(latest(repo).rows).toEqual([])

      writeJsonl(repo, 'missed-1')
      await eventually(() => expect(latest(repo).rows.map((r) => r.id)).toEqual(['missed-1']))
    } finally {
      vi.restoreAllMocks()
    }
  })
})

describe('WorkspaceManager: a rescan never blocks the main process on the transcript storage', () => {
  it('reads every bucket, head, tail, sidecar and folder it needs without one blocking file call under the projects root', async () => {
    writeJsonl(repo, 's1')
    fs.writeFileSync(path.join(projectsRoot, encodeCwd(repo), 's1.title'), 'Named\n')
    writeJsonl(plain, 's2')
    own('s1', 's2')
    const blocking = [
      'statSync',
      'lstatSync',
      'readdirSync',
      'openSync',
      'readSync',
      'readFileSync',
      'existsSync'
    ] as const
    const spies = blocking.map((name) => vi.spyOn(fs, name))
    startRows()
    await eventually(() => expect(latest(repo).rows.map((r) => r.title)).toEqual(['Named']))
    expect(latest(plain).rows.map((r) => r.id)).toEqual(['s2'])
    const underProjects = spies.flatMap((s) =>
      s.mock.calls.map((c) => String(c[0])).filter((p) => p.startsWith(projectsRoot))
    )
    for (const s of spies) s.mockRestore()
    expect(underProjects).toEqual([])
  })
})

describe('WorkspaceManager: cold-row title parity with the live tracker', () => {
  it('prefers the `<id>.title` sidecar over the jsonl-head title', async () => {
    writeJsonl(repo, 's1')
    fs.writeFileSync(path.join(projectsRoot, encodeCwd(repo), 's1.title'), 'Fresh AI name\n')
    own('s1')
    startRows()
    await eventually(() => expect(latest(repo).rows.map((r) => r.title)).toEqual(['Fresh AI name']))
  })

  it('names a closed session by its latest session name, so a /rename past the head scan still shows after a restart', async () => {
    writeJsonl(repo, 's1')
    const file = path.join(projectsRoot, encodeCwd(repo), 's1.jsonl')
    const PAST_THE_HEAD_SCAN = 'x'.repeat(300 * 1024)
    fs.appendFileSync(
      file,
      [
        { type: 'custom-title', customTitle: 'helper-1a2b3c' },
        { type: 'user', cwd: repo, message: { content: PAST_THE_HEAD_SCAN } },
        { type: 'custom-title', customTitle: '改名后的标题' }
      ]
        .map((r) => JSON.stringify(r))
        .join('\n') + '\n'
    )
    own('s1')
    startRows()
    await eventually(() => expect(latest(repo).rows.map((r) => r.title)).toEqual(['改名后的标题']))
  })

  const ITS_FIRST_MESSAGE = 'could you have a look at this'
  // CC§2
  function writeATitlePastTheHeadScan(id: string, aiTitle: string): void {
    const REQUEST_SHAPE_PAST_THE_HEAD_SCAN = 'x'.repeat(260 * 1024)
    const dir = path.join(projectsRoot, encodeCwd(repo))
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, id + '.jsonl'),
      [
        {
          type: 'user',
          cwd: repo,
          timestamp: '2026-12-28T11:00:00.000Z',
          message: { role: 'user', content: ITS_FIRST_MESSAGE },
          sessionId: id
        },
        { type: 'api-request-shape', shape: REQUEST_SHAPE_PAST_THE_HEAD_SCAN, sessionId: id },
        { type: 'ai-title', aiTitle, sessionId: id }
      ]
        .map((r) => JSON.stringify(r))
        .join('\n') + '\n'
    )
  }

  it('names a closed session by its title, not its first message, in the sidebar, in search and in the restore list, though Claude Code first wrote that title past the head scan', async () => {
    writeATitlePastTheHeadScan('kept', 'Fix the login form')
    writeATitlePastTheHeadScan('closed', 'Fix the login form')
    own('kept')
    startRows()
    await mgr.firstScan
    const itsTitle = ['Fix the login form']
    expect(latest(repo).rows.map((r) => r.title)).toEqual(itsTitle)
    expect(claude.historyRows(repo).map((r) => r.title)).toEqual(itsTitle)
    expect(claude.searchableRows().map((c) => c.row.title)).toEqual([...itsTitle, ...itsTitle])
  })

  it('finds that title at the next scan of the unchanged transcript when its end could not be opened once', async () => {
    writeATitlePastTheHeadScan('kept', 'Fix the login form')
    own('kept')
    const realOpen = fs.promises.open.bind(fs.promises)
    let openings = 0
    const spy = vi.spyOn(fs.promises, 'open').mockImplementation(async (file, ...how) => {
      const isItsEnd = String(file).endsWith('kept.jsonl') && ++openings === 2
      if (isItsEnd) throw Object.assign(new Error('too many open files'), { code: 'EMFILE' })
      return realOpen(file, ...how)
    })
    try {
      startRows()
      await mgr.firstScan
      expect(latest(repo).rows.map((r) => r.title)).toEqual([ITS_FIRST_MESSAGE])
      mgr.refresh()
      await eventually(() =>
        expect(latest(repo).rows.map((r) => r.title)).toEqual(['Fix the login form'])
      )
    } finally {
      spy.mockRestore()
    }
  })
})

describe('WorkspaceManager: what a rescan asks git', () => {
  it("lists a repository's worktrees again only after one is added or removed, and never for a folder outside any repository", async () => {
    const rescanned = async (): Promise<void> => {
      const before = pushed.length
      mgr.refresh()
      await eventually(() => expect(pushed.length).toBeGreaterThan(before))
    }
    await withFailingGitOnPath(async (gitCalls) => {
      const listed = (): string[] => gitCalls().filter((l) => l.includes('worktree list'))
      startRows()
      await mgr.firstScan
      await rescanned()
      expect(listed()).toEqual([`-C ${repo} worktree list --porcelain`])

      fs.mkdirSync(path.join(repo, '.git', 'worktrees', 'feature'), { recursive: true })
      await rescanned()
      expect(listed()).toHaveLength(2)
    })
  })
})

describe('WorkspaceManager: which transcript writes rescan the list', () => {
  const PAST_RESCAN_DEBOUNCE_AND_FS_EVENT_LATENCY_MS = 1000
  const settle = (): Promise<void> =>
    new Promise((r) => setTimeout(r, PAST_RESCAN_DEBOUNCE_AND_FS_EVENT_LATENCY_MS))

  it("a line appended to a running local session's transcript rescans nothing; one appended to a stopped session's still does", async () => {
    writeJsonl(repo, 'live')
    writeJsonl(repo, 'cold')
    own('live', 'cold')
    bindings.set('live', 'tab-live')
    startRows()
    await eventually(() =>
      expect(
        latest(repo)
          .rows.map((r) => r.id)
          .sort()
      ).toEqual(['cold', 'live'])
    )
    const append = (id: string): void =>
      fs.appendFileSync(
        path.join(projectsRoot, encodeCwd(repo), id + '.jsonl'),
        JSON.stringify({ type: 'assistant' }) + '\n'
      )

    await settle()

    const before = pushed.length
    append('live')
    await settle()
    expect(pushed.length).toBe(before)

    append('cold')
    await eventually(() => expect(pushed.length).toBeGreaterThan(before))
  })

  it("a line appended to a stopped session's transcript re-reads that file alone and lists no other project folder, and deleting the transcript still drops the session", async () => {
    writeJsonl(repo, 'cold')
    own('cold')
    const elsewhere = path.join(root, 'elsewhere')
    writeJsonl(elsewhere, 'other')
    startRows()
    await eventually(() => expect(latest(repo).rows.map((r) => r.id)).toEqual(['cold']))
    const coldFile = path.join(projectsRoot, encodeCwd(repo), 'cold.jsonl')
    fs.utimesSync(coldFile, 1_000_000, 1_000_000)
    await eventually(() => expect(latest(repo).rows[0].mtime).toBe(1_000_000_000))
    const mtimeBefore = latest(repo).rows[0].mtime
    const listed = vi.spyOn(fs.promises, 'readdir')
    const statted = vi.spyOn(fs.promises, 'stat')

    fs.appendFileSync(coldFile, JSON.stringify({ type: 'assistant' }) + '\n')
    await eventually(() => expect(latest(repo).rows[0].mtime).toBeGreaterThan(mtimeBefore))
    expect(listed.mock.calls.map((c) => String(c[0]))).not.toContain(
      path.join(projectsRoot, encodeCwd(elsewhere))
    )
    expect(statted.mock.calls.map((c) => String(c[0])).filter((p) => p.endsWith('.jsonl'))).toEqual(
      [coldFile]
    )

    fs.rmSync(coldFile)
    await eventually(() => expect(dropped).toEqual(['cold: no transcript found and not running']))
  })

  it("removing a stopped session's title sidecar brings back the transcript's own title", async () => {
    writeJsonl(repo, 'cold')
    own('cold')
    const bucket = path.join(projectsRoot, encodeCwd(repo))
    const sidecar = path.join(bucket, 'cold.title')
    fs.writeFileSync(sidecar, 'Sidecar name\n')
    startRows()
    await eventually(() => expect(latest(repo).rows.map((r) => r.title)).toEqual(['Sidecar name']))
    await settle()

    fs.rmSync(sidecar)
    await eventually(() => expect(latest(repo).rows.map((r) => r.title)).toEqual(['a session']))
  })

  it("a mirror pull that grows a running remote session's transcript rescans nothing; one that grows a stopped session's, or brings the running one in under its worktree's folder, still does", async () => {
    const worktree = `${RPATH}/.claude/worktrees/feature`
    writeMirrorJsonl('live')
    writeMirrorJsonl('cold')
    writeMirrorJsonl('other', worktree)
    own('live', 'cold', 'other')
    bindings.set('live', 'tab-live')
    layout.workspaces = [{ path: RKEY }]
    mgr = remoteMgr()
    startRows()
    await eventually(() =>
      expect(
        latest(RKEY)
          .rows.map((r) => r.id)
          .sort()
      ).toEqual(['cold', 'live', 'other'])
    )
    const append = (id: string): void =>
      fs.appendFileSync(mirrorJsonlPath(id), JSON.stringify({ type: 'assistant' }) + '\n')

    await settle()

    const before = pushed.length
    append('live')
    await settle()
    expect(pushed.length).toBe(before)

    append('cold')
    await eventually(() => expect(pushed.length).toBeGreaterThan(before))

    await settle()
    const beforeMove = pushed.length
    fs.renameSync(mirrorJsonlPath('live'), mirrorJsonlPath('live', worktree))
    await eventually(() => expect(pushed.length).toBeGreaterThan(beforeMove))
  })

  it("a claimed folder is listed with its claim though it is not pinned, and a rescan shows its rows' changes", async () => {
    const claimed = path.join(root, 'claimed')
    fs.mkdirSync(claimed)
    const helper = {
      id: 'codex:local:helper',
      title: 'Helper',
      cwd: claimed,
      worktree: 'main',
      running: true,
      invalidCwd: false,
      mtime: 1
    }
    disposeRows()
    mgr = managerAndStore({
      projectsRoot,
      remoteProjectsRoot: () => projectsRoot,
      loadLayout: () => layout,
      saveLayout: (l) => {
        layout = l
      },
      projectInfo: projectInfoFor,
      runningBindings: () => bindings,
      killTab: () => {},
      pushRows: (p) => pushed.push(p),
      claimedFolder: { path: claimed, by: 'butler', shownAs: 'Butler' },
      additionalRows: (ws) => (ws === claimed ? [{ ...helper, backendId: 'codex' as const }] : []),
      additionalMembers: () => new Set([helper.id])
    })
    startRows()
    await mgr.firstScan
    expect(latest(claimed).workspace.claim).toEqual({ by: 'butler', shownAs: 'Butler' })
    expect(latest(claimed).rows.map((r) => r.title)).toEqual(['Helper'])

    helper.title = 'Helper, renamed'
    mgr.refresh()
    await eventually(() =>
      expect(latest(claimed).rows.map((r) => r.title)).toEqual(['Helper, renamed'])
    )
  })

  it('a rescan asked only because a known transcript grew drops no member and saves nothing; the next full one does both', async () => {
    writeJsonl(repo, 'cold')
    own('cold')
    startRows()
    await eventually(() => expect(latest(repo).rows.map((r) => r.id)).toEqual(['cold']))
    const coldFile = path.join(projectsRoot, encodeCwd(repo), 'cold.jsonl')
    fs.utimesSync(coldFile, 1_000_000, 1_000_000)
    await eventually(() => expect(latest(repo).rows[0].mtime).toBe(1_000_000_000))
    own('never-written')
    const savesBefore = saves
    const mtimeBefore = latest(repo).rows[0].mtime

    fs.appendFileSync(coldFile, JSON.stringify({ type: 'assistant' }) + '\n')
    await eventually(() => expect(latest(repo).rows[0].mtime).toBeGreaterThan(mtimeBefore))
    expect(dropped).toEqual([])
    expect(saves).toBe(savesBefore)
    expect(layout.members).toContain('never-written')

    mgr.refresh()
    await eventually(() =>
      expect(dropped).toEqual(['never-written: no transcript found and not running'])
    )
    expect(layout.members).toEqual(['cold'])
    expect(saves).toBe(savesBefore + 1)
  })
})

describe('WorkspaceManager: orphan worktree bucket (D2)', () => {
  // CC§4
  it('shows an owned session whose worktree was removed as a greyed row under its old name', async () => {
    const { repoDir, wtDir } = gitRepoWithWorktree('bugfix')
    writeJsonl(wtDir, 'wt-1')
    execFileSync('git', ['-C', repoDir, 'worktree', 'remove', wtDir], { stdio: 'ignore' })
    disposeRows()
    layout = {
      ...layout,
      workspaces: [{ path: repoDir }],
      members: ['wt-1'],
      panels: { 'wt-1': SEEDED }
    }
    mgr = managerAndStore({
      projectsRoot,
      remoteProjectsRoot: (host: string) => path.join(root, 'remote', host, 'projects'),
      loadLayout: () => layout,
      saveLayout: (l) => {
        layout = l
      },
      projectInfo: projectInfoFor,
      runningBindings: () => bindings,
      killTab: () => {},
      pushRows: (p) => pushed.push(p)
    })
    startRows()
    await eventually(() =>
      expect(latest(repoDir).rows).toMatchObject([
        { id: 'wt-1', worktree: 'bugfix', cwd: wtDir, running: false, invalidCwd: true }
      ])
    )
  })
})

describe('WorkspaceManager: transcript bucket origin (§1✎)', () => {
  const startRowsOf = (repoDir: string): void => {
    disposeRows()
    layout = { ...layout, workspaces: [{ path: repoDir }] }
    mgr = managerAndStore({
      projectsRoot,
      remoteProjectsRoot: (host: string) => path.join(root, 'remote', host, 'projects'),
      loadLayout: () => layout,
      saveLayout: (l) => {
        layout = l
      },
      projectInfo: projectInfoFor,
      runningBindings: () => bindings,
      killTab: () => {},
      pushRows: (p) => pushed.push(p)
    })
    startRows()
  }

  it('reports the bucket dir each session was aggregated from', async () => {
    const { repoDir, wtDir } = gitRepoWithWorktree('slugaxis')
    writeJsonl(repoDir, 'root-1')
    writeJsonl(wtDir, 'wt-1')
    startRowsOf(repoDir)
    await eventually(() => expect(claude.findRow('wt-1')).toBeDefined())
    expect(claude.bucketDirOf('root-1')).toBe(repoDir)
    expect(claude.bucketDirOf('wt-1')).toBe(wtDir)
    expect(claude.bucketDirOf('never-seen')).toBeUndefined()
  })

  // CC§2
  it('a session id with a transcript in two buckets is listed from the copy written last, not the larger one, whichever bucket holds it', async () => {
    const { repoDir, wtDir } = gitRepoWithWorktree('twins')
    const copyIn = (dir: string, id: string): string =>
      path.join(projectsRoot, encodeCwd(dir), id + '.jsonl')
    const nowSec = Math.floor(Date.now() / 1000)
    const twins: [string, { older: string; newer: string }][] = [
      ['twin-a', { older: repoDir, newer: wtDir }],
      ['twin-b', { older: wtDir, newer: repoDir }]
    ]
    for (const [id, { older, newer }] of twins) {
      writeJsonl(older, id)
      writeJsonl(newer, id)
      fs.appendFileSync(
        copyIn(older, id),
        JSON.stringify({ type: 'summary', summary: 'x'.repeat(20_000) }) + '\n'
      )
      setMtime(older, id, nowSec - 60)
      setMtime(newer, id, nowSec - 10)
      expect(fs.statSync(copyIn(older, id)).size).toBeGreaterThan(
        fs.statSync(copyIn(newer, id)).size
      )
    }
    startRowsOf(repoDir)

    await eventually(() => expect(claude.transcriptFileOf('twin-b')).toBeDefined())
    expect(claude.transcriptFileOf('twin-a')).toBe(copyIn(wtDir, 'twin-a'))
    expect(claude.transcriptFileOf('twin-b')).toBe(copyIn(repoDir, 'twin-b'))
  })

  // CC§2
  it('a closed session that left a stub with no conversation in another folder of its workspace is offered to restore and to search, whichever of the two was written last', async () => {
    const { repoDir, wtDir } = gitRepoWithWorktree('stubs')
    const nowSec = Math.floor(Date.now() / 1000)
    const stubWrittenLast = { 'stub-older': false, 'stub-newer': true }
    for (const [id, last] of Object.entries(stubWrittenLast)) {
      writeJsonl(wtDir, id)
      writeJsonl(repoDir, id)
      fs.writeFileSync(
        path.join(projectsRoot, encodeCwd(repoDir), id + '.jsonl'),
        [
          { type: 'ai-title', aiTitle: 'a session', sessionId: id },
          { type: 'worktree-state', worktreeSession: null, sessionId: id }
        ]
          .map((r) => JSON.stringify(r) + '\n')
          .join('')
      )
      setMtime(wtDir, id, nowSec - 30)
      setMtime(repoDir, id, last ? nowSec - 10 : nowSec - 60)
    }
    startRowsOf(repoDir)
    await mgr.firstScan
    const both = Object.keys(stubWrittenLast).sort()
    expect(searchable()).toEqual(both)
    expect(
      claude
        .historyRows(repoDir)
        .map((r) => r.id)
        .sort()
    ).toEqual(both)
  })
})

describe('WorkspaceManager: archive (decided 2026-08-09 — Close session retired)', () => {
  it('archiving a cold session deregisters it; the jsonl is untouched', async () => {
    writeJsonl(repo, 'done-1')
    own('done-1')
    startRows()
    await eventually(() => expect(latest(repo).rows.map((r) => r.id)).toEqual(['done-1']))

    expect(claude.archiveSession('done-1')).toBe(true)
    await eventually(() => expect(latest(repo).rows).toEqual([]))
    expect(layout.panels['done-1']).toBeUndefined()
    expect(fs.existsSync(path.join(projectsRoot, encodeCwd(repo), 'done-1.jsonl'))).toBe(true)
  })

  it('refuses to archive a live (bound) session', async () => {
    writeJsonl(repo, 'live-1')
    own('live-1')
    bindings.set('live-1', 'tab-9')
    startRows()
    await eventually(() => expect(latest(repo).rows.map((r) => r.id)).toEqual(['live-1']))

    expect(claude.archiveSession('live-1')).toBe(false)
    expect(layout.panels['live-1']).toBeDefined()
  })
})

describe('WorkspaceManager: a session being closed for good', () => {
  it('is out of the list the moment closing starts, with no rescan, stays out through rescans, and is back only once every close of it ended without archiving it', async () => {
    writeJsonl(repo, 'going')
    own('going')
    bindings.set('going', 'tab-1')
    startRows()
    await eventually(() => expect(latest(repo).rows.map((r) => r.id)).toEqual(['going']))

    mgr.hideWhileClosing('going')
    mgr.hideWhileClosing('going')
    expect(latest(repo).rows).toEqual([])
    bindings.delete('going')
    mgr.sessionsChanged()
    await mgr.whenScanned()
    expect(latest(repo).rows).toEqual([])

    mgr.closingEnded('going')
    await mgr.whenScanned()
    expect(latest(repo).rows).toEqual([])
    mgr.closingEnded('going')
    await eventually(() => expect(latest(repo).rows.map((r) => r.id)).toEqual(['going']))
  })
})

describe('WorkspaceManager: a session leaving its worktree', () => {
  async function leftItsWorktree(removed: boolean): Promise<void> {
    writeJsonl(repo, 'wt-1')
    own('wt-1')
    bindings.set('wt-1', 'tab-1')
    startRows()
    await eventually(() => expect(latest(repo).rows.map((r) => r.id)).toEqual(['wt-1']))
    claude.leavingWorktree('wt-1', 'tab-1')
    await eventually(() => expect(latest(repo).rows).toEqual([]))
    claude.leftWorktree('wt-1', removed)
    await mgr.whenScanned()
  }

  async function itsTabIsGone(): Promise<void> {
    bindings.delete('wt-1')
    mgr.sessionsChanged()
    await mgr.whenScanned()
  }

  it('stays out after its tab ends with the worktree removed, while it still reads running and while it is still a member, until its SessionEnd drops it; a later resume lists it again', async () => {
    await leftItsWorktree(true)
    expect(latest(repo).rows).toEqual([])
    await itsTabIsGone()
    expect(latest(repo).rows).toEqual([])

    claude.dropOwnership('wt-1', 'claude ended (prompt_input_exit)')
    await mgr.whenScanned()
    claude.adopt(['wt-1'])
    await eventually(() => expect(latest(repo).rows.map((r) => r.id)).toEqual(['wt-1']))
  })

  it('comes back as soon as another tab binds it', async () => {
    await leftItsWorktree(true)
    await itsTabIsGone()
    bindings.set('wt-1', 'tab-2')
    mgr.sessionsChanged()
    await eventually(() => expect(latest(repo).rows.map((r) => r.id)).toEqual(['wt-1']))
  })

  it('comes back as a cold member when its SessionEnd never drops it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    try {
      await leftItsWorktree(true)
      await itsTabIsGone()
      expect(latest(repo).rows).toEqual([])
      vi.advanceTimersByTime(10_000)
      await eventually(() =>
        expect(latest(repo).rows).toMatchObject([{ id: 'wt-1', running: false }])
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('comes back as soon as its tab ends when the worktree was not removed', async () => {
    await leftItsWorktree(false)
    bindings.delete('wt-1')
    mgr.sessionsChanged()
    await eventually(() =>
      expect(latest(repo).rows).toMatchObject([{ id: 'wt-1', running: false }])
    )
    expect(dropped).toEqual([])
  })
})

describe('WorkspaceManager: pending launches', () => {
  it('holds a pending row until the session materializes, then swaps it in place', async () => {
    writeJsonl(repo, 'old-one')
    own('old-one')
    startRows()
    await eventually(() => expect(latest(repo).rows).toHaveLength(1))

    claude.launchStarted('tab-1', repo)
    await eventually(() => {
      const rows = latest(repo).rows
      expect(rows).toHaveLength(2)
      expect(rows[0]).toMatchObject({
        id: 'tab-1',
        title: PENDING_SESSION_TITLE,
        worktree: 'main',
        pending: true,
        running: false
      })
    })
    expect(latest(plain).rows).toEqual([])

    writeJsonl(repo, 'new-one', '2026-08-08T12:00:00.000Z')
    bindings.set('new-one', 'tab-1')
    claude.onSessionBound('new-one')
    mgr.sessionsChanged()
    await eventually(() => {
      const rows = latest(repo).rows
      expect(rows.map((r) => r.id)).toEqual(['new-one', 'old-one'])
      expect(rows.some((r) => r.pending)).toBe(false)
    })

    bindings.delete('new-one')
    mgr.sessionsChanged()
    await eventually(() => expect(latest(repo).rows.map((r) => r.running)).toEqual([false, false]))
    expect(latest(repo).rows.some((r) => r.pending)).toBe(false)
  })

  it('never sends a list with both the Starting… row and the session’s own row when the tab binds while that list is being read, and counts that tab as running in it', async () => {
    startRows()
    claude.launchStarted('tab-1', repo)
    await eventually(() => expect(latest(repo).rows.map((r) => r.id)).toEqual(['tab-1']))

    own('new-one')
    const release = await holdNextRescan()
    writeJsonl(repo, 'new-one', '2026-08-08T12:00:00.000Z')
    bindings.set('new-one', 'tab-1')
    release()

    await eventually(() => expect(latest(repo).rows.map((r) => r.id)).toEqual(['new-one']))
    const doubled = pushed.some((p) =>
      p.some((w) => ['tab-1', 'new-one'].every((id) => w.rows.some((r) => r.id === id)))
    )
    expect(doubled).toBe(false)
    expect(mgr.remove(repo)).toEqual({ running: 1, jobs: 0, removed: false })
  })

  it('knows the workspace of a launched session from the moment it binds, before it writes any transcript, so a dialog in its first turn reaches a conductor', async () => {
    startRows()
    claude.launchStarted('tab-1', repo)
    bindings.set('first-turn', 'tab-1')
    claude.onSessionStart('tab-1', repo)
    claude.onSessionBound('first-turn')
    await eventually(() => expect(latest(repo).rows.map((r) => r.id)).toEqual(['first-turn']))

    expect(fs.existsSync(path.join(projectsRoot, encodeCwd(repo)))).toBe(false)
    expect(mgr.workspaceOf('first-turn')).toBe(repo)
  })

  it('knows the workspace of a launching tab by its tab id from the list that shows its Starting… row, and still after it binds, until a list places the session itself', async () => {
    startRows()
    claude.launchStarted('tab-1', repo)
    await eventually(() => expect(latest(repo).rows.map((r) => r.id)).toEqual(['tab-1']))
    expect(mgr.workspaceOf('tab-1')).toBe(repo)

    const release = await holdNextRescan()
    bindings.set('first-turn', 'tab-1')
    claude.onSessionBound('first-turn')
    expect(mgr.workspaceOf('tab-1')).toBe(repo)
    release()

    await eventually(() => expect(mgr.workspaceOf('first-turn')).toBe(repo))
  })

  it('drops the pending row when the launching pty dies (Cancel / early exit)', async () => {
    startRows()
    claude.launchStarted('tab-1', repo)
    await eventually(() => expect(latest(repo).rows).toHaveLength(1))

    claude.launchEnded('tab-1')
    await eventually(() => expect(latest(repo).rows).toEqual([]))
  })

  it('told that a tab ended which is not one of its starting tabs, as another agent’s tab or a plain terminal is, asks for no new list and keeps the Starting… row of the tab that is', async () => {
    startRows()
    claude.launchStarted('tab-1', repo)
    await eventually(() => expect(latest(repo).rows.map((r) => r.id)).toEqual(['tab-1']))
    const askedForANewList = vi.spyOn(mgr, 'refresh')

    claude.launchEnded('a-tab-of-another-agent')
    expect(askedForANewList).not.toHaveBeenCalled()

    claude.launchEnded('tab-1')
    expect(askedForANewList).toHaveBeenCalledTimes(1)
    await eventually(() => expect(latest(repo).rows).toEqual([]))
  })

  // CC§2
  it('relabels a pending launch from the cwd its SessionStart hook reported, before any jsonl exists', async () => {
    const { repoDir, wtDir } = gitRepoWithWorktree('bugfix')
    disposeRows()
    layout = { ...layout, workspaces: [{ path: repoDir }] }
    mgr = managerAndStore({
      projectsRoot,
      remoteProjectsRoot: (host: string) => path.join(root, 'remote', host, 'projects'),
      loadLayout: () => layout,
      saveLayout: (l) => {
        layout = l
      },
      projectInfo: projectInfoFor,
      runningBindings: () => bindings,
      killTab: () => {},
      pushRows: (p) => pushed.push(p)
    })
    startRows()
    claude.launchStarted('tab-1', repoDir)
    await eventually(() => expect(latest(repoDir).rows).toHaveLength(1))
    expect(latest(repoDir).rows[0].worktree).toBe('main')

    bindings.set('s1', 'tab-1')
    claude.onSessionStart('tab-1', wtDir)
    mgr.sessionsChanged()
    await eventually(() =>
      expect(latest(repoDir).rows[0]).toMatchObject({
        id: 's1',
        worktree: 'bugfix',
        cwd: wtDir,
        running: true
      })
    )
    expect(fs.existsSync(path.join(projectsRoot, encodeCwd(wtDir)))).toBe(false)
  })

  it('counts for removal, once each, a starting tab, a session that bound after the last scan, whose row still reads cold, and a live tab here that no row shows', async () => {
    writeJsonl(repo, 's1')
    own('s1')
    const killed: string[] = []
    disposeRows()
    mgr = managerAndStore({
      projectsRoot,
      remoteProjectsRoot: (host: string) => path.join(root, 'remote', host, 'projects'),
      loadLayout: () => layout,
      saveLayout: (l) => {
        layout = l
      },
      projectInfo: projectInfoFor,
      runningBindings: () => bindings,
      tabsIn: (p) => (p === repo ? ['tab-1', 'tab-2', 'tab-3'] : ['tab-of-the-other-workspace']),
      killTab: (t) => killed.push(t),
      pushRows: (p) => pushed.push(p)
    })
    startRows()
    claude.launchStarted('tab-1', repo)
    await eventually(() => expect(latest(repo).rows).toHaveLength(2))
    bindings.set('s1', 'tab-2')
    expect(latest(repo).rows.find((r) => r.id === 's1')?.running).toBe(false)

    expect(mgr.remove(repo)).toEqual({ running: 3, jobs: 0, removed: false })
    mgr.removeConfirmed(repo)
    expect(killed.sort()).toEqual(['tab-1', 'tab-2', 'tab-3'])
    expect(layout.workspaces.map((w) => w.path)).toEqual([plain])
  })

  it('refuses to remove a quiet workspace that still owns scheduled jobs', async () => {
    disposeRows()
    mgr = managerAndStore({
      projectsRoot,
      remoteProjectsRoot: (host: string) => path.join(root, 'remote', host, 'projects'),
      loadLayout: () => layout,
      saveLayout: (l) => {
        layout = l
      },
      projectInfo: projectInfoFor,
      runningBindings: () => bindings,
      killTab: () => {},
      pushRows: (p) => pushed.push(p),
      jobCountFor: (p) => (p === repo ? 2 : 0)
    })
    startRows()

    expect(mgr.remove(repo)).toEqual({ running: 0, jobs: 2, removed: false })
    expect(layout.workspaces.map((w) => w.path)).toContain(repo)
    expect(mgr.remove(plain)).toEqual({ running: 0, jobs: 0, removed: true })
    expect(layout.workspaces.map((w) => w.path)).toEqual([repo])
  })
})

describe('WorkspaceManager: per-session Workbench state (T-AGG-09②, T-AUX-02/06)', () => {
  function restart(): WorkspaceManager {
    disposeRows()
    mgr = managerAndStore({
      projectsRoot,
      remoteProjectsRoot: (host: string) => path.join(root, 'remote', host, 'projects'),
      loadLayout: () => layout,
      saveLayout: (l) => {
        layout = l
      },
      projectInfo: projectInfoFor,
      runningBindings: () => bindings,
      killTab: () => {},
      pushRows: (p) => pushed.push(p)
    })
    return mgr
  }

  // CC§2
  function bindAsRunning(sessionId: string): void {
    bindings.set(sessionId, 'tab-1')
    claude.onSessionBound(sessionId)
  }

  it('falls back to the global default for a session it has never seen', () => {
    expect(mgr.workbenchState('unknown')).toEqual(SEEDED)
    expect(mgr.defaultOpen()).toBe(false)
  })

  it('persists the panel state and reads it back after a restart (A8)', async () => {
    const state: SessionWorkbenchState = {
      open: false,
      tabs: [{ kind: 'web', title: 'app', url: 'http://localhost:5173/' }]
    }
    bindAsRunning('s1')
    mgr.setWorkbenchState('s1', state)
    expect(mgr.workbenchState('s1')).toEqual(state)

    await eventually(() => expect(layout.panels.s1).toEqual(state))
    expect(restart().workbenchState('s1')).toEqual(state)
  })

  it('replaces the whole entry, so closing the last tab really empties disk', () => {
    bindAsRunning('s1')
    mgr.setWorkbenchState('s1', {
      open: true,
      tabs: [{ kind: 'file', title: 'a.ts', path: '/repo/a.ts' }]
    })
    mgr.setWorkbenchState('s1', { open: true, tabs: [] })
    disposeRows()
    expect(layout.panels.s1).toEqual({ open: true, tabs: [] })
  })

  it('flushes a pending panel write on dispose (quit must not lose the last toggle)', () => {
    bindAsRunning('s1')
    mgr.setWorkbenchState('s1', { open: false, tabs: [] })
    disposeRows()
    expect(layout.panels.s1).toEqual({ open: false, tabs: [] })
  })

  it('keeps a Codex session’s panel state through rescans while Codex counts it, and drops it once Codex lets it go', async () => {
    const key = 'codex:local:thread-1'
    const members = new Set([key])
    disposeRows()
    mgr = managerAndStore({
      projectsRoot,
      remoteProjectsRoot: (host: string) => path.join(root, 'remote', host, 'projects'),
      loadLayout: () => layout,
      saveLayout: (l) => {
        layout = l
      },
      projectInfo: projectInfoFor,
      runningBindings: () => bindings,
      killTab: () => {},
      pushRows: (p) => pushed.push(p),
      additionalMembers: () => members
    })
    startRows()
    await mgr.firstScan
    const state: SessionWorkbenchState = {
      open: true,
      tabs: [{ kind: 'web', title: 'app', url: 'http://localhost:5173/' }]
    }
    mgr.setWorkbenchState(key, state)

    const before = pushed.length
    mgr.onRemoteChanged()
    await eventually(() => expect(pushed.length).toBeGreaterThan(before))
    expect(mgr.workbenchState(key)).toEqual(state)

    members.delete(key)
    const later = pushed.length
    mgr.onRemoteChanged()
    await eventually(() => expect(pushed.length).toBeGreaterThan(later))
    expect(mgr.workbenchState(key)).toEqual(SEEDED)
  })

  it('drops a write for a session that has left the working set (the row stays gone)', () => {
    bindAsRunning('s1')
    mgr.setWorkbenchState('s1', {
      open: false,
      tabs: [{ kind: 'web', title: 'app', url: 'http://localhost:5173/' }]
    })
    claude.dropOwnership('s1', 'test')
    expect(mgr.isMember('s1')).toBe(false)

    mgr.setWorkbenchState('s1', { open: true, tabs: [{ kind: 'web', title: 'late', url: 'u' }] })

    expect(mgr.isMember('s1')).toBe(false)
    disposeRows()
    expect(layout.panels.s1).toBeUndefined()
  })

  it('a workspace’s own Workbench starts shut even when new sessions open theirs, so the welcome page looks as it did', () => {
    layout = { ...layout, workbench: { defaultOpen: true } }
    expect(restart().workbenchState(workspaceWorkbenchKey(plain))).toEqual({
      open: false,
      tabs: []
    })
  })

  it('keeps a pinned workspace’s own Workbench across a restart, forgets it when the workspace is removed, and ignores one never pinned', () => {
    const state: SessionWorkbenchState = {
      open: true,
      tabs: [{ kind: 'web', title: 'Issues', url: 'https://github.com/acme/repo/issues' }]
    }
    mgr.setWorkbenchState(workspaceWorkbenchKey(plain), state)
    mgr.setWorkbenchState(workspaceWorkbenchKey('/never/pinned'), state)
    expect(restart().workbenchState(workspaceWorkbenchKey(plain))).toEqual(state)
    expect(layout.workspacePanels).toEqual({ [plain]: state })
    expect(layout.panels).toEqual({})

    expect(mgr.remove(plain).removed).toBe(true)
    expect(layout.workspacePanels?.[plain]).toBeUndefined()
  })
})

describe('WorkspaceManager: working-set eviction (D1/D2)', () => {
  it('evicts a session the Archive guard refuses, and repeats as a no-op', async () => {
    writeJsonl(repo, 'live-1')
    own('live-1')
    bindings.set('live-1', 'tab-9')
    startRows()
    await eventually(() => expect(latest(repo).rows.map((r) => r.id)).toEqual(['live-1']))

    expect(claude.archiveSession('live-1')).toBe(false)
    claude.dropOwnership('live-1', 'test')
    expect(layout.panels['live-1']).toBeUndefined()
    expect(mgr.isMember('live-1')).toBe(false)

    const before = saves
    claude.dropOwnership('live-1', 'test')
    expect(saves).toBe(before)
  })

  // CC§2
  it('GC spares a bound running session whose jsonl has not been born yet', async () => {
    writeJsonl(repo, 'anchor-1')
    own('fresh-1')
    bindings.set('fresh-1', 'tab-1')
    startRows()
    await mgr.firstScan
    expect(layout.panels['fresh-1']).toEqual(SEEDED)
    expect(dropped).toEqual([])

    bindings.delete('fresh-1')
    mgr.sessionsChanged()
    await eventually(() => expect(layout.panels['fresh-1']).toBeUndefined())
    expect(dropped).toEqual(['fresh-1: no transcript found and not running'])
  })

  it('GC spares a session that binds while a rescan is already under way, before its jsonl is born', async () => {
    writeJsonl(repo, 'anchor-1')
    startRows()
    await mgr.firstScan
    const release = await holdNextRescan()

    bindings.set('fresh-2', 'tab-2')
    claude.onSessionBound('fresh-2')
    const beforeRelease = pushed.length
    release()
    await eventually(() => expect(pushed.length).toBeGreaterThan(beforeRelease))

    expect(dropped).toEqual([])
    expect(mgr.isMember('fresh-2')).toBe(true)
  })

  it('GC spares a session that binds while the rescan is listing transcripts on disk, before its jsonl is born', async () => {
    writeJsonl(repo, 'anchor-1')
    startRows()
    await mgr.firstScan
    const release = await holdNextRescan('listJsonlIds')

    bindings.set('fresh-3', 'tab-3')
    claude.onSessionBound('fresh-3')
    const beforeRelease = pushed.length
    release()
    await eventually(() => expect(pushed.length).toBeGreaterThan(beforeRelease))

    expect(dropped).toEqual([])
    expect(mgr.isMember('fresh-3')).toBe(true)
  })

  it('every session that leaves the list says why', async () => {
    writeJsonl(repo, 'a-1')
    writeJsonl(repo, 'b-1')
    own('a-1', 'b-1')
    startRows()
    await eventually(() => expect(latest(repo).rows).toHaveLength(2))

    expect(claude.archiveSession('a-1')).toBe(true)
    claude.dropOwnership('b-1', 'claude ended (prompt_input_exit)')
    expect(dropped).toEqual([
      'a-1: archived from the sidebar',
      'b-1: claude ended (prompt_input_exit)'
    ])
  })

  it('leaves the jsonl behind, so the evicted session is restorable history', async () => {
    writeJsonl(repo, 'gone-1')
    own('gone-1')
    startRows()
    await eventually(() => expect(latest(repo).rows.map((r) => r.id)).toEqual(['gone-1']))
    expect(latest(repo).workspace.hasHistory).toBe(false)

    claude.dropOwnership('gone-1', 'test')
    await eventually(() => expect(latest(repo).rows).toEqual([]))
    expect(latest(repo).workspace.hasHistory).toBe(true)
    expect(fs.existsSync(path.join(projectsRoot, encodeCwd(repo), 'gone-1.jsonl'))).toBe(true)
    expect(claude.historyRows(repo).map((r) => r.id)).toEqual(['gone-1'])
  })
})

describe('WorkspaceManager: conductor sessions stay out of the workspace lists', () => {
  it('hides a conductor’s sessions and its starting tab from the rows and the restore mark, yet still knows their workspace', async () => {
    writeJsonl(repo, 'plain-1')
    writeJsonl(repo, 'cond-old')
    writeJsonl(repo, 'cond-now')
    own('plain-1', 'cond-now')
    conductorIds = new Set(['cond-old', 'cond-now', 'cond-tab'])
    bindings.set('cond-now', 'cond-tab')
    startRows()
    claude.launchStarted('cond-tab', repo)
    await mgr.firstScan

    expect(latest(repo).rows.map((r) => r.id)).toEqual(['plain-1'])
    expect(latest(repo).workspace.hasHistory).toBe(false)
    expect(mgr.workspaceOf('cond-now')).toBe(repo)
  })

  it('never offers a conductor’s own folder as a folder to pin', async () => {
    const own = path.join(root, 'userData', 'conductors', 'global')
    fs.mkdirSync(own, { recursive: true })
    writeJsonl(own, 'cond-1')
    expect(await mgr.discover()).toEqual([])
  })
})

describe('WorkspaceManager: restore from history (D5)', () => {
  it('offers exactly the non-member, non-running sessions, newest first', async () => {
    writeJsonl(repo, 'owned-1')
    writeJsonl(repo, 'hist-old')
    writeJsonl(repo, 'hist-new')
    writeJsonl(repo, 'bound-1')
    setMtime(repo, 'hist-old', 1000)
    setMtime(repo, 'hist-new', 2000)
    own('owned-1')
    bindings.set('bound-1', 'tab-1')
    startRows()
    await mgr.firstScan

    expect(claude.historyRows(repo).map((r) => r.id)).toEqual(['hist-new', 'hist-old'])
    expect(claude.historyRows(path.join(root, 'never-pinned'))).toEqual([])
    expect(latest(repo).workspace.hasHistory).toBe(true)
    expect(latest(plain).workspace.hasHistory).toBe(false)
  })

  it('a history session the welcome adopts joins the sidebar and leaves the restore list', async () => {
    writeJsonl(repo, 'hist-a')
    writeJsonl(repo, 'hist-b')
    startRows()
    await mgr.firstScan

    claude.adopt(['hist-a'])

    expect(mgr.isMember('hist-a')).toBe(true)
    expect(claude.historyRows(repo).map((r) => r.id)).toEqual(['hist-b'])
  })

  it('finds an unowned row for the resume planner (the sidebar never showed it)', async () => {
    writeJsonl(repo, 'ext-9')
    startRows()
    await mgr.firstScan

    expect(latest(repo).rows).toEqual([])
    expect(claude.findRow('ext-9')).toMatchObject({ id: 'ext-9', cwd: repo })
    expect(claude.findRow('nobody')).toBeUndefined()
  })
})

type Turn = 'by an agent' | 'by a person'

// CC§2
function conversationOf(cwd: string, id: string, turns: Turn[], lastReply = 'done'): string {
  const said = (turn: Turn, role: 'user' | 'assistant', content: string): object => ({
    type: role,
    message: { role, content },
    timestamp: '2026-12-25T11:00:00.000Z',
    userType: 'external',
    entrypoint: 'cli',
    ...(turn === 'by an agent' ? { nestedSession: true } : {}),
    cwd,
    sessionId: id
  })
  const records = [
    { type: 'mode', mode: 'normal', sessionId: id },
    ...turns.flatMap((turn, i) => [
      said(turn, 'user', 'go on'),
      said(turn, 'assistant', i === turns.length - 1 ? lastReply : 'done')
    ]),
    { type: 'last-prompt', lastPrompt: 'go on', sessionId: id }
  ]
  return records.map((r) => JSON.stringify(r)).join('\n') + '\n'
}

function searchable(): string[] {
  return claude
    .searchableRows()
    .map((c) => c.row.id)
    .sort()
}

describe('WorkspaceManager: a session an agent started from inside another session', () => {
  const OVER_THE_FIRST_TAIL_READ = 'x'.repeat(200 * 1024)

  function writeConversation(id: string, turns: Turn[], lastReply?: string): string {
    const file = path.join(projectsRoot, encodeCwd(repo), id + '.jsonl')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, conversationOf(repo, id, turns, lastReply))
    return file
  }

  it.each<{
    who: string
    turns: Turn[]
    lastReply?: string
    endsWith?: object
    offered: boolean
  }>([
    { who: 'agent only', turns: ['by an agent'], offered: false },
    {
      who: 'agent only, then a tool’s own userType',
      turns: ['by an agent'],
      endsWith: {
        type: 'call-started',
        tool: 'mcp__crm__find',
        input: { userType: 'admin' },
        sessionId: 's1'
      },
      offered: false
    },
    {
      who: 'agent only, last record over 64 KB',
      turns: ['by an agent'],
      lastReply: OVER_THE_FIRST_TAIL_READ,
      offered: false
    },
    {
      who: 'agent, person, agent',
      turns: ['by an agent', 'by a person', 'by an agent'],
      offered: false
    },
    { who: 'agent, then person', turns: ['by an agent', 'by a person'], offered: true },
    { who: 'person, then agent', turns: ['by a person', 'by an agent'], offered: true }
  ])(
    'a session with turns by ($who) is offered to restore and to search: $offered; its tokens count for the workspace either way',
    async ({ turns, lastReply, endsWith, offered }) => {
      const file = writeConversation('s1', turns, lastReply)
      if (endsWith) fs.appendFileSync(file, JSON.stringify(endsWith) + '\n')
      startRows()
      await mgr.firstScan

      const ids = offered ? ['s1'] : []
      expect(claude.historyRows(repo).map((r) => r.id)).toEqual(ids)
      expect(latest(repo).workspace.hasHistory).toBe(offered)
      expect(searchable()).toEqual(ids)
      expect(claude.transcriptFiles()).toEqual([{ file, workspace: repo }])
    }
  )

  it('stays in the sidebar and in search when the owner keeps it there or has it open in a tab', async () => {
    writeConversation('kept', ['by an agent'])
    writeConversation('open', ['by an agent'])
    own('kept')
    bindings.set('open', 'tab-1')
    startRows()
    await mgr.firstScan
    expect(
      latest(repo)
        .rows.map((r) => r.id)
        .sort()
    ).toEqual(['kept', 'open'])

    claude.onSessionBound('open')
    expect(searchable()).toEqual(['kept', 'open'])
  })
})

describe('WorkspaceManager: /clear and /branch id change (T-LIFE-07)', () => {
  const entry: SessionWorkbenchState = {
    open: true,
    tabs: [{ kind: 'web', title: 'app', url: 'http://localhost:5173/' }]
  }

  it.each(['clear', 'fork'])(
    'persists the carried panel state when the start hook says "%s", as /clear and /branch do, the conversation it left keeping its own, and writes nothing on a /resume switch',
    (source) => {
      layout.panels = { old: entry }

      mgr.onSessionRebind('old', 'fresh', source)
      expect(layout.panels).toEqual({ old: entry, fresh: entry })

      const saved = layout
      mgr.onSessionRebind('fresh', 'target', 'resume')
      expect(layout).toBe(saved)
    }
  )

  it('the bind that follows a /clear makes the new id a member and keeps the panel state it carried', () => {
    own('old')
    layout.panels.old = entry

    mgr.onSessionRebind('old', 'fresh', 'clear')
    claude.onSessionBound('fresh')

    expect(layout.members).toEqual(['old', 'fresh'])
    expect(layout.panels.fresh).toEqual(entry)
  })
})

describe('WorkspaceManager: Keep running marks', () => {
  it('a marked row reads resident in the push, the mark is saved, and unmarking takes it back', async () => {
    writeJsonl(repo, 'keep-1')
    own('keep-1')
    startRows()
    await mgr.firstScan

    mgr.setResident('keep-1', true)
    expect(layout.resident).toEqual(['keep-1'])
    expect(latest(repo).rows.find((r) => r.id === 'keep-1')?.resident).toBe(true)

    mgr.setResident('keep-1', false)
    expect(layout.resident).toEqual([])
    expect(latest(repo).rows.find((r) => r.id === 'keep-1')?.resident).toBeFalsy()
  })

  it.each([
    ['/clear', 'clear'],
    ['/branch', 'fork']
  ])(
    'a %s moves the mark to the new id, never leaving it on both; a /resume switch leaves it',
    (_, source) => {
      own('old')
      layout.resident = ['old']

      mgr.onSessionRebind('old', 'fresh', source)
      expect(layout.resident).toEqual(['fresh'])

      mgr.onSessionRebind('fresh', 'target', 'resume')
      expect(layout.resident).toEqual(['fresh'])
    }
  )

  it('a rescan drops the mark and the Workbench layout of a session its agent no longer keeps, and leaves those of a Codex member and of an agent that did not load', async () => {
    disposeRows()
    const codexKey = 'codex:local:00000000-0000-4000-8000-000000000001'
    const codexRemoved = 'codex:local:00000000-0000-4000-8000-000000000002'
    const agyKey = 'agy:local:00000000-0000-4000-8000-000000000003'
    writeJsonl(repo, 'kept')
    own('kept')
    layout.resident = ['kept', codexKey, agyKey, 'removed-from-list', codexRemoved]
    layout.panels = Object.fromEntries(layout.resident.map((id) => [id, SEEDED]))
    mgr = managerAndStore({
      projectsRoot,
      remoteProjectsRoot: () => projectsRoot,
      loadLayout: () => layout,
      saveLayout: (l) => {
        layout = l
      },
      projectInfo: projectInfoFor,
      runningBindings: () => bindings,
      killTab: () => {},
      pushRows: (p) => pushed.push(p),
      additionalMembers: () => new Set([codexKey]),
      agentThatDidNotLoad: 'agy'
    })
    startRows()
    await mgr.firstScan

    expect(layout.resident).toEqual(['kept', codexKey, agyKey])
    expect(layout.panels).toEqual({ kept: SEEDED, [codexKey]: SEEDED, [agyKey]: SEEDED })
  })
})

describe('WorkspaceManager: worktrees() stale-dir filter (T-NEW-07 successor)', () => {
  // PLATFORM§30
  it('drops an entry git still lists after its checkout directory was deleted, a locked one too, which git never marks prunable', async () => {
    const { repoDir, wtDir } = gitRepoWithWorktree('alive')
    const git = (...args: string[]): void => {
      execFileSync('git', ['-C', repoDir, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
        stdio: 'ignore'
      })
    }
    git('worktree', 'lock', wtDir)
    const worktreesDir = path.join(repoDir, '.claude', 'worktrees')
    git('worktree', 'add', '-q', '-b', 'worktree-gone', path.join(worktreesDir, 'gone'))
    git('worktree', 'add', '-q', '-b', 'worktree-killed', path.join(worktreesDir, 'killed'))
    git('worktree', 'lock', path.join(worktreesDir, 'killed'))
    fs.rmSync(path.join(worktreesDir, 'gone'), { recursive: true })
    fs.rmSync(path.join(worktreesDir, 'killed'), { recursive: true })

    const list = await mgr.worktrees(repoDir)
    expect(list.map((w) => w.name)).toEqual(['alive'])
    expect(list[0].dir).toBe(wtDir)
  })
})

describe('WorkspaceManager: a rescan re-reads only the transcript heads that changed', () => {
  it('skips unchanged files, re-reads a grown one, and of a grown one whose head is settled reads the end alone', async () => {
    const dir = path.join(projectsRoot, encodeCwd(repo))
    writeJsonl(repo, 'quiet-1')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'grows-1.jsonl'),
      JSON.stringify({ type: 'user', cwd: repo, timestamp: '2026-08-08T11:00:00.000Z' }) + '\n'
    )
    fs.writeFileSync(
      path.join(dir, 'settled-1.jsonl'),
      [
        { type: 'summary', summary: 'settled' },
        { type: 'ai-title', aiTitle: 'Settled name' },
        {
          type: 'user',
          cwd: repo,
          timestamp: '2026-08-08T11:00:00.000Z',
          message: { content: 'hello' }
        }
      ]
        .map((o) => JSON.stringify(o))
        .join('\n') + '\n'
    )
    for (const id of ['quiet-1', 'grows-1', 'settled-1']) own(id)
    startRows()
    await eventually(() =>
      expect(
        latest(repo)
          .rows.map((r) => r.id)
          .sort()
      ).toHaveLength(3)
    )
    const titleOf = (id: string): string | undefined =>
      latest(repo).rows.find((r) => r.id === id)?.title
    expect(titleOf('settled-1')).toBe('Settled name')
    expect(titleOf('grows-1')).not.toBe('later summary')

    const opened = vi.spyOn(fs.promises, 'open')
    const everyJsonlOpening = (): string[] =>
      opened.mock.calls
        .map((c) => String(c[0]))
        .filter((p) => p.endsWith('.jsonl'))
        .map((p) => path.basename(p))
    const jsonlOpened = (): string[] => [...new Set(everyJsonlOpening())]
    bindings.set('quiet-1', 'tab-q')
    mgr.sessionsChanged()
    await eventually(() =>
      expect(latest(repo).rows.find((r) => r.id === 'quiet-1')?.running).toBe(true)
    )
    expect(jsonlOpened()).toEqual([])

    fs.appendFileSync(
      path.join(dir, 'grows-1.jsonl'),
      JSON.stringify({ type: 'summary', summary: 'later summary' }) + '\n'
    )
    bindings.set('grows-1', 'tab-g')
    mgr.sessionsChanged()
    await eventually(() => expect(titleOf('grows-1')).toBe('later summary'))
    expect(jsonlOpened()).toEqual(['grows-1.jsonl'])

    fs.appendFileSync(
      path.join(dir, 'settled-1.jsonl'),
      JSON.stringify({ type: 'assistant', message: { content: 'more' } }) + '\n'
    )
    bindings.set('settled-1', 'tab-s')
    mgr.sessionsChanged()
    await eventually(() =>
      expect(latest(repo).rows.find((r) => r.id === 'settled-1')?.running).toBe(true)
    )
    expect(everyJsonlOpening().filter((name) => name !== 'grows-1.jsonl')).toEqual([
      'settled-1.jsonl'
    ])
    expect(titleOf('settled-1')).toBe('Settled name')
  })

  it('a restart opens no transcript whose head it already read, even when the last run quit at once, unless that reading was saved by another Koloft version', async () => {
    const file = path.join(root, 'transcript-heads.json')
    writeJsonl(repo, 'kept-1')
    own('kept-1')
    const opened = vi.spyOn(fs.promises, 'open')
    const jsonlOpened = (): number =>
      opened.mock.calls.filter((c) => String(c[0]).endsWith('.jsonl')).length
    const launch = async (version: string): Promise<void> => {
      mgr = remoteMgr({ headCache: { file, version } })
      startRows()
      await mgr.firstScan
      expect(latest(repo).rows.map((r) => r.title)).toEqual(['a session'])
    }

    await launch('1.0.0')
    expect(jsonlOpened()).toBe(1)

    opened.mockClear()
    await launch('1.0.0')
    expect(jsonlOpened()).toBe(0)

    await launch('1.1.0')
    expect(jsonlOpened()).toBe(1)
  })

  it('does not remember a head it could not open, so the next rescan reads it (else an unreadable, never-growing file keeps its age title for good)', async () => {
    const dir = path.join(projectsRoot, encodeCwd(repo))
    writeJsonl(repo, 'locked-1')
    const file = path.join(dir, 'locked-1.jsonl')
    fs.chmodSync(file, 0o000)
    own('locked-1')
    startRows()
    await eventually(() => expect(latest(repo).rows.map((r) => r.id)).toEqual(['locked-1']))
    expect(latest(repo).rows[0].title).not.toBe('a session')

    fs.chmodSync(file, 0o644)
    bindings.set('locked-1', 'tab-l')
    mgr.sessionsChanged()
    await eventually(() => expect(latest(repo).rows[0].title).toBe('a session'))
  })
})

describe('WorkspaceManager: discover (U-OB-01, the welcome’s folders-you-already-work-in list)', () => {
  function writeCwdlessJsonl(cwd: string, id: string): void {
    const dir = path.join(projectsRoot, encodeCwd(cwd))
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, id + '.jsonl'),
      JSON.stringify({ type: 'summary', summary: 'a session' }) + '\n'
    )
  }

  // CC§2
  it('collapses a repo’s slugs and drops the ones that are not offerable', async () => {
    const a = path.join(root, 'a')
    const sub = path.join(a, 'sub')
    fs.mkdirSync(path.join(a, '.git'), { recursive: true })
    fs.mkdirSync(sub)
    writeJsonl(a, 'a-1')
    writeJsonl(a, 'a-2')
    setMtime(a, 'a-1', 1000)
    setMtime(a, 'a-2', 1000)
    writeJsonl(sub, 'sub-1')
    setMtime(sub, 'sub-1', 9000)

    writeJsonl(path.join(root, 'gone'), 'gone-1')

    const c = path.join(root, 'c')
    fs.mkdirSync(path.join(c, '.git'), { recursive: true })
    writeJsonl(c, 'c-1')
    setMtime(c, 'c-1', 500)
    const cSlug = path.join(projectsRoot, encodeCwd(c))
    const wtGone = path.join(c, '.claude', 'worktrees', 'x')
    fs.writeFileSync(
      path.join(cSlug, 'c-0-wt.jsonl'),
      JSON.stringify({ type: 'user', cwd: wtGone, sessionId: 'c-0-wt' }) + '\n'
    )
    fs.utimesSync(path.join(cSlug, 'c-0-wt.jsonl'), 500, 500)
    const wtLive = path.join(c, '.claude', 'worktrees', 'y')
    fs.mkdirSync(wtLive, { recursive: true })
    writeJsonl(wtLive, 'wt-1')
    setMtime(wtLive, 'wt-1', 700)

    const d = path.join(root, 'd')
    fs.mkdirSync(d)
    writeJsonl(d, 'd-1')
    mgr.add(d)

    const e = path.join(root, 'e')
    fs.mkdirSync(e)
    writeCwdlessJsonl(e, 'e-1')

    expect(await mgr.discover()).toEqual([
      {
        path: a,
        sessions: 3,
        mtime: 9000_000,
        agents: { claude: { sessions: 3, mtime: 9000_000 } }
      },
      { path: c, sessions: 3, mtime: 700_000, agents: { claude: { sessions: 3, mtime: 700_000 } } }
    ])
  })

  it('offers the folders Codex and Antigravity used too, counted with Claude’s and per agent, a worktree under its repo even once removed', async () => {
    const a = path.join(root, 'a')
    fs.mkdirSync(path.join(a, '.git'), { recursive: true })
    writeJsonl(a, 'a-1')
    setMtime(a, 'a-1', 1000)
    const x = path.join(root, 'x')
    fs.mkdirSync(x)
    const use = (mtime: number): { sessions: number; mtime: number } => ({ sessions: 1, mtime })
    mgr = remoteMgr({
      additionalFolders: async () => [
        { path: a, ...use(3000_000), agents: { codex: use(3000_000) } },
        {
          path: path.join(a, '.claude', 'worktrees', 'gone'),
          ...use(500_000),
          agents: { agy: use(500_000) }
        },
        { path: x, ...use(2000_000), agents: { agy: use(2000_000) } }
      ]
    })

    expect(await mgr.discover()).toEqual([
      {
        path: a,
        sessions: 3,
        mtime: 3000_000,
        agents: { claude: use(1000_000), codex: use(3000_000), agy: use(500_000) }
      },
      { path: x, sessions: 1, mtime: 2000_000, agents: { agy: use(2000_000) } }
    ])
  })

  it('never offers a scratch folder outside home (a /tmp run, an agent scratchpad)', async () => {
    const scratch = path.join(root, 'tmp')
    const run = path.join(scratch, 'run-1')
    fs.mkdirSync(run, { recursive: true })
    writeJsonl(run, 'run-1')
    const keep = path.join(root, 'keep')
    fs.mkdirSync(keep)
    writeJsonl(keep, 'keep-1')
    mgr = remoteMgr({ scratchRoots: [scratch] })

    expect((await mgr.discover()).map((f) => f.path)).toEqual([keep])
  })

  it('a scratch root that holds home itself is not scratch, so a home made in a temp folder keeps its folders', () => {
    expect(scratchRootsAround('/Users/me', '/var/folders/ab/T')).toEqual([
      '/var/folders/ab/T',
      '/tmp',
      '/private/tmp',
      '/var/folders',
      '/private/var/folders'
    ])
    expect(scratchRootsAround('/private/var/folders/ab/T/home', '/var/folders/ab/T')).toEqual([
      '/var/folders/ab/T',
      '/tmp',
      '/private/tmp',
      '/var/folders'
    ])
  })

  it('offers at most 8 folders, newest first', async () => {
    for (let i = 0; i < 9; i++) {
      const dir = path.join(root, 'p' + i)
      fs.mkdirSync(dir)
      writeJsonl(dir, 'p' + i + '-1')
      setMtime(dir, 'p' + i + '-1', 1000 + i)
    }
    const found = await mgr.discover()
    expect(found).toHaveLength(8)
    expect(found.map((f) => path.basename(f.path))).toEqual([
      'p8',
      'p7',
      'p6',
      'p5',
      'p4',
      'p3',
      'p2',
      'p1'
    ])
  })
})

const RKEY = 'ssh://devbox/home/koh/api'
const RPATH = '/home/koh/api'

function mirrorJsonlPath(id: string, cwd = RPATH): string {
  return path.join(root, 'remote', 'devbox', 'projects', encodeCwd(cwd), id + '.jsonl')
}

function writeMirrorJsonl(id: string, cwd = RPATH): void {
  const file = mirrorJsonlPath(id, cwd)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(
    file,
    JSON.stringify({ type: 'summary', summary: 'a remote session' }) +
      '\n' +
      JSON.stringify({ type: 'user', cwd, timestamp: '2026-09-07T11:00:00.000Z', sessionId: id }) +
      '\n'
  )
}

function remoteMgr(extra: Record<string, unknown> = {}): WorkspaceManager {
  disposeRows()
  pushed = []
  return managerAndStore({
    projectsRoot,
    remoteProjectsRoot: (host: string) => path.join(root, 'remote', host, 'projects'),
    loadLayout: () => layout,
    saveLayout: (l) => {
      layout = l
    },
    projectInfo: projectInfoFor,
    runningBindings: () => bindings,
    killTab: () => {},
    pushRows: (p) => pushed.push(p),
    ...extra
  })
}

describe('remote workspace: pinning', () => {
  it('U-WS-1: pins an ssh key verbatim, without touching a disk', () => {
    expect(mgr.add(RKEY)).toEqual({ code: 'added', path: RKEY })
    expect(layout.workspaces.map((w) => w.path)).toContain(RKEY)
    expect(mgr.add(RKEY)).toEqual({ code: 'exists', path: RKEY })
    expect(mgr.add('ssh://devbox')).toEqual({ code: 'not-found' })
  })

  it('never calls a remote pin missing, and offers no worktrees until the machine speaks', async () => {
    mgr.add(RKEY)
    expect(await mgr.pinnedPathsCheckedOffTheMainThread()).toContainEqual({
      path: RKEY,
      missing: false
    })
    expect(await mgr.worktrees(RKEY)).toEqual([])
  })

  it('offers the worktrees the machine reported, named by their folder — this Mac cannot run git or stat there', async () => {
    layout.workspaces = [{ path: RKEY }]
    mgr = remoteMgr({
      remoteGit: () => ({
        isGit: true,
        worktrees: [
          { dir: RPATH, branch: 'main' },
          { dir: `${RPATH}/.claude/worktrees/feature`, branch: 'worktree-feature' }
        ]
      })
    })
    expect(await mgr.worktrees(RKEY)).toEqual([
      {
        name: 'feature',
        dir: `${RPATH}/.claude/worktrees/feature`,
        branch: 'worktree-feature'
      }
    ])
  })

  // CC§2
  it('reads the mirror under the path the machine resolved, not the one that was pinned', async () => {
    writeMirrorJsonl('sym', '/mnt/disk2/api')
    layout.workspaces = [{ path: RKEY }]
    own('sym')
    mgr = remoteMgr({
      remoteGit: () => ({ isGit: false, worktrees: [], real: '/mnt/disk2/api' })
    })
    startRows()
    await eventually(() => expect(latest(RKEY).rows.length).toBe(1))
    expect(latest(RKEY).rows[0].id).toBe('sym')
  })

  it('U-WS-2: runs no local repo probe at all for a remote workspace', async () => {
    await withFailingGitOnPath(async (gitCalls) => {
      layout.workspaces = [{ path: RKEY }]
      mgr = remoteMgr()
      startRows()
      await mgr.firstScan
      const ws = latest(RKEY).workspace
      expect(ws.missing).toBe(false)
      expect(ws.isGit).toBe(false)
      expect(ws.remote).toEqual({ host: 'devbox', path: RPATH, connected: false })
      expect(gitCalls().join('\n')).not.toContain('ssh://')
    })
  })
})

describe('remote workspace: pending launches', () => {
  it('a launch shows its pending row only under the machine it was started on, even when a local workspace has the same absolute path', async () => {
    const sameDirOnDevbox = `ssh://devbox${repo}`
    layout.workspaces = [{ path: repo }, { path: sameDirOnDevbox }]
    mgr = remoteMgr()
    startRows()
    claude.launchStarted('tab-local', repo)
    claude.launchStarted('tab-remote', repo, undefined, 'devbox')
    await eventually(() => {
      expect(latest(repo).rows.map((r) => r.id)).toEqual(['tab-local'])
      expect(latest(sameDirOnDevbox).rows.map((r) => r.id)).toEqual(['tab-remote'])
    })
  })

  it('a launch whose session id was picked before it ran shows only its Starting… row while the machine already reports that id running with a mirrored transcript, and only the session’s row once its tab binds', async () => {
    layout.workspaces = [{ path: RKEY }]
    const alive = new Set<string>()
    mgr = remoteMgr({ remoteRunning: () => alive })
    startRows()
    claude.launchStarted('tab-1', RPATH, undefined, 'devbox', 'picked-1')
    await eventually(() => expect(latest(RKEY).rows.map((r) => r.id)).toEqual(['tab-1']))

    alive.add('picked-1')
    writeMirrorJsonl('picked-1')
    await mgr.whenScanned()
    expect(latest(RKEY).rows.map((r) => r.id)).toEqual(['tab-1'])

    bindings.set('picked-1', 'tab-1')
    claude.onSessionBound('picked-1')
    await eventually(() => expect(latest(RKEY).rows.map((r) => r.id)).toEqual(['picked-1']))
  })

  it('a picked session id keeps its own row where its launch shows no Starting… row', async () => {
    layout.workspaces = [{ path: RKEY }]
    writeMirrorJsonl('picked-1')
    mgr = remoteMgr({ remoteRunning: () => new Set(['picked-1']) })
    startRows()
    claude.launchStarted('tab-1', '/home/koh/elsewhere', undefined, 'devbox', 'picked-1')
    await mgr.whenScanned()
    expect(latest(RKEY).rows.map((r) => r.id)).toEqual(['picked-1'])
  })

  it('a launch started on the typed path before the first heartbeat keeps its pending row once the path resolves to the real one', async () => {
    let real: string | undefined
    layout.workspaces = [{ path: RKEY }]
    mgr = remoteMgr({ remoteGit: () => ({ isGit: false, worktrees: [], real }) })
    startRows()
    claude.launchStarted('tab-1', RPATH, undefined, 'devbox')
    await eventually(() => expect(latest(RKEY).rows.map((r) => r.id)).toEqual(['tab-1']))

    real = '/mnt/disk2/api'
    const before = pushed.length
    mgr.onRemoteChanged()
    await eventually(() => expect(pushed.length).toBeGreaterThan(before))
    expect(latest(RKEY).rows).toMatchObject([{ id: 'tab-1', pending: true }])
  })
})

describe('remote workspace: reading the mirror', () => {
  beforeEach(() => {
    layout.workspaces = [{ path: repo }, { path: RKEY }]
  })

  it('U-READ-1/U-READ-2: turns a mirrored transcript into a row whose resume is not blocked', async () => {
    writeMirrorJsonl('abc')
    own('abc')
    mgr = remoteMgr()
    startRows()
    await eventually(() => expect(latest(RKEY).rows.length).toBe(1))
    const row = latest(RKEY).rows[0]
    expect(row.id).toBe('abc')
    expect(row.invalidCwd).toBe(false)
    expect(row.cwd).toBe(RPATH)
  })

  it('finds a mirrored transcript whose folder a pull brings after start, on a machine with no mirror yet, with no other rescan', async () => {
    own('first-1')
    bindings.set('first-1', 'tab-1')
    mgr = remoteMgr()
    startRows()
    await mgr.firstScan
    expect(latest(RKEY).rows).toEqual([])

    writeMirrorJsonl('first-1')
    await eventually(() => expect(latest(RKEY).rows.map((r) => r.id)).toEqual(['first-1']))
  })

  it('offers a search every Claude row of every pinned workspace, listed or removed, local or mirrored, with the transcript it came from', async () => {
    writeMirrorJsonl('abc')
    writeJsonl(repo, 'listed')
    writeJsonl(repo, 'removed')
    own('abc', 'listed')
    mgr = remoteMgr()
    startRows()
    await eventually(() => expect(latest(RKEY).rows.length).toBe(1))
    expect(
      claude
        .searchableRows()
        .map((c) => [c.row.id, c.row.backendId, c.workspacePath, c.file])
        .sort()
    ).toEqual(
      [
        [
          'abc',
          'claude',
          RKEY,
          path.join(root, 'remote', 'devbox', 'projects', encodeCwd(RPATH), 'abc.jsonl')
        ],
        ['listed', 'claude', repo, path.join(projectsRoot, encodeCwd(repo), 'listed.jsonl')],
        ['removed', 'claude', repo, path.join(projectsRoot, encodeCwd(repo), 'removed.jsonl')]
      ].sort()
    )
  })

  // CC§5
  it('a closed conversation Claude Code moved to a new session id is offered to restore and to search once, here and on a machine: under its old id while the new transcript holds its title alone, and under the new one once the conversation is in it, also after that transcript moved to a worktree’s folder; the old one is offered again too once somebody went on in it', async () => {
    writeJsonl(repo, 'old-here')
    writeMirrorJsonl('old-there')
    const places = [
      { ws: repo, cwd: repo, where: 'here', dir: path.join(projectsRoot, encodeCwd(repo)) },
      { ws: RKEY, cwd: RPATH, where: 'there', dir: path.dirname(mirrorJsonlPath('old-there')) }
    ]
    const append = (file: string, records: object[]): void =>
      fs.appendFileSync(file, records.map((r) => JSON.stringify(r) + '\n').join(''))
    for (const { where, dir } of places) {
      const sessionId = `moved-${where}`
      append(path.join(dir, `old-${where}.jsonl`), [
        { type: 'continued-in', sessionId: `old-${where}`, continuedInSessionId: sessionId },
        { type: 'last-prompt', lastPrompt: 'go on', sessionId: `old-${where}` },
        { type: 'api-request-route', sessionId: `old-${where}` },
        { type: 'cost-state', sessionId: `old-${where}` }
      ])
      append(path.join(dir, `${sessionId}.jsonl`), [
        { type: 'ai-title', aiTitle: 'a session', sessionId },
        { type: 'agent-name', agentName: 'a session', sessionId }
      ])
    }
    const restorable = (): string[][] =>
      places.map(({ ws }) => claude.historyRows(ws).map((r) => r.id))
    const worktreeThere = `${RPATH}/.claude/worktrees/feature`
    mgr = remoteMgr({
      remoteGit: () => ({ isGit: true, worktrees: [{ dir: RPATH }, { dir: worktreeThere }] })
    })
    startRows()
    await mgr.firstScan
    expect(restorable()).toEqual([['old-here'], ['old-there']])
    expect(searchable()).toEqual(['old-here', 'old-there'])

    const aPersonGoesOnIn = (which: 'old' | 'moved'): void => {
      for (const { cwd, where, dir } of places) {
        const id = `${which}-${where}`
        fs.appendFileSync(path.join(dir, `${id}.jsonl`), conversationOf(cwd, id, ['by a person']))
      }
      mgr.onRemoteChanged()
    }
    aPersonGoesOnIn('moved')
    await eventually(() => expect(searchable()).toEqual(['moved-here', 'moved-there']))
    expect(restorable()).toEqual([['moved-here'], ['moved-there']])

    const inTheWorktreesFolder = mirrorJsonlPath('moved-there', worktreeThere)
    fs.mkdirSync(path.dirname(inTheWorktreesFolder), { recursive: true })
    fs.renameSync(mirrorJsonlPath('moved-there'), inTheWorktreesFolder)
    mgr.onRemoteChanged()
    await eventually(() =>
      expect(claude.transcriptFileOf('moved-there')).toBe(inTheWorktreesFolder)
    )
    expect(searchable()).toEqual(['moved-here', 'moved-there'])
    expect(restorable()).toEqual([['moved-here'], ['moved-there']])

    aPersonGoesOnIn('old')
    await eventually(() =>
      expect(searchable()).toEqual(['moved-here', 'moved-there', 'old-here', 'old-there'])
    )
  })

  it('U-READ-3/U-READ-4: keeps a mirrored session through GC while still collecting a local orphan', async () => {
    writeMirrorJsonl('abc')
    writeJsonl(repo, 'local1')
    own('abc', 'local1', 'ghost')
    mgr = remoteMgr()
    startRows()
    await eventually(() => expect(latest(RKEY).rows.length).toBe(1))
    await eventually(() => expect(Object.keys(layout.panels).sort()).toEqual(['abc', 'local1']))
    expect(latest(repo).rows.map((r) => r.id)).toEqual(['local1'])
  })

  it('after every rescan hands out the sessions that still have a transcript, on this Mac or in a mirror, or still run, so a conductor can forget the rest', async () => {
    writeMirrorJsonl('abc')
    writeJsonl(repo, 'local1')
    writeJsonl(repo, 'deleted')
    bindings.set('running-only', 'tab-9')
    let reported = new Set<string>()
    mgr = remoteMgr({
      sessionsOnDiskOrRunning: (ids: ReadonlySet<string>) => (reported = new Set(ids))
    })
    startRows()
    const kept = ['abc', 'local1', 'running-only']
    await eventually(() =>
      expect([...reported]).toEqual(expect.arrayContaining([...kept, 'deleted']))
    )
    fs.rmSync(path.join(projectsRoot, encodeCwd(repo), 'deleted.jsonl'))
    mgr.refresh()
    await eventually(() => expect(reported.has('deleted')).toBe(false))
    expect([...reported]).toEqual(expect.arrayContaining(kept))
  })

  it('a member whose transcript is gone is reported dropped before the conductors hear which sessions are left, so its Discord thread can still be found', async () => {
    writeJsonl(repo, 'local1')
    own('local1')
    const order: string[] = []
    mgr = remoteMgr({
      memberDropped: (id: string) => order.push(`dropped ${id}`),
      sessionsOnDiskOrRunning: (ids: ReadonlySet<string>) =>
        order.push(ids.has('local1') ? 'listed' : 'gone')
    })
    startRows()
    await eventually(() => expect(order).toContain('listed'))
    fs.rmSync(path.join(projectsRoot, encodeCwd(repo), 'local1.jsonl'))
    mgr.refresh()
    await eventually(() => expect(order).toContain('gone'))
    expect(order.slice(order.indexOf('dropped local1'))).toEqual(['dropped local1', 'gone'])
  })

  it('counts a session the machine reports as alive as running', async () => {
    writeMirrorJsonl('abc')
    own('abc')
    mgr = remoteMgr({
      remoteRunning: () => new Set(['abc']),
      remoteConnected: () => true
    })
    startRows()
    await eventually(() => expect(latest(RKEY).rows.length).toBe(1))
    expect(latest(RKEY).rows[0].running).toBe(true)
    expect(latest(RKEY).workspace.remote?.connected).toBe(true)
    expect(claude.historyRows(RKEY)).toEqual([])
  })

  it('neither lists, finds nor offers to restore a session an agent started on the machine, until someone has it open in Koloft there: then it has a row and is found like any running one', async () => {
    writeMirrorJsonl('outer')
    fs.writeFileSync(mirrorJsonlPath('inner'), conversationOf(RPATH, 'inner', ['by an agent']))
    const openInKoloftThere = new Set(['outer'])
    mgr = remoteMgr({ remoteRunning: () => openInKoloftThere })
    startRows()
    await mgr.firstScan
    expect(latest(RKEY).rows.map((r) => r.id)).toEqual(['outer'])
    expect(latest(RKEY).workspace.hasHistory).toBe(false)
    expect(claude.historyRows(RKEY)).toEqual([])
    expect(searchable()).toEqual(['outer'])

    openInKoloftThere.add('inner')
    mgr.onRemoteChanged()
    await eventually(() =>
      expect(
        latest(RKEY)
          .rows.map((r) => [r.id, r.running])
          .sort()
      ).toEqual([
        ['inner', true],
        ['outer', true]
      ])
    )
    expect(searchable()).toEqual(['inner', 'outer'])
  })

  it('counts a session of another agent the machine reports as alive as running, whatever key its row goes by', async () => {
    const key = 'agy:devbox:conv-1'
    layout.workspaces = [{ path: RKEY }]
    mgr = remoteMgr({
      remoteRunning: () => new Set(['conv-1']),
      remoteConnected: () => true,
      additionalMembers: () => new Set([key]),
      additionalRows: (ws: string) =>
        ws === RKEY
          ? [
              {
                id: key,
                nativeSessionId: 'conv-1',
                title: 'a remote session',
                cwd: RPATH,
                worktree: 'main',
                running: false,
                backendId: 'agy' as const
              }
            ]
          : [],
      additionalRunningOnTheMachine: (ws: string) => (ws === RKEY ? [key] : [])
    })
    startRows()
    await eventually(() => expect(latest(RKEY).rows.map((r) => r.id)).toEqual([key]))
    expect(latest(RKEY).rows[0].running).toBe(true)
  })

  // CC§2
  it('takes isGit and the extra buckets from what the machine said', async () => {
    const wtPath = `${RPATH}/.claude/worktrees/feature`
    writeMirrorJsonl('abc')
    writeMirrorJsonl('wt1', wtPath)
    layout.workspaces = [{ path: RKEY }]
    own('abc', 'wt1')
    mgr = remoteMgr({
      remoteGit: () => ({
        isGit: true,
        worktrees: [{ dir: RPATH }, { dir: wtPath, branch: 'worktree-feature' }]
      })
    })
    startRows()
    await eventually(() => expect(latest(RKEY).rows.length).toBe(2))
    expect(latest(RKEY).workspace.isGit).toBe(true)
    expect(
      latest(RKEY)
        .rows.map((r) => r.worktree)
        .sort()
    ).toEqual(['feature', 'main'])
  })

  // PLATFORM§30
  it('keeps the row of a session whose worktree folder is gone while git on the machine still lists it, as when its disk is unplugged, but does not offer that worktree', async () => {
    const wtPath = `${RPATH}/.claude/worktrees/unplugged`
    writeMirrorJsonl('wt1', wtPath)
    layout.workspaces = [{ path: RKEY }]
    own('wt1')
    mgr = remoteMgr({
      remoteGit: () => ({
        isGit: true,
        worktrees: [{ dir: RPATH }, { dir: wtPath, branch: 'worktree-unplugged', gone: true }]
      })
    })
    startRows()
    await eventually(() => expect(latest(RKEY).rows.map((r) => r.worktree)).toEqual(['unplugged']))
    expect(await mgr.worktrees(RKEY)).toEqual([])
  })

  it('reports which workspace a session belongs to, and what to mirror', async () => {
    writeMirrorJsonl('abc')
    writeJsonl(repo, 'local1')
    own('abc', 'local1')
    mgr = remoteMgr()
    startRows()
    await eventually(() => expect(latest(RKEY).rows.length).toBe(1))
    expect(mgr.workspaceOf('abc')).toBe(RKEY)
    expect(mgr.workspaceOf('local1')).toBe(repo)
    expect(mgr.remoteTargets()).toEqual([{ host: 'devbox', paths: [RPATH] }])
  })

  it('gives a machine one target carrying every folder pinned on it, since the heartbeat mirrors once per host', async () => {
    layout.workspaces = [{ path: repo }, { path: RKEY }, { path: 'ssh://devbox/srv/www' }]
    mgr = remoteMgr()
    expect(mgr.remoteTargets()).toEqual([
      {
        host: 'devbox',
        paths: [RPATH, '/srv/www']
      }
    ])
  })

  it('counts and kills a running remote session that has no tab here', async () => {
    writeMirrorJsonl('abc')
    own('abc')
    const killedRemote: string[] = []
    mgr = remoteMgr({
      remoteRunning: () => new Set(['abc']),
      remoteConnected: () => true,
      endOnTheMachine: (host: string, id: string) => killedRemote.push(`${host}/${id}`)
    })
    startRows()
    await eventually(() => expect(latest(RKEY).rows.length).toBe(1))

    expect(mgr.remove(RKEY)).toEqual({ running: 1, jobs: 0, removed: false })
    mgr.removeConfirmed(RKEY)
    expect(killedRemote).toEqual(['devbox/abc'])
    expect(layout.workspaces.map((w) => w.path)).not.toContain(RKEY)
  })

  it('kills a session that has a tab here exactly once', async () => {
    writeMirrorJsonl('abc')
    own('abc')
    const bindings = new Map([['abc', 'tab-1']])
    const killedTabs: string[] = []
    const killedRemote: string[] = []
    mgr = remoteMgr({
      runningBindings: () => bindings,
      remoteRunning: () => new Set(['abc']),
      remoteConnected: () => true,
      killTab: (tabId: string) => {
        killedTabs.push(tabId)
        bindings.delete('abc')
      },
      endOnTheMachine: (host: string, id: string) => killedRemote.push(`${host}/${id}`)
    })
    startRows()
    await eventually(() => expect(latest(RKEY).rows.length).toBe(1))

    mgr.removeConfirmed(RKEY)
    expect(killedTabs).toEqual(['tab-1'])
    expect(killedRemote).toEqual([])
  })

  it('keeps a local slug of the same name out of the remote workspace', async () => {
    writeMirrorJsonl('remote1')
    const dupDir = path.join(projectsRoot, encodeCwd(RPATH))
    fs.mkdirSync(dupDir, { recursive: true })
    fs.writeFileSync(
      path.join(dupDir, 'localdup.jsonl'),
      JSON.stringify({ type: 'user', cwd: RPATH, timestamp: '2026-09-07T11:00:00.000Z' }) + '\n'
    )
    own('remote1', 'localdup')
    mgr = remoteMgr()
    startRows()
    await eventually(() => expect(latest(RKEY).rows.length).toBeGreaterThan(0))
    expect(latest(RKEY).rows.map((r) => r.id)).toEqual(['remote1'])
  })
})

describe('mixed session backends', () => {
  it('keeps source identities, membership, common creation order and pending removal counts', async () => {
    disposeRows()
    const native = '00000000-0000-4000-8000-000000000001'
    const codexKey = 'codex:local:' + native
    const codexDir = path.join(repo, '.koloft', 'worktrees', 'codex-feature')
    fs.mkdirSync(codexDir, { recursive: true })
    writeJsonl(repo, native, '2026-08-08T11:00:00.000Z')
    own(native)
    bindings.set(codexKey, 'codex-tab')
    const members = new Set([codexKey, 'pending-tab'])
    const extra = [
      {
        id: codexKey,
        backendId: 'codex' as const,
        host: 'local' as const,
        title: 'newer',
        cwd: codexDir,
        worktree: 'codex-feature',
        running: true,
        invalidCwd: false,
        mtime: 1,
        createdAt: Date.parse('2026-08-09T11:00:00.000Z')
      },
      {
        id: 'codex:local:history',
        backendId: 'codex' as const,
        host: 'local' as const,
        title: 'external history',
        cwd: repo,
        worktree: 'main',
        running: false,
        invalidCwd: false,
        mtime: 2,
        createdAt: 2
      },
      {
        id: 'pending-tab',
        backendId: 'codex' as const,
        host: 'local' as const,
        title: 'Starting…',
        cwd: repo,
        worktree: 'main',
        running: true,
        pending: true,
        invalidCwd: false,
        mtime: 3
      }
    ]
    mgr = managerAndStore({
      projectsRoot,
      remoteProjectsRoot: () => projectsRoot,
      loadLayout: () => layout,
      saveLayout: (l) => {
        layout = l
      },
      projectInfo: projectInfoFor,
      runningBindings: () => bindings,
      killTab: () => {},
      pushRows: (p) => pushed.push(p),
      additionalRows: (ws) => (ws === repo ? extra : []),
      additionalMembers: () => members
    })
    startRows()
    await mgr.firstScan
    expect(latest(repo).rows.map((r) => r.id)).toEqual(['pending-tab', codexKey, native])
    expect(claude.historyRows(repo)).toEqual([])
    expect(mgr.remove(repo)).toMatchObject({ running: 2, removed: false })
    expect(layout.panels[native]).toEqual(SEEDED)
    expect(layout.panels[codexKey]).toBeUndefined()
    expect(latest(repo).rows.find((r) => r.id === native)?.revealDir).toBe(repo)
    expect(latest(repo).rows.find((r) => r.id === codexKey)?.revealDir).toBe(codexDir)
    bindings.delete(codexKey)
    extra[0].running = false
    mgr.sessionsChanged()
    await eventually(() =>
      expect(latest(repo).rows.find((r) => r.id === codexKey)).toMatchObject({
        running: false,
        worktree: 'codex-feature',
        revealDir: codexDir
      })
    )
    fs.rmSync(codexDir, { recursive: true })
    mgr.restampLive()
    expect(latest(repo).rows.find((r) => r.id === codexKey)?.revealDir).toBeUndefined()
  })

  function mixedMgr(
    rowsOf: (ws: string) => Record<string, unknown>[],
    members: string[],
    extra: Record<string, unknown> = {}
  ): WorkspaceManager {
    disposeRows()
    return managerAndStore({
      projectsRoot,
      remoteProjectsRoot: (host: string) => path.join(root, 'remote', host, 'projects'),
      loadLayout: () => layout,
      saveLayout: (l) => {
        layout = l
      },
      projectInfo: projectInfoFor,
      runningBindings: () => bindings,
      killTab: () => {},
      pushRows: (p) => pushed.push(p),
      additionalRows: rowsOf as never,
      additionalMembers: () => new Set(members),
      ...extra
    })
  }

  function otherAgentRow(
    backendId: 'codex' | 'agy',
    id: string,
    extra: Record<string, unknown> = {}
  ): Record<string, unknown> {
    return {
      id,
      backendId,
      title: id,
      cwd: repo,
      worktree: 'main',
      running: false,
      invalidCwd: false,
      mtime: 1,
      ...extra
    }
  }

  it('lists the starting rows first, Claude Code’s and then each other agent’s in the order of the list of agents, and rows created at the same moment in that order too', async () => {
    const sameMoment = '2026-08-08T11:00:00.000Z'
    const createdAt = Date.parse(sameMoment)
    writeJsonl(repo, 'claude-session', sameMoment)
    own('claude-session')
    const rows = [
      otherAgentRow('codex', 'codex-starting', { running: true, pending: true }),
      otherAgentRow('codex', 'codex:local:same-moment', { createdAt }),
      otherAgentRow('codex', 'codex:local:newer', { createdAt: createdAt + 1 }),
      otherAgentRow('agy', 'agy-starting', { running: true, pending: true }),
      otherAgentRow('agy', 'agy:local:same-moment', { createdAt }),
      otherAgentRow('agy', 'agy:local:older', { createdAt: createdAt - 1 })
    ]
    mgr = mixedMgr(
      (ws) => (ws === repo ? rows : []),
      rows.map((r) => String(r.id))
    )
    claude.launchStarted('claude-starting', repo)
    startRows()
    await mgr.firstScan
    expect(latest(repo).rows.map((r) => r.id)).toEqual([
      'claude-starting',
      'codex-starting',
      'agy-starting',
      'codex:local:newer',
      'claude-session',
      'codex:local:same-moment',
      'agy:local:same-moment',
      'agy:local:older'
    ])
    expect(latest(repo).rows.map((r) => r.backendId)).toEqual([
      'claude',
      'codex',
      'agy',
      'codex',
      'claude',
      'codex',
      'agy',
      'agy'
    ])
  })

  it('leaves out a starting row of another agent that is not among that agent’s members, and counts it as history', async () => {
    mgr = mixedMgr(
      (ws) =>
        ws === repo ? [otherAgentRow('codex', 'stray-tab', { running: true, pending: true })] : [],
      []
    )
    startRows()
    await mgr.firstScan
    expect(latest(repo).rows).toEqual([])
    expect(latest(repo).workspace.hasHistory).toBe(true)
    expect(latest(plain).workspace.hasHistory).toBe(false)
  })

  it('says a workspace has history when another agent knows a session there that is neither a member nor running, and knows which workspace that session is in', async () => {
    mgr = mixedMgr(
      (ws) =>
        ws === repo
          ? [otherAgentRow('agy', 'agy:local:kept'), otherAgentRow('agy', 'agy:local:past')]
          : [],
      ['agy:local:kept']
    )
    startRows()
    await mgr.firstScan
    expect(latest(repo).rows.map((r) => r.id)).toEqual(['agy:local:kept'])
    expect(latest(repo).workspace.hasHistory).toBe(true)
    expect(mgr.workspaceOf('agy:local:past')).toBe(repo)
    expect(mgr.workspaceOf('agy:local:kept')).toBe(repo)
    expect(mgr.workspaceOf('agy:local:unknown')).toBeUndefined()
  })

  it('shows another agent’s session as running when the machine of a remote workspace reports it alive, member or not', async () => {
    layout.workspaces = [{ path: RKEY }]
    mgr = mixedMgr(
      (ws) =>
        ws === RKEY
          ? [
              otherAgentRow('agy', 'on-the-machine', { cwd: RKEY }),
              otherAgentRow('agy', 'stopped', { cwd: RKEY })
            ]
          : [],
      [],
      { remoteRunning: () => new Set(['on-the-machine']) }
    )
    startRows()
    await mgr.firstScan
    expect(latest(RKEY).rows.map((r) => [r.id, r.running])).toEqual([['on-the-machine', true]])
  })

  it('gives another agent’s row in a remote workspace the folder as a path on the machine, as a Claude Code row has, so Copy path reads machine:/path', async () => {
    layout.workspaces = [{ path: RKEY }]
    mgr = mixedMgr(
      (ws) => (ws === RKEY ? [otherAgentRow('codex', 'on-the-machine', { cwd: RKEY })] : []),
      ['on-the-machine']
    )
    startRows()
    await mgr.firstScan
    expect(latest(RKEY).rows.map((r) => [r.id, r.revealDir])).toEqual([
      ['on-the-machine', '/home/koh/api']
    ])
  })
})

// CC§2
describe('WorkspaceManager: a running session that moved', () => {
  let live: Map<string, LiveSession>

  function writeBoundJsonl(cwd: string, id: string, wtPath: string): void {
    const dir = path.join(projectsRoot, encodeCwd(cwd))
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, id + '.jsonl'),
      JSON.stringify({ type: 'user', cwd, timestamp: '2026-09-10T11:00:00.000Z', sessionId: id }) +
        '\n' +
        JSON.stringify({
          type: 'worktree-state',
          sessionId: id,
          worktreeSession: {
            originalCwd: cwd,
            worktreePath: wtPath,
            worktreeName: path.basename(wtPath),
            worktreeBranch: 'worktree-' + path.basename(wtPath),
            originalHeadCommit: 'abc123'
          }
        }) +
        '\n'
    )
  }

  function liveMgr(extra: Record<string, unknown> = {}): WorkspaceManager {
    return remoteMgr({ liveSessions: () => live, ...extra })
  }

  beforeEach(() => {
    live = new Map()
  })

  // CC§3
  it('takes the live worktree of a session claude moved, and leaves the others (a resumed, unmoved one included) alone', async () => {
    const wt = path.join(repo, '.claude', 'worktrees', 'eng')
    fs.mkdirSync(wt, { recursive: true })
    writeBoundJsonl(repo, 'left-1', wt)
    writeBoundJsonl(repo, 'in-1', wt)
    writeBoundJsonl(repo, 'resumed-1', wt)
    layout = {
      ...layout,
      workspaces: [{ path: repo }],
      members: ['left-1', 'in-1', 'resumed-1'],
      panels: { 'left-1': SEEDED, 'in-1': SEEDED, 'resumed-1': SEEDED }
    }
    bindings.set('left-1', 'tab-a')
    bindings.set('in-1', 'tab-b')
    bindings.set('resumed-1', 'tab-c')
    live.set('left-1', { treeRoot: repo, relocated: true })
    live.set('in-1', { treeRoot: wt, worktree: 'eng', relocated: true })
    live.set('resumed-1', { treeRoot: repo })
    mgr = liveMgr()
    startRows()
    await eventually(() => expect(latest(repo).rows.length).toBe(3))
    const rows = latest(repo).rows
    expect(rows.find((r) => r.id === 'left-1')).toMatchObject({ worktree: 'main', revealDir: repo })
    expect(rows.find((r) => r.id === 'in-1')).toMatchObject({ worktree: 'eng', revealDir: wt })
    expect(rows.find((r) => r.id === 'resumed-1')).toMatchObject({ worktree: 'eng' })
  })

  it('moves a row to where its session went as soon as the session list says so, with no rescan and no listing of the transcripts; and sends nothing while no session moved', async () => {
    const PAST_RESCAN_DEBOUNCE_AND_FS_EVENT_LATENCY_MS = 1000
    const settle = (): Promise<void> =>
      new Promise((r) => setTimeout(r, PAST_RESCAN_DEBOUNCE_AND_FS_EVENT_LATENCY_MS))
    const wt = path.join(repo, '.claude', 'worktrees', 'eng')
    fs.mkdirSync(wt, { recursive: true })
    writeJsonl(repo, 'moving')
    layout = {
      ...layout,
      workspaces: [{ path: repo }],
      members: ['moving'],
      panels: { moving: SEEDED }
    }
    bindings.set('moving', 'tab-m')
    live.set('moving', { treeRoot: repo })
    mgr = liveMgr()
    startRows()
    await eventually(() => expect(latest(repo).rows.length).toBe(1))
    expect(latest(repo).rows[0]).toMatchObject({ worktree: 'main', revealDir: repo })
    await settle()
    mgr.sessionsChanged()

    const before = pushed.length
    mgr.sessionsChanged()
    expect(pushed.length).toBe(before)

    const listed = vi.spyOn(fs.promises, 'readdir')
    listed.mockClear()
    live.set('moving', { treeRoot: wt, worktree: 'eng', relocated: true })
    mgr.sessionsChanged()
    expect(pushed.length).toBe(before + 1)
    expect(latest(repo).rows[0]).toMatchObject({ worktree: 'eng', revealDir: wt })
    await settle()
    expect(pushed.length).toBe(before + 1)
    expect(listed).not.toHaveBeenCalled()
    listed.mockRestore()
  })

  it('sends nothing when the session list changes while no session is running, before the first rows too', async () => {
    writeJsonl(repo, 'cold')
    own('cold')
    mgr = liveMgr()
    mgr.sessionsChanged()
    expect(pushed).toEqual([])
    startRows()
    await mgr.firstScan
    const before = pushed.length
    mgr.sessionsChanged()
    expect(pushed.length).toBe(before)
  })

  it('a copy that runs in the background is shown under the session it was made from, with what it does and asks; a change of that alone reaches the row with no rescan', async () => {
    writeJsonl(repo, 'window')
    writeJsonl(repo, 'copy')
    own('window', 'copy')
    layout = { ...layout, workspaces: [{ path: repo }] }
    mgr = liveMgr()
    let inBackground: InBackground | undefined = { status: 'working' }
    const itsWhereNow = claude.whereNow.bind(claude)
    vi.spyOn(claude, 'whereNow').mockImplementation(() => {
      const where = itsWhereNow()
      return (r) => ({ ...where(r), ...(r.id === 'copy' && { parentId: 'window', inBackground }) })
    })
    vi.spyOn(claude, 'liveKey').mockImplementation(() => JSON.stringify(inBackground) ?? '')
    startRows()
    await mgr.firstScan
    const copy = (): SessionRow | undefined => latest(repo).rows.find((r) => r.id === 'copy')
    expect(copy()).toMatchObject({ parentId: 'window', inBackground, running: false })
    expect(latest(repo).rows.find((r) => r.id === 'window')?.inBackground).toBeUndefined()

    mgr.sessionsChanged()
    const listed = vi.spyOn(fs.promises, 'readdir')
    for (const next of [{ status: 'approval', asks: 'Bash: npm test' }, undefined] as const) {
      inBackground = next
      mgr.sessionsChanged()
      expect(copy()?.inBackground).toEqual(next)
      expect(copy()?.parentId).toBe('window')
    }
    expect(listed).not.toHaveBeenCalled()
    listed.mockRestore()
  })

  it('a copy that runs in the background with no tab counts as a running session when its workspace is removed; once that is confirmed every running copy in it is stopped, one with a tab too, and none of another workspace', async () => {
    const other = path.join(root, 'other')
    fs.mkdirSync(other)
    for (const id of ['no-tab', 'in-a-tab', 'already-stopped']) writeJsonl(repo, id)
    writeJsonl(other, 'elsewhere')
    own('no-tab', 'in-a-tab', 'already-stopped', 'elsewhere')
    layout = { ...layout, workspaces: [{ path: repo }, { path: other }] }
    bindings.set('in-a-tab', 'tab-1')
    const stoppedCopies: string[] = []
    const killed: string[] = []
    mgr = liveMgr({
      stopInBackground: (id: string) => stoppedCopies.push(id),
      killTab: (tabId: string) => killed.push(tabId)
    })
    const itsWhereNow = claude.whereNow.bind(claude)
    vi.spyOn(claude, 'whereNow').mockImplementation(() => {
      const where = itsWhereNow()
      const runs = (id: string): boolean => id !== 'already-stopped'
      return (r) => ({ ...where(r), ...(runs(r.id) && { inBackground: { status: 'waiting' } }) })
    })
    startRows()
    await mgr.firstScan
    expect(latest(other).rows.map((r) => r.id)).toEqual(['elsewhere'])

    expect(mgr.remove(repo)).toEqual({ running: 2, jobs: 0, removed: false })
    expect(stoppedCopies).toEqual([])
    mgr.removeConfirmed(repo)
    expect(stoppedCopies.sort()).toEqual(['in-a-tab', 'no-tab'])
    expect(killed).toEqual(['tab-1'])
    expect(layout.workspaces.map((w) => w.path)).toEqual([other])
  })

  it('hands back no folder for a RUNNING session whose folder was removed under it', async () => {
    const gone = path.join(repo, '.claude', 'worktrees', 'pulled')
    writeJsonl(repo, 'live-2')
    layout = {
      ...layout,
      workspaces: [{ path: repo }],
      members: ['live-2'],
      panels: { 'live-2': SEEDED }
    }
    bindings.set('live-2', 'tab-z')
    live.set('live-2', { treeRoot: gone, worktree: 'pulled', relocated: true })
    mgr = liveMgr()
    startRows()
    await eventually(() => expect(latest(repo).rows.length).toBe(1))
    expect(latest(repo).rows[0]).toMatchObject({ worktree: 'pulled' })
    expect(latest(repo).rows[0].revealDir).toBeUndefined()
  })

  it('a cold row keeps what its bucket says, and points at that folder', async () => {
    writeJsonl(repo, 'cold-1')
    layout = {
      ...layout,
      workspaces: [{ path: repo }],
      members: ['cold-1'],
      panels: { 'cold-1': SEEDED }
    }
    mgr = liveMgr()
    startRows()
    await eventually(() => expect(latest(repo).rows.length).toBe(1))
    expect(latest(repo).rows[0]).toMatchObject({
      worktree: 'main',
      revealDir: repo,
      running: false
    })
  })

  // CC§4
  it('a stopped session that left its worktree is back on main, resumable from the root, even with the worktree gone', async () => {
    const wt = path.join(repo, '.claude', 'worktrees', 'gone')
    const dir = path.join(projectsRoot, encodeCwd(repo))
    const id = 'exited-1'
    fs.mkdirSync(dir, { recursive: true })
    const records = [
      { type: 'user', cwd: wt, timestamp: '2026-09-10T11:00:00.000Z', sessionId: id },
      {
        type: 'worktree-state',
        sessionId: id,
        worktreeSession: {
          originalCwd: repo,
          worktreePath: wt,
          worktreeName: 'gone',
          worktreeBranch: 'worktree-gone',
          originalHeadCommit: 'abc123'
        }
      },
      { type: 'relocated', sessionId: id, relocatedCwd: repo },
      { type: 'worktree-state', worktreeSession: null, sessionId: id }
    ]
    fs.writeFileSync(
      path.join(dir, id + '.jsonl'),
      records.map((r) => JSON.stringify(r)).join('\n') + '\n'
    )
    layout = { ...layout, workspaces: [{ path: repo }], members: [id], panels: { [id]: SEEDED } }
    mgr = liveMgr()
    startRows()
    await eventually(() => expect(latest(repo).rows.length).toBe(1))
    const row = latest(repo).rows[0]
    expect(row).toMatchObject({ worktree: 'main', cwd: repo, invalidCwd: false })
    expect(row.worktreeState).toBeUndefined()
  })

  // CC§4
  it('a session that left its worktree is listed at the root even when more than 64 KB of records follow the leaving record', async () => {
    const wt = path.join(repo, '.claude', 'worktrees', 'left-far')
    const dir = path.join(projectsRoot, encodeCwd(repo))
    const id = 'exited-far'
    fs.mkdirSync(dir, { recursive: true })
    const records = [
      { type: 'user', cwd: wt, timestamp: '2026-10-15T11:00:00.000Z', sessionId: id },
      {
        type: 'worktree-state',
        sessionId: id,
        worktreeSession: {
          originalCwd: repo,
          worktreePath: wt,
          worktreeName: 'left-far',
          worktreeBranch: 'worktree-left-far',
          originalHeadCommit: 'abc123'
        }
      },
      { type: 'relocated', sessionId: id, relocatedCwd: repo },
      { type: 'worktree-state', worktreeSession: null, sessionId: id },
      ...Array.from({ length: 100 }, () => ({
        type: 'api-request-blob',
        sessionId: id,
        blob: 'x'.repeat(1000)
      }))
    ]
    fs.writeFileSync(
      path.join(dir, id + '.jsonl'),
      records.map((r) => JSON.stringify(r)).join('\n') + '\n'
    )
    layout = { ...layout, workspaces: [{ path: repo }], members: [id], panels: { [id]: SEEDED } }
    mgr = liveMgr()
    startRows()
    await eventually(() => expect(latest(repo).rows.length).toBe(1))
    const row = latest(repo).rows[0]
    expect(row).toMatchObject({ worktree: 'main', cwd: repo })
    expect(row.worktreeState).toBeUndefined()
  })

  it('hands back no folder when the one it would open is gone (the menu item greys)', async () => {
    const { repoDir, wtDir } = gitRepoWithWorktree('vanished')
    writeJsonl(wtDir, 'wt-1')
    execFileSync('git', ['-C', repoDir, 'worktree', 'remove', wtDir], { stdio: 'ignore' })
    layout = {
      ...layout,
      workspaces: [{ path: repoDir }],
      members: ['wt-1'],
      panels: { 'wt-1': SEEDED }
    }
    mgr = liveMgr()
    startRows()
    await eventually(() => expect(latest(repoDir).rows.length).toBe(1))
    expect(latest(repoDir).rows[0]).toMatchObject({ worktree: 'vanished', invalidCwd: true })
    expect(latest(repoDir).rows[0].revealDir).toBeUndefined()
  })

  it('leaves a remote row alone: its worktree is the machine’s to know', async () => {
    const wtPath = `${RPATH}/.claude/worktrees/feature`
    writeMirrorJsonl('wt1', wtPath)
    layout = {
      ...layout,
      workspaces: [{ path: RKEY }],
      members: ['wt1'],
      panels: { wt1: SEEDED }
    }
    live.set('wt1', { treeRoot: wtPath, remote: true })
    mgr = liveMgr({
      remoteRunning: () => new Set(['wt1']),
      remoteConnected: () => true,
      remoteGit: () => ({
        isGit: true,
        worktrees: [{ dir: RPATH }, { dir: wtPath, branch: 'worktree-feature' }]
      })
    })
    startRows()
    await eventually(() => expect(latest(RKEY).rows.length).toBe(1))
    expect(latest(RKEY).rows[0]).toMatchObject({ worktree: 'feature', revealDir: wtPath })
  })
})
