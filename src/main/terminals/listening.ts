import type { Listening } from './wire'

const RECONNECT_FIRST_MS = 1000
const RECONNECT_LONGEST_MS = 30_000
// PLATFORM§97
const NodesWebSocket = WebSocket as unknown as new (
  url: string,
  init: { headers: Record<string, string> }
) => WebSocket

export interface Listener {
  atRest(): boolean
  stop(): void
}

// ADR-0062
export function keepListening(l: Listening): Listener {
  const rules = l.rests.map((rule) => ({
    heard: new RegExp(rule.heard),
    isAtRest: new RegExp(rule.isAtRest),
    rests: undefined as boolean | undefined
  }))
  let stopped = false
  let socket: WebSocket | undefined
  let retryMs = RECONNECT_FIRST_MS
  let retry: ReturnType<typeof setTimeout> | undefined
  const forget = (): void => {
    for (const rule of rules) rule.rests = undefined
  }

  const connect = (): void => {
    if (stopped) return
    forget()
    const ws = new NodesWebSocket(l.url, { headers: l.headers })
    socket = ws
    ws.onopen = () => {
      retryMs = RECONNECT_FIRST_MS
      for (const text of l.says) ws.send(text)
    }
    ws.onmessage = (event) => {
      if (typeof event.data !== 'string') return
      for (const rule of rules)
        if (rule.heard.test(event.data)) rule.rests = rule.isAtRest.test(event.data)
    }
    ws.onerror = () => {}
    ws.onclose = () => {
      if (socket !== ws || stopped) return
      forget()
      retry = setTimeout(connect, retryMs)
      retryMs = Math.min(retryMs * 2, RECONNECT_LONGEST_MS)
    }
  }
  connect()

  return {
    atRest: () => {
      const ws = socket
      if (ws?.readyState === WebSocket.OPEN) for (const text of l.asks) ws.send(text)
      return rules.every((rule) => rule.rests === true)
    },
    stop: () => {
      stopped = true
      clearTimeout(retry)
      socket?.close()
    }
  }
}
