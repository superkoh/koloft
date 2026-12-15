import { memo, type JSX, type ReactNode } from 'react'
import { IconChanges, IconFileTree, IconShell, IconSoundOn, IconWeb, type Icon } from '../icons'
import { keepCaretInSessionTerminal } from '../keys'
import { WORKBENCH_CATEGORIES } from '@shared/workbenchCategories'
import type { WorkbenchCategory } from './workbenchTabs'

const RAIL_BUTTON: Record<WorkbenchCategory, { icon: Icon; takesCaret: boolean }> = {
  changes: { icon: IconChanges, takesCaret: false },
  files: { icon: IconFileTree, takesCaret: false },
  web: { icon: IconWeb, takesCaret: true },
  terminal: { icon: IconShell, takesCaret: true }
}

const CATEGORIES = WORKBENCH_CATEGORIES.map((c) => ({
  id: c.category,
  label: c.label,
  keys: `⌘${c.digit}`,
  ...RAIL_BUTTON[c.category]
}))

const AGENT_DRIVING_NOTE = ' · an agent is driving a page'

export const WorkbenchRail = memo(function WorkbenchRail({
  category,
  changed,
  unsaved,
  unread,
  audible,
  driving,
  terminal,
  parts,
  onShow
}: {
  category: WorkbenchCategory
  changed: number
  unsaved: boolean
  unread: boolean
  audible: boolean
  driving: boolean
  terminal: boolean
  parts: ReactNode
  onShow: (category: WorkbenchCategory) => void
}): JSX.Element {
  const mark = (id: WorkbenchCategory): JSX.Element | null => {
    if (id === 'changes') return changed > 0 ? <span className="wb-rb-n">{changed}</span> : null
    if (id === category) return null
    if (id === 'files')
      return unsaved ? <span className="wb-rb-dot" title="Unsaved changes" /> : null
    if (id !== 'web') return null
    if (audible)
      return (
        <span className="wb-rb-spk" title="A page is playing sound">
          <IconSoundOn size={10} />
        </span>
      )
    return unread ? <span className="wb-rb-dot" /> : null
  }
  return (
    <div className="wb-rail">
      {CATEGORIES.filter((c) => c.id !== 'terminal' || terminal).map((c) => {
        const driven = driving && c.id === 'web'
        return (
          <button
            key={c.id}
            className={'wb-rb' + (c.id === category ? ' on' : '') + (driven ? ' driven' : '')}
            data-category={c.id}
            aria-label={c.label}
            aria-pressed={c.id === category}
            title={`${c.label} ${c.keys}${driven ? AGENT_DRIVING_NOTE : ''}`}
            onMouseDown={c.takesCaret ? undefined : keepCaretInSessionTerminal}
            onClick={() => onShow(c.id)}
          >
            <c.icon size={16} />
            {mark(c.id)}
          </button>
        )
      })}
      <span className="wb-rail-gap" />
      {parts}
    </div>
  )
})
