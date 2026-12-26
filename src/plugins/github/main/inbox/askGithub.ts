import type { GhResult } from '@core/gh'
import { FeedSlowDown } from '@core/inboxLine'
import { isRecord } from '@shared/workbenchState'

export type AskGh = (args: string[]) => Promise<GhResult>

const SLOW_DOWN_STATUS = new Set([403, 429])
const RATE_LIMITED = /rate limit/i

export class FieldNotKnown extends Error {
  constructor(readonly field: string) {
    super(`This GitHub server does not know ${field}.`)
  }
}

interface Answer {
  status: number
  headers: Map<string, string>
  body: Record<string, unknown>
}

// PLATFORM§32
function answerIn(stdout: string): Answer | null {
  const [, head = '', text = ''] = /^([\s\S]*?)\r?\n\r?\n([\s\S]*)$/.exec(stdout) ?? []
  const [first, ...lines] = head.split(/\r?\n/)
  const status = Number(/^HTTP\/\S+ (\d{3})/.exec(first)?.[1])
  if (!status) return null
  const headers = lines.map((line): [string, string] => {
    const at = line.indexOf(':')
    return [line.slice(0, at).toLowerCase(), line.slice(at + 1).trim()]
  })
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    body = {}
  }
  return { status, headers: new Map(headers), body: isRecord(body) ? body : {} }
}

function waitAsItSays({ headers }: Answer): number | undefined {
  const seconds = headers.get('retry-after')
  if (seconds) return Number(seconds) * 1000 || undefined
  const reset = headers.get('x-ratelimit-remaining') === '0' && headers.get('x-ratelimit-reset')
  return reset ? Math.max(0, Number(reset) * 1000 - Date.now()) || undefined : undefined
}

function asksToSlowDown({ status, headers, body }: Answer, errors: unknown[]): boolean {
  if (errors.some((e) => isRecord(e) && e.type === 'RATE_LIMITED')) return true
  const words = [body, ...errors].map((said) => (isRecord(said) ? String(said.message ?? '') : ''))
  const saysSo = headers.has('retry-after') || words.some((said) => RATE_LIMITED.test(said))
  return status === 429 || (saysSo && (SLOW_DOWN_STATUS.has(status) || errors.length > 0))
}

function fieldNotKnown(errors: unknown[]): string | undefined {
  for (const error of errors) {
    const why = isRecord(error) && isRecord(error.extensions) ? error.extensions : {}
    if (why.code === 'undefinedField' && typeof why.fieldName === 'string') return why.fieldName
  }
  return undefined
}

const NOT_SHOWN = new Set<unknown>(['NOT_FOUND', 'FORBIDDEN'])

const askedAs = (error: unknown): string | undefined => {
  if (!isRecord(error) || !NOT_SHOWN.has(error.type) || !Array.isArray(error.path)) return undefined
  return typeof error.path[0] === 'string' ? error.path[0] : undefined
}

export interface Answered {
  data: Record<string, unknown>
  notFound: Set<string | undefined>
}

export async function askGithub(gh: AskGh, query: string): Promise<Answered> {
  const { stdout, stderr } = await gh(['api', 'graphql', '--include', '-f', `query=${query}`])
  const answer = answerIn(stdout)
  if (!answer) throw new Error(stderr.trim() || 'GitHub did not answer.')
  const errors = Array.isArray(answer.body.errors) ? answer.body.errors : []
  if (asksToSlowDown(answer, errors)) throw new FeedSlowDown(waitAsItSays(answer))
  const unknown = fieldNotKnown(errors)
  if (unknown) throw new FieldNotKnown(unknown)
  const { data } = answer.body
  if (!isRecord(data) || !errors.every(askedAs))
    throw new Error(stderr.trim() || 'GitHub gave no answer.')
  const missing = errors.filter((e) => isRecord(e) && e.type === 'NOT_FOUND')
  return { data, notFound: new Set(missing.map(askedAs)) }
}
