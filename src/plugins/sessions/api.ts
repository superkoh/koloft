import type { BackendId } from '@shared/types'
import { composePrompt } from '@core/prompt'
import { agentManifest } from '@core/agent/registry'
import { tiersOf } from '@shared/sessionPicks'
import {
  ENDING_A_TURN_SLOT,
  PICKED_FLAGS,
  PICK_FOR_THE_TASK,
  WAITING_QUESTION_TOOL,
  withProjectRules
} from './prompts/text'

export { PICKED_FLAGS, PICK_FOR_THE_TASK, WAITING_QUESTION_TOOL, withProjectRules }
export { FROM_KOLOFT } from './shared/messageOpenings'
export {
  SlashCommands,
  toCaller,
  type SlashReplyTo,
  type SlashTarget,
  type SlashResult
} from './main/slashCommands'
export { RepliesOwed, type ReplyListener } from './main/repliesOwed'
export { ANSWER_NOT_TAKEN, PLAN_IS_IN_ITS_SESSION } from './main/dialog'
export type { Question } from '@core/agent/ask'
export { NO_LONGER_OPEN, SHOWS_NO_DIALOG, type AnswerReader } from './main/sessionAsks'
export { NUDGED_AFTER_QUIET_MS, nudgeWords } from './main/stoppedNudge'
export { SHOW_PLAN_AGAIN } from './shared/nudgeWords'
export { ONLY_WAITING_CHECKED_EVERY_MS } from './main/onlyWaiting'
export { HandOver, type HandOverDeps, type HandingMarks, type Recipient } from './main/handOver'
export type { SendResult, StartResult, StartSpec } from './main/sendAndStart'
export {
  placedRows,
  resolveWorkspace,
  workspaceLabel,
  type PinnedWorkspace,
  type PlacedRow
} from './main/placedRows'
export { GITHUB_NOT_ASKED, type MergedHeads, type WorkLeft } from './main/sessionClose'
export {
  savedFromTheDialog,
  workspaceBlock,
  workspaceInstructionsPart
} from './main/workspaceInstructions'
export {
  everyWorkspaceBlock,
  ownerPartsOf,
  savedByTheOwner as everyWorkspaceSavedByTheOwner
} from './main/everyWorkspaceInstructions'
export type { InstructionsBlock } from './main/instructionsVerb'
export type {
  InstructionAsk,
  InstructionAskEnd,
  InstructionAskListener
} from './main/instructionAsks'
export {
  CHANGE_THEM,
  INSTRUCTIONS_CHANGED_MEANWHILE,
  KEEP_THEM,
  nothingChangesUntilYouAgree,
  changeSummary
} from './shared/instructionAsks'

export function koloftPrompt(backend: BackendId, rules?: string, quietTurnEnds = false): string {
  const context = {
    agent: backend,
    values: {
      'project-rules': withProjectRules(rules, ''),
      'question-tool': agentManifest(backend).questionToolName,
      'session-model-tiers': tiersOf(backend)
    }
  }
  const session = composePrompt('session', context)
  return quietTurnEnds ? session : session + composePrompt(ENDING_A_TURN_SLOT, context)
}
