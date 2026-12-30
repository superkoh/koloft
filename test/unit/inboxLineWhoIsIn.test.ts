import { describe, expect, it } from 'vitest'
import type { Handled, ThingInLine } from '../../src/main/inboxLine/lineFile'
import { whoIsIn, type LineNow, type WhoIsIn } from '../../src/main/inboxLine/whoIsIn'
import { DEFAULT_INBOX_SETTINGS } from '../../src/shared/inboxSettings'

const DAY = 24 * 60 * 60_000
const NOW = 100 * DAY

const ranked = (
  level: 'high' | 'normal' | 'low',
  score: number,
  rest: Partial<ThingInLine> = {}
): Partial<ThingInLine> => ({
  ranking: { level, score, why: '', skip: false, rankedFrom: '' },
  ...rest
})

const ORDINARY = ranked('normal', 50)

function line(
  things: Record<string, Partial<ThingInLine>>,
  { cards = 50, dismissedComeBack, ...now }: Partial<LineNow & LineNow['settings']> = {}
): WhoIsIn {
  return whoIsIn({
    things: new Map(
      Object.entries(things).map(([id, thing]) => [
        id,
        { id, source: 'mail', accounts: ['me'], at: 0, othersAt: 0, seenAt: NOW, ...thing }
      ])
    ),
    settings: {
      ...DEFAULT_INBOX_SETTINGS,
      cards,
      ...(dismissedComeBack && { dismissedComeBack })
    },
    hasContent: () => true,
    itsJobIsOutOfDate: () => false,
    sessionsOn: new Map(),
    startingASession: new Set(),
    ownerIsNotDoneWith: new Set(),
    otherCards: 0,
    now: NOW,
    ...now
  })
}

describe('who is in the Inbox', () => {
  it('leaves out what is not ranked, what is to be skipped, what a session is on and what was dismissed', () => {
    const skipped = ranked('high', 99)
    skipped.ranking!.skip = true
    expect(
      line(
        {
          fine: ORDINARY,
          unranked: {},
          skipped,
          worked: ORDINARY,
          dismissed: { ...ORDINARY, handled: { how: 'dismissed', at: NOW - DAY, othersAt: 0 } }
        },
        { sessionsOn: new Map([['worked', { sessionRef: 's1', title: 'Work on it' }]]) }
      )
    ).toEqual({ in: ['fine'], wait: [], notRanked: ['unranked'] })
  })

  const MIXED = {
    'low-99': ranked('low', 99),
    'normal-40': ranked('normal', 40),
    'high-10': ranked('high', 10),
    'normal-90': ranked('normal', 90),
    'high-70': ranked('high', 70)
  }

  it('gives the places left by other cards to the Highs, then to Normal before Low, by score', () => {
    expect(line(MIXED, { cards: 6, otherCards: 2 })).toMatchObject({
      in: ['high-70', 'high-10', 'normal-90', 'normal-40'],
      wait: ['low-99']
    })
  })

  it('has every High in even when other cards leave no place, and then nothing else', () => {
    expect(line(MIXED, { cards: 1, otherCards: 3 })).toMatchObject({
      in: ['high-70', 'high-10'],
      wait: ['normal-90', 'normal-40', 'low-99']
    })
  })

  it('keeps the one already in when a newer one has the same score', () => {
    const things = {
      newer: ranked('normal', 50, { at: 9 }),
      'already-in': ranked('normal', 50, { at: 1, inInbox: true })
    }
    expect(line(things, { cards: 1 })).toMatchObject({ in: ['already-in'], wait: ['newer'] })
  })

  it('gives no place to a thing Koloft has nothing to show of yet, but keeps the card that is already open', () => {
    const things = {
      open: ranked('normal', 90, { inInbox: true }),
      'nothing-to-show': ranked('high', 80),
      'can-be-shown': ranked('normal', 70)
    }
    expect(line(things, { cards: 2, hasContent: (key) => key === 'can-be-shown' })).toMatchObject({
      in: ['open', 'can-be-shown'],
      wait: ['nothing-to-show']
    })
  })

  it('keeps the one whose button is starting a session, and counts its place', () => {
    const things = { pressed: ranked('low', 0), better: ranked('normal', 90) }
    expect(line(things, { cards: 1, startingASession: new Set(['pressed']) })).toMatchObject({
      in: ['pressed'],
      wait: ['better']
    })
  })
})

describe('a dismissed thing is due back', () => {
  const dismissed = (at: number): Handled => ({ how: 'dismissed', at, othersAt: 5 })

  it.each<[string, Partial<ThingInLine>, boolean, boolean]>([
    ['dismissed 7 days ago', { handled: dismissed(NOW - 7 * DAY) }, true, false],
    [
      'dismissed a little less than 7 days ago',
      { handled: dismissed(NOW - 7 * DAY + 1) },
      false,
      false
    ],
    [
      'dismissed, then moved by another person',
      { handled: dismissed(NOW - DAY), othersAt: 6 },
      true,
      true
    ]
  ])('%s', (_, thing, backAfter7Days, backWithNever) => {
    const things = { thing: { ...ORDINARY, ...thing } }
    expect(line(things).in).toEqual(backAfter7Days ? ['thing'] : [])
    expect(line(things, { dismissedComeBack: 'never' }).in).toEqual(backWithNever ? ['thing'] : [])
  })
})
