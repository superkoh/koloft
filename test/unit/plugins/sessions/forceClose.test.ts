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

describe('sessions:resume firstPrompt and attention:clear channels', () => {
  function setupChannels(resumeResult: unknown) {
    const handlers = new Map<string, (...args: never[]) => unknown>()
    const listeners = new Map<string, (...args: never[]) => unknown>()
    const afterResume: [string, string][] = []
    const cleared: string[] = []
    const ipc: MainIpc = {
      handle: (channel, handler) => void handlers.set(channel, handler),
      on: (channel, listener) => void listeners.set(channel, listener),
      onEvent: () => {},
      push: () => true
    }
    registerChannels(ipc, {
      backends: { resume: async () => resumeResult },
      afterResumeFirstPrompt: (tabId: string, prompt: string) => afterResume.push([tabId, prompt]),
      clearAttention: (tabId: string) => cleared.push(tabId)
    } as unknown as Parameters<typeof registerChannels>[1])
    return {
      resume: handlers.get(CHANNELS.resume) as (req: unknown) => Promise<unknown>,
      clearAttention: listeners.get(CHANNELS.clearAttention) as (tabId: unknown) => void,
      afterResume,
      cleared
    }
  }

  it('triggers afterResumeFirstPrompt only when resume succeeds with a non-empty firstPrompt', async () => {
    const ok = setupChannels({ ok: true, id: 'tab-9', cwd: '/w' })
    await ok.resume({ sessionId: 's1', cwd: '/w', firstPrompt: 'Carry on' })
    await ok.resume({ sessionId: 's1', cwd: '/w' })
    await ok.resume({ sessionId: 's1', cwd: '/w', firstPrompt: '' })
    expect(ok.afterResume).toEqual([['tab-9', 'Carry on']])

    const failed = setupChannels({ ok: false, code: 'cwd-missing' })
    await failed.resume({ sessionId: 's1', cwd: '/w', firstPrompt: 'Carry on' })
    expect(failed.afterResume).toEqual([])
  })

  it('forwards non-empty tab ids on attention:clear', () => {
    const ch = setupChannels({ ok: true, id: 'tab-9', cwd: '/w' })
    ch.clearAttention('tab-1')
    ch.clearAttention('')
    ch.clearAttention(null)
    expect(ch.cleared).toEqual(['tab-1'])
  })
})
