import { describe, expect, it } from 'vitest'
import type { SessionInfo, SessionStatus } from '@shared/types'
import { SHIM_FOUND_NO_ACCOUNT_EXIT } from '@shared/accountUsage'
import { SHIM_FOUND_NO_ACCOUNT_NOTICE } from '../../src/agents/claude/shared/shimFoundNoAccount'
import {
  closeConfirmBody,
  closeTabIntent,
  CLOSE_CONFIRM_TITLE,
  endedNoticeText,
  fullCloseBody,
  fullCloseTarget,
  unexpectedExitWanted,
  unsavedBody,
  unsavedFilesPhrase,
  whyItEnded
} from '../../src/renderer/src/closeSession'

const WHY = whyItEnded({ exitCode: 1 }, 'claude', true)

describe('unexpectedExitWanted', () => {
  const crash = { exitCode: 1, unexpected: true as const }
  it('keeps an ordinary claude tab that main says ended badly on its own', () => {
    expect(unexpectedExitWanted({ kind: 'claude', sessionId: 's1' }, crash, false)).toBe(true)
    expect(unexpectedExitWanted({ kind: 'claude' }, crash, false)).toBe(true)
  })
  it('reports Codex crashes using its own source', () => {
    expect(unexpectedExitWanted({ kind: 'codex', sessionId: 'codex:local:a' }, crash, false)).toBe(
      true
    )
  })
  it('does not want it for an exit main did not call unexpected, or for a tab that is not a conversation', () => {
    expect(unexpectedExitWanted({ kind: 'claude', sessionId: 's1' }, {}, false)).toBe(false)
    expect(unexpectedExitWanted({ kind: 'terminal' }, crash, false)).toBe(false)
    expect(unexpectedExitWanted(undefined, crash, false)).toBe(false)
  })
  it('stands aside for a scheduled run that never started, but keeps one Scheduled tasks says had started, though a fresh run’s tab carries no session id of its own', () => {
    expect(unexpectedExitWanted({ kind: 'claude', jobId: 'j1' }, crash, false)).toBe(false)
    expect(unexpectedExitWanted({ kind: 'claude', jobId: 'j1' }, crash, true)).toBe(true)
    expect(
      unexpectedExitWanted({ kind: 'claude', jobId: 'j1', sessionId: 's1' }, crash, false)
    ).toBe(true)
  })
})

const sess = (tabId: string, over: Partial<SessionInfo> = {}): SessionInfo => ({
  tabId,
  backendId: 'claude',
  host: 'local',
  sessionId: 'sid-' + tabId,
  title: 'Refactor session management',
  cwd: '/w',
  treeRoot: '/w',
  files: [],
  alive: true,
  updatedAt: 0,
  ...over
})

const tab = (
  id: string,
  kind: 'claude' | 'shell' = 'claude'
): { id: string; kind: 'claude' | 'shell'; title: string } => ({
  id,
  kind,
  title: 'Claude'
})

