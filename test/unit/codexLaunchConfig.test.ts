import { describe, expect, it } from 'vitest'
import {
  developerInstructions,
  flagsWithNoPermissionPicked,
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

// CODEX§11 CODEX§16
describe('the permission flags of a new Codex tab on a machine when the person picked none', () => {
  const ASKS_BY_A_TABLE = { granular: { rules: true } }

  it.each([
    {
      sets: 'both the sandbox and when to ask',
      account: { sandbox_mode: 'read-only', approval_policy: 'never' },
      flags: ['-a', 'never', '-s', 'read-only']
    },
    {
      sets: 'the sandbox alone, so Koloft fills in ask-first',
      account: { sandbox_mode: 'danger-full-access', approval_policy: null },
      flags: ['-a', 'on-request', '-s', 'danger-full-access']
    },
    {
      sets: 'when to ask alone, so Koloft fills in writing inside the folder',
      account: { sandbox_mode: null, approval_policy: 'never' },
      flags: ['-a', 'never', '-s', 'workspace-write']
    },
    {
      sets: 'the sandbox, and when to ask as a table, which no flag can carry and Koloft leaves to Codex',
      account: { sandbox_mode: 'read-only', approval_policy: ASKS_BY_A_TABLE },
      flags: ['-s', 'read-only']
    },
    {
      sets: 'when to ask alone, as a table, so Koloft fills in writing inside the folder',
      account: { sandbox_mode: null, approval_policy: ASKS_BY_A_TABLE },
      flags: ['-s', 'workspace-write']
    }
  ])(
    "leave nothing to the machine's own config, in a folder it trusts and in one it does not, once the account sets $sets",
    ({ account, flags }) => {
      expect(flagsWithNoPermissionPicked(account, true)).toEqual(flags)
      expect(flagsWithNoPermissionPicked(account, false)).toEqual(flags)
    }
  )

  it('are ask-first and writing inside the folder where the machine trusts it, and none where it does not, when the account sets neither', () => {
    const account = { sandbox_mode: null, approval_policy: null }
    expect(flagsWithNoPermissionPicked(account, true)).toEqual([
      '-a',
      'on-request',
      '-s',
      'workspace-write'
    ])
    expect(flagsWithNoPermissionPicked(account, false)).toEqual([])
  })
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
