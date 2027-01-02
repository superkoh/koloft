import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { rowsOfEveryAgent } from '../../../../src/core/agent/sessionRows'
import { rowsKeptInMemory } from '../../../../src/agents/kit/main/rowsKeptInMemory'
import { BackgroundCopies } from '../../../../src/agents/claude/main/backgroundCopies'
import { BACKGROUND_COPY_LINE } from '../../../../src/agents/claude/main/claudeSessionRegistry'
import { EndedSessions } from '../../../../src/plugins/sessions/main/endedSessions'
import { StartedSessions } from '../../../../src/plugins/sessions/main/startedSessions'
import { WorkspaceManager } from '../../../../src/plugins/sessions/main/workspaces'
import { sessionTree, shownRows, type RowNode } from '../../../../src/renderer/src/sessionRows'
import { identityOf, keyOfLocalSession, SESSION_BACKENDS } from '@shared/sessionBackend'
import type { LayoutV6, SessionRow, WorkspaceRows } from '@shared/types'

const MACHINE = 'devbox'
const BUTLER = 'the-butler'
const TAB_OF = 'tab-of-'
const tabOf = (id: string): string => TAB_OF + id

type Link = 'started' | 'forked' | 'typed'
type Chain = [top: string, ...below: [Link, string][]]
type Nested = { [id: string]: Nested }

const nested = (ids: string[]): Nested =>
  ids.reduceRight<Nested>((below, id) => ({ [id]: below }), {})
const asShown = (nodes: RowNode<SessionRow>[]): Nested =>
  Object.fromEntries(nodes.map(({ row, children }) => [row.id, asShown(children)]))

type EndedTab = Parameters<typeof shownRows>[0]['tabs'][number]

let root: string
let otherWorkspace: string
let inTheOtherWorkspace: Set<string>
let listed: Set<string>
let jobs: Map<string, object>
let sidebar: ReturnType<typeof koloft>

