import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { spawnSync } from 'child_process'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-playwright-cli-'))
  return { app: { getPath: () => base, isPackaged: false } }
})

import { setupPlaywrightCli } from '../../src/main/playwrightCli'

let bin: string
let install: string
let scratch: string

beforeAll(() => {
  bin = setupPlaywrightCli(path.join(os.tmpdir(), 'no-browser-addresses'))
  install = path.dirname(bin)
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-playwright-cli-run-'))
})
afterAll(() => {
  fs.rmSync(path.dirname(path.dirname(install)), { recursive: true, force: true })
  fs.rmSync(scratch, { recursive: true, force: true })
})

function json(text: string): Record<string, unknown> {
  return JSON.parse(text) as Record<string, unknown>
}

describe('the playwright-cli Koloft puts on a session’s PATH', () => {
  it('its folder holds only playwright-cli, so putting it on PATH shadows no other command', () => {
    expect(fs.readdirSync(bin)).toEqual(['playwright-cli'])
  })

  it('runs the bundled CLI and never asks npm for updates', () => {
    const home = path.join(scratch, 'home')
    fs.mkdirSync(home)
    const res = spawnSync(path.join(bin, 'playwright-cli'), ['--version'], {
      encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin', HOME: home },
      timeout: 30_000
    })
    expect(res.status).toBe(0)
    const bundled = json(
      fs.readFileSync(
        path.join(__dirname, '..', '..', 'node_modules', '@playwright', 'cli', 'package.json'),
        'utf8'
      )
    )
    expect(res.stdout.trim()).toBe(bundled.version)
    expect(res.stderr).not.toMatch(/Update available/)
    expect(fs.existsSync(path.join(home, 'Library', 'Caches', 'ms-playwright'))).toBe(false)
  }, 30_000)

  it('with no Workbench address it says on stderr that this is not the Workbench browser, with an address it says nothing, and what the command prints on stdout is the same either way', () => {
    const run = (address?: string): { stdout: string; stderr: string } =>
      spawnSync(path.join(bin, 'playwright-cli'), ['--version'], {
        encoding: 'utf8',
        env: {
          PATH: '/usr/bin:/bin',
          HOME: scratch,
          ...(address !== undefined && { PLAYWRIGHT_MCP_CDP_ENDPOINT: address })
        },
        timeout: 30_000
      })
    const driven = run('ws://127.0.0.1:4100/cdp/' + 'a'.repeat(32))
    expect(driven.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/)
    expect(driven.stderr).toBe('')
    for (const undriven of [run(), run('')]) {
      expect(undriven.stdout).toBe(driven.stdout)
      expect(undriven.stderr).toMatch(/^koloft: .*not the Workbench browser.*\n$/)
    }
  }, 60_000)

  // ADR-0004
  it('removes an install whose app binary is gone and keeps one whose binary is still there', () => {
    const root = path.dirname(install)
    const dead = path.join(root, 'deadbeef00')
    const live = path.join(root, 'aaaaaaaaaa')
    fs.mkdirSync(path.join(dead, 'bin'), { recursive: true })
    fs.mkdirSync(path.join(live, 'bin'), { recursive: true })
    fs.writeFileSync(
      path.join(dead, 'bin', 'playwright-cli'),
      `#!/bin/sh\n# koloft-exec: ${path.join(root, 'gone')}\n`
    )
    fs.writeFileSync(
      path.join(live, 'bin', 'playwright-cli'),
      `#!/bin/sh\n# koloft-exec: ${process.execPath}\n`
    )
    const deadFromBefore = path.join(root, 'deadbeef01')
    fs.mkdirSync(path.join(deadFromBefore, 'bin'), { recursive: true })
    fs.writeFileSync(path.join(deadFromBefore, 'bin', 'playwright-cli'), '#!/bin/sh\n')
    fs.writeFileSync(
      path.join(deadFromBefore, 'node'),
      `#!/bin/sh\n# koloft-exec: ${path.join(root, 'gone')}\n`
    )
    setupPlaywrightCli(path.join(os.tmpdir(), 'no-browser-addresses'))
    expect(fs.existsSync(dead)).toBe(false)
    expect(fs.existsSync(deadFromBefore)).toBe(false)
    expect(fs.existsSync(live)).toBe(true)
  })
})
