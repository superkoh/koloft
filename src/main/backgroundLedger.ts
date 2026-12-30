import type { ReportedTask } from '@shared/sessionEvent'
import type { ToolUseResult } from './transcriptRecord'

const TOOL_LABEL_CAP = 64
const NAMES_OF_ENDED_HELPERS_KEPT = 500
const TOOL_LABEL_CHARS = 120

// CC§8
const BG_SPAWN_STATUSES = new Set(['async_launched', 'teammate_spawned', 'remote_launched'])

// CC§8
const TERMINAL_TASK_STATUSES = new Set([
  'completed',
  'failed',
  'killed',
  'stopped',
  'cancelled',
  'canceled'
])

// CC§8
export function isBackgroundSpawnAck(tur: ToolUseResult | undefined): tur is ToolUseResult {
  if (!tur || typeof tur !== 'object') return false
  if (typeof tur.status === 'string' && BG_SPAWN_STATUSES.has(tur.status)) return true
  if (tur.status === 'forked' && tur.background === true) return true
  if (typeof tur.backgroundTaskId === 'string' && tur.backgroundTaskId) return true
  return typeof tur.taskId === 'string' && tur.taskId !== '' && typeof tur.timeoutMs === 'number'
}

export class BackgroundLedger {
  private taskLabels = new Map<string, string>()
  private helpers = new Set<string>()
  private endedHelpers = new Set<string>()
  private monitors = new Set<string>()
  private toolLabels = new Map<string, string>()
  private lastSaidToHaveEndedAt = new Map<string, number>()

  labelOf(taskId: string): string | undefined {
    return this.taskLabels.get(taskId)
  }

  isMonitor(taskId: string): boolean {
    return this.monitors.has(taskId)
  }

  hasEnded(taskId: string, sinceMs = 0): boolean {
    const endedAt = this.lastSaidToHaveEndedAt.get(taskId)
    return endedAt !== undefined && endedAt >= sinceMs
  }

  noteToolLabel(toolUseId: string, label: string): void {
    if (this.toolLabels.size >= TOOL_LABEL_CAP)
      this.toolLabels.delete(this.toolLabels.keys().next().value as string)
    this.toolLabels.set(toolUseId, label.replace(/\s+/g, ' ').trim().slice(0, TOOL_LABEL_CHARS))
  }

  noteSpawnAck(tur: ToolUseResult, toolUseIds: string[]): ReportedTask | null {
    let task: ReportedTask | null = null
    if (typeof tur.backgroundTaskId === 'string') task = { id: tur.backgroundTaskId, type: 'shell' }
    else if (typeof tur.taskId === 'string' && typeof tur.timeoutMs === 'number') {
      task = { id: tur.taskId, type: 'shell' }
      this.monitors.add(tur.taskId)
    } else if (tur.status === 'teammate_spawned') {
      // CC§8
      if (toolUseIds[0]) task = { id: toolUseIds[0], type: 'teammate' }
    } else if (typeof tur.agentId === 'string') {
      task = {
        id: tur.agentId,
        type: tur.status === 'remote_launched' ? 'cloud-session' : 'subagent'
      }
    }
    if (task) {
      const cmd = toolUseIds.map((id) => this.toolLabels.get(id)).find((c) => c)
      if (cmd) this.taskLabels.set(task.id, cmd)
      if (task.type === 'subagent') this.helpers.add(task.id)
    }
    for (const id of toolUseIds) this.toolLabels.delete(id)
    return task
  }

  // CC§8
  noteNotification(text: string): ReadonlySet<string> {
    const blocks = [...text.matchAll(/<task-notification>[\s\S]*?<\/task-notification>/g)]
    const notices = blocks.length ? blocks.map(([notice]) => notice) : [text]
    const gone = new Set<string>()
    for (const notice of notices) {
      const ids = [...notice.matchAll(/<task-id>([^<]+)<\/task-id>/g)].map((m) => m[1])
      const st = notice
        .match(/<status>([^<]*)<\/status>/)?.[1]
        ?.trim()
        .toLowerCase()
      if (st && TERMINAL_TASK_STATUSES.has(st)) {
        for (const id of ids) gone.add(id)
        continue
      }
      const monitorEvent = notice.match(/<summary>Monitor event: "?([^<]*?)"?<\/summary>/)
      if (!monitorEvent) continue
      for (const id of ids) {
        this.monitors.add(id)
        if (!this.taskLabels.has(id)) this.taskLabels.set(id, monitorEvent[1])
      }
    }
    return gone
  }

  noteEnded(taskIds: Iterable<string>, at = Date.now()): void {
    for (const id of taskIds) {
      this.monitors.delete(id)
      if (this.helpers.has(id)) this.keepTheNameOfAnEndedHelper(id)
      else this.taskLabels.delete(id)
      this.lastSaidToHaveEndedAt.set(id, Math.max(at, this.lastSaidToHaveEndedAt.get(id) ?? 0))
    }
  }

  // CC§8
  noteStillAtWork(taskIds: string[]): void {
    for (const id of taskIds) this.endedHelpers.delete(id)
  }

  private keepTheNameOfAnEndedHelper(id: string): void {
    this.endedHelpers.delete(id)
    this.endedHelpers.add(id)
    if (this.endedHelpers.size <= NAMES_OF_ENDED_HELPERS_KEPT) return
    const [longestEnded] = this.endedHelpers
    this.endedHelpers.delete(longestEnded)
    this.helpers.delete(longestEnded)
    this.taskLabels.delete(longestEnded)
  }
}
