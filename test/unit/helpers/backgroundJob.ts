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

export const NOT_A_COPY = [
  { who: 'an ordinary session', itsEnv: (): Record<string, string> => ({}) },
  {
    who: 'a background session that is no /fork copy',
    itsEnv: () => envOfABackgroundJob({ state: 'running' })
  }
]

export const REFUSED_AS_A_COPY =
  /^koloft: this session is a copy that runs in the background\b.*\bNothing was done\b.*\n$/
