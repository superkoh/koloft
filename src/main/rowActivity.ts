import { basename } from '@shared/preview'
import { oneLine } from '@core/whatItDid'
import type { PendingAsk } from '@core/agent/ask'

export function askLine({ what }: PendingAsk): string {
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
  if (what.kind !== 'questions' || !what.questions.length) return undefined
  return what.questions
    .map((q) =>
      [
        q.question,
        ...q.options.map((o) => `- ${o.label}${o.description ? `: ${o.description}` : ''}`)
      ].join('\n')
    )
    .join('\n\n')
}
