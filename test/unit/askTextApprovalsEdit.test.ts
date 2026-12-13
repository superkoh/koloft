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
  it(titleOf('edit-a-file'), () => pinSituation('edit-a-file'), A_SITUATION_TAKES_UP_TO_MS)
})
