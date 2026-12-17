import { describe, expect, it } from 'vitest'
import {
  ChangedWhileOpen,
  instructionsBytes,
  OWNER,
  textInUse
} from '../../../../src/core/ownerInstructions'
import { WORKSPACE_TEXT_MAX_BYTES } from '../../../../src/plugins/sessions/shared/workspaceInstructions'
import {
  koloftPrompt,
  ownerPartsOf,
  savedFromTheDialog,
  workspaceInstructionsPart
} from '../../../../src/plugins/sessions/api'
import { sanitizeLoadedSettings } from '../../../../src/shared/settingsOps'

// CODEX§17
const CODEX_INSTRUCTIONS_SEEN_WHOLE_BYTES = 22_438

const textOfBytes = (unit: string, bytes: number): string =>
  unit.repeat(Math.floor(bytes / instructionsBytes(unit)))

describe('how long a workspace’s instructions may be', () => {
  it('a Codex session’s developer instructions at the limit stay within the length seen reaching the model whole', () => {
    const text = textOfBytes('中', WORKSPACE_TEXT_MAX_BYTES)
    expect(
      Buffer.byteLength([koloftPrompt('codex'), workspaceInstructionsPart(text)].join('\n\n'))
    ).toBeLessThanOrEqual(CODEX_INSTRUCTIONS_SEEN_WHOLE_BYTES)
  })
})

describe('a workspace’s instructions, saved from the Session defaults dialog', () => {
  it('keep each change as a version by the owner, newest last; the same text adds none, and clearing it keeps the history', () => {
    const first = savedFromTheDialog(
      undefined,
      { picks: {}, instructions: ' Run the tests first.\r\n', instructionsOpened: '' },
      1
    )
    const same = savedFromTheDialog(
      first,
      { picks: {}, instructions: 'Run the tests first.', instructionsOpened: '' },
      2
    )
    const cleared = savedFromTheDialog(
      same,
      { picks: {}, instructions: '', instructionsOpened: 'Run the tests first.' },
      3
    )
    expect(cleared).toEqual({
      picks: {},
      instructions: [
        { text: 'Run the tests first.', at: 1, by: OWNER },
        { text: '', at: 3, by: OWNER }
      ]
    })
    expect(ownerPartsOf([], cleared, false)).toEqual([])
    expect(ownerPartsOf([], first, false)).toEqual([
      'Written by the owner for this workspace\nRun the tests first.'
    ])
  })

  it('may be as long as the whole limit, and past it are refused, saying by how much', () => {
    const wholeLimit = 'a'.repeat(WORKSPACE_TEXT_MAX_BYTES)
    expect(
      textInUse(
        savedFromTheDialog(undefined, { picks: {}, instructions: wholeLimit }, 1)?.instructions
      )
    ).toBe(wholeLimit)
    expect(() =>
      savedFromTheDialog(undefined, { picks: {}, instructions: `${wholeLimit}1234567` }, 1)
    ).toThrow('The instructions are 7 over the limit.')
  })

  it('changed by an agent while the dialog was open are kept when the owner saves without touching the box, and kept with the owner told when the owner typed; a second Save then puts the owner’s text in', () => {
    const opened = 'Be brief.'
    const agreed = 'Be brief.\nRun npm test first.'
    const saved = { picks: {}, instructions: [{ text: agreed, at: 1, by: 'Claude' }] }
    expect(
      savedFromTheDialog(
        saved,
        { picks: { claude: { model: 'opus' } }, instructions: opened, instructionsOpened: opened },
        2
      )
    ).toEqual({ ...saved, picks: { claude: { model: 'opus' } } })
    const typed = 'Answer in Chinese.'
    let refused: unknown
    try {
      savedFromTheDialog(saved, { picks: {}, instructions: typed, instructionsOpened: opened }, 2)
    } catch (e) {
      refused = e
    }
    expect(refused).toBeInstanceOf(ChangedWhileOpen)
    expect(refused).toMatchObject({ inUse: agreed, message: expect.stringMatching(/Save again/) })
    expect(
      textInUse(
        savedFromTheDialog(saved, { picks: {}, instructions: typed, instructionsOpened: agreed }, 3)
          ?.instructions
      )
    ).toBe(typed)
  })

  it('arrive in the prompt as written, even when they hold what looks like a slot', () => {
    const text = '{{owner-instructions}} {{nope}} $& $1'
    expect(workspaceInstructionsPart(text)).toBe(`Written by the owner for this workspace\n${text}`)
  })

  it('survive reading the settings back, and what is not a version is dropped', () => {
    const versions = [{ text: 'Be brief.', at: 1, by: OWNER }]
    expect(
      sanitizeLoadedSettings({
        sessionDefaults: {
          'octo/app': { picks: {}, instructions: versions },
          '/ws/b': { picks: {}, instructions: [{ text: 1 }] }
        }
      }).sessionDefaults
    ).toEqual({ 'octo/app': { picks: {}, instructions: versions } })
  })
})
