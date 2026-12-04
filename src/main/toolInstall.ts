import path from 'path'
import type { BackendId } from '@shared/types'
import { shq } from '@shared/shellQuote'
import { agentManifest } from '@core/agent/registry'

// CC§10
export function pathWithInstallDir(pathVar: string | undefined, home: string): string {
  const dirs = (pathVar ?? '').split(':').filter(Boolean)
  const installDir = path.join(home, '.local', 'bin')
  return (dirs.includes(installDir) ? dirs : [...dirs, installDir]).join(':')
}

export function pathWithDirFirst(pathVar: string | undefined, dir: string): string {
  return [dir, ...(pathVar ?? '').split(':').filter((d) => d && d !== dir)].join(':')
}

export function pathWithDirLast(pathVar: string | undefined, dir: string): string {
  return [...(pathVar ?? '').split(':').filter((d) => d && d !== dir), dir].join(':')
}

function installer(
  backend: BackendId,
  testInstaller: string | undefined
): { run: string; binary: string } {
  const { command, installCommand } = agentManifest(backend)
  return {
    run: testInstaller ? `${shq(testInstaller)} ${command}` : installCommand,
    binary: `"$HOME/.local/bin/${command}"`
  }
}

export function installThen(
  backend: BackendId,
  then: (binary: string) => string,
  testInstaller?: string
): string {
  const { run, binary } = installer(backend, testInstaller)
  return `${run}; [ -x ${binary} ] && ${then(binary)}`
}

const INSTALL_ENDED = ']7600;koloft-install-ended'
const INSTALL_ENDED_SEEN = `\x1b${INSTALL_ENDED}\x07`

// PLATFORM§79
export function installThenExit(backend: BackendId, testInstaller?: string): string {
  const { run, binary } = installer(backend, testInstaller)
  const endsEvenWhenStoppedByAKey = `sh -c ${shq(`trap 'exit 130' INT QUIT; ${run}`)}`
  return `${endsEvenWhenStoppedByAKey}; [ -x ${binary} ] && exit; printf '\\033${INSTALL_ENDED}\\007'`
}

interface InstallTab {
  tabId: string
  cwd: string
}

export class RunningInstalls {
  private running = new Map<BackendId, { tab: InstallTab; carry: string }>()

  of(backend: BackendId): InstallTab | null {
    return this.running.get(backend)?.tab ?? null
  }

  started(backend: BackendId, tab: InstallTab): void {
    this.running.set(backend, { tab, carry: '' })
  }

  said(tabId: string, data: string): void {
    for (const [backend, install] of this.running) {
      if (install.tab.tabId !== tabId) continue
      const seen = install.carry + data
      if (seen.includes(INSTALL_ENDED_SEEN)) this.running.delete(backend)
      else install.carry = seen.slice(1 - INSTALL_ENDED_SEEN.length)
    }
  }

  ended(tabId: string): void {
    for (const [backend, install] of this.running)
      if (install.tab.tabId === tabId) this.running.delete(backend)
  }
}
