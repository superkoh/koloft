import fs from 'fs'
import path from 'path'
import type { Page } from '@playwright/test'
import { test, expect, launchApp, pendingAttention, quitAndClose } from './helpers/app'
import { installAgy, installCodex, seedSettings, trustInAgy, type E2EEnv } from './helpers/env'
import { runGit } from './helpers/gitFixture'
import {
  centerTerm,
  newSessionInWith,
  runIn,
  startSessionIn,
  terminalText,
  termIds,
  waitBooted,
  waitStartupTurnOver,
  wsRows
} from './helpers/p1'
import { startCodex } from './helpers/codex'
import {
  REMOTE_WS_NAME,
  addRemoteWorkspace,
  installCodexOnFakeRemote,
  installRemoteAgy,
  killFakeRemote,
  launchWithRemote,
  machineHome,
  remoteDir,
  remoteKey
} from './helpers/remote'
import type { AttentionEvent, BackendId } from '../../src/shared/types'

const NOTICE_ARRIVES_WITHIN_MS = 30_000
const REMOTE_NOTICE_ARRIVES_WITHIN_MS = 60_000
const LOCAL_SESSION_BINDS_WITHIN_MS = 30_000
const REMOTE_SESSION_BINDS_WITHIN_MS = 90_000
const BUSY_TURN_LASTS_MS = 30_000
const SLOW_TURN_MS = 15_000
const told =
  /\(From Koloft:\) origin\/main moved from \w{7} to \w{7}, with 1 new commit: "fix: login keeps the session"\./
const toldSameFile =
  /changed files you changed too: shared\.txt\. It works in your folder, so read them again before you edit them\./

type Heard = (home: string) => string

function checkoutWithOrigin(ws: string, home: string): string {
  const origin = path.join(home, 'sync-origin.git')
  const author = path.join(home, 'sync-author')
  fs.mkdirSync(ws, { recursive: true })
  fs.mkdirSync(origin, { recursive: true })
  runGit(home, 'init', '--bare', '-q', origin)
  runGit(ws, 'init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(ws, '.gitignore'), 'NOTES.md\n')
  runGit(ws, 'add', '-A')
  runGit(ws, 'commit', '-q', '-m', 'init')
  runGit(ws, 'remote', 'add', 'origin', `file://${origin}`)
  runGit(ws, 'push', '-q', '-u', 'origin', 'main')
  runGit(home, 'clone', '-q', `file://${origin}`, author)
  runGit(ws, 'checkout', '-q', '-b', 'fix-login')
  return author
}

function pushUpstream(author: string, subject: string): void {
  fs.writeFileSync(path.join(author, 'upstream.txt'), `${subject}\n`)
  runGit(author, 'add', '-A')
  runGit(author, 'commit', '-q', '-m', subject)
  runGit(author, 'push', '-q', 'origin', 'main')
}

function records(file: string): Record<string, unknown>[] {
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>)
}

function handedToTheModel(hookOutput: unknown): string {
  const out = JSON.parse(String(hookOutput)) as {
    hookSpecificOutput?: { additionalContext?: string }
    decision?: string
    reason?: string
  }
  return (
    out.hookSpecificOutput?.additionalContext ?? (out.decision === 'block' ? out.reason : '') ?? ''
  )
}

const STOP_FEEDBACK = 'Stop hook feedback:\n'

const claudeHeard: Heard = (home) => {
  const dir = path.join(home, '.claude', 'projects')
  if (!fs.existsSync(dir)) return ''
  return fs
    .readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.jsonl'))
    .flatMap((f) => records(path.join(dir, f)))
    .flatMap((r) => {
      const a = r.attachment as { type?: string; content?: string[] } | undefined
      if (a?.type === 'hook_additional_context') return a.content ?? []
      const said = (r.message as { content?: unknown } | undefined)?.content
      return r.isMeta && typeof said === 'string' && said.startsWith(STOP_FEEDBACK) ? [said] : []
    })
    .join('\n')
}

const codexHeard: Heard = (home) =>
  records(path.join(home, 'fake-codex-hook-output.jsonl'))
    .filter((r) => r.stdout)
    .map((r) => handedToTheModel(r.stdout))
    .join('\n')

