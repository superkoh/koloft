import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync } from 'child_process'
import { describe, it, expect } from 'vitest'
import {
  RunningInstalls,
  installThen,
  installThenExit,
  pathWithInstallDir
} from '../../src/main/toolInstall'

describe('RunningInstalls', () => {
  const tab = { tabId: 'pty-1', cwd: '/home' }

  for (const shell of ['/bin/zsh', '/bin/bash'])
    it(`in ${shell}, an install that ends without installing is no longer running, even when its tab's output comes a byte at a time`, () => {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), 'install-ended-'))
      const installer = path.join(home, 'installer')
      fs.writeFileSync(installer, '#!/bin/sh\necho could not resolve host\n', { mode: 0o755 })
      const printed = execFileSync(shell, ['-c', installThenExit('codex', installer)], {
        env: { ...process.env, HOME: home },
        encoding: 'utf8'
      })
      fs.rmSync(home, { recursive: true, force: true })
      const running = new RunningInstalls()
      running.started('codex', tab)
      for (const byte of printed.slice(0, -1)) running.said(tab.tabId, byte)
      expect(running.of('codex')).toEqual(tab)
      running.said(tab.tabId, printed.slice(-1))
      expect(running.of('codex')).toBeNull()
    })

  it('an install whose tab ended is no longer running, and another agent’s is', () => {
    const running = new RunningInstalls()
    running.started('codex', tab)
    running.started('agy', { tabId: 'pty-2', cwd: '/home' })
    running.ended(tab.tabId)
    expect(running.of('codex')).toBeNull()
    expect(running.of('agy')).toEqual({ tabId: 'pty-2', cwd: '/home' })
  })
})

// CC§10 CODEX§22 AGY§3
describe('installThen', () => {
  it('runs each agent’s official installer, then its program from the folder that installer fills', () => {
    const then = (binary: string): string => `exec ${binary} login`
    expect(installThen('claude', then)).toBe(
      'curl -fsSL https://claude.ai/install.sh | bash; [ -x "$HOME/.local/bin/claude" ] && exec "$HOME/.local/bin/claude" login'
    )
    expect(installThen('codex', then)).toBe(
      'curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh; [ -x "$HOME/.local/bin/codex" ] && exec "$HOME/.local/bin/codex" login'
    )
    expect(installThen('agy', then)).toBe(
      'curl -fsSL https://antigravity.google/cli/install.sh | bash; [ -x "$HOME/.local/bin/agy" ] && exec "$HOME/.local/bin/agy" login'
    )
  })

  it('runs the test installer in its place, naming the program it then looks for', () => {
    expect(installThen('agy', () => 'exit', '/t/fake installer')).toBe(
      `'/t/fake installer' agy; [ -x "$HOME/.local/bin/agy" ] && exit`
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
