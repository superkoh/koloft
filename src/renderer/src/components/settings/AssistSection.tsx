import { useState, type JSX } from 'react'
import { assistJobDefaults } from '@core/assistJobs'
import type { PluginManifest } from '@core/plugin'
import { PLUGINS } from '@plugins/list'
import { plugin as butler } from '@plugins/butler/plugin'
import { butlerDoes } from '@plugins/butler/shared/names'
import { assistEfforts, assistRunsOn, withAssistPick } from '@shared/assistPicks'
import { pickedModelLabel } from '@shared/modelNames'
import { agentManifest } from '@core/agent/registry'
import { BACKEND_LABEL, SESSION_BACKENDS, kindsOf, whenAny } from '@shared/sessionBackend'
import { PLUGINS_PANE_NAME } from '@shared/settingsPanes'
import type { AssistPick, AssistRowId, BackendId, CronEffort, OwnPick } from '@shared/types'
import { IconChevronDown, IconChevronRight, IconChevronUp } from '../../icons'
import { assistInputs } from '../../assistInputs'
import { useOwnerReach } from '../../pluginUi'
import { useStore } from '../../store'
import { useAssistSetup, type AssistSetupState } from '../../useAssistSetup'
import { ASSIST_COST_LINE } from '../AssistSetup'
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

const SMALL_JOB_WAIT_HINT = `A small job waits 15 seconds for its answer${whenAny(
  kindsOf(
    SESSION_BACKENDS.filter((b) => agentManifest(b).flags.aOneShotRunSometimesAnswersLate),
    'and'
  ),
  (late) => `, 30 on ${late}`
)}. A bigger model or more thinking is slower; when no answer comes, Koloft does the job without AI.`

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

function whatDefaultIs(row: AssistRowId, backend: BackendId): string {
  const { model, effort } = assistJobDefaults(row, backend)
  const parts = [
    model && pickedModelLabel(backend, model),
    effort && `${effortLabel(effort)} thinking`
  ].filter(Boolean)
  const own = `${BACKEND_LABEL[backend]}’s own`
  if (!parts.length) return `${own} model and thinking`
  return parts.join(', ') + (model ? '' : `, on ${own} model`)
}

function butlerDefaultIs(backend: BackendId, koloft: OwnPick | undefined): string {
  return koloft
    ? `${KOLOFT_DEFAULT_MODEL} (now ${pickWords(backend, koloft)})`
    : `${KOLOFT_DEFAULT_MODEL}, not set: ${whatDefaultIs('butler', backend)}`
}

function assistSummary(row: AssistRowId, pick: AssistPick | undefined): string {
  if (!pick) return 'Default'
  return [
    BACKEND_LABEL[pick.backend],
    pick.model && pickedModelLabel(pick.backend, pick.model),
    pick.effort && effortLabel(pick.effort)
  ]
    .filter(Boolean)
    .join(' · ')
}