const agyHeard: Heard = (home) =>
  records(path.join(home, 'fake-agy-injected.jsonl'))
    .flatMap((r) =>
      r.event === 'stop-blocked'
        ? [String(r.reason)]
        : ((r.ephemeralMessages as string[] | undefined) ?? [])
    )
    .join('\n')

async function tabOf(page: Page, backendId: BackendId): Promise<string> {
  const all = await page.evaluate(() => window.api.sessions.list())
  return all.find((s) => s.backendId === backendId && s.alive)!.tabId
}

async function bound(page: Page, backendId: string, timeout: number): Promise<void> {
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => window.api.sessions.list())).some(
          (s) => s.backendId === backendId && s.alive && !!s.nativeSessionId
        ),
      { timeout }
    )
    .toBe(true)
}

async function agyReady(page: Page, timeout: number): Promise<void> {
  await expect
    .poll(
      async () => {
        for (const id of await termIds(page))
          if ((await terminalText(page, id)).includes('Antigravity CLI')) return true
        return false
      },
      { timeout }
    )
    .toBe(true)
}

async function startAgy(page: Page, ws: string, bindsWithinMs: number): Promise<void> {
  await newSessionInWith(page, ws, 'Antigravity')
  await agyReady(page, bindsWithinMs)
  await runIn(page, centerTerm(page), 'look around')
  await bound(page, 'agy', bindsWithinMs)
  await firstTurnOver(page, 'agy', bindsWithinMs)
}

async function fetchNow(page: Page, ws: string): Promise<void> {
  await page.evaluate((p) => window.api.workspace.fetchFreshness(p), ws)
}

async function claudeThenCodex(page: Page, env: E2EEnv, beforeCodex = async () => {}) {
  await startSessionIn(page, 'ws-a', { method: 'Claude' })
  await waitStartupTurnOver(page, 'ws-a')
  await beforeCodex()
  await startCodex(page, env)
  await firstTurnOver(page, 'codex', NOTICE_ARRIVES_WITHIN_MS)
}

async function firstTurnOver(page: Page, backendId: BackendId, timeout: number): Promise<void> {
  const tab = await tabOf(page, backendId)
  await expect
    .poll(
      async () =>
        (await pendingAttention(page)).some((m) => m.tabId === tab && m.kind === 'turn-done'),
      { timeout }
    )
    .toBe(true)
}

async function marksOnceAllWait(
  page: Page,
  ws: string,
  timeout: number
): Promise<AttentionEvent[]> {
  await expect(wsRows(page, ws).and(page.locator('.st-working'))).toHaveCount(0, { timeout })
  return (await pendingAttention(page)).sort((a, b) => a.tabId.localeCompare(b.tabId))
}

async function writeSharedThenTurnDone(
  page: Page,
  shared: string,
  writer: BackendId,
  timeout: number
): Promise<void> {
  const tab = await tabOf(page, writer)
  const before = Date.now()
  await runIn(page, centerTerm(page), '/write shared.txt')
  await expect.poll(() => fs.existsSync(shared), { timeout: 30_000 }).toBe(true)
  await expect
    .poll(
      async () =>
        (await pendingAttention(page)).some(
          (m) => m.tabId === tab && m.kind === 'turn-done' && m.at > before
        ),
      { timeout }
    )
    .toBe(true)
}

async function heldThenHandedIn(
  page: Page,
  sessions: { backendId: BackendId; heard: Heard; wroteJustNow?: boolean }[],
  homes: { notices: string; agents: string },
  marks: AttentionEvent[],
  said: RegExp,
  timeout: number
): Promise<void> {
  const tabs = await Promise.all(sessions.map((s) => tabOf(page, s.backendId)))
  const waiting = sessions.flatMap((s, i) => (s.wroteJustNow ? [] : [tabs[i]]))
  const left = tabs.map((tab) => path.join(homes.notices, `${tab}.notice`))
  for (const [i, s] of sessions.entries()) {
    if (s.wroteJustNow) continue
    await expect.poll(() => fs.existsSync(left[i]), { timeout }).toBe(true)
    expect(s.heard(homes.agents), s.backendId).not.toMatch(said)
  }
  const marksOf = (all: AttentionEvent[]): AttentionEvent[] =>
    all.filter((m) => waiting.includes(m.tabId))
  expect(marksOf(await pendingAttention(page))).toEqual(marksOf(marks))

  for (const tab of tabs)
    await page.evaluate((id) => window.api.terminal.write(id, 'look again\r'), tab)
  for (const s of sessions)
    await expect.poll(() => s.heard(homes.agents), { timeout }).toMatch(said)
  for (const file of left) expect(fs.existsSync(file), file).toBe(false)
}

