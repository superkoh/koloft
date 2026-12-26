import type { BackgroundItem, PreviewItem, SessionUsage } from './types'
import type { Turn } from './turns'

// CC§8
export interface ReportedTask {
  id: string
  type: string
  since?: number
}

// CC§14
export interface AskPayload {
  tool_name?: string
  tool_input?: Record<string, unknown>
  agent_id?: string
  prompt_id?: string
}

export type SessionEvent =
  | { type: 'asked'; ask: AskPayload }
  | { type: 'prompt'; beganBeforeThisRun?: boolean; cutShortBeforeItWasRead?: true }
  | { type: 'compacting'; trigger?: 'auto' | 'manual' }
  | { type: 'compacted' }
  | { type: 'stop'; reported?: ReportedTask[]; failed?: string }
  | { type: 'notify'; need: 'approval' | 'input' }
  | { type: 'background-changed'; items: BackgroundItem[] }
  | { type: 'background-printed'; ids: string[] }
  | { type: 'usage'; usage: SessionUsage }
  | { type: 'title'; title: string }
  | { type: 'degraded'; message: string }
  | { type: 'open'; target: string }
  | { type: 'bound'; key: string; idleCompaction?: boolean; startedOver?: boolean }
  | { type: 'exited'; clean: boolean; title?: string; sessionId?: string }
  | { type: 'turn-ended'; turn: Turn; lastReply?: string; endedAfterTheNextBegan?: boolean }
  | { type: 'did'; what: string | undefined }
  | { type: 'prompt-before-bind'; shown: boolean }
  | {
      type: 'unseen-turn'
      key: string
      title?: string
      turn: 'working' | 'approval' | 'ended' | 'gone'
      asked?: string
      failed?: string
    }
  | { type: 'model-busy'; busy: boolean; tell: boolean }
  | {
      type: 'files-changed'
      files: PreviewItem[]
      lastTouched?: string
      lastWritten?: string
      liveWrites: number
    }
