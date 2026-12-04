import { isPlaceholderSessionTitle } from '@shared/types'

export function couldNotStopThere(host: string, problem: string, rowTitle?: string): string {
  const which = rowTitle && !isPlaceholderSessionTitle(rowTitle) ? `“${rowTitle}”` : 'a session'
  return `Could not stop ${which} on ${host}: ${problem}. It is still running there.`
}
