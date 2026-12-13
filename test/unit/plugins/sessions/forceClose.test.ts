import { describe, expect, it } from 'vitest'
import type { MainIpc } from '@core/ipc'
import { registerChannels } from '../../../../src/plugins/sessions/main/channels'
import { CHANNELS } from '../../../../src/plugins/sessions/shared/ipc'

type ForceClose = (id: string) => Promise<unknown>

function forceCloseWith(over: {
  aliveTab?: string
  killTab?: () => Promise<boolean>
  endOnTheMachine?: () => Promise<boolean>
}): ForceClose {
  const handlers = new Map<string, (...args: never[]) => unknown>()
  const ipc: MainIpc = {
    handle: (channel, handler) => void handlers.set(channel, handler),
    on: () => {},
    onEvent: () => {},
    push: () => true
  }
  registerChannels(ipc, {
    backends: { aliveTabFor: () => over.aliveTab },
    killTab: over.killTab ?? (async () => true),
    endOnTheMachine: over.endOnTheMachine ?? (async () => false)
  } as unknown as Parameters<typeof registerChannels>[1])
  return handlers.get(CHANNELS.forceClose) as ForceClose
}

describe('Force Close answers whether the owner was already told why it failed', () => {
  it('a live tab whose stop fails has had its own error shown, so the sidebar adds no second note', async () => {
    const forceClose = forceCloseWith({ aliveTab: 'tab-1', killTab: async () => false })
    expect(await forceClose('s1')).toEqual({ ok: false, ownerToldWhy: true })
  })

  it('a session with no tab, which Force Close tries to end on its machine, does not claim the owner was told why, so the sidebar may still warn', async () => {
    const forceClose = forceCloseWith({ endOnTheMachine: async () => false })
    expect(await forceClose('s1')).toEqual({ ok: false, ownerToldWhy: false })
  })
})
