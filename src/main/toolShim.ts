import fs from 'fs'
import path from 'path'
import { randomUUID } from 'crypto'
import type { ToolShim, ToolShimAsk, ToolShimFolders } from './agentServices'
import { writeAgentShim, type WriteSudoShims } from './agentShim'
import {
  SHORT_TMP_DIR,
  OPEN_REQUEST_FOLDER,
  OPEN_SHIM_FOLDER,
  ownedByThisRun,
  removeFoldersLeftByEndedRuns
} from './leftovers'
import { oncePerName, watchAndSweepJsonDrops, type DropHandlerFor } from './jsonDrops'
import { openDropHandler } from '@core/openDrop'
import { removeOpenShim, writeOpenShim } from './openShimScript'

// CODEX§12
export function startToolShim(
  deps: ToolShimFolders,
  opts: ToolShimAsk,
  writeSudoShims: WriteSudoShims
): ToolShim {
  removeFoldersLeftByEndedRuns(deps.openShimRoot, OPEN_SHIM_FOLDER)
  removeFoldersLeftByEndedRuns(SHORT_TMP_DIR, OPEN_REQUEST_FOLDER)
  const shim = writeOpenShim(deps.openShimRoot, ownedByThisRun(randomUUID()), opts.userZdotdir)
  try {
    fs.symlinkSync(
      path.join(deps.playwrightBin, 'playwright-cli'),
      path.join(shim.shimDir, 'playwright-cli')
    )
    // PLATFORM§2
    if (deps.gitBin) fs.symlinkSync(path.join(deps.gitBin, 'git'), path.join(shim.shimDir, 'git'))
    fs.symlinkSync(deps.ghWrapper, path.join(shim.shimDir, 'gh'))
    const { agent } = opts
    if (agent)
      writeAgentShim(
        shim.shimDir,
        shim.requestDir,
        opts.backend,
        opts.cannotWriteTheRequest,
        writeSudoShims,
        opts.rules
      )
    const opens = oncePerName(() => openDropHandler(opts.open))
    const isOpenDrop = (name: string): boolean =>
      !name.startsWith('req-') && !name.startsWith('res-')
    const requests = oncePerName((name) =>
      agent ? (obj): void => agent(shim.requestDir, name, obj) : null
    )
    const handlerFor: DropHandlerFor = (name) => {
      if (name.startsWith('req-')) return requests(name)
      if (name.startsWith('res-')) return null
      return opens(name)
    }
    const drops = watchAndSweepJsonDrops(shim.requestDir, handlerFor, undefined, isOpenDrop)
    return {
      shim,
      release: () => {
        drops?.close()
        removeOpenShim(shim)
      }
    }
  } catch (error) {
    removeOpenShim(shim)
    throw error
  }
}