function koloft() {
  let shown: WorkspaceRows[] = []
  let endedTabs: EndedTab[] = []
  const sessionInTab = new Map<string, string>()
  const started = new StartedSessions(() => path.join(root, 'started-sessions.json'))
  const ended = new EndedSessions()
  const copies = new BackgroundCopies({
    parentsFile: () => path.join(root, 'background-copies.json'),
    sessionInTab: (tabId) => sessionInTab.get(tabId),
    mayShow: (id, parentId) => listed.has(id) || listed.has(parentId),
    joined: () => false,
    adopt: (ids) => ids.forEach((id) => listed.add(id)),
    tabOf: () => undefined,
    titleOf: () => undefined,
    tell: () => {},
    worksIn: () => {},
    restsIn: () => {},
    startedOver: () => {},
    changed: () => {}
  })
  const agents = SESSION_BACKENDS.map((id) => {
    const mine = (): string[] => [...listed].filter((s) => identityOf(s)?.backendId === id)
    const rows = rowsKeptInMemory({
      rows: (workspace) =>
        mine()
          .filter((s) => (inTheOtherWorkspace.has(s) ? otherWorkspace : root) === workspace)
          .map((s) => ({
            id: s,
            title: s,
            cwd: workspace,
            worktree: 'main',
            running: false,
            invalidCwd: false,
            mtime: 1,
            pending: s.startsWith(TAB_OF)
          })),
      members: () => new Set(mine()),
      localHistoryFolders: async () => []
    })
    if (id === 'claude') rows.whereNow = () => (row) => copies.rowOf(row.id)
    return { id, rows }
  })
  let layout: LayoutV6 = {
    version: 6,
    workspaces: [{ path: root }, { path: otherWorkspace }],
    workbench: { defaultOpen: false },
    members: [],
    panels: {}
  }
  const manager = new WorkspaceManager({
    agents: rowsOfEveryAgent(() => agents),
    loadLayout: () => layout,
    saveLayout: (next) => (layout = next),
    projectInfo: () => ({ root, treeRoot: root }),
    runningBindings: () => new Map(),
    killTab: () => {},
    pushRows: (rows) => (shown = rows),
    hiddenRow: (id) => id === BUTLER,
    parentOf: (id) => started.aboveInTheList(id),
    aboveWhenRemoved: (id) => started.aboveWhenRemoved(id),
    tabStartingOver: (id) => started.tabStartingOver(id),
    rowsOfEndedTabs: () => [...ended.sessionIds(), ...started.tabsStartingOver()]
  })
  const look = (): void =>
    copies.heardFromMachine(
      MACHINE,
      [...jobs].map(([id, state]) => {
        const entry = { jobId: `job-${id}`, sessionId: id, cwd: root, procStart: 'x' }
        return `${BACKGROUND_COPY_LINE}x\t${JSON.stringify(entry)}\t${JSON.stringify(state)}`
      })
    )

  function stops(id: string): void {
    jobs.delete(id)
    look()
  }

  function binds(tabId: string, id: string, branched = false): void {
    ended.runsAgain(id)
    ended.tabClosed(tabId)
    started.bound(tabId, id, branched)
  }

  const onScreen = (): WorkspaceRows[] =>
    shownRows({ workspaceRows: shown, claimedWorkspaces: [], tabs: endedTabs }).workspaceRows

  function takeEndedTabOffTheWindow(id: string): void {
    endedTabs = endedTabs.filter((tab) => tab.id !== tabOf(id))
  }

  function endWithItsRowKept(rowId: string, tab: Pick<EndedTab, 'id' | 'sessionId'>): void {
    const at = shown.find((w) => w.rows.some((r) => r.id === rowId))!
    const row = at.rows.find((r) => r.id === rowId)!
    if (tab.sessionId) ended.endedUnexpectedly(tab.sessionId, tab.id)
    endedTabs.push({ ...tab, title: rowId, ended: { row, wsPath: at.workspace.path } })
    listed.delete(rowId)
  }

  function archive(id: string): void {
    stops(id)
    const rowAbove = manager.linkedTo(id)
    listed.delete(id)
    copies.forget(id)
    started.forget(id, rowAbove)
  }
  return {
    started,
    dispose: () => manager.dispose(),
    links(link: Link, parent: string, id: string): void {
      sessionInTab.set(tabOf(parent), parent)
      if (link === 'started') {
        stops(parent)
        started.started(tabOf(id), parent)
        binds(tabOf(id), id)
        listed.add(id)
        return
      }
      const typed = {
        template: 'claude',
        originCwd: root,
        respawnFlags: ['--settings', `/hooks/${tabOf(parent)}.json`]
      }
      jobs.set(id, link === 'forked' ? { forkParentSessionId: parent } : typed)
      look()
    },
    clears(id: string, next: string): void {
      binds(tabOf(id), id)
      listed.delete(id)
      copies.carriedOn(id, next)
      started.carriedOn(id, next)
      listed.add(next)
      binds(tabOf(id), next)
    },
    tabGoesOnIn(id: string, next: string, branched = false): void {
      binds(tabOf(id), id)
      listed.add(next)
      binds(tabOf(id), next, branched)
    },
    isListedAgain: (id: string): void => void listed.add(id),
    itsTabBinds: (id: string): void => binds(tabOf(id), id),
    drawn: (): Nested =>
      Object.assign({}, ...onScreen().map(({ rows }) => asShown(sessionTree(rows)))),
    diesWithNothingSaved: (id: string): void =>
      endWithItsRowKept(id, { id: tabOf(id), sessionId: id }),
    diesBeforeItStarted: (id: string): void => endWithItsRowKept(tabOf(id), { id: tabOf(id) }),
    closesTheEndedTabOf(id: string): void {
      takeEndedTabOffTheWindow(id)
      ended.tabClosed(tabOf(id))
    },
    theWindowReloads: (): void => void (endedTabs = []),
    listsTheStartingTabOf: (id: string): void => void listed.add(tabOf(id)),
    startAgain(id: string, next: string): void {
      takeEndedTabOffTheWindow(id)
      listed.add(tabOf(next))
      started.moved(tabOf(id), tabOf(next))
      ended.moved(tabOf(id), tabOf(next))
      manager.restampLive()
    },
    hasStarted(id: string): void {
      listed.delete(tabOf(id))
      listed.add(id)
      binds(tabOf(id), id)
    },
    removes: archive,
    closesForGood(id: string, whileClosing: () => void): void {
      manager.hideWhileClosing(id)
      whileClosing()
      archive(id)
      manager.closingEnded(id)
    },
    ends(id: string): void {
      stops(id)
      listed.delete(id)
    },
    async rows(): Promise<SessionRow[]> {
      look()
      const scanned = manager.whenScanned()
      vi.runOnlyPendingTimers()
      await scanned
      return onScreen().flatMap((w) => w.rows)
    }
  }
}

