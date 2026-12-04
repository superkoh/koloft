import { draftBetweenTheLastTwoRules } from '@core/inputBox'

const INPUT_ROW_MARK = '❯'

// CC§12
export function inputBoxDraft(lines: string[]): string | undefined {
  return draftBetweenTheLastTwoRules(lines, INPUT_ROW_MARK)
}

const UNKNOWN_COMMAND = 'Unknown command: '

// CC§12
export function linesSayingItDoesNotKnowTheCommand(lines: string[], typed: string): number {
  const name = typed.trim().split(/\s+/)[0]
  return lines.filter((line) => line.split(UNKNOWN_COMMAND)[1]?.split(/[\s.]/)[0] === name).length
}