async function busyIn(
  page: Page,
  ws: string,
  backends: BackendId[],
  agentsHome: string
): Promise<string[]> {
  fs.writeFileSync(path.join(agentsHome, 'fake-agy-delay'), String(SLOW_TURN_MS))
  const tabs = await Promise.all(backends.map((b) => tabOf(page, b)))
  for (const [i, tab] of tabs.entries()) {
    const typed = ['claude', 'codex'].includes(backends[i]) ? '/busy' : 'work on it'
    await page.evaluate(([id, line]) => window.api.terminal.write(id, `${line}\r`), [tab, typed])
  }
  await expect(wsRows(page, ws).and(page.locator('.st-working'))).toHaveCount(tabs.length, {
    timeout: NOTICE_ARRIVES_WITHIN_MS
  })
  return tabs
}

async function toldBeforeTheTurnEnds(
  page: Page,
  ws: string,
  tabs: string[],
  sessions: { backendId: BackendId; heard: Heard }[],
  homes: { notices: string; agents: string },
  timeout: number
): Promise<void> {
  for (const s of sessions)
    await expect.poll(() => s.heard(homes.agents), { timeout }).toMatch(told)
  await expect(wsRows(page, ws).and(page.locator('.st-working'))).toHaveCount(0, { timeout })
  for (const [i, tab] of tabs.entries())
    await expect
      .poll(
        async () =>
          (await pendingAttention(page)).filter((m) => m.tabId === tab).map((m) => m.kind),
        { message: sessions[i].backendId, timeout }
      )
      .toEqual(['turn-done'])
  for (const tab of tabs)
    expect(fs.existsSync(path.join(homes.notices, `${tab}.notice`))).toBe(false)
}

const TAKEN_BACK_AFTER_A_RESTART: {
  backendId: BackendId
  heard: Heard
  install: (env: E2EEnv) => void
  start: (page: Page) => Promise<void>
}[] = [
  {
    backendId: 'claude',
    heard: claudeHeard,
    install: () => {},
    start: async (page) => {
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true })
      await expect(wsRows(page, REMOTE_WS_NAME)).toHaveClass(/\bst-waiting\b/, {
        timeout: REMOTE_SESSION_BINDS_WITHIN_MS
      })
    }
  },
  {
    backendId: 'codex',
    heard: codexHeard,
    install: installCodexOnFakeRemote,
    start: async (page) => {
      await newSessionInWith(page, REMOTE_WS_NAME, 'Codex')
      await expect(wsRows(page, REMOTE_WS_NAME)).toHaveClass(/\bst-waiting\b/, {
        timeout: REMOTE_SESSION_BINDS_WITHIN_MS
      })
    }
  },
  {
    backendId: 'agy',
    heard: agyHeard,
    install: (env) => {
      installAgy(env)
      installRemoteAgy(env)
    },
    start: (page) => startAgy(page, REMOTE_WS_NAME, REMOTE_SESSION_BINDS_WITHIN_MS)
  }
]

