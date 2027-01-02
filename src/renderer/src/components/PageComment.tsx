import { useEffect, useRef, useState, type JSX } from 'react'
import { createPortal } from 'react-dom'
import { barePath } from '@shared/remoteKey'
import type { PageSpot } from '@shared/types'
import { useStore } from '../store'
import type { GuestElement } from './BrowserGuest'
import { CHANGES_MSG, passageAt, passagePrompt, type Passage } from './changesModel'
import { CommentBox, CommentButton, underTheSelection, type CommentTarget } from './CommentBox'
import { relOf } from './filesModel'
import { passageInHtml } from './htmlPassage'

interface OpenComment {
  passage: Passage
  whenFound: Promise<Passage>
  note: string
}

export function PageComment({
  tabId,
  guest,
  guestId,
  wsRoot,
  commentTo
}: {
  tabId: string | null
  guest: GuestElement | null
  guestId: number
  wsRoot: string | null
  commentTo: CommentTarget
}): JSX.Element {
  const [ends, setEnds] = useState<Record<number, PageSpot | null>>({})
  const [open, setOpen] = useState<Record<string, OpenComment>>({})
  const openNow = useRef(open)

  useEffect(
    () =>
      window.api.browser.onSelectionEnd((s) => setEnds((all) => ({ ...all, [s.guestId]: s.end }))),
    []
  )

  const change = (id: string, next: OpenComment | null): void => {
    const { [id]: _was, ...others } = openNow.current
    openNow.current = next ? { ...others, [id]: next } : others
    setOpen(openNow.current)
  }

  const openComment = async (id: string): Promise<void> => {
    const page = await window.api.browser.selectedWords(guestId).catch(() => null)
    if (!page) return useStore.getState().showToast(CHANGES_MSG.wordsNotRead)
    const rel = barePath(relOf(page.path, wsRoot))
    const fileOnly = passageAt(rel, '', null, page.said)
    const whenFound = window.api.preview
      .readText(page.path)
      .then((html) => passageInHtml(rel, html, page))
      .catch(() => fileOnly)
    change(id, { passage: fileOnly, whenFound, note: '' })
    const passage = await whenFound
    const now = openNow.current[id]
    if (now?.whenFound === whenFound) change(id, { ...now, passage })
  }

  const put = async (id: string, { whenFound }: OpenComment): Promise<void> => {
    const passage = await whenFound
    const now = openNow.current[id]
    if (now?.whenFound !== whenFound || commentTo.blockedNow()) return
    change(id, null)
    commentTo.put(passagePrompt(passage, now.note, 'html'))
  }

  const body = guest?.parentElement
  const end = ends[guestId]
  return (
    <>
      {body &&
        end &&
        tabId &&
        !open[tabId] &&
        createPortal(
          <CommentButton
            at={underTheSelection(end.right * body.clientWidth, end.bottom * body.clientHeight, {
              width: body.clientWidth,
              height: body.clientHeight
            })}
            blocked={commentTo.blocked}
            onClick={() => void openComment(tabId)}
          />,
          body
        )}
      {Object.entries(open).map(([id, comment]) => (
        <div key={id} hidden={id !== tabId}>
          <CommentBox
            on="passage"
            head={`${comment.passage.place} · “${comment.passage.selected}”`}
            blocked={commentTo.blocked}
            note={comment.note}
            setNote={(note) => change(id, { ...openNow.current[id], note })}
            onClose={() => change(id, null)}
            onPut={() => void put(id, comment)}
          />
        </div>
      ))}
    </>
  )
}
