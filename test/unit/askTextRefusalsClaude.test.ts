import { describe, it } from 'vitest'
import {
  A_REFUSALS_TAKE_UP_TO_MS,
  EVERY_OTHER_REFUSAL,
  REFUSALS_NO_SITUATION_SHOWS,
  kindsOf,
  pinRefusals,
  useAskTable
} from './helpers/askTable'

useAskTable()

describe(REFUSALS_NO_SITUATION_SHOWS, () => {
  for (const kind of kindsOf('claude'))
    it(`${EVERY_OTHER_REFUSAL}: ${kind}`, () => pinRefusals(kind), A_REFUSALS_TAKE_UP_TO_MS)
})
