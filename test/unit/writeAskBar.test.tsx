// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { WriteAskView } from '@core/connector'
import {
  WRITE_BODY_COLLAPSE_CHARS,
  WriteAskBar
} from '../../src/renderer/src/components/WriteAskBar'

const answerMock = vi.fn()
const dismissMock = vi.fn()

beforeEach(() => {
  answerMock.mockReset()
  dismissMock.mockReset()
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      writeAsks: {
        list: vi.fn(async () => []),
        onAsks: vi.fn(() => () => {}),
        answer: answerMock,
        dismiss: dismissMock
      }
    }
  })
})

afterEach(() => {
  cleanup()
})

function makeAsk(overrides: Partial<WriteAskView> = {}): WriteAskView {
  return {
    id: 'ask-1',
    tabId: 'tab-1',
    connectorId: 'mail-svc',
    connectorName: 'Mail Service',
    accountLabel: 'work@acme.com',
    by: 'Session Alpha',
    phase: 'pending',
    preview: {
      accountLabel: 'work@acme.com',
      actionSummary: 'Send email to bob@partner.com',
      target: 'To: bob@partner.com',
      body: 'Short body text',
      attachments: ['report.pdf', 'slides.pptx']
    },
    ...overrides
  }
}

describe('WriteAskBar', () => {
  it('renders connector details, attachments, and handles Allow and Decline clicks', () => {
    render(<WriteAskBar asks={[makeAsk()]} shown={true} />)

    expect(
      screen.getByRole('dialog', { name: 'Confirm external write: Mail Service' })
    ).toBeTruthy()
    expect(screen.getByText('work@acme.com')).toBeTruthy()
    expect(screen.getByText('Send email to bob@partner.com')).toBeTruthy()
    expect(screen.getByText('To: bob@partner.com')).toBeTruthy()
    expect(screen.getByText('report.pdf')).toBeTruthy()
    expect(screen.getByText('slides.pptx')).toBeTruthy()
    expect(screen.getByText('Short body text')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Show full text' })).toBeNull()
    expect(screen.getByText('Nothing is done until you allow it.')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Allow' }))
    expect(answerMock).toHaveBeenCalledWith('ask-1', true)

    fireEvent.click(screen.getByRole('button', { name: 'Decline' }))
    expect(answerMock).toHaveBeenCalledWith('ask-1', false)
  })

  it('collapses long bodies by default and expands to full text on click', () => {
    const tailMarker = 'TAIL_END_MARKER'
    const longBody = 'A'.repeat(WRITE_BODY_COLLAPSE_CHARS + 50) + tailMarker
    render(
      <WriteAskBar
        asks={[
          makeAsk({
            preview: {
              accountLabel: 'work@acme.com',
              actionSummary: 'Send email',
              target: 'bob@partner.com',
              body: longBody
            }
          })
        ]}
        shown={true}
      />
    )

    expect(screen.queryByText(new RegExp(tailMarker))).toBeNull()
    const toggle = screen.getByRole('button', { name: 'Show full text' })
    fireEvent.click(toggle)
    expect(screen.getByText(new RegExp(tailMarker))).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Show less' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Show less' }))
    expect(screen.queryByText(new RegExp(tailMarker))).toBeNull()
  })

  it('renders concurrent asks independently and routes clicks by each ask id', () => {
    const first = makeAsk({
      id: 'ask-first',
      preview: {
        accountLabel: 'work@acme.com',
        actionSummary: 'Send first message',
        target: 'target-1',
        body: 'body-1'
      }
    })
    const second = makeAsk({
      id: 'ask-second',
      preview: {
        accountLabel: 'work@acme.com',
        actionSummary: 'Send second message',
        target: 'target-2',
        body: 'body-2'
      }
    })

    render(<WriteAskBar asks={[first, second]} shown={true} />)
    const dialogs = screen.getAllByRole('dialog')
    expect(dialogs).toHaveLength(2)

    const allowButtons = screen.getAllByRole('button', { name: 'Allow' })
    const declineButtons = screen.getAllByRole('button', { name: 'Decline' })
    fireEvent.click(declineButtons[0])
    fireEvent.click(allowButtons[1])

    expect(answerMock).toHaveBeenNthCalledWith(1, 'ask-first', false)
    expect(answerMock).toHaveBeenNthCalledWith(2, 'ask-second', true)
  })

  it('disables controls while running and shows error with Dismiss when failed', () => {
    const { rerender } = render(<WriteAskBar asks={[makeAsk({ phase: 'running' })]} shown={true} />)
    expect(screen.getByRole('button', { name: 'Decline' }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('button', { name: 'Sending…' }).hasAttribute('disabled')).toBe(true)

    rerender(
      <WriteAskBar
        asks={[makeAsk({ phase: 'failed', error: 'HTTP 429 rate limited' })]}
        shown={true}
      />
    )
    expect(screen.getByRole('alert').textContent).toBe('HTTP 429 rate limited')
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(dismissMock).toHaveBeenCalledWith('ask-1')
  })

  it('handles Escape and Close button for pending and failed cards while ignoring Escape when running', () => {
    const { rerender } = render(<WriteAskBar asks={[makeAsk({ phase: 'pending' })]} shown={true} />)
    const dialog = screen.getByRole('dialog')
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(answerMock).toHaveBeenCalledWith('ask-1', false)

    fireEvent.click(screen.getByLabelText('Close'))
    expect(answerMock).toHaveBeenCalledTimes(2)

    rerender(<WriteAskBar asks={[makeAsk({ phase: 'running' })]} shown={true} />)
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(answerMock).toHaveBeenCalledTimes(2)
    expect(dismissMock).not.toHaveBeenCalled()

    rerender(<WriteAskBar asks={[makeAsk({ phase: 'failed', error: 'Boom' })]} shown={true} />)
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(dismissMock).toHaveBeenCalledWith('ask-1')
  })
})
