import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveCodexRuntime } from '../../src/agents/codex/main/codexRuntime'
import { PtyManager } from '../../src/main/ptyManager'
import { CODEX_TAB_ENV } from '../../src/agents/codex/main/codexSessions'
import { MIN_CODEX_VERSION } from '../../src/agents/codex/shared/codexMinimum'
import { FakeTerminals } from './helpers/fakeTerminals'

let directory: string
let binary: string
let environment: NodeJS.ProcessEnv

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-codex-runtime-'))
  const bin = path.join(directory, 'bin')
  fs.mkdirSync(bin)
  binary = path.join(bin, 'codex')
  fs.writeFileSync(binary, `#!/bin/sh\nprintf "codex-cli ${MIN_CODEX_VERSION}\\n"\n`, {
    mode: 0o700
  })
  environment = {
    PATH: '/usr/bin:/bin',
    SHELL: '/bin/zsh',
    ZDOTDIR: directory,
    CODEX_THREAD_ID: 'parent-thread',
    CODEX_CUSTOM_OPTION: 'normal-config',
    OPENAI_API_KEY: 'inherited-fixture-key'
  }
  fs.writeFileSync(
    path.join(directory, '.zprofile'),
    'printf "profile banner\\n"\nexport CODEX_HOME="$ZDOTDIR/codex home"\n'
  )
  fs.writeFileSync(
    path.join(directory, '.zshrc'),
    'printf "interactive banner\\n"\nexport PATH="$ZDOTDIR/bin:$PATH"\nexport OPENAI_API_KEY="profile-fixture-key"\nexport NORMAL_MULTILINE="first\nsecond=part"\n'
  )
})

afterEach(() => {
  fs.rmSync(directory, { recursive: true, force: true })
})

describe('Codex shell runtime', () => {
  it('loads login and interactive configuration while excluding profile noise and runtime markers', async () => {
    const runtime = await resolveCodexRuntime({ env: environment })
    expect(runtime.binary).toBe(binary)
    expect(runtime.version).toBe(MIN_CODEX_VERSION)
    expect(runtime.env.CODEX_HOME).toBe(path.join(directory, 'codex home'))
    expect(runtime.env.OPENAI_API_KEY).toBe('profile-fixture-key')
    expect(runtime.env.CODEX_CUSTOM_OPTION).toBe('normal-config')
    expect(runtime.env.NORMAL_MULTILINE).toBe('first\nsecond=part')
    expect(runtime.env.CODEX_THREAD_ID).toBeUndefined()
  })

  it('does not resurrect an inherited credential explicitly unset by the user profile', async () => {
    fs.appendFileSync(path.join(directory, '.zshrc'), '\nunset OPENAI_API_KEY\n')
    const runtime = await resolveCodexRuntime({ env: environment })
    expect(runtime.env.OPENAI_API_KEY).toBeUndefined()
  })

  it('returns static errors without profile stdout, stderr, or credentials', async () => {
    fs.writeFileSync(
      path.join(directory, '.zshrc'),
      'printf "fixture-private-stdout\\n"\nprintf "fixture-private-stderr\\n" >&2\nexit 42\n'
    )
    let failure: unknown
    try {
      await resolveCodexRuntime({ env: environment })
    } catch (error) {
      failure = error
    }
    expect(failure).toBeInstanceOf(Error)
    expect(String(failure)).not.toContain('fixture-private')
    expect(Object.keys(failure as object)).toEqual([])
  })

  it('uses the guarded fixture binary without executing profiles', async () => {
    fs.writeFileSync(path.join(directory, '.zshrc'), 'exit 42\n')
    const runtime = await resolveCodexRuntime({
      env: { ...environment, KOLOFT_TEST_BACKGROUND: '1', KOLOFT_CODEX_CMD: binary },
      shell: '/missing-shell'
    })
    expect(runtime.binary).toBe(binary)
    expect(runtime.env.OPENAI_API_KEY).toBe('inherited-fixture-key')
    expect(runtime.env.KOLOFT_CODEX_CMD).toBeUndefined()
  })

  it('does not expose invalid version output in user-facing errors', async () => {
    fs.writeFileSync(binary, '#!/bin/sh\nprintf "fixture-private-version-output\\n"\n', {
      mode: 0o700
    })
    await expect(resolveCodexRuntime({ env: environment })).rejects.toThrow('did not report')
    await expect(resolveCodexRuntime({ env: environment })).rejects.not.toThrow('fixture-private')
  })

  it.each([
    { printed: MIN_CODEX_VERSION, verified: true },
    { printed: '0.163.2', verified: true },
    { printed: '0.166.4', verified: true },
    { printed: '0.167.0', verified: true },
    { printed: '0.167.4', verified: true },
    { printed: '0.168.0', verified: true },
    { printed: '0.168.3', verified: true },
    { printed: '0.169.0', verified: true },
    { printed: '0.169.2', verified: true },
    { printed: '0.170.0', verified: true },
    { printed: '0.171.0', verified: true },
    { printed: '0.172.0', verified: true },
    { printed: '0.173.0', verified: true },
    { printed: '0.174.0', verified: true },
    { printed: '0.180.0', verified: true },
    { printed: '0.180.4', verified: true },
    { printed: '0.181.0', verified: false },
    { printed: '1.0.0', verified: false }
  ])(
    'counts Codex $printed as tested only up to the last rechecked line, whatever the minimum (verified $verified)',
    async ({ printed, verified }) => {
      fs.writeFileSync(binary, `#!/bin/sh\nprintf "codex-cli ${printed}\\n"\n`, { mode: 0o700 })
      const runtime = await resolveCodexRuntime({ env: environment })
      expect(runtime).toMatchObject({ version: printed, verified })
    }
  )

  it('passes the same resolved user configuration to the native PTY without Claude integration', async () => {
    const runtime = await resolveCodexRuntime({ env: environment })
    const terminals = new FakeTerminals()
    const manager = new PtyManager(terminals)
    manager.shimDir = '/must-not-prepend'
    manager.regDir = '/must-not-register'
    manager.pickDir = '/must-not-pick'
    manager.cdpDir = '/must-not-browse'
    manager.create({
      kind: 'codex',
      ...CODEX_TAB_ENV,
      cwd: directory,
      executable: runtime.binary,
      argv: ['--remote', 'unix:///test/socket'],
      processEnv: runtime.env
    })
    const { file, args, env } = terminals.last.asked
    expect(file).toBe(binary)
    expect(args).toEqual(['--remote', 'unix:///test/socket'])
    expect(env.PATH).toBe(runtime.env.PATH)
    expect(env.CODEX_HOME).toBe(runtime.env.CODEX_HOME)
    expect(env.CODEX_CUSTOM_OPTION).toBe('normal-config')
    expect(env.OPENAI_API_KEY).toBe('profile-fixture-key')
    expect(Object.keys(env).some((key) => key.startsWith('KOLOFT_'))).toBe(false)
    expect(env.CODEX_THREAD_ID).toBeUndefined()
  })
})
