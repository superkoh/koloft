import { describe, it } from 'vitest'
import {
  A_REFUSALS_TAKE_UP_TO_MS,
  EVERY_OTHER_REFUSAL,
  REFUSALS_NO_SITUATION_SHOWS,
  pinRefusals,
  useAskTable
} from './helpers/askTable'

useAskTable()

describe(REFUSALS_NO_SITUATION_SHOWS, () => {
  it(`${EVERY_OTHER_REFUSAL}: codex`, () => pinRefusals('codex'), A_REFUSALS_TAKE_UP_TO_MS)
})
