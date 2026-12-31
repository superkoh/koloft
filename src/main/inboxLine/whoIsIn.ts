import { DONE_KEPT_MS, INBOX_LEVELS } from '@shared/inbox'
import type { SessionOnIt } from '@core/sessionsOnThings'
import type { InboxSettings } from '@shared/inboxSettings'
import { keyInLine, type Ranking, type ThingInLine } from './lineFile'

const DISMISSED_COME_BACK_AFTER_MS = DONE_KEPT_MS

export interface LineNow {
  things: ReadonlyMap<string, ThingInLine>
  hasContent(key: string): boolean
  itsJobIsOutOfDate(key: string): boolean
  settings: InboxSettings
  sessionsOn: ReadonlyMap<string, SessionOnIt>
  startingASession: ReadonlySet<string>
  ownerIsNotDoneWith: ReadonlySet<string>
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
  if (how === 'taken-care-of' || how === 'settled') return true
  if (how === 'gone') return thing.seenAt > at
  if (sessionSeen) return sessionOverAt !== undefined && thing.seenAt > sessionOverAt
  return (
    thing.othersAt > othersAt ||
    (how === 'dismissed' &&
      !thing.asksForAJob &&
      settings.dismissedComeBack === 'after-7-days' &&
      now - at >= DISMISSED_COME_BACK_AFTER_MS)
  )
}

export function whoTakesCareOf(
  thing: ThingInLine,
  { things, sessionsOn }: Pick<LineNow, 'things' | 'sessionsOn'>
): string | undefined {
  const isInTheLine = (id: string): boolean => {
    const it = things.get(keyInLine(thing.source, id))
    return !!it?.accounts.length && it.gone === undefined && !it.ranking?.skip
  }
  const { aSessionTookCare: took, seenAt } = thing
  const aSessionMayHaveJustFinishedIt = !!took && seenAt <= (took.overAt ?? seenAt)
  return thing.takenCareOfBy?.find(
    ({ id, joinsTheLineLater }) =>
      joinsTheLineLater || sessionsOn.has(id) || isInTheLine(id) || aSessionMayHaveJustFinishedIt
  )?.name
}

export function waitsForTheOwner(thing: ThingInLine, line: LineNow): boolean {
  return (
    thing.accounts.length > 0 &&
    thing.gone === undefined &&
    !line.sessionsOn.has(thing.id) &&
    whoTakesCareOf(thing, line) === undefined &&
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
  const mustBeRankedFirst = ([key, thing]: [string, ThingInLine]): boolean =>
    !thing.ranking || (!thing.inInbox && line.itsJobIsOutOfDate(key))
  const ranked = open
    .filter((one) => !mustBeRankedFirst(one))
    .flatMap(([key, thing]): Ranked[] =>
      thing.ranking && !thing.ranking.skip ? [[key, thing, thing.ranking]] : []
    )
    .sort(mostImportantFirst)
  const stays = open.map(([key]) => key).filter((key) => line.ownerIsNotDoneWith.has(key))
  const shown = ranked.filter(
    ([key, thing]) => !stays.includes(key) && (thing.inInbox || line.hasContent(key))
  )
  const highs = shown.filter(([, , { level }]) => level === 'high').length
  const placesForThese = line.settings.cards - line.otherCards - starting.length - stays.length
  const cut = Math.max(highs, placesForThese)
  const isIn = new Set([...stays, ...shown.slice(0, cut).map(([key]) => key)])
  return {
    in: [...starting, ...isIn],
    wait: ranked.map(([key]) => key).filter((key) => !isIn.has(key)),
    notRanked: open.filter(mustBeRankedFirst).map(([key]) => key)
  }
}
