// CC§14
const THE_BOX_GOES_ONCE_EMPTY_FOR_MS = 700
const THE_BOX_GOES_FOR_A_FULLSCREEN_PLAN_MS = 1500
const KEYS_DO_NOTHING_AFTER_A_DIALOG_DRAWS_MS = 150
const NARROWER_THAN_THE_WAITING_LINE = 57

const ESC = '\x1b'
const CTRL_S = '\x13'
const CTRL_U = '\x15'
const BACKSPACE = '\x7f'
const ESCAPE_SEQUENCE = /^\x1b(?:\[[0-?]*[ -/]*[@-~]|O.|\][^\x07\x1b]*(?:\x07|\x1b\\))/
const FIRST_OPTION = /^1\. /
const ROWS_FULLSCREEN_KEEPS_AROUND_THE_BOX = 6

const wrapWords = (text, width) =>
  text.match(new RegExp(`\\S(?:.{0,${width - 2}}\\S)?(?=\\s|$)`, 'g'))
const pieces = (text, width) => text.match(new RegExp(`.{1,${width}}`, 'gu')) ?? ['']

module.exports = function claudeMessageBox({
  dialogsWaitForADraft = true,
  fullscreen = false,
  columns = 60,
  windowRows = Infinity,
  conversation = [],
  aMessageIsQueued = false,
  changed = () => {},
  sent = () => {}
} = {}) {
  let draft = ''
  let putAside
  let dialog
  let dialogWaits = false
  let slashMenuClosed = false
  let boxGoes
  let drawnAt = 0

  const rule = '─'.repeat(columns)
  const hidesThePlan = () => fullscreen && !!dialog?.isAPlan
  const slashMenuOpen = () => /^\/\S*$/.test(draft) && !slashMenuClosed

  const dialogTakesKeys = () => {
    dialogWaits = false
    drawnAt = Date.now()
    changed()
  }
  const write = (text) => {
    draft = text
    slashMenuClosed = false
    clearTimeout(boxGoes)
    if (dialogWaits && !text)
      boxGoes = setTimeout(
        dialogTakesKeys,
        hidesThePlan() ? THE_BOX_GOES_FOR_A_FULLSCREEN_PLAN_MS : THE_BOX_GOES_ONCE_EMPTY_FOR_MS
      )
    changed()
  }
  const bringBack = () => {
    const text = putAside ?? ''
    putAside = undefined
    write(text)
  }
  const pressInTheBox = (key) => {
    if (key === CTRL_S) {
      if (!draft) {
        if (putAside !== undefined) bringBack()
        return
      }
      putAside = draft
      write('')
    } else if (key === ESC) {
      if (slashMenuOpen()) slashMenuClosed = true
      else if (dialogWaits) dialog.takeKeys(ESC)
    } else if (key === '\r') {
      const line = draft
      if (!line) return
      bringBack()
      sent(line)
    } else if (key === CTRL_U) write('')
    else if (key === BACKSPACE) write(Array.from(draft).slice(0, -1).join(''))
    else if (key >= ' ' || key === '\n') write(draft + key)
  }

  const waitingLine = () => {
    if (!draft) return ['You can answer in a moment']
    if (hidesThePlan())
      return wrapWords(
        "Claude has a question for you. It shows once you send or clear what you're typing.",
        columns - 2
      )
    const line = 'Send or clear your message to answer'
    if (putAside !== undefined) return [line]
    if (columns >= NARROWER_THAN_THE_WAITING_LINE) return [`${line} · ctrl+s to stash`]
    return fullscreen
      ? [`${`${line} · ctrl+s to stash`.slice(0, columns - 3)}…`]
      : [`${line} ·`, 'ctrl+s to stash']
  }
  const dialogRows = () => [
    rule,
    ...dialog.rows.map((row) =>
      row === '─' ? rule : `${FIRST_OPTION.test(row) && !dialogWaits ? '❯' : ' '} ${row}`
    )
  ]
  const boxRows = () => {
    const words = draft || (aMessageIsQueued ? 'Press up to edit queued messages' : '')
    const [first, ...more] = words.split('\n').flatMap((line) => pieces(line, columns - 2))
    const inShell = first.startsWith('!')
    const rows = [
      `${inShell ? '!' : '❯'} ${inShell ? first.slice(1).trimStart() : first}`,
      ...more.map((row) => `  ${row}`)
    ]
    const hidden = fullscreen
      ? Math.max(0, rows.length + ROWS_FULLSCREEN_KEEPS_AROUND_THE_BOX - windowRows)
      : 0
    const top = hidden ? `─── ↑ ${hidden} more `.padEnd(columns, '─') : rule
    return [top, ...rows.slice(hidden), rule]
  }
  const rowsUnderTheConversation = () => {
    if (dialog && !dialogWaits) return dialogRows()
    const note = putAside === undefined ? [] : ['  draft stashed']
    const aboveTheBox = [
      ...(dialogWaits ? waitingLine().map((row) => `  ${row}`) : []),
      ...(fullscreen ? note : [])
    ]
    return [
      ...(dialogWaits && !hidesThePlan() ? dialogRows() : []),
      ...(fullscreen && slashMenuOpen() ? [`  ${draft}  a command`] : aboveTheBox),
      ...boxRows(),
      '  ? for shortcuts',
      ...(fullscreen ? [] : note)
    ]
  }

  return {
    press(chunk) {
      let rest = chunk
      while (rest) {
        if (dialog && !dialogWaits) {
          if (Date.now() - drawnAt >= KEYS_DO_NOTHING_AFTER_A_DIALOG_DRAWS_MS) dialog.takeKeys(rest)
          return
        }
        const sequence = ESCAPE_SEQUENCE.exec(rest)?.[0]
        const key = sequence ?? String.fromCodePoint(rest.codePointAt(0))
        rest = rest.slice(key.length)
        if (!sequence) pressInTheBox(key)
      }
    },
    openDialog(next) {
      dialog = next
      dialogWaits = dialogsWaitForADraft && !!draft
      changed()
    },
    closeDialog() {
      clearTimeout(boxGoes)
      dialog = undefined
      dialogWaits = false
      changed()
    },
    rows() {
      const drawn = [...conversation.map((row) => `  ${row}`), ...rowsUnderTheConversation()]
      return drawn.slice(-Math.min(windowRows, drawn.length))
    },
    draft: () => draft,
    putAside: () => putAside
  }
}
