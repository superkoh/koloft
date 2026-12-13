import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { koloftAssist } from '../../src/main/assist'
import { agyTokenFile, oneShotAgyHome } from '../../src/agents/agy/main/agyAccounts'
import type { AssistSetting, BackendId } from '../../src/shared/types'
import { DEFAULT_SETTINGS } from '../../src/shared/settingsOps'
import { EVERY_AGENTS_ONE_SHOT } from './helpers/agentOneShots'

function recordingBinary(name: string, reply: string): { bin: string; log: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-assist-'))
  const bin = path.join(dir, name)
  const log = path.join(dir, 'calls')
  const replyFile = path.join(dir, 'reply')
  fs.writeFileSync(replyFile, reply + '\n')
  fs.writeFileSync(
    bin,
    `#!/bin/sh\nprintf '%s\\n' "$@" > ${JSON.stringify(log + '.argv')}\n` +
      `cat > ${JSON.stringify(log + '.stdin')}\nprintf '%s\\n' "$CODEX_HOME" > ${JSON.stringify(log + '.home')}\n` +
      `cat ${JSON.stringify(replyFile)}\n`,
    { mode: 0o755 }
  )
  return { bin, log }
}

const nothingToCleanUp = (): void => {}

const codexAnswers = (text: string): string =>
  JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } })

const REAL_ONE_SHOTS = { oneShot: (backend: BackendId) => EVERY_AGENTS_ONE_SHOT[backend] }

const read = (file: string): string | null =>
  fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null

const JOB = {
  row: 'title' as const,
  system: 'You write short titles.',
  prompt: 'Task:\nfix the login crash'
}

const picksOf = (assist: AssistSetting) => () => ({
  assist,
  sessionMethods: DEFAULT_SETTINGS.sessionMethods,
  accounts: []
})

function assistWith(
  assist: AssistSetting,
  bins: Partial<Record<BackendId, string>>,
  off: BackendId[] = []
) {
  return koloftAssist({
    picks: picksOf(assist),
    enabled: (backend) => !off.includes(backend),
    ...REAL_ONE_SHOTS,
    target: async (backend) => {
      const binary = bins[backend]
      if (!binary) return null
      const env = backend === 'codex' ? { CODEX_HOME: '/homes/work' } : {}
      return { binary, env, done: nothingToCleanUp }
    },
    onThisAccount: async (_backend, asked) => asked
  })
}

