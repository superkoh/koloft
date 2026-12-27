import { basename } from '@shared/preview'
import { oneLine } from '@core/whatItDid'
import {
  PLAN_IS_IN_ITS_SESSION,
  questionText,
  type AskWhat,
  type PendingAsk
} from '@core/agent/ask'

const THE_OWNER_MAY_PICK_SEVERAL = '(the owner may pick several)'

export function askLine({ what, itsBoxComesAfter }: PendingAsk): string {
  const line = whatItAsks(what)
  return itsBoxComesAfter ? `Open with ${itsBoxComesAfter}: ${line}` : line
}

function whatItAsks(what: AskWhat): string {
  if (what.kind === 'questions') {
    const first = what.questions[0]
    return first ? `Asks: ${oneLine(first.question)}` : 'Asks you a question'
  }
  if (what.kind === 'plan') return 'Asks: Approve this plan?'
  if (what.file) return `Wants to ${what.file.reads ? 'read' : 'edit'}: ${basename(what.file.path)}`
  if (what.command) return `Wants to run: ${oneLine(what.command)}`
  if (what.tool) return `Wants to use: ${oneLine(what.tool.nameWithoutItsServer || 'a tool')}`
  return what.reason ? `Asks: ${oneLine(what.reason)}` : 'Asks for your approval'
}

export function questionInFull({ what }: PendingAsk): string | undefined {
  if (what.kind !== 'questions') return undefined
  return what.questions
    .map((q) => questionText(q) + (q.picksSeveral ? `\n${THE_OWNER_MAY_PICK_SEVERAL}` : ''))
    .join('\n\n')
}

export function planInFull({ what }: PendingAsk): string | undefined {
  if (what.kind !== 'plan') return undefined
  return what.plan?.trim() || PLAN_IS_IN_ITS_SESSION
}
