import { agentManifest, agentOfAccountKind, type AccountKindId } from '@core/agent/registry'
import type { InboxCardInput } from './inbox'
import type { ListOfAnAccount } from './modelCheck'
import { BACKEND_LABEL, SESSION_BACKENDS, backendIdOf } from './sessionBackend'
import type { BackendId } from './types'

export type DefaultsSeenOnEachAccount = Record<string, string[]>
export type DefaultModelsSeen = Partial<Record<BackendId, DefaultsSeenOnEachAccount>>

const namesIn = (ids: unknown): string[] =>
  Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []

export function cleanDefaultModelsSeen(raw: unknown): DefaultModelsSeen {
  if (!raw || typeof raw !== 'object') return {}
  return Object.fromEntries(
    Object.entries(raw).flatMap(([key, accounts]) =>
      backendIdOf(key) && accounts && typeof accounts === 'object' && !Array.isArray(accounts)
        ? [
            [
              key,
              Object.fromEntries(
                Object.entries(accounts).flatMap(([account, ids]) =>
                  Array.isArray(ids) ? [[account, namesIn(ids)]] : []
                )
              )
            ]
          ]
        : []
    )
  )
}

export function defaultModelsSeenBeforeThisUpgrade(
  accounts: readonly { name: string; kind: AccountKindId }[]
): DefaultModelsSeen {
  return Object.fromEntries(
    SESSION_BACKENDS.flatMap((backend) => {
      const earlier = agentManifest(backend).earlierDefaultModels
      const its = accounts.filter((a) => agentOfAccountKind(a.kind) === backend)
      return its.length && earlier
        ? [[backend, Object.fromEntries(its.map((a) => [a.name, [...earlier]]))]]
        : []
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

export function defaultModelCard(
  backend: BackendId,
  now: string,
  before: string | undefined,
  accounts: readonly string[]
): InboxCardInput {
  const label = BACKEND_LABEL[backend]
  const line = (when: string, model: string): { text: string } => ({
    text: `${when}: ${model} — ${priceLine(backend, model)}`
  })
  const onAccounts = `${accounts.length > 1 ? 'accounts' : 'account'} ${accounts.join(', ')}`
  return {
    key: `default-model:${backend}:${now}`,
    title: `${label}'s default model is now ${now}`,
    level: 'normal',
    blocks: [
      { type: 'facts', items: [...(before ? [line('Before', before)] : []), line('Now', now)] },
      {
        type: 'text',
        text: `A ${label} tab on this Mac with no model named for it, its workspace or in Koloft's settings runs ${now} on ${onAccounts}, unless ${label}'s own settings name a model. Prices are ${agentManifest(backend).maker}'s API prices per million tokens; a subscription plan is not billed per token.`
      }
    ],
    links: [
      {
        label: 'Pick a default model',
        to: { type: 'model-setting', setting: { at: 'koloft', backend } }
      }
    ]
  }
}

export function afterTheAccountsModelListsRead(
  backend: BackendId,
  seen: DefaultsSeenOnEachAccount | undefined,
  lists: readonly ListOfAnAccount[]
): { seen: DefaultsSeenOnEachAccount; cards: InboxCardInput[] } | undefined {
  const next = { ...seen }
  const moved = new Map<string, { before: string | undefined; accounts: string[] }>()
  let changed = false
  for (const { account, listed } of lists) {
    const now = listed?.find((m) => m.isDefault)?.id
    const was = next[account]
    if (!now || was?.includes(now)) continue
    next[account] = [...(was ?? []), now]
    changed = true
    if (!was) continue
    const card = moved.get(now)
    if (card) card.accounts.push(account)
    else moved.set(now, { before: was.at(-1), accounts: [account] })
  }
  if (!changed) return undefined
  return {
    seen: next,
    cards: [...moved].map(([now, { before, accounts }]) =>
      defaultModelCard(backend, now, before, accounts)
    )
  }
}
