import { TASK_TIERS, type ModelPick as Pick, type TaskTier } from '@core/agent/manifest'
import { agentManifest, ofEachAgent } from '@core/agent/registry'
import { CRON_EFFORTS, isCronEffort, type BackendId, type CronEffort, type OwnPick } from './types'
import { BACKEND_LABEL } from './sessionBackend'
import { NAMED_MODELS, effortsFor, namedModel, takenEffort } from './cronModels'
import { isValidModelName } from './cronNames'
import { isRecord } from './workbenchState'

export const TIER_PICKS: Record<BackendId, Record<TaskTier, Pick>> = ofEachAgent(
  (id) => agentManifest(id).picksByTaskTier
)

export const pickFlags = (pick: Pick): string => `--model ${pick.model} --effort ${pick.effort}`

export const familyNamesOf = (backend: BackendId): string[] => [
  ...new Set(
    [
      ...TASK_TIERS.flatMap((tier) => [
        TIER_PICKS[backend][tier].model,
        tier === 'normal' ? agentManifest(backend).normalTaskFamilyEveryAccountHas : undefined
      ]),
      agentManifest(backend).strongestModelFamily
    ].filter((family): family is string => !!family)
  )
]

export const familyModelOf = (backend: BackendId, model: string | undefined): boolean =>
  !!model && familyNamesOf(backend).includes(model)

export const tierPicksOf = (backend: BackendId): string =>
  TASK_TIERS.map((tier) => `${tier}: ${pickFlags(TIER_PICKS[backend][tier])}`).join('; ')

export const tiersOf = (backend: BackendId): string =>
  `${BACKEND_LABEL[backend]}: ${tierPicksOf(backend)}`

export interface ListedModel {
  id: string
  efforts: CronEffort[]
}

export interface PickFacts {
  standInForTheStrongestModel: Pick | null
  listed?: ListedModel[]
}

export const knownEfforts = (values: unknown[]): CronEffort[] =>
  CRON_EFFORTS.filter((e) => values.includes(e))

const namedAsListed = (backend: BackendId, onEveryAccountOnly: boolean): ListedModel[] =>
  NAMED_MODELS[backend]
    .filter((m) => !onEveryAccountOnly || !m.notOnEveryAccount)
    .map((m) => ({ id: m.id, efforts: [...effortsFor(backend, m.id)] }))

const lastKnown = (backend: BackendId): ListedModel[] => namedAsListed(backend, true)

function versionOf(id: string): number[] {
  return (id.match(/\d+(?:\.\d+)*/)?.[0] ?? '0').split('.').map(Number)
}

function newer(a: string, b: string): boolean {
  const [x, y] = [versionOf(a), versionOf(b)]
  for (let i = 0; i < Math.max(x.length, y.length); i++)
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0)
  return false
}

export function newestOf(family: string, listed: ListedModel[]): ListedModel | undefined {
  return listed
    .filter((m) => m.id.endsWith(`-${family}`))
    .reduce<ListedModel | undefined>(
      (best, m) => (!best || newer(m.id, best.id) ? m : best),
      undefined
    )
}

function runsOn(
  backend: BackendId,
  wanted: string,
  listed: ListedModel[]
): { model?: ListedModel; fellBack: boolean } {
  const found = listed.find((m) => m.id === wanted) ?? newestOf(wanted, listed)
  if (found) return { model: found, fellBack: false }
  const stand = TIER_PICKS[backend].normal.model
  const instead =
    wanted === agentManifest(backend).strongestModelFamily
      ? stand
      : wanted === stand || onceOnEveryAccount(backend, wanted)
        ? agentManifest(backend).normalTaskFamilyEveryAccountHas
        : undefined
  return { model: instead ? runsOn(backend, instead, listed).model : undefined, fellBack: true }
}

const withoutItsEffort = (id: string): string => {
  const cut = id.lastIndexOf('-')
  return isCronEffort(id.slice(cut + 1)) ? id.slice(0, cut) : id
}

const onceOnEveryAccount = (backend: BackendId, model: string): boolean =>
  (agentManifest(backend).modelsSomeAccountsNoLongerList ?? []).some(
    (id) => id === withoutItsEffort(model) || id.endsWith(`-${model}`)
  )

