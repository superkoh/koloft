import { useEffect, useState, type JSX } from 'react'
import type { BackendId, FamilyEfforts, OwnPick } from '@shared/types'
import { BACKEND_LABEL, SESSION_BACKENDS } from '@shared/sessionBackend'
import { isValidModelName } from '@shared/cronNames'
import { CRON_SAVE_MESSAGES } from '@shared/cronMessages'
import { effortsOfAPick, ownPickOf } from '@shared/sessionPicks'
import { ownPickModels } from '@shared/sessionDefaults'
import { IconChevronDown, IconChevronUp } from '../../icons'
import { useStore } from '../../store'
import {
  ModelAndThinking,
  OTHER_MODEL,
  ownEffortHint,
  ownModelHint,
  pickWords
} from '../ModelAndThinking'
import { useSettingsUpdate } from './useSettingsUpdate'
import '../../cronJobs.css'

const ROW_NOTE =
  "A session starts on this unless its workspace's Session defaults, a scheduled task or you name another."

function DefaultModelRow({
  backend,
  familyEfforts
}: {
  backend: BackendId
  familyEfforts: FamilyEfforts | null
}): JSX.Element {
  const all = useStore((s) => s.settings.koloftPicks)
  const update = useSettingsUpdate()
  const [open, setOpen] = useState(false)
  const [otherDraft, setOtherDraft] = useState<string | null>(null)
  const label = BACKEND_LABEL[backend]
  const pick = all[backend]
  const named = !!pick?.model && ownPickModels(backend).some((m) => m.id === pick.model)
  const typedModel = otherDraft ?? (pick?.model && !named ? pick.model : null)
  const effortsOf = (model: string | undefined) => effortsOfAPick(familyEfforts, backend, model)

  const save = (next: OwnPick | undefined): void => {
    const { [backend]: _former, ...others } = all
    update({ koloftPicks: next ? { ...others, [backend]: next } : others })
  }
  const withModel = (model: string | undefined, typed = false): void => {
    const effort = pick?.effort
    save(
      ownPickOf(model, effort && (typed || effortsOf(model).includes(effort)) ? effort : undefined)
    )
  }
  const typedModelError =
    typedModel?.trim() && !isValidModelName(typedModel.trim())
      ? CRON_SAVE_MESSAGES.model
      : undefined
  const commitTypedModel = (): void => {
    if (otherDraft === null || typedModelError) return
    withModel(otherDraft.trim() || undefined, true)
    setOtherDraft(null)
  }
  const summary = pickWords(backend, pick)
  const Chevron = open ? IconChevronUp : IconChevronDown

  return (
    <>
      <div className="set-row">
        <div className="set-lab">
          <b>{label}</b>
          <small>{ROW_NOTE}</small>
        </div>
        <button
          className="mini"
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
              models={ownPickModels(backend)}
              model={typedModel !== null ? OTHER_MODEL : (pick?.model ?? '')}
              modelOther={typedModel ?? ''}
              unsetModel="Default"
              onModel={(model) => {
                if (model === OTHER_MODEL) return setOtherDraft(typedModel ?? '')
                setOtherDraft(null)
                withModel(model || undefined)
              }}
              onModelOther={setOtherDraft}
              otherInput={{
                className: 'cb-input',
                onBlur: commitTypedModel,
                onKeyDown: (e) => {
                  if (e.key === 'Enter') commitTypedModel()
                }
              }}
              modelHint={ownModelHint(label)}
              modelError={typedModelError}
              efforts={effortsOf(pick?.model)}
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
  const [familyEfforts, setFamilyEfforts] = useState<FamilyEfforts | null>(null)
  useEffect(() => {
    let live = true
    void window.api.sessionDefaults.familyEfforts().then(
      (efforts) => live && setFamilyEfforts(efforts),
      () => {}
    )
    return () => {
      live = false
    }
  }, [])
  return (
    <>
      <div className="set-grp">Default model</div>
      {SESSION_BACKENDS.filter((b) => enabled[b]).map((b) => (
        <DefaultModelRow key={b} backend={b} familyEfforts={familyEfforts} />
      ))}
    </>
  )
}
