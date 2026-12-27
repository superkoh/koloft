import { describe, expect, it } from 'vitest'
import {
  codexRefusedTheCommandLeftInItsComposer,
  codexShowsAnAsk,
  codexShowsAPanel,
  codexShowsAPanelOnItsScreen
} from '../../src/agents/codex/shared/inputBox'
import { agyRefusedTheCommandLeftInItsBox } from '../../src/agents/agy/shared/inputBox'

const FOOTER = ['', '  GPT-6.1-Sol default · ~/work', '  ? for shortcuts', '', '']
const COMPOSER = ['› Ask Codex to do anything', ...FOOTER]
const RULE = '─'.repeat(100)

// CODEX§21
describe('Codex shows a panel: the closing key a menu, list or pager names under its last › row', () => {
  it('never answers "no panel", since a command left unsent in the composer looks like an empty one, and a reply above the composer that names those keys is not a panel', () => {
    expect(codexShowsAPanel(['  >_ OpenAI Codex (v0.166.0)', '', ...COMPOSER])).toBeUndefined()
    expect(
      codexShowsAPanel([
        '/status',
        '  Model:               GPT-6.1-Sol (reasoning low, summaries auto)',
        '  Limits:              data not available yet',
        '',
        ...COMPOSER
      ])
    ).toBeUndefined()
    expect(
      codexShowsAPanel(['• The pager says q close, and the picker says esc back.', '', ...COMPOSER])
    ).toBeUndefined()
  })

  it('sees the pickers /model, /permissions and /review and the /keymap list, whose highlighted row carries the › mark', () => {
    expect(
      codexShowsAPanel([
        '  Select Model and Effort',
        '',
        '› 1. GPT-6.1-Sol (current)  Latest workhorse model for coding and everyday work.',
        '  2. GPT-6-Astra            Frontier intelligence for the most demanding work.',
        '↓',
        '  enter select · esc back'
      ])
    ).toBe(true)
    expect(
      codexShowsAPanel([
        '› Global       - Open Agents                unbound',
        '  Composer       Submit                     enter',
        '↓',
        '  left/right group · enter edit shortcut · * custom · - unbound · esc close'
      ])
    ).toBe(true)
  })

  it('sees the /statusline and /experimental pickers, which Esc cancels', () => {
    expect(
      codexShowsAPanel([
        '  Configure Status Line',
        '  Type to search',
        '› [x] Use theme colors      Apply colors from the active /theme',
        '  [x] context-used          Percentage of context window used (omitted when unknown)',
        '↓',
        '  Context 0% used · 0.172.0 · gpt-6.2-sol default · ~/work',
        '  space toggle · ←/→ reorder · enter save · esc cancel'
      ])
    ).toBe(true)
    expect(
      codexShowsAPanel([
        '  Experimental features',
        '› [ ] Custom status line',
        '',
        '  space toggle · enter save · esc cancel'
      ])
    ).toBe(true)
  })

  it('sees the /status report in a tab under 51 columns, whose last row names esc without what it does, also with a field picked; the same rows quoted in a reply above the composer are not a panel', () => {
    const report = (picked: ' ' | '›', keys: string): string[] => [
      '• PONG',
      '',
      '  >_ Session status                     v0.180.0',
      '',
      '   Overview   Configuration   Session',
      '',
      '  Model:            GPT-6 Luna (reasoning',
      '                    medium)',
      `${picked} Context window:   100% left (1.23K used /`,
      '                    258K)',
      '',
      keys,
      ''
    ]
    const opened = report(' ', '  ←→  ↑/↓/j/k  c all  esc')
    expect(codexShowsAPanel(opened)).toBe(true)
    expect(codexShowsAPanel(report('›', '  ←→  ↑/↓/j/k  enter copy  c all  esc'))).toBe(true)
    expect(codexShowsAPanel([...opened, ...COMPOSER])).toBeUndefined()
  })

  it('reads the tab’s screen only when it was not handed one, cannot say when the screen cannot be read, and takes an ask box nobody waits for as a panel', async () => {
    const PICKER = ['› 1. GPT-6.1-Sol (current)', '  enter select · esc back']
    const DEAD_BOX = ['› 1. Yes, proceed (y)', '  Press enter to confirm or esc to cancel']
    let shown: string[] | undefined = PICKER
    const reads: string[] = []
    const showsAPanel = codexShowsAPanelOnItsScreen(
      async (tabId) => (reads.push(tabId), shown),
      (tabId, lines) => tabId === 'tab-with-a-dead-box' && lines === DEAD_BOX
    )
    expect(await showsAPanel('tab-1', COMPOSER)).toBeUndefined()
    expect(reads).toEqual([])
    expect(await showsAPanel('tab-1')).toBe(true)
    expect(reads).toEqual(['tab-1'])
    shown = DEAD_BOX
    expect(await showsAPanel('tab-with-a-dead-box')).toBe(true)
    expect(await showsAPanel('tab-1')).toBeUndefined()
    shown = undefined
    expect(await showsAPanel('tab-1')).toBeUndefined()
  })

  it('sees the full-screen /resume list and the /diff pager, which only q closes', () => {
    expect(
      codexShowsAPanel([
        ' Resume a previous session',
        '  No sessions yet',
        `${RULE} 0 / 0 · 100% ─`,
        ' enter resume   esc exit   ⌃c exit   tab focus sort/filter   ←/→ change option',
        ' ⌃o comfortable view   ⌃t transcript   ⌃e expand   ↑/↓ browse',
        ''
      ])
    ).toBe(true)
    expect(
      codexShowsAPanel([
        '/ D I F F / / / / /',
        '+two',
        '~',
        `${RULE} 100% ─`,
        ' ↑/↓ to scroll · pgup/pgdn to page · home/end to jump',
        ' q close',
        ''
      ])
    ).toBe(true)
  })
})