async function tree(): Promise<Nested> {
  await sidebar.rows()
  return sidebar.drawn()
}

async function treeAfterARestart(): Promise<Nested> {
  sidebar.dispose()
  sidebar = koloft()
  return tree()
}

async function build([top, ...below]: Chain): Promise<string[]> {
  listed.add(top)
  const ids = [top]
  for (const [link, id] of below) {
    sidebar.links(link, ids[ids.length - 1], id)
    ids.push(id)
  }
  expect(await tree()).toEqual(nested(ids))
  return ids
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-rows-up-')))
  otherWorkspace = fs.mkdtempSync(path.join(root, 'other-'))
  inTheOtherWorkspace = new Set()
  listed = new Set()
  jobs = new Map()
  sidebar = koloft()
})

afterEach(() => {
  sidebar.dispose()
  vi.useRealTimers()
  fs.rmSync(root, { recursive: true, force: true })
})

const MIXED: Chain[] = [
  ['A', ['started', 'B'], ['typed', 'C'], ['started', 'D']],
  ['A', ['forked', 'B'], ['started', 'C'], ['typed', 'D']]
]
const ORDERS = {
  'first B then C': [['B'], ['C'], ['A']],
  'first C then B': [['C'], ['B'], ['A']],
  'B and right after it C': [['B', 'C'], ['A']],
  'C and right after it B': [['C', 'B'], ['A']]
}
const LEAVES: Record<string, (id: string, nowShown: Nested) => void> = {
  'taken off with Remove from list': (id) => sidebar.removes(id),
  'closed for good': (id, nowShown) =>
    sidebar.closesForGood(id, () => expect(sidebar.drawn()).toEqual(nowShown)),
  'gone because it ended itself with /exit': (id) => sidebar.ends(id)
}

it.each(
  Object.keys(LEAVES).flatMap((how) =>
    MIXED.flatMap((chain) =>
      Object.entries(ORDERS).map(([when, order]) => ({
        how,
        when,
        chain,
        order,
        links: chain.slice(1).join(' > ')
      }))
    )
  )
)(
  'in a chain of four, A > $links, what sat under a row $how moves under the next one up at once, $when, and stays there once Koloft was started again; it is at the top level only when A is gone too',
  async ({ how, chain, order }) => {
    let left = await build(chain)
    for (const beforeTheNextLook of order) {
      for (const id of beforeTheNextLook) {
        left = left.filter((other) => other !== id)
        LEAVES[how](id, nested(left))
      }
      expect(await tree()).toEqual(nested(left))
      expect(await treeAfterARestart()).toEqual(nested(left))
    }
  }
)

