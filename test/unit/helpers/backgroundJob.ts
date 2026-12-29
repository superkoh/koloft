import fs from 'fs'
import path from 'path'
import { tempFolderGoneAfterTheTest } from './tempFolder'

// CC§5
export function envOfABackgroundJob(state: object): Record<string, string> {
  const dir = tempFolderGoneAfterTheTest('koloft-background-job-')
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state, null, 2))
  return { CLAUDE_JOB_DIR: dir }
}

export const envOfAForkCopy = (): Record<string, string> =>
  envOfABackgroundJob({ state: 'running', forkParentSessionId: 'sess-window' })

export const envOfATaskFromTheList = (): Record<string, string> =>
  envOfABackgroundJob({
    state: 'working',
    template: 'claude',
    interactiveLineage: true,
    originCwd: '/repo',
    createdAt: new Date().toISOString(),
    intent: 'run the tests',
    respawnFlags: ['--settings', '/hooks/tab-window.json']
  })

export const envOfAMovedConversation = (): Record<string, string> =>
  envOfABackgroundJob({
    state: 'running',
    template: 'bg',
    interactiveLineage: true,
    movedFromSessionId: 'sess-window',
    respawnFlags: ['--settings', '/hooks/tab-window.json']
  })

export const COPY_OR_TASK = [
  { who: 'a /fork copy', itsEnv: envOfAForkCopy },
  { who: 'a task typed in the list ← opens', itsEnv: envOfATaskFromTheList }
]

export const NEITHER_COPY_NOR_TASK = [
  { who: 'an ordinary session', itsEnv: (): Record<string, string> => ({}) },
  {
    who: 'a conversation moved to the background with ← or /background',
    itsEnv: envOfAMovedConversation
  }
]

export const REFUSED_IN_THE_BACKGROUND =
  /^koloft: this session runs in the background\b.*\bNothing was done\b.*\n$/
