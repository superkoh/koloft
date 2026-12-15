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
  for (const file of [
    'run-a-command-with-reason',
    'run-a-command-request-after-its-state',
    'run-a-command-request-never-comes'
  ])
    it(titleOf(file), () => pinSituation(file), A_SITUATION_TAKES_UP_TO_MS)
})
