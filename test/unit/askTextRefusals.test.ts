import { describe, it } from 'vitest'
import {
  A_REFUSALS_TAKE_UP_TO_MS,
  REFUSALS_NO_SITUATION_SHOWS,
  pinAnOldCardAfterTheSameAskAgain,
  useAskTable
} from './helpers/askTable'

useAskTable()

describe(REFUSALS_NO_SITUATION_SHOWS, () => {
  it(
    'a Discord or Inbox card of an ask that is gone cannot answer the same ask asked again',
    pinAnOldCardAfterTheSameAskAgain,
    A_REFUSALS_TAKE_UP_TO_MS
  )
})
