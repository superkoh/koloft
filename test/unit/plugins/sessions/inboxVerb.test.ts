import { describe, expect, it } from 'vitest'
import type { SessionInfo, WorkspaceRows } from '../../../../src/shared/types'
import { EXIT_USAGE, type AgentCaller } from '../../../../src/core/command'
import { Inbox } from '../../../../src/plugins/inbox/main/inbox'
import {
  KOLOFT_INBOX_SOURCE,
  encodeWorkspaceKey,
  inboxVerb
} from '../../../../src/plugins/sessions/main/inboxVerb'

const WS_A = '/Users/me/ws-a'
const WS_B = '/Users/me/ws-b'
const WS_REMOTE = 'ssh://devbox/home/me/app'

function callerIn(opts: {
  tabId: string
  sessionId: string
  cwd: string
  treeRoot?: string
}): AgentCaller {
  return {
    tabId: opts.tabId,
    cwd: opts.cwd,
    session: {
      sessionId: opts.sessionId,
      tabId: opts.tabId,
      backendId: 'claude',
      alive: true,
      title: 'Test',
      cwd: opts.cwd,
      treeRoot: opts.treeRoot ?? opts.cwd,
      status: 'working'
    } as SessionInfo
  }
}

function makeHarness(
  sidebar: WorkspaceRows[],
  sessions: SessionInfo[],
  workspaceByTab: Record<string, string> = {}
) {
  let now = 1_000_000
  const inbox = new Inbox({
    now: () => now,
    startSession: async (req) => ({ ok: true, sessionRef: 'tab-new', title: req.name ?? 'New' }),
    notifyHighCard: () => {},
    changed: () => {}
  })
  const handle = inbox.register(KOLOFT_INBOX_SOURCE)
  const verb = inboxVerb({
    handle: () => handle,
    workspaceOf: (tabId) => workspaceByTab[tabId],
    sidebar: () => sidebar,
    allSessions: () => sessions
  })
  return {
    inbox,
    handle,
    verb,
    advance: (ms: number) => {
      now += ms
    }
  }
}

function wsRows(wsPath: string, ids: string[]): WorkspaceRows {
  return {
    workspace: { path: wsPath, isGit: true, missing: false },
    rows: ids.map((id) => ({
      id,
      backendId: 'claude',
      title: id,
      mtime: 1,
      running: true
    }))
  } as WorkspaceRows
}

