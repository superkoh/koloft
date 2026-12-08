import type { HookMomentRule } from '@core/hookMoments'
import { BUTLER_SAYS_OPENING } from '@shared/koloftOpenings'
import { NOT_SENT_BY_KOLOFT } from '@plugins/sessions/windowApi'

export const BUTLER_HOOK_RULES: readonly HookMomentRule[] = [
  {
    moment: 'message-arrives',
    match: { opensWith: BUTLER_SAYS_OPENING },
    ifNotSentByKoloft: NOT_SENT_BY_KOLOFT,
    countsAs: 'not-the-owners-words'
  }
]
