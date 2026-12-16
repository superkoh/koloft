import { agentManifest } from '@core/agent/registry'
import { CRON_EFFORTS, isCronEffort, type CronEffort } from './efforts'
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

export type ModelChoices = { models: OfferedModel[] } | { notListed: WhyNoModelsListed }

const isVersion = (word: string): boolean => /^\d+(\.\d+)*$/.test(word)

export function shortModelName(backend: BackendId, id: string): string {
  const words = id.split('-')
  const withoutEffort = words.length > 1 && isCronEffort(words.at(-1)) ? words.slice(0, -1) : words
  const brand = agentManifest(backend).brandWordStartingItsModelIds
  const kept = withoutEffort.filter((word, i) => !isVersion(word) && !(i === 0 && word === brand))
  return kept.length ? kept.join('-') : id
}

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
    .filter(isVersion)
    .flatMap((word) => word.split('.').map(Number))

export function newer(a: string, b: string): boolean {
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
      (best, m) => (!best || newer(m.id, best.id) ? m : best),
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
    }))
  }
}
