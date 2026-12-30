import { describe, it, expect } from 'vitest'
import {
  askHow as askHowOf,
  dialogView,
  howToAnswer,
  PLAN_IS_IN_ITS_SESSION
} from '../../../../src/plugins/sessions/main/dialog'
import {
  claudeKeysFor as claudeKeys,
  hookAnswer,
  isAskedCall,
  whatOf
} from '../../../../src/agents/claude/main/claudeAsks'
import { CODEX_ANSWER_KEYS } from '../../../../src/agents/codex/main/codexAsk'
import { pendingAskOf, type StoredAsk } from '../../../../src/agents/kit/main/keyAnswers'
import { yesOrNo } from '../../../../src/core/agent/ask'
import type { AskPayload } from '../../../../src/shared/sessionEvent'

const claudeDialog = (p: AskPayload) => dialogView({ id: '1', what: whatOf(p) }, 'Claude')
const dialogText = (p: AskPayload): string => claudeDialog(p).text
const codexDialog = (a: StoredAsk, label: string) => dialogView(pendingAskOf(a), label)
const askHow = (p: AskPayload): string => askHowOf({ id: '1', what: whatOf(p) })
const codexKeyFor = (reply: string): string | undefined => {
  const said = yesOrNo(reply)
  return said && CODEX_ANSWER_KEYS[said]
}
const claudeKeysFor = (p: AskPayload, reply: string, pressedSinceAsked?: boolean) => {
  const keys = claudeKeys(p, reply, pressedSinceAsked)
  if ('keys' in keys) return { ok: true as const, value: keys.keys }
  const error =
    keys.refused === 'does-not-fit-the-questions' ? howToAnswer(keys.questions) : keys.refused
  return { ok: false as const, error }
}

const colour = {
  tool_name: 'AskUserQuestion',
  tool_input: {
    questions: [
      {
        question: 'Which colour?',
        header: 'Colour',
        options: [
          { label: 'Red', description: 'The red one' },
          { label: 'Green', description: 'The green one' },
          { label: 'No' }
        ],
        multiSelect: false
      }
    ]
  }
}

const plan = {
  tool_name: 'ExitPlanMode',
  tool_input: { plan: 'Create plan-ok.txt.', planFilePath: '/tmp/plan.md' }
}

function decisionOf(held: ReturnType<typeof hookAnswer>): Record<string, unknown> {
  if ('refused' in held) throw new Error(`refused: ${held.refused}`)
  const h = held.output.hookSpecificOutput as {
    hookEventName: string
    decision: Record<string, unknown>
  }
  expect(h.hookEventName).toBe('PermissionRequest')
  return h.decision
}

