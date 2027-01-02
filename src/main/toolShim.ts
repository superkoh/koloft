import fs from 'fs'
import path from 'path'
import { randomUUID } from 'crypto'
import type { ToolShim, ToolShimAsk, ToolShimFolders } from './agentServices'
import { writeAgentShim, type WriteSudoShims } from './agentShim'
import {
  SHORT_TMP_DIR,
  OPEN_REQUEST_FOLDER,
  OPEN_SHIM_FOLDER,
  fileNamingTheKoloftThatRuns,
  ownedByThisRun,
  removeFoldersLeftByEndedRuns
} from './leftovers'
import {
  dropFolderReachedThroughNoLink,
  oncePerName,
  watchAndSweepJsonDrops,
  type DropHandlerFor
} from './jsonDrops'
import { openDropHandler } from '@core/openDrop'
import { onlyOursAfterKoloftWasGone, removeOpenShim, writeOpenShim } from './openShimScript'

const openAgentShimDirs = new Set<string>()

export function rewriteSudoShimsOfOpenToolShims(writeSudoShims: WriteSudoShims): void {
  for (const dir of openAgentShimDirs) writeSudoShims(dir)
}

function linkShippedTools(
  shimDir: string,
  { playwrightBin, gitBin, ghWrapper }: ToolShimFolders
): void {
  fs.symlinkSync(path.join(playwrightBin, 'playwright-cli'), path.join(shimDir, 'playwright-cli'))
  // PLATFORM§2
  if (gitBin) fs.symlinkSync(path.join(gitBin, 'git'), path.join(shimDir, 'git'))
  fs.symlinkSync(ghWrapper, path.join(shimDir, 'gh'))
}

// CODEX§12
export function startToolShim(
  deps: ToolShimFolders,
  opts: ToolShimAsk,
  writeSudoShims: WriteSudoShims
): ToolShim {
  removeFoldersLeftByEndedRuns(deps.openShimRoot, OPEN_SHIM_FOLDER)
  removeFoldersLeftByEndedRuns(SHORT_TMP_DIR, OPEN_REQUEST_FOLDER)
  const token = ownedByThisRun(randomUUID())
  const koloftPidFile = fileNamingTheKoloftThatRuns()
  const shim =
    opts.takesBack ??
    writeOpenShim(deps.openShimRoot, token, opts.userZdotdir, opts.userBashEnv, koloftPidFile)
  try {
    if (opts.takesBack) onlyOursAfterKoloftWasGone(shim.requestDir)
    else linkShippedTools(shim.shimDir, deps)
    const { agent } = opts
    if (agent)
      writeAgentShim(
        shim.shimDir,
        shim.requestDir,
        opts.backend,
        opts.cannotWriteTheRequest,
        writeSudoShims,
        koloftPidFile
      )
    const requestDir = dropFolderReachedThroughNoLink(shim.requestDir)
    const opens = oncePerName(() => openDropHandler(opts.open))
    const isOpenDrop = (name: string): boolean =>
      !name.startsWith('req-') && !name.startsWith('res-')
    const requests = oncePerName((name) =>
      agent ? (obj): void => agent(requestDir, name, obj) : null
    )
    const handlerFor: DropHandlerFor = (name) => {
      if (name.startsWith('req-')) return requests(name)
      if (name.startsWith('res-')) return null
      return opens(name)
    }
    const drops = watchAndSweepJsonDrops(requestDir, handlerFor, undefined, isOpenDrop)
    if (agent) openAgentShimDirs.add(shim.shimDir)
    return {
      shim,
      release: () => {
        openAgentShimDirs.delete(shim.shimDir)
        drops?.close()
        removeOpenShim(shim)
      }
    }
  } catch (error) {
    removeOpenShim(shim)
    throw error
  }
}
