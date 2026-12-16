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
import { effortsFor } from './cronModels'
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
  const exact =
    listed.find((m) => m.id === wanted) ??
    (effortInItsId(backend, wanted)
      ? listed.find((m) => m.id === withoutItsEffort(wanted))
      : undefined)
  if (exactOnly) return exact
  for (const name of new Set([wanted, withoutItsEffort(wanted)])) {
    const found = newestNamed(backend, shortModelName(backend, name), listed)
    if (found) return found
  }
  return exact
}

const newer = (a: ListedModel, b: ListedModel): ListedModel => (isNewer(b.id, a.id) ? b : a)

// AGY§21
function effortInItsId(backend: BackendId, model: string): CronEffort | undefined {
  const takes = effortsFor(backend, model)
  const named = model.slice(withoutItsEffort(model).length + 1)
  return takes.length === 1 && takes[0] === named ? takes[0] : undefined
}

export function withTheEffortItsModelNames(
  backend: BackendId,
  pick: OwnPick | undefined
): OwnPick | undefined {
  const effort = pick?.model && !pick.effort ? effortInItsId(backend, pick.model) : undefined
  return effort ? { ...pick, effort } : pick
}

export function checkModel(
  backend: BackendId,
  asked: OwnPick,
  lists: readonly ListOfAnAccount[],
  namedAsIs = false
): ModelCheck {
  asked = withTheEffortItsModelNames(backend, asked) ?? asked
  const labelOf = (model: string): string =>
    modelLabel(pickedModelName(backend, withoutItsEffort(model)))
  const asIs = (model: string | undefined, onAccounts: ModelOnAccounts = {}): ModelCheck =>
    model && asked.effort && !effortsFor(backend, model).includes(asked.effort)
      ? {
          ok: false,
          why: 'no account takes the effort',
          label: labelOf(model)
        }
      : { ok: true, pick: ownPickOf(model, asked.effort) ?? {}, onAccounts }
  const wanted = asked.model
  if (!wanted) return asIs(undefined)
  if (!listsModels(backend)) return asIs(namedAsIs ? wanted : pickedModelName(backend, wanted))
  if (!lists.length) return asIs(wanted)
  const exactOnly =
    namedAsIs &&
    (namesOneVersion(wanted) || lists.some(({ listed }) => listed?.some((m) => m.id === wanted)))
  const found = lists.map(({ account, listed }) => ({
    account,
    model: listed?.length ? (onTheList(backend, wanted, listed, exactOnly) ?? null) : undefined
  }))
  const has = found.flatMap(({ account, model }) => (model ? [{ account, model }] : []))
  const unread = found.filter(({ model }) => model === undefined)
  const label = labelOf(wanted)
  const effort = asked.effort
  const takes = effort ? has.filter(({ model }) => model.efforts.includes(effort)) : has
  if (takes.length)
    return {
      ok: true,
      pick: ownPickOf(takes.map((h) => h.model).reduce(newer).id, effort) ?? {},
      onAccounts: Object.fromEntries(takes.map(({ account, model }) => [account, model.id]))
    }
  if (!unread.length)
    return {
      ok: false,
      why: has.length ? 'no account takes the effort' : 'no account has it',
      label
    }
  if (!namesOneVersion(wanted)) return { ok: false, why: 'lists not read', label }
  return asIs(wanted, Object.fromEntries(unread.map(({ account }) => [account, wanted])))
}