test.describe('open sessions hear what changed around them, from Koloft, at their next prompt or tool call, never as a turn of their own', () => {
  test('a Claude session and a Codex session at work when origin/main moves are told before their turn ends, with nobody prompting them, and that turn ends waiting for the owner as any turn does', async ({
    env
  }) => {
    test.setTimeout(180_000)
    const ws = env.workspaces.a
    const author = checkoutWithOrigin(ws, env.home)
    installCodex(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await claudeThenCodex(page, env)
      await fetchNow(page, ws)
      await marksOnceAllWait(page, 'ws-a', NOTICE_ARRIVES_WITHIN_MS)
      const tabs = await busyIn(page, 'ws-a', ['claude', 'codex'], env.home)

      pushUpstream(author, 'fix: login keeps the session')
      await fetchNow(page, ws)

      await toldBeforeTheTurnEnds(
        page,
        'ws-a',
        tabs,
        [
          { backendId: 'claude', heard: claudeHeard },
          { backendId: 'codex', heard: codexHeard }
        ],
        { notices: path.join(env.userData, 'hook-sessions'), agents: env.home },
        NOTICE_ARRIVES_WITHIN_MS + BUSY_TURN_LASTS_MS
      )
    } finally {
      await quitAndClose(app)
    }
  })

  test('an Antigravity session at work when origin/main moves is told before its turn ends, with nobody prompting it', async ({
    env
  }) => {
    test.setTimeout(180_000)
    const ws = env.workspaces.a
    const author = checkoutWithOrigin(ws, env.home)
    installAgy(env)
    trustInAgy(env, ws)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startAgy(page, 'ws-a', LOCAL_SESSION_BINDS_WITHIN_MS)
      await fetchNow(page, ws)
      await marksOnceAllWait(page, 'ws-a', NOTICE_ARRIVES_WITHIN_MS)
      const tabs = await busyIn(page, 'ws-a', ['agy'], env.home)

      pushUpstream(author, 'fix: login keeps the session')
      await fetchNow(page, ws)

      await toldBeforeTheTurnEnds(
        page,
        'ws-a',
        tabs,
        [{ backendId: 'agy', heard: agyHeard }],
        { notices: path.join(env.userData, 'hook-sessions'), agents: env.home },
        NOTICE_ARRIVES_WITHIN_MS + 2 * SLOW_TURN_MS
      )
    } finally {
      await quitAndClose(app)
    }
  })

  test('on another machine over ssh, a Claude session and a Codex session at work when origin/main moves are told before their turn ends there, with nobody prompting them', async ({
    env
  }) => {
    test.setTimeout(300_000)
    installCodexOnFakeRemote(env)
    const author = checkoutWithOrigin(remoteDir(env), machineHome(env))
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true, method: 'Claude' })
      await expect(wsRows(page, REMOTE_WS_NAME)).toHaveClass(/\bst-waiting\b/, {
        timeout: 60_000
      })
      await newSessionInWith(page, REMOTE_WS_NAME, 'Codex')
      await expect(
        wsRows(page, REMOTE_WS_NAME).filter({ hasText: 'Codex fixture session' })
      ).toHaveClass(/st-waiting/, { timeout: 60_000 })
      await fetchNow(page, remoteKey(env))
      await marksOnceAllWait(page, REMOTE_WS_NAME, REMOTE_NOTICE_ARRIVES_WITHIN_MS)
      const tabs = await busyIn(page, REMOTE_WS_NAME, ['claude', 'codex'], machineHome(env))

      pushUpstream(author, 'fix: login keeps the session')
      await fetchNow(page, remoteKey(env))

      await toldBeforeTheTurnEnds(
        page,
        REMOTE_WS_NAME,
        tabs,
        [
          { backendId: 'claude', heard: claudeHeard },
          { backendId: 'codex', heard: codexHeard }
        ],
        {
          notices: path.join(machineHome(env), '.koloft', 'hook-sessions'),
          agents: machineHome(env)
        },
        REMOTE_NOTICE_ARRIVES_WITHIN_MS + BUSY_TURN_LASTS_MS
      )
    } finally {
      await quitAndClose(app)
      killFakeRemote(env)
    }
  })

  test('on another machine over ssh, an Antigravity session at work when origin/main moves is told before its turn ends there, with nobody prompting it', async ({
    env
  }) => {
    test.setTimeout(300_000)
    installAgy(env)
    installRemoteAgy(env)
    seedSettings(env, { hintsOff: true })
    const author = checkoutWithOrigin(remoteDir(env), machineHome(env))
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startAgy(page, REMOTE_WS_NAME, REMOTE_SESSION_BINDS_WITHIN_MS)
      await fetchNow(page, remoteKey(env))
      await marksOnceAllWait(page, REMOTE_WS_NAME, REMOTE_NOTICE_ARRIVES_WITHIN_MS)
      const tabs = await busyIn(page, REMOTE_WS_NAME, ['agy'], machineHome(env))

      pushUpstream(author, 'fix: login keeps the session')
      await fetchNow(page, remoteKey(env))

      await toldBeforeTheTurnEnds(
        page,
        REMOTE_WS_NAME,
        tabs,
        [{ backendId: 'agy', heard: agyHeard }],
        {
          notices: path.join(machineHome(env), '.koloft', 'hook-sessions'),
          agents: machineHome(env)
        },
        REMOTE_NOTICE_ARRIVES_WITHIN_MS + 2 * SLOW_TURN_MS
      )
    } finally {
      await quitAndClose(app)
      killFakeRemote(env)
    }
  })

  test('when origin/main moves, a Claude session and a Codex session open on a feature branch of that repository are each told which commits came in, with their next prompt; their red dots stay as they were and no turn starts for it', async ({
    env
  }) => {
    test.setTimeout(180_000)
    const ws = env.workspaces.a
    const author = checkoutWithOrigin(ws, env.home)
    installCodex(env)
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await claudeThenCodex(page, env)
      await fetchNow(page, ws)
      const marks = await marksOnceAllWait(page, 'ws-a', NOTICE_ARRIVES_WITHIN_MS)

      pushUpstream(author, 'fix: login keeps the session')
      await fetchNow(page, ws)

      await heldThenHandedIn(
        page,
        [
          { backendId: 'claude', heard: claudeHeard },
          { backendId: 'codex', heard: codexHeard }
        ],
        { notices: path.join(env.userData, 'hook-sessions'), agents: env.home },
        marks,
        told,
        NOTICE_ARRIVES_WITHIN_MS
      )
    } finally {
      await quitAndClose(app)
    }
  })

  test('when a Codex session writes a file a Claude session in the same folder wrote, each is told the other changed it and to read it again: the waiting Claude session with its next prompt, its red dot as it was', async ({
    env
  }) => {
    test.setTimeout(180_000)
    checkoutWithOrigin(env.workspaces.a, env.home)
    installCodex(env)
    const shared = path.join(env.workspaces.a, 'shared.txt')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await claudeThenCodex(page, env, () =>
        writeSharedThenTurnDone(page, shared, 'claude', NOTICE_ARRIVES_WITHIN_MS)
      )

      await runIn(page, centerTerm(page), '/write shared.txt')
      const marks = await marksOnceAllWait(page, 'ws-a', NOTICE_ARRIVES_WITHIN_MS)

      await heldThenHandedIn(
        page,
        [
          { backendId: 'claude', heard: claudeHeard },
          { backendId: 'codex', heard: codexHeard, wroteJustNow: true }
        ],
        { notices: path.join(env.userData, 'hook-sessions'), agents: env.home },
        marks,
        toldSameFile,
        NOTICE_ARRIVES_WITHIN_MS
      )
    } finally {
      await quitAndClose(app)
    }
  })

  test('when origin/main moves, an Antigravity session open on a feature branch of that repository is told which commits came in, with its next prompt; its red dot stays as it was and no turn starts for it', async ({
    env
  }) => {
    test.setTimeout(180_000)
    const ws = env.workspaces.a
    const author = checkoutWithOrigin(ws, env.home)
    installAgy(env)
    trustInAgy(env, ws)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startAgy(page, 'ws-a', LOCAL_SESSION_BINDS_WITHIN_MS)
      await fetchNow(page, ws)
      const marks = await marksOnceAllWait(page, 'ws-a', NOTICE_ARRIVES_WITHIN_MS)

      pushUpstream(author, 'fix: login keeps the session')
      await fetchNow(page, ws)

      await heldThenHandedIn(
        page,
        [{ backendId: 'agy', heard: agyHeard }],
        { notices: path.join(env.userData, 'hook-sessions'), agents: env.home },
        marks,
        told,
        NOTICE_ARRIVES_WITHIN_MS
      )
    } finally {
      await quitAndClose(app)
    }
  })

  test('when an Antigravity session writes a file a Claude session in the same folder wrote, each is told the other changed it and to read it again: the waiting Claude session with its next prompt, its red dot as it was', async ({
    env
  }) => {
    test.setTimeout(180_000)
    checkoutWithOrigin(env.workspaces.a, env.home)
    installAgy(env)
    trustInAgy(env, env.workspaces.a)
    seedSettings(env, { hintsOff: true })
    const shared = path.join(env.workspaces.a, 'shared.txt')
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await startSessionIn(page, 'ws-a', { method: 'Claude' })
      await waitStartupTurnOver(page, 'ws-a')
      await writeSharedThenTurnDone(page, shared, 'claude', NOTICE_ARRIVES_WITHIN_MS)
      await startAgy(page, 'ws-a', LOCAL_SESSION_BINDS_WITHIN_MS)

      await runIn(page, centerTerm(page), '/write shared.txt')
      const marks = await marksOnceAllWait(page, 'ws-a', NOTICE_ARRIVES_WITHIN_MS)

      await heldThenHandedIn(
        page,
        [
          { backendId: 'claude', heard: claudeHeard },
          { backendId: 'agy', heard: agyHeard, wroteJustNow: true }
        ],
        { notices: path.join(env.userData, 'hook-sessions'), agents: env.home },
        marks,
        toldSameFile,
        NOTICE_ARRIVES_WITHIN_MS
      )
    } finally {
      await quitAndClose(app)
    }
  })

  test('on another machine over ssh, a Claude session and a Codex session on a feature branch are told with their next prompt there, when origin/main moves on that machine; their red dots stay as they were', async ({
    env
  }) => {
    test.setTimeout(300_000)
    installCodexOnFakeRemote(env)
    const author = checkoutWithOrigin(remoteDir(env), machineHome(env))
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true, method: 'Claude' })
      await expect(wsRows(page, REMOTE_WS_NAME)).toHaveClass(/\bst-waiting\b/, {
        timeout: 60_000
      })
      await newSessionInWith(page, REMOTE_WS_NAME, 'Codex')
      await expect(
        wsRows(page, REMOTE_WS_NAME).filter({ hasText: 'Codex fixture session' })
      ).toHaveClass(/st-waiting/, { timeout: 60_000 })
      await fetchNow(page, remoteKey(env))
      const marks = await marksOnceAllWait(page, REMOTE_WS_NAME, REMOTE_NOTICE_ARRIVES_WITHIN_MS)

      pushUpstream(author, 'fix: login keeps the session')
      await fetchNow(page, remoteKey(env))

      await heldThenHandedIn(
        page,
        [
          { backendId: 'claude', heard: claudeHeard },
          { backendId: 'codex', heard: codexHeard }
        ],
        {
          notices: path.join(machineHome(env), '.koloft', 'hook-sessions'),
          agents: machineHome(env)
        },
        marks,
        told,
        REMOTE_NOTICE_ARRIVES_WITHIN_MS
      )
    } finally {
      await quitAndClose(app)
      killFakeRemote(env)
    }
  })

  test('on another machine over ssh, an Antigravity session on a feature branch is told with its next prompt there, when origin/main moves on that machine; its red dot stays as it was', async ({
    env
  }) => {
    test.setTimeout(300_000)
    installAgy(env)
    installRemoteAgy(env)
    seedSettings(env, { hintsOff: true })
    const author = checkoutWithOrigin(remoteDir(env), machineHome(env))
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startAgy(page, REMOTE_WS_NAME, REMOTE_SESSION_BINDS_WITHIN_MS)
      await fetchNow(page, remoteKey(env))
      const marks = await marksOnceAllWait(page, REMOTE_WS_NAME, REMOTE_NOTICE_ARRIVES_WITHIN_MS)

      pushUpstream(author, 'fix: login keeps the session')
      await fetchNow(page, remoteKey(env))

      await heldThenHandedIn(
        page,
        [{ backendId: 'agy', heard: agyHeard }],
        {
          notices: path.join(machineHome(env), '.koloft', 'hook-sessions'),
          agents: machineHome(env)
        },
        marks,
        told,
        REMOTE_NOTICE_ARRIVES_WITHIN_MS
      )
    } finally {
      await quitAndClose(app)
      killFakeRemote(env)
    }
  })

  for (const agent of TAKEN_BACK_AFTER_A_RESTART) {
    test(`after a Koloft restart takes a remote ${agent.backendId} tab back, it is still told when origin/main moves, with its next prompt there, and only once`, async ({
      env
    }) => {
      test.setTimeout(360_000)
      agent.install(env)
      seedSettings(env, { hintsOff: true })
      const author = checkoutWithOrigin(remoteDir(env), machineHome(env))
      const notices = path.join(machineHome(env), '.koloft', 'hook-sessions')
      let startedTab = ''
      try {
        const { app, page } = await launchWithRemote(env)
        try {
          await addRemoteWorkspace(page, env)
          await agent.start(page)
          startedTab = await tabOf(page, agent.backendId)
          await expect
            .poll(() => fs.readFileSync(path.join(env.userData, 'open-tabs.json'), 'utf8'))
            .toContain(startedTab)
        } finally {
          await quitAndClose(app)
        }

        const app2 = await launchApp(env)
        try {
          const page2 = await app2.firstWindow()
          await waitBooted(page2)
          await bound(page2, agent.backendId, REMOTE_SESSION_BINDS_WITHIN_MS)
          await expect(wsRows(page2, REMOTE_WS_NAME).first()).toHaveClass(/\bst-(waiting|idle)\b/, {
            timeout: REMOTE_SESSION_BINDS_WITHIN_MS
          })
          const tab = await tabOf(page2, agent.backendId)
          await fetchNow(page2, remoteKey(env))
          pushUpstream(author, 'fix: login keeps the session')
          await fetchNow(page2, remoteKey(env))
          await expect
            .poll(
              () =>
                [startedTab, tab].some((id) => fs.existsSync(path.join(notices, `${id}.notice`))),
              { timeout: REMOTE_NOTICE_ARRIVES_WITHIN_MS }
            )
            .toBe(true)

          await page2.evaluate((id) => window.api.terminal.write(id, 'look again\r'), tab)
          await expect
            .poll(() => agent.heard(machineHome(env)), { timeout: REMOTE_NOTICE_ARRIVES_WITHIN_MS })
            .toMatch(told)

          const heardBefore = agent.heard(machineHome(env))
          const before = Date.now()
          await page2.evaluate((id) => window.api.terminal.write(id, 'once more\r'), tab)
          await expect
            .poll(
              async () =>
                (await pendingAttention(page2)).some(
                  (m) => m.tabId === tab && m.kind === 'turn-done' && m.at > before
                ),
              { timeout: REMOTE_NOTICE_ARRIVES_WITHIN_MS }
            )
            .toBe(true)
          expect(agent.heard(machineHome(env)).slice(heardBefore.length)).not.toMatch(told)
        } finally {
          await quitAndClose(app2)
        }
      } finally {
        killFakeRemote(env)
      }
    })
  }

  for (const agent of TAKEN_BACK_AFTER_A_RESTART) {
    test(`a notice a remote ${agent.backendId} tab had not read when Koloft quit is still told, in front of the next one, once a Koloft restart takes the tab back`, async ({
      env
    }) => {
      test.setTimeout(360_000)
      agent.install(env)
      seedSettings(env, { hintsOff: true })
      const author = checkoutWithOrigin(remoteDir(env), machineHome(env))
      const notices = path.join(machineHome(env), '.koloft', 'hook-sessions')
      const noticeLeft = (): boolean =>
        fs.existsSync(notices) && fs.readdirSync(notices).some((f) => f.endsWith('.notice'))
      try {
        const { app, page } = await launchWithRemote(env)
        try {
          await addRemoteWorkspace(page, env)
          await agent.start(page)
          const startedTab = await tabOf(page, agent.backendId)
          await fetchNow(page, remoteKey(env))
          pushUpstream(author, 'fix: login keeps the session')
          await fetchNow(page, remoteKey(env))
          await expect.poll(noticeLeft, { timeout: REMOTE_NOTICE_ARRIVES_WITHIN_MS }).toBe(true)
          await expect
            .poll(() => fs.readFileSync(path.join(env.userData, 'open-tabs.json'), 'utf8'))
            .toContain(startedTab)
        } finally {
          await quitAndClose(app)
        }
        expect(agent.heard(machineHome(env))).not.toMatch(told)

        const app2 = await launchApp(env)
        try {
          const page2 = await app2.firstWindow()
          await waitBooted(page2)
          await bound(page2, agent.backendId, REMOTE_SESSION_BINDS_WITHIN_MS)
          await expect(wsRows(page2, REMOTE_WS_NAME).first()).toHaveClass(/\bst-(waiting|idle)\b/, {
            timeout: REMOTE_SESSION_BINDS_WITHIN_MS
          })
          const tab = await tabOf(page2, agent.backendId)
          await fetchNow(page2, remoteKey(env))
          pushUpstream(author, 'feat: a second move')
          await fetchNow(page2, remoteKey(env))
          await expect
            .poll(
              () =>
                fs
                  .readdirSync(notices)
                  .filter((f) => f.endsWith('.notice'))
                  .some((f) => fs.readFileSync(path.join(notices, f), 'utf8').includes('second')),
              { timeout: REMOTE_NOTICE_ARRIVES_WITHIN_MS }
            )
            .toBe(true)

          await page2.evaluate((id) => window.api.terminal.write(id, 'look again\r'), tab)
          await expect
            .poll(() => agent.heard(machineHome(env)), { timeout: REMOTE_NOTICE_ARRIVES_WITHIN_MS })
            .toMatch(/"feat: a second move"/)
          expect(agent.heard(machineHome(env))).toMatch(told)
        } finally {
          await quitAndClose(app2)
        }
      } finally {
        killFakeRemote(env)
      }
    })
  }

  test('on another machine over ssh, when a Codex session writes a file a Claude session in the same folder wrote, each is told the other changed it and to read it again: the waiting Claude session with its next prompt, its red dot as it was', async ({
    env
  }) => {
    test.setTimeout(300_000)
    installCodexOnFakeRemote(env)
    checkoutWithOrigin(remoteDir(env), machineHome(env))
    const shared = path.join(remoteDir(env), 'shared.txt')
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true, method: 'Claude' })
      await expect(wsRows(page, REMOTE_WS_NAME)).toHaveClass(/\bst-waiting\b/, {
        timeout: 60_000
      })
      await writeSharedThenTurnDone(page, shared, 'claude', REMOTE_NOTICE_ARRIVES_WITHIN_MS)
      await newSessionInWith(page, REMOTE_WS_NAME, 'Codex')
      await expect(
        wsRows(page, REMOTE_WS_NAME).filter({ hasText: 'Codex fixture session' })
      ).toHaveClass(/st-waiting/, { timeout: 60_000 })

      await writeSharedThenTurnDone(page, shared, 'codex', REMOTE_NOTICE_ARRIVES_WITHIN_MS)
      const marks = await marksOnceAllWait(page, REMOTE_WS_NAME, REMOTE_NOTICE_ARRIVES_WITHIN_MS)

      await heldThenHandedIn(
        page,
        [
          { backendId: 'claude', heard: claudeHeard },
          { backendId: 'codex', heard: codexHeard, wroteJustNow: true }
        ],
        {
          notices: path.join(machineHome(env), '.koloft', 'hook-sessions'),
          agents: machineHome(env)
        },
        marks,
        toldSameFile,
        REMOTE_NOTICE_ARRIVES_WITHIN_MS
      )
    } finally {
      await quitAndClose(app)
      killFakeRemote(env)
    }
  })

  test('on another machine over ssh, when an Antigravity session writes a file a Claude session in the same folder wrote, each is told the other changed it and to read it again: the waiting Claude session with its next prompt, its red dot as it was', async ({
    env
  }) => {
    test.setTimeout(300_000)
    installAgy(env)
    installRemoteAgy(env)
    seedSettings(env, { hintsOff: true })
    checkoutWithOrigin(remoteDir(env), machineHome(env))
    const shared = path.join(remoteDir(env), 'shared.txt')
    const { app, page } = await launchWithRemote(env)
    try {
      await addRemoteWorkspace(page, env)
      await startSessionIn(page, REMOTE_WS_NAME, { remote: true, method: 'Claude' })
      await expect(wsRows(page, REMOTE_WS_NAME)).toHaveClass(/\bst-waiting\b/, {
        timeout: 60_000
      })
      await writeSharedThenTurnDone(page, shared, 'claude', REMOTE_NOTICE_ARRIVES_WITHIN_MS)
      await startAgy(page, REMOTE_WS_NAME, REMOTE_SESSION_BINDS_WITHIN_MS)

      await writeSharedThenTurnDone(page, shared, 'agy', REMOTE_NOTICE_ARRIVES_WITHIN_MS)
      const marks = await marksOnceAllWait(page, REMOTE_WS_NAME, REMOTE_NOTICE_ARRIVES_WITHIN_MS)

      await heldThenHandedIn(
        page,
        [
          { backendId: 'claude', heard: claudeHeard },
          { backendId: 'agy', heard: agyHeard, wroteJustNow: true }
        ],
        {
          notices: path.join(machineHome(env), '.koloft', 'hook-sessions'),
          agents: machineHome(env)
        },
        marks,
        toldSameFile,
        REMOTE_NOTICE_ARRIVES_WITHIN_MS
      )
    } finally {
      await quitAndClose(app)
      killFakeRemote(env)
    }
  })
})
