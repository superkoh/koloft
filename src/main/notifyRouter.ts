import { identityOf } from '@shared/sessionBackend'
import {
  PLACEHOLDER_TITLES,
  sessionsAskingTheOwner,
  type AttentionEvent,
  type AttentionKind,
  type BackendId,
  type Settings
} from '@shared/types'

const SESSION_OF_NO_KNOWN_AGENT = 'A session'

export interface RouteDecision {
  os: boolean
  sound: boolean
}

export interface HighCardRouteDecision {
  os: boolean
  discord: boolean
}

const NONE: RouteDecision = { os: false, sound: false }

function categoryEnabled(kind: AttentionKind, s: Settings): boolean {
  switch (kind) {
    case 'turn-done':
      return s.notifyTurnDone
    case 'approval':
      return s.notifyApproval
    case 'turn-failed':
    case 'exited':
      return s.notifyExited
  }
}

export function dockBadgeText(pendingCount: number, dockBadgeEnabled: boolean): string {
  if (!dockBadgeEnabled || pendingCount <= 0) return ''
  return String(pendingCount)
}

export function dockBadgeTextFor(
  pending: AttentionEvent[],
  openHighInboxCards: number,
  dockBadgeEnabled: boolean
): string {
  return dockBadgeText(
    sessionsAskingTheOwner(pending).length + Math.max(0, openHighInboxCards),
    dockBadgeEnabled
  )
}

export function routeHighInboxCard(
  windowFocused: boolean,
  ownerAway: boolean,
  hasDiscordButler: boolean
): HighCardRouteDecision {
  return {
    os: !windowFocused,
    discord: ownerAway && hasDiscordButler
  }
}

export function notificationTitle(
  event: AttentionEvent,
  agentOfTab: (tabId: string) => BackendId | undefined
): string {
  if (event.title) return event.title
  const agent =
    (event.sessionId ? identityOf(event.sessionId)?.backendId : undefined) ??
    agentOfTab(event.tabId)
  return agent ? PLACEHOLDER_TITLES[agent] : SESSION_OF_NO_KNOWN_AGENT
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
