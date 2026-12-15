import { describe, it, expect } from 'vitest'
import {
  route,
  routeHighInboxCard,
  dockBadgeText,
  dockBadgeTextFor,
  notificationTitle
} from '../../src/main/notifyRouter'
import {
  PLACEHOLDER_TITLES,
  type AttentionEvent,
  type AttentionKind,
  type Settings
} from '../../src/shared/types'
import { SESSION_BACKENDS, sessionKey } from '../../src/shared/sessionBackend'
import { AGENT_OF_UNNAMED_OLD_DATA } from '../../src/core/agent/registry'
import { DEFAULT_SETTINGS } from '../../src/shared/settingsOps'

const ev = (kind: AttentionKind): AttentionEvent => ({ tabId: 'tab-A', kind, at: 1 })
const settings = (o: Partial<Settings> = {}): Settings => ({ ...DEFAULT_SETTINGS, ...o })

const FOCUSED = true
const UNFOCUSED = false

const KINDS: AttentionKind[] = ['turn-done', 'turn-failed', 'approval', 'exited']

describe('notifyRouter — where the user is decides whether to interrupt at all', () => {
  it('unfocused / minimized → OS notification', () => {
    for (const kind of KINDS) {
      expect(route(ev(kind), UNFOCUSED, settings()).os).toBe(true)
    }
  })

  it('focused → NO outlet: the user is at the app, and the status dot is on screen', () => {
    for (const kind of KINDS) {
      expect(route(ev(kind), FOCUSED, settings())).toEqual({ os: false, sound: false })
    }
  })
})

describe('notifyRouter — a disabled category (D3) emits through NO outlet', () => {
  const cases: Array<[AttentionKind, keyof Settings]> = [
    ['turn-done', 'notifyTurnDone'],
    ['turn-failed', 'notifyExited'],
    ['approval', 'notifyApproval'],
    ['exited', 'notifyExited']
  ]
  for (const [kind, flag] of cases) {
    it(`${kind} off → no OS notification and no sound, focused or not`, () => {
      const s = settings({ [flag]: false, notifyApprovalSound: true })
      for (const focused of [FOCUSED, UNFOCUSED]) {
        expect(route(ev(kind), focused, s)).toEqual({ os: false, sound: false })
      }
    })
  }

  it('disabling one category leaves the others notifying', () => {
    const s = settings({ notifyTurnDone: false })
    expect(route(ev('turn-done'), UNFOCUSED, s).os).toBe(false)
    expect(route(ev('turn-failed'), UNFOCUSED, s).os).toBe(true)
    expect(route(ev('approval'), UNFOCUSED, s).os).toBe(true)
    expect(route(ev('exited'), UNFOCUSED, s).os).toBe(true)
  })
})

describe('notifyRouter — sound is opt-in, approval-only, and focus-independent', () => {
  it('approval + sound enabled → sound true whether focused or not', () => {
    const s = settings({ notifyApprovalSound: true })
    expect(route(ev('approval'), FOCUSED, s)).toEqual({ os: false, sound: true })
    expect(route(ev('approval'), UNFOCUSED, s)).toEqual({ os: true, sound: true })
  })

  it('no sound for the tab the user is watching in a focused window — its red dot is enough', () => {
    const s = settings({ notifyApprovalSound: true })
    expect(route(ev('approval'), FOCUSED, s, 'tab-A')).toEqual({ os: false, sound: false })
    expect(route(ev('approval'), UNFOCUSED, s, 'tab-A')).toEqual({ os: true, sound: true })
  })

  it('approval with sound OFF (the default) → no sound', () => {
    expect(route(ev('approval'), FOCUSED, settings()).sound).toBe(false)
    expect(route(ev('approval'), UNFOCUSED, settings()).sound).toBe(false)
  })

  it('turn-done / turn-failed / exited never beep, even with the approval-sound setting on', () => {
    const s = settings({ notifyApprovalSound: true })
    expect(route(ev('turn-done'), UNFOCUSED, s).sound).toBe(false)
    expect(route(ev('turn-failed'), UNFOCUSED, s).sound).toBe(false)
    expect(route(ev('exited'), UNFOCUSED, s).sound).toBe(false)
  })
})

describe('notificationTitle — what the OS notification is headed with', () => {
  const noTab = (): undefined => undefined

  it('a titled session is named by its title', () => {
    expect(notificationTitle({ ...ev('turn-done'), title: 'Fix the login page' }, noTab)).toBe(
      'Fix the login page'
    )
  })

  it('an untitled session is named by the placeholder title of its own agent, read from its session key', () => {
    for (const backendId of SESSION_BACKENDS) {
      const sessionId = sessionKey({ backendId, sourceId: 'local', nativeSessionId: 'a1' })
      expect(notificationTitle({ ...ev('approval'), sessionId }, noTab)).toBe(
        PLACEHOLDER_TITLES[backendId]
      )
    }
  })

  it('an untitled session whose key is a bare id, as an older agent stores it, is named by that agent’s placeholder title', () => {
    expect(notificationTitle({ ...ev('exited'), sessionId: 'a1b2c3' }, noTab)).toBe(
      PLACEHOLDER_TITLES[AGENT_OF_UNNAMED_OLD_DATA!]
    )
  })

  it('an untitled mark whose agent nothing names is named as just a session, never after some agent', () => {
    expect(notificationTitle(ev('approval'), noTab)).toBe('A session')
  })

  it('an untitled mark with no session is named by the placeholder title of the agent its tab runs', () => {
    for (const backendId of SESSION_BACKENDS)
      expect(notificationTitle(ev('approval'), () => backendId)).toBe(PLACEHOLDER_TITLES[backendId])
  })
})

describe('dockBadgeText — the badge decision', () => {
  it('shows the pending count while enabled, actively clears at zero', () => {
    expect(dockBadgeText(2, true)).toBe('2')
    expect(dockBadgeText(0, true)).toBe('')
  })

  it('disabled actively clears (a stale count must not survive the toggle)', () => {
    expect(dockBadgeText(5, false)).toBe('')
  })

  it('adds open High inbox cards to sessions asking the owner while ignoring finished-turn notices', () => {
    const pending: AttentionEvent[] = [
      ev('approval'),
      { ...ev('turn-done'), tabId: 'tab-B' },
      { ...ev('turn-done'), tabId: 'tab-C', wasAsking: true }
    ]
    expect(dockBadgeTextFor(pending, 2, true)).toBe('4')
    expect(dockBadgeTextFor([ev('turn-done')], 1, true)).toBe('1')
    expect(dockBadgeTextFor([ev('turn-done')], 0, true)).toBe('')
    expect(dockBadgeTextFor(pending, 2, false)).toBe('')
  })
})

describe('routeHighInboxCard — High-card outlet routing matrix', () => {
  it('stays silent on OS and Discord when the window is focused and the owner is at the Mac', () => {
    expect(routeHighInboxCard(true, false, true)).toEqual({ os: false, discord: false })
  })

  it('posts only an OS notification when Koloft is in the background while the owner is at the Mac', () => {
    expect(routeHighInboxCard(false, false, true)).toEqual({ os: true, discord: false })
  })

  it('posts to OS and Discord when the owner is away and a Discord butler channel is bound', () => {
    expect(routeHighInboxCard(false, true, true)).toEqual({ os: true, discord: true })
  })

  it('posts only to OS when the owner is away without a Discord butler channel', () => {
    expect(routeHighInboxCard(false, true, false)).toEqual({ os: true, discord: false })
  })
})
