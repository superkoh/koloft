import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type JSX,
  type KeyboardEvent
} from 'react'
import { flushSync } from 'react-dom'
import { IconAiStart, IconFolder, IconSearch } from '../icons'
import type { BackendId, HostId, SearchSnippet, SessionSearchHit } from '@shared/types'
import type { SessionRoute } from '@shared/sessionRoute'
import { BACKEND_LABEL } from '@shared/sessionBackend'
import { basename } from '@shared/preview'
import { hostOf, parseRemoteKey } from '@shared/remoteKey'
import type { PastedPicture } from '@shared/pastedPictures'
import { askPinnedRoute, askRoute, pinnedRoute } from '../aiStart'
import { isComposing } from '../keys'
import {
  completeMention,
  mentionCandidates,
  mentionTyping,
  namedWorkspaces,
  paletteGroups,
  paletteSessions,
  paletteWorkspaces,
  pinnedWorkspace,
  SESSION_ROWS_PER_BATCH,
  type MentionTyping,
  type PaletteAction,
  type PaletteGroup,
  type PaletteItem,
  type PaletteWorkspace
} from '../palette'
import { tellPicturesNotSent } from '../picturesNotSent'
import { openSessionRow } from '../sessionClick'
import { mixesBackends, relTime } from '../sessionRows'
import { useStore } from '../store'
import { giveTheKeysBackAfterADialog } from '../dialogOpen'
import { SessionBackendIcon } from './SessionBackendIcon'
import { startOrList, type AgentChoice } from '../agentChoice'
import { BusyLine, SessionLaunchButtons } from './SessionLaunchButtons'
import { PastedPictures } from './PastedPictures'
import '../commandPalette.css'
import '../workspaceSidebar.css'
import '../workspacePicker.css'
import '../restoreDialog.css'

const SEARCH_AFTER_TYPING_MS = 400
const PICTURE_NOT_KEPT = 'Koloft could not keep that picture. It takes PNG, JPEG, GIF and WebP.'

function copiedAsRichText(copied: DataTransfer): boolean {
  return copied.types.includes('text/html') && !!copied.getData('text/plain').trim()
}

