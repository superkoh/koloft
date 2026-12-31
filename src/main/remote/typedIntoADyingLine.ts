import { nameOfKey, pressesAKey, withoutMouseAndFocusReports } from '@core/typeKeys'

export const RECONNECT_NOTICE = '[Koloft] connection lost, reconnecting in 2s…'

// PLATFORM§33
const SSHS_LAST_WORDS_COME_THIS_CLOSE_TO_ITS_END_MS = 1000
const NO_ANSWER_FOR_THIS_LONG_IS_WORTH_A_LOOK_MS = 1000
const LIST_IS_READ_WITHIN_MS = 10_000
// PLATFORM§35
const TMUX_STILL_TAKES_THE_TERMINALS_ANSWERS_MS = 3000
const MOST_LINES_LISTED = 10
const MOST_CHARACTERS_LISTED = 700

// PLATFORM§83
const TMUX_TAKES_THE_SCREEN = '\x1b[?1049h'
const TMUX_GIVES_THE_SCREEN_BACK = '\x1b[?1049l'
const ERASE_THE_LIST = '\x1b[H\x1b[2J\x1b[3J'
const TURNS_OF_THE_LINE = new RegExp(
  `\\x1b\\[\\?1049[hl]|${RECONNECT_NOTICE.replace(/[[\]\\]/g, '\\$&')}\\r?\\n`,
  'g'
)
const PASTE_SWITCHES = /\x1b\[\?2004[hl]/g
const START_OF_A_TURN = /\x1b(?:\[(?:\?\d*)?)?$/
const LONGEST_TURN_LESS_ONE = RECONNECT_NOTICE.length + 1

const ASKS_FOR_A_SECRET = new RegExp(
  [
    'pass(?:word|phrase|code)|passwort|kennwort|mot de passe|contraseña|senha|parola|wachtwoord',
    'passord|adgangskode|salasana|mật khẩu|jelsz[óa]|lozinka|contrasenya|\\[sudo\\]',
    'hasło|lösenord|heslo|şifre|пароль|密码|密碼|口令|验证码|驗證碼|パスワード|암호|비밀번호',
    '\\b(?:pin|otp|2fa|pwd|token|secrets?|credentials?)\\b',
    '\\b(?:your|an|the) (?:\\w+ )?api[ _-]?key|\\b(?:access|private|secret|license|recovery|encryption)[ _-]key',
    '\\b(?:paste|enter|type) (?:[\\w-]+ ){0,3}(?:code|key)\\b',
    '\\b(?:verification|authori[sz]ation|authentication|one-time|two-factor|security|login|device) code\\b',
    '\\b(?:pass|code|key|phrase) ?[:：]'
  ].join('|'),
  'i'
)
const A_MASKED_FIELD = /\*{3,}|[•●]{2,}/
const A_PROMPT_IN_ANY_LANGUAGE = /[:：]\s*$/

export function mayAskForASecret(screen: string[]): boolean {
  const wrappedBetweenWords = screen.join(' ')
  const wrappedInsideAWord = screen.join('')
  return (
    A_PROMPT_IN_ANY_LANGUAGE.test(wrappedBetweenWords) ||
    [wrappedBetweenWords, wrappedInsideAWord].some(
      (text) => ASKS_FOR_A_SECRET.test(text) || A_MASKED_FIELD.test(text)
    )
  )
}

const ONE_KEY_OR_SOME_WORDS =
  /\x1b\[200~([\s\S]*?)(?:\x1b\[201~|$)|\x1b\r|\x1b\[[\d;:?<>=]*[ -/]*[@-~]|\x1bO[\s\S]|\x1b[\s\S]?|[\x00-\x1f\x7f-\x9f]|[^\x00-\x1f\x7f-\x9f]+/g
const CONTROLS_BUT_A_LINE_BREAK = /[\x00-\x09\x0b-\x1f\x7f-\x9f]/g
const LINE_BREAKS_TYPED_WITHOUT_SENDING = ['\n', '\x1b\r']
const BACKSPACE = '\x7f'
const characters = new Intl.Segmenter()

interface Piece {
  is: 'character' | 'paste' | 'key'
  text: string
  times: number
}

export function readableKeys(writes: string[]): string {
  const pieces: Piece[] = []
  const add = (is: Piece['is'], text: string): void => void pieces.push({ is, text, times: 1 })
  for (const [key, pasted] of writes.flatMap((write) => [
    ...write.matchAll(ONE_KEY_OR_SOME_WORDS)
  ])) {
    const last = pieces.at(-1)
    if (pasted !== undefined)
      add('paste', pasted.replace(/\r\n?/g, '\n').replace(CONTROLS_BUT_A_LINE_BREAK, ' '))
    else if (LINE_BREAKS_TYPED_WITHOUT_SENDING.includes(key)) add('character', '\n')
    else if (key === BACKSPACE && last?.is === 'character') pieces.pop()
    else if (!/^[\x00-\x1f\x7f-\x9f]/.test(key))
      for (const { segment } of characters.segment(key)) add('character', segment)
    else {
      const text = nameOfKey(key)
      if (last?.is === 'key' && last.text === text) last.times++
      else add('key', text)
    }
  }
  return pieces
    .map(({ is, text, times }) => {
      if (is !== 'key') return text
      return `[${text}${times > 1 ? ` ×${times}` : ''}]${text === 'enter' ? '\n' : ''}`
    })
    .join('')
    .trimEnd()
}

function cutToFitAScreen(text: string): string {
  const shown = text.slice(0, MOST_CHARACTERS_LISTED).split('\n').slice(0, MOST_LINES_LISTED)
  const kept = shown.join('\n')
  return kept.length === text.length
    ? kept
    : `${kept}\n… and ${text.length - kept.length} more characters`
}

const MAY_NOT_HAVE_ARRIVED = '[Koloft] What you typed last may not have reached the machine.'

function listOf(typed: string): string {
  const said = [
    '',
    MAY_NOT_HAVE_ARRIVED,
    '[Koloft] Nothing is sent again by itself. You typed:',
    '',
    ...cutToFitAScreen(typed).split('\n'),
    '',
    '[Koloft] Once the session is back, type again what is missing there.'
  ]
  return said.join('\r\n') + '\r\n'
}

const NOT_LISTED = `\r\n${MAY_NOT_HAVE_ARRIVED}\r\n[Koloft] It is not listed here, in case it was a password.\r\n`

interface Silence {
  keys: string[]
  screenAsksForNoSecret?: boolean
}

export class TypedIntoADyingLine {
  private attached = false
  private tail = ''
  private unfinished = ''
  private now: Silence = { keys: [] }
  private notAnsweredForSure: Silence[] = []
  private list: string | undefined
  private listedAt = 0
  private notBackSinceItWasCut = false
  private heldBack: string[] | undefined
  private holding: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly screen: () => Promise<string[] | undefined>,
    private readonly show: (output: string) => void
  ) {}

  get endedOutOfSight(): boolean {
    return this.notBackSinceItWasCut || this.notAnsweredForSure.length > 0
  }

  get listed(): boolean {
    return this.list !== undefined
  }

  typed(data: string): void {
    if (!pressesAKey(data)) return
    this.showWhatIsHeldBack()
    const silence = this.now
    if (!this.attached || silence.screenAsksForNoSecret === false) return
    if (!this.notAnsweredForSure.includes(silence)) {
      this.notAnsweredForSure.push(silence)
      setTimeout(() => void this.lookFor(silence), NO_ANSWER_FOR_THIS_LONG_IS_WORTH_A_LOOK_MS)
    }
    silence.keys.push(withoutMouseAndFocusReports(data))
  }

  said(arrived: string): void {
    const whole = this.unfinished + arrived
    this.unfinished = (this.listed && START_OF_A_TURN.exec(whole)?.[0]) || ''
    const output = whole.slice(0, whole.length - this.unfinished.length)
    const seen = this.tail + output
    const before = this.tail.length
    this.tail = seen.slice(-LONGEST_TURN_LESS_ONE)
    if (this.attached) this.somethingAnswered()
    let from = before
    for (const { 0: turn, index } of seen.matchAll(TURNS_OF_THE_LINE)) {
      const end = index + turn.length
      if (end <= before) continue
      if (turn !== TMUX_GIVES_THE_SCREEN_BACK)
        this.notBackSinceItWasCut = turn !== TMUX_TAKES_THE_SCREEN
      if (turn === TMUX_TAKES_THE_SCREEN) {
        const attaches = Math.max(from, index)
        this.pass(seen.slice(from, attaches))
        from = attaches
        if (this.listed) this.leaveTheListUpForAMoment()
        this.list = undefined
        this.attached = true
      } else if (turn === TMUX_GIVES_THE_SCREEN_BACK) this.attached = false
      else if (!this.attached) {
        this.makeTheList()
        this.pass(seen.slice(from, end) + (this.list ?? ''))
        from = end
      }
    }
    this.pass(seen.slice(from))
  }

  showWhatIsHeldBack(): void {
    clearTimeout(this.holding)
    const held = this.heldBack?.join('')
    this.heldBack = undefined
    if (held) this.show(held)
  }

  ended(): void {
    this.showWhatIsHeldBack()
    this.attached = false
    this.forget()
  }

  private pass(output: string): void {
    if (!output) return
    if (!this.heldBack) return this.show(output)
    this.heldBack.push(output)
    const switches = output.match(PASTE_SWITCHES)
    if (switches) this.show(switches.join(''))
  }

  private somethingAnswered(): void {
    const answered = this.now
    if (!this.notAnsweredForSure.includes(answered)) return
    this.now = { keys: [] }
    setTimeout(() => {
      if (!this.attached) return
      this.notAnsweredForSure = this.notAnsweredForSure.filter((silence) => silence !== answered)
    }, SSHS_LAST_WORDS_COME_THIS_CLOSE_TO_ITS_END_MS)
  }

  private async lookFor(silence: Silence): Promise<void> {
    const stillSilent = (): boolean => this.attached && silence === this.now
    if (!stillSilent()) return
    const screen = await this.screen()
    silence.screenAsksForNoSecret =
      stillSilent() && !!screen?.join('').trim() && !mayAskForASecret(screen)
    if (!silence.screenAsksForNoSecret) silence.keys = []
  }

  private leaveTheListUpForAMoment(): void {
    const ms = Math.min(
      TMUX_STILL_TAKES_THE_TERMINALS_ANSWERS_MS,
      this.listedAt + LIST_IS_READ_WITHIN_MS - Date.now()
    )
    if (ms <= 0) return this.show(ERASE_THE_LIST)
    this.heldBack = [ERASE_THE_LIST]
    this.holding = setTimeout(() => this.showWhatIsHeldBack(), ms)
  }

  private makeTheList(): void {
    const silences = this.notAnsweredForSure
    if (!silences.length) return
    const mayBeListed = silences.every((silence) => silence.screenAsksForNoSecret)
    const typed = readableKeys(silences.flatMap((silence) => silence.keys))
    this.forget()
    if (mayBeListed && !typed) return
    this.list = mayBeListed ? listOf(typed) : NOT_LISTED
    this.listedAt = Date.now()
  }

  private forget(): void {
    this.now = { keys: [] }
    this.notAnsweredForSure = []
  }
}
