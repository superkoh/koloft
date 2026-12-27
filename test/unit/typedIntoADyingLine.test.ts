import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { inspect } from 'util'
import { Terminal } from '@xterm/headless'
import {
  readableKeys,
  RECONNECT_NOTICE,
  TypedIntoADyingLine
} from '../../src/main/remote/typedIntoADyingLine'

const TMUX_ATTACHES = '\x1b[?1049h\x1b[?1h\x1b=\x1b[H\x1b[2J'
const THE_LINE_CLEARS_THE_SCREEN =
  '\x1b[?1000l\x1b[?1004l\x1b[?2004l\x1b[?25h\x1b[?1049l\x1b[H\x1b[2J'
const RETRIES = `${THE_LINE_CLEARS_THE_SCREEN}${RECONNECT_NOTICE}\r\n`
const TURNS_BRACKETED_PASTE_ON = '\x1b[?2004h'
const SSHS_LAST_WORDS = 'client_loop: send disconnect: Broken pipe\r\n'
const AGENT = 'agent is ready\r\n> '
const BACK = TMUX_ATTACHES + AGENT
const BACK_TORN_IN_ITS_FIRST_CODE = [
  ...Array.from({ length: '\x1b[?1049h'.length - 1 }, (_, i) => [
    BACK.slice(0, i + 1),
    BACK.slice(i + 1)
  ]),
  [...BACK]
]
const SSH_ASKS = "kuser@box's password: "
const SSH_GIVES_UP_AFTER_MS = 60_000
const THE_LINE_WAITS_MS = 2_000
const MAY_NOT = 'may not have reached the machine'
const NOT_LISTED = 'It is not listed'
const WORDS = 'please also run the tests'
const PASSWORD = 'ΞΨΩΦ'
const ANY_OF_THE_PASSWORD = /[ΞΨΩΦ]/

const passes = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)

let term: Terminal

beforeEach(() => {
  vi.useFakeTimers()
  term = new Terminal({ cols: 80, rows: 30, allowProposedApi: true })
})
afterEach(() => {
  term.dispose()
  vi.useRealTimers()
})

const textOf = (buffer: typeof term.buffer.active): string =>
  Array.from(
    { length: buffer.length },
    (_, y) => buffer.getLine(y)?.translateToString(true) ?? ''
  ).join('\n')

const inView = (): string[] =>
  Array.from(
    { length: term.rows },
    (_, y) =>
      term.buffer.active.getLine(term.buffer.active.baseY + y)?.translateToString(true) ?? ''
  )

async function remoteTab(
  look: () => Promise<string[] | undefined> = async () => inView(),
  startsWith = TMUX_ATTACHES + AGENT
) {
  let shown = ''
  const line = new TypedIntoADyingLine(look, (output) => {
    shown += output
    term.write(output)
  })
  const says = async (output: string): Promise<void> => {
    line.said(output)
    await passes(20)
  }
  const types = (keys: string): void => {
    for (const key of keys) line.typed(key)
  }
  await says(startsWith)
  return {
    line,
    says,
    types,
    sshGivesUp: async (): Promise<void> => {
      await passes(SSH_GIVES_UP_AFTER_MS)
      await says(SSHS_LAST_WORDS)
      await says(RETRIES)
    },
    shown: () => shown,
    everythingShownOrKept: () => shown + inspect(line, { depth: Infinity, showHidden: true })
  }
}