const runsInstead = (read: boolean, wanted: string, instead: string): string =>
  read
    ? `This account has no ${wanted} model, so it runs on ${instead}.`
    : `Koloft could not read this account's models, so it runs on ${instead}.`

const highestTakenUpTo = (asked: CronEffort, model: ListedModel): CronEffort | undefined =>
  CRON_EFFORTS.slice(0, CRON_EFFORTS.indexOf(asked) + 1)
    .filter((e) => model.efforts.includes(e))
    .pop()

const effortOn = (
  model: ListedModel,
  asked: CronEffort | undefined,
  fellBack: boolean
): CronEffort | undefined =>
  !asked
    ? undefined
    : fellBack
      ? highestTakenUpTo(asked, model)
      : model.efforts.includes(asked)
        ? asked
        : undefined

const onModelAt = (id: string, effort: CronEffort | undefined, asked?: CronEffort): string =>
  effort && effort !== asked ? `${id} at ${effort}` : id

export const ownPickOf = (model?: string, effort?: CronEffort): OwnPick | undefined =>
  model || effort ? { ...(model && { model }), ...(effort && { effort }) } : undefined

export function cleanOwnPick(raw: unknown): OwnPick | undefined {
  if (!isRecord(raw)) return undefined
  return ownPickOf(
    typeof raw.model === 'string' && isValidModelName(raw.model) ? raw.model : undefined,
    isCronEffort(raw.effort) ? raw.effort : undefined
  )
}

export function familyEfforts(
  backend: BackendId,
  listed: ListedModel[] | undefined
): Record<string, CronEffort[]> {
  const list = listed?.length ? listed : namedAsListed(backend, false)
  return Object.fromEntries(
    familyNamesOf(backend).flatMap((family) => {
      const model = runsOn(backend, family, list).model
      return model ? [[family, model.efforts]] : []
    })
  )
}

export function effortsOfAPick(
  byFamily: Partial<Record<BackendId, Record<string, CronEffort[]>>> | null,
  backend: BackendId,
  model: string | undefined
): readonly CronEffort[] {
  const ofBackend = byFamily?.[backend]
  return (
    (model && ofBackend && Object.hasOwn(ofBackend, model) && ofBackend[model]) ||
    effortsFor(backend, model)
  )
}

export function aFamilyNameTakesOtherEffortsThanItsModel(backend: BackendId): boolean {
  const byModel = familyEfforts(backend, undefined)
  return familyNamesOf(backend).some(
    (family) => !!byModel[family] && effortsFor(backend, family).join() !== byModel[family].join()
  )
}

export interface OwnPickResolved {
  pick: OwnPick
  note?: string
}

export const listsModels = (backend: BackendId): boolean =>
  agentManifest(backend).flags.listsTheModelsAnAccountCanRun

const familyItEndsIn = (backend: BackendId, id: string): string | undefined =>
  familyNamesOf(backend).find((family) => id.endsWith(`-${family}`))

const familyOfANamedModel = (backend: BackendId, id: string): string | undefined =>
  namedModel(backend, id) ? familyItEndsIn(backend, id) : undefined

const familyOfAModelSomeAccountsLack = (backend: BackendId, id: string): string | undefined =>
  namedModel(backend, id)?.notOnEveryAccount ? familyItEndsIn(backend, id) : undefined

function runsOnAsked(
  backend: BackendId,
  named: string,
  models: ListedModel[],
  familyOf: (backend: BackendId, id: string) => string | undefined
): { model?: ListedModel; fellBack: boolean } {
  const wanted = models.some((m) => m.id === named) ? named : (familyOf(backend, named) ?? named)
  const ran = runsOn(backend, wanted, models)
  return { model: ran.model, fellBack: ran.fellBack || wanted !== named }
}

const checkedEvenUnread = (backend: BackendId, model: string): boolean =>
  familyModelOf(backend, model) ||
  onceOnEveryAccount(backend, model) ||
  !!familyOfAModelSomeAccountsLack(backend, model)

// AGY§21
function idAndLevel(backend: BackendId, model: string): { id: string; level?: CronEffort } {
  const [only, ...more] = effortsFor(backend, model)
  return only && !more.length && model.endsWith(`-${only}`)
    ? { id: model.slice(0, -only.length - 1), level: only }
    : { id: model }
}

