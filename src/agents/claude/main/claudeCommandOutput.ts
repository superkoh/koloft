import { stripTerminalCodes } from '@core/terminalCodes'
import type { CommandOutput } from '@core/agent/commandOutput'
import type { TranscriptRecord } from '../../../main/transcriptRecord'

const PRINTED = /<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/

// CC§2
const A_HOOK_RAN = /^[A-Za-z]+ \[.*\] completed successfully$/

function printed(content: unknown): CommandOutput | null {
  if (typeof content !== 'string') return null
  const out = PRINTED.exec(content)?.[1]
  if (out === undefined) return null
  const text = stripTerminalCodes(out)
    .split('\n')
    .filter((line) => !A_HOOK_RAN.test(line.trim()))
    .join('\n')
    .trim()
  return text ? { kind: 'printed', text } : null
}

// CC§17
const A_COMMAND_RAN_LOCALLY = /^<local-command-std(out|err)>/

// CC§2 CC§17
export function aCommandRanLocallyOrIsUnknown(record: TranscriptRecord): boolean {
  if (record.isSidechain === true) return false
  if (record.type === 'system' && record.subtype === 'informational')
    return typeof record.content === 'string' && record.content.startsWith('Unknown command: ')
  const said = record.type === 'system' ? record.content : record.message?.content
  return typeof said === 'string' && A_COMMAND_RAN_LOCALLY.test(said)
}

// CC§2
export function claudeWroteIt(record: { origin?: unknown }): boolean {
  return record.origin === undefined
}

// CC§2
export function commandOutputOf(obj: unknown): CommandOutput | null {
  if (!obj || typeof obj !== 'object') return null
  const r = obj as {
    type?: unknown
    subtype?: unknown
    content?: unknown
    isMeta?: unknown
    isSidechain?: unknown
    origin?: unknown
    message?: { content?: unknown }
  }
  if (r.isSidechain === true) return null
  if (r.type === 'system' && r.subtype === 'local_command') return printed(r.content)
  if (r.type === 'system' && r.subtype === 'informational' && typeof r.content === 'string') {
    const text = r.content.trim()
    return text ? { kind: 'notice', text } : null
  }
  const content = r.message?.content
  if (r.type !== 'user' || typeof content !== 'string') return null
  if (r.isMeta !== true || content.startsWith('<') || !claudeWroteIt(r)) return printed(content)
  const text = content.trim()
  return text ? { kind: 'details', text } : null
}
