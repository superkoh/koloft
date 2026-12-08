import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { envOutsideATab } from './helpers/envOutsideATab'
import { spawnSync } from 'child_process'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-statusline-'))
  return {
    app: {
      getPath: () => base,
      isPackaged: false
    }
  }
})

import os from 'os'
import {
  setupStatusline,
  statusLineSetting,
  remoteWrapperScript,
  DEFAULT_THEME
} from '../../src/main/statusline'
import { AGY_STATUSLINE_JS, setupAgyStatusline } from '../../src/agents/agy/main/agyStatusline'
import { AGY_COST_ENV } from '../../src/agents/agy/main/agyHooks'
import { agyStatuslineScript } from '../../src/agents/agy/main/agyTab'

let wrapper: string
let config: string

beforeAll(() => {
  ;({ wrapper, config } = setupStatusline())
})
afterAll(() => fs.rmSync(path.dirname(path.dirname(wrapper)), { recursive: true, force: true }))

const PAYLOAD = JSON.stringify({
  hook_event_name: 'Status',
  session_id: 'sess-statusline-unit',
  transcript_path: '/tmp/does-not-exist.jsonl',
  cwd: '/tmp',
  model: { id: 'claude-opus-4-8', display_name: 'Opus 4.8' },
  workspace: { current_dir: '/tmp', project_dir: '/tmp', added_dirs: [] },
  version: '2.1.224',
  cost: {
    total_cost_usd: 0.01234,
    total_duration_ms: 45000,
    total_api_duration_ms: 2300,
    total_lines_added: 156,
    total_lines_removed: 23
  },
  context_window: {
    total_input_tokens: 50113,
    total_output_tokens: 10462,
    context_window_size: 200000,
    current_usage: {
      input_tokens: 8500,
      output_tokens: 1200,
      cache_creation_input_tokens: 5000,
      cache_read_input_tokens: 2000
    },
    used_percentage: 8,
    remaining_percentage: 92
  }
})

describe('built-in statusline', () => {
  it('rewrites the theme on every start, so an upgrade always reaches an existing install and an outside edit is put back', () => {
    const theme = JSON.parse(fs.readFileSync(config, 'utf8'))
    expect(theme.version).toBe(3)
    expect(theme.powerline.theme).toBe('nord-aurora')
    expect(theme.globalBold).toBe(true)
    fs.writeFileSync(config, JSON.stringify({ ...theme, globalBold: false }))
    setupStatusline()
    expect(JSON.parse(fs.readFileSync(config, 'utf8'))).toEqual(theme)
  })

  it('regenerates an executable wrapper with absolute paths baked in, stdin re-attached to the backgrounded render and a watchdog for a render hung on stdin', () => {
    expect(fs.statSync(wrapper).mode & 0o755).toBe(0o755)
    const script = fs.readFileSync(wrapper, 'utf8')
    expect(script).toContain(process.execPath)
    expect(script).toContain(`--config '${config}'`)
    expect(script).toContain(path.join('node_modules', 'ccstatusline', 'dist', 'ccstatusline.js'))
    expect(script).toContain('<&0 &')
    expect(script).toMatch(/sleep 10; kill/)
  })

  it('names the wrapper per install (execPath hash) — instances stop clobbering each other', () => {
    const expected = `run-${crypto.createHash('sha256').update(process.execPath).digest('hex').slice(0, 10)}.sh`
    expect(path.basename(wrapper)).toBe(expected)
    expect(fs.readFileSync(wrapper, 'utf8')).toContain(`# koloft-exec: ${process.execPath}`)
  })

  it('prunes a dead install’s Claude and Antigravity wrappers; keeps this install’s, a live peer’s, unprovables, and legacy run.sh', () => {
    const dir = path.dirname(wrapper)
    setupAgyStatusline({ wrapper, config })
    const ownAgy = path.join(dir, `agy-${path.basename(wrapper)}`)
    const dead = path.join(dir, 'run-deadbeef00.sh')
    const deadAgy = path.join(dir, 'agy-run-deadbeef00.sh')
    const live = path.join(dir, 'run-aaaaaaaaaa.sh')
    const liveAgy = path.join(dir, 'agy-run-aaaaaaaaaa.sh')
    const bare = path.join(dir, 'run-bbbbbbbbbb.sh')
    const legacy = path.join(dir, 'run.sh')
    const deadContent = `#!/usr/bin/env bash\n# koloft-exec: ${path.join(dir, 'gone-build', 'Koloft')}\n`
    fs.writeFileSync(dead, deadContent)
    fs.writeFileSync(deadAgy, deadContent)
    const liveContent = `#!/usr/bin/env bash\n# koloft-exec: ${process.execPath}\necho peer\n`
    fs.writeFileSync(live, liveContent)
    fs.writeFileSync(liveAgy, liveContent)
    fs.writeFileSync(bare, '#!/usr/bin/env bash\n')
    fs.writeFileSync(legacy, '#!/usr/bin/env bash\n')
    setupStatusline()
    expect(fs.existsSync(dead)).toBe(false)
    expect(fs.existsSync(deadAgy)).toBe(false)
    expect(fs.existsSync(ownAgy)).toBe(true)
    expect(fs.readFileSync(live, 'utf8')).toBe(liveContent)
    expect(fs.readFileSync(liveAgy, 'utf8')).toBe(liveContent)
    expect(fs.existsSync(bare)).toBe(true)
    expect(fs.existsSync(legacy)).toBe(true)
  })

  it('statusLineSetting is the documented claude-code shape, wrapper path shell-quoted', () => {
    const sl = statusLineSetting({ wrapper, config })
    expect(sl).toEqual({ type: 'command', command: `'${wrapper}'`, padding: 0 })
  })

  it('renders end-to-end: wrapper → node-mode binary → vendored bundle → ANSI lines, with no orphaned watchdog holding stdout open', () => {
    const started = Date.now()
    const res = spawnSync(wrapper, [], {
      input: PAYLOAD,
      encoding: 'utf8',
      // CC§6
      env: { ...envOutsideATab(), COLUMNS: '120' },
      timeout: 25_000
    })
    expect(res.status).toBe(0)
    expect(res.stdout.length).toBeGreaterThan(0)
    // CC§6
    expect(Date.now() - started).toBeLessThan(8000)
    expect(res.stdout).toContain('[')
  }, 30_000)
})

