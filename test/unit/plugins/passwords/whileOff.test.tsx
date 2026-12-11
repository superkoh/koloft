// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import type { SecretAskView } from '../../../../src/shared/types'

const calls: string[] = []
;(window as unknown as { api: unknown }).api = {
  secret: {
    onAsks: () => {
      calls.push('onAsks')
      return () => calls.push('off')
    },
    list: async () => {
      calls.push('list')
      return []
    }
  }
}

const { renderHook, cleanup } = await import('@testing-library/react')
const { useAsked, useSecretAsks, useWatchSecretAsks } =
  await import('../../../../src/plugins/passwords/renderer/state')
const { usePageAsk, useSudoOverTerminal, useTappedGuests } =
  await import('../../../../src/plugins/passwords/renderer/SecretAsk')

afterEach(cleanup)

const ASKS: SecretAskView[] = [
  { id: 's1', tabId: 'pty-1', kind: 'sudo', command: 'sudo ls', prompt: 'Password:' },
  {
    id: 't1',
    tabId: 'pty-1',
    kind: 'tap',
    guestId: 3,
    url: 'https://example.com',
    label: 'Password'
  }
]

describe('Passwords turned off reads nothing', () => {
  it('watches no asks while off, and subscribes and lists once turned on', () => {
    calls.length = 0
    const { rerender } = renderHook(({ on }) => useWatchSecretAsks(on), {
      initialProps: { on: false }
    })
    expect(calls).toEqual([])
    rerender({ on: true })
    expect(calls).toEqual(['onAsks', 'list'])
    rerender({ on: false })
    expect(calls).toEqual(['onAsks', 'list', 'off'])
  })

  it('gives no asked tab, sudo box, page bar or held page while off, even with asks still kept', () => {
    useSecretAsks.setState({ asks: ASKS })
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
