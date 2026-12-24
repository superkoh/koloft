import { EACH_ID, type HeardRule, type Listening } from './wire'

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

interface Rule {
  heard: RegExp
  isAtRest: RegExp
  rests: boolean | undefined
}

const compiled = (rule: HeardRule, id?: string): Rule => {
  const filled = (text: string): string =>
    id === undefined ? text : text.split(EACH_ID).join(id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return {
    heard: new RegExp(filled(rule.heard)),
    isAtRest: new RegExp(filled(rule.isAtRest)),
    rests: undefined
  }
}

const hear = (rules: Rule[], text: string): void => {
  for (const rule of rules) if (rule.heard.test(text)) rule.rests = rule.isAtRest.test(text)
}

// ADR-0062
export function keepListening(l: Listening, koloftIsThere: () => boolean): Listener {
  const rules = l.rests.map((rule) => compiled(rule))
  const each = l.eachOf && {
    ...l.eachOf,
    heard: new RegExp(l.eachOf.heard),
    idsIn: new RegExp(l.eachOf.idsIn),
    noneWhen: new RegExp(l.eachOf.noneWhen)
  }
  let ids: string[] | undefined
  const rulesOfEach = new Map<string, Rule[]>()
  let stopped = false
  let socket: WebSocket | undefined
  let retryMs = RECONNECT_FIRST_MS
  let retry: ReturnType<typeof setTimeout> | undefined
  let asking: ReturnType<typeof setInterval> | undefined
  const forget = (): void => {
    for (const rule of rules) rule.rests = undefined
    ids = undefined
    rulesOfEach.clear()
  }

  const listed = (ws: WebSocket, text: string): void => {
    if (!each) return
    const within = each.idsIn.exec(text)?.[1]
    ids =
      within !== undefined
        ? [...within.matchAll(new RegExp(each.id, 'g'))].map((m) => m[1])
        : each.noneWhen.test(text)
          ? []
          : undefined
    for (const id of rulesOfEach.keys()) if (!ids?.includes(id)) rulesOfEach.delete(id)
    for (const id of ids ?? []) {
      if (!rulesOfEach.has(id))
        rulesOfEach.set(
          id,
          each.rests.map((rule) => compiled(rule, id))
        )
      for (const ask of each.asks) ws.send(ask.split(EACH_ID).join(id))
    }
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
      hear(rules, event.data)
      if (each?.heard.test(event.data)) listed(ws, event.data)
      for (const rulesOfOne of rulesOfEach.values()) hear(rulesOfOne, event.data)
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
    atRest: () =>
      rules.every((rule) => rule.rests === true) &&
      (!each ||
        (ids !== undefined &&
          ids.every((id) => rulesOfEach.get(id)?.every((rule) => rule.rests === true)))),
    askNow,
    stop: () => {
      stopped = true
      clearTimeout(retry)
      clearInterval(asking)
      socket?.close()
    }
  }
}
