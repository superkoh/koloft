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
  it(
    titleOf('one-question-several-picks'),
    () => pinSituation('one-question-several-picks'),
    A_SITUATION_TAKES_UP_TO_MS
  )
})
