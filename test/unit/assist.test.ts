import fs from 'node:fs'
import path from 'node:path'
import { format } from 'node:util'
import { describe, expect, it, vi } from 'vitest'
import { tempFolderGoneAfterTheTest } from './helpers/tempFolder'
import { koloftAssist, type AssistDeps } from '../../src/main/assist'
import { lineScorer } from '../../src/main/inboxLine'
import {
  AGENT_WITH_NO_TOOLS,
  agyTokenFile,
  oneShotAgyHome
} from '../../src/agents/agy/main/agyAccounts'
import type { BackendId } from '../../src/shared/types'
import { EVERY_AGENTS_ONE_SHOT } from './helpers/agentOneShots'
import { everyAccountHasTheJobsModel } from './helpers/assistModels'

function recordingBinary(name: string, reply: string): { bin: string; log: string } {
  const dir = tempFolderGoneAfterTheTest('koloft-assist-')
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

function assistWith(bins: Partial<Record<BackendId, string>>, off: BackendId[] = []) {
  return koloftAssist({
    enabled: (backend) => !off.includes(backend),
    ...REAL_ONE_SHOTS,
    modelFor: everyAccountHasTheJobsModel,
    target: async (backend, model) => {
      const binary = bins[backend]
      if (!binary) return null
      const env = backend === 'codex' ? { CODEX_HOME: '/homes/work' } : {}
      return { binary, env, model, done: nothingToCleanUp }
    }
  })
}

const AGY_ANSWERS = (text: string): string => JSON.stringify({ status: 'SUCCESS', response: text })

const ran = (log: string): boolean => read(log + '.argv') !== null

async function withAssistTimeout<T>(
  ms: number,
  use: (fresh: typeof koloftAssist) => T
): Promise<T> {
  vi.resetModules()
  process.env.KOLOFT_ASSIST_TIMEOUT_MS = String(ms)
  try {
    const { koloftAssist: fresh } = await import('../../src/main/assist')
    return use(fresh)
  } finally {
    delete process.env.KOLOFT_ASSIST_TIMEOUT_MS
  }
}

describe('Koloft Assist', () => {
  it('runs on Claude, then Codex, then Antigravity: the first agent that is on and has an account answers, and the ones after it never run', async () => {
    const claude = recordingBinary('claude', 'From Claude')
    const codex = recordingBinary('codex', codexAnswers('From Codex'))
    const agy = recordingBinary('agy', AGY_ANSWERS('From Antigravity'))
    expect(
      (await assistWith({ claude: claude.bin, codex: codex.bin, agy: agy.bin })(JOB))?.trim()
    ).toBe('From Claude')
    expect([ran(codex.log), ran(agy.log)]).toEqual([false, false])
    expect((await assistWith({ codex: codex.bin, agy: agy.bin })(JOB))?.trim()).toBe('From Codex')
    expect(ran(agy.log)).toBe(false)
    expect(await assistWith({ agy: agy.bin })(JOB)).toBe('From Antigravity')
  })

  it('answers nothing when no agent has a Koloft account to run on', async () => {
    expect(await assistWith({})(JOB)).toBeNull()
  })

  it('runs on the next agent when making one’s target throws', async () => {
    const codex = recordingBinary('codex', codexAnswers('From Codex'))
    const reply = await koloftAssist({
      enabled: () => true,
      ...REAL_ONE_SHOTS,
      modelFor: everyAccountHasTheJobsModel,
      target: async (backend, model) => {
        if (backend === 'claude') throw new Error('ENOSPC: no space left on device, mkdtemp')
        if (backend === 'codex')
          return { binary: codex.bin, env: {}, model, done: nothingToCleanUp }
        return null
      }
    })(JOB)
    expect(reply?.trim()).toBe('From Codex')
  })

  it('never runs the next agent of a job cancelled while the target that throws was being made', async () => {
    const codex = recordingBinary('codex', codexAnswers('From Codex'))
    const cancel = new AbortController()
    const reply = await koloftAssist({
      enabled: () => true,
      ...REAL_ONE_SHOTS,
      modelFor: everyAccountHasTheJobsModel,
      target: async (backend, model) => {
        if (backend === 'claude') {
          cancel.abort()
          throw new Error('ENOSPC: no space left on device, mkdtemp')
        }
        return backend === 'codex'
          ? { binary: codex.bin, env: {}, model, done: nothingToCleanUp }
          : null
      }
    })({ ...JOB, signal: cancel.signal })
    expect(reply).toBeNull()
    expect(ran(codex.log)).toBe(false)
  })

  it('never runs an agent turned off in Settings ▸ Sessions', async () => {
    const codex = recordingBinary('codex', codexAnswers('From Codex'))
    const claude = recordingBinary('claude', 'From Claude')
    const reply = await assistWith({ codex: codex.bin, claude: claude.bin }, ['claude'])(JOB)
    expect(reply?.trim()).toBe('From Codex')
    expect(ran(claude.log)).toBe(false)
  })

  it('runs on the next agent when a run fails, without running the failed agent again', async () => {
    const dir = tempFolderGoneAfterTheTest('koloft-assist-fails-')
    const claude = path.join(dir, 'claude')
    const runs = path.join(dir, 'runs')
    fs.writeFileSync(
      claude,
      `#!/bin/sh\ncat > /dev/null\necho x >> ${JSON.stringify(runs)}\necho "There's an issue with the selected model (haiku)." >&2\nexit 1\n`,
      { mode: 0o755 }
    )
    const codex = recordingBinary('codex', codexAnswers('From Codex'))
    const reply = await assistWith({ claude, codex: codex.bin })(JOB)
    expect(reply?.trim()).toBe('From Codex')
    expect(read(runs)?.trim().split('\n')).toHaveLength(1)
  })

  it.each([
    { stream: 'standard output', redirect: '' },
    { stream: 'standard error', redirect: ' >&2' }
  ])(
    'logs why a run failed when the tool gave the reason only on $stream',
    async ({ redirect }) => {
      const REASON = 'authentication failed or timed out'
      const says = JSON.stringify({
        conversation_id: '',
        status: 'ERROR',
        response: '',
        error: REASON
      })
      const agy = path.join(tempFolderGoneAfterTheTest('koloft-assist-reason-'), 'agy')
      fs.writeFileSync(agy, `#!/bin/sh\ncat > /dev/null\necho '${says}'${redirect}\nexit 1\n`, {
        mode: 0o755
      })
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        expect(await assistWith({ agy })(JOB)).toBeNull()
        const failures = logged.mock.calls
          .map((args) => format(...args))
          .filter((line) => line.startsWith('[koloft] Assist one-shot failed:'))
        expect(failures).toEqual([expect.stringContaining(REASON)])
      } finally {
        logged.mockRestore()
      }
    }
  )

  it('runs on the next agent when a run ends fine but holds no answer', async () => {
    const codex = recordingBinary('codex', 'nothing but chatter')
    const agy = recordingBinary('agy', AGY_ANSWERS('From Antigravity'))
    const reply = await assistWith({ codex: codex.bin, agy: agy.bin })(JOB)
    expect(reply).toBe('From Antigravity')
    expect(ran(codex.log)).toBe(true)
  })

  it('runs on the next agent when no account of an agent has its small-job model, never asking that agent for a target', async () => {
    const codex = recordingBinary('codex', codexAnswers('From Codex'))
    const targets: BackendId[] = []
    const reply = await koloftAssist({
      enabled: () => true,
      ...REAL_ONE_SHOTS,
      modelFor: async (backend, table) =>
        backend === 'claude' ? null : everyAccountHasTheJobsModel(backend, table),
      target: async (backend, model) => {
        targets.push(backend)
        return { binary: codex.bin, env: {}, model, done: nothingToCleanUp }
      }
    })(JOB)
    expect(reply?.trim()).toBe('From Codex')
    expect(targets).toEqual(['codex'])
  })

  it('calls no AI when no agent’s accounts have its small-job model, so the job goes its way without AI', async () => {
    const targets: BackendId[] = []
    const reply = await koloftAssist({
      enabled: () => true,
      ...REAL_ONE_SHOTS,
      modelFor: async () => null,
      target: async (backend) => {
        targets.push(backend)
        return null
      }
    })(JOB)
    expect(reply).toBeNull()
    expect(targets).toEqual([])
  })

  // CC§9 CODEX§15 AGY§21
  it('checks each agent’s own small-job model for the job on its accounts, then asks for an account to run on with the model found and the accounts that list it', async () => {
    const checked: unknown[] = []
    const asked: unknown[] = []
    const onAccounts = { work: 'gemini-4.1-hydrogen' }
    await koloftAssist({
      enabled: () => true,
      ...REAL_ONE_SHOTS,
      modelFor: async (backend, table) => {
        checked.push([backend, table])
        return backend === 'agy'
          ? { ok: true, pick: { model: 'gemini-4.1-hydrogen', effort: 'low' }, onAccounts }
          : null
      },
      target: async (backend, model, on) => {
        asked.push([backend, model, on])
        return null
      }
    })({ ...JOB, row: 'route' })
    expect(checked).toEqual([
      ['claude', { model: 'sonnet', effort: 'low' }],
      ['codex', { model: 'gpt-6.1-sol', effort: 'low' }],
      ['agy', { model: 'gemini-4-hydrogen', effort: 'low' }]
    ])
    expect(asked).toEqual([['agy', 'gemini-4.1-hydrogen', onAccounts]])
  })

  // CC§9
  it('on Claude, runs one Haiku print with the job’s system prompt and no tools, the prompt on stdin', async () => {
    const claude = recordingBinary('claude', 'Fix Login Crash')
    const reply = await assistWith({ claude: claude.bin })(JOB)
    expect(reply?.trim()).toBe('Fix Login Crash')
    const argv = read(claude.log + '.argv')!.split('\n')
    expect(argv.slice(0, 3)).toEqual(['-p', '--model', 'haiku'])
    expect(argv[argv.indexOf('--system-prompt') + 1]).toBe(JOB.system)
    expect(read(claude.log + '.stdin')).toBe(JOB.prompt)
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
    const reply = await assistWith({ codex: codex.bin })(JOB)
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

  describe('ranking what waits outside for the owner leaves the model no working tool', () => {
    async function argvOfTheRankingOn(
      backend: BackendId,
      reply: (text: string) => string
    ): Promise<string[]> {
      const dir = tempFolderGoneAfterTheTest('koloft-assist-')
      const ranking =
        '{"things":[{"id":"t1","score":70,"level":"normal","skip":false,"why":"Ann waits"}]}'
      const { bin, log } = recordingBinary(backend, reply(ranking))
      const { scores } = await lineScorer(assistWith({ [backend]: bin }))({
        things: new Map([
          ['mail', { title: 'Mail from Ann', text: 'Can you look at this?', facts: {}, at: 1 }]
        ]),
        matters: 'No newsletters',
        readMore: async () => '',
        signal: new AbortController().signal
      })
      expect(scores.get('mail')).toMatchObject({ score: 70 })
      return read(log + '.argv')!.split('\n')
    }
    const valuesOf = (argv: string[], flag: string): string[] =>
      argv.flatMap((a, i) => (argv[i - 1] === flag ? [a] : []))

    // CC§9
    it('on Claude, with an empty list of tools', async () => {
      const argv = await argvOfTheRankingOn('claude', (text) => text)
      expect(valuesOf(argv, '--tools')).toEqual([''])
    })

    // CODEX§48
    it('on Codex, with every feature that brings a tool turned off', async () => {
      const argv = await argvOfTheRankingOn('codex', codexAnswers)
      expect(valuesOf(argv, '--disable').sort()).toEqual([
        'apps',
        'code_mode_host',
        'goals',
        'image_generation',
        'plugins',
        'shell_tool',
        'sleep_tool',
        'view_image'
      ])
      expect(valuesOf(argv, '-c')).toEqual(
        expect.arrayContaining([
          'web_search="disabled"',
          'agents.enabled=false',
          'features.multi_agent_v2.disable_native_tools=true',
          'tools.experimental_request_user_input.enabled=false'
        ])
      )
    })

    // AGY§42
    it('on Antigravity, as the custom agent that has no tools', async () => {
      const argv = await argvOfTheRankingOn('agy', AGY_ANSWERS)
      expect(valuesOf(argv, '--agent')).toEqual([AGENT_WITH_NO_TOOLS])
    })
  })

  // AGY§21
  it('runs a job on the picked account’s own id of the model, at the thinking level the check kept', async () => {
    const agy = recordingBinary('agy', AGY_ANSWERS('NEWS'))
    const reply = await koloftAssist({
      enabled: (backend) => backend === 'agy',
      ...REAL_ONE_SHOTS,
      modelFor: async () => ({
        ok: true,
        pick: { model: 'gemini-4.1-neon' },
        onAccounts: { work: 'gemini-4-neon', home: 'gemini-4.1-neon' }
      }),
      target: async () => ({
        binary: agy.bin,
        env: {},
        model: 'gemini-4-neon',
        done: nothingToCleanUp
      })
    })({ ...JOB, row: 'route' })
    expect(reply).toBe('NEWS')
    const argv = read(agy.log + '.argv')!
      .trim()
      .split('\n')
    expect(argv.slice(argv.indexOf('json') + 1)).toEqual(['--model', 'gemini-4-neon'])
  })

  it('removes the throwaway folder, and the copy of the sign-in token in it, of a job cancelled while its target was being made', async () => {
    const root = tempFolderGoneAfterTheTest('koloft-assist-cancelled-')
    const home = path.join(root, 'agy-homes', 'work')
    fs.mkdirSync(path.dirname(agyTokenFile(home)), { recursive: true })
    fs.writeFileSync(agyTokenFile(home), 'made-up token', { mode: 0o600 })
    const agy = recordingBinary('agy', AGY_ANSWERS('NEWS'))
    const cancel = new AbortController()
    let shotDir = ''
    const reply = await koloftAssist({
      enabled: (backend) => backend === 'agy',
      ...REAL_ONE_SHOTS,
      modelFor: everyAccountHasTheJobsModel,
      target: async (_backend, model) => {
        const shot = oneShotAgyHome(home, path.join(root, 'agy-one-shots'), false)
        shotDir = shot.dir
        cancel.abort()
        return {
          binary: agy.bin,
          env: {},
          args: [`--gemini_dir=${shot.dir}`],
          model,
          done: shot.done
        }
      }
    })({ ...JOB, signal: cancel.signal })
    expect(reply).toBeNull()
    expect(ran(agy.log)).toBe(false)
    await vi.waitFor(() => expect(fs.existsSync(shotDir)).toBe(false))
  })

  describe('one time limit for the whole job', () => {
    it('runs on the next agent when one gives no answer within its own time limit', async () => {
      const LIMIT_MS = 3000
      const dir = tempFolderGoneAfterTheTest('koloft-assist-silent-')
      const claude = path.join(dir, 'claude')
      fs.writeFileSync(claude, '#!/bin/sh\ncat > /dev/null\nexec sleep 30\n', { mode: 0o755 })
      const codex = recordingBinary('codex', codexAnswers('From Codex'))
      const started = Date.now()
      const reply = await withAssistTimeout(LIMIT_MS, (fresh) =>
        fresh({
          enabled: () => true,
          ...REAL_ONE_SHOTS,
          modelFor: everyAccountHasTheJobsModel,
          target: async (backend, model) =>
            backend === 'claude'
              ? { binary: claude, env: {}, model, done: nothingToCleanUp }
              : backend === 'codex'
                ? { binary: codex.bin, env: {}, model, done: nothingToCleanUp }
                : null
        })(JOB)
      )
      expect(reply?.trim()).toBe('From Codex')
      expect(Date.now() - started).toBeLessThan(2 * LIMIT_MS)
    }, 10_000)

    it('starts no further agent once too little of the job’s time is left, counting the wait for each agent’s model check', async () => {
      const LIMIT_MS = 1500
      const asked: BackendId[] = []
      const reply = await withAssistTimeout(LIMIT_MS, (fresh) =>
        fresh({
          enabled: () => true,
          ...REAL_ONE_SHOTS,
          modelFor: async (backend) => {
            asked.push(backend)
            await new Promise((done) => setTimeout(done, 0.8 * LIMIT_MS))
            return null
          },
          target: async () => null
        })(JOB)
      )
      expect(reply).toBeNull()
      expect(asked).toEqual(['claude'])
    })

    it('starts no run, and gives back the agent’s target, when too little of the job’s time is left once its model check and target are ready', async () => {
      const LIMIT_MS = 1500
      const claude = recordingBinary('claude', 'From Claude')
      let givenBack = 0
      const reply = await withAssistTimeout(LIMIT_MS, (fresh) =>
        fresh({
          enabled: () => true,
          ...REAL_ONE_SHOTS,
          modelFor: async (backend, table) => {
            await new Promise((done) => setTimeout(done, 0.8 * LIMIT_MS))
            return everyAccountHasTheJobsModel(backend, table)
          },
          target: async (backend, model) =>
            backend === 'claude'
              ? {
                  binary: claude.bin,
                  env: {},
                  model,
                  done: () => {
                    givenBack += 1
                  }
                }
              : null
        })(JOB)
      )
      expect(reply).toBeNull()
      expect(ran(claude.log)).toBe(false)
      expect(givenBack).toBe(1)
    })
  })

  it('gives a job with a longer limit of its own that much time on each agent, in one run each, past the limit for a whole job', async () => {
    const USUAL_LIMIT_MS = 400
    const OWN_LIMIT_MS = 1500
    const LONGER_THAN_USUAL_S = 0.8
    const dir = tempFolderGoneAfterTheTest('koloft-assist-own-limit-')
    const [claude, codex] = ['claude', 'codex'].map((name) => path.join(dir, name))
    const runs = path.join(dir, 'runs')
    const said = codexAnswers('From Codex')
    fs.writeFileSync(claude, '#!/bin/sh\ncat > /dev/null\nexec sleep 30\n', { mode: 0o755 })
    fs.writeFileSync(
      codex,
      `#!/bin/sh\ncat > /dev/null\necho x >> ${JSON.stringify(runs)}\nsleep ${LONGER_THAN_USUAL_S}\necho '${said}'\n`,
      { mode: 0o755 }
    )
    const started = Date.now()
    const reply = await withAssistTimeout(USUAL_LIMIT_MS, (fresh) =>
      fresh({
        enabled: (backend) => backend !== 'agy',
        ...REAL_ONE_SHOTS,
        modelFor: everyAccountHasTheJobsModel,
        target: async (backend, model) => ({
          binary: backend === 'claude' ? claude : codex,
          env: {},
          model,
          done: nothingToCleanUp
        })
      })({ ...JOB, eachAgentAnswersWithinMs: OWN_LIMIT_MS })
    )
    expect(reply?.trim()).toBe('From Codex')
    expect(Date.now() - started).toBeGreaterThanOrEqual(OWN_LIMIT_MS)
    expect(read(runs)?.trim().split('\n')).toHaveLength(1)
  }, 10_000)

  // CODEX§43
  describe('a Codex model at capacity', () => {
    const SAYS_AT_CAPACITY = JSON.stringify({
      type: 'error',
      message: 'Reconnecting... 1/5 (Selected model is at capacity. Please try a different model.)'
    })

    it('stops the run as soon as it says so and runs the job on the next agent', async () => {
      const dir = tempFolderGoneAfterTheTest('koloft-assist-busy-')
      const codex = path.join(dir, 'codex')
      const runs = path.join(dir, 'runs')
      fs.writeFileSync(
        codex,
        `#!/bin/sh\ncat > /dev/null\necho x >> ${JSON.stringify(runs)}\necho '${SAYS_AT_CAPACITY}'\nexec sleep 30\n`,
        { mode: 0o755 }
      )
      const agy = recordingBinary('agy', AGY_ANSWERS('From Antigravity'))
      const started = Date.now()
      const reply = await assistWith({ codex, agy: agy.bin })({ ...JOB, row: 'route' })
      expect(reply).toBe('From Antigravity')
      expect(read(runs)?.trim().split('\n')).toHaveLength(1)
      expect(Date.now() - started).toBeLessThan(5_000)
    })

    it('takes an answer that only quotes the words', async () => {
      const codex = recordingBinary(
        'codex',
        codexAnswers('Codex said: Selected model is at capacity. Please try a different model.')
      )
      const reply = await assistWith({ codex: codex.bin })({ ...JOB, row: 'route' })
      expect(reply).toBe('Codex said: Selected model is at capacity. Please try a different model.')
    })
  })

  describe('a Codex one-shot that is late', () => {
    const LIMIT_MS = 2500

    function codexThatAnswersOnTry(answers: string[]): { bin: string; tries: () => number } {
      const dir = tempFolderGoneAfterTheTest('koloft-assist-late-')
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

    const lateAssist = (codex: string, limitMs = LIMIT_MS, before?: AssistDeps['modelFor']) =>
      withAssistTimeout(limitMs, (fresh) =>
        fresh({
          enabled: (backend) => backend !== 'agy',
          ...REAL_ONE_SHOTS,
          modelFor: async (backend, table) =>
            backend === 'claude'
              ? (before?.(backend, table) ?? null)
              : everyAccountHasTheJobsModel(backend, table),
          target: async (backend, model) =>
            backend === 'codex' ? { binary: codex, env: {}, model, done: nothingToCleanUp } : null
        })
      )

    // CODEX§15
    it('starts a second try one time limit after the first and answers with whichever comes back first', async () => {
      const codex = codexThatAnswersOnTry([
        'exec sleep 30',
        `echo '${codexAnswers('From the second try')}'`
      ])
      const assist = await lateAssist(codex.bin)
      const started = Date.now()
      const reply = await assist(JOB)
      expect(reply?.trim()).toBe('From the second try')
      expect(codex.tries()).toBe(2)
      expect(Date.now() - started).toBeGreaterThanOrEqual(LIMIT_MS)
    }, 10_000)

    it('still takes the first try’s answer when it comes in after the second try started', async () => {
      const codex = codexThatAnswersOnTry([
        `until [ "$(count_tries)" -ge 2 ]; do sleep 0.05; done; sleep ${(0.4 * LIMIT_MS) / 1000}; echo '${codexAnswers('From the first try')}'`,
        'exec sleep 30'
      ])
      const reply = await (await lateAssist(codex.bin))(JOB)
      expect(reply?.trim()).toBe('From the first try')
      expect(codex.tries()).toBe(2)
    }, 10_000)

    it('does not try again when the first try fails before the time limit', async () => {
      const codex = codexThatAnswersOnTry([
        'exit 1',
        `echo '${codexAnswers('From the second try')}'`
      ])
      expect(await (await lateAssist(codex.bin))(JOB)).toBeNull()
      expect(codex.tries()).toBe(1)
    })

    describe('after an agent before it used part of the job’s time', () => {
      const ROOMY_LIMIT_MS = 3000
      const JOB_ENDS_BY_MS = 2 * ROOMY_LIMIT_MS
      const SLACK_MS = 1000
      const claudeChecksFor =
        (ms: number): AssistDeps['modelFor'] =>
        () =>
          new Promise((done) => setTimeout(() => done(null), ms))

      async function timedLateRun(
        claudeMs: number
      ): Promise<{ reply: string | null; tries: number; tookMs: number }> {
        const codex = codexThatAnswersOnTry([
          'exec sleep 30',
          `echo '${codexAnswers('From the second try')}'`
        ])
        const assist = await lateAssist(codex.bin, ROOMY_LIMIT_MS, claudeChecksFor(claudeMs))
        const started = Date.now()
        const reply = await assist(JOB)
        return { reply, tries: codex.tries(), tookMs: Date.now() - started }
      }

      // CODEX§15
      it('still gets its second try while a whole time limit and a little more is left, and ends by the job’s deadline', async () => {
        const run = await timedLateRun(0.1 * ROOMY_LIMIT_MS)
        expect(run.reply?.trim()).toBe('From the second try')
        expect(run.tries).toBe(2)
        expect(run.tookMs).toBeLessThan(JOB_ENDS_BY_MS + SLACK_MS)
      }, 15_000)

      // CODEX§15
      it('gets one plain run with no second try once less than that is left, and still ends by the job’s deadline', async () => {
        const run = await timedLateRun(0.5 * ROOMY_LIMIT_MS)
        expect(run.reply).toBeNull()
        expect(run.tries).toBe(1)
        expect(run.tookMs).toBeLessThan(JOB_ENDS_BY_MS + SLACK_MS)
      }, 15_000)
    })
  })
})
