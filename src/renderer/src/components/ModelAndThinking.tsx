import { useState, type JSX } from 'react'
import { CRON_EFFORTS, type BackendId, type CronEffort, type OwnPick } from '@shared/types'
import { BACKEND_LABEL } from '@shared/sessionBackend'
import { modelLabel, pickedModelLabel, pickedModelName } from '@shared/modelNames'
import type { PickerModels } from '../useModelChoices'

const EFFORT_LABEL: Record<CronEffort, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max'
}

export function effortLabel(effort: CronEffort): string {
  return EFFORT_LABEL[effort]
}

export const ownModelHint = (label: string): string =>
  `Default = the model ${label} itself starts on.`
export const ownEffortHint = (label: string): string =>
  `How hard ${label} thinks before it answers. Same as usual = what ${label} itself uses.`

export const KOLOFT_DEFAULT_MODEL = 'Settings ▸ Sessions ▸ Default model'

export function pickWords(backend: BackendId, pick: OwnPick | undefined): string {
  return [
    pick?.model ? pickedModelLabel(backend, pick.model) : `${BACKEND_LABEL[backend]}'s own`,
    pick?.effort && effortLabel(pick.effort)
  ]
    .filter(Boolean)
    .join(' · ')
}

export function useFieldFocus(): {
  inputCls(key: string): string
  focusProps(key: string): { onFocus: () => void; onBlur: () => void }
} {
  const [focused, setFocused] = useState('')
  return {
    inputCls: (key) => 'cb-input' + (focused === key ? ' focus' : ''),
    focusProps: (key) => ({
      onFocus: () => setFocused(key),
      onBlur: () => setFocused((k) => (k === key ? '' : k))
    })
  }
}

export function ModelAndThinking(p: {
  choices: PickerModels
  model: string
  unsetModel: string
  onModel(model: string): void
  modelHint?: string
  efforts: readonly CronEffort[]
  effort: CronEffort | ''
  unsetEffort: string
  onEffort(effort: CronEffort | ''): void
  effortHint: string
}): JSX.Element {
  const picked = p.model && pickedModelName(p.choices.backend, p.model)
  const offered = p.choices.models.map((m) => ({ value: m.id, label: m.label }))
  const modelChips = [
    { value: '', label: p.unsetModel },
    ...offered,
    ...(picked && !offered.some((c) => c.value === picked)
      ? [{ value: picked, label: modelLabel(picked) }]
      : [])
  ]
  const effortChips: { value: CronEffort | ''; label: string }[] = [
    { value: '', label: p.unsetEffort },
    ...CRON_EFFORTS.filter((e) => p.efforts.includes(e)).map((e) => ({
      value: e,
      label: EFFORT_LABEL[e]
    }))
  ]
  return (
    <>
      <span className="flabel">Model</span>
      <div className="fcol">
        <div className="chips">
          {modelChips.map((c) => (
            <button
              key={c.value}
              className={'chip' + (picked === c.value ? ' on' : '')}
              onClick={() => p.onModel(c.value)}
            >
              {c.label}
            </button>
          ))}
        </div>
        {p.choices.note && <p className="field-hint">{p.choices.note}</p>}
        {p.modelHint && <p className="field-hint">{p.modelHint}</p>}
      </div>

      <span className="flabel">Thinking</span>
      <div className="fcol">
        <div className="chips">
          {effortChips.map((c) => (
            <button
              key={c.label}
              className={'chip' + (p.effort === c.value ? ' on' : '')}
              onClick={() => p.onEffort(c.value)}
            >
              {c.label}
            </button>
          ))}
        </div>
        <p className="field-hint">{p.effortHint}</p>
      </div>
    </>
  )
}
