import type { OwnPick } from '@shared/types'
import { isCronEffort } from '@shared/efforts'
import { namedModel } from '@shared/cronModels'

// CC§3
const SET_EFFORT = /^Set effort level to (\w+)/
const EFFORT_BACK_TO_ITS_DEFAULT = /^Effort level set to auto/
const SET_MODEL = /^Set model to `?([A-Z][a-z]+) \d/
const WITH_EFFORT = /^Set model to .* with `?(\w+)`? effort/

export function pickAfterCommand(
  printed: string,
  before: OwnPick | undefined
): OwnPick | undefined {
  if (EFFORT_BACK_TO_ITS_DEFAULT.test(printed)) return { ...before, effort: undefined }
  const effort = (SET_EFFORT.exec(printed) ?? WITH_EFFORT.exec(printed))?.[1]
  const model = namedModel('claude', SET_MODEL.exec(printed)?.[1].toLowerCase())?.id
  if (!model && !isCronEffort(effort)) return before
  return { ...before, ...(model && { model }), ...(isCronEffort(effort) && { effort }) }
}
