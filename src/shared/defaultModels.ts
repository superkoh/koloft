import { agentManifest, agentOfAccountKind, type AccountKindId } from '@core/agent/registry'
import type { InboxCardInput } from './inbox'
import type { ListedModel } from './sessionPicks'
import { BACKEND_LABEL, SESSION_BACKENDS, backendIdOf } from './sessionBackend'
import type { BackendId } from './types'

export type DefaultModelsSeen = Partial<Record<BackendId, string[]>>

export function cleanDefaultModelsSeen(raw: unknown): DefaultModelsSeen {
  if (!raw || typeof raw !== 'object') return {}
  return Object.fromEntries(
    Object.entries(raw).flatMap(([key, ids]) =>
      backendIdOf(key) && Array.isArray(ids)
        ? [[key, ids.filter((id): id is string => typeof id === 'string')]]
        : []
    )
  )
}

export function defaultModelsSeenBeforeThisUpgrade(
  accounts: readonly { kind: AccountKindId }[]
): DefaultModelsSeen {
  return Object.fromEntries(
    SESSION_BACKENDS.flatMap((backend) => {
      const earlier = agentManifest(backend).earlierDefaultModels
      const used = accounts.some((a) => agentOfAccountKind(a.kind) === backend)
      return used && earlier ? [[backend, [...earlier]]] : []
    })
  )
}

const dollars = (n: number): string => {
  const decimals = String(n).split('.')[1]?.length ?? 0
  return `$${decimals === 0 ? n : n.toFixed(Math.max(2, decimals))}`
}

function priceLine(backend: BackendId, model: string): string {
  const price = agentManifest(backend).pureFunctions.priceOf(model)
  return price
    ? `${dollars(price.inPerM)} in · ${dollars(price.cacheReadPerM)} cached · ${dollars(price.outPerM)} out`
    : 'price not known to Koloft yet'
}

export function defaultModelCard(backend: BackendId, now: string, before?: string): InboxCardInput {
  const label = BACKEND_LABEL[backend]
  const line = (when: string, model: string): { text: string } => ({
    text: `${when}: ${model} — ${priceLine(backend, model)}`
  })
  return {
    key: `default-model:${backend}:${now}`,
    title: `${label}'s default model is now ${now}`,
    level: 'normal',
    blocks: [
      { type: 'facts', items: [...(before ? [line('Before', before)] : []), line('Now', now)] },
      {
        type: 'text',
        text: `A ${label} tab on this Mac started with no model picked now runs ${now}, unless ${label}'s own settings name a model. Prices are ${agentManifest(backend).maker}'s API prices per million tokens; a subscription plan is not billed per token.`
      }
    ]
  }
}

export function afterTheAccountsModelListsRead(
  backend: BackendId,
  seen: string[] | undefined,
  lists: readonly (readonly ListedModel[])[]
): { seen: string[]; cards: InboxCardInput[] } | undefined {
  const defaults = [
    ...new Set(lists.flatMap((listed) => listed.find((m) => m.isDefault)?.id ?? []))
  ]
  if (!seen) return defaults.length ? { seen: defaults, cards: [] } : undefined
  const fresh = defaults.filter((id) => !seen.includes(id))
  if (!fresh.length) return undefined
  return {
    seen: [...seen, ...fresh],
    cards: fresh.map((now) => defaultModelCard(backend, now, seen.at(-1)))
  }
}
