import { app } from 'electron'
import fs from 'fs'
import path from 'path'
import { shq } from '@shared/shellQuote'
import { shippedNode, unpackedModulePath } from './shippedFiles'
import { EXEC_MARKER, perInstallHash, pruneDeadInstalls } from './statusline'
import { compileCacheIn } from './statuslineParts'

// PLATFORM§17 PLATFORM§36 ADR-0057
function cliScript(dir: string): string {
  return `#!/bin/sh
${EXEC_MARKER}${process.execPath}
export NODE_COMPILE_CACHE=${shq(compileCacheIn(dir))}
NO_UPDATE_NOTIFIER=1 exec ${shq(shippedNode())} ${shq(unpackedModulePath('@playwright', 'cli', 'playwright-cli.js'))} "$@"
`
}

export function writeExecutable(file: string, text: string): void {
  const next = `${file}.next`
  fs.writeFileSync(next, text, { mode: 0o755 })
  fs.chmodSync(next, 0o755)
  fs.renameSync(next, file)
}

function installMarker(entry: string): string {
  const fromBeforeTheShippedNode = path.join(entry, 'node')
  return fs.existsSync(fromBeforeTheShippedNode)
    ? fromBeforeTheShippedNode
    : path.join(entry, 'bin', 'playwright-cli')
}

export function setupPlaywrightCli(): string {
  const root = path.join(app.getPath('userData'), 'commands')
  const name = perInstallHash()
  const dir = path.join(root, name)
  const bin = path.join(dir, 'bin')
  fs.mkdirSync(bin, { recursive: true })
  fs.mkdirSync(compileCacheIn(dir), { recursive: true })
  writeExecutable(path.join(bin, 'playwright-cli'), cliScript(dir))
  pruneDeadInstalls(root, name, installMarker)
  return bin
}
