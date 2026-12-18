import { useCallback, useEffect, useLayoutEffect, useRef, useState, type JSX } from 'react'
import { rowsOnScreen } from '../browseModel'

export interface RowRunHandle {
  ids: readonly string[]
  reveal: (id: string) => boolean
}

export type RowRuns = Map<HTMLElement, RowRunHandle>

const FT_NODE_MIN_HEIGHT_PX = 26
const ROWS_BEFORE_THE_FIRST_MEASURE = 40

export function BrowseRowRun({
  ids,
  row,
  scroller,
  runs
}: {
  ids: readonly string[]
  row: (i: number) => JSX.Element
  scroller: { current: HTMLElement | null }
  runs: RowRuns
}): JSX.Element {
  const boxRef = useRef<HTMLDivElement>(null)
  const rowPx = useRef(FT_NODE_MIN_HEIGHT_PX)
  const idsRef = useRef(ids)
  idsRef.current = ids
  const [slice, setSlice] = useState(() => ({
    start: 0,
    end: Math.min(ids.length, ROWS_BEFORE_THE_FIRST_MEASURE)
  }))

  const runTop = useCallback((): number | null => {
    const box = boxRef.current
    const body = scroller.current
    if (!box || !body) return null
    return box.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop
  }, [scroller])

  const place = useCallback((): void => {
    const body = scroller.current
    const top = runTop()
    if (!body || top === null) return
    const drawn = boxRef.current?.querySelector<HTMLElement>('.ft-node')
    if (drawn?.offsetHeight) rowPx.current = drawn.offsetHeight
    const next = rowsOnScreen({
      runTop: top,
      rowPx: rowPx.current,
      count: idsRef.current.length,
      scrollTop: body.scrollTop,
      viewPx: body.clientHeight
    })
    setSlice((s) => (s.start === next.start && s.end === next.end ? s : next))
  }, [scroller, runTop])

  useLayoutEffect(place)

  useEffect(() => {
    const body = scroller.current
    if (!body) return
    body.addEventListener('scroll', place, { passive: true })
    const seen = new ResizeObserver(place)
    seen.observe(body)
    return () => {
      body.removeEventListener('scroll', place)
      seen.disconnect()
    }
  }, [scroller, place])

  useLayoutEffect(() => {
    const box = boxRef.current
    if (!box) return
    runs.set(box, {
      ids,
      reveal: (id) => {
        const i = idsRef.current.indexOf(id)
        const body = scroller.current
        const top = runTop()
        if (i < 0 || !body || top === null) return false
        const rowTop = top + i * rowPx.current
        if (rowTop < body.scrollTop) body.scrollTop = rowTop
        else if (rowTop + rowPx.current > body.scrollTop + body.clientHeight)
          body.scrollTop = rowTop + rowPx.current - body.clientHeight
        place()
        return true
      }
    })
    return () => {
      runs.delete(box)
    }
  })

  const end = Math.min(slice.end, ids.length)
  const start = Math.min(slice.start, end)
  const rows: JSX.Element[] = []
  for (let i = start; i < end; i++) rows.push(row(i))
  return (
    <div className="bv-run" ref={boxRef}>
      {start > 0 && <div style={{ height: start * rowPx.current }} aria-hidden />}
      {rows}
      {end < ids.length && (
        <div style={{ height: (ids.length - end) * rowPx.current }} aria-hidden />
      )}
    </div>
  )
}
