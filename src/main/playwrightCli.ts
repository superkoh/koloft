import { app } from 'electron'
import fs from 'fs'
import path from 'path'
import { PLAYWRIGHT_CLI_SESSION_PREFIX } from '@shared/browserTabEnv'
import { shq } from '@shared/shellQuote'
import {
  WHAT_PLAYWRIGHT_CLI_IS_ASKED,
  runPlaywrightCliOnThePagesItHad
} from './playwrightCliReconnect'
import { shippedNode, unpackedModulePath } from './shippedFiles'
import { EXEC_MARKER, perInstallHash, pruneDeadInstalls } from './statusline'
import { compileCacheIn } from './statuslineParts'

const NOT_THE_WORKBENCH_BROWSER =
  'koloft: this is not the Workbench browser, but a hidden one where the owner is signed in to nothing. No Workbench address reached this command: browser control is off in Koloft, or a setting of this agent keeps PLAYWRIGHT_MCP_CDP_ENDPOINT from its commands. Tell the owner if you need the Workbench.'

// PLATFORM§17 PLATFORM§36 ADR-0059
function cliScript(dir: string, browserAddressesDir: string): string {
  const cli = `${shq(shippedNode())} ${shq(unpackedModulePath('@playwright', 'cli', 'playwright-cli.js'))}`
  const thisTabsAddressFile = `${shq(browserAddressesDir)}/"\${PLAYWRIGHT_CLI_SESSION#${PLAYWRIGHT_CLI_SESSION_PREFIX}}"`
  return `#!/bin/sh
${EXEC_MARKER}${process.execPath}
export NODE_COMPILE_CACHE=${shq(compileCacheIn(dir))}
[ -n "$PLAYWRIGHT_MCP_CDP_ENDPOINT" ] || echo ${shq(NOT_THE_WORKBENCH_BROWSER)} >&2
address_now="$(cat ${thisTabsAddressFile} 2>/dev/null)"
case "$PLAYWRIGHT_MCP_CDP_ENDPOINT" in
ws://127.0.0.1:*/"\${address_now##*/}") [ -z "$address_now" ] || PLAYWRIGHT_MCP_CDP_ENDPOINT="$address_now" ;;
esac
export NO_UPDATE_NOTIFIER=1
cli() { ${cli} "$@"; }
${WHAT_PLAYWRIGHT_CLI_IS_ASKED}
${runPlaywrightCliOnThePagesItHad({
  cliCache: '"$HOME/Library/Caches/ms-playwright"',
  beforeConnecting: ':',
  koloftIsAway: `[ -f ${thisTabsAddressFile} ]`
})}
exec ${cli} "$@"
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

export function setupPlaywrightCli(browserAddressesDir: string): string {
  const root = path.join(app.getPath('userData'), 'commands')
  const name = perInstallHash()
  const dir = path.join(root, name)
  const bin = path.join(dir, 'bin')
  fs.mkdirSync(bin, { recursive: true })
  fs.mkdirSync(compileCacheIn(dir), { recursive: true })
  writeExecutable(path.join(bin, 'playwright-cli'), cliScript(dir, browserAddressesDir))
  pruneDeadInstalls(root, name, installMarker)
  return bin
}
