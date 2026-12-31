import type { JSX } from 'react'
import {
  INBOX_CARDS_MOST,
  INBOX_MATTERS_MAX_CHARS,
  cleanInboxCards,
  type InboxSettings
} from '@shared/inboxSettings'
import { isComposing } from '../../keys'
import { fillsOfOnOrOff } from '../../pluginUi'
import { INBOX_SETTINGS } from '../../slots'
import { useStore } from '../../store'
import { useDraftSavedWhenLeft } from './useDraftSavedWhenLeft'
import { updateSettings } from './useSettingsUpdate'

const COMES_BACK: [InboxSettings['dismissedComeBack'], string][] = [
  ['after-7-days', 'After 7 days'],
  ['never', 'Never']
]

const save = (patch: Partial<InboxSettings>): void =>
  updateSettings({ inbox: { ...useStore.getState().settings.inbox, ...patch } })

function WhatMatters({ matters }: { matters: string }): JSX.Element {
  const { saveNow: _, ...field } = useDraftSavedWhenLeft(matters, (draft) => {
    save({ matters: draft.trim() })
    return draft.trim()
  })
  return (
    <div className="set-row stack">
      <div className="set-lab">
        <b>What matters to you</b>
        <small>
          AI ranks by common sense and by what you write here. For example: customers before my own
          projects, payment problems first, ignore my old-site repository.
        </small>
      </div>
      <textarea
        className="set-input"
        aria-label="What matters to you"
        placeholder="In your own words (optional)"
        rows={4}
        maxLength={INBOX_MATTERS_MAX_CHARS}
        {...field}
      />
    </div>
  )
}

function HowManyCards({ cards }: { cards: number }): JSX.Element {
  const { saveNow, ...field } = useDraftSavedWhenLeft(String(cards), (draft) => {
    const next = cleanInboxCards(draft, cards)
    save({ cards: next })
    return String(next)
  })
  return (
    <div className="set-row">
      <div className="set-lab">
        <b>Cards in the Inbox</b>
        <small>The rest waits until a place is free.</small>
      </div>
      <input
        className="set-input set-count"
        aria-label="Cards in the Inbox"
        inputMode="numeric"
        maxLength={String(INBOX_CARDS_MOST).length}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !isComposing(e)) saveNow()
        }}
        {...field}
      />
    </div>
  )
}

export function InboxPane(): JSX.Element {
  const { matters, cards, dismissedComeBack } = useStore((s) => s.settings.inbox)
  return (
    <>
      <div className="set-ph">
        <h3>Inbox</h3>
      </div>
      <div className="set-grp">Whole Inbox</div>
      <WhatMatters matters={matters} />
      <HowManyCards cards={cards} />
      <div className="set-row">
        <div className="set-lab">
          <b>Bring back dismissed cards</b>
          <small>
            When someone else adds something, they come back either way. Otherwise dismissed mails,
            and ones like them, stay out.
          </small>
        </div>
        <div className="seg" role="group" aria-label="Bring back dismissed cards">
          {COMES_BACK.map(([when, label]) => (
            <button
              key={when}
              className={when === dismissedComeBack ? 'on' : undefined}
              aria-pressed={when === dismissedComeBack}
              onClick={() => save({ dismissedComeBack: when })}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {fillsOfOnOrOff(INBOX_SETTINGS).map((Block, i) => (
        <Block key={i} />
      ))}
    </>
  )
}