// CODEX§49
describe('Codex shows the box of an ask: the line of its keys under its last › row', () => {
  const box = (...keys: string[]): string[] => [
    '  Would you like to run the following command?',
    '› 1. Yes, proceed (y)',
    '  2. No, and tell Codex what to do differently (esc)',
    '',
    ...keys
  ]

  it.each([
    ['a command, a file or a permission', '  Press enter to confirm or esc to cancel'],
    ['a tool approval or a form', '  enter to submit | esc to cancel'],
    ['a form that F6 declines', '  enter to submit | f6 to decline | esc to cancel'],
    ['a question', '  tab to add notes | enter to submit answer | esc to interrupt']
  ])('sees the box of %s, and no longer once the composer is back under it', (_what, keys) => {
    expect(codexShowsAnAsk(box(keys))).toBe(true)
    expect(codexShowsAnAsk([...box(keys), '', ...COMPOSER])).toBe(false)
  })

  it('takes neither a menu, nor the composer, nor a screen it cannot read for one', () => {
    expect(codexShowsAnAsk(['› 1. GPT-6.1-Sol (current)', '  enter select · esc back'])).toBe(false)
    expect(codexShowsAnAsk(COMPOSER)).toBe(false)
    expect(codexShowsAnAsk([])).toBe(false)
  })
})

const CODEX_REFUSED = (name: string): string =>
  `• Unrecognized command '${name}'. Type "/" for a list of supported commands.`

// CODEX§21
describe('Codex refused the command left in its composer: its newest notice, right above the composer, names that command', () => {
  it('reads the name alone, whatever followed it, and only that name', () => {
    const refused = ['', CODEX_REFUSED('/stauts'), '', '› /stauts foo', ...FOOTER]
    expect(codexRefusedTheCommandLeftInItsComposer(refused, '/stauts foo')).toBe(true)
    expect(codexRefusedTheCommandLeftInItsComposer(refused, '/stau')).toBe(false)
    expect(codexRefusedTheCommandLeftInItsComposer(refused, '/status')).toBe(false)
  })

  it('reads it when a narrow tab wraps the notice in the middle of the name', () => {
    const wrapped = [
      "• Unrecognized command '/some-very-long-",
      'unknown-command-name\'. Type "/" for a',
      'list of supported commands.',
      '› /some-very-long-unknown-command-name'
    ]
    expect(
      codexRefusedTheCommandLeftInItsComposer(wrapped, '/some-very-long-unknown-command-name')
    ).toBe(true)
  })

  it('does not take an older refusal, or a reply quoting one, for the newest notice', () => {
    const quoted = [
      CODEX_REFUSED('/review'),
      "• The test expects Unrecognized command '/review' here.",
      '› /review',
      ...FOOTER
    ]
    expect(codexRefusedTheCommandLeftInItsComposer(quoted, '/review')).toBe(false)
  })
})

// AGY§23
describe('Antigravity refused the command left in its box: its box row shows the refusal of exactly that text', () => {
  it('sees a bare unknown command, and nothing else', () => {
    const box = (row: string): string[] => [RULE, row, RULE]
    expect(agyRefusedTheCommandLeftInItsBox(box('> Unknown command: /stauts'), '/stauts')).toBe(
      true
    )
    expect(agyRefusedTheCommandLeftInItsBox(box('> /stauts'), '/stauts')).toBe(false)
    expect(agyRefusedTheCommandLeftInItsBox(box('> Unknown command: /stauts'), '/status')).toBe(
      false
    )
  })
})
