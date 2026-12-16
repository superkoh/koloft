import { takenEffort } from './cronModels'
import {
  isNewer,
  modelLabel,
  namesOneVersion,
  newestNamed,
  pickedModelName,
  shortModelName,
  withoutItsEffort,
  type ListedModel
} from './modelNames'
import { listsModels, ownPickOf } from './sessionPicks'
import type { BackendId, ModelOnAccounts, OwnPick } from './types'

export interface ListOfAnAccount {
  account: string
  listed: readonly ListedModel[] | undefined
}

export type WhyItCannotStart = 'no account has it' | 'lists not read'

export interface ModelFound {
  ok: true
  pick: OwnPick
  onAccounts: ModelOnAccounts
}

export type ModelCheck = ModelFound | { ok: false; why: WhyItCannotStart; label: string }

function onTheList(
  backend: BackendId,
  named: string,
  listed: readonly ListedModel[]
): ListedModel | undefined {
  for (const name of new Set([named, withoutItsEffort(named)])) {
    const found = newestNamed(backend, shortModelName(backend, name), listed)
    if (found) return found
  }
  return listed.find((m) => m.id === named)
}

const newer = (a: ListedModel, b: ListedModel): ListedModel => (isNewer(b.id, a.id) ? b : a)

export function checkModel(
  backend: BackendId,
  asked: OwnPick,
  lists: readonly ListOfAnAccount[]
): ModelCheck {
  const asIs = (model: string | undefined, onAccounts: ModelOnAccounts = {}): ModelCheck => ({
    ok: true,
    pick: ownPickOf(model, takenEffort(backend, model, asked.effort)) ?? {},
    onAccounts
  })
  const named = asked.model
  if (!named) return asIs(undefined)
  if (!listsModels(backend)) return asIs(pickedModelName(backend, named))
  if (!lists.length) return asIs(named)
  const found = lists.map(({ account, listed }) => ({
    account,
    model: listed?.length ? (onTheList(backend, named, listed) ?? null) : undefined
  }))
  const has = found.flatMap(({ account, model }) => (model ? [{ account, model }] : []))
  if (has.length) {
    const newest = has.map((h) => h.model).reduce(newer)
    const effort =
      asked.effort && has.every(({ model }) => model.efforts.includes(asked.effort!))
        ? asked.effort
        : undefined
    return {
      ok: true,
      pick: ownPickOf(newest.id, effort) ?? {},
      onAccounts: Object.fromEntries(has.map(({ account, model }) => [account, model.id]))
    }
  }
  const unread = found.filter(({ model }) => model === undefined)
  const label = modelLabel(pickedModelName(backend, withoutItsEffort(named)))
  if (!unread.length) return { ok: false, why: 'no account has it', label }
  if (!namesOneVersion(backend, named)) return { ok: false, why: 'lists not read', label }
  return asIs(named, Object.fromEntries(unread.map(({ account }) => [account, named])))
}
