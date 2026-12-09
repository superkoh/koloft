import { describe, it } from 'vitest'
import {
  A_SITUATION_TAKES_UP_TO_MS,
  WORDS_FOR_COMMANDS_AND_FILES,
  pinSituation,
  titleOf,
  useAskTable
} from './helpers/askTable'

useAskTable()

describe(WORDS_FOR_COMMANDS_AND_FILES, () => {
  it(titleOf('read-a-file'), () => pinSituation('read-a-file'), A_SITUATION_TAKES_UP_TO_MS)
})
