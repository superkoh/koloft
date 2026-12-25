import { useLayoutEffect, useMemo, useRef, useState, type JSX, type ReactNode } from 'react'
import {
  asksAboutProjectSettings,
  CHANGE_THEM,
  KEEP_THEM,
  nothingChangesUntilYouAgree,
  changeSummary,
  type InstructionAskView,
  type InstructionsChange
} from '@plugins/sessions/shared/instructionAsks'
import {
  bringsSettings,
  CHANGE_IT_LATER,
  projectSettingsTitle,
  sessionsStartedFromNowOn,
  settingsByKind,
  START_WITHOUT_THEM,
  USE_THEM,
  type ProjectSettingsAsk,
  type ProjectSettingsAskView
} from '@plugins/sessions/shared/projectSettingsAsk'
import { IconClose } from '../icons'
import { useStore } from '../store'
import { diffLines } from '@shared/editDiff'
import { focusOnceNoDialogIsOpen } from '../dialogOpen'
import { InlineDiff } from './InlineDiff'
import '../inlineDiff.css'

export function instructionAskOf(
  asks: readonly InstructionAskView[],
  tabId: string
): InstructionAskView | undefined {
  return asks.find((a) => a.tabId === tabId)
}

export function InstructionsChangeLines({
  before,
  after
}: {
  before: string
  after: string
}): JSX.Element {
  const parsed = useMemo(() => diffLines(before, after), [before, after])
  return (
    <div className="instr-change" aria-label="The change">
      <InlineDiff src="instructions.txt" parsed={parsed} />
    </div>
  )
}

export function InstructionsAskDialog({
  ask,
  shown,
  answered
}: {
  ask: InstructionAskView
  shown: boolean
  answered(agreed: boolean): void
}): JSX.Element {
  const answer = (agreed: boolean): void => {
    void window.api.instructionAsks.answer(ask.id, agreed).then(() => answered(agreed))
  }
  return asksAboutProjectSettings(ask) ? (
    <ProjectSettingsDialog ask={ask} shown={shown} place="in-session" answer={answer} />
  ) : (
    <InstructionsChangeDialog ask={ask} shown={shown} answer={answer} />
  )
}

function InstructionsChangeDialog({
  ask,
  shown,
  answer
}: {
  ask: InstructionsChange
  shown: boolean
  answer(agreed: boolean): void
}): JSX.Element {
  return (
    <YesOrNoDialog
      title="Change the instructions?"
      no={KEEP_THEM}
      yes={CHANGE_THEM}
      shown={shown}
      place="in-session"
      answer={answer}
    >
      <p className="field-hint">
        <b>{ask.by}</b> wants to change {ask.what}: {changeSummary(ask.before, ask.after)}.
      </p>
      <InstructionsChangeLines before={ask.before} after={ask.after} />
      <p className="field-hint">{nothingChangesUntilYouAgree(ask)}</p>
    </YesOrNoDialog>
  )
}

function ProjectSettingsDialog({
  ask,
  shown,
  place,
  answer,
  close
}: {
  ask: ProjectSettingsAsk
  shown: boolean
  place: '' | 'in-session'
  answer(agreed: boolean): void
  close?(): void
}): JSX.Element {
  return (
    <YesOrNoDialog
      title={projectSettingsTitle(ask)}
      no={START_WITHOUT_THEM}
      yes={USE_THEM}
      shown={shown}
      place={place}
      keysTypedForTheTerminalPressNothing
      answer={answer}
      close={close}
    >
      <p className="field-hint">
        <b>{ask.project}</b> {bringsSettings(ask)}
      </p>
      <div className="instr-change project-settings" aria-label="The project's settings">
        {settingsByKind(ask.settings).map(({ kind, settings }) => (
          <section key={kind}>
            <b>{kind}</b>
            {settings.map(({ from, text }) => (
              <pre key={`${from}\n${text}`}>
                <span>{from}</span>
                {text}
              </pre>
            ))}
          </section>
        ))}
      </div>
      <p className="field-hint">{ask.offWithoutThem}</p>
      <p className="field-hint">{CHANGE_IT_LATER}</p>
    </YesOrNoDialog>
  )
}

function YesOrNoDialog({
  title,
  no,
  yes,
  shown,
  place,
  keysTypedForTheTerminalPressNothing = false,
  answer,
  close = () => answer(false),
  children
}: {
  title: string
  no: string
  yes: string
  shown: boolean
  place: '' | 'in-session'
  keysTypedForTheTerminalPressNothing?: boolean
  answer(agreed: boolean): void
  close?(): void
  children: ReactNode
}): JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const keep = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    const takesTheKeys = keysTypedForTheTerminalPressNothing ? box.current : keep.current
    if (!shown || !takesTheKeys) return undefined
    if (place === 'in-session') return focusOnceNoDialogIsOpen(takesTheKeys)
    takesTheKeys.focus()
    return undefined
  }, [shown, place, keysTypedForTheTerminalPressNothing])
  return (
    <div className={`modal-backdrop ${place}`}>
      <div
        ref={box}
        tabIndex={keysTypedForTheTerminalPressNothing ? -1 : undefined}
        className="modal secret-modal"
        role="dialog"
        aria-label={title}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return
          e.preventDefault()
          e.stopPropagation()
          close()
        }}
      >
        <div className="modal-header">
          <span>{title}</span>
          <span className="modal-close" onClick={close} aria-label="Close">
            <IconClose size={16} />
          </span>
        </div>
        <div className="modal-body">{children}</div>
        <div className="modal-foot">
          <button ref={keep} className="mini" onClick={() => answer(false)}>
            {no}
          </button>
          <button className="btn-primary" onClick={() => answer(true)}>
            {yes}
          </button>
        </div>
      </div>
    </div>
  )
}

export function WorkspaceProjectSettingsDialog({
  asks,
  onDone
}: {
  asks: ProjectSettingsAskView[]
  onDone(): void
}): JSX.Element | null {
  const showToast = useStore((s) => s.showToast)
  const [at, setAt] = useState(0)
  const ask = asks[at]
  if (!ask) return null
  const next = (): void => (at + 1 < asks.length ? setAt(at + 1) : onDone())
  return (
    <ProjectSettingsDialog
      key={ask.id}
      ask={ask}
      shown
      place=""
      close={next}
      answer={(agreed) => {
        void window.api.projectSettings.answer(ask.id, agreed).then(() => {
          showToast(sessionsStartedFromNowOn(ask.agent, agreed))
          next()
        })
      }}
    />
  )
}
