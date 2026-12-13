import { describe, it } from 'vitest'
import { A_SITUATION_TAKES_UP_TO_MS, pinSituation, titleOf, useAskTable } from './helpers/askTable'

useAskTable()

describe('the words each place shows for an approval of another tool, from each agent’s own raw ask, pinned so that moving the asks behind one interface changes no character', () => {
  for (const file of [
    'use-another-tool-named',
    'use-another-tool-one-sentence',
    'use-another-tool-nothing-said'
  ])
    it(titleOf(file), () => pinSituation(file), A_SITUATION_TAKES_UP_TO_MS)
})