describe('koloft inbox command (sessions plugin over InboxService)', () => {
  it('supports post/add, updates in place, returns settled message after dismiss, and auto-fills workspace and where', async () => {
    const c1 = callerIn({
      tabId: 't1',
      sessionId: 's1',
      cwd: `${WS_A}/.claude/worktrees/feat-1`,
      treeRoot: `${WS_A}/.claude/worktrees/feat-1`
    })
    const h = makeHarness([wsRows(WS_A, ['s1'])], [c1.session])
    const payload = JSON.stringify({
      title: 'Ready to merge',
      level: 'normal',
      actions: [
        {
          id: 'merge',
          label: 'Merge',
          style: 'main',
          run: { type: 'new-session', task: 'Merge PR' }
        }
      ]
    })

    const r1 = await h.verb(['post', 'pr-1', '--', payload], c1)
    expect(r1).toEqual({ exit: 0, text: 'Added card pr-1.' })
    const card = h.inbox.all()[0]
    expect(card.key).toBe(encodeWorkspaceKey(WS_A, 'pr-1'))
    expect(card.where).toEqual({ workspace: 'ws-a' })
    expect(card.actions[0].run.workspace).toBe(WS_A)

    const r2 = await h.verb(['add', 'pr-1', '--', payload], c1)
    expect(r2).toEqual({ exit: 0, text: 'Updated card pr-1.' })

    h.inbox.dismiss(card.id)
    const r3 = await h.verb(['post', 'pr-1', '--', payload], c1)
    expect(r3.exit).toBe(0)
    expect(r3.text).toContain('Card pr-1 was already handled (dismissed)')
  })

  it('shares key namespace across sessions in different worktrees of the same workspace, isolates other workspaces and SSH workspaces, and keeps cards after caller closes', async () => {
    const wt1 = callerIn({ tabId: 't1', sessionId: 's1', cwd: `${WS_A}/.claude/worktrees/w1` })
    const wt2 = callerIn({ tabId: 't2', sessionId: 's2', cwd: `${WS_A}/.claude/worktrees/w2` })
    const other = callerIn({ tabId: 't3', sessionId: 's3', cwd: WS_B })
    const remote = callerIn({ tabId: 't4', sessionId: 's4', cwd: '/home/me/app' })
    const h = makeHarness(
      [wsRows(WS_A, ['s1', 's2']), wsRows(WS_B, ['s3']), wsRows(WS_REMOTE, ['s4'])],
      [wt1.session, wt2.session, other.session, remote.session]
    )

    expect(
      (await h.verb(['post', 'nightly', '--', '{"title":"Run 1","level":"normal"}'], wt1)).exit
    ).toBe(0)
    expect(
      (await h.verb(['post', 'nightly', '--', '{"title":"Run 2","level":"high"}'], wt2)).text
    ).toBe('Updated card nightly.')
    expect(
      (await h.verb(['post', 'nightly', '--', '{"title":"Other WS","level":"normal"}'], other)).text
    ).toBe('Added card nightly.')
    expect(
      (await h.verb(['post', 'nightly', '--', '{"title":"Remote WS","level":"low"}'], remote)).text
    ).toBe('Added card nightly.')

    expect(h.inbox.all()).toHaveLength(3)
    const remoteCard = h.inbox.all().find((c) => c.title === 'Remote WS')!
    expect(remoteCard.where).toEqual({ workspace: 'app', machine: 'devbox' })

    const listA = await h.verb(['list'], wt2)
    expect(listA.text).toBe('nightly · needs-you · Run 2')
    const listB = await h.verb(['list'], other)
    expect(listB.text).toBe('nightly · needs-you · Other WS')

    expect((await h.verb(['close', 'nightly', '--', 'Done by s2'], wt2)).text).toBe(
      'Closed card nightly.'
    )
    expect((await h.verb(['list', 'closed'], wt1)).text).toBe(
      'nightly · closed · withdrawn · Done by s2 · Run 2'
    )
    expect((await h.verb(['list', 'needs-you'], other)).text).toBe('nightly · needs-you · Other WS')

    expect((await h.verb(['delete', 'nightly'], wt1)).text).toBe('Deleted card nightly.')
    expect(
      (await h.verb(['post', 'nightly', '--', '{"title":"Fresh","level":"normal"}'], wt1)).text
    ).toBe('Added card nightly.')
  })

  it('posts a card whose settings link names a machine as it always did, with the machine dropped, and its other links untouched', async () => {
    const c1 = callerIn({ tabId: 't1', sessionId: 's1', cwd: WS_A })
    const h = makeHarness([wsRows(WS_A, ['s1'])], [c1.session])
    const docs = { label: 'Docs', to: { type: 'browser', url: 'https://docs.test/' } }
    const connectors = { type: 'settings', pane: 'connectors' }
    for (const machine of ['-oProxyCommand=evil', 7]) {
      const links = [{ label: 'Accounts', to: { ...connectors, machine } }, docs]
      const posted = await h.verb(
        ['add', `k-${machine}`, '--', JSON.stringify({ title: 'x', level: 'normal', links })],
        c1
      )
      expect(posted).toEqual({ exit: 0, text: `Added card k-${machine}.` })
    }
    for (const card of h.inbox.all())
      expect(card.links).toStrictEqual([{ label: 'Accounts', to: connectors }, docs])
  })

  it('rejects legacy subcommands and legacy card fields with EXIT_USAGE and clear migration hints', async () => {
    const c1 = callerIn({ tabId: 't1', sessionId: 's1', cwd: WS_A })
    const h = makeHarness([wsRows(WS_A, ['s1'])], [c1.session])

    const moveRes = await h.verb(['move', 'k1', 'in-progress'], c1)
    expect(moveRes.exit).toBe(EXIT_USAGE)
    expect(moveRes.text).toContain('move and in-progress were removed')

    const updRes = await h.verb(['update', 'k1', '--', '{"title":"x"}'], c1)
    expect(updRes.exit).toBe(EXIT_USAGE)
    expect(updRes.text).toContain('update was removed')

    const listInProg = await h.verb(['list', 'in-progress'], c1)
    expect(listInProg.exit).toBe(EXIT_USAGE)

    for (const bad of [
      { title: 'x', level: 'normal', state: 'in-progress' },
      {
        title: 'x',
        level: 'normal',
        actions: [{ id: 'a', label: 'A', run: { type: 'session', session: 'card', message: 'hi' } }]
      },
      {
        title: 'x',
        level: 'normal',
        actions: [
          {
            id: 'a',
            label: 'A',
            style: 'danger',
            confirm: 'Sure?',
            run: { type: 'new-session', task: 'go' }
          }
        ]
      },
      {
        title: 'x',
        level: 'normal',
        actions: [
          {
            id: 'a',
            label: 'A',
            then: { done: { state: 'closed' } },
            run: { type: 'new-session', task: 'go' }
          }
        ]
      },
      {
        title: 'x',
        level: 'normal',
        actions: [
          { id: 'a', label: 'A', lets: ['closed'], run: { type: 'new-session', task: 'go' } }
        ]
      }
    ]) {
      const res = await h.verb(['post', 'k1', '--', JSON.stringify(bad)], c1)
      expect(res.exit).toBe(EXIT_USAGE)
    }

    for (const malformed of [
      { title: 'x', level: 'normal', actions: 'bad' },
      { title: 'x', level: 'normal', where: { source: 'spoof' } },
      { title: 'x', level: 'normal', blocks: [{ type: 'facts', items: 'bad' }] }
    ]) {
      const res = await h.verb(['post', 'k1', '--', JSON.stringify(malformed)], c1)
      expect(res.exit).not.toBe(0)
    }
  })
})