function dataUrlOf(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

let lastSearchId = 0

function workspaceLabel(wsPath: string): string {
  const key = parseRemoteKey(wsPath)
  return key ? `${key.host}:${basename(key.path)}` : basename(wsPath)
}

function countLine(n: number): string {
  if (!n) return 'No matches'
  return n === 1 ? '1 conversation' : `${n} conversations`
}

type SearchLeft = 'all' | 'machines' | 'none'

function searchLine(left: SearchLeft, n: number): string {
  if (left === 'all') return 'Searching…'
  if (left === 'none') return countLine(n)
  return `${countLine(n)} ${n ? 'so far' : 'yet'} · a machine is still answering`
}

function startLabel(asksAssist: boolean, backend: string | undefined): string {
  const verb = asksAssist ? 'Ask AI' : 'Start'
  if (backend) return `${verb} · ${backend}`
  return asksAssist ? verb : 'Start a session'
}

const SNIPPET_LEAD_CHARS = 24
const LONGEST_TEXT_SCANNED_WHILE_TYPING = 80

function worthScanningWhileTyping(typed: string): boolean {
  return (
    typed.length >= 2 && typed.length <= LONGEST_TEXT_SCANNED_WHILE_TYPING && !typed.includes('\n')
  )
}

function SnippetText({ snippet, short }: { snippet: SearchSnippet; short?: boolean }): JSX.Element {
  const lead =
    short && snippet.before.length > SNIPPET_LEAD_CHARS
      ? `…${snippet.before.slice(-SNIPPET_LEAD_CHARS)}`
      : snippet.before
  return (
    <>
      {lead}
      <b>{snippet.match}</b>
      {snippet.after}
    </>
  )
}

function tipsFor(
  mode: 'ask' | 'thinking' | 'search',
  naming: boolean,
  twoNamed: boolean,
  picked: boolean,
  listed: boolean,
  pictureAlone: boolean,
  savingPicture: boolean
): string {
  if (mode === 'thinking') return 'Esc cancel'
  if (savingPicture) return 'Keeping the picture…'
  if (mode === 'search') return '↓↑ move · ⏎ open · Esc back'
  if (naming) return '↓↑ move · ⏎ pick · Esc'
  if (picked) return '↓↑ move · ⏎ open · Esc'
  if (twoNamed) return 'Name one workspace · Esc'
  if (listed) return '↓ pick a match · Esc'
  if (pictureAlone) return 'Say what to do with the picture · Esc'
  return '⇧⏎ new line · Esc'
}

export type PaletteRouted = (
  prompt: string,
  backend: BackendId,
  route: SessionRoute | null,
  pictures: readonly PastedPicture[]
) => void

export function CommandPalette({
  actions,
  onClose,
  onKeysHaveNoPlace,
  onRouted,
  onOpenHit,
  choices
}: {
  actions: PaletteAction[]
  onClose: () => void
  onKeysHaveNoPlace: () => void
  onRouted: PaletteRouted
  onOpenHit: (hit: SessionSearchHit) => void
  choices: Record<HostId, AgentChoice>
}): JSX.Element {
  const rows = useStore((s) => s.workspaceRows)
  const sessions = useStore((s) => s.sessions)
  const tabs = useStore((s) => s.tabs)
  const attention = useStore((s) => s.attention)
  const [query, setQuery] = useState('')
  const [caret, setCaret] = useState(0)
  const [dismissedAt, setDismissedAt] = useState<number | null>(null)
  const [hotKey, setHotKey] = useState<string | null>(null)
  const [composing, setComposing] = useState(false)
  const [mode, setMode] = useState<'ask' | 'thinking' | 'search'>('ask')
  const [hits, setHits] = useState<SessionSearchHit[]>([])
  const [searchLeft, setSearchLeft] = useState<SearchLeft>('all')
  const [listOpen, setListOpen] = useState(false)
  const [grown, setGrown] = useState({ typed: '', rows: SESSION_ROWS_PER_BATCH })
  const [pictures, setPictures] = useState<PastedPicture[]>([])
  const [saving, setSaving] = useState(0)
  const [hadTheKeysBefore] = useState(() => document.activeElement)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const asking = useRef<ReturnType<typeof askRoute> | null>(null)

  const sessionItems = useMemo(
    () => paletteSessions(rows, sessions, tabs, attention),
    [rows, sessions, tabs, attention]
  )
  const workspaceItems = useMemo(() => paletteWorkspaces(rows, window.api.home), [rows])
  const showBackend = mixesBackends(sessionItems.map((s) => s.row))
  const named = namedWorkspaces(query, workspaceItems)
  const pin = pinnedWorkspace(query, named)
  const choice = choices[pin ? hostOf(pin.wsPath) : 'local']
  const twoNamed = new Set(named.map((n) => n.wsPath)).size > 1
  const routedByAssist = !pin
  const typed = (pin ? pin.prompt : query).trim()
  const startable = !!typed && !twoNamed && !saving
  const tagging = mode === 'ask' ? mentionTyping(query, caret) : null
  const offered = tagging && tagging.start !== dismissedAt ? tagging : null
  const suggestions = offered ? mentionCandidates(workspaceItems, offered, named) : []
  const mention = suggestions.length > 0 ? offered : null
  const scan = mode === 'search' || (!composing && !mention && worthScanningWhileTyping(typed))
  const sessionRows = grown.typed === typed ? grown.rows : SESSION_ROWS_PER_BATCH
  const groups: PaletteGroup[] = mention
    ? [{ title: 'Workspaces', items: suggestions }]
    : paletteGroups(sessionItems, workspaceItems, actions, typed, scan ? hits : [], sessionRows)
  const sessionGroup = groups.find((g) => g.title === 'Sessions')
  const sessionsHidden = sessionGroup?.hidden ?? 0
  const showMoreSessions = (): void => {
    if (sessionsHidden === 0) return
    const rows = sessionRows + SESSION_ROWS_PER_BATCH
    setGrown((had) => (had.typed === typed && had.rows >= rows ? had : { typed, rows }))
  }
  const visible = groups.flatMap((g) => g.items)
  const lastListedSessionAt = sessionGroup ? visible.indexOf(sessionGroup.items.at(-1)!) : -1
  const keys = mode === 'search' ? hits.map((h) => h.row.id) : visible.map((i) => i.key)
  const count = keys.length
  const keyAt = keys.indexOf(hotKey ?? '')
  const at = keyAt >= 0 ? keyAt : (mode === 'search' || mention) && count > 0 ? 0 : null
  const startIsDefault = mode === 'ask' && at === null && startable
  const pick = (i: number | null): void => setHotKey(i === null ? null : keys[i])

  const complete = (word: MentionTyping, ws: PaletteWorkspace): void => {
    const done = completeMention(query, word, ws.tag)
    flushSync(() => {
      setQuery(done.text)
      setCaret(done.caret)
      setHotKey(null)
    })
    inputRef.current?.setSelectionRange(done.caret, done.caret)
  }

  const openHit = (hit: SessionSearchHit): void => {
    tellPicturesNotSent(pictures.length + saving)
    onOpenHit(hit)
  }

  const open = (item: PaletteItem | undefined): void => {
    if (!item || (item.kind === 'action' && item.disabled)) return
    if (mention && item.kind === 'workspace') return complete(mention, item)
    if (item.kind === 'more') return search()
    if (item.kind === 'hit') return openHit(item.hit)
    onClose()
    tellPicturesNotSent(pictures.length + saving)
    if (item.kind === 'session') openSessionRow(item.row, item.wsPath)
    else if (item.kind === 'workspace') useStore.getState().selectWorkspace(item.wsPath)
    else item.run()
  }

  const start = (backend: BackendId = choice.lead): void => {
    if (mode !== 'ask' || !startable) return
    const namesAWorktree = (w: (typeof rows)[number]): boolean =>
      w.workspace.path === pin?.wsPath && w.workspace.isGit && !w.workspace.missing
    if (pin && !rows.some(namesAWorktree)) {
      onRouted(typed, backend, pinnedRoute(pin.wsPath, null), pictures)
      return
    }
    setMode('thinking')
    const ask = pin ? askPinnedRoute(pin.wsPath, typed) : askRoute(typed)
    asking.current = ask
    void ask.result.then((route) => {
      if (asking.current !== ask) return
      asking.current = null
      onRouted(typed, backend, route, pictures)
    })
  }

  const keep = async (files: File[]): Promise<void> => {
    setSaving((n) => n + 1)
    for (const file of files) {
      const shown = await dataUrlOf(file).catch(() => null)
      const path = shown && (await window.api.palette.savePicture(shown).catch(() => null))
      if (shown && path) setPictures((had) => [...had, { path, shown }])
      else useStore.getState().showToast(PICTURE_NOT_KEPT)
    }
    setSaving((n) => n - 1)
  }

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>): void => {
    if (mode !== 'ask' || copiedAsRichText(e.clipboardData)) return
    const files = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'))
    if (!files.length) return
    e.preventDefault()
    void keep(files)
  }

  const stopAsking = (): void => {
    asking.current?.cancel()
    asking.current = null
  }

  const search = (): void => {
    if (!typed) return
    setMode('search')
    setHotKey(null)
  }

  const closeWithNothingPicked = (byEsc: boolean): void => {
    const at = document.activeElement
    const keysMovedOn = at !== document.body && !at?.closest('.palette')
    onClose()
    if (hadTheKeysBefore instanceof HTMLElement && !keysMovedOn)
      giveTheKeysBackAfterADialog(hadTheKeysBefore, byEsc, onKeysHaveNoPlace)
  }

  // PLATFORM§25
  useLayoutEffect(() => {
    inputRef.current?.focus()
    return () => stopAsking()
  }, [])

  useEffect(() => {
    if (!typed || !scan) return
    const id = ++lastSearchId
    setHits([])
    setSearchLeft('all')
    const off = window.api.sessions.onSearchHits((found) => {
      if (found.searchId !== id) return
      if (found.hits.length)
        setHits((had) => [...had, ...found.hits].sort((a, b) => b.row.mtime - a.row.mtime))
      if (found.done) setSearchLeft('none')
      else if (found.onlyMachinesLeft) setSearchLeft('machines')
    })
    let sent = false
    const timer = setTimeout(() => {
      sent = true
      window.api.sessions.search(id, typed)
    }, SEARCH_AFTER_TYPING_MS)
    return () => {
      clearTimeout(timer)
      off()
      if (sent) window.api.sessions.search(++lastSearchId, '')
    }
  }, [typed, scan])

  // PLATFORM§25
  useLayoutEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      if (mode === 'thinking') stopAsking()
      if (mode === 'ask') closeWithNothingPicked(true)
      else {
        setMode('ask')
        setHotKey(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  useEffect(() => {
    listRef.current?.querySelector('.hot')?.scrollIntoView({ block: 'nearest' })
  }, [at, query, mode])

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (isComposing(e)) return
    if (mode === 'thinking') {
      if (e.key === 'Enter') e.preventDefault()
      return
    }
    const listTakesArrows = !!mention || !query.includes('\n')
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && count > 0 && listTakesArrows) {
      e.preventDefault()
      if (e.key === 'ArrowDown') {
        if (mode === 'ask' && at === lastListedSessionAt && sessionsHidden > 0) {
          showMoreSessions()
          return
        }
        const next = at === null ? 0 : Math.min(at + 1, count - 1)
        if (mode === 'ask' && next === lastListedSessionAt) showMoreSessions()
        pick(next)
      } else pick(at ? at - 1 : null)
      return
    }
    if (mention && e.key === 'Tab') {
      e.preventDefault()
      complete(mention, suggestions[at ?? 0])
      return
    }
    if (mention && e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      setDismissedAt(mention.start)
      return
    }
    if (e.key !== 'Enter' || (e.shiftKey && mode === 'ask')) return
    e.preventDefault()
    e.stopPropagation()
    if (e.altKey) search()
    else if (mode === 'search') {
      if (at !== null && hits[at]) openHit(hits[at])
    } else if (at !== null && !e.metaKey) open(visible[at])
    else startOrList(e.metaKey, choice, start, () => startable && setListOpen(true))
  }

  const rowOf = (item: PaletteItem): JSX.Element => {
    const i = visible.indexOf(item)
    const cold =
      item.kind === 'session' && !item.row.running && !item.row.inBackground && !item.row.pending
    const dim = item.kind === 'action' && item.disabled
    return (
      <div
        key={item.key}
        className={
          'cb-row' + (cold ? ' cold' : '') + (dim ? ' dim' : '') + (i === at ? ' hot' : '')
        }
        role="option"
        aria-selected={i === at}
        aria-disabled={dim || undefined}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => open(item)}
      >
        {item.kind === 'session' && (
          <>
            {showBackend && <SessionBackendIcon backend={item.row.backendId} />}
            <span className="wsp-name">{item.title}</span>
            {item.callingClass && <span className={item.callingClass} />}
            <span className="note">{item.note}</span>
          </>
        )}
        {item.kind === 'workspace' && (
          <>
            <span className="fico">
              <IconFolder size={15} />
            </span>
            <span className="wsp-name">{item.name}</span>
            <span className="note">{item.note}</span>
          </>
        )}
        {item.kind === 'action' && (
          <>
            <span className="wsp-name">{item.label}</span>
            {item.keys && <span className="k">{item.keys}</span>}
          </>
        )}
        {item.kind === 'hit' && (
          <>
            {showBackend && <SessionBackendIcon backend={item.hit.row.backendId} />}
            <span className="wsp-name">{item.hit.row.title}</span>
            {item.hit.snippet && (
              <span className="note">
                <SnippetText snippet={item.hit.snippet} short />
              </span>
            )}
          </>
        )}
        {item.kind === 'more' && (
          <>
            <span className="wsp-name">All {countLine(item.count)} that mention it</span>
            <span className="k">⌥⏎</span>
          </>
        )}
      </div>
    )
  }

  const now = Date.now()

  const results = (): JSX.Element | null => {
    if (mode === 'thinking')
      return (
        <div className="pal-status">
          <BusyLine>{pin ? 'Naming its worktree…' : 'Working out who should take this…'}</BusyLine>
        </div>
      )
    if (mode === 'search')
      return (
        <div className="pal-results" ref={listRef}>
          <div className="pal-count">{searchLine(searchLeft, hits.length)}</div>
          <div className="restore-list" role="listbox" aria-label="Conversations">
            {hits.map((h, i) => (
              <button
                key={h.row.id}
                className={'restore-row' + (i === at ? ' hot' : '')}
                role="option"
                aria-selected={i === at}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => openHit(h)}
              >
                <span className="restore-title">{h.row.title}</span>
                {h.snippet && (
                  <span className="restore-snippet">
                    <SnippetText snippet={h.snippet} />
                  </span>
                )}
                <span className="restore-meta">
                  <SessionBackendIcon backend={h.row.backendId} />
                  <span>
                    {workspaceLabel(h.workspacePath)} · {h.row.worktree} ·{' '}
                    {h.row.running ? 'running' : relTime(h.row.mtime, now)}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </div>
      )
    if (visible.length === 0) return null
    return (
      <div
        className="pal-results"
        role="listbox"
        aria-label="Results"
        ref={listRef}
        onScroll={(e) => {
          const el = e.currentTarget
          if (el.scrollTop + 2 * el.clientHeight >= el.scrollHeight) showMoreSessions()
        }}
      >
        {groups.map((g) => (
          <div key={g.title} role="group" aria-label={g.title}>
            <div className="cb-hd">{g.title}</div>
            {g.items.map(rowOf)}
          </div>
        ))}
      </div>
    )
  }

  const tips = tipsFor(
    mode,
    !!mention,
    twoNamed,
    at !== null,
    visible.length > 0,
    pictures.length > 0 && !typed,
    saving > 0
  )

  return (
    <div
      className="modal-backdrop palette-top"
      onMouseDown={(e) => e.target === e.currentTarget && e.preventDefault()}
      onClick={() => closeWithNothingPicked(false)}
    >
      <div
        className="modal palette"
        role="dialog"
        aria-label="Command palette"
        onClick={(e) => e.stopPropagation()}
      >
        <div className={'pal-ask' + (mode === 'thinking' ? ' waiting' : '')}>
          <span className="pal-glyph">
            {mode === 'search' ? <IconSearch size={18} /> : <IconAiStart size={18} />}
          </span>
          <textarea
            ref={inputRef}
            className="pal-field"
            rows={1}
            spellCheck={false}
            autoComplete="off"
            placeholder="Ask or tell Koloft anything, or find a session to jump to…"
            aria-label="Ask or jump"
            readOnly={mode === 'thinking'}
            value={query}
            onChange={(e) => {
              const { value, selectionStart } = e.target
              setQuery(value)
              setCaret(selectionStart)
              setHotKey(null)
              if (mentionTyping(value, selectionStart)?.start !== dismissedAt) setDismissedAt(null)
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
          />
        </div>
        <PastedPictures
          pictures={pictures}
          disabled={mode === 'thinking'}
          onRemove={(gone) => setPictures((had) => had.filter((p) => p !== gone))}
        />
        {results()}
        <div className="pal-bar">
          <span className="pal-tips">{tips}</span>
          {mode === 'ask' && (
            <>
              <button
                className="pal-pill"
                disabled={!typed}
                onMouseDown={(e) => e.preventDefault()}
                onClick={search}
              >
                Search conversations <span className="k">⌥⏎</span>
              </button>
              <SessionLaunchButtons
                choice={choice}
                open={listOpen}
                onOpen={setListOpen}
                className={'pal-pill' + (startIsDefault ? ' go' : '')}
                icon={false}
                keyHint={startIsDefault}
                busy={false}
                disabled={!startable}
                label={(backend) => (
                  <>
                    <IconAiStart size={12} className="pal-pill-glyph" />{' '}
                    {startLabel(
                      routedByAssist,
                      choice.listed.length > 1 ? BACKEND_LABEL[backend] : undefined
                    )}
                  </>
                )}
                onStart={start}
              />
            </>
          )}
        </div>
      </div>
    </div>
  )
}
