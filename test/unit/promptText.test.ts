import { describe, expect, it } from 'vitest'
import { agentGuide, ownerSays, projectRulesForTheButler } from '../../src/shared/agentGuide'
import { koloftPrompt, workspaceInstructionsPart } from '../../src/plugins/sessions/api'
import { butlerHelperRole, butlerRole, GUIDE_MOVED_NEWS } from '../../src/plugins/butler/api'
import { ownerInstructionsPart } from '../../src/plugins/butler/prompts/role'
import { DISCORD_BOUND } from '../../src/plugins/discord/api'
import { todoMethod, TODO_NOTICE } from '../../src/plugins/todo/api'
import { SESSION_BACKENDS } from '../../src/shared/sessionBackend'
import { agentPluginFiles, docsPluginFiles, projectPrompt } from '../../src/main/agentPlugin'
import { DISCORD_SETUP_STEPS } from '../../src/plugins/discord/main/setupSteps'
import {
  asksWhatKoloftCannotSee,
  inputNotProbed
} from '../../src/plugins/sessions/main/sessionAsks'
import { handoverPreamble } from '../../src/plugins/sessions/main/handoverPreamble'
import { everyAgentWithItsOwnToolsAndMachinePackage } from './helpers/agentShims'

const PINNED = './prompt-text'
const RULES = 'Docs: sonnet, low.\nNever start a Codex session for work in src/renderer.'
const BUTLER = 'Alfred'
const OWNER_INSTRUCTIONS = 'Answer me in Chinese, short.\nAsk me before any session merges.'

const pin = (text: string, name: string): Promise<void> =>
  expect(text).toMatchFileSnapshot(`${PINNED}/${name}.txt`)

describe('the full text of what Koloft tells an agent, pinned so that moving it around changes no character', () => {
  it.each(SESSION_BACKENDS.filter((backend) => backend !== 'claude'))(
    "a %s session's prompt",
    (backend) => pin(koloftPrompt(backend), `session/${backend}`)
  )

  it.each(SESSION_BACKENDS.filter((backend) => backend !== 'claude'))(
    "a %s session's prompt in a project with its own rules for picking a model",
    (backend) => pin(koloftPrompt(backend, RULES), `session/${backend}-project-rules`)
  )

  it('the prompt file a Claude session reads in a project with its own rules for picking a model', () =>
    pin(projectPrompt('claude', RULES), 'session/claude-project-prompt-file'))

  it('the part every session in a workspace gets last when the owner wrote instructions for it', () =>
    pin(workspaceInstructionsPart(OWNER_INSTRUCTIONS), 'session/workspace-owner-instructions'))

  it('the butler, with Discord bound and without, and the helper it starts in its own folder', async () => {
    await pin(butlerRole(BUTLER, 'claude', [DISCORD_BOUND]), 'butler/butler-discord-bound')
    await pin(butlerRole(BUTLER, 'claude'), 'butler/butler-discord-not-bound')
    await pin(butlerHelperRole(BUTLER), 'butler/helper')
    await pin(projectRulesForTheButler('koloft', RULES), 'butler/project-rules')
    await pin(ownerSays('«Merge it.»'), 'butler/message-for-the-owner')
    await pin(TODO_NOTICE, 'butler/todo-notice')
    await pin(GUIDE_MOVED_NEWS.text(), 'butler/guide-moved-notice')
  })

  it.each(SESSION_BACKENDS.filter((backend) => backend !== 'claude'))(
    'a %s butler with Discord bound',
    (backend) =>
      pin(butlerRole(BUTLER, backend, [DISCORD_BOUND]), `butler/${backend}-discord-bound`)
  )

  it('the butler and its helper when the owner wrote instructions, and the part a Claude Code butler gets beside its role', async () => {
    await pin(
      `${butlerRole(BUTLER, 'claude')}\n\n${ownerInstructionsPart(OWNER_INSTRUCTIONS)}`,
      'butler/butler-owner-instructions'
    )
    await pin(butlerHelperRole(BUTLER, OWNER_INSTRUCTIONS), 'butler/helper-owner-instructions')
    await pin(ownerInstructionsPart(OWNER_INSTRUCTIONS), 'butler/owner-instructions-part')
  })

  it('what Koloft tells a session about the butler outside the guide: a question only keys answer, and the note a session the butler started reads first', async () => {
    await pin(asksWhatKoloftCannotSee(), 'butler/question-only-keys-answer')
    await pin(inputNotProbed('Codex'), 'butler/question-not-probed')
    await pin(asksWhatKoloftCannotSee(true), 'butler/question-only-keys-answer-read-by-the-butler')
    await pin(inputNotProbed('Codex', true), 'butler/question-not-probed-read-by-the-butler')
    await pin(
      handoverPreamble({ name: BUTLER, id: 'butler-id', label: 'Claude', assist: true }),
      'butler/handover-from-the-butler'
    )
  })

  it("what koloft help prints, with and without a project's own rules for picking a model", async () => {
    await pin(agentGuide(), 'help/koloft-help')
    await pin(agentGuide(RULES), 'help/koloft-help-with-project-rules')
  })

  it('the method koloft todo prints first, and the steps koloft discord setup prints', async () => {
    await pin(todoMethod(), 'help/todo-method')
    await pin(DISCORD_SETUP_STEPS, 'help/discord-setup-steps')
  })

  it.each([
    ['koloft-plugin', agentPluginFiles],
    ['koloft-docs-plugin', docsPluginFiles]
  ] as const)(
    'every file of the %s, which holds its skill (and, for koloft, the prompt file every Claude session reads)',
    async (plugin, files) => {
      const written = files(everyAgentWithItsOwnToolsAndMachinePackage())
      await pin(Object.keys(written).sort().join('\n'), `${plugin}/_files`)
      for (const [rel, text] of Object.entries(written)) await pin(text, `${plugin}/${rel}`)
    }
  )
})
