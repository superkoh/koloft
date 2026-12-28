import { describe, it, expect, afterEach } from 'vitest'
import { spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

const script = path.resolve(__dirname, '../../scripts/code-review.mjs')

const createdDirs: string[] = []
afterEach(() => {
  for (const d of createdDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

function fakeClaudeAnswering(
  result: string,
  exitCode = 0,
  isError = false,
  more: { subtype?: string; errors?: string[] } = {}
): string {
  const bin = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-codereview-bin-')))
  createdDirs.push(bin)
  const answer = path.join(bin, 'answer.json')
  fs.writeFileSync(
    answer,
    JSON.stringify({ type: 'result', is_error: isError, num_turns: 0, result, ...more })
  )
  const memorySwitch = 'printf "%s\\n" "$CLAUDE_CODE_DISABLE_AUTO_MEMORY"'
  fs.writeFileSync(
    path.join(bin, 'claude'),
    `#!/bin/sh\n${memorySwitch} >> "${bin}/memory-switch"\ncat "${answer}"\nexit ${exitCode}\n`,
    { mode: 0o755 }
  )
  return bin
}

function runScript(bin: string, env: NodeJS.ProcessEnv = {}): ReturnType<typeof spawnSync> {
  return spawnSync(process.execPath, [script, 'origin/main...HEAD'], {
    encoding: 'utf8',
    env: { ...process.env, ...env, PATH: `${bin}:/usr/bin:/bin` }
  })
}

describe('scripts/code-review.mjs', () => {
  const FAILED_CALL = 'API Error: Connection refused (ECONNREFUSED)'
  const REFUSED_SIGN_IN = "Failed to authenticate. API Error: 401 OAuth token isn't valid"

  it.each([
    ['a failed model call', FAILED_CALL, 0],
    ['a sign-in that failed', REFUSED_SIGN_IN, 1]
  ])(
    'counts a run whose answer is %s as failed, though claude reports is_error false',
    (_, answer, exitCode) => {
      const r = runScript(fakeClaudeAnswering(answer, exitCode))
      expect(r.status).toBe(1)
      expect(r.stdout).toMatch(/\b0 of \d+ reviews finished\./)
    }
  )

  it('names a failed model call as the reason only for an answer that starts with API Error, not for a refused sign-in that holds it later', () => {
    const calledTheModel = /failed \([^)]*API call/
    expect(runScript(fakeClaudeAnswering(FAILED_CALL)).stdout).toMatch(calledTheModel)
    expect(runScript(fakeClaudeAnswering(REFUSED_SIGN_IN)).stdout).not.toMatch(calledTheModel)
  })

  it('counts a run claude reports as an error as failed, even with a findings block in it', () => {
    const r = runScript(fakeClaudeAnswering('```json\n[]\n```', 0, true))
    expect(r.status).toBe(1)
    expect(r.stdout).toMatch(/\b0 of \d+ reviews finished\./)
  })

  const SKIPPED =
    'Auto mode could not check some actions Claude tried, so they did not run: Bash. To run them, try again or use another permission mode. [auto_mode_unchecked]'

  it('keeps a review that ran to its end though auto mode could not check some of its actions, and says so under it and in the count', () => {
    const r = runScript(
      fakeClaudeAnswering('```json\n[]\n```', 1, true, { subtype: 'success', errors: [SKIPPED] })
    )
    expect(r.status).toBe(0)
    expect(r.stdout).toContain(SKIPPED)
    expect(r.stdout).toMatch(
      /\b([1-9]\d*) of \1 reviews finished\. \1 of them had actions that did not run\./
    )
  })

  it.each([
    [
      'one of its errors is not a skipped action',
      { subtype: 'success', errors: [SKIPPED, 'API Error: 529 Overloaded'] }
    ],
    ['it stopped before its end', { subtype: 'error_max_turns', errors: [SKIPPED] }]
  ])(
    'counts a run as failed when %s, even with a findings block in it, and prints its errors',
    (_, more) => {
      const r = runScript(fakeClaudeAnswering('```json\n[]\n```', 1, true, more))
      expect(r.status).toBe(1)
      expect(r.stdout).toMatch(/\b0 of \d+ reviews finished\./)
      expect(r.stdout).toContain(more.errors.at(-1))
    }
  )

  it('counts a run whose answer holds the findings block as finished, an empty one too', () => {
    const r = runScript(fakeClaudeAnswering('```json\n[]\n```'))
    expect(r.status).toBe(0)
    expect(r.stdout).toMatch(/\b([1-9]\d*) of \1 reviews finished\./)
  })

  it("runs every review with Claude Code's auto memory off, even when started from an environment that turns it on", () => {
    const bin = fakeClaudeAnswering('```json\n[]\n```')
    runScript(bin, { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '0' })
    expect(fs.readFileSync(path.join(bin, 'memory-switch'), 'utf8')).toMatch(/^(1\n)+$/)
  })
})
