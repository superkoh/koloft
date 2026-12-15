import crypto from 'crypto'
import http from 'http'
import {
  CONNECTOR_WRITE_ASK_WAIT_MS,
  connectorErrorLine,
  type ConnectorOAuthCaptureSpec,
  type ConnectorSecretSubmitResult
} from '@core/connector'

export const OAUTH_EXCHANGE_TIMEOUT_MS = 60_000
export const LONGEST_OAUTH_CALLBACK_WAIT_MS =
  CONNECTOR_WRITE_ASK_WAIT_MS - OAUTH_EXCHANGE_TIMEOUT_MS
export const OAUTH_EXCHANGE_TIMED_OUT = 'Timed out finishing the authorization.'

const HTML_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  Connection: 'close'
} as const

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function htmlPage(title: string, message: string, scrubPath?: string): string {
  const scrub = scrubPath
    ? `<script>try{history.replaceState(null,'',${JSON.stringify(scrubPath)})}catch{}</script>`
    : ''
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${escapeHtml(title)}</title>${scrub}</head>
<body style="font-family:-apple-system,sans-serif;max-width:480px;margin:48px auto;padding:0 20px;line-height:1.5;">
<h2>${escapeHtml(title)}</h2>
<p>${escapeHtml(message)}</p>
</body>
</html>`
}

function sendHtml(
  res: http.ServerResponse,
  status: number,
  title: string,
  message: string,
  scrubPath?: string
): void {
  if (res.writableEnded) return
  if (!res.headersSent) res.writeHead(status, HTML_HEADERS)
  res.end(htmlPage(title, message, scrubPath))
}

function safeStateEqual(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'utf8')
  const b = Buffer.from(actual, 'utf8')
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

function normalizeCallbackPath(raw?: string): string {
  if (!raw || !raw.trim()) return '/callback'
  return raw.startsWith('/') ? raw : `/${raw}`
}

export type OAuthCaptureResult =
  | { ok: true; accountId: string; label: string; mode: 'add' | 'reconnect' }
  | { ok: false; error: string }

export interface OAuthCaptureRun {
  callbackUrl: string
  state: string
  authorizeUrl: string
  promise: Promise<OAuthCaptureResult>
  cancel(reason?: string): void
}

export interface StartOAuthCaptureInput {
  spec: ConnectorOAuthCaptureSpec
  openUrl(url: string, target: 'workbench' | 'browser'): Promise<void> | void
  saveRawSecret(rawSecret: string, stillValid: () => boolean): Promise<ConnectorSecretSubmitResult>
  timeoutMs?: number
  exchangeTimeoutMs?: number
}

export async function startOAuthCallbackCapture(
  input: StartOAuthCaptureInput
): Promise<OAuthCaptureRun> {
  const callbackPath = normalizeCallbackPath(input.spec.callbackPath)
  const state = crypto.randomBytes(24).toString('hex')
  const timeoutMs = Math.min(
    input.timeoutMs ?? input.spec.timeoutMs ?? LONGEST_OAUTH_CALLBACK_WAIT_MS,
    LONGEST_OAUTH_CALLBACK_WAIT_MS
  )

  let settled = false
  let handlingCallback = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let resolvePromise!: (result: OAuthCaptureResult) => void

  const promise = new Promise<OAuthCaptureResult>((resolve) => {
    resolvePromise = resolve
  })

  const server = http.createServer()

  const finish = (result: OAuthCaptureResult, forceCloseSockets = false): void => {
    if (settled) return
    settled = true
    if (timer) {
      clearTimeout(timer)
      timer = undefined
    }
    server.close()
    if (forceCloseSockets) server.closeAllConnections?.()
    else server.closeIdleConnections?.()
    resolvePromise(result)
  }

  server.on('request', (req, res) => {
    void (async () => {
      try {
        const method = req.method ?? 'GET'
        let parsed: URL
        try {
          parsed = new URL(req.url ?? '/', 'http://127.0.0.1')
        } catch {
          sendHtml(res, 400, 'Invalid request', 'The callback URL could not be parsed.')
          return
        }
        if (method !== 'GET' || parsed.pathname !== callbackPath) {
          sendHtml(res, 404, 'Not found', 'This callback path is not recognized.')
          return
        }
        const receivedState = parsed.searchParams.get('state') ?? ''
        if (!receivedState || !safeStateEqual(state, receivedState)) {
          sendHtml(
            res,
            400,
            'Invalid state',
            'The authorization state did not match.',
            callbackPath
          )
          return
        }
        if (handlingCallback || settled) {
          sendHtml(res, 200, 'Already handled', 'You can close this tab.', callbackPath)
          return
        }
        const oauthError = parsed.searchParams.get('error')
        if (oauthError) {
          const detail = connectorErrorLine(
            parsed.searchParams.get('error_description') || oauthError
          )
          sendHtml(res, 400, 'Authorization failed', detail, callbackPath)
          finish({ ok: false, error: `Authorization failed: ${detail}` })
          return
        }
        const code = parsed.searchParams.get('code') ?? ''
        if (!code) {
          sendHtml(
            res,
            400,
            'Missing code',
            'The callback did not include an authorization code.',
            callbackPath
          )
          finish({ ok: false, error: 'The callback did not include an authorization code.' })
          return
        }

        handlingCallback = true
        if (timer) clearTimeout(timer)
        timer = setTimeout(
          () => finish({ ok: false, error: OAUTH_EXCHANGE_TIMED_OUT }, true),
          input.exchangeTimeoutMs ?? OAUTH_EXCHANGE_TIMEOUT_MS
        )
        timer.unref?.()

        const exchanged = await input.spec.exchangeCode(code, callbackUrl)
        if (settled) {
          sendHtml(res, 410, 'Cancelled', 'Setup was cancelled before completion.', callbackPath)
          return
        }
        clearTimeout(timer)
        if (!exchanged.ok) {
          const error = connectorErrorLine(exchanged.error)
          sendHtml(res, 400, 'Connection failed', error, callbackPath)
          finish({ ok: false, error })
          return
        }
        const saved = await input.saveRawSecret(exchanged.rawSecret, () => !settled)
        if (settled) {
          sendHtml(res, 410, 'Cancelled', 'Setup was cancelled before completion.', callbackPath)
          return
        }
        if (!saved.ok) {
          sendHtml(res, 400, 'Connection failed', saved.error, callbackPath)
          finish({ ok: false, error: saved.error })
          return
        }
        sendHtml(res, 200, 'Connected', 'Connected — you can close this tab.', callbackPath)
        finish(saved)
      } catch {
        const message = 'Could not finish exchanging the authorization code.'
        sendHtml(res, 500, 'Connection failed', message, callbackPath)
        finish({ ok: false, error: message })
      }
    })()
  })

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error): void => {
      server.removeListener('listening', onListening)
      reject(err)
    }
    const onListening = (): void => {
      server.removeListener('error', onError)
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(input.spec.port ?? 0, '127.0.0.1')
  })

  server.on('error', () => {
    finish(
      { ok: false, error: 'The local authorization callback server closed unexpectedly.' },
      true
    )
  })

  const addr = server.address()
  const port = typeof addr === 'object' && addr ? addr.port : 0
  const callbackUrl = `http://127.0.0.1:${port}${callbackPath}`

  let authorizeUrl: string
  try {
    authorizeUrl = await input.spec.authorizeUrl(callbackUrl, state)
    await input.openUrl(authorizeUrl, input.spec.openIn ?? 'workbench')
  } catch (error) {
    const message = connectorErrorLine(
      error instanceof Error ? error.message : 'Could not open the authorization page.'
    )
    finish({ ok: false, error: message }, true)
    return {
      callbackUrl,
      state,
      authorizeUrl: '',
      promise,
      cancel: (reason) => finish({ ok: false, error: reason ?? 'Cancelled.' }, true)
    }
  }

  if (!settled && !handlingCallback) {
    timer = setTimeout(() => {
      finish({ ok: false, error: 'Timed out waiting for the authorization callback.' }, true)
    }, timeoutMs)
    timer.unref?.()
  }

  return {
    callbackUrl,
    state,
    authorizeUrl,
    promise,
    cancel: (reason) => finish({ ok: false, error: reason ?? 'Cancelled.' }, true)
  }
}