describe('closeTabIntent (D3 ⌘W gate)', () => {
  it('asks before closing a working session, naming it', () => {
    expect(closeTabIntent(tab('t1'), [sess('t1', { status: 'working' })])).toEqual({
      kind: 'confirm',
      status: 'working',
      title: 'Refactor session management'
    })
  })

  it('asks before closing a session parked on a permission prompt', () => {
    expect(closeTabIntent(tab('t1'), [sess('t1', { status: 'approval' })])).toEqual({
      kind: 'confirm',
      status: 'approval',
      title: 'Refactor session management'
    })
  })

  it('closes an idle / waiting / statusless session silently', () => {
    for (const status of [undefined, 'idle', 'waiting'] as (SessionStatus | undefined)[]) {
      expect(closeTabIntent(tab('t1'), [sess('t1', { status })]), String(status)).toEqual({
        kind: 'close'
      })
    }
  })

  it('closes a PENDING launch silently — ⌘W stays its Cancel (T-KEY-02)', () => {
    const pending = sess('t1', { sessionId: '', status: 'working' })
    expect(closeTabIntent(tab('t1'), [pending])).toEqual({ kind: 'close' })
  })

  it('closes a kept tab whose agent died at once, even while the session list has not yet heard it stopped working', () => {
    const kept = { ...tab('t1'), ended: { note: 'killed (signal 9)' } }
    expect(closeTabIntent(kept, [sess('t1', { status: 'working' })])).toEqual({ kind: 'close' })
  })

  it('closes a tab whose session is already gone', () => {
    expect(closeTabIntent(tab('t1'), [])).toEqual({ kind: 'close' })
    expect(closeTabIntent(tab('t1'), [sess('t1', { alive: false, status: 'working' })])).toEqual({
      kind: 'close'
    })
  })

  it('asks for a working session hosted by a shell tab — the session is what is at risk', () => {
    expect(closeTabIntent(tab('t1', 'shell'), [sess('t1', { status: 'working' })])).toEqual({
      kind: 'confirm',
      status: 'working',
      title: 'Refactor session management'
    })
  })

  // CODEX§21
  it('asks before closing a tab at rest that a conversation left while it worked still runs in, naming that conversation, by a plain close and by a close for good', () => {
    const left = { sessionId: 'sid-left', title: 'Fix login', status: 'working' as const }
    const holdsIt = [sess('t1', { status: 'waiting', unseen: [left] })]
    expect(closeTabIntent(tab('t1'), holdsIt)).toEqual({
      kind: 'confirm',
      status: 'working',
      title: 'Fix login'
    })
    const target = fullCloseTarget(tab('t1'), holdsIt)
    expect(target).toMatchObject({ sessionId: 'sid-t1', title: 'Refactor session management' })
    const body = fullCloseBody(target!)
    expect(body).toMatch(/^"Fix login" is still working/)
    expect(body).toContain('Closing "Refactor session management" for good')
  })

  // CODEX§21
  it('names the busy conversation on screen first, then each one left working in that tab that closing also stops', () => {
    const left = (title: string) => ({ sessionId: title, title, status: 'working' as const })
    const unseen = [left('Fix login'), left('Write docs')]
    const holdsThem = [sess('t1', { status: 'approval', unseen })]
    const intent = closeTabIntent(tab('t1'), holdsThem)
    if (intent.kind !== 'confirm') throw new Error('it did not ask')
    const inOrder =
      /^"Refactor session management" has a pending permission prompt\..*also stops "Fix login", "Write docs"\./
    expect(closeConfirmBody(intent.title, intent.status, [], intent.also)).toMatch(inOrder)
    expect(fullCloseBody(fullCloseTarget(tab('t1'), holdsThem)!)).toMatch(inOrder)
  })

  it('does nothing with no active tab', () => {
    expect(closeTabIntent(undefined, [sess('t1', { status: 'working' })])).toEqual({ kind: 'none' })
  })
})

describe('fullCloseTarget (which tab ⌘W closes for good)', () => {
  it('closes a bound agent tab for good, naming it and saying when it is still busy', () => {
    expect(fullCloseTarget(tab('t1'), [sess('t1', { status: 'working' })])).toEqual({
      tabId: 't1',
      sessionId: 'sid-t1',
      title: 'Refactor session management',
      busy: { status: 'working', title: 'Refactor session management' }
    })
    expect(fullCloseTarget(tab('t1'), [sess('t1', { status: 'waiting' })])).toEqual({
      tabId: 't1',
      sessionId: 'sid-t1',
      title: 'Refactor session management'
    })
  })

  it('closes a sleeping or still-resuming tab for good by the session id the tab kept', () => {
    expect(fullCloseTarget({ ...tab('t1'), sessionId: 'kept', asleep: true }, [])).toEqual({
      tabId: 't1',
      sessionId: 'kept',
      title: 'Claude'
    })
    expect(
      fullCloseTarget({ ...tab('t1'), sessionId: 'kept', resuming: true }, [
        sess('t1', { sessionId: '' })
      ])
    ).toMatchObject({ tabId: 't1', sessionId: 'kept' })
  })

  it('leaves to a plain tab close a tab whose old session id may belong to a session it already left', () => {
    expect(
      fullCloseTarget({ ...tab('t1'), sessionId: 'old' }, [sess('t1', { sessionId: '' })])
    ).toBeNull()
  })

  it('allows an unexpectedly ended agent tab with a session id to close for good without restarting it, while still excluding scheduled runs, the butler and plain ended tabs', () => {
    expect(
      fullCloseTarget(
        {
          ...tab('t1'),
          sessionId: 'sid-ended',
          ended: { note: 'exit 1', why: WHY, row: { title: 'Fix auth' } }
        },
        []
      )
    ).toEqual({
      tabId: 't1',
      sessionId: 'sid-ended',
      title: 'Fix auth'
    })
    expect(fullCloseTarget({ ...tab('t1'), ended: { note: 'exit 1', why: WHY } }, [])).toBeNull()
    expect(
      fullCloseTarget(
        {
          ...tab('t1'),
          sessionId: 'sid-cron',
          jobId: 'j1',
          ended: { note: 'exit 1', why: WHY }
        },
        []
      )
    ).toBeNull()
    expect(
      fullCloseTarget(
        {
          ...tab('t1'),
          sessionId: 'sid-butler',
          ended: { note: 'exit 1', why: WHY, overseer: true }
        },
        []
      )
    ).toBeNull()
  })

  it('leaves to a plain tab close: no tab, a shell tab, a launch not bound yet, an ended tab, a scheduled run, the butler', () => {
    expect(fullCloseTarget(undefined, [sess('t1')])).toBeNull()
    expect(fullCloseTarget(tab('t1', 'shell'), [sess('t1')])).toBeNull()
    expect(fullCloseTarget(tab('t1'), [sess('t1', { sessionId: '' })])).toBeNull()
    expect(fullCloseTarget({ ...tab('t1'), ended: { note: 'x' } }, [sess('t1')])).toBeNull()
    expect(fullCloseTarget({ ...tab('t1'), jobId: 'j1' }, [sess('t1')])).toBeNull()
    expect(fullCloseTarget(tab('t1'), [sess('t1', { overseer: true })])).toBeNull()
  })
})