it.each(SESSION_BACKENDS)(
  'a task that moved up under a %s session stays under it when /clear gives that session a new id, also once Koloft was started again',
  async (backend) => {
    const [top, afterClear] = ['top', 'top-after-clear'].map((id) => keyOfLocalSession(backend, id))
    await build([top, ['started', 'S'], ['typed', 'T']])
    sidebar.removes('S')
    expect(await tree()).toEqual(nested([top, 'T']))
    sidebar.clears(top, afterClear)
    expect(await tree()).toEqual(nested([afterClear, 'T']))
    expect(await treeAfterARestart()).toEqual(nested([afterClear, 'T']))
  }
)

it.each<Link>(['typed', 'forked'])(
  'a session with koloft session new still belongs to the one that started it once both moved up, and the %s one it moved up with does not become started by the session above; nor does the first once that one is removed too, though it then sits under the session above, also after its own /clear and once Koloft was started again',
  async (link) => {
    await build(['A', ['started', 'S'], [link, 'T'], ['started', 'K']])
    sidebar.removes('S')
    expect(await treeAfterARestart()).toEqual(nested(['A', 'T', 'K']))
    const startedBy = (id: string, caller: string): boolean =>
      sidebar.started.startedBy({ sessionId: id }, { sessionId: caller })
    const startedByNobody = (id: string): void => {
      expect(sidebar.started.startersOf({ sessionId: id })).toEqual([])
      expect(startedBy(id, 'A')).toBe(false)
    }
    startedByNobody('T')
    expect(startedBy('K', 'T')).toBe(true)

    sidebar.removes('T')
    expect(await treeAfterARestart()).toEqual(nested(['A', 'K']))
    startedByNobody('K')
    sidebar.clears('K', 'K-after-clear')
    expect(await tree()).toEqual(nested(['A', 'K-after-clear']))
    expect(await treeAfterARestart()).toEqual(nested(['A', 'K-after-clear']))
    startedByNobody('K-after-clear')
  }
)

it.each(['/resume', '/branch'])(
  'what moved up under a session stays under it when %s takes its tab to another conversation, like a task typed in that session itself; and a session that moved up keeps its place when /resume in its own tab opens another one, which stands at the top level; also once Koloft was started again',
  async (typed) => {
    listed.add('A')
    sidebar.links('typed', 'A', 'typed in A')
    sidebar.links('started', 'A', 'S')
    sidebar.links('typed', 'S', 'T')
    sidebar.links('forked', 'A', 'C')
    sidebar.links('started', 'C', 'K')
    sidebar.removes('S')
    sidebar.removes('C')
    const A = { 'typed in A': {}, T: {}, K: {} }
    expect(await tree()).toEqual({ A })

    sidebar.tabGoesOnIn('A', 'opened in the tab of A', typed === '/branch')
    expect(await tree()).toEqual({ A, 'opened in the tab of A': {} })
    sidebar.tabGoesOnIn('K', 'opened in the tab of K')
    const after = { A, 'opened in the tab of A': {}, 'opened in the tab of K': {} }
    expect(await tree()).toEqual(after)
    expect(await treeAfterARestart()).toEqual(after)
  }
)

it('when /resume opens another conversation in the tab of a session that was started again and had nothing saved, a task typed in it before it died sits under the session above, not at the top level, also once Koloft was started again', async () => {
  await build(['A', ['started', 'S'], ['typed', 'task']])
  sidebar.diesWithNothingSaved('S')
  sidebar.startAgain('S', 'S2')
  sidebar.hasStarted('S2')
  expect(await tree()).toEqual(nested(['A', 'S2', 'task']))
  sidebar.tabGoesOnIn('S2', 'resumed')
  sidebar.ends('S2')
  expect(await tree()).toEqual({ A: { resumed: {}, task: {} } })
  expect(await treeAfterARestart()).toEqual({ A: { resumed: {}, task: {} } })
})

