// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import type { SecretAskView } from '../../../../src/shared/types'

const calls: string[] = []
let push: (asks: SecretAskView[]) => void = () => {}
let answerList: (asks: SecretAskView[]) => void = () => {}
;(window as unknown as { api: unknown }).api = {
  secret: {
    onAsks: (listener: (asks: SecretAskView[]) => void) => {
      calls.push('onAsks')
      push = listener
      return () => calls.push('off')
    },
    list: () => {
      calls.push('list')
      return new Promise<SecretAskView[]>((resolve) => (answerList = resolve))
    }
  }
}

const { renderHook, cleanup, act } = await import('@testing-library/react')
const { useAsked, useSecretAsks, useWatchSecretAsks } =
  await import('../../../../src/plugins/passwords/renderer/state')
const { usePageAsk, useSudoOverTerminal, useTappedGuests } =
  await import('../../../../src/plugins/passwords/renderer/SecretAsk')

afterEach(() => {
  cleanup()
  calls.length = 0
  useSecretAsks.setState({ asks: [] })
})

const SUDO: SecretAskView = {
  id: 's1',
  tabId: 'pty-1',
  kind: 'sudo',
  command: 'sudo ls',
  prompt: 'Password:'
}
const TAP: SecretAskView = {
  id: 't1',
  tabId: 'pty-1',
  kind: 'tap',
  guestId: 3,
  url: 'https://example.com',
  label: 'Password'
}

const watching = () =>
  renderHook(({ on }) => useWatchSecretAsks(on), { initialProps: { on: false } })
const kept = () => useSecretAsks.getState().asks

describe('Passwords turned off reads nothing', () => {
  it('watches no asks while off, subscribes and lists once on, and forgets its asks once off again', async () => {
    const { rerender } = watching()
    expect(calls).toEqual([])
    rerender({ on: true })
    expect(calls).toEqual(['onAsks', 'list'])
    await act(async () => answerList([SUDO]))
    expect(kept()).toEqual([SUDO])
    rerender({ on: false })
    expect(calls).toEqual(['onAsks', 'list', 'off'])
    expect(kept()).toEqual([])
  })

  it('drops a list reply that comes after a push, or after it was turned off', async () => {
    const { rerender } = watching()
    rerender({ on: true })
    act(() => push([TAP]))
    await act(async () => answerList([SUDO]))
    expect(kept()).toEqual([TAP])
    rerender({ on: false })
    rerender({ on: true })
    rerender({ on: false })
    await act(async () => answerList([SUDO]))
    expect(kept()).toEqual([])
  })

  it('gives no asked tab, sudo box, page bar or held page while off, even with asks in the store', () => {
    useSecretAsks.setState({ asks: [SUDO, TAP] })
    const read = (on: boolean) =>
      renderHook(() => ({
        asked: useAsked(on),
        sudo: useSudoOverTerminal(on)('pty-1'),
        page: usePageAsk('pty-1', on),
        held: useTappedGuests(on)
      })).result.current
    expect(read(false)).toEqual({ asked: [], sudo: undefined, page: undefined, held: [] })
    const on = read(true)
    expect([on.asked.length, !!on.sudo, on.page?.id, on.held]).toEqual([2, true, 't1', [3]])
  })
})
