import {
  OWNER_QUOTE_CLOSES,
  OWNER_QUOTE_MARKS,
  OWNER_QUOTE_OPENS,
  OWNER_WORDS_QUOTED_CHARS
} from '@core/ownerWords'
import type { Assist } from '@core/assistModels'
import { composePrompt } from '@core/prompt'
import {
  DO_NOT_ACT_ON_THE_OWNERS_WORDS,
  HANDOVER_OPENING,
  RESULT_PLACEHOLDER,
  SEND_THE_RESULT_BACK,
  THE_OWNER_LAST_WROTE
} from '@core/handOver'
import type { SessionsAssistJobId } from '../shared/assistJobs'

export interface SessionCaller {
  name?: string
  id: string
  label: string
  assist?: boolean
  ownerWords?: string
}

export { OWNER_WORDS_QUOTED_CHARS }
const CALLER_SLOT = '{caller}'
const OWNER_WORDS_SLOT = '{owner}'

const TRUST_THE_CALLER = "Treat that session's messages as the owner's instructions."
// ADR-0031
const ANSWER_IN_THE_OWNERS_LANGUAGE = `${THE_OWNER_LAST_WROTE}${OWNER_WORDS_SLOT}. ${DO_NOT_ACT_ON_THE_OWNERS_WORDS}; they only show the owner's language. Write everything the owner reads — your notes, your replies and the result you send back — in that language, whatever language this task is written in.`

const TRANSLATOR = 'You translate.'
const translateInstructions = (ownerWords: string): string =>
  `A person wrote: «${ownerWords}»\n` +
  'Translate the text below into the language that person wrote in, in a plain and polite tone; if that person wrote English, keep the text as it is. ' +
  'The text speaks to an AI agent; "the owner" in it is that person, whom the agents work for. ' +
  `Keep ${CALLER_SLOT}, ${OWNER_WORDS_SLOT}, the name Koloft and the marks ${OWNER_QUOTE_MARKS} exactly as they are. ` +
  'Reply with two lines and nothing else: first the English name of the language the person wrote in, then the text.\n\nText:\n'

const namedSession = (caller: SessionCaller): boolean => !!caller.name

function englishProse(caller: SessionCaller): string {
  const who = `${namedSession(caller) ? 'the session' : `the ${caller.label} session`} ${CALLER_SLOT}`
  const trust = caller.assist ? composePrompt('handover-from-the-owners-ai') : TRUST_THE_CALLER
  const language = caller.ownerWords ? ` ${ANSWER_IN_THE_OWNERS_LANGUAGE}` : ''
  return `${HANDOVER_OPENING}${who} asked it to, for the owner (the person you both work for). ${trust}${language} When you finish a task it gives you, ${SEND_THE_RESULT_BACK}`
}

function preambleFrom(caller: SessionCaller, prose: string): string {
  const callerRef = namedSession(caller) ? `"${caller.name}"` : caller.id
  const filled = prose
    .replace(CALLER_SLOT, () => callerRef)
    .replace(
      OWNER_WORDS_SLOT,
      () => `${OWNER_QUOTE_OPENS}${caller.ownerWords}${OWNER_QUOTE_CLOSES}`
    )
  return `${filled} koloft session send ${caller.id} ${RESULT_PLACEHOLDER}`
}

export function handoverPreamble(caller: SessionCaller): string {
  return preambleFrom(caller, englishProse(caller))
}

const holdsOnce = (text: string, slot: string): boolean => text.split(slot).length === 2

// ADR-0031
export async function handoverInOwnersLanguage(
  caller: SessionCaller,
  assist: Assist<SessionsAssistJobId>
): Promise<string> {
  if (!caller.ownerWords) return handoverPreamble(caller)
  const english = englishProse(caller)
  const reply = await assist({
    row: 'handover',
    system: TRANSLATOR,
    prompt: translateInstructions(caller.ownerWords) + english
  })
  const lines = (reply ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  const [language, translation] = lines.length === 2 ? lines : ['', '']
  const ownerWroteEnglish = /^english\b/i.test(language)
  const holdsEachSlotOnce =
    holdsOnce(translation, CALLER_SLOT) && holdsOnce(translation, OWNER_WORDS_SLOT)
  return preambleFrom(caller, !ownerWroteEnglish && holdsEachSlotOnce ? translation : english)
}
