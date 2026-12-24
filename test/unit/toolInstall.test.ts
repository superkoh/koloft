import fs from 'fs'
import os from 'os'
import path from 'path'
import { envOutsideATab } from './helpers/envOutsideATab'
import { execFileSync } from 'child_process'
import { describe, it, expect } from 'vitest'
import { RunningInstalls, installThen, pathWithInstallDir } from '../../src/main/toolInstall'
import { TESTED_CODEX_VERSION } from '../../src/agents/codex/shared/codexMinimum'

function runInstallThen(installerScript: string, then: (binary: string) => string): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-ended-'))
  try {
    const installer = path.join(home, 'installer')
    fs.writeFileSync(installer, installerScript, { mode: 0o755 })
    return execFileSync('/bin/sh', ['-c', `${installThen('codex', then, installer)}; true`], {
      env: { ...envOutsideATab(), HOME: home },
      encoding: 'utf8'
    })
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
}

describe('RunningInstalls', () => {
  const install = { tab: { tabId: 'pty-1', cwd: '/home' }, shown: true }

  it("an install that ends without installing is no longer running, even when its tab's output comes a byte at a time", () => {
    const printed = runInstallThen('#!/bin/sh\necho could not resolve host\n', () => 'exit')
    const running = new RunningInstalls()
    running.started('codex', install)
    for (const byte of printed.slice(0, -1)) running.said(install.tab.tabId, byte)
    expect(running.of('codex')).toEqual(install)
    running.said(install.tab.tabId, printed.slice(-1))
    expect(running.of('codex')).toBeNull()
  })

  it('an install that installs is no longer running before the sign-in after it starts in the same tab', () => {
    const printed = runInstallThen(
      '#!/bin/sh\nmkdir -p "$HOME/.local/bin"\nprintf "#!/bin/sh\\n" > "$HOME/.local/bin/$1"\nchmod +x "$HOME/.local/bin/$1"\n',
      () => 'echo signing-in'
    )
    expect(printed).toMatch(/signing-in\n$/)
    const running = new RunningInstalls()
    running.started('codex', install)
    running.said(install.tab.tabId, printed.slice(0, printed.indexOf('signing-in')))
    expect(running.of('codex')).toBeNull()
  })

  it('an install whose tab ended is no longer running, and another agent’s is', () => {
    const running = new RunningInstalls()
    const hidden = { tab: { tabId: 'pty-2', cwd: '/home' }, shown: false }
    running.started('codex', install)
    running.started('agy', hidden)
    running.ended(install.tab.tabId)
    expect(running.of('codex')).toBeNull()
    expect(running.of('agy')).toEqual(hidden)
  })
})

// CC§10 CODEX§22 AGY§3
describe('installThen', () => {
  it('runs each agent’s official installer, Codex’s asked for the version Koloft was tested with, then its program from the folder that installer fills', () => {
    const then = (binary: string): string => `exec ${binary} login`
    const mark = `printf '\\033]7600;koloft-install-ended\\007'`
    expect(installThen('claude', then)).toBe(
      `sh -c 'trap '\\''exit 130'\\'' INT QUIT; curl -fsSL https://claude.ai/install.sh | bash'; ${mark}; [ -x "$HOME/.local/bin/claude" ] && exec "$HOME/.local/bin/claude" login`
    )
    expect(installThen('codex', then)).toBe(
      `sh -c 'trap '\\''exit 130'\\'' INT QUIT; curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_RELEASE=${TESTED_CODEX_VERSION} CODEX_NON_INTERACTIVE=1 sh'; ${mark}; [ -x "$HOME/.local/bin/codex" ] && exec "$HOME/.local/bin/codex" login`
    )
    expect(installThen('agy', then)).toBe(
      `sh -c 'trap '\\''exit 130'\\'' INT QUIT; curl -fsSL https://antigravity.google/cli/install.sh | bash'; ${mark}; [ -x "$HOME/.local/bin/agy" ] && exec "$HOME/.local/bin/agy" login`
    )
  })
})

// CC§10
describe('pathWithInstallDir', () => {
  it('puts the folder the official installers use at the end of a PATH that lacks it, once', () => {
    const once = pathWithInstallDir('/usr/bin:/bin', '/Users/me')
    expect(once).toBe('/usr/bin:/bin:/Users/me/.local/bin')
    expect(pathWithInstallDir(once, '/Users/me')).toBe(once)
  })

  it('leaves a PATH that already has it where the user put it', () => {
    expect(pathWithInstallDir('/Users/me/.local/bin:/usr/bin', '/Users/me')).toBe(
      '/Users/me/.local/bin:/usr/bin'
    )
  })
})
