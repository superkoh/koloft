import { useEffect, useLayoutEffect, useRef, useState, type JSX } from 'react'
import { IconClose } from '../icons'
import type { BackendId, CronEffort, OwnPick, SessionDefaultsDraft } from '@shared/types'
import { basename } from '@shared/preview'
import { BACKEND_LABEL, SESSION_BACKENDS, inWords, kindsOf } from '@shared/sessionBackend'
import { INSTRUCTION_FILES, ofEachAgent } from '@core/agent/registry'
import { isValidModelName } from '@shared/cronNames'
import { effortsOfAPick, ownPickOf, tiersOf } from '@shared/sessionPicks'
import { ownPickModels } from '@shared/sessionDefaults'
import { AGENT_PICKED_ON_FIRST_OPEN } from '@core/agent/registry'
import { bytesLeft, cleanInstructions, instructionsBytes, textInUse } from '@core/ownerInstructions'
import {
  WORKSPACE_TEXT_MAX_BYTES,
  roomForInstructionsBeside,
  workspaceTextBytes
} from '@plugins/sessions/shared/workspaceInstructions'
import { modelValue } from '../modelPick'
import { useStore } from '../store'
import {
  ModelAndThinking,
  KOLOFT_DEFAULT_MODEL,
  OTHER_MODEL,
  effortLabel,
  modelWords,
  useFieldFocus
} from './ModelAndThinking'
import { InstructionsChangeLines } from './InstructionsChange'
import { WorkspaceConnectorsRows } from './WorkspaceConnectorsPicker'
import '../cronJobs.css'

interface PickFields {
  model: string
  modelOther: string
  effort: CronEffort | ''
}

const NOT_SET: PickFields = { model: '', modelOther: '', effort: '' }

const INTRO =
  'A session you start in this workspace yourself — the + button, ⌘N, ⌘P — starts on this model and thinking. Pick an agent to set its own.'
const RULES_HINT =
  "How an agent in this workspace picks the model and thinking for a session it starts with koloft session new. Left empty, agents sort the task as very simple, normal or very hard and use Koloft's own pick for each."
const RULES_PLACEHOLDER = `Left empty, an agent sorts the task and uses Koloft's own pick:\n${SESSION_BACKENDS.map(tiersOf).join('\n')}`
const FOLLOWED_HINT =
  "Sessions started in this workspace get the instructions for every workspace first, then this workspace's own. You write them in Settings ▸ Sessions."
const LEFT_OUT_HINT =
  'Sessions started in this workspace, or in another copy of the same repository, do not get the instructions for every workspace.'
const BAD_MODEL = 'A model name is letters, digits, dots, colons, dashes or underscores.'
// CC§26 CODEX§17 AGY§32
const PROJECT_FILE_MAY_WIN = `Where the project's own ${inWords(INSTRUCTION_FILES, 'or')} says otherwise, an agent may follow that file instead.`

// CC§23 CODEX§17 AGY§12 AGY§17
const whenItCounts = (butler: string): string =>
  `Every session started from now on in this workspace, or in another copy of the same repository, follows this. A resumed conversation keeps the text it started with until it next compacts. ${butler} does not get it.`

const modelHint = (backend: BackendId, koloft: OwnPick | undefined): string =>
  koloft?.model
    ? `Default = ${KOLOFT_DEFAULT_MODEL} (now ${modelWords(backend, koloft.model)}).`
    : `Default = ${KOLOFT_DEFAULT_MODEL}, not set: the model ${BACKEND_LABEL[backend]} itself starts on.`
const effortHint = (backend: BackendId, koloft: OwnPick | undefined): string => {
  const label = BACKEND_LABEL[backend]
  return `How hard ${label} thinks before it answers. Same as usual = ${
    koloft?.effort
      ? `${KOLOFT_DEFAULT_MODEL} (now ${effortLabel(koloft.effort)})`
      : `${KOLOFT_DEFAULT_MODEL}, not set: what ${label} itself uses`
  }.`
}

function fieldsOf(backend: BackendId, pick: OwnPick | undefined): PickFields {
  const model = pick?.model
  const named = ownPickModels(backend).some((m) => m.id === model)
  return {
    model: !model ? '' : named ? model : OTHER_MODEL,
    modelOther: model && !named ? model : '',
    effort: pick?.effort ?? ''
  }
}

const modelOf = (f: PickFields): string | undefined => modelValue(f) || undefined

