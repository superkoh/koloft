import { draftBetweenTheLastTwoRules } from '@core/inputBox'

const AGY_INPUT_ROW_MARK = '>'

// AGY§23
export function agyInputBoxDraft(lines: string[]): string | undefined {
  return draftBetweenTheLastTwoRules(lines, AGY_INPUT_ROW_MARK)
}

const AGY_UNKNOWN_COMMAND = 'Unknown command: '

// AGY§23
export function agySaysItDoesNotKnowTheCommand(lines: string[], typed: string): boolean {
  const name = typed.trim().split(/\s+/)[0]
  return lines.some((line) => line.split(AGY_UNKNOWN_COMMAND)[1]?.trim() === name)
}
