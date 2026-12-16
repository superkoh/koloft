import type { AssistDeps } from '../../../src/main/assist'
import { ownPickOf } from '../../../src/shared/sessionPicks'

export const everyAccountHasTheRowsModel: AssistDeps['modelFor'] = async (
  _row,
  _backend,
  launch
) => ({
  ok: true,
  pick: ownPickOf(launch.model, launch.effort) ?? {},
  onAccounts: {}
})
