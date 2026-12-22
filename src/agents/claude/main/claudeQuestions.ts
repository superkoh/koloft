import type { TranscriptRecord } from '../../../main/transcriptRecord'
import { nonEmptyString, record } from '@core/unknownValue'
import { pickWithNote, type AskedQuestion, type TurnLog } from '@shared/turns'
import { questionsOf } from './claudeAsks'

const ASKS_THE_OWNER = 'AskUserQuestion'

// CC§14
function wordsItsHookHandedOver(obj: TranscriptRecord, content: unknown): string | undefined {
  const { reasonCode } = record(record(obj).permissionDecision)
  return reasonCode === 'hook:PermissionRequest' &&
    String(obj.toolUseResult) === `Error: ${content}`
    ? nonEmptyString(content)
    : undefined
}

// CC§14
function pickedOrTyped(obj: TranscriptRecord, { question }: AskedQuestion): string | undefined {
  const { answers, annotations } = record(obj.toolUseResult)
  const picked = nonEmptyString(record(answers)[question])
  return picked && pickWithNote(picked, nonEmptyString(record(record(annotations)[question]).notes))
}

export const asksTheOwner = ({ isSidechain, message }: TranscriptRecord): boolean =>
  isSidechain !== true &&
  Array.isArray(message?.content) &&
  message.content.some((b) => b?.type === 'tool_use' && b.name === ASKS_THE_OWNER)

// CC§14
export function noteQuestions(log: TurnLog, obj: TranscriptRecord, at: number): void {
  const content = obj.message?.content
  if (obj.isSidechain === true || !Array.isArray(content)) return
  for (const b of content) {
    if (b?.type === 'tool_use' && b.name === ASKS_THE_OWNER) {
      const questions = questionsOf({ tool_name: b.name, tool_input: b.input })
      log.asked(b.id, { who: 'question', questions, at })
    } else if (b?.type === 'tool_result') {
      const handedOver = b.is_error ? wordsItsHookHandedOver(obj, b.content) : undefined
      log.answered(b.tool_use_id, (q, i, all) =>
        i === all.length - 1 && handedOver ? handedOver : pickedOrTyped(obj, q)
      )
    }
  }
}
