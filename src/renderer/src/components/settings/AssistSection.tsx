import { useState, type JSX } from 'react'
import { plugin as butler } from '@plugins/butler/plugin'
import { butlerDoes } from '@plugins/butler/shared/names'
import { butlerBackend, butlerPickOn, withButlerPick } from '@shared/assistPicks'
import { pickedModelLabel } from '@shared/modelNames'
import { BACKEND_LABEL, SESSION_BACKENDS } from '@shared/sessionBackend'
import { PLUGINS_PANE_NAME } from '@shared/settingsPanes'
import type { AssistPick, BackendId, OwnPick } from '@shared/types'
import { IconChevronDown, IconChevronRight, IconChevronUp } from '../../icons'
import { assistInputs } from '../../assistInputs'
import { useOwnerReach } from '../../pluginUi'
import { useStore } from '../../store'
import type { AssistSetupState } from '../../useAssistSetup'
import {
  effortLabel,
  KOLOFT_DEFAULT_MODEL,
  ModelAndThinking,
  modelNoAccountHas,
  pickWords
} from '../ModelAndThinking'
import { usePickAgain } from '../../usePickAgain'
import { useModelChoices } from '../../useModelChoices'
import { AgentSelect } from '../SessionLaunchButtons'
import { pluginPane, useSettingsGo } from './settingsNav'
import { useSettingsUpdate } from './useSettingsUpdate'
import '../../cronJobs.css'

const NO_ACCOUNT_LINE = 'no account — add one in Settings ▸ Accounts'

function useAgentChoice(setup: AssistSetupState): {
  listed: BackendId[]
  issue(b: BackendId): string
  note(b: BackendId): string
} {
  const methods = useStore((s) => s.settings.sessionMethods)
  return {
    listed: SESSION_BACKENDS,
    issue: (b) =>
      !methods.enabled[b]
        ? `${BACKEND_LABEL[b]} is switched off in Settings ▸ Sessions.`
        : setup.usable[b]
          ? ''
          : NO_ACCOUNT_LINE,
    note: (b) => (methods.enabled[b] ? 'No account' : 'Off')
  }
}

function butlerDefaultIs(backend: BackendId, koloft: OwnPick | undefined): string {
  return koloft
    ? `${KOLOFT_DEFAULT_MODEL} (now ${pickWords(backend, koloft)})`
    : `${KOLOFT_DEFAULT_MODEL}, not set: ${BACKEND_LABEL[backend]}’s own model and thinking`
}

function butlerSummary(pick: AssistPick | undefined): string {
  if (!pick) return 'Default'
  return [
    BACKEND_LABEL[pick.backend],
    pick.model && pickedModelLabel(pick.backend, pick.model),
    pick.effort && effortLabel(pick.effort)
  ]
    .filter(Boolean)
    .join(' · ')
}

export function ButlerAssistRow({
  title,
  does,
  setup
}: {
  title: string
  does: string
  setup: AssistSetupState
}): JSX.Element {
  const pick = useStore((s) => s.settings.assist.butler)
  const backend = useStore((s) => butlerBackend(assistInputs(s)))
  const onItsOwn = useStore((s) => butlerBackend({ ...assistInputs(s), assist: {} }))
  const koloftPicks = useStore((s) => s.settings.koloftPicks)
  const update = useSettingsUpdate()
  const choice = useAgentChoice(setup)
  const [open, setOpen] = useState(false)
  const choices = useModelChoices(backend)
  const own = pick?.backend === backend ? pick : undefined

  const save = (next: Omit<AssistPick, 'backend'>, on = backend): void => {
    const nothingOfItsOwn = on === onItsOwn && !next.model && !next.effort
    update({ assist: withButlerPick(nothingOfItsOwn ? undefined : { ...next, backend: on }) })
  }
  const withModel = (model: string | undefined): void => {
    const effort = own?.effort
    const kept = effort && choices.effortsOf(model).includes(effort) ? effort : undefined
    save({ ...(model && { model }), ...(kept && { effort: kept }) })
  }

  const summary = butlerSummary(own)
  const Chevron = open ? IconChevronUp : IconChevronDown
  const rowRef = usePickAgain(
    (asked) => asked.at === 'assist',
    () => setOpen(true)
  )
  const gone = !!modelNoAccountHas(choices, own?.model)

  return (
    <>
      <div className="set-row" ref={rowRef}>
        <div className="set-lab">
          <b>{title}</b>
          <small>{does}</small>
        </div>
        <button
          className={gone ? 'mini danger' : 'mini'}
          aria-expanded={open}
          aria-label={`${title}: ${summary}`}
          onClick={() => setOpen(!open)}
        >
          {summary}
          <Chevron size={14} />
        </button>
      </div>
      {open && (
        <div className="set-row child">
          <div className="fgrid">
            <span className="flabel">Runs on</span>
            <div className="fcol">
              <div>
                <AgentSelect
                  value={backend}
                  ariaLabel={`${title} runs on`}
                  choice={choice}
                  onPick={(b) => {
                    if (b === backend) return
                    save({}, b)
                  }}
                />
              </div>
            </div>
            <ModelAndThinking
              choices={choices}
              model={own?.model ?? ''}
              unsetModel="Default"
              onModel={(model) => withModel(model || undefined)}
              modelHint={`Default: ${butlerDefaultIs(backend, koloftPicks[backend])}.`}
              efforts={choices.effortsOf(own?.model)}
              effort={own?.effort ?? ''}
              unsetEffort="Default"
              onEffort={(effort) =>
                save({ ...(own?.model && { model: own.model }), ...(effort && { effort }) })
              }
              effortHint="How hard it thinks before it answers. A change applies the next time it starts."
            />
          </div>
        </div>
      )}
    </>
  )
}

export function AssistSection(): JSX.Element {
  const name = useStore((s) => s.settings.butler.name)
  const own = useStore((s) => butlerPickOn(butlerBackend(assistInputs(s)), s.settings))
  const ownerReach = useOwnerReach()
  const go = useSettingsGo()
  const summary = butlerSummary(own)

  return (
    <>
      <div className="set-grp">Butler</div>
      <div className="set-row">
        <div className="set-lab">
          <b>{name}</b>
          <small>{butlerDoes(ownerReach)}</small>
          <small>
            Set on {PLUGINS_PANE_NAME} ▸ {butler.name}.
          </small>
        </div>
        <button
          className="mini"
          title={`Open ${PLUGINS_PANE_NAME} ▸ ${butler.name}`}
          aria-label={`${name}: ${summary}`}
          onClick={() => go(pluginPane(butler.id))}
        >
          {summary}
          <IconChevronRight size={14} />
        </button>
      </div>
    </>
  )
}
