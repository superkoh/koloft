import {
  PLACEHOLDER_SESSION_TITLE,
  type AttentionEvent,
  type AttentionKind,
  type Settings
} from '@shared/types'

export interface RouteDecision {
  os: boolean
  sound: boolean
}

const NONE: RouteDecision = { os: false, sound: false }

function categoryEnabled(kind: AttentionKind, s: Settings): boolean {
  switch (kind) {
    case 'turn-done':
      return s.notifyTurnDone
    case 'approval':
      return s.notifyApproval
    case 'exited':
      return s.notifyExited
  }
}

export function dockBadgeText(pendingCount: number, dockBadgeEnabled: boolean): string {
  if (!dockBadgeEnabled || pendingCount <= 0) return ''
  return String(pendingCount)
}

export function notificationTitle(event: AttentionEvent): string {
  return event.title || PLACEHOLDER_SESSION_TITLE
}

export function route(
  event: AttentionEvent,
  windowFocused: boolean,
  settings: Settings,
  activeTabId: string | null = null
): RouteDecision {
  if (!categoryEnabled(event.kind, settings)) return NONE
  if (windowFocused && event.tabId === activeTabId) return NONE
  const sound = event.kind === 'approval' && settings.notifyApprovalSound
  return { os: !windowFocused, sound }
}
