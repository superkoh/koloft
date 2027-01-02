import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { rowsOfEveryAgent } from '../../../../src/core/agent/sessionRows'
import { rowsKeptInMemory } from '../../../../src/agents/kit/main/rowsKeptInMemory'
import { BackgroundCopies } from '../../../../src/agents/claude/main/backgroundCopies'
import { BACKGROUND_COPY_LINE } from '../../../../src/agents/claude/main/claudeSessionRegistry'
import { StartedSessions } from '../../../../src/plugins/sessions/main/startedSessions'
import { WorkspaceManager } from '../../../../src/plugins/sessions/main/workspaces'
import { sessionTree, type RowNode } from '../../../../src/renderer/src/sessionRows'
import { identityOf, keyOfLocalSession, SESSION_BACKENDS } from '@shared/sessionBackend'
import type { LayoutV6, SessionRow, WorkspaceRows } from '@shared/types'

const MACHINE = 'devbox'
const BUTLER = 'the-butler'
const tabOf = (id: string): string => `tab-of-${id}`

type Link = 'started' | 'forked' | 'typed'
type Chain = [top: string, ...below: [Link, string][]]
type Nested = { [id: string]: Nested }

const nested = (ids: string[]): Nested =>
  ids.reduceRight<Nested>((below, id) => ({ [id]: below }), {})
const asShown = (nodes: RowNode<SessionRow>[]): Nested =>
  Object.fromEntries(nodes.map(({ row, children }) => [row.id, asShown(children)]))

let root: string
let listed: Set<string>
let jobs: Map<string, object>
let sidebar: ReturnType<typeof koloft>

function koloft() {
  let shown: WorkspaceRows[] = []
  const sessionInTab = new Map<string, string>()
  const started = new StartedSessions(() => path.join(root, 'started-sessions.json'))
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
      rows: () =>
        mine().map((s) => ({
          id: s,
          title: s,
          cwd: root,
          worktree: 'main',
          running: false,
          invalidCwd: false,
          mtime: 1
        })),
      members: () => new Set(mine()),
      localHistoryFolders: async () => []
    })
    if (id === 'claude') rows.whereNow = () => (row) => copies.rowOf(row.id)
    return { id, rows }
  })
  let layout: LayoutV6 = {
    version: 6,
    workspaces: [{ path: root }],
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
    aboveWhenRemoved: (id) => started.aboveWhenRemoved(id)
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
        started.bound(tabOf(id), id)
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
      started.bound(tabOf(id), id)
      listed.delete(id)
      copies.carriedOn(id, next)
      started.carriedOn(id, next)
      listed.add(next)
      started.bound(tabOf(id), next)
    },
    tabGoesOnIn(id: string, next: string, branched = false): void {
      started.bound(tabOf(id), id)
      listed.add(next)
      started.bound(tabOf(id), next, branched)
    },
    isListedAgain: (id: string): void => void listed.add(id),
    itsTabBinds: (id: string): void => started.bound(tabOf(id), id),
    shownNow: (): SessionRow[] => shown[0].rows,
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
      return shown[0].rows
    }
  }
}

const tree = async (): Promise<Nested> => asShown(sessionTree(await sidebar.rows()))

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
    sidebar.closesForGood(id, () =>
      expect(asShown(sessionTree(sidebar.shownNow()))).toEqual(nowShown)
    ),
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

it('a task typed in a session Assist started is not marked as started by Assist once that session is removed', async () => {
  sidebar.links('started', BUTLER, 'S')
  sidebar.links('typed', 'S', 'T')
  expect((await sidebar.rows()).find((r) => r.id === 'S')?.parentId).toBe(BUTLER)
  sidebar.removes('S')
  const [task] = await sidebar.rows()
  expect(task.id).toBe('T')
  expect(task.parentId).not.toBe(BUTLER)
})