function isolatedEnv(
  home: string,
  extra: Record<string, string> = {}
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {
    ...envOutsideATab(),
    HOME: home,
    COLUMNS: '120',
    ...extra
  }
  delete env.CLAUDE_CONFIG_DIR
  return env
}

// PLATFORM§80
function folderToRemoveInAFreshParent(prefix: string): string {
  const gone = path.join(fs.mkdtempSync(path.join(os.tmpdir(), prefix)), 'cwd')
  fs.mkdirSync(gone)
  return gone
}

function seedClaudeEffort(home: string, effortLevel: string): void {
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true })
  fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ effortLevel }))
}

describe('Antigravity statusline', () => {
  it('renders agy’s status JSON through the vendored bundle with the cost Koloft priced and model effort mapped', () => {
    const command = setupAgyStatusline({ wrapper, config })
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-agy-sl-'))
    seedClaudeEffort(dir, 'low')
    const costFile = path.join(dir, 'agy-cost')
    fs.writeFileSync(costFile, '0.4321')
    try {
      const res = spawnSync('/bin/sh', ['-c', command], {
        input: JSON.stringify({
          cwd: dir,
          session_id: 'agy-statusline-unit',
          model: {
            id: 'Gemini 4 Neon (High)',
            display_name: 'Gemini 4 Neon (High)',
            effort: 'high'
          },
          workspace: { current_dir: dir, project_dir: dir },
          version: '1.5.14',
          product: 'antigravity'
        }),
        encoding: 'utf8',
        env: isolatedEnv(dir, { [AGY_COST_ENV]: costFile }),
        timeout: 25_000
      })
      expect(res.status).toBe(0)
      expect(res.stdout).toMatch(/Gemini.4.Neon/)
      expect(res.stdout).toContain('high')
      expect(res.stdout).not.toContain('low')
      expect(res.stdout).toContain('$0.43')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)

  it('reads effort from the startup display name when model.effort is not yet populated', () => {
    const command = setupAgyStatusline({ wrapper, config })
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-agy-startup-effort-'))
    seedClaudeEffort(home, 'low')
    try {
      const res = spawnSync('/bin/sh', ['-c', command], {
        input: JSON.stringify({
          cwd: home,
          session_id: '',
          model: { id: 'Gemini 4 Neon (High)', display_name: 'Gemini 4 Neon (High)' },
          workspace: { current_dir: home, project_dir: home },
          version: '1.5.14',
          product: 'antigravity'
        }),
        encoding: 'utf8',
        env: isolatedEnv(home),
        timeout: 25_000
      })
      expect(res.status).toBe(0)
      expect(res.stdout).toMatch(/Gemini.4.Neon/)
      expect(res.stdout).toContain('high')
      expect(res.stdout).not.toContain('low')
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  }, 30_000)

  it('shows default instead of Claude Code’s effortLevel when an Antigravity model carries no normalizable effort', () => {
    const command = setupAgyStatusline({ wrapper, config })
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-agy-no-effort-'))
    seedClaudeEffort(home, 'max')
    try {
      for (const model of [
        { id: 'gemini-3.1-pro', display_name: 'Gemini 3.1 Pro' },
        { id: 'gemini-3.1-pro', display_name: 'Gemini 3.1 Pro', effort: 'thinking_high' }
      ]) {
        const res = spawnSync('/bin/sh', ['-c', command], {
          input: JSON.stringify({
            cwd: home,
            session_id: 'agy-no-effort-unit',
            model,
            workspace: { current_dir: home, project_dir: home },
            version: '1.5.14',
            product: 'antigravity'
          }),
          encoding: 'utf8',
          env: isolatedEnv(home),
          timeout: 25_000
        })
        expect(res.status).toBe(0)
        expect(res.stdout).toContain('default')
        expect(res.stdout).not.toContain('max')
      }
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  }, 60_000)

  it('still renders Antigravity’s statusline with exit 0 when the session’s working directory was removed', () => {
    const command = setupAgyStatusline({ wrapper, config })
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-agy-gone-home-'))
    const gone = folderToRemoveInAFreshParent('koloft-agy-gone-cwd-')
    seedClaudeEffort(home, 'low')
    const payload = JSON.stringify({
      cwd: gone,
      session_id: 'agy-gone-cwd-unit',
      model: { id: 'Gemini 4 Neon (High)', display_name: 'Gemini 4 Neon (High)', effort: 'xhigh' },
      workspace: { current_dir: gone, project_dir: gone },
      version: '1.5.14',
      product: 'antigravity'
    })
    try {
      const agyRes = spawnSync(
        '/bin/sh',
        ['-c', `cd "$1" && rmdir "$1" && ${command}`, '_', gone],
        {
          input: payload,
          encoding: 'utf8',
          env: isolatedEnv(home),
          timeout: 25_000
        }
      )
      expect(agyRes.status).toBe(0)
      expect(agyRes.stdout).toMatch(/Gemini.4.Neon/)
      expect(agyRes.stdout).toContain('xhigh')
      expect(agyRes.stdout).not.toContain('low')
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
      fs.rmSync(path.dirname(gone), { recursive: true, force: true })
    }
  }, 30_000)

  it('still renders Claude Code’s statusline with exit 0 when the session’s working directory and input cwd were removed', () => {
    const goneCc = folderToRemoveInAFreshParent('koloft-cc-gone-cwd-')
    const payload = JSON.stringify({
      ...JSON.parse(PAYLOAD),
      cwd: goneCc,
      workspace: { current_dir: goneCc, project_dir: goneCc, added_dirs: [] }
    })
    try {
      const ccRes = spawnSync(
        '/bin/sh',
        ['-c', 'cd "$1" && rmdir "$1" && exec "$2"', '_', goneCc, wrapper],
        {
          input: payload,
          encoding: 'utf8',
          env: { ...envOutsideATab(), COLUMNS: '120' },
          timeout: 25_000
        }
      )
      expect(ccRes.status).toBe(0)
      expect(ccRes.stdout).toMatch(/Opus.4\.8/)
    } finally {
      fs.rmSync(path.dirname(goneCc), { recursive: true, force: true })
    }
  }, 30_000)

  it('renders on a remote machine from the statusline folder Koloft ships there, both from an existing cwd and after cwd removal', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-agy-remote-sl-'))
    const dir = path.join(home, 'statusline')
    const bundleDir = path.join(__dirname, '..', '..', 'node_modules', 'ccstatusline', 'dist')
    fs.cpSync(bundleDir, dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}\n')
    fs.writeFileSync(path.join(dir, 'theme.json'), JSON.stringify(DEFAULT_THEME))
    fs.writeFileSync(path.join(dir, 'agy.cjs'), AGY_STATUSLINE_JS)
    fs.writeFileSync(path.join(dir, 'agy.sh'), agyStatuslineScript())
    const bin = path.join(home, '.koloft', 'node', 'bin')
    fs.mkdirSync(bin, { recursive: true })
    fs.symlinkSync(process.execPath, path.join(bin, 'node'))
    const costFile = path.join(home, 'agy-cost')
    fs.writeFileSync(costFile, '1.25')
    const gone = folderToRemoveInAFreshParent('koloft-agy-remote-gone-')
    const env = { HOME: home, PATH: '/usr/bin:/bin', COLUMNS: '120', [AGY_COST_ENV]: costFile }
    try {
      const alive = spawnSync('/bin/sh', [path.join(dir, 'agy.sh')], {
        input: JSON.stringify({
          cwd: home,
          session_id: 'agy-remote-statusline-unit',
          model: { id: 'gemini-3.1-pro', display_name: 'Gemini 3.1 Pro', effort: 'medium' },
          workspace: { current_dir: home, project_dir: home },
          version: '1.4.7'
        }),
        cwd: home,
        encoding: 'utf8',
        env,
        timeout: 25_000
      })
      expect(alive.status).toBe(0)
      expect(alive.stdout).toMatch(/Gemini.3\.1.Pro/)
      expect(alive.stdout).toContain('medium')
      expect(alive.stdout).toContain('$1.25')

      const removed = spawnSync(
        '/bin/sh',
        ['-c', 'cd "$1" && rmdir "$1" && exec /bin/sh "$2"', '_', gone, path.join(dir, 'agy.sh')],
        {
          input: JSON.stringify({
            cwd: gone,
            session_id: 'agy-remote-statusline-gone',
            model: { id: 'gemini-3.1-pro', display_name: 'Gemini 3.1 Pro', effort: 'high' },
            workspace: { current_dir: gone, project_dir: gone },
            version: '1.4.7'
          }),
          encoding: 'utf8',
          env,
          timeout: 25_000
        }
      )
      expect(removed.status).toBe(0)
      expect(removed.stdout).toMatch(/Gemini.3\.1.Pro/)
      expect(removed.stdout).toContain('high')
      expect(removed.stdout).toContain('$1.25')
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
      fs.rmSync(path.dirname(gone), { recursive: true, force: true })
    }
  }, 60_000)
})

describe('U-SL-1: remote statusline wrapper, run for real — a machine without node must still start its session', () => {
  let dir: string
  let home: string

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-remote-sl-'))
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-remote-home-'))
    fs.writeFileSync(path.join(dir, 'run.sh'), remoteWrapperScript(), { mode: 0o755 })
    fs.writeFileSync(path.join(dir, 'ccstatusline.js'), 'process.exit(0)\n')
    fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}')
    fs.writeFileSync(path.join(dir, 'theme.json'), JSON.stringify(DEFAULT_THEME))
  })
  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(home, { recursive: true, force: true })
  })

  const render = (): ReturnType<typeof spawnSync> =>
    spawnSync('/bin/bash', [path.join(dir, 'run.sh')], {
      input: PAYLOAD,
      encoding: 'utf8',
      env: { HOME: home, PATH: '/usr/bin:/bin', COLUMNS: '120' },
      timeout: 20_000
    })

  it('a machine with no node stays silent instead of failing the render', () => {
    const res = render()
    expect(res.status).toBe(0)
    expect(res.stdout).toBe('')
  })

  it('runs the packaged bundle with the packaged theme on the node it installed', () => {
    const bin = path.join(home, '.koloft', 'node', 'bin')
    fs.mkdirSync(bin, { recursive: true })
    const argvOut = path.join(home, 'argv.txt')
    fs.writeFileSync(
      path.join(bin, 'node'),
      `#!/bin/sh\ncat >/dev/null\nprintf '%s\\n' "$@" > '${argvOut}'\nexit 0\n`,
      { mode: 0o755 }
    )
    const res = render()
    expect(res.status).toBe(0)
    const argv = fs.readFileSync(argvOut, 'utf8').trim().split('\n')
    expect(argv).toEqual([
      path.join(dir, 'ccstatusline.js'),
      '--config',
      path.join(dir, 'theme.json')
    ])
  })
})
