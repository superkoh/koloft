import type { CronEffort, OwnPick } from '@shared/types'
import { isCronEffort } from '@shared/efforts'
import { namedModel } from '@shared/cronModels'

// CC§3
const SET_EFFORT = /^Set effort level to (\w+)/
const EFFORT_BACK_TO_ITS_DEFAULT = /^Effort level set to auto/
const SET_MODEL = /^Set model to /
const SET_A_VERSION_OF = /^Set model to `?([A-Z][a-z]+) \d/
const WITH_EFFORT = /^Set model to .* with `?(\w+)`? effort/

export interface LevelCommand {
  atMs: number
  effort: CronEffort | undefined
}

export function levelNamedBy(printed: string): Pick<LevelCommand, 'effort'> | undefined {
  if (EFFORT_BACK_TO_ITS_DEFAULT.test(printed)) return { effort: undefined }
  const effort = (SET_EFFORT.exec(printed) ?? WITH_EFFORT.exec(printed))?.[1]
  return isCronEffort(effort) ? { effort } : undefined
}

export function pickAfterCommand(
  printed: string,
  before: OwnPick | undefined
): OwnPick | undefined {
  const level = levelNamedBy(printed)
  const setsTheModel = SET_MODEL.test(printed)
  if (!setsTheModel && !level) return before
  const model = namedModel('claude', SET_A_VERSION_OF.exec(printed)?.[1].toLowerCase())?.id
  return { ...before, ...(setsTheModel && { model }), ...level }
}

const REPORT_TIMES_ARE_CUT_TO_A_WHOLE_S = 1
const AUTO_SHOWS_ITS_DEFAULT_WITHIN_S = 2

// CC§3
export function whoMovedTheLevel(
  reportedAtS: number,
  command: LevelCommand | undefined
): 'keys' | 'keys-before-the-command' | 'auto-back-to-its-default' {
  if (!command) return 'keys'
  const sinceS = reportedAtS - command.atMs / 1000
  if (sinceS <= -REPORT_TIMES_ARE_CUT_TO_A_WHOLE_S) return 'keys-before-the-command'
  return !command.effort && sinceS <= AUTO_SHOWS_ITS_DEFAULT_WITHIN_S
    ? 'auto-back-to-its-default'
    : 'keys'
}