export const needsTheAccountsModels = (backend: BackendId, model: string | undefined): boolean =>
  !!model && listsModels(backend) && checkedEvenUnread(backend, idAndLevel(backend, model).id)

function namedButNotOnEveryAccount(backend: BackendId, id: string): boolean {
  const { modelEveryAccountTakes, normalTaskFamilyEveryAccountHas } = agentManifest(backend)
  return (
    !!namedModel(backend, id) &&
    id !== modelEveryAccountTakes &&
    !(normalTaskFamilyEveryAccountHas && id.endsWith(`-${normalTaskFamilyEveryAccountHas}`))
  )
}

export const aNamedModelToCheck = (
  backend: BackendId,
  model: string | undefined,
  fromTheOwner: boolean
): boolean =>
  fromTheOwner &&
  !!model &&
  listsModels(backend) &&
  namedButNotOnEveryAccount(backend, idAndLevel(backend, model).id)

export function resolveOwnPick(
  backend: BackendId,
  asked: OwnPick,
  listed: ListedModel[] | undefined,
  fromTheOwner: boolean
): OwnPickResolved {
  const named = asked.model
  const asItIs = { pick: ownPickOf(named, takenEffort(backend, named, asked.effort)) ?? {} }
  if (!named || !listsModels(backend)) return asItIs
  const { id, level } = idAndLevel(backend, named)
  const checked = checkedEvenUnread(backend, id)
  const read = !!listed?.length
  if (!checked && !(read && fromTheOwner && namedButNotOnEveryAccount(backend, id))) return asItIs
  const wanted = level ?? asked.effort
  const models = read ? listed! : lastKnown(backend)
  const ran = runsOnAsked(backend, id, models, familyOfANamedModel)
  if (!ran.model) {
    const pick = ownPickOf(undefined, takenEffort(backend, undefined, wanted)) ?? {}
    return { pick, note: runsInstead(read, named, `${BACKEND_LABEL[backend]}'s own model`) }
  }
  const taken = effortOn(ran.model, wanted, ran.fellBack)
  const effort = taken ?? (level && highestTakenUpTo(level, ran.model))
  const pick = ownPickOf(ran.model.id, effort) ?? {}
  if (!ran.fellBack && effort === taken) return level || !checked ? asItIs : { pick }
  return { pick, note: runsInstead(read, named, onModelAt(ran.model.id, effort, wanted)) }
}

export type ResolvedPick = { ok: true; pick: Pick; note?: string } | { ok: false; error: string }

const familiesOf = (listed: ListedModel[]): string =>
  listed.map((m) => `${m.id} (${m.efforts.join('|')})`).join(', ')

export function resolvePick(backend: BackendId, asked: Pick, facts: PickFacts): ResolvedPick {
  const strongest = agentManifest(backend).strongestModelFamily
  const standIn = facts.standInForTheStrongestModel
  if (standIn && asked.model.split('-').includes(strongest))
    return {
      ok: true,
      pick: standIn,
      note: `No ${BACKEND_LABEL[backend]} account has ${strongest} allowance left, so it runs on ${pickFlags(standIn)}.`
    }
  if (!listsModels(backend)) return { ok: true, pick: asked }
  const read = !!facts.listed?.length
  const listed = facts.listed?.length ? facts.listed : lastKnown(backend)
  // AGY§21
  const namesItsEffort = `-${asked.effort}`
  const named = asked.model.endsWith(namesItsEffort)
    ? asked.model.slice(0, -namesItsEffort.length)
    : asked.model
  const { model, fellBack } = runsOnAsked(backend, named, listed, familyOfANamedModel)
  if (!model)
    return {
      ok: false,
      error: `${BACKEND_LABEL[backend]} has no model "${named}" for this account; it has ${familiesOf(listed)}.`
    }
  const effort = effortOn(model, asked.effort, fellBack)
  if (!effort)
    return {
      ok: false,
      error: `${model.id} does not take --effort ${asked.effort}; it takes ${model.efforts.join(', ')}.`
    }
  return {
    ok: true,
    pick: { model: model.id, effort },
    ...(fellBack && { note: runsInstead(read, named, onModelAt(model.id, effort, asked.effort)) })
  }
}
