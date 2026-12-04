// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'

let aPageFieldLosesTheCaret = (): void => {}
const caretMoves: string[] = []
const A_WHOLE_HAND_BACK = [
  'focusout INPUT',
  'focusin TEXTAREA',
  'focusout TEXTAREA',
  'focusin INPUT'
]

const nextFrame = (): Promise<void> => new Promise((done) => requestAnimationFrame(() => done()))
const nextTimer = (): Promise<void> => new Promise((done) => setTimeout(done, 0))

beforeAll(async () => {
  for (const type of ['focusout', 'focusin'])
    window.addEventListener(
      type,
      (e) => caretMoves.push(`${type} ${(e.target as Element).tagName}`),
      true
    )
  ;(window as unknown as { api: unknown }).api = {
    browser: {
      onTakeInputMethodBack: (cb: () => void) => {
        aPageFieldLosesTheCaret = cb
      }
    }
  }
  const { handTheInputMethodBackWhenAPageFieldLosesTheCaret } =
    await import('../../src/renderer/src/inputMethodHandBack')
  handTheInputMethodBackWhenAPageFieldLosesTheCaret()
})

afterEach(() => {
  cleanup()
  caretMoves.length = 0
})

function fieldTheOwnerTypesIn(): { field: HTMLInputElement; heard: ReturnType<typeof vi.fn> } {
  const heard = vi.fn()
  const { getByRole } = render(<input onBlur={heard} onFocus={heard} />)
  const field = getByRole('textbox') as HTMLInputElement
  for (const type of ['blur', 'focus', 'focusout', 'focusin']) field.addEventListener(type, heard)
  field.focus()
  heard.mockClear()
  caretMoves.length = 0
  return { field, heard }
}

describe('handing the input method back when a Workbench page’s field loses the caret', () => {
  it('moves the caret from the field the owner types in to a hidden one and back, and the field hears neither that it lost the caret nor that it got it again', async () => {
    const { field, heard } = fieldTheOwnerTypesIn()
    aPageFieldLosesTheCaret()
    await nextFrame()
    expect(caretMoves).toEqual(A_WHOLE_HAND_BACK)
    expect(heard).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(field)
    expect(document.querySelectorAll('textarea')).toHaveLength(0)
  })

  it('waits while a word is still open in the field, and hands back once the word is picked', async () => {
    const { field, heard } = fieldTheOwnerTypesIn()
    field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    aPageFieldLosesTheCaret()
    await nextFrame()
    expect(caretMoves).toEqual([])
    field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    await nextTimer()
    await nextFrame()
    expect(caretMoves).toEqual(A_WHOLE_HAND_BACK)
    expect(heard).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(field)
  })

  it('leaves the caret alone when it is in a menu and not in a field words are typed in', async () => {
    const { getByRole } = render(<div role="listbox" tabIndex={-1} />)
    const menu = getByRole('listbox')
    menu.focus()
    caretMoves.length = 0
    aPageFieldLosesTheCaret()
    await nextFrame()
    expect(caretMoves).toEqual([])
    expect(document.activeElement).toBe(menu)
  })
})
