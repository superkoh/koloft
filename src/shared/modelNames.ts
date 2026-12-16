import { agentManifest } from '@core/agent/registry'
import { CRON_EFFORTS, isCronEffort, type CronEffort } from './efforts'
import { isVersionWord, withoutBrandOrVersion } from './modelIdWords'
import type { BackendId } from './types'

export interface ListedModel {
  id: string
  efforts: CronEffort[]
}

export interface OfferedModel {
  id: string
  label: string
  efforts: CronEffort[]
}

export type WhyNoModelsListed = 'no account' | 'not read' | 'reading'

export type ModelChoices =
  { models: OfferedModel[]; everyAccountListed: boolean } | { notListed: WhyNoModelsListed }

export const shortModelName = (backend: BackendId, id: string): string =>
  withoutBrandOrVersion(id, agentManifest(backend).brandWordStartingItsModelIds)

export const namesOneVersion = (backend: BackendId, id: string): boolean =>
  shortModelName(backend, id) !== id

export const withoutItsEffort = (id: string): string => {
  const cut = id.lastIndexOf('-')
  return isCronEffort(id.slice(cut + 1)) ? id.slice(0, cut) : id
}

export function pickedModelName(backend: BackendId, id: string): string {
  const short = shortModelName(backend, id)
  const agent = agentManifest(backend)
  const known =
    agent.flags.listsTheModelsAnAccountCanRun || agent.namedModels.some((m) => m.id === short)
  return known ? short : id
}

export const pickedModelLabel = (backend: BackendId, id: string): string =>
  modelLabel(pickedModelName(backend, id))

export function modelLabel(short: string): string {
  if (/\d/.test(short)) return short
  return short
    .split('-')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

const versionOf = (id: string): number[] =>
  id
    .split('-')
    .filter(isVersionWord)
    .flatMap((word) => word.split('.').map(Number))

export function isNewer(a: string, b: string): boolean {
  const [x, y] = [versionOf(a), versionOf(b)]
  for (let i = 0; i < Math.max(x.length, y.length); i++)
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0)
  return false
}

export function newestNamed(
  backend: BackendId,
  short: string,
  listed: readonly ListedModel[]
): ListedModel | undefined {
  return listed
    .filter((m) => shortModelName(backend, m.id) === short)
    .reduce<ListedModel | undefined>(
      (best, m) => (!best || isNewer(m.id, best.id) ? m : best),
      undefined
    )
}

export function modelsOfEveryAccount(
  backend: BackendId,
  lists: readonly (readonly ListedModel[] | undefined)[]
): ModelChoices {
  const read = lists.filter((list): list is readonly ListedModel[] => !!list?.length)
  if (!read.length) return { notListed: 'not read' }
  const efforts = new Map<string, Set<CronEffort>>()
  for (const list of read)
    for (const short of new Set(list.map((m) => shortModelName(backend, m.id)))) {
      const taken = efforts.get(short) ?? new Set<CronEffort>()
      newestNamed(backend, short, list)?.efforts.forEach((e) => taken.add(e))
      efforts.set(short, taken)
    }
  return {
    models: [...efforts].map(([id, taken]) => ({
      id,
      label: modelLabel(id),
      efforts: CRON_EFFORTS.filter((e) => taken.has(e))
    })),
    everyAccountListed: read.length === lists.length
  }
}
