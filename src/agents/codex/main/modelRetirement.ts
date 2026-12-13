import { stripTerminalCodes } from '../../../core/terminalCodes'

const WHITESPACE = /\s/g
// CODEX§14
const THE_MODEL_RETIRES_LINE = 'retireson'
// CODEX§14
const TRY_THE_NEW_MODEL_ROW = '1.Trynewmodel'
// CODEX§14
const KEEP_THE_OLD_MODEL_ROW = '2.Useexistingmodel'
// CODEX§14
export const PICK_THE_NEW_MODEL = '1'
const RAW_OUTPUT_THAT_HOLDS_THE_WHOLE_QUESTION = 8192

// CODEX§14
export function readForModelRetirement(
  tail: string,
  data: string
): { asked: boolean; tail: string } {
  const raw = tail + data
  const shown = stripTerminalCodes(raw).replace(WHITESPACE, '')
  const retires = shown.indexOf(THE_MODEL_RETIRES_LINE)
  const tryRow = retires < 0 ? -1 : shown.indexOf(TRY_THE_NEW_MODEL_ROW, retires)
  const asked = tryRow >= 0 && shown.indexOf(KEEP_THE_OLD_MODEL_ROW, tryRow) >= 0
  return { asked, tail: asked ? '' : raw.slice(-RAW_OUTPUT_THAT_HOLDS_THE_WHOLE_QUESTION) }
}