describe('Koloft Assist', () => {
  it('runs with nothing chosen, on whichever tool has an account', async () => {
    const codex = recordingBinary('codex', codexAnswers('From Codex'))
    expect((await assistWith({}, { codex: codex.bin })(JOB))?.trim()).toBe('From Codex')
  })

  it('answers nothing when neither tool has a Koloft account to run on', async () => {
    expect(await assistWith({ backend: 'codex' }, {})(JOB)).toBeNull()
  })

  it('runs on the other tool when the chosen one has no usable account', async () => {
    const claude = recordingBinary('claude', 'From Claude')
    const reply = await assistWith({ backend: 'codex' }, { claude: claude.bin })(JOB)
    expect(reply?.trim()).toBe('From Claude')
  })

  it('runs on the next tool when making the chosen one’s target throws', async () => {
    const claude = recordingBinary('claude', 'From Claude')
    const reply = await koloftAssist({
      picks: picksOf({ backend: 'agy' }),
      enabled: () => true,
      ...REAL_ONE_SHOTS,
      target: async (backend) => {
        if (backend === 'agy') throw new Error('ENOSPC: no space left on device, mkdtemp')
        if (backend === 'claude') return { binary: claude.bin, env: {}, done: nothingToCleanUp }
        return null
      },
      onThisAccount: async (_backend, asked) => asked
    })(JOB)
    expect(reply?.trim()).toBe('From Claude')
  })

  it('never runs the next tool of a job cancelled while the target that throws was being made', async () => {
    const claude = recordingBinary('claude', 'From Claude')
    const cancel = new AbortController()
    const reply = await koloftAssist({
      picks: picksOf({ backend: 'agy' }),
      enabled: () => true,
      ...REAL_ONE_SHOTS,
      target: async (backend) => {
        if (backend === 'agy') {
          cancel.abort()
          throw new Error('ENOSPC: no space left on device, mkdtemp')
        }
        return backend === 'claude' ? { binary: claude.bin, env: {}, done: nothingToCleanUp } : null
      },
      onThisAccount: async (_backend, asked) => asked
    })({ ...JOB, signal: cancel.signal })
    expect(reply).toBeNull()
    expect(read(claude.log + '.argv')).toBeNull()
  })

  it('never runs a tool turned off in Settings ▸ Sessions, even when it is the chosen one', async () => {
    const codex = recordingBinary('codex', codexAnswers('From Codex'))
    const claude = recordingBinary('claude', 'From Claude')
    const reply = await assistWith({ backend: 'codex' }, { codex: codex.bin, claude: claude.bin }, [
      'codex'
    ])(JOB)
    expect(reply?.trim()).toBe('From Claude')
    expect(read(codex.log + '.argv')).toBeNull()
  })

  // CC§9
  it('on Claude, runs one Haiku print with the job’s system prompt and no tools, the prompt on stdin', async () => {
    const claude = recordingBinary('claude', 'Fix Login Crash')
    const reply = await assistWith({ backend: 'claude' }, { claude: claude.bin })(JOB)
    expect(reply?.trim()).toBe('Fix Login Crash')
    const argv = read(claude.log + '.argv')!.split('\n')
    expect(argv.slice(0, 3)).toEqual(['-p', '--model', 'haiku'])
    expect(argv[argv.indexOf('--system-prompt') + 1]).toBe(JOB.system)
    expect(read(claude.log + '.stdin')).toBe(JOB.prompt)
  })

  // CC§41
  it('on Claude, has the run fall back by itself to the model every account takes when the picked one is busy, and names none when it already runs on that one', async () => {
    const argvOf = async (row: 'title' | 'route'): Promise<string[]> => {
      const claude = recordingBinary('claude', 'ACT')
      await assistWith({ backend: 'claude' }, { claude: claude.bin })({ ...JOB, row })
      return read(claude.log + '.argv')!.split('\n')
    }
    const route = await argvOf('route')
    expect(route[route.indexOf('--model') + 1]).toBe('sonnet')
    expect(route[route.indexOf('--fallback-model') + 1]).toBe('haiku')
    const title = await argvOf('title')
    expect(title[title.indexOf('--model') + 1]).toBe('haiku')
    expect(title).not.toContain('--fallback-model')
  })

  // CODEX§15 CODEX§43
  it('on Codex, runs one throwaway gpt-6-luna exec at low effort with no approvals in the picked account’s home, the system text ahead of the prompt on stdin, and answers with its last message', async () => {
    const codex = recordingBinary(
      'codex',
      [
        JSON.stringify({ type: 'thread.started', thread_id: 't' }),
        codexAnswers('Thinking it over'),
        codexAnswers('Fix Login Crash'),
        JSON.stringify({ type: 'turn.completed' })
      ].join('\n')
    )
    const reply = await assistWith({ backend: 'codex' }, { codex: codex.bin })(JOB)
    expect(reply).toBe('Fix Login Crash')
    const argv = read(codex.log + '.argv')!
      .trim()
      .split('\n')
    expect(argv.slice(0, 2)).toEqual(['exec', '--json'])
    expect(argv).toContain('--ephemeral')
    expect(argv[argv.indexOf('-m') + 1]).toBe('gpt-6-luna')
    const settings = argv.flatMap((a, i) => (argv[i - 1] === '-c' ? [a] : []))
    expect(settings).toContain('model_reasoning_effort="low"')
    expect(settings).toContain('approval_policy="never"')
    expect(argv[argv.length - 1]).toBe('-')
    expect(read(codex.log + '.stdin')).toBe(`${JOB.system}\n\n${JOB.prompt}`)
    expect(read(codex.log + '.home')?.trim()).toBe('/homes/work')
  })

  it('runs a job on the model and effort its row picked, and on the row’s own tool', async () => {
    const claude = recordingBinary('claude', 'NEWS')
    const codex = recordingBinary('codex', codexAnswers('NEWS'))
    await assistWith(
      { backend: 'codex', rows: { route: { backend: 'claude', model: 'opus', effort: 'high' } } },
      { claude: claude.bin, codex: codex.bin }
    )({ ...JOB, row: 'route' })
    expect(
      read(claude.log + '.argv')!
        .split('\n')
        .slice(0, 5)
    ).toEqual(['-p', '--model', 'opus', '--effort', 'high'])
    expect(read(codex.log + '.argv')).toBeNull()
  })

  // AGY§23
  it('asks for the account to run on with the model the job will run, so an account with room for that model only is still found', async () => {
    const claude = recordingBinary('claude', 'NEWS')
    const asked: [BackendId, string | undefined][] = []
    await koloftAssist({
      picks: picksOf({ rows: { route: { backend: 'claude', model: 'opus', effort: 'high' } } }),
      enabled: () => true,
      ...REAL_ONE_SHOTS,
      target: async (backend, model) => {
        asked.push([backend, model])
        return backend === 'claude' ? { binary: claude.bin, env: {}, done: nothingToCleanUp } : null
      },
      onThisAccount: async (_backend, picked) => picked
    })({ ...JOB, row: 'route' })
    expect(asked[0]).toEqual(['claude', 'opus'])
  })

  // AGY§21
  it('runs a job on the model its account has in place of the picked one, without the thinking level that model does not take', async () => {
    const agy = recordingBinary('agy', JSON.stringify({ status: 'SUCCESS', response: 'NEWS' }))
    const reply = await koloftAssist({
      picks: picksOf({
        backend: 'agy',
        rows: { route: { backend: 'agy', model: 'gemini-4-neon', effort: 'xhigh' } }
      }),
      enabled: () => true,
      ...REAL_ONE_SHOTS,
      target: async () => ({ binary: agy.bin, env: {}, done: nothingToCleanUp }),
      onThisAccount: async () => ({ model: 'gemini-4-argon' })
    })({ ...JOB, row: 'route' })
    expect(reply).toBe('NEWS')
    const argv = read(agy.log + '.argv')!
      .trim()
      .split('\n')
    expect(argv.slice(argv.indexOf('json') + 1)).toEqual(['--model', 'gemini-4-argon'])
  })

  it('removes the throwaway folder, and the copy of the sign-in token in it, of a job cancelled while its target was being made', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-assist-cancelled-'))
    const home = path.join(root, 'agy-homes', 'work')
    fs.mkdirSync(path.dirname(agyTokenFile(home)), { recursive: true })
    fs.writeFileSync(agyTokenFile(home), 'made-up token', { mode: 0o600 })
    const agy = recordingBinary('agy', JSON.stringify({ status: 'SUCCESS', response: 'NEWS' }))
    const cancel = new AbortController()
    let shotDir = ''
    const reply = await koloftAssist({
      picks: picksOf({ backend: 'agy' }),
      enabled: () => true,
      ...REAL_ONE_SHOTS,
      target: async () => {
        const shot = oneShotAgyHome(home, path.join(root, 'agy-one-shots'), false)
        shotDir = shot.dir
        cancel.abort()
        return { binary: agy.bin, env: {}, args: [`--gemini_dir=${shot.dir}`], done: shot.done }
      },
      onThisAccount: async (_backend, asked) => asked
    })({ ...JOB, signal: cancel.signal })
    expect(reply).toBeNull()
    expect(read(agy.log + '.argv')).toBeNull()
    await vi.waitFor(() => expect(fs.existsSync(shotDir)).toBe(false))
  })

  it('counts the wait for the account’s models toward the job’s time limit', async () => {
    const LIMIT_MS = 1000
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-assist-wait-'))
    const bin = path.join(dir, 'claude')
    fs.writeFileSync(
      bin,
      `#!/bin/sh\ncat > /dev/null\nsleep ${(0.6 * LIMIT_MS) / 1000}\necho ok\n`,
      {
        mode: 0o755
      }
    )
    vi.resetModules()
    process.env.KOLOFT_ASSIST_TIMEOUT_MS = String(LIMIT_MS)
    try {
      const { koloftAssist: fresh } = await import('../../src/main/assist')
      const answerAfterWaiting = (waitMs: number): Promise<string | null> =>
        fresh({
          picks: picksOf({ backend: 'claude' }),
          enabled: () => true,
          ...REAL_ONE_SHOTS,
          target: async () => ({ binary: bin, env: {}, done: nothingToCleanUp }),
          onThisAccount: (_backend, asked) =>
            new Promise((done) => setTimeout(() => done(asked), waitMs))
        })(JOB)
      expect((await answerAfterWaiting(0))?.trim()).toBe('ok')
      expect(await answerAfterWaiting(0.7 * LIMIT_MS)).toBeNull()
    } finally {
      delete process.env.KOLOFT_ASSIST_TIMEOUT_MS
    }
  })

  describe('a model the account does not take', () => {
    function codexWithout(model: string): { bin: string; models: () => string[] } {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-assist-refused-'))
      const bin = path.join(dir, 'codex')
      const asked = path.join(dir, 'asked')
      fs.writeFileSync(
        bin,
        `#!/bin/sh\ncat > /dev/null\nprintf '%s\\n' "$*" >> ${JSON.stringify(asked)}\n` +
          `case "$*" in *${model}*) echo "ERROR: The '${model}' model is not supported when using Codex with a ChatGPT account." >&2; exit 1 ;; esac\necho '${codexAnswers('ACT')}'\n`,
        { mode: 0o755 }
      )
      return {
        bin,
        models: () =>
          (read(asked) ?? '')
            .trim()
            .split('\n')
            .map((argv) => argv.match(/-m (\S+)/)?.[1] ?? '')
      }
    }

    // CODEX§15
    it('runs once more on the model every account takes, when the refused one came from Koloft’s own table', async () => {
      const codex = codexWithout('gpt-6.1-sol')
      const reply = await assistWith(
        { backend: 'codex' },
        { codex: codex.bin }
      )({
        ...JOB,
        row: 'route'
      })
      expect(reply?.trim()).toBe('ACT')
      expect(codex.models()).toEqual(['gpt-6.1-sol', 'gpt-6-luna'])
    })

    // AGY§21
    it('on Antigravity, which names no model that every account takes, runs once more with no model named', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-assist-refused-'))
      const bin = path.join(dir, 'agy')
      const runs = path.join(dir, 'runs')
      fs.writeFileSync(
        bin,
        `#!/bin/sh\ncase "$*" in *--model*) echo "named a model" >> ${JSON.stringify(runs)}; echo "invalid model selection" >&2; exit 1 ;; esac\n` +
          `echo "named none" >> ${JSON.stringify(runs)}\necho '{"status":"SUCCESS","response":"ACT"}'\n`,
        { mode: 0o755 }
      )
      const reply = await assistWith({ backend: 'agy' }, { agy: bin })(JOB)
      expect(reply).toBe('ACT')
      expect(read(runs)?.trim().split('\n')).toEqual(['named a model', 'named none'])
    })

    it('does not run again after a failure that is not about the model', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-assist-auth-'))
      const bin = path.join(dir, 'codex')
      const runs = path.join(dir, 'runs')
      fs.writeFileSync(
        bin,
        `#!/bin/sh\ncat > /dev/null\necho x >> ${JSON.stringify(runs)}\necho "ERROR: not signed in" >&2\nexit 1\n`,
        { mode: 0o755 }
      )
      const reply = await assistWith({ backend: 'codex' }, { codex: bin })({ ...JOB, row: 'route' })
      expect(reply).toBeNull()
      expect(read(runs)?.trim().split('\n')).toHaveLength(1)
    })

    it('answers nothing, with no second run, when the owner picked that model', async () => {
      const codex = codexWithout('gpt-6-astra')
      const reply = await assistWith(
        { backend: 'codex', rows: { route: { backend: 'codex', model: 'gpt-6-astra' } } },
        { codex: codex.bin }
      )({ ...JOB, row: 'route' })
      expect(reply).toBeNull()
      expect(codex.models()).toEqual(['gpt-6-astra'])
    })
  })

  // CODEX§43
  describe('a Codex model at capacity', () => {
    const SAYS_AT_CAPACITY = JSON.stringify({
      type: 'error',
      message: 'Reconnecting... 1/5 (Selected model is at capacity. Please try a different model.)'
    })

    function codexWithBusy(models: string[]): { bin: string; models: () => string[] } {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-assist-busy-'))
      const bin = path.join(dir, 'codex')
      const asked = path.join(dir, 'asked')
      const busy = models.map((m) => `*" ${m} "*`).join('|')
      fs.writeFileSync(
        bin,
        `#!/bin/sh\ncat > /dev/null\nprintf '%s\\n' "$*" >> ${JSON.stringify(asked)}\n` +
          `case " $* " in ${busy}) echo '${SAYS_AT_CAPACITY}'; exec sleep 30 ;; esac\n` +
          `echo '${codexAnswers('ACT')}'\n`,
        { mode: 0o755 }
      )
      return {
        bin,
        models: () =>
          (read(asked) ?? '')
            .trim()
            .split('\n')
            .map((argv) => argv.match(/-m (\S+)/)?.[1] ?? '')
      }
    }

    it('stops the run as soon as it says so and runs once more on the model every account takes', async () => {
      const codex = codexWithBusy(['gpt-6.1-sol'])
      const started = Date.now()
      const reply = await assistWith(
        { backend: 'codex' },
        { codex: codex.bin }
      )({
        ...JOB,
        row: 'route'
      })
      expect(reply).toBe('ACT')
      expect(codex.models()).toEqual(['gpt-6.1-sol', 'gpt-6-luna'])
      expect(Date.now() - started).toBeLessThan(5_000)
    })

    it('runs once more on the model every account takes even when the owner picked the busy one', async () => {
      const codex = codexWithBusy(['gpt-6-astra'])
      const reply = await assistWith(
        { backend: 'codex', rows: { route: { backend: 'codex', model: 'gpt-6-astra' } } },
        { codex: codex.bin }
      )({ ...JOB, row: 'route' })
      expect(reply).toBe('ACT')
      expect(codex.models()).toEqual(['gpt-6-astra', 'gpt-6-luna'])
    })

    it('takes an answer that only quotes the words', async () => {
      const codex = recordingBinary(
        'codex',
        codexAnswers('Codex said: Selected model is at capacity. Please try a different model.')
      )
      const reply = await assistWith(
        { backend: 'codex' },
        { codex: codex.bin }
      )({
        ...JOB,
        row: 'route'
      })
      expect(reply).toBe('Codex said: Selected model is at capacity. Please try a different model.')
    })

    it('runs only once more when the model every account takes is at capacity too', async () => {
      const codex = codexWithBusy(['gpt-6.1-sol', 'gpt-6-luna'])
      const reply = await assistWith(
        { backend: 'codex' },
        { codex: codex.bin }
      )({
        ...JOB,
        row: 'route'
      })
      expect(reply).toBeNull()
      expect(codex.models()).toEqual(['gpt-6.1-sol', 'gpt-6-luna'])
    })

    it('answers nothing at once, with no second run, when the busy model is already the one every account takes', async () => {
      const codex = codexWithBusy(['gpt-6-luna'])
      const started = Date.now()
      expect(await assistWith({ backend: 'codex' }, { codex: codex.bin })(JOB)).toBeNull()
      expect(codex.models()).toEqual(['gpt-6-luna'])
      expect(Date.now() - started).toBeLessThan(5_000)
    })
  })

  // AGY§39
  describe('an Antigravity model at capacity', () => {
    const SAYS_AT_CAPACITY = JSON.stringify({
      conversation_id: 'c',
      status: 'ERROR',
      response: '',
      error:
        'agent executor error: generating and executing: Error 429, Message: No capacity available for model gemini-4-hydrogen on the server, Status: RESOURCE_EXHAUSTED, Details: [map[@type:type.googleapis.com/google.rpc.ErrorInfo domain:cloudcode-pa.googleapis.com metadata:map[model:gemini-4-hydrogen] reason:MODEL_CAPACITY_EXHAUSTED]]',
      finished_reason: 'error'
    })

    function agyAnswering(
      whenModelNamed: string,
      exitCode: number
    ): { bin: string; runs: () => string[] } {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-assist-busy-'))
      const bin = path.join(dir, 'agy')
      const runs = path.join(dir, 'runs')
      const busy = path.join(dir, 'busy')
      fs.writeFileSync(busy, whenModelNamed + '\n')
      fs.writeFileSync(
        bin,
        `#!/bin/sh\ncase "$*" in *--model*) echo "named a model" >> ${JSON.stringify(runs)}; cat ${JSON.stringify(busy)}; exit ${exitCode} ;; esac\n` +
          `echo "named none" >> ${JSON.stringify(runs)}\necho '{"status":"SUCCESS","response":"ACT"}'\n`,
        { mode: 0o755 }
      )
      return { bin, runs: () => (read(runs) ?? '').trim().split('\n') }
    }

    it('runs once more with no model named, as soon as its model is said to be at capacity', async () => {
      const agy = agyAnswering(SAYS_AT_CAPACITY, 3)
      const reply = await assistWith({ backend: 'agy' }, { agy: agy.bin })(JOB)
      expect(reply).toBe('ACT')
      expect(agy.runs()).toEqual(['named a model', 'named none'])
    })

    it('takes an answer that only quotes the words', async () => {
      const quoted = 'It said reason:MODEL_CAPACITY_EXHAUSTED'
      const agy = agyAnswering(
        JSON.stringify({ conversation_id: 'c', status: 'SUCCESS', response: quoted }),
        0
      )
      const reply = await assistWith({ backend: 'agy' }, { agy: agy.bin })(JOB)
      expect(reply).toBe(quoted)
      expect(agy.runs()).toEqual(['named a model'])
    })
  })

  describe('a Codex one-shot that is late', () => {
    const LIMIT_MS = 1000

    function codexThatAnswersOnTry(answers: string[]): { bin: string; tries: () => number } {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-assist-late-'))
      const bin = path.join(dir, 'codex')
      const count = path.join(dir, 'tries')
      const cases = answers.map((step, i) => `  ${i + 1}) ${step} ;;`).join('\n')
      fs.writeFileSync(
        bin,
        `#!/bin/sh\ncount_tries() { wc -l < ${JSON.stringify(count)} | tr -d ' '; }\n` +
          `cat > /dev/null\necho x >> ${JSON.stringify(count)}\n` +
          `n=$(count_tries)\ncase "$n" in\n${cases}\nesac\n`,
        { mode: 0o755 }
      )
      return { bin, tries: () => read(count)?.trim().split('\n').length ?? 0 }
    }

    async function lateAssist(codex: string) {
      vi.resetModules()
      process.env.KOLOFT_ASSIST_TIMEOUT_MS = String(LIMIT_MS)
      try {
        const { koloftAssist: fresh } = await import('../../src/main/assist')
        return fresh({
          picks: picksOf({
            backend: 'codex',
            rows: { title: { backend: 'codex', model: 'gpt-6-luna' } }
          }),
          enabled: () => true,
          ...REAL_ONE_SHOTS,
          target: async () => ({ binary: codex, env: {}, done: nothingToCleanUp }),
          onThisAccount: async (_backend, asked) => asked
        })
      } finally {
        delete process.env.KOLOFT_ASSIST_TIMEOUT_MS
      }
    }

    // CODEX§15
    it('starts a second try at the time limit and answers with whichever comes back first', async () => {
      const codex = codexThatAnswersOnTry([
        'exec sleep 30',
        `echo '${codexAnswers('From the second try')}'`
      ])
      const reply = await (await lateAssist(codex.bin))(JOB)
      expect(reply?.trim()).toBe('From the second try')
      expect(codex.tries()).toBe(2)
    })

    it('still takes the first try’s answer when it comes in after the second try started', async () => {
      const codex = codexThatAnswersOnTry([
        `until [ "$(count_tries)" -ge 2 ]; do sleep 0.05; done; sleep ${(0.4 * LIMIT_MS) / 1000}; echo '${codexAnswers('From the first try')}'`,
        'exec sleep 30'
      ])
      const reply = await (await lateAssist(codex.bin))(JOB)
      expect(reply?.trim()).toBe('From the first try')
      expect(codex.tries()).toBe(2)
    })

    it('does not try again when the first try fails before the time limit', async () => {
      const codex = codexThatAnswersOnTry([
        'exit 1',
        `echo '${codexAnswers('From the second try')}'`
      ])
      expect(await (await lateAssist(codex.bin))(JOB)).toBeNull()
      expect(codex.tries()).toBe(1)
    })
  })
})
