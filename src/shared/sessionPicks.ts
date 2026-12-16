import { TASK_TIERS, type ModelPick as Pick, type TaskTier } from '@core/agent/manifest'
import { agentManifest, ofEachAgent } from '@core/agent/registry'
import { CRON_EFFORTS, isCronEffort, type BackendId, type CronEffort, type OwnPick } from './types'
import { BACKEND_LABEL } from './sessionBackend'
import { NAMED_MODELS, effortsFor, namedModel } from './cronModels'
import { isValidModelName } from './cronNames'
import { newestNamed, withoutItsEffort, type ListedModel } from './modelNames'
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

export type { ListedModel }

export interface PickFacts {
  standInForTheStrongestModel: Pick | null
  listed?: ListedModel[]
}

export const knownEfforts = (values: unknown[]): CronEffort[] =>
  CRON_EFFORTS.filter((e) => values.includes(e))

const lastKnown = (backend: BackendId): ListedModel[] =>
  NAMED_MODELS[backend]
    .filter((m) => !m.notOnEveryAccount)
    .map((m) => ({ id: m.id, efforts: [...effortsFor(backend, m.id)] }))

function runsOn(
  backend: BackendId,
  wanted: string,
  listed: ListedModel[]
): { model?: ListedModel; fellBack: boolean } {
  const found = listed.find((m) => m.id === wanted) ?? newestNamed(backend, wanted, listed)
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

export const listsModels = (backend: BackendId): boolean =>
  agentManifest(backend).flags.listsTheModelsAnAccountCanRun

const familyItEndsIn = (backend: BackendId, id: string): string | undefined =>
  familyNamesOf(backend).find((family) => id.endsWith(`-${family}`))

const familyOfANamedModel = (backend: BackendId, id: string): string | undefined =>
  namedModel(backend, id) ? familyItEndsIn(backend, id) : undefined

function runsOnAsked(
  backend: BackendId,
  named: string,
  models: ListedModel[]
): { model?: ListedModel; fellBack: boolean } {
  const wanted = models.some((m) => m.id === named)
    ? named
    : (familyOfANamedModel(backend, named) ?? named)
  const ran = runsOn(backend, wanted, models)
  return { model: ran.model, fellBack: ran.fellBack || wanted !== named }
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
  const { model, fellBack } = runsOnAsked(backend, named, listed)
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