describe('close confirmation copy (§3.1)', () => {
  it('names the session and promises it survives, per status', () => {
    expect(CLOSE_CONFIRM_TITLE).toBe('Close running session?')
    expect(closeConfirmBody('My run', 'working')).toBe(
      '"My run" is still working on a task. Closing will interrupt the current turn. The session stays in the list and can be resumed anytime.'
    )
    expect(closeConfirmBody('My run', 'approval')).toBe(
      '"My run" has a pending permission prompt. Closing will discard it. The session stays in the list and can be resumed anytime.'
    )
  })
})

describe('unsaved-changes copy (§03 figure 3)', () => {
  it('names the file when there is one', () => {
    expect(unsavedFilesPhrase(['apps/api/.env'])).toBe('apps/api/.env')
  })

  it('joins two with "and", and three with a comma plus "and"', () => {
    expect(unsavedFilesPhrase(['a.txt', 'b.txt'])).toBe('a.txt and b.txt')
    expect(unsavedFilesPhrase(['a.txt', 'b.txt', 'c.txt'])).toBe('a.txt, b.txt and c.txt')
  })

  it('collapses to a count past three — four names no longer read as a sentence', () => {
    expect(unsavedFilesPhrase(['a', 'b', 'c', 'd'])).toBe('4 files')
    expect(unsavedFilesPhrase(['a', 'b', 'c', 'd', 'e', 'f', 'g'])).toBe('7 files')
  })

  it('says what is lost and that nothing is kept behind the scenes', () => {
    expect(unsavedBody(['apps/api/.env'])).toBe(
      'Unsaved changes in apps/api/.env. Closing loses them — Koloft keeps no drafts.'
    )
    expect(unsavedBody(['a', 'b', 'c', 'd'])).toBe(
      'Unsaved changes in 4 files. Closing loses them — Koloft keeps no drafts.'
    )
  })
})

describe('closeConfirmBody with unsaved files (B-25 merged dialog)', () => {
  it('leaves the copy untouched when nothing is dirty', () => {
    expect(closeConfirmBody('My run', 'working')).toBe(closeConfirmBody('My run', 'working', []))
  })

  it('splices the file warning in, naming the file', () => {
    expect(closeConfirmBody('My run', 'working', ['apps/api/.env'])).toBe(
      '"My run" is still working on a task. Closing will interrupt the current turn.' +
        ' It also has unsaved changes in apps/api/.env, which closing will lose.' +
        ' The session stays in the list and can be resumed anytime.'
    )
  })

  it('collapses to a count past three, on the approval variant too', () => {
    expect(closeConfirmBody('My run', 'approval', ['a', 'b', 'c', 'd'])).toBe(
      '"My run" has a pending permission prompt. Closing will discard it.' +
        ' It also has unsaved changes in 4 files, which closing will lose.' +
        ' The session stays in the list and can be resumed anytime.'
    )
  })
})

