import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-session-accounts-'))
  return { app: { getPath: () => base, getName: () => 'koloft', isPackaged: false } }
})

import { app } from 'electron'
import type { UsageSnapshot } from '../../src/shared/types'
import {
  claudeAccountsOf,
  type ClaudeAccountDeps
} from '../../src/agents/claude/main/claudeAccounts'
import { SCORE_PER_LIVE_SESSION } from '../../src/main/accountPicker'
import { upsertAccountMeta } from '../../src/main/accounts'
import { BackgroundFile } from '../../src/main/backgroundFile'
import { SESSIONS_REMEMBERED } from '../../src/main/keptBySession'
import { SessionAccounts } from '../../src/main/sessionAccounts'
import { meta, usage } from './helpers/accounts'
import { newTracker, useSessionTrackers, type SessionTracker } from './helpers/sessionTracker'

const fileIn = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-accounts-'))
  onTestFinished(async () => {
    await BackgroundFile.whenAllWritten()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return path.join(dir, 'session-accounts.json')
}

describe('SessionAccounts', () => {
  it('remembers which account each Claude and Codex session ran on, and its kind when known, across a restart, the picked one first', () => {
    const file = fileIn()
    const before = new SessionAccounts(file)
    before.note([
      {
        backendId: 'claude',
        sessionId: 's1',
        account: 'reported',
        pickedAccount: 'picked',
        pickedAccountKind: 'custom'
      },
      { backendId: 'claude', sessionId: 's2', account: 'reported' },
      {
        backendId: 'codex',
        sessionId: 's1',
        pickedAccount: 'home',
        pickedAccountKind: 'codex-home'
      },
      { backendId: 'claude', sessionId: '', pickedAccount: 'nobody' },
      { backendId: 'claude', sessionId: 's3' }
    ])
    before.flushSync()
    const after = new SessionAccounts(file)
    expect(after.of('claude', 's1')).toEqual({ name: 'picked', kind: 'custom' })
    expect(after.of('claude', 's2')).toEqual({ name: 'reported' })
    expect(after.of('codex', 's1')).toEqual({ name: 'home', kind: 'codex-home' })
    expect(after.of('claude', 's3')).toBeUndefined()
    expect(after.of('claude', undefined)).toBeUndefined()
  })

  it('keeps only the most recently noted sessions', () => {
    const file = fileIn()
    const accounts = new SessionAccounts(file)
    accounts.note([{ backendId: 'claude', sessionId: 'oldest', pickedAccount: 'a' }])
    accounts.note([{ backendId: 'claude', sessionId: 'kept', pickedAccount: 'a' }])
    accounts.note(
      Array.from({ length: SESSIONS_REMEMBERED - 1 }, (_, i) => ({
        backendId: 'claude' as const,
        sessionId: `s${i}`,
        pickedAccount: 'a'
      }))
    )
    accounts.note([{ backendId: 'claude', sessionId: 'kept', pickedAccount: 'b' }])
    expect(accounts.of('claude', 'oldest')).toBeUndefined()
    expect(accounts.of('claude', 'kept')).toEqual({ name: 'b' })
    expect(accounts.of('claude', 's0')).toEqual({ name: 'a' })
  })
})

describe('picking a Claude Code account when a sign-in, an endpoint and an API key account are all named "work"', () => {
  useSessionTrackers()
  beforeAll(() => {
    for (const name of ['work', 'other']) upsertAccountMeta(meta({ name }))
    upsertAccountMeta(meta({ name: 'work', kind: 'apikey' }))
    upsertAccountMeta(
      meta({ name: 'work', kind: 'custom', baseUrl: 'http://127.0.0.1:9', model: 'm' })
    )
  })
  afterAll(() => fs.rmSync(app.getPath('userData'), { recursive: true, force: true }))

  const SESSION = 's1'
  const pickedSignIn = async (
    used: { work: number; other: number },
    tracker: SessionTracker,
    sessionAccounts: SessionAccounts,
    resumeSessionId?: string
  ): Promise<string | null> => {
    const snapshot = (u7: number): UsageSnapshot => usage({ u7, at: Date.now() })
    const { pickForLaunch } = claudeAccountsOf({
      savedUsage: new Map([
        ['oauth:work', snapshot(used.work)],
        ['oauth:other', snapshot(used.other)]
      ]),
      tracker,
      sessionAccounts
    } as unknown as ClaudeAccountDeps)
    const { res } = await pickForLaunch(undefined, resumeSessionId)
    expect(res).toMatchObject({ kind: 'oauth' })
    return res.account
  }
  const onceKoloftRestarts = (file: string, before: SessionAccounts): SessionAccounts => {
    before.flushSync()
    return new SessionAccounts(file)
  }
  const ranOn = (kind: 'oauth' | 'custom' | 'apikey') => ({
    backendId: 'claude' as const,
    sessionId: SESSION,
    pickedAccount: 'work',
    pickedAccountKind: kind
  })
  const REPORTED_BY_NAME_ONLY = {
    backendId: 'claude' as const,
    sessionId: SESSION,
    account: 'work'
  }

  const WORK_HAS_MORE_ROOM_BY_TWO_TABS = { work: 0.1, other: 0.1 + 2 * SCORE_PER_LIVE_SESSION }
  const TABS = ['pty-1', 'pty-2', 'pty-3']
  const openTab = (tracker: SessionTracker, tab: string): void =>
    tracker.track(tab, '/w', { host: 'devbox', projectsRoot: '/mirror', tmuxName: `k-${tab}` })

  it.each([
    { kind: 'oauth', goesTo: 'other' },
    { kind: 'custom', goesTo: 'work' },
    { kind: 'apikey', goesTo: 'work' }
  ] as const)(
    'three tabs open on the $kind account "work" send a new tab to the sign-in account "$goesTo"',
    async ({ kind, goesTo }) => {
      const tracker = newTracker()
      for (const tab of TABS) {
        openTab(tracker, tab)
        tracker.setPickedAccount(tab, 'work', kind)
      }
      expect(
        await pickedSignIn(WORK_HAS_MORE_ROOM_BY_TWO_TABS, tracker, new SessionAccounts(fileIn()))
      ).toBe(goesTo)
    }
  )

  it('three remote tabs on the endpoint account "work" still do not count on the sign-in account "work" once Koloft restarted and attached to them again, when their hooks report only its name', async () => {
    const file = fileIn()
    const before = new SessionAccounts(file)
    before.note(TABS.map((tab) => ({ ...ranOn('custom'), sessionId: `sid-${tab}` })))
    const after = onceKoloftRestarts(file, before)
    const tracker = newTracker()
    for (const tab of TABS) {
      openTab(tracker, tab)
      tracker.bindSession(tab, '', `sid-${tab}`, '/w', 'work', 'startup')
    }
    after.note(tracker.list().map((s) => ({ ...s, backendId: 'claude' as const })))
    expect(await pickedSignIn(WORK_HAS_MORE_ROOM_BY_TWO_TABS, tracker, after)).toBe('work')
  })

  const WORK_IS_BUSIER_BUT_HAS_ROOM = { work: 0.6, other: 0.1 }
  it.each<{ ran: string; goesTo: string; write(file: string): void }>([
    {
      ran: 'on the sign-in account',
      goesTo: 'work',
      write: (file) => noteAndQuit(file, ranOn('oauth'))
    },
    {
      ran: 'on the endpoint account',
      goesTo: 'other',
      write: (file) => noteAndQuit(file, ranOn('custom'))
    },
    {
      ran: 'on the API key account',
      goesTo: 'other',
      write: (file) => noteAndQuit(file, ranOn('apikey'))
    },
    {
      ran: 'on the endpoint account, then ran on through a restart of Koloft after which its hook reported only the name,',
      goesTo: 'other',
      write: (file) => {
        noteAndQuit(file, ranOn('custom'))
        noteAndQuit(file, REPORTED_BY_NAME_ONLY)
      }
    },
    {
      ran: 'on the endpoint account and then on the sign-in account',
      goesTo: 'work',
      write: (file) => {
        noteAndQuit(file, ranOn('custom'))
        noteAndQuit(file, ranOn('oauth'))
      }
    },
    {
      ran: 'under an older Koloft, which kept only the name,',
      goesTo: 'work',
      write: (file) => fs.writeFileSync(file, JSON.stringify({ [`claude:${SESSION}`]: 'work' }))
    }
  ])(
    'a session that last ran $ran resumes on the sign-in account "$goesTo"',
    async ({ goesTo, write }) => {
      const file = fileIn()
      write(file)
      expect(
        await pickedSignIn(
          WORK_IS_BUSIER_BUT_HAS_ROOM,
          newTracker(),
          new SessionAccounts(file),
          SESSION
        )
      ).toBe(goesTo)
    }
  )

  function noteAndQuit(file: string, session: Parameters<SessionAccounts['note']>[0][number]) {
    const accounts = new SessionAccounts(file)
    accounts.note([session])
    accounts.flushSync()
  }
})
