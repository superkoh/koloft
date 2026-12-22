import type { CronEffort, OwnPick } from '@shared/types'
import { isCronEffort } from '@shared/efforts'
import { namedModel } from '@shared/cronModels'

// CC§3
const SET_EFFORT = /^Set effort level to (\w+)/
const EFFORT_BACK_TO_ITS_DEFAULT = /^Effort level set to auto/
const SET_MODEL = /^Set model to /
const SET_A_VERSION_OF = /^Set model to `?([A-Z][a-z]+) \d/
const WITH_EFFORT = /^Set model to .* with `?(\w+)`? effort/

const AUTO_SHOWS_IN_THE_STATUS_LINE_WITHIN_S = 2

export const setsLevelToAuto = (printed: string): boolean =>
  EFFORT_BACK_TO_ITS_DEFAULT.test(printed)

export const levelSetByTheOwner = (
  report: { level?: unknown; at?: unknown },
  autoAtMs: number | undefined
): CronEffort | undefined =>
  isCronEffort(report.level) &&
  typeof report.at === 'number' &&
  (autoAtMs === undefined || report.at > autoAtMs / 1000 + AUTO_SHOWS_IN_THE_STATUS_LINE_WITHIN_S)
    ? report.level
    : undefined

export function pickAfterCommand(
  printed: string,
  before: OwnPick | undefined
): OwnPick | undefined {
  if (setsLevelToAuto(printed)) return { ...before, effort: undefined }
  const effort = (SET_EFFORT.exec(printed) ?? WITH_EFFORT.exec(printed))?.[1]
  const setsTheModel = SET_MODEL.test(printed)
  if (!setsTheModel && !isCronEffort(effort)) return before
  const model = namedModel('claude', SET_A_VERSION_OF.exec(printed)?.[1].toLowerCase())?.id
  return { ...before, ...(setsTheModel && { model }), ...(isCronEffort(effort) && { effort }) }
}
