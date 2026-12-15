import { memo, useLayoutEffect, useRef, useState, type JSX } from 'react'
import {
  IconClose,
  IconFile,
  IconFiles,
  IconPlus,
  IconSoundOff,
  IconSoundOn,
  IconTerminal,
  IconWebPage
} from '../icons'
import type { BrowserAudioState } from '@shared/types'
import { keepCaretInSessionTerminal } from '../keys'
import {
  categoryOfKind,
  tabLabel,
  type TabCategory,
  type WorkbenchTab,
  type WorkbenchTabSet
} from './workbenchTabs'

export type TabAudio = Record<string, Pick<BrowserAudioState, 'audible' | 'muted'>>

const NEW_TAB_TITLE: Record<TabCategory, string> = {
  files: 'Open file… ⌘T',
  web: 'New web tab ⌘T',
  terminal: 'New terminal ⌘T'
}

function pressOnTabControl(e: { stopPropagation(): void; preventDefault(): void }): void {
  e.stopPropagation()
  e.preventDefault()
}

function iconFor(t: WorkbenchTab): JSX.Element {
  return t.kind === 'files' ? (
    <IconFiles size={13} />
  ) : t.kind === 'terminal' ? (
    <IconTerminal size={12} />
  ) : t.kind === 'web' ? (
    <IconWebPage size={12} />
  ) : (
    <IconFile size={12} />
  )
}

export const WorkbenchTabStrip = memo(function WorkbenchTabStrip({
  set,
  category,
  live,
  everLive,
  pinnedIds,
  dirtyIds,
  audio,
  driving,
  onActivate,
  onClose,
  onToggleMute,
  onMove,
  onNew
}: {
  set: WorkbenchTabSet
  category: TabCategory
  live: string[]
  everLive: ReadonlySet<string>
  pinnedIds: ReadonlySet<string>
  dirtyIds: ReadonlySet<string>
  audio: TabAudio
  driving: boolean
  onActivate: (id: string) => void
  onClose: (id: string) => void
  onToggleMute: (id: string) => void
  onMove: (id: string, to: number) => void
  onNew: () => void
}): JSX.Element {
  const [drag, setDrag] = useState<{ id: string; over: number } | null>(null)
  const [heldWidths, setHeldWidths] = useState<Record<string, number> | null>(null)
  const stripRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (!heldWidths || !stripRef.current) return
    let next = heldWidths
    for (const el of stripRef.current.querySelectorAll<HTMLElement>('.wb-tab:not(.pinned)')) {
      const id = el.dataset.wbTabId
      if (id && !(id in next)) next = { ...next, [id]: el.getBoundingClientRect().width }
    }
    if (next !== heldWidths) setHeldWidths(next)
  })

  const dropTab = (to: number): void => {
    const id = drag?.id
    setDrag(null)
    if (id) onMove(id, to)
  }

  const renderTab = (t: WorkbenchTab, i: number): JSX.Element => (
    <span
      key={t.id}
      className={
        'wb-tab' +
        (t.kind === 'files' ? ' pinned' : '') +
        (t.id === set.activeId ? ' on' : '') +
        (t.unread ? ' agent' : '') +
        (t.kind === 'web' && pinnedIds.has(t.id) ? ' driven' : '') +
        (t.kind === 'web' && !live.includes(t.id) && everLive.has(t.id) ? ' frozen' : '') +
        (drag?.id === t.id ? ' dragging' : '') +
        (drag && drag.over === i && drag.id !== t.id ? ' dropbefore' : '')
      }
      title={t.url || t.path || undefined}
      data-wb-tab-id={t.id}
      style={
        heldWidths && t.id in heldWidths ? { width: heldWidths[t.id], flexShrink: 0 } : undefined
      }
      onMouseDown={(e) => {
        if (t.kind === 'files') keepCaretInSessionTerminal(e)
        onActivate(t.id)
      }}
      draggable={t.kind !== 'files'}
      onDragStart={(e) => {
        if (t.kind === 'files') return
        e.dataTransfer.effectAllowed = 'move'
        // PLATFORM§10
        e.dataTransfer.setData('text/plain', t.id)
        setDrag({ id: t.id, over: i })
      }}
      onDragOver={(e) => {
        if (!drag) return
        e.preventDefault()
        if (drag.over !== i) setDrag({ ...drag, over: i })
      }}
      onDrop={(e) => {
        e.preventDefault()
        dropTab(i)
      }}
      data-drop-index={i}
      onDragEnd={() => setDrag(null)}
    >
      <span className="ic">{iconFor(t)}</span>
      <span className="lb">{tabLabel(set, t)}</span>
      {(audio[t.id]?.audible || audio[t.id]?.muted) && (
        <span
          className={'btab-spk' + (audio[t.id]?.muted ? ' muted' : '')}
          title={audio[t.id]?.muted ? 'Unmute tab' : 'Mute tab'}
          aria-label={audio[t.id]?.muted ? 'Unmute tab' : 'Mute tab'}
          onMouseDown={pressOnTabControl}
          onClick={() => onToggleMute(t.id)}
        >
          {audio[t.id]?.muted ? <IconSoundOff size={13} /> : <IconSoundOn size={13} />}
        </span>
      )}
      {t.kind !== 'files' && (
        <span
          className="x"
          title="Close tab"
          aria-label="Close tab"
          onMouseDown={pressOnTabControl}
          onClick={() => onClose(t.id)}
        >
          {dirtyIds.has(t.id) ? (
            <>
              <span className="dirty" title="Unsaved changes" />
              <span className="xhov">
                <IconClose size={12} />
              </span>
            </>
          ) : (
            <IconClose size={12} />
          )}
        </span>
      )}
    </span>
  )

  const shown = set.tabs
    .map((tab, at) => ({ tab, at }))
    .filter(({ tab }) => categoryOfKind(tab.kind) === category)
  const pinned = shown.filter(({ tab }) => tab.kind === 'files')
  const closable = shown.filter(({ tab }) => tab.kind !== 'files')

  return (
    <div
      ref={stripRef}
      className="wb-tabs"
      onMouseEnter={() => setHeldWidths({})}
      onMouseLeave={() => setHeldWidths(null)}
      onWheel={(e) => {
        const strip = e.currentTarget
        if (strip.scrollWidth <= strip.clientWidth) return
        if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return
        e.preventDefault()
        strip.scrollLeft += e.deltaY
      }}
    >
      {pinned.length > 0 && (
        <div className="wb-pin">
          {pinned.map(({ tab, at }) => renderTab(tab, at))}
          {closable.length > 0 && <span className="wb-sep" />}
        </div>
      )}
      {closable.map(({ tab, at }) => renderTab(tab, at))}
      <div className="wb-drag" />
      <div className="wb-spill">
        <button
          className="wb-new"
          aria-label="New tab"
          title={NEW_TAB_TITLE[category]}
          onClick={onNew}
        >
          <IconPlus size={14} />
        </button>
        {driving && (
          <span className="bdriven" title="A CDP client is driving tabs in this session">
            agent driving
          </span>
        )}
      </div>
    </div>
  )
})
