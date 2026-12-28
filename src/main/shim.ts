import { app } from 'electron'
import fs from 'fs'
import path from 'path'
import type { AgentShimScript } from '@core/agent/agentsMain'
import { A_BACKGROUND_COPY_RUNS_THIS } from '@core/agent/registry'
import { KOLOFT_IS_RUNNING, OPEN_SHIM_HEAD, OPEN_SHIM_TARGET } from './openShimScript'
import { buildSharedFolderAgentShim, type WriteSudoShims } from './agentShim'
import { removeSecretsLeftInPicks } from './pickRequests'
import { ghWrapperScript, gitCredentialHelperScript } from './gitCredentialScripts'

export interface ShimPaths {
  shimDir: string
  regDir: string
  openDir: string
  pickDir: string
  agentDir: string
  gitHelper: string
  ghWrapper: string
}

// CC§12
const OPEN_SHIM_SCRIPT = `${OPEN_SHIM_HEAD}
[ -n "$KOLOFT_TAB_ID" ] && [ -n "$KOLOFT_OPEN_DIR" ] || passthrough "$@"
${KOLOFT_IS_RUNNING} || passthrough "$@"
if ${A_BACKGROUND_COPY_RUNS_THIS}; then passthrough "$@"; fi
${OPEN_SHIM_TARGET}
mkdir -p "$KOLOFT_OPEN_DIR" 2>/dev/null || passthrough "$@"
write_drop "$KOLOFT_OPEN_DIR" "$KOLOFT_TAB_ID" || passthrough "$@"
exit 0
`

const STALE_REGISTRATION_AGE_MS = 12 * 60 * 60 * 1000
const STALE_PICK_AGE_MS = 60 * 60 * 1000
const OPEN_REQUEST_STILL_WANTED_MS = 60_000

// ADR-0004
function pruneStale(dir: string, maxAgeMs = STALE_REGISTRATION_AGE_MS): void {
  let names: string[]
  try {
    names = fs.readdirSync(dir)
  } catch {
    return
  }
  const now = Date.now()
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    const full = path.join(dir, name)
    try {
      if (now - fs.statSync(full).mtimeMs > maxAgeMs) fs.rmSync(full, { force: true })
    } catch {}
  }
}

export function setupShim(
  gitAuthDir: string,
  koloftGhFolder: string,
  agentShims: readonly AgentShimScript[],
  writeSudoShims: WriteSudoShims
): ShimPaths {
  const base = app.getPath('userData')
  const shimDir = path.join(base, 'shim')
  const regDir = path.join(base, 'sessions')
  const openDir = path.join(base, 'opens')
  const pickDir = path.join(base, 'picks')
  const agentDir = path.join(base, 'agent')

  fs.mkdirSync(shimDir, { recursive: true })
  fs.mkdirSync(regDir, { recursive: true })
  fs.mkdirSync(openDir, { recursive: true })
  fs.mkdirSync(pickDir, { recursive: true })
  fs.mkdirSync(agentDir, { recursive: true })
  pruneStale(regDir)
  pruneStale(openDir, OPEN_REQUEST_STILL_WANTED_MS)
  pruneStale(pickDir, STALE_PICK_AGE_MS)
  removeSecretsLeftInPicks(pickDir)
  pruneStale(agentDir, STALE_PICK_AGE_MS)

  for (const { command, script } of agentShims) {
    const shimPath = path.join(shimDir, command)
    fs.writeFileSync(shimPath, script, { mode: 0o755 })
    fs.chmodSync(shimPath, 0o755)
  }

  const openShimPath = path.join(shimDir, 'open')
  fs.writeFileSync(openShimPath, OPEN_SHIM_SCRIPT, { mode: 0o755 })
  fs.chmodSync(openShimPath, 0o755)

  fs.rmSync(path.join(shimDir, 'muse'), { force: true })

  const agentShimPath = path.join(shimDir, 'koloft')
  fs.writeFileSync(agentShimPath, buildSharedFolderAgentShim(), { mode: 0o755 })
  fs.chmodSync(agentShimPath, 0o755)
  writeSudoShims(shimDir)

  const gitHelper = path.join(shimDir, 'git-credential-koloft')
  fs.writeFileSync(gitHelper, gitCredentialHelperScript(gitAuthDir), { mode: 0o755 })
  fs.chmodSync(gitHelper, 0o755)

  const ghWrapper = path.join(shimDir, 'gh')
  fs.writeFileSync(ghWrapper, ghWrapperScript(gitAuthDir, koloftGhFolder), { mode: 0o755 })
  fs.chmodSync(ghWrapper, 0o755)

  return { shimDir, regDir, openDir, pickDir, agentDir, gitHelper, ghWrapper }
}