export function AssistRow({
  row,
  title,
  does,
  setup
}: {
  row: AssistRowId
  title: string
  does: string
  setup: AssistSetupState
}): JSX.Element {
  const assist = useStore((s) => s.settings.assist)
  const runsOn = useStore((s) => assistRunsOn(assistInputs(s)))
  const koloftPicks = useStore((s) => s.settings.koloftPicks)
  const update = useSettingsUpdate()
  const choice = useAgentChoice(setup)
  const [open, setOpen] = useState(false)

  const pick = assist.rows?.[row]
  const backend = pick?.backend ?? runsOn
  const choices = useModelChoices(backend)
  const effortsOn = (model: string | undefined): readonly CronEffort[] =>
    assistEfforts(row, choices.effortsOf(model ?? assistJobDefaults(row, backend).model))

  const save = (next: Omit<AssistPick, 'backend'>, on = backend): void => {
    const nothingOfItsOwn = on === runsOn && !next.model && !next.effort
    update({
      assist: withAssistPick(assist, row, nothingOfItsOwn ? undefined : { ...next, backend: on })
    })
  }
  const withModel = (model: string | undefined): void => {
    const effort = pick?.effort
    const kept = effort && effortsOn(model).includes(effort) ? effort : undefined
    save({ ...(model && { model }), ...(kept && { effort: kept }) })
  }

  const summary = assistSummary(row, pick)
  const Chevron = open ? IconChevronUp : IconChevronDown
  const rowRef = usePickAgain(
    (asked) => asked.at === 'assist' && asked.row === row,
    () => setOpen(true)
  )
  const tableModel = row === 'butler' ? undefined : assistJobDefaults(row, backend).model
  const gone = !!modelNoAccountHas(choices, pick?.model, tableModel)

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
              model={pick?.model ?? ''}
              unsetModel="Default"
              unsetModelRuns={tableModel}
              onModel={(model) => withModel(model || undefined)}
              modelHint={`Default: ${
                row === 'butler'
                  ? butlerDefaultIs(backend, koloftPicks[backend])
                  : whatDefaultIs(row, backend)
              }.`}
              efforts={effortsOn(pick?.model)}
              effort={pick?.effort ?? ''}
              unsetEffort="Default"
              onEffort={(effort) =>
                save({ ...(pick?.model && { model: pick.model }), ...(effort && { effort }) })
              }
              effortHint={
                row === 'butler'
                  ? 'How hard it thinks before it answers. A change applies the next time it starts.'
                  : SMALL_JOB_WAIT_HINT
              }
            />
          </div>
        </div>
      )}
    </>
  )
}

function JobOverviewRow({
  row,
  title,
  does,
  plugin
}: {
  row: AssistRowId
  title: string
  does: string
  plugin: PluginManifest
}) {
  const summary = assistSummary(
    row,
    useStore((s) => s.settings.assist.rows?.[row])
  )
  const go = useSettingsGo()
  return (
    <div className="set-row">
      <div className="set-lab">
        <b>{title}</b>
        <small>{does}</small>
        <small>
          Set on {PLUGINS_PANE_NAME} ▸ {plugin.name}.
        </small>
      </div>
      <button
        className="mini"
        title={`Open ${PLUGINS_PANE_NAME} ▸ ${plugin.name}`}
        aria-label={`${title}: ${summary}`}
        onClick={() => go(pluginPane(plugin.id))}
      >
        {summary}
        <IconChevronRight size={14} />
      </button>
    </div>
  )
}

const JOBS_BY_PLUGIN = PLUGINS.flatMap((plugin) =>
  (plugin.assistJobs ?? []).map((job) => ({ job, plugin }))
)

export function AssistSection(): JSX.Element {
  const assist = useStore((s) => s.settings.assist)
  const name = useStore((s) => s.settings.butler.name)
  const ownerReach = useOwnerReach()
  const runsOn = useStore((s) => assistRunsOn(assistInputs(s)))
  const methods = useStore((s) => s.settings.sessionMethods)
  const update = useSettingsUpdate()
  const setup = useAssistSetup()
  const choice = useAgentChoice(setup)

  return (
    <>
      <div className="set-grp">Assist</div>
      <div className="set-row">
        <div className="set-lab">
          <b>Runs on</b>
          {SESSION_BACKENDS.filter((b) => methods.enabled[b] && !setup.usable[b]).map((b) => (
            <small key={b} className="ob-warn">
              {BACKEND_LABEL[b]} · {NO_ACCOUNT_LINE}
            </small>
          ))}
          <small>
            Koloft asks an AI for the jobs below, and {name} runs on it too. Each one uses this
            unless it has a pick of its own. {ASSIST_COST_LINE}
          </small>
        </div>
        <AgentSelect
          value={runsOn}
          ariaLabel="Koloft Assist runs on"
          choice={choice}
          onPick={(b) => update({ assist: { ...assist, backend: b } })}
        />
      </div>
      <div className="set-grp">Small jobs</div>
      {JOBS_BY_PLUGIN.map(({ job, plugin }) => (
        <JobOverviewRow
          key={job.id}
          row={job.id}
          title={job.name}
          does={job.does}
          plugin={plugin}
        />
      ))}
      <div className="set-grp">Butler</div>
      <JobOverviewRow row="butler" title={name} does={butlerDoes(ownerReach)} plugin={butler} />
    </>
  )
}