describe('the reconnect screen of a remote tab says what was typed while its line was dying', () => {
  it('lists what was typed after the last answer, an Esc apart from the words after it, as what may not have arrived, though ssh prints its own last words before it ends', async () => {
    const tab = await remoteTab()
    tab.types('\x1b' + WORDS)
    await tab.sshGivesUp()
    const screen = textOf(term.buffer.active)
    expect(screen).toContain(RECONNECT_NOTICE)
    expect(screen).toContain(MAY_NOT)
    expect(screen).toContain(`[esc]${WORDS}`)
    expect(screen).not.toMatch(/did not|didn't/i)
  })

  it.each([
    [
      'Claude Code billed by an API key',
      [
        ' ▐▛███▛█   Claude Code v2.1.358',
        '▝▜██████▀  Opus 5.6 · API Usage Billing',
        ' ▝▝   ▝▝   ~/proj',
        '❯ ',
        '  ⏸ manual mode on · ? for shortcuts'
      ]
    ],
    [
      'Antigravity signed in with an API key',
      [
        '      ▄▀▀▄        Antigravity CLI 1.5.10',
        '     ▀▀▀▀▀▀       Gemini API key',
        '    ▀▀▀▀▀▀▀▀      Gemini 3.1 Pro (Low)',
        '   ▄▀▀    ▀▀▄     ~/proj',
        '>',
        '? for shortcuts                                             Gemini 3.1 Pro · low'
      ]
    ]
  ])('lists it on the everyday screen of %s, which asks for no secret', async (_, screen) => {
    const tab = await remoteTab(undefined, TMUX_ATTACHES + screen.join('\r\n'))
    tab.types(WORDS)
    await tab.sshGivesUp()
    expect(textOf(term.buffer.active)).toContain(WORDS)
  })

  it('leaves out what the machine answered while the line lived on, and says nothing more than before when nothing else was typed', async () => {
    const tab = await remoteTab()
    tab.types('answered words')
    await tab.says('answered words')
    await passes(5_000)
    await tab.says(RETRIES)
    expect(textOf(term.buffer.active).trim()).toBe(RECONNECT_NOTICE)

    await tab.says(TMUX_ATTACHES + AGENT)
    tab.types('more answered words')
    await tab.says('more answered words')
    await passes(5_000)
    tab.types(WORDS)
    await tab.sshGivesUp()
    expect(textOf(term.buffer.active)).toContain(WORDS)
    expect(textOf(term.buffer.active)).not.toContain('answered words')
  })

  it('says nothing more than before when all that was typed was erased again', async () => {
    const tab = await remoteTab()
    tab.types('oops' + '\x7f'.repeat(4))
    await tab.sshGivesUp()
    expect(textOf(term.buffer.active).trim()).toBe(RECONNECT_NOTICE)
  })

  it.each<[string, string[], string]>([
    ['a corrected typo as the corrected word', [...'tesst\x7f\x7ft'], 'test'],
    [
      'Chinese corrected by whole characters',
      ['你好吗', '\x7f', ' ', '👍🏽', '👍🏽', '\x7f'],
      '你好 👍🏽'
    ],
    [
      'a backspace after an arrow by name, as nobody knows what it erased',
      ['ab', '\x1b[D', '\x1bOD', '\x7f', 'c'],
      'ab[left ×2][backspace]c'
    ],
    ['a backspace into words typed before the list by name', [...'\x7f\x7fc'], '[backspace ×2]c'],
    ['a key that changes the text by name', [...'one\x15two'], 'one[ctrl-u]two'],
    [
      'several lines and each Enter that sends',
      ['one', '\x1b\r', 'two', '\r', 'three'],
      'one\ntwo[enter]\nthree'
    ],
    [
      'a paste as its text, a backspace after it by name',
      ['\x1b[200~one\rtwo\x1b[201~', '\x7f'],
      'one\ntwo[backspace]'
    ],
    [
      'a key it has no name for as such, never as letters',
      ['\x1b[1;5C', 'a', '\x1bb'],
      '[another key]a[another key]'
    ],
    ['an Esc before a paste as both', ['\x1b', '\x1b[200~pasted\x1b[201~'], '[esc]pasted'],
    ['two Escs before words as both', ['\x1b', '\x1b', ...'then'], '[esc ×2]then'],
    ['an Esc before Enter as two keys, no line break', ['a', '\x1b', '\r', 'b'], 'a[esc][enter]\nb']
  ])('shows %s', (_, writes, shown) => {
    expect(readableKeys(writes)).toBe(shown)
  })

  it.each([
    [
      'a paste of many lines, whose escape codes do not run there',
      `\x1b[200~${['first \x1b[2J\x1b]0;x\x07line', ...Array(500).fill('another line')].join('\r')}\x1b[201~`,
      /first .*line/
    ],
    ['a long message in Chinese', '请把测试也跑一遍'.repeat(250), /请把测试也跑一遍/]
  ])('the notice stays in view above %s', async (_, typed, itsStart) => {
    const tab = await remoteTab()
    tab.line.typed(typed)
    await tab.sshGivesUp()
    const screen = inView().join('\n')
    expect(screen).toContain(RECONNECT_NOTICE)
    expect(screen).toContain(MAY_NOT)
    expect(screen).toMatch(itsStart)
    expect(screen).toMatch(/more characters/)
  })

  it('the list survives every retry and is gone, from the screen under the agent too, once the session is back', async () => {
    const tab = await remoteTab()
    tab.types(WORDS)
    await tab.sshGivesUp()
    for (let retry = 0; retry < 10; retry++) {
      await passes(THE_LINE_WAITS_MS)
      await tab.says('ssh: connect to host box port 22: Operation timed out\r\n' + RETRIES)
      expect(inView().join('\n')).toContain(WORDS)
    }
    await passes(THE_LINE_WAITS_MS)
    await tab.says(TMUX_ATTACHES + AGENT)
    expect(textOf(term.buffer.active)).toContain('agent is ready')
    expect(textOf(term.buffer.normal)).not.toContain(WORDS)

    await tab.says(RETRIES)
    expect(textOf(term.buffer.active).trim()).toBe(RECONNECT_NOTICE)
  })

  it.each([
    { cameBack: 'at once', after: 2_000, listUpFor: 2_500, sessionBy: 3_500 },
    { cameBack: 'just before ten seconds', after: 8_000, listUpFor: 1_500, sessionBy: 2_500 }
  ])(
    'when the line comes back $cameBack, the list stays up only a moment more, short enough that tmux still takes the answers of the terminal, then the session shows with all it drew meanwhile',
    async ({ after, listUpFor, sessionBy }) => {
      const tab = await remoteTab()
      tab.types(WORDS)
      await tab.sshGivesUp()
      await passes(after)
      await tab.says(TMUX_ATTACHES + AGENT)
      await tab.says('ship it? ')
      await passes(listUpFor)
      expect(inView().join('\n')).toContain(WORDS)
      await passes(sessionBy - listUpFor)
      expect(inView().join('\n')).toContain('agent is ready\n> ship it?')
      expect(inView().join('\n')).not.toContain(WORDS)
    }
  )

  it.each([
    SSH_ASKS,
    'Are you sure you want to continue connecting (yes/no/[fingerprint])? ',
    'Confirm user presence for key ED25519-SK SHA256:abc\r\n'
  ])('what ssh says while it reconnects shows at once, under the list: %s', async (said) => {
    const tab = await remoteTab()
    tab.types(WORDS)
    await tab.sshGivesUp()
    await tab.says(said)
    expect(inView().join('\n')).toContain(WORDS)
    expect(inView().join('\n')).toContain(said.trimEnd())
  })

  it('wherever the pty tears the code with which the session takes the screen back, the list is erased first and the session gets every byte in order', async () => {
    for (const pieces of BACK_TORN_IN_ITS_FIRST_CODE) {
      term.reset()
      const tab = await remoteTab()
      tab.types(WORDS)
      await tab.sshGivesUp()
      await passes(SSH_GIVES_UP_AFTER_MS)
      const before = tab.shown()
      for (const piece of pieces) tab.line.said(piece)
      await passes(20)
      expect(
        tab
          .shown()
          .slice(before.length)
          .replace(/^(?:\x1b\[(?:H|2J|3J))+/, '')
      ).toBe(BACK)
      expect(textOf(term.buffer.normal)).not.toContain(WORDS)
      expect(tab.line.listed).toBe(false)
    }
  })

  it('with no list to erase, the screen gets exactly the bytes that came, however the pty tears them', async () => {
    for (const pieces of [...BACK_TORN_IN_ITS_FIRST_CODE, [...BACK, ...RETRIES, ...BACK]]) {
      const tab = await remoteTab(undefined, 'Welcome\r\n')
      for (const piece of pieces) tab.line.said(piece)
      expect(tab.shown()).toBe('Welcome\r\n' + pieces.join(''))
    }
  })

  it('two retries and the session coming back in one piece of output draw the list after each notice and never on the screen of the agent', async () => {
    const tab = await remoteTab()
    tab.types(WORDS)
    await passes(SSH_GIVES_UP_AFTER_MS)
    await tab.says(RETRIES + RETRIES + BACK)
    const afterEachNotice = tab.shown().split(RECONNECT_NOTICE).slice(1)
    expect(afterEachNotice).toHaveLength(2)
    for (const drawn of afterEachNotice) expect(drawn).toMatch(/^\s*\[Koloft\] What you typed last/)
    expect(inView().join('\n')).toContain(WORDS)
    await passes(3_500)
    expect(textOf(term.buffer.active)).toContain('agent is ready')
    expect(textOf(term.buffer.active)).not.toContain(WORDS)
    expect(textOf(term.buffer.normal)).not.toContain(WORDS)
  })

  it('a paste made while the list still covers the session that is back goes as one paste, as the terminal hears at once that the agent takes pastes', async () => {
    const tab = await remoteTab()
    tab.types(WORDS)
    await tab.sshGivesUp()
    expect(term.modes.bracketedPasteMode).toBe(false)
    await tab.says(TMUX_ATTACHES + TURNS_BRACKETED_PASTE_ON + AGENT)
    expect(term.modes.bracketedPasteMode).toBe(true)
    expect(inView().join('\n')).toContain(WORDS)
    expect(inView().join('\n')).not.toContain('agent is ready')
  })

  it('a key pressed once the line is back brings the session at once; one pressed before that, a mouse move or an answer of the terminal does not cost the list', async () => {
    const tab = await remoteTab()
    tab.types(WORDS)
    await tab.sshGivesUp()
    tab.types('still typing')
    await passes(THE_LINE_WAITS_MS)
    await tab.says(TMUX_ATTACHES + AGENT)
    tab.line.typed('\x1b[<35;10;5M')
    tab.line.typed('\x1b[>0;276;0c')
    await passes(20)
    expect(inView().join('\n')).toContain(WORDS)
    tab.line.typed('x')
    await passes(20)
    expect(inView().join('\n')).toContain('agent is ready')
    expect(inView().join('\n')).not.toContain(WORDS)
  })

  it('the reconnect sentence printed by an agent on its own screen changes nothing there, also right after something was typed', async () => {
    const tab = await remoteTab()
    const before = tab.shown()
    const printed = `grep found:\r\n${RECONNECT_NOTICE}\r\none match\r\n`
    await tab.says(printed)
    tab.types('grep it again')
    await passes(2_000)
    await tab.says(printed)
    await tab.says('still drawing')
    expect(tab.shown()).toBe(`${before}${printed}${printed}still drawing`)
  })
})

describe('no character of what may be a password is kept or shown', () => {
  it.each<[string, string]>([
    ...[
      ['sudo', '[sudo] password for kuser:'],
      ['a sudo in a language it has no word for', '[sudo] geslo za kuser:'],
      ['an ssh key', "Enter passphrase for key '/home/kuser/.ssh/id_ed25519':"],
      ['a field that masks what is typed', '│ ••••••• │'],
      ['a masked field with two dots in it', '│ •• │'],
      ['an API key', 'Paste your API key here'],
      ['the code of a sign-in', 'Paste code here if prompted >'],
      ['a one-time password', 'OTP:'],
      ['a second factor', '2FA code:'],
      ['a code of so many digits', 'Enter the 6-digit code from your app'],
      ['Ansible', 'BECOME pass:'],
      ['an encryption key', 'Encryption key:'],
      ['a prompt the terminal wrapped in the middle of a word', `${'~'.repeat(76)} Password:`],
      ['a prompt wrapped between two words', 'It wants the access\r\nkey of this project'],
      ...[
        '密码',
        'Wachtwoord',
        'Hasło',
        'Şifre',
        'Passord',
        'Adgangskode',
        'Salasana',
        'Mật khẩu',
        'Jelszó',
        'Lozinka',
        'Contrasenya'
      ].map((word) => [word, `${word}:`])
    ].map(([name, prompt]): [string, string] => [name, `${prompt}\r\nesc to cancel`]),
    ['a last line that ends in a colon, in any language', 'Geslo za kuser: ']
  ])('when the screen asks for a secret: %s', async (_, prompt) => {
    const tab = await remoteTab()
    await tab.says(prompt)
    tab.types(PASSWORD.slice(0, 2))
    await passes(5_000)
    tab.types(PASSWORD.slice(2) + '\r')
    expect(tab.everythingShownOrKept()).not.toMatch(ANY_OF_THE_PASSWORD)
    await tab.sshGivesUp()
    const screen = textOf(term.buffer.active)
    expect(screen).toContain(MAY_NOT)
    expect(screen).toContain(NOT_LISTED)
    expect(tab.everythingShownOrKept()).not.toMatch(ANY_OF_THE_PASSWORD)
  })

  it("typed at the machine's sign-in question before the agent's screen is there", async () => {
    const tab = await remoteTab(undefined, SSH_ASKS)
    tab.types(PASSWORD + '\r')
    expect(tab.everythingShownOrKept()).not.toMatch(ANY_OF_THE_PASSWORD)
    await tab.sshGivesUp()
    expect(tab.everythingShownOrKept()).not.toMatch(ANY_OF_THE_PASSWORD)
  })

  it('typed at that question when it comes again between two attaches, and the list from before stays as it was', async () => {
    const tab = await remoteTab()
    tab.types(WORDS)
    await tab.sshGivesUp()
    await passes(THE_LINE_WAITS_MS)
    await tab.says(SSH_ASKS)
    tab.types(PASSWORD + '\r')
    expect(tab.everythingShownOrKept()).not.toMatch(ANY_OF_THE_PASSWORD)
    await tab.sshGivesUp()
    expect(textOf(term.buffer.active)).toContain(WORDS)
    expect(tab.everythingShownOrKept()).not.toMatch(ANY_OF_THE_PASSWORD)
  })

  it.each<[string, () => Promise<string[] | undefined>, number]>([
    ['the screen could not be looked at', async () => undefined, SSH_GIVES_UP_AFTER_MS],
    [
      'the screen was still blank, in a window just opened again',
      async () => Array(30).fill(''),
      SSH_GIVES_UP_AFTER_MS
    ],
    ['the line ended before the screen was looked at', async () => inView(), 100],
    [
      'the line ended before the look was answered',
      () => new Promise((answer) => setTimeout(() => answer([AGENT]), 3_000)),
      2_000
    ]
  ])('when %s: the reconnect screen only says it is not listed', async (_, look, endsAfter) => {
    const tab = await remoteTab(look)
    tab.types(PASSWORD)
    await passes(endsAfter)
    await tab.says(RETRIES)
    expect(textOf(term.buffer.active)).toContain(MAY_NOT)
    expect(textOf(term.buffer.active)).toContain(NOT_LISTED)
    await passes(SSH_GIVES_UP_AFTER_MS)
    expect(tab.everythingShownOrKept()).not.toMatch(ANY_OF_THE_PASSWORD)
  })

  it('when the machine takes the question off the screen while Koloft looks at it, and the line ends right after', async () => {
    const tab = await remoteTab(async () => {
      await new Promise((drawn) => setTimeout(drawn, 500))
      return inView()
    })
    await tab.says('[sudo] password for kuser: ')
    tab.types(PASSWORD)
    await passes(1_200)
    await tab.says('\x1b[H\x1b[2J' + AGENT)
    await passes(500)
    await tab.says(RETRIES)
    expect(textOf(term.buffer.active)).toContain(NOT_LISTED)
    expect(tab.everythingShownOrKept()).not.toMatch(ANY_OF_THE_PASSWORD)
  })

  it('answered by the machine: it is dropped, though the words typed after it are listed', async () => {
    const tab = await remoteTab()
    await tab.says('[sudo] password for kuser: ')
    tab.types(PASSWORD + '\r')
    await tab.says('\x1b[H\x1b[2J' + AGENT)
    await passes(5_000)
    tab.types(WORDS)
    await tab.sshGivesUp()
    expect(textOf(term.buffer.active)).toContain(WORDS)
    expect(tab.everythingShownOrKept()).not.toMatch(ANY_OF_THE_PASSWORD)
  })
})
