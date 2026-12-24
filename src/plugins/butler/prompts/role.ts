import { composePrompt, fillSlots, fillsGained, type PromptState } from '@core/prompt'
import { WAITING_QUESTION_TOOL } from '@plugins/sessions/api'
import type { BackendId } from '@shared/types'
import type { ButlerSetting, OldConversationNews } from '../shared/types'
import { instructionsOf } from '../shared/instructions'
import { TEXT } from './text'

const BETWEEN_PARTS = '\n\n'

export const ownerInstructionsPart = (instructions: string): string =>
  composePrompt('butler-owner-instructions', { values: { 'owner-instructions': instructions } })

const withOwnerInstructions = (role: string, instructions: string): string =>
  instructions ? role + BETWEEN_PARTS + ownerInstructionsPart(instructions) : role

const BUTLER_NAME = 'butler-name'

const questionToolOf = (agent: BackendId): Record<string, string> => ({
  'question-tool': WAITING_QUESTION_TOOL[agent]
})

export const butlerRole = (name: string, agent: BackendId, facts: readonly string[] = []): string =>
  composePrompt('butler', {
    agent,
    values: { [BUTLER_NAME]: name, ...questionToolOf(agent) },
    facts
  })

export const butlerHelperRole = (name: string, instructions = ''): string =>
  withOwnerInstructions(
    composePrompt('butler-helper', {
      values: { [BUTLER_NAME]: name, 'owners-ai-itself-koloft': '', 'butler-questions': '' }
    }),
    instructions
  )

const SLOT_IN_TEXT = /\{\{([a-z-]+)\}\}/g

const SLOTS_PLUGINS_FILL_IN_THE_BUTLERS_ROLE = [
  ...TEXT.find(({ slot }) => slot === 'butler')!.text.matchAll(SLOT_IN_TEXT)
]
  .map(([, name]) => name)
  .filter((name) => name !== BUTLER_NAME)

export const butlerLinesGained = (
  name: string,
  agent: BackendId,
  was: PromptState,
  now: PromptState
): string[] =>
  fillsGained(SLOTS_PLUGINS_FILL_IN_THE_BUTLERS_ROLE, was, now, { [BUTLER_NAME]: name }, agent)

const linesIn = (slot: string, lines: readonly string[]): string =>
  composePrompt(slot, { values: { lines: lines.join('') } })

export const pluginsChangedNews = (
  now: readonly { name: string; on: boolean; where: string }[],
  lines: readonly string[] = []
): string =>
  composePrompt('butler-plugins-changed', {
    values: {
      'plugins-now': now
        .map(({ name, on, where }) => `${name} is now ${on ? 'on' : 'off'} ${where}`)
        .join(', '),
      'lines-gained': lines.length > 0 ? linesIn('butler-lines-gained', lines) : ''
    }
  })

export const linesCameNews = (lines: readonly string[]): string =>
  linesIn('butler-lines-came', lines)

export const linesGoneNews = (lines: readonly string[]): string =>
  linesIn('butler-lines-gone', lines)

export const GUIDE_MOVED_NEWS = {
  knownBy: 'knowsAllItsOwnLines',
  text: () => composePrompt('butler-guide-moved'),
  on: () => true
} satisfies OldConversationNews

const howToAsk = (agent: BackendId): string =>
  fillSlots('{{butler-questions}}', { agent, values: questionToolOf(agent) })

// CODEX§17 CODEX§20
export const HOW_TO_ASK_NEWS: OldConversationNews = {
  knownBy: 'knowsHowToAsk',
  text: (agent) => linesCameNews([howToAsk(agent)]),
  on: (agent) => howToAsk(agent) !== ''
}

export const helperRoleOf = (butler: ButlerSetting): string =>
  butlerHelperRole(butler.name, instructionsOf(butler))