describe('the conductor’s own dialog, asked in Discord and answered from there', () => {
  it('shows the question and every option, numbered, with a button per option that answers its number', () => {
    expect(claudeDialog(colour)).toEqual({
      text: 'Which colour?\n1. Red — The red one\n2. Green — The green one\n3. No',
      choices: [
        { label: '1. Red', reply: '1', style: 'secondary' },
        { label: '2. Green', reply: '2', style: 'secondary' },
        { label: '3. No', reply: '3', style: 'secondary' }
      ]
    })
    expect(askHow(colour)).toBe(
      'Reply with the number or the name of one option, or with your own answer.'
    )
    expect(claudeDialog(plan).text).toContain('Create plan-ok.txt.')
    expect(claudeDialog(plan).choices.map((c) => [c.label, c.reply])).toEqual([
      ['Approve', 'yes'],
      ['Reject', 'no']
    ])
  })

  it('gets no buttons when one button cannot hold the whole answer: several questions, or several picks', () => {
    const two = {
      tool_name: 'AskUserQuestion',
      tool_input: {
        questions: [
          { question: 'A?', options: [{ label: 'x' }] },
          { question: 'B?', options: [{ label: 'y' }] }
        ]
      }
    }
    const many = {
      tool_name: 'AskUserQuestion',
      tool_input: {
        questions: [{ question: 'Which?', options: [{ label: 'x' }], multiSelect: true }]
      }
    }
    expect(claudeDialog(two).choices).toEqual([])
    expect(claudeDialog(many).choices).toEqual([])
  })

  it('a number picks that option’s label, and any other text is the answer itself', () => {
    expect(decisionOf(hookAnswer(colour, '2'))).toEqual({
      behavior: 'allow',
      updatedInput: { ...colour.tool_input, answers: { 'Which colour?': 'Green' } }
    })
    expect(decisionOf(hookAnswer(colour, 'purple, please'))).toMatchObject({
      updatedInput: { answers: { 'Which colour?': 'purple, please' } }
    })
  })

  it('a many-pick answer reads numbers and names alike, on one line split by commas or one per line, and sends the picked labels in option order, as the keys of the same reply would', () => {
    const fruit = {
      tool_name: 'AskUserQuestion',
      tool_input: {
        questions: [
          {
            question: 'Which fruits?',
            options: [{ label: 'Apple' }, { label: 'Banana' }, { label: 'Cherry' }],
            multiSelect: true
          }
        ]
      }
    }
    for (const reply of ['3, 1, cherry,', '1\ncherry'])
      expect(decisionOf(hookAnswer(fruit, reply))).toMatchObject({
        updatedInput: { answers: { 'Which fruits?': 'Apple, Cherry' } }
      })
    expect(decisionOf(hookAnswer(fruit, 'Mango juice'))).toMatchObject({
      updatedInput: { answers: { 'Which fruits?': 'Mango juice' } }
    })
  })

  it('a reply of only a no word, English or Chinese, refuses the question, by the hook or by Esc, unless it is one question with that word as an option; own words that start with a no word are the answer', () => {
    const twoParts = {
      tool_name: 'AskUserQuestion',
      tool_input: {
        questions: [colour.tool_input.questions[0], { question: 'Size?', options: [] }]
      }
    }
    expect(decisionOf(hookAnswer(twoParts, 'no'))).toEqual({ behavior: 'deny', message: 'no' })
    const own = { ...colour, tool_input: { questions: [{ question: 'Go?', options: [] }] } }
    for (const reply of ['no', 'No.', 'deny!'])
      expect(decisionOf(hookAnswer(own, reply))).toEqual({ behavior: 'deny', message: reply })
    for (const reply of ['不', '不行！', '不要。', '拒绝', '否']) {
      expect(decisionOf(hookAnswer(own, reply))).toMatchObject({ behavior: 'deny' })
      expect(claudeKeysFor(own, reply, false)).toEqual({ ok: true, value: ['\x1b'] })
    }
    for (const reply of ['no, use the blue one', '不要蓝色的'])
      expect(decisionOf(hookAnswer(own, reply))).toMatchObject({
        behavior: 'allow',
        updatedInput: { answers: { 'Go?': reply } }
      })
    const offersNo = {
      ...colour,
      tool_input: {
        questions: [{ question: '加糖吗？', options: [{ label: '要' }, { label: '不要' }] }]
      }
    }
    expect(decisionOf(hookAnswer(offersNo, '不要'))).toMatchObject({
      behavior: 'allow',
      updatedInput: { answers: { '加糖吗？': '不要' } }
    })
    expect(decisionOf(hookAnswer(colour, 'no'))).toMatchObject({
      behavior: 'allow',
      updatedInput: { answers: { 'Which colour?': 'No' } }
    })
    expect(claudeKeysFor(twoParts, 'deny')).toEqual({ ok: true, value: ['\x1b'] })
    expect(claudeKeysFor(own, 'No.', false)).toEqual({ ok: true, value: ['\x1b'] })
    expect(decisionOf(hookAnswer(colour, 'No.'))).toMatchObject({
      behavior: 'allow',
      updatedInput: { answers: { 'Which colour?': 'No.' } }
    })
    for (const reply of ['no', 'No.']) {
      const pickNo = claudeKeysFor(colour, reply, false)
      expect(pickNo.ok && pickNo.value).not.toContain('\x1b')
    }
  })

  // CC§14
  it('approving a plan hands the plan back unchanged, since a bare allow is ignored', () => {
    expect(decisionOf(hookAnswer(plan, 'yes'))).toEqual({
      behavior: 'allow',
      updatedInput: plan.tool_input
    })
    expect(decisionOf(hookAnswer(plan, 'Add a test first.'))).toEqual({
      behavior: 'deny',
      message: 'Add a test first.'
    })
  })

  // CODEX§3
  it('a Codex approval is answered by y for yes and Esc for no, and anything else presses nothing', () => {
    expect(codexKeyFor('yes')).toBe('y')
    expect(codexKeyFor('Y')).toBe('y')
    expect(codexKeyFor('no')).toBe('\x1b')
    expect(codexKeyFor('maybe later')).toBeUndefined()
  })

  it('clear English and Chinese yes words, one or two together, approve on every path; a reply of only a no word refuses just as the No button does; anything more, less clear or asked back, and 2, refuses with those words', () => {
    const touch = { tool_name: 'Bash', tool_input: { command: 'touch a.txt' } }
    const yesWords = [
      'sure',
      'Yes, please',
      'yes，please',
      'go ahead!',
      '好',
      '好的。',
      '可以',
      '行！',
      '同意',
      'yeah',
      'Yep',
      'approved',
      'LGTM',
      '是的',
      '好吧',
      '好啊',
      '没问题',
      '可以的',
      'Sure, go ahead',
      'ok, go ahead',
      '好的，没问题。',
      '好的，',
      '好的~',
      'ok!!'
    ]
    const noWords = ['no。', '不', '不行！', '不要', '拒绝', '否']
    const notAPlainAnswer = [
      '2',
      'sure, but only in the tmp folder',
      'ok but not that one',
      'go ahead and push it too',
      'ok, no',
      'not ok',
      'no problem',
      'sure?',
      '好的，不过先别动',
      '好的，不要',
      '可以吗',
      '不可以',
      '不同意',
      '嗯',
      '对',
      '是'
    ]
    for (const reply of yesWords) {
      expect(yesOrNo(reply)).toBe('yes')
      expect(decisionOf(hookAnswer(touch, reply))).toMatchObject({ behavior: 'allow' })
      expect(claudeKeysFor(touch, reply)).toEqual({ ok: true, value: ['1'] })
    }
    for (const reply of noWords) {
      expect(yesOrNo(reply)).toBe('no')
      expect(hookAnswer(touch, reply)).toEqual(hookAnswer(touch, 'no'))
      expect(claudeKeysFor(touch, reply)).toEqual({ ok: true, value: ['\x1b'] })
    }
    for (const reply of notAPlainAnswer) {
      expect(yesOrNo(reply)).toBeUndefined()
      expect(decisionOf(hookAnswer(touch, reply))).toEqual({ behavior: 'deny', message: reply })
      expect(claudeKeysFor(touch, reply)).toEqual({ ok: true, value: ['\x1b'] })
    }
  })
})

