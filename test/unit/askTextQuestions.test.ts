import { describe, it } from 'vitest'
import {
  A_SITUATION_TAKES_UP_TO_MS,
  WORDS_FOR_QUESTIONS_AND_PLANS,
  pinSituation,
  titleOf,
  useAskTable
} from './helpers/askTable'

useAskTable()

describe(WORDS_FOR_QUESTIONS_AND_PLANS, () => {
  for (const file of ['one-question-own-words', 'one-question-no-own-words'])
    it(titleOf(file), () => pinSituation(file), A_SITUATION_TAKES_UP_TO_MS)
})
