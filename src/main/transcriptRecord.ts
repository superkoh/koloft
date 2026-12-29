export interface Usage {
  input_tokens?: number
  output_tokens?: number
  cache_creation_input_tokens?: number
  cache_creation?: { ephemeral_1h_input_tokens?: number }
  cache_read_input_tokens?: number
}

export interface TextBlock {
  type: 'text'
  text: string
}

export interface ToolUseBlock {
  type: 'tool_use'
  id: string
  name: string
  input?: Record<string, unknown>
}

export interface ToolResultBlock {
  type: 'tool_result'
  tool_use_id: string
  is_error?: boolean
  content?: unknown
}

export interface ImageBlock {
  type: 'image'
}

// CC§36
export interface ThinkingBlock {
  type: 'thinking'
  thinking: string
}

export type ContentBlock = TextBlock | ToolUseBlock | ToolResultBlock | ImageBlock | ThinkingBlock

export interface Origin {
  kind?: string
}

// CC§8
export interface ToolUseResult {
  status?: string
  background?: boolean
  backgroundTaskId?: string
  taskId?: string
  timeoutMs?: number
  agentId?: string
  task_id?: string
}

// CC§1 CC§2 CC§3 CC§8 CC§9 CC§13 CC§34
export interface TranscriptRecord {
  type?: string
  subtype?: string
  cwd?: string
  timestamp?: string
  requestId?: string
  isSidechain?: boolean
  isMeta?: boolean
  isApiErrorMessage?: boolean
  isCompactSummary?: boolean
  nestedSession?: boolean
  // CC§36
  thinkingDisplay?: string
  origin?: Origin
  turnOrigin?: string
  promptSource?: string
  queueTranscriptOnly?: boolean
  promptId?: string
  message?: {
    id?: string
    model?: string
    stop_reason?: string | null
    content?: string | ContentBlock[]
    usage?: Usage
  }
  toolUseResult?: ToolUseResult
  toolCallEnded?: string
  attachment?: {
    type?: string
    commandMode?: string
    prompt?: string
    origin?: Origin
    model?: string
    identity?: { modelId?: string }
  }
  content?: string
  operation?: string
  reason?: string
  summary?: string
  aiTitle?: string
  customTitle?: string
  relocatedCwd?: string
  permissionMode?: string
  worktreeSession?: Record<string, unknown> | null
}

export function parseRecord(line: string): TranscriptRecord | null {
  if (!line) return null
  try {
    const parsed: unknown = JSON.parse(line)
    return parsed && typeof parsed === 'object' ? (parsed as TranscriptRecord) : null
  } catch {
    return null
  }
}
