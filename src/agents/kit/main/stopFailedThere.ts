import { isPlaceholderSessionTitle, PENDING_SESSION_TITLE } from '@shared/types'

export function isStandInTitle(title: string | null | undefined): boolean {
  return !title || title === PENDING_SESSION_TITLE || isPlaceholderSessionTitle(title)
}

export function couldNotStopThere(
  host: string,
  problem: string,
  rowTitle: string | null | undefined
): string {
  const which = isStandInTitle(rowTitle) ? 'a session' : `“${rowTitle}”`
  return `Could not stop ${which} on ${host}: ${problem}. It is still running there.`
}