describe('a managed session’s dialog: its full text, and the keys that answer it on another machine', () => {
  const bash = {
    tool_name: 'Bash',
    tool_input: { command: 'npm test -- --all', description: 'Run' }
  }

  it('the notice carries the whole question with numbered options, the whole plan, or the command', () => {
    expect(dialogText(colour)).toBe(
      'Which colour?\n1. Red — The red one\n2. Green — The green one\n3. No'
    )
    expect(dialogText(plan)).toBe('Approve this plan?\n\nCreate plan-ok.txt.')
    expect(dialogText(bash)).toBe('Claude asks to run:\n```\nnpm test -- --all\n```')
    expect(dialogText({ tool_name: 'Write', tool_input: { file_path: '/a', content: 'x' } })).toBe(
      'Claude asks to edit: `/a`\n```\n{"file_path":"/a","content":"x"}\n```'
    )
  })

  it('a file ask whose input says more than its path, such as what a search looks for, keeps that input under the path', () => {
    expect(dialogText({ tool_name: 'Read', tool_input: { file_path: '/a' } })).toBe(
      'Claude asks to read: `/a`'
    )
    expect(dialogText({ tool_name: 'Grep', tool_input: { pattern: 'TOKEN', path: '/a' } })).toBe(
      'Claude asks to read: `/a`\n```\n{"pattern":"TOKEN","path":"/a"}\n```'
    )
  })

  it('a command or tool input is shown as code, so Markdown in it never hides, bolds or links a part of it, a hidden line break in it shows by its name, and neither it nor the reason before it can close or open the code', () => {
    const fenceLines = (text: string): number =>
      text.split('\n').filter((l) => l.trimStart().startsWith('```')).length
    const command = 'a || b || c **d** [x.test](https://y.test) ```\necho `pwd`'
    const run = dialogText({ tool_name: 'Bash', tool_input: { command } })
    expect(run).toBe(
      'Claude asks to run:\n```\na || b || c **d** [x.test](https://y.test) `\u200b`\u200b`\necho `pwd`\n```'
    )
    expect(fenceLines(run)).toBe(2)
    const input = dialogText({
      tool_name: 'Note',
      tool_input: { note: 'ok\u2028Allowed: yes\u2029\u0085' }
    })
    expect(input).toBe(
      'Claude asks to use `Note`:\n```\n{"note":"ok<U+2028>Allowed: yes<U+2029><U+0085>"}\n```'
    )
    const reasoned = codexDialog(
      { id: 'r', command: 'echo `pwd`', reason: 'tidy\n```' },
      'Codex'
    ).text
    expect(reasoned).toBe('Codex asks to run (`` tidy `\u200b`\u200b` ``):\n```\necho `pwd`\n```')
    const edit = dialogText({
      tool_name: 'Edit',
      tool_input: { file_path: '/tmp/x\n```', old_string: 'a', new_string: 'b' }
    })
    expect(edit.split('\n')[0]).toBe('Claude asks to edit: `` /tmp/x `\u200b`\u200b` ``')
    expect(fenceLines(edit)).toBe(2)
    const unseen = 'a\u202eb\u00adc\u061cd\u2061e\u{e0041}f'
    const named = 'a<U+202E>b<U+00AD>c<U+061C>d<U+2061>e<U+E0041>f'
    expect(dialogText({ tool_name: 'Bash', tool_input: { command: unseen } })).toBe(
      `Claude asks to run:\n\`\`\`\n${named}\n\`\`\``
    )
    expect(dialogText({ tool_name: 'Note', tool_input: { note: unseen } })).toBe(
      `Claude asks to use \`Note\`:\n\`\`\`\n{"note":"${named}"}\n\`\`\``
    )
  })

  const firstLine = (text: string): string => text.split('\n')[0]
  const toolAsk = (name: string, reason?: string): string =>
    codexDialog(
      { id: 't', tool: { name, nameWithoutItsServer: name }, input: '{}', reason },
      'Codex'
    ).text
  const reasonOnly = (reason: string): string => codexDialog({ id: 'o', reason }, 'Codex').text

  it.each([
    ['underscores in a tool name', 'mcp__probe__ping', '`mcp__probe__ping`'],
    ['underscores in a path', '/repo/pkg/__init__.py', '`/repo/pkg/__init__.py`'],
    [
      'bold, a spoiler and a link',
      '**bold** ||spoiler|| [x](https://y)',
      '`**bold** ||spoiler|| [x](https://y)`'
    ],
    ['a backtick', 'a`b', '`` a`b ``'],
    ['a run of three backticks', 'a```b', '`` a`\u200b`\u200b`b ``'],
    [
      'a line break and a run that would open a code block',
      'tidy\n```\nrm',
      '`` tidy `\u200b`\u200b` rm ``'
    ],
    ['a hidden direction flip', '/a\u202eb', '`/a<U+202E>b`'],
    [
      'other characters nobody sees',
      'a\u00adb\u061cc\u2061d\u{e0041}e',
      '`a<U+00AD>b<U+061C>c<U+2061>d<U+E0041>e`'
    ]
  ])(
    'the tool name, the path and the reason on the first line of an approval show exactly as they are, as code: %s',
    (_, said, shown) => {
      expect(firstLine(toolAsk(said))).toBe(`Codex asks to use ${shown}:`)
      expect(firstLine(toolAsk('Note', said))).toBe(`Codex asks to use \`Note\` (${shown}):`)
      expect(codexDialog({ id: 'f', file: said, reason: said }, 'Codex').text).toBe(
        `Codex asks to edit: ${shown} (${shown})`
      )
      expect(reasonOnly(said)).toBe(`Codex asks for your approval: ${shown}`)
    }
  )

  it('a plan another agent waits on reads like Claude’s: the whole plan under "Approve this plan?", with Approve and Reject; with its text unread, it says where to read it', () => {
    const asked = { id: 'plan:1', command: 'implementation_plan.md', plan: true as const }
    expect(codexDialog({ ...asked, reason: 'Create plan-ok.txt.' }, 'Antigravity')).toEqual(
      claudeDialog(plan)
    )
    expect(codexDialog(asked, 'Antigravity').text).toBe(
      `Approve this plan?\n\n${PLAN_IS_IN_ITS_SESSION}`
    )
  })

  const DOWN = '\x1b[B'
  const UP = '\x1b[A'
  const downs = (n: number): string[] => Array<string>(n).fill(DOWN)
  const ups = (n: number): string[] => Array<string>(n).fill(UP)
  const CTRL_U = '\x15'
  const SHIFT_TAB = '\x1b[Z'
  const LETTER = 'x'
  const toTheEmptiedField = [...downs(3 + 2), ...ups(1), LETTER, CTRL_U]
  const toTheEmptiedFieldOfManyPicks = [...downs(3 + 3), ...ups(2), LETTER, CTRL_U]

  // CC§14
  it('before an answer the highlight goes to the bottom row and up to the own-words field, or to the last option where no row sits under the field, where a letter jumps into it, to empty it, then one row up onto an option, so a highlight or text the owner left there does not eat or spoil the answer', () => {
    expect(claudeKeysFor(colour, '2')).toEqual({ ok: true, value: [...toTheEmptiedField, UP, '2'] })
  })

  // CC§14
  it('a number or a label presses that option, and own words are typed into the emptied field, then Enter', () => {
    expect(claudeKeysFor(colour, 'green')).toEqual({
      ok: true,
      value: [...toTheEmptiedField, UP, '2']
    })
    expect(claudeKeysFor(colour, 'Purple')).toEqual({
      ok: true,
      value: [...toTheEmptiedField, 'Purple', '\r']
    })
    expect(claudeKeysFor(colour, '7')).toEqual({
      ok: true,
      value: [...toTheEmptiedField, '7', '\r']
    })
  })

  // CC§14
  it('several questions take one line each, after a way back to question 1 and with each question emptied first when the owner pressed keys since it was asked, else with only question 1 emptied: a pick moves on, picks or own words of a many-pick question are left from an option row by Tab, own words of a one-pick question by Enter, and 1 on the review page sends them all, while Enter sends a lone many-pick question', () => {
    const [q] = colour.tool_input.questions
    const fruit = {
      question: 'Which fruits?',
      options: [{ label: 'Apple' }, { label: 'Banana' }, { label: 'Cherry' }],
      multiSelect: true
    }
    const ask = (...questions: object[]): typeof colour =>
      ({ ...colour, tool_input: { questions } }) as typeof colour
    const backToTheFirst = (tabs: number, upsOntoAnOption: number[]): string[] => {
      const pass = upsOntoAnOption.flatMap((n) => [
        ...downs(3 + 3),
        ...ups(n),
        ...Array<string>(tabs).fill(SHIFT_TAB)
      ])
      return [...pass, ...pass]
    }
    expect(claudeKeysFor(ask(q, fruit), '2\n1, cherry')).toEqual({
      ok: true,
      value: [
        ...backToTheFirst(2, [2, 3]),
        ...toTheEmptiedField,
        UP,
        '2',
        ...toTheEmptiedFieldOfManyPicks,
        UP,
        '1',
        '3',
        '\t',
        '1'
      ]
    })
    expect(claudeKeysFor(ask(fruit, q), 'Mango juice\nPurple')).toEqual({
      ok: true,
      value: [
        ...backToTheFirst(2, [3, 2]),
        ...toTheEmptiedFieldOfManyPicks,
        'Mango juice',
        UP,
        '\t',
        ...toTheEmptiedField,
        'Purple',
        '\r',
        '1'
      ]
    })
    expect(claudeKeysFor(ask(q, fruit), '2\n1, cherry', false)).toEqual({
      ok: true,
      value: [...toTheEmptiedField, UP, '2', '1', '3', '\t', '1']
    })
    expect(claudeKeysFor(ask(q, fruit), 'Purple\nMango juice', false)).toEqual({
      ok: true,
      value: [...toTheEmptiedField, 'Purple', '\r', ...downs(3), 'Mango juice', UP, '\t', '1']
    })
    expect(claudeKeysFor(ask(q, q), '1\nPurple', false)).toEqual({
      ok: true,
      value: [...toTheEmptiedField, UP, '1', '4', 'Purple', '\r', '1']
    })
    expect(claudeKeysFor(ask(fruit), '3, 1, 3,')).toEqual({
      ok: true,
      value: [...backToTheFirst(1, [3]), ...toTheEmptiedFieldOfManyPicks, UP, '1', '3', '\t', '\r']
    })
    expect(claudeKeysFor(ask(fruit), '1\ncherry')).toEqual({
      ok: true,
      value: [...backToTheFirst(1, [3]), ...toTheEmptiedFieldOfManyPicks, UP, '1', '3', '\t', '\r']
    })
    expect(claudeKeysFor(ask(fruit), 'Mango juice')).toEqual({
      ok: true,
      value: [
        ...backToTheFirst(1, [3]),
        ...toTheEmptiedFieldOfManyPicks,
        'Mango juice',
        UP,
        '\t',
        '\r'
      ]
    })
    expect(claudeKeysFor(colour, 'Purple\nstripes')).toEqual({
      ok: true,
      value: [...toTheEmptiedField, 'Purple stripes', '\r']
    })
    expect(claudeKeysFor(ask(q, fruit), '2')).toEqual({
      ok: false,
      error: askHow(ask(q, fruit))
    })
  })

  // CC§14
  it('an approval takes 1 for yes; a plan takes Ctrl+U on every row of a dialog of two to five rows, whichever row holds the highlight, before the Shift+Tab that approves it, so text left in its feedback row (the last, where Down wraps to the first) is never sent; both take Esc alone for no and for any other words, which never go into the open dialog, where the Enter after them would say yes', () => {
    expect(claudeKeysFor(bash, 'yes')).toEqual({ ok: true, value: ['1'] })
    const keys = claudeKeysFor(plan, 'yes')
    if (!keys.ok) throw new Error(keys.error)
    expect(keys.value.at(-1)).toBe(SHIFT_TAB)
    for (const rows of [2, 3, 4, 5])
      for (let start = 0; start < rows; start++) {
        let row = start
        let feedbackLeft = true
        for (const key of keys.value.slice(0, -1)) {
          if (key === DOWN) {
            row = (row + 1) % rows
            continue
          }
          expect(key).toBe(CTRL_U)
          if (row === rows - 1) feedbackLeft = false
        }
        expect({ rows, start, feedbackLeft }).toEqual({ rows, start, feedbackLeft: false })
      }
    for (const p of [bash, plan]) {
      for (const reply of ['no', 'Add a test first.'])
        expect(claudeKeysFor(p, reply)).toEqual({ ok: true, value: ['\x1b'] })
    }
  })

  // CC§14
  it('a finished call is the asked one when its name matches and every input it has matches the question’s', () => {
    expect(isAskedCall(bash, { name: 'Bash', input: bash.tool_input })).toBe(true)
    expect(isAskedCall(plan, { name: 'ExitPlanMode', input: {} })).toBe(true)
    expect(isAskedCall(bash, { name: 'Bash', input: { command: 'ls' } })).toBe(false)
    expect(isAskedCall(bash, { name: 'Read', input: {} })).toBe(false)
  })

  // CC§14
  it('a question answered in the terminal is the asked call, though the transcript orders its keys differently from the hook', () => {
    const [q] = colour.tool_input.questions
    const asWritten = {
      questions: [
        { question: q.question, header: q.header, multiSelect: q.multiSelect, options: q.options }
      ]
    }
    expect(isAskedCall(colour, { name: 'AskUserQuestion', input: asWritten })).toBe(true)
  })
})
