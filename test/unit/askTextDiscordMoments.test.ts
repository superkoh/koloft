import { describe, it } from 'vitest'
import {
  A_SITUATION_TAKES_UP_TO_MS,
  pinWhenACardIsPosted,
  pinWhenAMessageAnswers,
  pinWhenARoomOpensAgain,
  useAskTable
} from './helpers/askTable'

useAskTable()

describe('when each kind of tab posts its Discord card, and when a Discord message counts as an answer, as each path does it today', () => {
  it(
    'the moments in order, from the raw ask to the card',
    pinWhenACardIsPosted,
    A_SITUATION_TAKES_UP_TO_MS
  )
  it(
    'a reply "yes" in Discord, with a card posted for the ask, and with none posted',
    pinWhenAMessageAnswers,
    A_SITUATION_TAKES_UP_TO_MS
  )
  it(
    'the room opening again while the same ask is still open',
    pinWhenARoomOpensAgain,
    A_SITUATION_TAKES_UP_TO_MS
  )
})
