export const TAB_IDS_KEPT_PER_TAB = 8

const tabsThatAttached = new Set<string>()

export function markAttached(tabId: string, attached: boolean): void {
  if (attached) tabsThatAttached.add(tabId)
  else tabsThatAttached.delete(tabId)
}

export function attachedToAnAgentThatKeptRunning(tabId: string): boolean {
  return tabsThatAttached.has(tabId)
}

export function agentStartedUnder(tabId: string, carried: string | undefined): string | undefined {
  return tabsThatAttached.has(tabId) ? carried : tabId
}

const keepingTheFirstStartedAnd = (started: string, ids: string[], most: number): string[] => {
  if (ids.length <= most) return ids
  const kept = [...ids.slice(0, most - 1), ids[ids.length - 1]]
  return kept.includes(started) || !ids.includes(started)
    ? kept
    : [...ids.slice(0, most - 2), started, ids[ids.length - 1]]
}

export function tabIdList(tabId: string, earlier: string[], started = tabId): string[] {
  return keepingTheFirstStartedAnd(started, [tabId, ...earlier], TAB_IDS_KEPT_PER_TAB)
}

export function carriedTabIds(
  newId: string,
  before: string[],
  ids: string[],
  started = ids[ids.length - 1]
): string[] {
  const merged = new Set([...ids, ...before])
  merged.delete(newId)
  return keepingTheFirstStartedAnd(started, [...merged], TAB_IDS_KEPT_PER_TAB - 1)
}
