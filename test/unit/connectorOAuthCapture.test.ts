import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CONNECTOR_ERROR_MAX_CHARS,
  CONNECTOR_WRITE_ASK_WAIT_MS,
  type ConnectorOAuthCaptureSpec,
  type ConnectorSecretSubmitResult
} from '@core/connector'
import {
  LONGEST_OAUTH_CALLBACK_WAIT_MS,
  OAUTH_EXCHANGE_TIMED_OUT,
  OAUTH_EXCHANGE_TIMEOUT_MS,
  startOAuthCallbackCapture,
  type OAuthCaptureRun
} from '../../src/main/connectors'
import { verbsWaitingForOwner } from '../../src/main/agentShim'
import { CONNECTOR_SETUP_VERB } from '@core/connector'

vi.mock('node-pty', () => ({ spawn: vi.fn() }))

const SAVED: ConnectorSecretSubmitResult = {
  ok: true,
  accountId: 'acc-1',
  label: 'alice',
  mode: 'add'
}

const runs: OAuthCaptureRun[] = []

afterEach(() => {
  for (const run of runs.splice(0)) run.cancel()
  vi.useRealTimers()
})

async function start(
  spec: Partial<ConnectorOAuthCaptureSpec>,
  more: { exchangeTimeoutMs?: number; timeoutMs?: number } = {},
  checkingTheKeyTakesMs = 0
) {
  const saved: string[] = []
  const run = await startOAuthCallbackCapture({
    spec: {
      authorizeUrl: (cb, state) =>
        `https://provider.example/auth?cb=${encodeURIComponent(cb)}&state=${state}`,
      exchangeCode: async (code) => ({ ok: true, rawSecret: `raw:${code}` }),
      ...spec
    },
    openUrl: () => {},
    saveRawSecret: async (raw) => {
      await new Promise((r) => setTimeout(r, checkingTheKeyTakesMs))
      saved.push(raw)
      return SAVED
    },
    ...more
  })
  runs.push(run)
  return { run, saved }
}

const pageText = async (res: Response): Promise<string> =>
  (/<p>([\s\S]*)<\/p>/.exec(await res.text()) ?? [])[1] ?? ''

describe('the one-time localhost address a provider sends the owner back to', () => {
  it('refuses a wrong state, saves nothing and keeps listening; the right state exchanges the code, saves the key, says Connected and stops listening', async () => {
    const { run, saved } = await start({})
    expect(new URL(run.callbackUrl).hostname).toBe('127.0.0.1')

    const wrong = await fetch(`${run.callbackUrl}?state=not-${run.state}&code=c1`)
    expect(wrong.status).toBe(400)
    const missing = await fetch(`${run.callbackUrl}?code=c1`)
    expect(missing.status).toBe(400)
    expect(saved).toEqual([])

    const right = await fetch(`${run.callbackUrl}?state=${run.state}&code=c1`)
    expect(right.status).toBe(200)
    expect(await run.promise).toEqual(SAVED)
    expect(saved).toEqual(['raw:c1'])
    await expect(fetch(`${run.callbackUrl}?state=${run.state}&code=c2`)).rejects.toThrow()
  })

  it('gives up on an exchange that hangs, ends with the timed-out error and closes the port', async () => {
    const { run, saved } = await start(
      { exchangeCode: () => new Promise(() => {}) },
      { exchangeTimeoutMs: 200 }
    )
    const reply = fetch(`${run.callbackUrl}?state=${run.state}&code=c1`).catch(() => undefined)
    expect(await run.promise).toEqual({ ok: false, error: OAUTH_EXCHANGE_TIMED_OUT })
    await reply
    expect(saved).toEqual([])
    await expect(fetch(`${run.callbackUrl}?state=${run.state}&code=c2`)).rejects.toThrow()
  })

  it('the exchange time limit covers only the code exchange: an exchange that answers just inside it, followed by a key check longer than the time left, still saves the key, tells the agent it succeeded and shows Connected', async () => {
    const limitMs = 400
    const exchangeAnswersAfterMs = 300
    const { run, saved } = await start(
      {
        exchangeCode: async (code) => {
          await new Promise((r) => setTimeout(r, exchangeAnswersAfterMs))
          return { ok: true, rawSecret: `raw:${code}` }
        }
      },
      { exchangeTimeoutMs: limitMs },
      limitMs
    )
    const res = await fetch(`${run.callbackUrl}?state=${run.state}&code=c1`)
    expect(res.status).toBe(200)
    expect(await res.text()).toMatch(/<h2>Connected<\/h2>/)
    expect(await run.promise).toEqual(SAVED)
    expect(saved).toEqual(['raw:c1'])
  })

  it('the whole wait, sign-in and exchange, ends before the agent’s koloft command stops waiting, however long the connector asks to wait', async () => {
    expect(OAUTH_EXCHANGE_TIMEOUT_MS).toBe(60_000)
    expect(LONGEST_OAUTH_CALLBACK_WAIT_MS + OAUTH_EXCHANGE_TIMEOUT_MS).toBeLessThanOrEqual(
      CONNECTOR_WRITE_ASK_WAIT_MS
    )
    expect(verbsWaitingForOwner()).toContain(CONNECTOR_SETUP_VERB)

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { run } = await start({ timeoutMs: 24 * 60 * 60_000 })
    let ended: unknown
    void run.promise.then((r) => (ended = r))
    await vi.advanceTimersByTimeAsync(LONGEST_OAUTH_CALLBACK_WAIT_MS - 1)
    expect(ended).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(ended).toMatchObject({ ok: false })
  })

  it('a long, many-line error from the provider reaches the agent and the browser page as one short line', async () => {
    const description = `Access denied\n${'because '.repeat(300)}\r\n\tthe end`
    const { run } = await start({})
    const res = await fetch(
      `${run.callbackUrl}?state=${run.state}&error=access_denied&error_description=${encodeURIComponent(description)}`
    )
    const shown = await pageText(res)
    const result = await run.promise
    const error = result.ok ? '' : result.error
    for (const line of [shown, error]) {
      expect(line).not.toMatch(/[\r\n\t]/)
      expect(line).toContain('Access denied because')
    }
    expect(shown.length).toBeLessThanOrEqual(CONNECTOR_ERROR_MAX_CHARS)
    expect(error.length).toBeLessThanOrEqual(
      CONNECTOR_ERROR_MAX_CHARS + 'Authorization failed: '.length
    )

    const exchange = await start({
      exchangeCode: async () => ({ ok: false, error: description })
    })
    const failed = await fetch(`${exchange.run.callbackUrl}?state=${exchange.run.state}&code=c1`)
    const failedShown = await pageText(failed)
    const failedResult = await exchange.run.promise
    const failedError = failedResult.ok ? '' : failedResult.error
    for (const line of [failedShown, failedError]) {
      expect(line).not.toMatch(/[\r\n\t]/)
      expect(line.length).toBeLessThanOrEqual(CONNECTOR_ERROR_MAX_CHARS)
    }
  })
})
