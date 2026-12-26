import { DONE_KEPT_MS, INBOX_LEVELS } from '@shared/inbox'
import type { InboxSettings } from '@shared/inboxSettings'
import type { Ranking, ThingInLine } from './lineFile'

const DISMISSED_COME_BACK_AFTER_MS = DONE_KEPT_MS

export interface LineNow {
  things: ReadonlyMap<string, ThingInLine>
  hasContent(key: string): boolean
  settings: InboxSettings
  sessionsOn: ReadonlySet<string>
  startingASession: ReadonlySet<string>
  otherCards: number
  now: number
}

export interface WhoIsIn {
  in: string[]
  wait: string[]
  notRanked: string[]
}

function comesBack(thing: ThingInLine, { settings, now }: LineNow): boolean {
  const { how, at, othersAt, sessionSeen, sessionOverAt } = thing.handled!
  if (how === 'gone') return thing.seenAt > at
  if (sessionSeen) return sessionOverAt !== undefined && thing.seenAt > sessionOverAt
  return (
    thing.othersAt > othersAt ||
    (how === 'dismissed' &&
      settings.dismissedComeBack === 'after-7-days' &&
      now - at >= DISMISSED_COME_BACK_AFTER_MS)
  )
}

export function waitsForTheOwner(thing: ThingInLine, line: LineNow): boolean {
  return (
    thing.accounts.length > 0 &&
    thing.gone === undefined &&
    !line.sessionsOn.has(thing.id) &&
    (!thing.handled || comesBack(thing, line))
  )
}

type Ranked = [key: string, thing: ThingInLine, ranking: Ranking]

function mostImportantFirst([, a, x]: Ranked, [, b, y]: Ranked): number {
  return (
    INBOX_LEVELS.indexOf(x.level) - INBOX_LEVELS.indexOf(y.level) ||
    y.score - x.score ||
    Number(!!b.inInbox) - Number(!!a.inInbox) ||
    b.at - a.at
  )
}

export function whoIsIn(line: LineNow): WhoIsIn {
  const starting = [...line.startingASession]
  const open = [...line.things].filter(
    ([key, thing]) => !line.startingASession.has(key) && waitsForTheOwner(thing, line)
  )
  const ranked = open
    .flatMap(([key, thing]): Ranked[] =>
      thing.ranking && !thing.ranking.skip ? [[key, thing, thing.ranking]] : []
    )
    .sort(mostImportantFirst)
  const shown = ranked.filter(([key, thing]) => thing.inInbox || line.hasContent(key))
  const highs = shown.filter(([, , { level }]) => level === 'high').length
  const placesForThese = line.settings.cards - line.otherCards - starting.length
  const cut = Math.max(highs, placesForThese)
  const isIn = new Set(shown.slice(0, cut).map(([key]) => key))
  return {
    in: [...starting, ...isIn],
    wait: ranked.map(([key]) => key).filter((key) => !isIn.has(key)),
    notRanked: open.filter(([, thing]) => !thing.ranking).map(([key]) => key)
  }
}
