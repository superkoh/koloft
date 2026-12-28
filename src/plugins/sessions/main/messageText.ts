import type { BackendId } from '@shared/types'
import { agentManifest } from '@core/agent/registry'

export function textItCannotHold(backend: BackendId, text: string): string | undefined {
  const cannot = agentManifest(backend).textItsMessagesCannotHold
  return cannot !== undefined && text.includes(cannot) ? cannot : undefined
}

export function spelledApart(cannotHold: string): string {
  return `${cannotHold[0]} ${cannotHold.slice(1)}`
}

export function asItsAgentTakesIt(backend: BackendId | undefined, said: string): string {
  const cannotHold = backend && textItCannotHold(backend, said)
  return cannotHold ? said.replaceAll(cannotHold, spelledApart(cannotHold)) : said
}

export function cannotHoldRefusal(cannotHold: string): string {
  return `the message cannot hold the text ${spelledApart(cannotHold)} (shown here with a space after its first character).`
}

export function codeBlock(lines: string[]): string {
  return `\`\`\`\n${lines.join('\n')}\n\`\`\``
}

export function withoutBlankEdges(lines: string[]): string[] {
  const kept = [...lines]
  while (kept.length && !kept[kept.length - 1].trim()) kept.pop()
  while (kept.length && !kept[0].trim()) kept.shift()
  return kept
}
