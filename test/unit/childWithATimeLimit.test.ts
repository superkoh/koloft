import { describe, it, expect, afterEach } from 'vitest'
import { spawnSync } from 'child_process'
import { runWithATimeLimit } from './helpers/childWithATimeLimit'

const SHORT_LIMIT_MS = 300
const PROMPT_RETURN_MS = 3_000
const STUCK_CHILD = '/bin/sleep 3173'
const STUCK_GRANDCHILD = '/bin/sleep 3171'
const STUCK_CHILD_BESIDE_GRANDCHILD = '/bin/sleep 3172'
const LEFT_BEHIND_HOLDING_OUTPUT = '/bin/sleep 3174'
const SLEEPS_STARTED_HERE = [
  STUCK_CHILD,
  STUCK_GRANDCHILD,
  STUCK_CHILD_BESIDE_GRANDCHILD,
  LEFT_BEHIND_HOLDING_OUTPUT
]

function processesRunning(commandLine: string): string {
  return spawnSync('/usr/bin/pgrep', ['-f', commandLine], { encoding: 'utf8' }).stdout.trim()
}

function caughtError(run: () => unknown): Error {
  try {
    run()
  } catch (err) {
    return err as Error
  }
  throw new Error('expected the run to throw')
}

afterEach(() => {
  for (const line of SLEEPS_STARTED_HERE) spawnSync('/usr/bin/pkill', ['-KILL', '-f', line])
})

describe('runWithATimeLimit', () => {
  it('passes its input to the child and returns what the child printed', () => {
    expect(runWithATimeLimit('/bin/cat', [], { input: 'hello child\n' })).toBe('hello child\n')
  })

  it('throws naming the exit code and the stderr of a child that exits non-zero', () => {
    const err = caughtError(() =>
      runWithATimeLimit('/bin/sh', ['-c', 'echo went wrong >&2; exit 3'])
    )
    expect(err.message).toContain('exited 3')
    expect(err.message).toContain('went wrong')
  })

  it('gives control back at about the limit, not when a stuck child would have finished', () => {
    const started = Date.now()
    caughtError(() =>
      runWithATimeLimit('/bin/sh', ['-c', `exec ${STUCK_CHILD}`], { limitMs: SHORT_LIMIT_MS })
    )
    expect(Date.now() - started).toBeLessThan(PROMPT_RETURN_MS)
  })

  it('on timeout throws an error that names the command and carries its stderr', () => {
    const script = `echo stuck here >&2; exec ${STUCK_CHILD}`
    const err = caughtError(() =>
      runWithATimeLimit('/bin/sh', ['-c', script], { limitMs: SHORT_LIMIT_MS })
    )
    expect(err.message).toContain(`/bin/sh -c ${script}`)
    expect(err.message).toContain(`within ${SHORT_LIMIT_MS} ms`)
    expect(err.message).toContain('stuck here')
  })

  it('on timeout kills every process the child started, a background grandchild too', () => {
    const script = `${STUCK_GRANDCHILD} </dev/null >/dev/null 2>&1 & exec ${STUCK_CHILD_BESIDE_GRANDCHILD}`
    caughtError(() => runWithATimeLimit('/bin/sh', ['-c', script], { limitMs: SHORT_LIMIT_MS }))
    expect(processesRunning(STUCK_CHILD_BESIDE_GRANDCHILD)).toBe('')
    expect(processesRunning(STUCK_GRANDCHILD)).toBe('')
  })

  it('returns promptly when a child that finished left a background process holding its output, and kills that process', () => {
    const started = Date.now()
    const out = runWithATimeLimit('/bin/sh', ['-c', `${LEFT_BEHIND_HOLDING_OUTPUT} & echo done`])
    expect(Date.now() - started).toBeLessThan(PROMPT_RETURN_MS)
    expect(out).toBe('done\n')
    expect(processesRunning(LEFT_BEHIND_HOLDING_OUTPUT)).toBe('')
  })
})
