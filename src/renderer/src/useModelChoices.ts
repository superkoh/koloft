import { useEffect, useState } from 'react'
import type { BackendId, CronEffort } from '@shared/types'
import { BACKEND_LABEL } from '@shared/sessionBackend'
import { NAMED_MODELS, effortsFor } from '@shared/cronModels'
import { listsModels } from '@shared/sessionPicks'
import {
  shortModelName,
  type ModelChoices,
  type OfferedModel,
  type WhyNoModelsListed
} from '@shared/modelNames'

export interface PickerModels {
  backend: BackendId
  models: OfferedModel[]
  everyAccountListed: boolean
  note?: string
  effortsOf(model: string | undefined): readonly CronEffort[]
}

const WHY_NONE_ARE_LISTED: Record<WhyNoModelsListed, (agent: string) => string> = {
  'no account': (agent) => `No ${agent} account is on and signed in — Settings ▸ Accounts.`,
  'not read': (agent) => `Koloft could not read the model list of any ${agent} account.`,
  reading: (agent) => `Reading the models of your ${agent} accounts…`
}

const lastSeen = new Map<BackendId, ModelChoices>()

const namedChoices = (backend: BackendId): ModelChoices => ({
  models: NAMED_MODELS[backend].map((m) => ({
    id: m.id,
    label: m.label,
    efforts: [...effortsFor(backend, m.id)]
  })),
  everyAccountListed: false
})

const shownAtFirst = (backend: BackendId): ModelChoices =>
  listsModels(backend) ? (lastSeen.get(backend) ?? { notListed: 'reading' }) : namedChoices(backend)

export function useModelChoices(backend: BackendId): PickerModels {
  const [choices, setChoices] = useState(() => shownAtFirst(backend))
  useEffect(() => {
    setChoices(shownAtFirst(backend))
    if (!listsModels(backend)) return
    let live = true
    const show = (read: ModelChoices | undefined): void => {
      if (!read || !live) return
      lastSeen.set(backend, read)
      setChoices(read)
    }
    void (async () => {
      if (!lastSeen.has(backend)) show(await window.api.models.choices(backend, false))
      show(await window.api.models.choices(backend, true))
    })()
    return () => {
      live = false
    }
  }, [backend])
  const models = 'models' in choices ? choices.models : []
  return {
    backend,
    models,
    everyAccountListed: 'models' in choices && choices.everyAccountListed,
    ...('notListed' in choices && {
      note: WHY_NONE_ARE_LISTED[choices.notListed](BACKEND_LABEL[backend])
    }),
    effortsOf: (model) =>
      (model && models.find((m) => m.id === shortModelName(backend, model))?.efforts) ||
      effortsFor(backend, model)
  }
}
