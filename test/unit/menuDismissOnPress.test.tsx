// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import { useState } from 'react'
import { render, cleanup, fireEvent, screen } from '@testing-library/react'
import { useDismissOnOutside } from '../../src/renderer/src/components/menuPlace'

afterEach(cleanup)

function Page() {
  const [open, setOpen] = useState<true | null>(true)
  useDismissOnOutside(!!open, setOpen)
  return (
    <>
      <button aria-expanded={!!open} onClick={() => setOpen(open ? null : true)}>
        Sort
      </button>
      {open && (
        <div role="menu" aria-label="Sort menu">
          <div className="mi">Newest</div>
        </div>
      )}
      <button onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
        Fold
      </button>
      <button aria-expanded disabled>
        More
      </button>
      <div>Row</div>
    </>
  )
}

const menuShown = (): boolean => screen.queryByRole('menu', { name: 'Sort menu' }) !== null

describe('a menu kept by useDismissOnOutside closes on any press outside it, before any click', () => {
  it('a right press on another row closes it', () => {
    render(<Page />)
    fireEvent.pointerDown(screen.getByText('Row'), { button: 2 })
    expect(menuShown()).toBe(false)
  })

  it('a press on a control that stops its own press and click closes it', () => {
    render(<Page />)
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Fold' }))
    expect(menuShown()).toBe(false)
  })

  it('a press on a disabled trigger, which gets no click, closes it', () => {
    render(<Page />)
    fireEvent.pointerDown(screen.getByRole('button', { name: 'More' }))
    expect(menuShown()).toBe(false)
  })

  it('a click with no press before it, as Enter on a button sends, still closes it', () => {
    render(<Page />)
    fireEvent.click(screen.getByText('Row'))
    expect(menuShown()).toBe(false)
  })

  it('a press inside the menu, or on the trigger that opened it, leaves it to their own click', () => {
    render(<Page />)
    fireEvent.pointerDown(screen.getByText('Newest'))
    expect(menuShown()).toBe(true)
    const trigger = screen.getByRole('button', { name: 'Sort' })
    fireEvent.pointerDown(trigger)
    expect(menuShown()).toBe(true)
    fireEvent.click(trigger)
    expect(menuShown()).toBe(false)
  })
})