export function SessionDefaultsDialog({
  wsPath,
  onClose
}: {
  wsPath: string
  onClose: () => void
}): JSX.Element {
  const enabled = useStore((s) => s.settings.sessionMethods.enabled)
  const koloftPicks = useStore((s) => s.settings.koloftPicks)
  const backends = SESSION_BACKENDS.filter((b) => enabled[b])
  const [familyEfforts, setFamilyEfforts] = useState<Partial<
    Record<BackendId, Record<string, CronEffort[]>>
  > | null>(null)
  const [error, setError] = useState('')
  const [picks, setPicks] = useState<Record<BackendId, PickFields>>(() =>
    ofEachAgent(() => NOT_SET)
  )
  const [rules, setRules] = useState('')
  const [instructions, setInstructions] = useState('')
  const [leavesOut, setLeavesOut] = useState(false)
  const [saved, setSaved] = useState({ rules: '', instructions: '' })
  const [changed, setChanged] = useState<{ before: string; after: string } | null>(null)
  const changedView = useRef<HTMLDivElement>(null)
  useEffect(() => changedView.current?.scrollIntoView({ block: 'nearest' }), [changed])
  const butler = useStore((s) => s.settings.butler.name)
  const [shown, setShown] = useState<BackendId>(backends[0] ?? AGENT_PICKED_ON_FIRST_OPEN)
  const { inputCls, focusProps } = useFieldFocus()

  useEffect(() => {
    let live = true
    void window.api.sessionDefaults.read(wsPath).then(
      (r) => {
        if (!live) return
        if (!r.ok) return setError(r.error)
        setPicks(ofEachAgent((b) => fieldsOf(b, r.defaults.picks[b])))
        const text = textInUse(r.defaults.instructions)
        setRules(r.defaults.rules ?? '')
        setInstructions(text)
        setLeavesOut(!!r.defaults.leavesOutEveryWorkspace)
        setSaved({ rules: r.defaults.rules ?? '', instructions: text })
        setFamilyEfforts(r.familyEfforts)
      },
      (e: unknown) => live && setError(String(e))
    )
    return () => {
      live = false
    }
  }, [wsPath])

  // PLATFORM§25
  useLayoutEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const effortsOf = (b: BackendId, m: string | undefined): readonly CronEffort[] =>
    effortsOfAPick(familyEfforts, b, m)
  const pickOf = (b: BackendId): OwnPick | undefined => {
    const m = modelOf(picks[b])
    const e = picks[b].effort
    const typed = picks[b].model === OTHER_MODEL
    return ownPickOf(m, e && (typed || effortsOf(b, m).includes(e)) ? e : undefined)
  }
  const picked = backends.map((b) => ({ b, pick: pickOf(b) }))

  const fields = picks[shown]
  const patch = (p: Partial<PickFields>): void =>
    setPicks((all) => ({ ...all, [shown]: { ...all[shown], ...p } }))

  const badModel = backends.find((b) => {
    const f = picks[b]
    return f.model === OTHER_MODEL && !isValidModelName(f.modelOther.trim())
  })

  const left =
    WORKSPACE_TEXT_MAX_BYTES - workspaceTextBytes(rules.trim(), cleanInstructions(instructions))
  const tooLong =
    instructionsBytes(cleanInstructions(instructions)) >
    roomForInstructionsBeside(rules.trim(), saved)

  const summary = (): string => {
    const set = picked.flatMap(({ b, pick }) => {
      if (!pick) return []
      return [
        [
          BACKEND_LABEL[b],
          pick.model && modelWords(b, pick.model),
          pick.effort && effortLabel(pick.effort)
        ]
          .filter(Boolean)
          .join(' · ')
      ]
    })
    const unset = picked.filter(({ pick }) => !pick).map(({ b }) => b)
    if (!set.length) return `Set now: nothing. Every agent starts on its ${KOLOFT_DEFAULT_MODEL}.`
    const rest =
      unset.length === 0
        ? ''
        : ` ${kindsOf(unset, 'and')} ${unset.length === 1 ? 'starts on its' : 'start on their'} ${KOLOFT_DEFAULT_MODEL}.`
    return `Set now: ${set.join('; ')}.${rest}`
  }

  const save = async (): Promise<void> => {
    const out: SessionDefaultsDraft = {
      picks: Object.fromEntries(
        SESSION_BACKENDS.flatMap((b) => {
          const pick = pickOf(b)
          return pick ? [[b, pick]] : []
        })
      ),
      ...(rules.trim() && { rules: rules.trim() }),
      instructions,
      instructionsOpened: saved.instructions,
      ...(leavesOut && { leavesOutEveryWorkspace: true })
    }
    setChanged(null)
    const r = await window.api.sessionDefaults.write(wsPath, out)
    if (r.ok) return onClose()
    setError(r.error ?? 'Koloft could not save these.')
    const { inUse } = r
    if (inUse === undefined) return
    setChanged({ before: saved.instructions, after: inUse })
    setSaved((s) => ({ ...s, instructions: inUse }))
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal cronjobs"
        role="dialog"
        aria-label="Session defaults"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <span>{`Session defaults · ${basename(wsPath)}`}</span>
          <span className="modal-close" onClick={onClose} aria-label="Close">
            <IconClose size={16} />
          </span>
        </div>
        <div className="modal-body">
          {error && !changed && <p className="field-hint bad">{error}</p>}
          {familyEfforts && (
            <div className="fgrid">
              <span className="flabel">When you start one</span>
              <div className="fcol">
                <p className="fnote">{INTRO}</p>
                {backends.length > 1 && (
                  <div className="chips">
                    {backends.map((b) => (
                      <button
                        key={b}
                        className={'chip' + (shown === b ? ' on' : '')}
                        onClick={() => setShown(b)}
                      >
                        {BACKEND_LABEL[b]}
                      </button>
                    ))}
                  </div>
                )}
                <p className="field-hint">{summary()}</p>
              </div>

              <ModelAndThinking
                models={ownPickModels(shown)}
                model={fields.model}
                modelOther={fields.modelOther}
                unsetModel="Default"
                onModel={(m) => patch({ model: m })}
                onModelOther={(modelOther) => patch({ modelOther })}
                otherInput={{ className: inputCls('modelOther'), ...focusProps('modelOther') }}
                modelHint={modelHint(shown, koloftPicks[shown])}
                modelError={badModel === shown ? BAD_MODEL : undefined}
                efforts={effortsOf(shown, modelOf(fields))}
                effort={pickOf(shown)?.effort ?? ''}
                unsetEffort="Same as usual"
                onEffort={(e) => patch({ effort: e })}
                effortHint={effortHint(shown, koloftPicks[shown])}
              />

              <span className="flabel">When an agent starts one</span>
              <div className="fcol">
                <div className={inputCls('rules')}>
                  <textarea
                    className="cb-field task"
                    aria-label="How agents pick"
                    rows={6}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder={RULES_PLACEHOLDER}
                    value={rules}
                    onChange={(e) => setRules(e.target.value)}
                    {...focusProps('rules')}
                  />
                </div>
                <p className="field-hint">{RULES_HINT}</p>
              </div>

              <span className="flabel">Instructions for every workspace</span>
              <div className="fcol">
                <div className="chips">
                  <button
                    className={'chip' + (leavesOut ? '' : ' on')}
                    onClick={() => setLeavesOut(false)}
                  >
                    Follow them
                  </button>
                  <button
                    className={'chip' + (leavesOut ? ' on' : '')}
                    onClick={() => setLeavesOut(true)}
                  >
                    Leave them out
                  </button>
                </div>
                <p className="field-hint">{leavesOut ? LEFT_OUT_HINT : FOLLOWED_HINT}</p>
              </div>

              <span className="flabel">Instructions</span>
              <div className="fcol">
                <div className={inputCls('instructions')}>
                  <textarea
                    className="cb-field task"
                    aria-label="Instructions"
                    rows={6}
                    spellCheck={false}
                    autoComplete="off"
                    value={instructions}
                    onChange={(e) => setInstructions(e.target.value)}
                    {...focusProps('instructions')}
                  />
                </div>
                {changed && (
                  <div className="fcol" ref={changedView}>
                    <p className="field-hint bad">{error}</p>
                    <InstructionsChangeLines {...changed} />
                  </div>
                )}
                <p className={'field-hint' + (left < 0 ? ' bad' : '')}>
                  {`${bytesLeft(left)}. ${whenItCounts(butler)}`}
                </p>
                <p className="field-hint">{PROJECT_FILE_MAY_WIN}</p>
              </div>
              <WorkspaceConnectorsRows wsPath={wsPath} />
            </div>
          )}
        </div>
        <div className="modal-foot">
          <span style={{ flex: 1 }} />
          <button className="mini" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn-primary"
            disabled={!familyEfforts || !!badModel || tooLong}
            onClick={() => void save()}
          >
            Save
          </button>
        </div>
      </div>
    </div>
  )
}
