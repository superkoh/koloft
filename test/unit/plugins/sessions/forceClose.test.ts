import { describe, expect, it } from 'vitest'
import type { MainIpc } from '@core/ipc'
import { registerChannels } from '../../../../src/plugins/sessions/main/channels'
import { CHANNELS, type ForceCloseResult } from '../../../../src/plugins/sessions/shared/ipc'

type ForceClose = (id: string) => Promise<unknown>

function forceCloseWith(over: {
  aliveTab?: string
  killTab?: () => Promise<boolean>
  endOnTheMachine?: () => Promise<ForceCloseResult>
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
    endOnTheMachine: over.endOnTheMachine ?? (async () => ({ ok: false, ownerToldWhy: false }))
  } as unknown as Parameters<typeof registerChannels>[1])
  return handlers.get(CHANNELS.forceClose) as ForceClose
}

describe('Force Close answers whether the owner was already told why it failed', () => {
  it('a live tab whose stop fails has had its own error shown, so the sidebar adds no second note', async () => {
    const forceClose = forceCloseWith({ aliveTab: 'tab-1', killTab: async () => false })
    expect(await forceClose('s1')).toEqual({ ok: false, ownerToldWhy: true })
  })

  it('a session with no tab whose agent could not stop it on its machine, and already showed the owner why, answers that the owner was told, so the sidebar adds no vague note over that error', async () => {
    const forceClose = forceCloseWith({
      endOnTheMachine: async () => ({ ok: false, ownerToldWhy: true })
    })
    expect(await forceClose('s1')).toEqual({ ok: false, ownerToldWhy: true })
  })

  it('a session with no tab that is still there after Force Close, with nothing shown to the owner, does not claim the owner was told why, so the sidebar may still warn', async () => {
    const forceClose = forceCloseWith({
      endOnTheMachine: async () => ({ ok: false, ownerToldWhy: false })
    })
    expect(await forceClose('s1')).toEqual({ ok: false, ownerToldWhy: false })
  })

  it('a session with no tab that Force Close ended on its machine answers that it closed', async () => {
    const forceClose = forceCloseWith({
      endOnTheMachine: async () => ({ ok: true, ownerToldWhy: false })
    })
    expect(await forceClose('s1')).toEqual({ ok: true, ownerToldWhy: false })
  })
})

describe('a click that opens a session', () => {
  it('waits until a close of that session still under way is over before it asks how to open it', async () => {
    const handlers = new Map<string, (...args: never[]) => unknown>()
    const ipc: MainIpc = {
      handle: (channel, handler) => void handlers.set(channel, handler),
      on: () => {},
      onEvent: () => {},
      push: () => true
    }
    let folderThere = true
    let closeEnds!: () => void
    const close = new Promise<void>((resolve) => (closeEnds = resolve)).then(() => {
      folderThere = false
    })
    registerChannels(ipc, {
      backends: { resumePlan: async () => ({ action: folderThere ? 'direct' : 'rebuild' }) },
      listedAndNotClosing: (id: string) => (id === 's1' ? close : Promise.resolve())
    } as unknown as Parameters<typeof registerChannels>[1])
    const plan = handlers.get(CHANNELS.resumePlan) as (id: string) => Promise<unknown>

    const planned = plan('s1')
    expect(await plan('s2')).toEqual({ action: 'direct' })
    closeEnds()
    expect(await planned).toEqual({ action: 'rebuild' })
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
