import { useState, type JSX } from 'react'
import type { BackendId, OwnPick } from '@shared/types'
import { BACKEND_LABEL, SESSION_BACKENDS } from '@shared/sessionBackend'
import { ownPickOf } from '@shared/sessionPicks'
import { IconChevronDown, IconChevronUp } from '../../icons'
import { useStore } from '../../store'
import { useModelChoices } from '../../useModelChoices'
import { usePickAgain } from '../../usePickAgain'
import {
  ModelAndThinking,
  modelNoAccountHas,
  ownEffortHint,
  ownModelHint,
  pickWords
} from '../ModelAndThinking'
import { useSettingsUpdate } from './useSettingsUpdate'
import '../../cronJobs.css'

const ROW_NOTE =
  "A new session starts on this unless its workspace's Session defaults, a scheduled task, you or your instructions name another."

function DefaultModelRow({ backend }: { backend: BackendId }): JSX.Element {
  const all = useStore((s) => s.settings.koloftPicks)
  const update = useSettingsUpdate()
  const [open, setOpen] = useState(false)
  const choices = useModelChoices(backend)
  const label = BACKEND_LABEL[backend]
  const pick = all[backend]

  const save = (next: OwnPick | undefined): void => {
    const { [backend]: _former, ...others } = all
    update({ koloftPicks: next ? { ...others, [backend]: next } : others })
  }
  const withModel = (model: string | undefined): void => {
    const effort = pick?.effort
    save(ownPickOf(model, effort && choices.effortsOf(model).includes(effort) ? effort : undefined))
  }
  const summary = pickWords(backend, pick)
  const Chevron = open ? IconChevronUp : IconChevronDown
  const row = usePickAgain(
    (asked) => asked.at === 'koloft' && asked.backend === backend,
    () => setOpen(true)
  )
  const gone = !!modelNoAccountHas(choices, pick?.model)

  return (
    <>
      <div className="set-row" ref={row}>
        <div className="set-lab">
          <b>{label}</b>
          <small>{ROW_NOTE}</small>
        </div>
        <button
          className={gone ? 'mini danger' : 'mini'}
          aria-expanded={open}
          aria-label={`${label} default model: ${summary}`}
          onClick={() => setOpen(!open)}
        >
          {summary}
          <Chevron size={14} />
        </button>
      </div>
      {open && (
        <div className="set-row child">
          <div className="fgrid">
            <ModelAndThinking
              choices={choices}
              model={pick?.model ?? ''}
              unsetModel="Default"
              onModel={(model) => withModel(model || undefined)}
              modelHint={ownModelHint(label)}
              efforts={choices.effortsOf(pick?.model)}
              effort={pick?.effort ?? ''}
              unsetEffort="Same as usual"
              onEffort={(effort) => save(ownPickOf(pick?.model, effort || undefined))}
              effortHint={ownEffortHint(label)}
            />
          </div>
        </div>
      )}
    </>
  )
}

export function DefaultModelSection(): JSX.Element {
  const enabled = useStore((s) => s.settings.sessionMethods.enabled)
  return (
    <>
      <div className="set-grp">Default model</div>
      {SESSION_BACKENDS.filter((b) => enabled[b]).map((b) => (
        <DefaultModelRow key={b} backend={b} />
      ))}
    </>
  )
}
