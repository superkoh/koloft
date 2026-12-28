import { composePrompt } from '@core/prompt'
import { OWNER_QUOTE_MARKS } from '@core/ownerWords'

import { BUTLER_SAYS_OPENING } from './koloftOpenings'

export { BUTLER_SAYS_OPENING } from './koloftOpenings'

export function ownerSays(text: string): string {
  return `${BUTLER_SAYS_OPENING} Only words inside ${OWNER_QUOTE_MARKS} are the owner's own; the rest is the butler's and is not the owner's decision:) ${text}`
}

export const agentGuide = (): string => composePrompt('koloft-help')

export const agentSkillDescription = (): string => composePrompt('koloft-skill')
