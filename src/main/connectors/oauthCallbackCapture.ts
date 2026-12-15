import crypto from 'crypto'
import http from 'http'
import type { ConnectorOAuthCaptureSpec, ConnectorSecretSubmitResult } from '@core/connector'

export const DEFAULT_OAUTH_CALLBACK_TIMEOUT_MS = 10 * 60_000

const HTML_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store'
} as const

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function htmlPage(title: string, message: string): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head>
<body style="font-family:-apple-system,sans-serif;max-width:480px;margin:48px auto;padding:0 20px;line-height:1.5;">
<h2>${escapeHtml(title)}</h2>
<p>${escapeHtml(message)}</p>
</body>
</html>`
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
  saveRawSecret(rawSecret: string): Promise<ConnectorSecretSubmitResult>
  timeoutMs?: number
}

export async function startOAuthCallbackCapture(
  input: StartOAuthCaptureInput
): Promise<OAuthCaptureRun> {
  const callbackPath = normalizeCallbackPath(input.spec.callbackPath)
  const state = crypto.randomBytes(24).toString('hex')
  const timeoutMs = input.timeoutMs ?? input.spec.timeoutMs ?? DEFAULT_OAUTH_CALLBACK_TIMEOUT_MS

  let settled = false
  let handlingCallback = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let resolvePromise!: (result: OAuthCaptureResult) => void

  const promise = new Promise<OAuthCaptureResult>((resolve) => {
    resolvePromise = resolve
  })

  const server = http.createServer()

  const finish = (result: OAuthCaptureResult): void => {
    if (settled) return
    settled = true
    if (timer) clearTimeout(timer)
    server.close()
    resolvePromise(result)
  }

  server.on('request', (req, res) => {
    void (async () => {
      const method = req.method ?? 'GET'
      const parsed = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (method !== 'GET' || parsed.pathname !== callbackPath) {
        res.writeHead(404, HTML_HEADERS)
        res.end(htmlPage('Not found', 'This callback path is not recognized.'))
        return
      }
      const receivedState = parsed.searchParams.get('state') ?? ''
      if (!receivedState || !safeStateEqual(state, receivedState)) {
        res.writeHead(400, HTML_HEADERS)
        res.end(htmlPage('Invalid state', 'The authorization state did not match.'))
        return
      }
      if (handlingCallback || settled) {
        res.writeHead(200, HTML_HEADERS)
        res.end(htmlPage('Already handled', 'You can close this tab.'))
        return
      }
      const oauthError = parsed.searchParams.get('error')
      if (oauthError) {
        const detail = parsed.searchParams.get('error_description') || oauthError
        res.writeHead(400, HTML_HEADERS)
        res.end(htmlPage('Authorization failed', detail))
        finish({ ok: false, error: `Authorization failed: ${detail}` })
        return
      }
      const code = parsed.searchParams.get('code') ?? ''
      if (!code) {
        res.writeHead(400, HTML_HEADERS)
        res.end(htmlPage('Missing code', 'The callback did not include an authorization code.'))
        finish({ ok: false, error: 'The callback did not include an authorization code.' })
        return
      }

      handlingCallback = true
      try {
        const exchanged = await input.spec.exchangeCode(code, callbackUrl)
        if (!exchanged.ok) {
          res.writeHead(400, HTML_HEADERS)
          res.end(htmlPage('Connection failed', exchanged.error))
          finish({ ok: false, error: exchanged.error })
          return
        }
        const saved = await input.saveRawSecret(exchanged.rawSecret)
        if (!saved.ok) {
          res.writeHead(400, HTML_HEADERS)
          res.end(htmlPage('Connection failed', saved.error))
          finish({ ok: false, error: saved.error })
          return
        }
        res.writeHead(200, HTML_HEADERS)
        res.end(htmlPage('Connected', 'Connected — you can close this tab.'))
        finish(saved)
      } catch {
        const message = 'Could not finish exchanging the authorization code.'
        res.writeHead(500, HTML_HEADERS)
        res.end(htmlPage('Connection failed', message))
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

  const addr = server.address()
  const port = typeof addr === 'object' && addr ? addr.port : 0
  const callbackUrl = `http://127.0.0.1:${port}${callbackPath}`

  let authorizeUrl: string
  try {
    authorizeUrl = await input.spec.authorizeUrl(callbackUrl, state)
    await input.openUrl(authorizeUrl, input.spec.openIn ?? 'workbench')
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Could not open the authorization page.'
    finish({ ok: false, error: message })
    return {
      callbackUrl,
      state,
      authorizeUrl: '',
      promise,
      cancel: (reason) => finish({ ok: false, error: reason ?? 'Cancelled.' })
    }
  }

  timer = setTimeout(() => {
    finish({ ok: false, error: 'Timed out waiting for the authorization callback.' })
  }, timeoutMs)

  return {
    callbackUrl,
    state,
    authorizeUrl,
    promise,
    cancel: (reason) => finish({ ok: false, error: reason ?? 'Cancelled.' })
  }
}