it('a session removed from the list and brought back with Restore session stands at the top level with the task typed in it, before its tab has started too, and after its /clear and once Koloft was started again', async () => {
  await build(['A', ['started', 'S'], ['typed', 'T']])
  sidebar.removes('S')
  expect(await treeAfterARestart()).toEqual(nested(['A', 'T']))
  sidebar.isListedAgain('S')
  expect(await tree()).toEqual({ A: {}, S: { T: {} } })
  sidebar.itsTabBinds('S')
  expect(await tree()).toEqual({ A: {}, S: { T: {} } })
  sidebar.clears('S', 'S-after-clear')
  const afterItsClear = { A: {}, 'S-after-clear': { T: {} } }
  expect(await tree()).toEqual(afterItsClear)
  expect(await treeAfterARestart()).toEqual(afterItsClear)
})

it.each([[[]], [['another session']]])(
  'with the ended tabs %j on screen beside it, a session Assist started is still marked as started by Assist, and the task typed in it is not once that session is removed',
  async (ended) => {
    sidebar.links('started', BUTLER, 'S')
    sidebar.links('typed', 'S', 'T')
    ended.forEach((id) => listed.add(id))
    await sidebar.rows()
    ended.forEach(sidebar.diesWithNothingSaved)
    const marks = async (): Promise<Record<string, string | undefined>> =>
      Object.fromEntries((await sidebar.rows()).map((r) => [r.id, r.parentId]))
    expect(await marks()).toMatchObject({ S: BUTLER, T: 'S' })
    sidebar.removes('S')
    const left = await marks()
    expect(Object.keys(left).sort()).toEqual(['T', ...ended])
    expect(left.T).not.toBe(BUTLER)
  }
)

it.each(
  ['S then M', 'M then S'].flatMap((deaths) =>
    ['S then M', 'M then S'].map((closes) => ({ deaths, closes }))
  )
)(
  'in a chain of four, A > S > M > K, each row stays where it is when $deaths die before their first message was saved, as long as their ended tabs are open; as those are closed, $closes, what sat below moves under the next one up, and stays there once Koloft was started again',
  async ({ deaths, closes }) => {
    let left = await build(['A', ['started', 'S'], ['started', 'M'], ['started', 'K']])
    for (const id of deaths.split(' then ')) {
      sidebar.diesWithNothingSaved(id)
      expect(await tree()).toEqual(nested(left))
    }
    for (const id of closes.split(' then ')) {
      sidebar.closesTheEndedTabOf(id)
      left = left.filter((other) => other !== id)
      expect(await tree()).toEqual(nested(left))
    }
    expect(await treeAfterARestart()).toEqual(nested(['A', 'K']))
  }
)

it('when the ended tab of a dead session is in another workspace, or a reload of the window took it away, the session it started sits under the next one up, not at the top level', async () => {
  await build(['A', ['started', 'S'], ['started', 'K']])
  inTheOtherWorkspace.add('elsewhere')
  sidebar.links('started', 'A', 'elsewhere')
  sidebar.links('started', 'elsewhere', 'its own')
  await tree()
  sidebar.diesWithNothingSaved('S')
  sidebar.diesWithNothingSaved('elsewhere')
  expect(await tree()).toEqual({ A: { S: { K: {} }, 'its own': {} }, elsewhere: {} })
  sidebar.theWindowReloads()
  expect(await tree()).toEqual({ A: { K: {}, 'its own': {} } })
})

