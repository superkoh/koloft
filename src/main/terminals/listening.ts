import type { Listening } from './wire'

const RECONNECT_FIRST_MS = 1000
const RECONNECT_LONGEST_MS = 30_000
const ASKS_EVERY_MS = 2000
// PLATFORM§97
const NodesWebSocket = WebSocket as unknown as new (
  url: string,
  init: { headers: Record<string, string> }
) => WebSocket

export interface Listener {
  atRest(): boolean
  askNow(): void
  stop(): void
}

// ADR-0062
export function keepListening(l: Listening, koloftIsThere: () => boolean): Listener {
  const rules = l.rests.map((rule) => ({
    heard: new RegExp(rule.heard),
    isAtRest: new RegExp(rule.isAtRest),
    rests: undefined as boolean | undefined
  }))
  let stopped = false
  let socket: WebSocket | undefined
  let retryMs = RECONNECT_FIRST_MS
  let retry: ReturnType<typeof setTimeout> | undefined
  let asking: ReturnType<typeof setInterval> | undefined
  const forget = (): void => {
    for (const rule of rules) rule.rests = undefined
  }

  const askNow = (): void => {
    const ws = socket
    if (ws?.readyState === WebSocket.OPEN) for (const text of l.asks) ws.send(text)
  }

  const connect = (): void => {
    if (stopped) return
    forget()
    const ws = new NodesWebSocket(l.url, { headers: l.headers })
    socket = ws
    ws.onopen = () => {
      retryMs = RECONNECT_FIRST_MS
      for (const text of l.says) ws.send(text)
      clearInterval(asking)
      asking = setInterval(() => koloftIsThere() || askNow(), ASKS_EVERY_MS)
    }
    ws.onmessage = (event) => {
      if (typeof event.data !== 'string') return
      for (const rule of rules)
        if (rule.heard.test(event.data)) rule.rests = rule.isAtRest.test(event.data)
    }
    ws.onerror = () => {}
    ws.onclose = () => {
      if (socket !== ws || stopped) return
      clearInterval(asking)
      forget()
      retry = setTimeout(connect, retryMs)
      retryMs = Math.min(retryMs * 2, RECONNECT_LONGEST_MS)
    }
  }
  connect()

  return {
    atRest: () => rules.every((rule) => rule.rests === true),
    askNow,
    stop: () => {
      stopped = true
      clearTimeout(retry)
      clearInterval(asking)
      socket?.close()
    }
  }
}