// PLATFORM§29
describe('whyItEnded and endedNoticeText (what a tab says when nobody meant its session to end)', () => {
  const SAID_THE_SAME_EVERYWHERE = (words: string): object => ({
    fromOutside: false,
    onItsRow: words,
    onItsBar: words,
    onItsScreen: words
  })

  it.each([
    ['a signal', { exitCode: 0, signal: 15 }, 'signal 15'],
    ['the code of a signal, as Claude and a shell pass it on', { exitCode: 143 }, 'exit code 143'],
    ['the code of a force quit', { exitCode: 137 }, 'exit code 137'],
    [
      'code 0, which only an agent nobody asked to quit gets here with',
      { exitCode: 0 },
      'exit code 0'
    ]
  ])('an agent that ended with %s was ended by something outside Koloft', (_how, exit, shown) => {
    expect(whyItEnded(exit, 'claude', true)).toEqual({
      fromOutside: true,
      beforeItStarted: false,
      onItsRow: 'Ended by something outside Koloft',
      onItsBar: 'Something outside Koloft ended this session',
      onItsScreen: `Ended by something outside Koloft (${shown})`
    })
  })

  it('an agent that crashed by itself, with an error code or a signal no other program sends, or that the owner ended with Ctrl+C, stopped with an error, named by its own agent', () => {
    expect(whyItEnded({ exitCode: 1 }, 'claude', true)).toMatchObject(
      SAID_THE_SAME_EVERYWHERE('Claude stopped with an error (exit code 1)')
    )
    for (const signal of [11, 2])
      expect(whyItEnded({ exitCode: 0, signal }, 'codex', true)).toMatchObject(
        SAID_THE_SAME_EVERYWHERE(`Codex stopped with an error (signal ${signal})`)
      )
    expect(whyItEnded({ exitCode: 130 }, 'claude', true)).toMatchObject(
      SAID_THE_SAME_EVERYWHERE('Claude stopped with an error (exit code 130)')
    )
  })

  it('says the agent closed before the session started when the tab never bound one, keeping the code as the only clue left', () => {
    expect(whyItEnded({ exitCode: 3 }, 'codex', false)).toMatchObject({
      ...SAID_THE_SAME_EVERYWHERE('Codex closed before the session started (exit code 3)'),
      beforeItStarted: true
    })
    expect(whyItEnded({ exitCode: 0, signal: 9 }, 'codex', false)).toMatchObject({
      ...SAID_THE_SAME_EVERYWHERE('Codex closed before the session started (signal 9)'),
      beforeItStarted: true
    })
  })

  // ADR-0030
  it('says what is wrong with the Claude accounts when the claude shim refused a start, and the general line when main found nothing wrong with them', () => {
    const accountIssue = '"me" is not signed in — sign in again in Settings ▸ Accounts.'
    const said = (exit: Parameters<typeof whyItEnded>[0]): string =>
      whyItEnded(exit, 'claude', false).onItsScreen
    expect(said({ exitCode: SHIM_FOUND_NO_ACCOUNT_EXIT, accountIssue })).toBe(accountIssue)
    expect(said({ exitCode: SHIM_FOUND_NO_ACCOUNT_EXIT })).toBe(SHIM_FOUND_NO_ACCOUNT_NOTICE)
  })

  it('reads exit 78 as an ordinary end for a Codex or Antigravity tab, whose shim refuses only in a tool terminal, even with an account issue on hand', () => {
    const accountIssue = 'No Codex account can be used — check Settings ▸ Accounts.'
    expect(
      whyItEnded({ exitCode: SHIM_FOUND_NO_ACCOUNT_EXIT, accountIssue }, 'codex', true).onItsScreen
    ).toBe('Codex stopped with an error (exit code 78)')
    expect(whyItEnded({ exitCode: SHIM_FOUND_NO_ACCOUNT_EXIT }, 'agy', false).onItsScreen).toBe(
      'Antigravity closed before the session started (exit code 78)'
    )
  })

  it('the one message names a session that ended alone, counts several, and blames something outside Koloft only when that ended every one of them', () => {
    const killed = { title: 'Fix auth', why: whyItEnded({ exitCode: 143 }, 'claude', true) }
    const crashed = { title: 'Docs', why: whyItEnded({ exitCode: 1 }, 'codex', true) }
    expect(endedNoticeText([killed])).toBe('“Fix auth” was ended by something outside Koloft')
    expect(endedNoticeText([crashed])).toBe('“Docs”: Codex stopped with an error (exit code 1)')
    expect(endedNoticeText([killed, killed, killed])).toBe(
      '3 sessions were ended by something outside Koloft'
    )
    expect(endedNoticeText([killed, crashed])).toBe('2 sessions ended unexpectedly')
  })
})
