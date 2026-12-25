import type { BackgroundItem, QuitQuestion, SessionStatus, WorkInHand } from '@shared/types'
import { processTableNow } from './processTable'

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
  someNotBackYet: boolean
): QuitQuestion | undefined {
  const sessions = tabs
    .filter((tab) => tab.outlivesKoloft)
    .flatMap((tab) => {
      const work = workOf(tab)
      return work ? [{ title: tab.title, work }] : []
    })
  if (!sessions.length && !terminals.length) return undefined
  const stopEitherWay = tabs.filter((tab) => !tab.onAMachine && !tab.outlivesKoloft && workOf(tab))
  return {
    sessions,
    terminals,
    stopEitherWay: [...new Set(stopEitherWay.map((tab) => tab.agent))],
    remoteSessionsOpen: tabs.some((tab) => tab.onAMachine && !tab.outlivesKoloft),
    someNotBackYet
  }
}

export function commandsRunIn(shells: number[]): string[] {
  const table = shells.length ? processTableNow() : null
  return shells.flatMap((shell) => {
    const [first] = table?.childrenOf.get(shell) ?? []
    const command = first && table?.byPid.get(first)?.command
    return command ? [command.replace(/^\((.*)\)$/, '$1')] : []
  })
}
