import { describe, expect, it } from 'vitest'
import { koloftPrompt } from '@plugins/sessions/api'
import { ENDING_EVERY_TURN } from '../../../../src/plugins/sessions/prompts/text'
import {
  FROM_A_SESSION,
  FROM_KOLOFT
} from '../../../../src/plugins/sessions/shared/messageOpenings'
import { SESSION_BACKENDS } from '@shared/sessionBackend'
import { agentManifest } from '@core/agent/registry'
import { projectPrompt } from '../../../../src/main/agentPlugin'
import { fillSlots } from '@core/prompt'

const sentenceFor = (backend: (typeof SESSION_BACKENDS)[number]): string =>
  fillSlots(ENDING_EVERY_TURN, {
    agent: backend,
    values: { 'question-tool': agentManifest(backend).questionToolName }
  })

// CC§37 AGY§36 CODEX§40
describe('the sentence that tells a session to end every turn asking the owner what comes next', () => {
  it.each(SESSION_BACKENDS)(
    'a %s session is told it last, with its own question tool, only when its agent was measured to follow it',
    (backend) => {
      const told = agentManifest(backend).flags.endsEachTurnAskingWhenTold
      for (const prompt of [koloftPrompt(backend), projectPrompt(backend, 'Docs: sonnet.')]) {
        expect(prompt.trimEnd().endsWith(`ENDING A TURN\n\n${sentenceFor(backend)}`)).toBe(told)
        expect(prompt.includes('ENDING A TURN')).toBe(told)
      }
    }
  )

  it.each(SESSION_BACKENDS)(
    'a %s session whose turns end quietly (a helper, a scheduled run) is never told',
    (backend) => {
      expect(koloftPrompt(backend, undefined, true)).not.toContain('ENDING A TURN')
      expect(projectPrompt(backend, 'Docs: sonnet.', true)).not.toContain('ENDING A TURN')
      expect(koloftPrompt(backend, undefined, true)).toBe(
        koloftPrompt(backend).replace(/\n\nENDING A TURN\n\n[\s\S]*$/, '')
      )
    }
  )

  it("quotes the openings Koloft writes on its own messages and on another session's, word for word", () => {
    expect(ENDING_EVERY_TURN).toContain(
      `(it starts with "${FROM_KOLOFT.trim()}" or "${FROM_A_SESSION.trim()}")`
    )
  })
})
