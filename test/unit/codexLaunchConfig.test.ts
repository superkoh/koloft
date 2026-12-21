import { describe, expect, it } from 'vitest'
import {
  developerInstructions,
  hookOverrides,
  trustedInPlace
} from '../../src/agents/codex/main/codexLaunchConfig'

// CODEX§17
describe('the developer instructions Koloft hands Codex', () => {
  it("half an emoji left alone, or a DEL character, anywhere in them, the owner's own text included, becomes the replacement character, so the value stays TOML that Codex decodes instead of taking the whole text raw; a whole emoji and the text around it stay", () => {
    expect(
      developerInstructions(
        ['rules \ud83d and \u007f', 'koloft 😀 \ude00 "quoted"\u007fend'],
        'owner \udc00 😀 \u007f'
      )
    ).toBe(
      'developer_instructions="owner � 😀 �\\n\\nrules � and �\\n\\nkoloft 😀 � \\"quoted\\"�end"'
    )
  })

  it.each([undefined, '', 42])(
    "an owner with no developer instructions of their own (%j) gets only Koloft's parts",
    (ownersOwn) => {
      expect(developerInstructions(['rules', 'koloft'], ownersOwn)).toBe(
        'developer_instructions="rules\\n\\nkoloft"'
      )
    }
  )
})

// CODEX§27
describe("Koloft's Codex hooks on an app-server's command line", () => {
  const look = { event: 'PreToolUse', matcher: 'Bash', command: 'look' }
  const hold = { event: 'PreToolUse', matcher: 'Bash', command: 'hold' }
  const tool = { event: 'PostToolUse', command: 'tool' }

  it('two hooks of one event go in one value, as two groups in order', () => {
    expect(hookOverrides([look, hold, tool])).toEqual([
      'hooks.PreToolUse=[{matcher="Bash",hooks=[{type="command",command="look"}]},{matcher="Bash",hooks=[{type="command",command="hold"}]}]',
      'hooks.PostToolUse=[{hooks=[{type="command",command="tool"}]}]'
    ])
  })

  it('a hook Codex does not trust leaves out the later hooks of its event too, so none of them moves onto the trust key of the group before it; other events keep theirs', () => {
    expect(trustedInPlace([look, hold, tool], new Set(['hold', 'tool']))).toEqual([tool])
    expect(trustedInPlace([look, hold, tool], new Set(['look', 'tool']))).toEqual([look, tool])
  })
})
