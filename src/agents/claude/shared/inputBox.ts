import { draftBetweenTheLastTwoRules } from '@core/inputBox'

const INPUT_ROW_MARK = '❯'

// CC§12
export function inputBoxDraft(lines: string[]): string | undefined {
  return draftBetweenTheLastTwoRules(lines, INPUT_ROW_MARK)
}

export interface PromptBox {
  holdsText: boolean
  aDraftIsPutAside: boolean
  aMenuMayCoverThatNote: boolean
  itsDraftCanBePutAside: boolean
}

const A_RULE_OF_THE_BOX = /^─.*─{8,}$/
const ITS_TOP_IS_SCROLLED_AWAY = /^─+ ↑ \d+ more /
const FIRST_ROW_OF_THE_BOX = /^[❯!]/
const BLANK_OR_A_FURTHER_ROW_OF_THE_BOX = /^(?: {2}|$)/
const AN_OPTION_OF_A_DIALOG = /^\s*(?:❯|\d+\.\s)/
const HINT_IN_AN_EMPTY_BOX = /^Press up to edit queued messages$/
const OPENS_A_MENU = /^\/\S*$|(?:^|\s)@\S*$/
const ROWS_ITS_NOTES_TAKE_ABOVE_THE_BOX = 7
const A_DIALOG_WAITS_FOR_THE_DRAFT = /.*(send or clear .*)/i
const A_DRAFT_IS_PUT_ASIDE = /draft stashed/i
const PUT_ASIDE_BY_ANOTHER_KEY = /(?<!ctrl\+s) to stash/i

const asOneLine = (rows: string[]): string => rows.join(' ').replace(/\s+/g, ' ')

const OFF_THE_SCREEN = -1

// CC§14
function rowsOfTheBox(lines: string[]): { top: number; bottom: number } | undefined {
  const rules = lines.flatMap((line, i) => (A_RULE_OF_THE_BOX.test(line.trimEnd()) ? [i] : []))
  const bottom = rules.at(-1)
  if (bottom === undefined) return undefined
  const top = rules.at(-2) ?? OFF_THE_SCREEN
  const startsRight =
    FIRST_ROW_OF_THE_BOX.test(lines[top + 1]) || ITS_TOP_IS_SCROLLED_AWAY.test(lines[top] ?? '')
  if (top !== OFF_THE_SCREEN) return startsRight ? { top, bottom } : undefined
  const fillsTheScreen = lines
    .slice(startsRight ? 1 : 0, bottom)
    .every((line) => BLANK_OR_A_FURTHER_ROW_OF_THE_BOX.test(line))
  const closesADialog = lines.slice(bottom + 1).some((line) => AN_OPTION_OF_A_DIALOG.test(line))
  return fillsTheScreen && !closesADialog ? { top, bottom } : undefined
}

// CC§14
function notesAboveTheBox(lines: string[], top: number): string {
  const rows = lines.slice(Math.max(0, top - ROWS_ITS_NOTES_TAKE_ABOVE_THE_BOX), Math.max(0, top))
  const fromTheWaitingLineOn = A_DIALOG_WAITS_FOR_THE_DRAFT.exec(asOneLine(rows))?.[1]
  return fromTheWaitingLineOn ?? asOneLine(rows.slice(-1))
}

// CC§14
export function promptBox(lines: string[]): PromptBox | undefined {
  const box = rowsOfTheBox(lines)
  if (!box) return undefined
  const words = asOneLine(lines.slice(box.top + 1, box.bottom))
    .slice(1)
    .trim()
  const above = notesAboveTheBox(lines, box.top)
  const below = asOneLine(lines.slice(box.bottom + 1))
  const aDraftIsPutAside = A_DRAFT_IS_PUT_ASIDE.test(above) || A_DRAFT_IS_PUT_ASIDE.test(below)
  const noRoomForTheWaitingLine = box.top <= 0
  return {
    holdsText: words !== '' && !HINT_IN_AN_EMPTY_BOX.test(words),
    aDraftIsPutAside,
    aMenuMayCoverThatNote: OPENS_A_MENU.test(words),
    itsDraftCanBePutAside:
      (noRoomForTheWaitingLine || A_DIALOG_WAITS_FOR_THE_DRAFT.test(above)) &&
      !aDraftIsPutAside &&
      !PUT_ASIDE_BY_ANOTHER_KEY.test(above)
  }
}
