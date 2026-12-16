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
import type { BackendId, CronEffort, ModelOnAccounts, OwnPick } from './types'

export interface ListOfAnAccount {
  account: string
  listed: readonly ListedModel[] | undefined
}

export type WhyItCannotStart =
  'no account has it' | 'lists not read' | 'no account takes the effort'

export interface ModelFound {
  ok: true
  pick: OwnPick
  onAccounts: ModelOnAccounts
}

export type ModelCheck = ModelFound | { ok: false; why: WhyItCannotStart; label: string }

function onTheList(
  backend: BackendId,
  wanted: string,
  listed: readonly ListedModel[],
  exactOnly: boolean
): ListedModel | undefined {
  const exact = listed.find((m) => m.id === wanted)
  if (exactOnly) return exact
  for (const name of new Set([wanted, withoutItsEffort(wanted)])) {
    const found = newestNamed(backend, shortModelName(backend, name), listed)
    if (found) return found
  }
  return exact
}

const newer = (a: ListedModel, b: ListedModel): ListedModel => (isNewer(b.id, a.id) ? b : a)

// AGY§21
function effortItNames(
  wanted: string,
  found: readonly { model: ListedModel }[]
): CronEffort | undefined {
  const base = withoutItsEffort(wanted)
  if (base === wanted || found.some(({ model }) => model.id === wanted)) return undefined
  return wanted.slice(base.length + 1) as CronEffort
}

export function checkModel(
  backend: BackendId,
  asked: OwnPick,
  lists: readonly ListOfAnAccount[],
  namedAsIs = false
): ModelCheck {
  const asIs = (model: string | undefined, onAccounts: ModelOnAccounts = {}): ModelCheck => ({
    ok: true,
    pick: ownPickOf(model, asked.effort) ?? {},
    onAccounts
  })
  const wanted = asked.model
  if (!wanted) return asIs(undefined)
  if (!listsModels(backend)) return asIs(namedAsIs ? wanted : pickedModelName(backend, wanted))
  if (!lists.length) return asIs(wanted)
  const exactOnly = namedAsIs && lists.some(({ listed }) => listed?.some((m) => m.id === wanted))
  const found = lists.map(({ account, listed }) => ({
    account,
    model: listed?.length ? (onTheList(backend, wanted, listed, exactOnly) ?? null) : undefined
  }))
  const has = found.flatMap(({ account, model }) => (model ? [{ account, model }] : []))
  const label = modelLabel(pickedModelName(backend, withoutItsEffort(wanted)))
  if (has.length) {
    const effort = asked.effort ?? effortItNames(wanted, has)
    const takes = effort ? has.filter(({ model }) => model.efforts.includes(effort)) : has
    if (!takes.length) return { ok: false, why: 'no account takes the effort', label }
    return {
      ok: true,
      pick: ownPickOf(takes.map((h) => h.model).reduce(newer).id, effort) ?? {},
      onAccounts: Object.fromEntries(takes.map(({ account, model }) => [account, model.id]))
    }
  }
  const unread = found.filter(({ model }) => model === undefined)
  if (!unread.length) return { ok: false, why: 'no account has it', label }
  if (!namesOneVersion(wanted)) return { ok: false, why: 'lists not read', label }
  return asIs(wanted, Object.fromEntries(unread.map(({ account }) => [account, wanted])))
}
