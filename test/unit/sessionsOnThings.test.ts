import fs from 'fs'
import os from 'os'
import path from 'path'
import { describe, expect, it, onTestFinished } from 'vitest'
import type { CheckedOut, SessionOnIt, ThingRef } from '../../src/core/sessionsOnThings'
import { BackgroundFile } from '../../src/main/backgroundFile'
import {
  OpenSessionsOnThings,
  type SidebarRowOfASession,
  type TabOfASession
} from '../../src/main/sessionsOnThings'
import { BACKEND_LABEL, SESSION_BACKENDS, sessionKey } from '../../src/shared/sessionBackend'

const SHOP = 'github.com/acme/shop'
const ISSUE: ThingRef = { id: `${SHOP}#412` }
const PR: ThingRef = { id: `${SHOP}#413`, branches: [{ repo: SHOP, name: 'fix/login' }] }
const ON_THE_PR_BRANCH: CheckedOut = { repo: SHOP, name: 'fix/login' }
const ON_MAIN: CheckedOut = { repo: SHOP, name: 'main' }
const A_MINUTE = 60_000
const NOT_ANSWERING = undefined
const NOT_TOLD_YET = ''

const settled = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

function koloft() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sessions-on-things-'))
  onTestFinished(async () => {
    await BackgroundFile.whenAllWritten()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const checkedOut = new Map<string, CheckedOut | null | undefined>()
  let tabs: TabOfASession[] = []
  let sidebar: SidebarRowOfASession[] = []
  let now = 1_000 * A_MINUTE
  const start = (): OpenSessionsOnThings =>
    new OpenSessionsOnThings({
      file: path.join(dir, 'session-things.json'),
      ready: () => k.isReady,
      tabs: () => tabs,
      sidebarRows: () => sidebar,
      branchOf: async (folder) => {
        k.asked.push(folder)
        await Promise.resolve()
        return checkedOut.has(folder) ? checkedOut.get(folder) : null
      },
      now: () => now
    })
  const k = {
    folder: path.join(dir, 'shop'),
    asked: [] as string[],
    isReady: true,
    things: undefined as unknown as OpenSessionsOnThings,
    checkOut: (branch: CheckedOut | null | undefined, folder?: string): void =>
      void checkedOut.set(folder ?? k.folder, branch),
    later: (ms: number): void => void (now += ms),
    listsBeforeItTells: (...shown: TabOfASession[]): void => void (tabs = shown),
    show: (...shown: TabOfASession[]): void => {
      tabs = shown
      k.things.tabsChanged()
    },
    sidebarShows: (...rows: SidebarRowOfASession[]): void => void (sidebar = rows),
    startFor: (thing: string, t: TabOfASession, name?: string): void => {
      tabs = [...tabs, { ...t, sessionId: NOT_TOLD_YET }]
      k.things.started(t.tabId, t.kind, thing, name)
    },
    restart: (): void => {
      k.things.flushSync()
      tabs = []
      k.things = start()
    },
    firesOnChanged: async (what: () => void): Promise<boolean> => {
      let fired = false
      const stop = k.things.onChanged(() => void (fired = true))
      what()
      await settled()
      stop()
      return fired
    }
  }
  k.things = start()
  return k
}

const tab = (
  sessionId: string,
  folder: string,
  more: Partial<TabOfASession> = {}
): TabOfASession => ({ tabId: `tab-${sessionId}`, sessionId, kind: 'claude', folder, ...more })

const on = async (things: OpenSessionsOnThings, ...refs: ThingRef[]): Promise<string[]> => [
  ...(await things.on(refs)).keys()
]

describe('a session started for an issue or pull request', () => {
  it.each(SESSION_BACKENDS)(
    'a %s tab is on it before the agent has told its session id, also when Koloft restarts before that, and at every moment while the id comes in; the session stays on it after a /clear and another restart, asleep too',
    async (kind) => {
      const k = koloft()
      const id = (native: string): string =>
        sessionKey({ backendId: kind, sourceId: 'devbox', nativeSessionId: native })
      const showing = (sessionId: string, more: Partial<TabOfASession> = {}): void =>
        k.show(tab(sessionId, k.folder, { kind, tabId: 't1', ...more }))
      const isOnTheIssue = async (): Promise<void> =>
        expect(await on(k.things, ISSUE, PR)).toEqual([ISSUE.id])

      k.checkOut(ON_MAIN)
      k.startFor(ISSUE.id, tab(id('first'), k.folder, { kind, tabId: 't1' }))
      await isOnTheIssue()
      k.restart()
      showing(NOT_TOLD_YET, { folder: undefined })
      await isOnTheIssue()
      k.listsBeforeItTells(tab(id('first'), k.folder, { kind, tabId: 't1' }))
      await isOnTheIssue()
      showing(id('first'))
      await isOnTheIssue()

      k.things.carriedOn(id('first'), id('cleared'))
      showing(id('cleared'))
      await isOnTheIssue()
      k.restart()
      showing(id('cleared'), { asleep: true })
      await isOnTheIssue()

      showing(id('first'))
      await isOnTheIssue()
      showing(id('a conversation picked in the tab'))
      expect(await on(k.things, ISSUE, PR)).toEqual([])
    }
  )

  it('is off it while its tab is closed, on it again once resumed, and no more once it was removed for good', async () => {
    const k = koloft()
    k.startFor(ISSUE.id, tab('s1', k.folder))
    k.show(tab('s1', k.folder))
    k.show()
    expect(await on(k.things, ISSUE)).toEqual([])
    const resumed = tab('s1', k.folder, { tabId: 'resumed-in' })
    k.show(resumed)
    expect(await on(k.things, ISSUE)).toEqual([ISSUE.id])
    k.show()
    k.things.forget('s1')
    k.restart()
    k.show(resumed)
    expect(await on(k.things, ISSUE)).toEqual([])
  })

  it('a tab that dies before its agent told a session id is on nothing', async () => {
    const k = koloft()
    k.startFor(ISSUE.id, tab('s1', k.folder))
    k.show()
    expect(await on(k.things, ISSUE)).toEqual([])
  })

  it('upper and lower case in an id do not matter, the asked ids come back as they were written, and the same repository on another server is another thing', async () => {
    const k = koloft()
    k.startFor('GitHub.com/acme/Shop#412', tab('s1', k.folder))
    k.show(tab('s1', k.folder))
    expect(
      await on(
        k.things,
        { id: 'github.com/Acme/shop#412' },
        { id: 'git.acme.dev/acme/shop#412' },
        { id: 'github.com/acme/shop#41' }
      )
    ).toEqual(['github.com/Acme/shop#412'])
  })
})

describe('the session that a thing’s card names and links to', () => {
  const sessionOn = async (
    things: OpenSessionsOnThings,
    thing: ThingRef
  ): Promise<SessionOnIt | undefined> => (await things.on([thing])).get(thing.id)

  it.each(
    SESSION_BACKENDS.flatMap((kind) => ['local', 'devbox'].map((sourceId) => ({ kind, sourceId })))
  )(
    'a $kind session, $sourceId, is found by its tab until it has told its id, then by that; it is called by its title, asleep by the one in the sidebar, before it has one by the name it was started with, else by its agent, and then it is told that this is no title yet',
    async ({ kind, sourceId }) => {
      const k = koloft()
      const id = sessionKey({ backendId: kind, sourceId, nativeSessionId: 'first' })
      const t = tab(id, k.folder, { kind, tabId: 't1' })
      const isOnIt = (): Promise<SessionOnIt | undefined> => sessionOn(k.things, ISSUE)

      k.startFor(ISSUE.id, t, 'Fix the total')
      expect(await isOnIt()).toEqual({
        sessionRef: 't1',
        title: 'Fix the total',
        hasNoTitleYet: true
      })
      k.show(t)
      k.sidebarShows({ id, mtime: 1 })
      expect(await isOnIt()).toEqual({
        sessionRef: id,
        title: 'Fix the total',
        hasNoTitleYet: true
      })
      k.show({ ...t, title: 'Totals in cents' })
      expect(await isOnIt()).toEqual({ sessionRef: id, title: 'Totals in cents' })
      k.show({ ...t, title: 'Totals in cents', asleep: true })
      k.sidebarShows({ id, title: 'Renamed by me', mtime: 2 })
      expect(await isOnIt()).toEqual({ sessionRef: id, title: 'Renamed by me' })

      k.show()
      k.startFor(PR.id, { ...t, tabId: 't2' })
      expect(await sessionOn(k.things, PR)).toEqual({
        sessionRef: 't2',
        title: BACKEND_LABEL[kind],
        hasNoTitleYet: true
      })
    }
  )

  it('is the one used last when two are on it, right after a restart of Koloft by the time of their rows in the sidebar, in whatever way each is on it and in whatever order their tabs are', async () => {
    const k = koloft()
    const startedForIt = tab('s1', k.folder)
    const elsewhere = `${k.folder}-2`
    const onItsBranch = tab('s2', elsewhere)
    k.checkOut(ON_THE_PR_BRANCH, elsewhere)
    k.startFor(PR.id, startedForIt)
    k.show(startedForIt)
    for (const tabs of [
      [startedForIt, onItsBranch],
      [onItsBranch, startedForIt]
    ]) {
      k.restart()
      k.show(...tabs)
      k.sidebarShows({ id: 's1', mtime: 1 }, { id: 's2', mtime: 2 })
      expect((await sessionOn(k.things, PR))?.sessionRef).toBe('s2')
      k.sidebarShows({ id: 's1', mtime: 3 }, { id: 's2', mtime: 2 })
      expect((await sessionOn(k.things, PR))?.sessionRef).toBe('s1')
    }
  })

  it('after a restart of Koloft is not simply the one whose folder Koloft learns last', async () => {
    const k = koloft()
    const [usedLast, other] = [tab('s1', k.folder), tab('s2', k.folder)]
    const folderNotKnownYet = { folder: undefined }
    k.startFor(ISSUE.id, usedLast)
    k.show(usedLast)
    k.startFor(ISSUE.id, other)
    k.show(usedLast, other)
    k.restart()
    k.sidebarShows({ id: 's1', mtime: 2 }, { id: 's2', mtime: 1 })
    k.show({ ...usedLast, ...folderNotKnownYet }, { ...other, ...folderNotKnownYet })
    k.show(usedLast, { ...other, ...folderNotKnownYet })
    k.later(A_MINUTE)
    k.show(usedLast, other)
    expect((await sessionOn(k.things, ISSUE))?.sessionRef).toBe('s1')
  })

  it('is the one just opened, woken or given a turn, though its row in the sidebar still has an old time or none, until the row of the other one has a newer time', async () => {
    const k = koloft()
    const [first, second] = [tab('s1', k.folder), tab('s2', k.folder)]
    const lastUsed = async (): Promise<string | undefined> =>
      (await sessionOn(k.things, ISSUE))?.sessionRef
    k.sidebarShows({ id: 's1', mtime: A_MINUTE }, { id: 's2', mtime: 0 })
    k.show()
    k.startFor(ISSUE.id, first)
    k.show(first)
    k.later(A_MINUTE)
    k.startFor(ISSUE.id, second)
    expect(await lastUsed()).toBe('tab-s2')
    k.show(second, first)
    expect(await lastUsed()).toBe('s2')

    k.later(A_MINUTE)
    k.things.used('tab-s1')
    expect(await lastUsed()).toBe('s1')
    k.later(A_MINUTE)
    k.show({ ...second, asleep: true }, first)
    expect(await lastUsed()).toBe('s1')
    k.show(second, first)
    expect(await lastUsed()).toBe('s2')
    k.sidebarShows({ id: 's1', mtime: 2_000 * A_MINUTE }, { id: 's2', mtime: 0 })
    expect(await lastUsed()).toBe('s1')
  })
})

describe('a session whose folder is on a pull request’s branch', () => {
  it('counts for the pull request when server, repository and branch all match, whatever the case of the repository', async () => {
    const k = koloft()
    k.checkOut({ repo: 'github.com/Acme/Shop', name: 'fix/login' })
    k.show(tab('s1', k.folder))
    const refs: ThingRef[] = [
      {
        id: 'GitHub.com/acme/shop#1',
        branches: [{ repo: 'GitHub.com/acme/shop', name: 'fix/login' }]
      },
      { id: 'another branch', branches: [{ repo: SHOP, name: 'fix/logout' }] },
      { id: 'another repository', branches: [{ repo: 'github.com/acme/app', name: 'fix/login' }] },
      { id: 'another server', branches: [{ repo: 'git.acme.dev/acme/shop', name: 'fix/login' }] },
      { id: 'an issue' }
    ]
    expect(await on(k.things, ...refs)).toEqual(['GitHub.com/acme/shop#1'])
  })

  it('counts for a pull request known by two branches, as one from a fork is, when it is on either one', async () => {
    const k = koloft()
    const inTheFork: CheckedOut = { repo: 'github.com/dana-lee/shop', name: 'fix/login' }
    const asKoloftChecksItOut: CheckedOut = { repo: SHOP, name: 'pr-398' }
    const fromAFork: ThingRef = { id: `${SHOP}#398`, branches: [asKoloftChecksItOut, inTheFork] }
    for (const [i, branch] of [asKoloftChecksItOut, inTheFork].entries()) {
      k.checkOut(branch, `${k.folder}-${i}`)
      k.show(tab(`s${i}`, `${k.folder}-${i}`))
      expect(await on(k.things, fromAFork, PR)).toEqual([fromAFork.id])
    }
  })

  it('counts asleep, not once its tab is closed, though another folder’s session stays open', async () => {
    const k = koloft()
    const elsewhere = tab('s2', `${k.folder}-2`)
    k.checkOut(ON_THE_PR_BRANCH)
    k.show(tab('s1', k.folder, { asleep: true }), elsewhere)
    expect(await on(k.things, PR)).toEqual([PR.id])
    k.show(elsewhere)
    expect(await on(k.things, PR)).toEqual([])
  })

  it('on a machine that cannot be reached counts by the branch last known, also after a restart of Koloft, until the machine answers again', async () => {
    const k = koloft()
    const remote = 'ssh://devbox/srv/shop'
    const session = tab('s1', remote)
    k.checkOut(ON_THE_PR_BRANCH, remote)
    k.show(session)
    expect(await on(k.things, PR)).toEqual([PR.id])

    k.checkOut(NOT_ANSWERING, remote)
    k.later(2 * A_MINUTE)
    expect(await on(k.things, PR)).toEqual([PR.id])

    k.restart()
    k.show(session)
    expect(await on(k.things, PR)).toEqual([PR.id])

    k.checkOut(ON_MAIN, remote)
    k.later(2 * A_MINUTE)
    expect(await on(k.things, PR)).toEqual([])
  })

  it('being resumed, its folder not known yet, counts by the branch last known, which is not lost', async () => {
    const k = koloft()
    k.checkOut(ON_THE_PR_BRANCH)
    k.show(tab('s1', k.folder))
    expect(await on(k.things, PR)).toEqual([PR.id])
    k.restart()
    k.show(tab('s1', k.folder, { folder: undefined }))
    k.things.turnEnded('tab-s1')
    expect(await on(k.things, PR)).toEqual([PR.id])
    k.checkOut(NOT_ANSWERING)
    k.show(tab('s1', k.folder))
    expect(await on(k.things, PR)).toEqual([PR.id])
  })
})

describe('a session that moves to a folder whose branch git does not tell in time', () => {
  it('no longer counts for the branch of the folder it left', async () => {
    const k = koloft()
    const worktree = path.join(k.folder, 'worktree')
    k.checkOut(ON_MAIN)
    k.checkOut(NOT_ANSWERING, worktree)
    k.show(tab('s1', k.folder))
    const fromMain: ThingRef = { id: `${SHOP}#414`, branches: [ON_MAIN] }
    expect(await on(k.things, fromMain)).toEqual([fromMain.id])
    k.show(tab('s1', worktree))
    expect(await on(k.things, fromMain)).toEqual([])
  })
})

describe('how often git is asked', () => {
  it('on() asks git once a minute for a folder, however many sessions are in it, and then sees the branch it moved to', async () => {
    const k = koloft()
    k.checkOut(ON_MAIN)
    k.show(tab('s1', k.folder), tab('s2', k.folder))
    await on(k.things, PR)
    const before = k.asked.length
    k.checkOut(ON_THE_PR_BRANCH)
    k.later(A_MINUTE - 1_000)
    expect(await on(k.things, PR)).toEqual([])
    expect(k.asked).toHaveLength(before)
    k.later(2_000)
    expect(await on(k.things, PR)).toEqual([PR.id])
    expect(k.asked).toHaveLength(before + 1)
  })

  it('on() called while git is still being asked for a folder waits for that answer and does not ask again', async () => {
    const k = koloft()
    k.checkOut(ON_THE_PR_BRANCH)
    k.show(tab('s1', k.folder))
    expect(await Promise.all([on(k.things, PR), on(k.things, PR)])).toEqual([[PR.id], [PR.id]])
    expect(k.asked).toHaveLength(1)
  })

  it('on() leaves a folder whose machine does not answer alone for a minute too', async () => {
    const k = koloft()
    k.checkOut(NOT_ANSWERING)
    k.show(tab('s1', k.folder))
    await on(k.things, PR)
    await on(k.things, PR)
    expect(k.asked).toHaveLength(1)
    k.later(A_MINUTE + 1_000)
    await on(k.things, PR)
    expect(k.asked).toHaveLength(2)
  })
})

describe('onChanged', () => {
  it('fires when a session starts, before its agent has told its id too, and when one closes, and no more once unsubscribed', async () => {
    const k = koloft()
    const s1 = tab('s1', k.folder)
    const s2 = tab('s2', k.folder)
    k.show()
    expect(await k.firesOnChanged(() => k.startFor(ISSUE.id, s1))).toBe(true)
    expect(await k.firesOnChanged(() => k.show(s1, s2))).toBe(true)
    let heardOnceUnsubscribed = false
    k.things.onChanged(() => void (heardOnceUnsubscribed = true))()
    expect(await k.firesOnChanged(() => k.show(s1))).toBe(true)
    expect(heardOnceUnsubscribed).toBe(false)
  })

  it('fires when a session’s turn ends on another branch, not when it ends on the same one, and on() then answers with the new branch at once', async () => {
    const k = koloft()
    k.checkOut(ON_MAIN)
    k.show(tab('s1', k.folder))
    expect(await on(k.things, PR)).toEqual([])
    expect(await k.firesOnChanged(() => k.things.turnEnded('tab-s1'))).toBe(false)
    k.checkOut(ON_THE_PR_BRANCH)
    expect(await k.firesOnChanged(() => k.things.turnEnded('tab-s1'))).toBe(true)
    expect(await on(k.things, PR)).toEqual([PR.id])
  })

  it('fires when a sleeping session wakes on another branch, and on() then answers with the new branch at once', async () => {
    const k = koloft()
    k.checkOut(ON_MAIN)
    k.show(tab('s1', k.folder, { asleep: true }))
    expect(await on(k.things, PR)).toEqual([])
    k.checkOut(ON_THE_PR_BRANCH)
    const woken = tab('s1', k.folder, { tabId: 'woken' })
    expect(await k.firesOnChanged(() => k.show(woken))).toBe(true)
    expect(await on(k.things, PR)).toEqual([PR.id])
  })

  it('fires when a session moves to a folder whose branch Koloft already knew from another session, and the session then counts for that branch and no more for the old one', async () => {
    const k = koloft()
    const elsewhere = `${k.folder}-2`
    k.checkOut(ON_MAIN)
    k.checkOut(ON_THE_PR_BRANCH, elsewhere)
    k.show(tab('s1', k.folder), tab('s2', elsewhere))
    await on(k.things, PR)
    expect(await k.firesOnChanged(() => k.show(tab('s1', elsewhere), tab('s2', elsewhere)))).toBe(
      true
    )
    k.show(tab('s1', elsewhere))
    expect(await on(k.things, PR, { id: 'main', branches: [ON_MAIN] })).toEqual([PR.id])
  })

  it('fires when a machine that connects again has a folder on another branch now, not when it is on the same one, and no other folder is asked', async () => {
    const k = koloft()
    const there = 'ssh://devbox/srv/shop'
    k.checkOut(ON_MAIN, there)
    k.show(tab('s1', there), tab('s2', 'ssh://otherbox/srv/shop'), tab('s3', k.folder))
    await on(k.things, PR)
    k.asked.length = 0
    expect(await k.firesOnChanged(() => k.things.machineIsBack('devbox'))).toBe(false)
    k.checkOut(ON_THE_PR_BRANCH, there)
    expect(await k.firesOnChanged(() => k.things.machineIsBack('devbox'))).toBe(true)
    expect(k.asked).toEqual([there, there])
    expect(await on(k.things, PR)).toEqual([PR.id])
  })

  it('fires when a fork gets the thing after its tab already showed it', async () => {
    const k = koloft()
    k.startFor(ISSUE.id, tab('s1', k.folder))
    k.show(tab('s1', k.folder))
    k.show(tab('fork', k.folder, { tabId: 'tab-s1' }))
    await settled()
    expect(await on(k.things, ISSUE)).toEqual([])
    expect(await k.firesOnChanged(() => k.things.carriedOn('s1', 'fork'))).toBe(true)
    expect(await on(k.things, ISSUE)).toEqual([ISSUE.id])
  })

  it('stays silent while tabs are not restored yet or Koloft quits', async () => {
    const k = koloft()
    k.checkOut(ON_THE_PR_BRANCH)
    k.isReady = false
    expect(k.things.ready()).toBe(false)
    expect(
      await k.firesOnChanged(() => {
        k.show(tab('s1', k.folder))
        k.things.turnEnded('tab-s1')
      })
    ).toBe(false)
    expect(await k.firesOnChanged(() => k.show())).toBe(false)
  })
})
