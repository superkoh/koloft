import type { CronEffort, OwnPick } from '@shared/types'
import { isCronEffort } from '@shared/efforts'
import { namedModel } from '@shared/cronModels'

// CC§3
const SET_EFFORT = /^Set effort level to (\w+)/
const EFFORT_BACK_TO_ITS_DEFAULT = /^Effort level set to auto/
const SET_MODEL = /^Set model to /
const SET_A_VERSION_OF = /^Set model to `?([A-Z][a-z]+) \d/
const WITH_EFFORT = /^Set model to .* with `?(\w+)`? effort/

export interface LevelSet {
  atMs: number
  effort: CronEffort | undefined
}

export function levelNamedBy(printed: string): Pick<LevelSet, 'effort'> | undefined {
  if (EFFORT_BACK_TO_ITS_DEFAULT.test(printed)) return { effort: undefined }
  const effort = (SET_EFFORT.exec(printed) ?? WITH_EFFORT.exec(printed))?.[1]
  return isCronEffort(effort) ? { effort } : undefined
}

export function modelAfterCommand(
  printed: string,
  before: OwnPick | undefined
): OwnPick | undefined {
  if (!SET_MODEL.test(printed)) return before
  const model = namedModel('claude', SET_A_VERSION_OF.exec(printed)?.[1].toLowerCase())?.id
  return { ...before, model }
}

const SHOWN_TIMES_ARE_CUT_TO_MS = 1000
const AUTO_SHOWS_ITS_DEFAULT_WITHIN_MS = 1000

// CC§3
export function levelSetLast(shown: LevelSet[], typed: LevelSet | undefined): LevelSet | undefined {
  if (!typed) return shown.at(-1)
  const since = shown.filter((s) => s.atMs > typed.atMs - SHOWN_TIMES_ARE_CUT_TO_MS)
  const autoShowedItsDefault =
    !typed.effort && since[0]?.atMs <= typed.atMs + AUTO_SHOWS_ITS_DEFAULT_WITHIN_MS
  return since.slice(autoShowedItsDefault ? 1 : 0).at(-1) ?? typed
}
