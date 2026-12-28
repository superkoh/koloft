import type { BackgroundItem } from './types'

export function idleTeammateCount(item: Pick<BackgroundItem, 'label'>): number {
  return parseInt(item.label, 10) || 1
}

export function parkedItemName(item: Pick<BackgroundItem, 'kind' | 'label'>): string {
  if (item.kind === 'waiter') return `waiting · ${item.label}`
  if (item.kind !== 'teammate') return `${item.kind} · ${item.label}`
  const k = idleTeammateCount(item)
  return `${k} teammate${k === 1 ? '' : 's'} idle`
}

export function waitedOnItemName(item: Pick<BackgroundItem, 'kind' | 'label'>): string {
  return item.kind === 'waiter' ? `command · ${item.label}` : parkedItemName(item)
}

export const COMMAND_ALREADY_ENDED = 'That command had already ended.'
export const NOT_IN_THE_BACKGROUND = 'This session no longer runs in the background.'
