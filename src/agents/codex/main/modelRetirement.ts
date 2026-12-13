const ESCAPE_SEQUENCE = /\x1b(\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(\x07|\x1b\\)|[@-_])/g
const WHITESPACE = /\s/g
// CODEX§14
const TRY_THE_NEW_MODEL_ROW = '1.Trynewmodel'
// CODEX§14
const KEEP_THE_OLD_MODEL_ROW = '2.Useexistingmodel'
// CODEX§14
export const PICK_THE_NEW_MODEL = '1'
const RAW_OUTPUT_THAT_HOLDS_BOTH_ROWS = 1024

const shownText = (raw: string): string => raw.replace(ESCAPE_SEQUENCE, '').replace(WHITESPACE, '')

// CODEX§14
export class ModelRetirementWatch {
  private tails = new Map<string, string>()

  asksToSwitchModel(tabId: string, data: string): boolean {
    const raw = (this.tails.get(tabId) ?? '') + data
    const shown = shownText(raw)
    const tryRow = shown.indexOf(TRY_THE_NEW_MODEL_ROW)
    if (tryRow >= 0 && shown.indexOf(KEEP_THE_OLD_MODEL_ROW, tryRow) >= 0) {
      this.tails.delete(tabId)
      return true
    }
    this.tails.set(tabId, raw.slice(-RAW_OUTPUT_THAT_HOLDS_BOTH_ROWS))
    return false
  }

  forget(tabId: string): void {
    this.tails.delete(tabId)
  }
}
