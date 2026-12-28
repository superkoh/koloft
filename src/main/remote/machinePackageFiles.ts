import fs from 'fs'
import path from 'path'
import type { AgentsMain } from '@core/agent/agentsMain'
import { STATUS_RELAY_FILE, STATUS_RELAY_PY } from './statusRelay'
import {
  ensureSh,
  TMUX_CONF,
  UTIL_BASH_LOGIN,
  UTIL_BASH_LOGIN_FILE,
  UTIL_SH,
  UTIL_SH_LOGIN,
  UTIL_SH_LOGIN_FILE
} from './install'
import { AGENT_PLUGIN_DIR, DOCS_PLUGIN_DIR } from './launch'
import { BROWSER_BIN_DIR, SESSION_BIN_DIR, STATUS_LINE_DIR, UTIL_BIN_DIR } from './paths'
import { MACHINE_PLAYWRIGHT_CLI } from './playwrightCli'
import { BROWSER_RELAY_FILE, BROWSER_RELAY_JS } from './browserRelay'
import { machineGhWrapperScript } from '../gitCredentialScripts'
import { buildRemoteAgentShim } from '../agentShim'
import { REMOTE_OPEN_SHIM } from '../openShimScript'
import { bundlePath, DEFAULT_THEME } from '../statusline'
import { agentPluginFiles, docsPluginFiles } from '../agentPlugin'
export function machinePackageFiles(
  agents: AgentsMain,
  sudoShimFiles: Record<string, string>
): Record<string, string | Buffer> {
  const pkgFiles: Record<string, string | Buffer> = {
    'ensure.sh': ensureSh(agents.ensuresOnTheMachine()),
    'tmux.conf': TMUX_CONF,
    'util.sh': UTIL_SH,
    [UTIL_BASH_LOGIN_FILE]: UTIL_BASH_LOGIN,
    [UTIL_SH_LOGIN_FILE]: UTIL_SH_LOGIN,
    [`${SESSION_BIN_DIR}koloft`]: buildRemoteAgentShim(),
    [`${SESSION_BIN_DIR}open`]: REMOTE_OPEN_SHIM,
    [`${SESSION_BIN_DIR}gh`]: machineGhWrapperScript(),
    [`${UTIL_BIN_DIR}gh`]: machineGhWrapperScript(),
    [`${BROWSER_BIN_DIR}playwright-cli`]: MACHINE_PLAYWRIGHT_CLI,
    [STATUS_RELAY_FILE]: STATUS_RELAY_PY,
    [BROWSER_RELAY_FILE]: BROWSER_RELAY_JS
  }
  for (const [name, text] of Object.entries(sudoShimFiles))
    pkgFiles[`${SESSION_BIN_DIR}${name}`] = text
  for (const [rel, text] of Object.entries(agentPluginFiles(agents)))
    pkgFiles[`${AGENT_PLUGIN_DIR}${rel}`] = text
  for (const [rel, text] of Object.entries(docsPluginFiles(agents)))
    pkgFiles[`${DOCS_PLUGIN_DIR}${rel}`] = text
  let statusLineBundleRead = true
  try {
    // PLATFORM§36
    const bundleDir = path.dirname(bundlePath())
    for (const name of fs.readdirSync(bundleDir))
      pkgFiles[`${STATUS_LINE_DIR}${name}`] = fs.readFileSync(path.join(bundleDir, name))
    pkgFiles[`${STATUS_LINE_DIR}package.json`] = '{"type":"module"}\n'
    pkgFiles[`${STATUS_LINE_DIR}theme.json`] = JSON.stringify(DEFAULT_THEME, null, 2)
  } catch (err) {
    statusLineBundleRead = false
    console.error('[koloft] remote statusline bundle unreadable:', err)
  }
  for (const [rel, text] of agents.filesForTheMachinePackage()) {
    if (!statusLineBundleRead && rel.startsWith(STATUS_LINE_DIR)) continue
    if (rel in pkgFiles) throw new Error(`Two parts of Koloft put ${rel} in the machine package.`)
    pkgFiles[rel] = text
  }
  return pkgFiles
}
