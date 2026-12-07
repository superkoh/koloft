// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'

let aPageFieldLosesTheCaret = (): void => {}
const caretMoves: string[] = []
const mainHeardAWordIsOpen: boolean[] = []
const pagesToldToTakeItBack: number[] = []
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
      },
      reportComposing: (on: boolean) => mainHeardAWordIsOpen.push(on),
      takeInputMethodBackInPage: (guestId: number) => pagesToldToTakeItBack.push(guestId)
    }
  }
  const { watchTheHostInputMethod } = await import('../../src/renderer/src/hostInputMethod')
  watchTheHostInputMethod()
})

afterEach(() => {
  cleanup()
  caretMoves.length = 0
  mainHeardAWordIsOpen.length = 0
  pagesToldToTakeItBack.length = 0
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

  it('tells main while a word is open in the field, waits for it, and hands back once the word is picked', async () => {
    const { field, heard } = fieldTheOwnerTypesIn()
    field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    aPageFieldLosesTheCaret()
    await nextFrame()
    expect(caretMoves).toEqual([])
    field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    expect(mainHeardAWordIsOpen).toEqual([true, false])
    await nextTimer()
    await nextFrame()
    expect(caretMoves).toEqual(A_WHOLE_HAND_BACK)
    expect(heard).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(field)
  })

  it('a word left open in a field that has since gone does not hold up the field the owner types in next', async () => {
    const gone = fieldTheOwnerTypesIn().field
    gone.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    cleanup()
    const { field } = fieldTheOwnerTypesIn()
    aPageFieldLosesTheCaret()
    await nextFrame()
    expect(caretMoves).toEqual(A_WHOLE_HAND_BACK)
    expect(document.activeElement).toBe(field)
  })

  it('with the caret inside a Workbench page, asks main to hand it back in that page and moves no caret in the window', async () => {
    const pageWithTheCaret = Object.assign(document.createElement('webview'), {
      tabIndex: 0,
      getWebContentsId: () => 7
    })
    document.body.appendChild(pageWithTheCaret)
    pageWithTheCaret.focus()
    caretMoves.length = 0
    aPageFieldLosesTheCaret()
    await nextFrame()
    pageWithTheCaret.remove()
    expect(pagesToldToTakeItBack).toEqual([7])
    expect(caretMoves).toEqual([])
  })

  it('leaves the caret alone in a date field, where no words are typed', async () => {
    const { container } = render(<input type="date" />)
    const date = container.querySelector('input') as HTMLInputElement
    date.focus()
    caretMoves.length = 0
    aPageFieldLosesTheCaret()
    await nextFrame()
    expect(caretMoves).toEqual([])
    expect(document.activeElement).toBe(date)
  })
})
