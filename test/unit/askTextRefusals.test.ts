import { describe, it } from 'vitest'
import {
  A_REFUSALS_TAKE_UP_TO_MS,
  EVERY_OTHER_REFUSAL,
  REFUSALS_NO_SITUATION_SHOWS,
  kindsOfNoRefusalFile,
  pinAnOldCardAfterTheSameAskAgain,
  pinRefusals,
  useAskTable
} from './helpers/askTable'

useAskTable()

describe(REFUSALS_NO_SITUATION_SHOWS, () => {
  it(
    'a Discord or Inbox card of an ask that is gone cannot answer the same ask asked again',
    pinAnOldCardAfterTheSameAskAgain,
    A_REFUSALS_TAKE_UP_TO_MS
  )
  for (const kind of kindsOfNoRefusalFile())
    it(`${EVERY_OTHER_REFUSAL}: ${kind}`, () => pinRefusals(kind), A_REFUSALS_TAKE_UP_TO_MS)
})
