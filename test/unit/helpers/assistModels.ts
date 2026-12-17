import type { AssistDeps } from '../../../src/main/assist'
import { ownPickOf } from '../../../src/shared/sessionPicks'

export const everyAccountHasTheJobsModel: AssistDeps['modelFor'] = async (_backend, table) => ({
  ok: true,
  pick: ownPickOf(table.model, table.effort) ?? {},
  onAccounts: {}
})
