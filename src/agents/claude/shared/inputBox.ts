import { draftBetweenTheLastTwoRules } from '@core/inputBox'

const INPUT_ROW_MARK = '❯'

// CC§12
export function inputBoxDraft(lines: string[]): string | undefined {
  return draftBetweenTheLastTwoRules(lines, INPUT_ROW_MARK)
}

export interface PromptBox {
  holdsText: boolean
  aDraftIsPutAside: boolean
  itsDraftCanBePutAside: boolean
}

const A_RULE_OF_THE_BOX = /^─.*─{8,}$/
const FIRST_ROW_OF_THE_BOX = /^[❯!]/
const ROWS_ITS_NOTES_TAKE_ABOVE_THE_BOX = 7
const A_DIALOG_WAITS_FOR_THE_DRAFT = /send or clear/i
const A_DRAFT_IS_PUT_ASIDE = /draft stashed/i
const PUT_ASIDE_BY_ANOTHER_KEY = /(?<!ctrl\+s) to stash/i

const asOneLine = (rows: string[]): string => rows.join(' ').replace(/\s+/g, ' ')

// CC§14
export function promptBox(lines: string[]): PromptBox | undefined {
  const rules = lines.flatMap((line, i) => (A_RULE_OF_THE_BOX.test(line.trimEnd()) ? [i] : []))
  if (rules.length < 2) return undefined
  const [top, bottom] = rules.slice(-2)
  const rows = lines.slice(top + 1, bottom)
  if (!FIRST_ROW_OF_THE_BOX.test(rows[0] ?? '')) return undefined
  const above = asOneLine(lines.slice(Math.max(0, top - ROWS_ITS_NOTES_TAKE_ABOVE_THE_BOX), top))
  const below = asOneLine(lines.slice(bottom + 1))
  const aDraftIsPutAside = A_DRAFT_IS_PUT_ASIDE.test(above) || A_DRAFT_IS_PUT_ASIDE.test(below)
  return {
    holdsText: rows.join('').slice(1).trim() !== '',
    aDraftIsPutAside,
    itsDraftCanBePutAside:
      A_DIALOG_WAITS_FOR_THE_DRAFT.test(above) &&
      !aDraftIsPutAside &&
      !PUT_ASIDE_BY_ANOTHER_KEY.test(above)
  }
}