it.each<{
  chain: Chain
  above: string[]
  below: string[]
  alreadyDead: string[]
  removed: string[]
}>([
  {
    chain: ['A', ['started', 'S'], ['started', 'K']],
    above: ['A'],
    below: ['K'],
    alreadyDead: [],
    removed: []
  },
  { chain: ['S', ['started', 'K']], above: [], below: ['K'], alreadyDead: [], removed: [] },
  {
    chain: ['A', ['started', 'S'], ['typed', 'task']],
    above: ['A'],
    below: ['task'],
    alreadyDead: [],
    removed: []
  },
  { chain: ['S', ['forked', 'copy']], above: [], below: ['copy'], alreadyDead: [], removed: [] },
  {
    chain: ['A', ['started', 'S'], ['started', 'M'], ['started', 'K']],
    above: ['A'],
    below: ['M', 'K'],
    alreadyDead: ['M'],
    removed: []
  },
  {
    chain: ['A', ['started', 'S'], ['started', 'M']],
    above: ['A'],
    below: ['M'],
    alreadyDead: ['M'],
    removed: []
  },
  {
    chain: ['A', ['typed', 'T'], ['started', 'S'], ['started', 'K']],
    above: ['A'],
    below: ['K'],
    alreadyDead: [],
    removed: ['T']
  }
])(
  'Start again on a session that died before its first message was saved, with $above above it and $below below, of which $alreadyDead died before it, and with $removed between them already removed from the list, keeps its own place and what is under it, while it starts, at once also when the list had the row of the new tab first, and once it has started, each time it dies and is started again, and once Koloft was started again',
  async ({ chain, above, below, alreadyDead, removed }) => {
    const around = (id: string): Nested => nested([...above, id, ...below])
    await build(chain)
    removed.forEach(sidebar.removes)
    sidebar.itsTabBinds('S')
    alreadyDead.forEach(sidebar.diesWithNothingSaved)
    for (const [dead, next] of [
      ['S', 'S2'],
      ['S2', 'S3']
    ]) {
      expect(await tree()).toEqual(around(dead))
      sidebar.diesWithNothingSaved(dead)
      expect(await tree()).toEqual(around(dead))
      sidebar.listsTheStartingTabOf(next)
      await tree()
      sidebar.startAgain(dead, next)
      expect(sidebar.drawn()).toEqual(around(tabOf(next)))
      expect(await tree()).toEqual(around(tabOf(next)))
      sidebar.hasStarted(next)
      expect(await tree()).toEqual(around(next))
    }
    expect(await treeAfterARestart()).toEqual(
      nested([...above, 'S3', ...below.filter((id) => !alreadyDead.includes(id))])
    )
  }
)

it.each([
  { chain: 'A > S > K', cleared: 'A', dead: 'S' },
  { chain: 'A > S', cleared: 'A', dead: 'S' },
  { chain: 'A > S > M', cleared: 'S', dead: 'M' }
])(
  'in $chain, where $dead is dead with nothing saved, the ended row of $dead stays under $cleared with what is below it when /clear gives $cleared a new id, and once that tab is closed what was below moves under the next one up',
  async ({ chain, cleared, dead }) => {
    const [top, ...below] = chain.split(' > ')
    const ids = await build([top, ...below.map((id): [Link, string] => ['started', id])])
    const now = ids.map((id) => (id === cleared ? 'after-clear' : id))
    sidebar.diesWithNothingSaved(dead)
    sidebar.clears(cleared, 'after-clear')
    expect(await tree()).toEqual(nested(now))
    sidebar.closesTheEndedTabOf(dead)
    expect(await tree()).toEqual(nested(now.filter((id) => id !== dead)))
  }
)

it('when Start again fails before the new session has begun, the row of that tab keeps the session under it, also when the session above gets a new id by /clear and when it is started once more; once that tab is closed instead, the session moves under the next one up', async () => {
  await build(['A', ['started', 'S'], ['started', 'K']])
  sidebar.diesWithNothingSaved('S')
  sidebar.startAgain('S', 'S2')
  expect(await tree()).toEqual(nested(['A', tabOf('S2'), 'K']))
  sidebar.diesBeforeItStarted('S2')
  expect(await tree()).toEqual(nested(['A', tabOf('S2'), 'K']))
  sidebar.clears('A', 'after-clear')
  expect(await tree()).toEqual(nested(['after-clear', tabOf('S2'), 'K']))
  sidebar.startAgain('S2', 'S3')
  expect(await tree()).toEqual(nested(['after-clear', tabOf('S3'), 'K']))
  sidebar.diesBeforeItStarted('S3')
  sidebar.closesTheEndedTabOf('S3')
  expect(await tree()).toEqual(nested(['after-clear', 'K']))
})
