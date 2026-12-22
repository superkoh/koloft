import { execFileSync } from 'child_process'
import type { BackgroundItem, QuitQuestion, SessionStatus, WorkInHand } from '@shared/types'

export interface TabAtQuit {
  title: string
  agent: string
  status?: SessionStatus
  background?: BackgroundItem[]
  onAMachine: boolean
  outlivesKoloft: boolean
}

function workOf({ status, background }: TabAtQuit): WorkInHand | undefined {
  if (status === 'working' || status === 'approval') return status
  return background?.some((item) => item.state !== 'waiting') ? 'background' : undefined
}

export function quitQuestion(
  tabs: TabAtQuit[],
  terminals: string[],
  canKeepRunning: () => boolean
): QuitQuestion | undefined {
  const here = tabs.filter((tab) => !tab.onAMachine)
  const sessions = here
    .filter((tab) => tab.outlivesKoloft)
    .flatMap((tab) => {
      const work = workOf(tab)
      return work ? [{ title: tab.title, work }] : []
    })
  if (!sessions.length && !terminals.length) return undefined
  const stopEitherWay = here.filter((tab) => !tab.outlivesKoloft && workOf(tab))
  return {
    sessions,
    terminals,
    stopEitherWay: [...new Set(stopEitherWay.map((tab) => tab.agent))],
    remoteSessionsOpen: tabs.some((tab) => tab.onAMachine),
    canKeepRunning: canKeepRunning()
  }
}

export function commandsRunIn(shells: number[]): string[] {
  if (!shells.length) return []
  const processes = execFileSync('ps', ['-Axo', 'ppid=,command='], {
    encoding: 'utf8',
    maxBuffer: Infinity
  }).split('\n')
  return shells.flatMap((shell) => {
    const first = processes
      .map((line) => /^\s*(\d+)\s+(.*)$/.exec(line))
      .find((found) => Number(found?.[1]) === shell)
    return first ? [first[2].replace(/^\((.*)\)$/, '$1')] : []
  })
}
