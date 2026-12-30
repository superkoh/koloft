import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentCaller } from '@core/command'
import {
  CONNECTOR_WRITE_ASK_WAIT_MS,
  WRITE_DECLINED_REFUSAL,
  type ConnectorAccountMeta,
  type ConnectorDefinition,
  type ConnectorRunResult,
  type WriteAsk,
  type WriteAskEnd,
  type WriteAskView
} from '@core/connector'
import { PLUGIN_FORMAT_VERSION, type PluginManifest } from '@core/plugin'
import {
  ConnectorAccountStore,
  ConnectorCommandRouter,
  ConnectorRegistry,
  ConnectorSecretStore,
  WRITE_ASK_CALLER_CHECK_MS,
  WriteAsks,
  type ExternalWriteRequest
} from '../../src/main/connectors'
import { withAsyncLivenessCheck } from '../../src/main/callerLiveness'

function makeCaller(overrides: Partial<AgentCaller> = {}): AgentCaller {
  return {
    tabId: 'tab-1',
    cwd: '/tmp/ws-a',
    session: {
      tabId: 'tab-1',
      backendId: 'claude',
      host: 'local',
      sessionId: 'sess-1',
      title: 'Session Alpha',
      cwd: '/tmp/ws-a',
      treeRoot: '/tmp/ws-a',
      alive: true,
      updatedAt: 1,
      overseer: false
    },
    ...overrides
  }
}

function makeAccount(overrides: Partial<ConnectorAccountMeta> = {}): ConnectorAccountMeta {
  return {
    id: 'acc-1',
    connectorId: 'mail-svc',
    identityKey: 'alice@example.com',
    label: 'alice@example.com',
    status: 'ok',
    offline: false,
    authEpoch: 1,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

const PREVIEW = {
  accountLabel: 'alice@example.com',
  actionSummary: 'Send email',
  target: 'bob@partner.com',
  body: 'Hello Bob'
}

function makeDefinition(overrides: Partial<ConnectorDefinition> = {}): ConnectorDefinition {
  return {
    id: 'mail-svc',
    name: 'Mail Service',
    verb: 'mail-svc',
    help: 'Usage: mail-svc send',
    requiresSecret: false,
    checkHealth: async () => 'ok',
    classify: () => ({
      tier: 'external-write',
      preview: PREVIEW,
      run: async () => ({ ok: true, text: 'Sent' })
    }),
    run: async () => ({ ok: true, text: 'Read' }),
    ...overrides
  }
}

function makeRequest(overrides: Partial<ExternalWriteRequest> = {}): ExternalWriteRequest {
  const account = overrides.account ?? makeAccount()
  const connector = overrides.connector ?? makeDefinition()
  return {
    connector,
    account,
    caller: overrides.caller ?? makeCaller(),
    commandStartedAt: overrides.commandStartedAt ?? Date.now(),
    preview: overrides.preview ?? {
      accountLabel: account.label,
      actionSummary: 'Send email to bob@partner.com',
      target: 'To: bob@partner.com',
      body: 'Q4 report attached',
      attachments: ['q4.pdf']
    }
  }
}

function setupAsks(opts: { waitMs?: () => number; callerCheckMs?: number } = {}) {
  let latestViews: WriteAskView[] = []
  const waits = vi.fn()
  const answered = vi.fn()
  const askedEvents: { id: string; ask: WriteAsk }[] = []
  const runningEvents: { id: string; at: string }[] = []
  const endedEvents: { id: string; end: WriteAskEnd }[] = []

  const asks = new WriteAsks({
    show: (views) => {
      latestViews = views
    },
    owner: { waitsOnTheOwner: waits, ownerAnswered: answered },
    waitMs: opts.waitMs,
    callerCheckMs: opts.callerCheckMs
  })
  asks.listen({
    asked: (id, ask) => askedEvents.push({ id, ask }),
    running: (id, at) => runningEvents.push({ id, at }),
    ended: (id, end) => endedEvents.push({ id, end })
  })

  return {
    asks,
    views: () => latestViews,
    waits,
    answered,
    askedEvents,
    runningEvents,
    endedEvents
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('WriteAsks state machine', () => {
  it('approves, executes the write, clears pending state, and notifies listeners', async () => {
    const { asks, views, waits, answered, askedEvents, endedEvents } = setupAsks()
    let resolveExec!: (r: ConnectorRunResult) => void
    const execute = vi.fn(
      () =>
        new Promise<ConnectorRunResult>((resolve) => {
          resolveExec = resolve
        })
    )

    const pending = asks.confirm(makeRequest(), execute)
    expect(views()).toHaveLength(1)
    expect(views()[0].phase).toBe('pending')
    expect(asks.asking('tab-1')).toBe(true)
    expect(waits).toHaveBeenCalledWith('tab-1')
    expect(askedEvents).toHaveLength(1)
    const id = views()[0].id

    asks.answer(id, true, 'computer')
    expect(views()).toHaveLength(1)
    expect(views()[0].phase).toBe('running')
    expect(asks.asking('tab-1')).toBe(false)
    expect(asks.pendingAsk(id)).toBeUndefined()
    expect(answered).toHaveBeenCalledWith('tab-1')
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1))

    asks.answer(id, true, 'phone')
    expect(execute).toHaveBeenCalledTimes(1)

    resolveExec({ ok: true, text: 'Message sent' })
    const outcome = await pending
    expect(outcome).toEqual({ decision: 'approved', result: { ok: true, text: 'Message sent' } })
    expect(views()).toEqual([])
    expect(endedEvents).toEqual([{ id, end: { how: 'done', at: 'computer' } }])
  })

  it('an ask with nothing for Koloft to run ends as left to the session once allowed', async () => {
    const { asks, views, endedEvents } = setupAsks()
    const pending = asks.confirm(makeRequest())
    const id = views()[0].id
    asks.answer(id, true, 'phone')
    expect((await pending).decision).toBe('approved')
    expect(views()).toEqual([])
    expect(endedEvents).toEqual([{ id, end: { how: 'left-to-the-session', at: 'phone' } }])
  })

  it('declines without executing and returns declined decision', async () => {
    const { asks, views, answered, endedEvents } = setupAsks()
    const execute = vi.fn(async () => ({ ok: true, text: 'should not run' }))

    const pending = asks.confirm(makeRequest(), execute)
    const id = views()[0].id

    asks.answer(id, false, 'phone')
    const outcome = await pending

    expect(outcome).toEqual({ decision: 'declined' })
    expect(execute).not.toHaveBeenCalled()
    expect(views()).toEqual([])
    expect(asks.asking('tab-1')).toBe(false)
    expect(answered).toHaveBeenCalledWith('tab-1')
    expect(endedEvents).toEqual([{ id, end: { how: 'declined', at: 'phone' } }])
  })

  it('times out after CONNECTOR_WRITE_ASK_WAIT_MS (10 minutes) without executing', async () => {
    vi.useFakeTimers()
    const { asks, views, answered, endedEvents } = setupAsks()
    const execute = vi.fn(async () => ({ ok: true, text: 'should not run' }))

    const pending = asks.confirm(makeRequest(), execute)
    const id = views()[0].id

    await vi.advanceTimersByTimeAsync(CONNECTOR_WRITE_ASK_WAIT_MS - 1)
    expect(asks.pendingAsk(id)).toBeDefined()

    await vi.advanceTimersByTimeAsync(1)
    const outcome = await pending

    expect(outcome).toEqual({ decision: 'timed-out' })
    expect(execute).not.toHaveBeenCalled()
    expect(views()).toEqual([])
    expect(answered).toHaveBeenCalledWith('tab-1')
    expect(endedEvents).toEqual([{ id, end: { how: 'timeout' } }])
  })

  it('cancels automatically on the 2-second stillWaiting poll when the caller disconnects', async () => {
    vi.useFakeTimers()
    let alive = true
    const { asks, views, answered, endedEvents } = setupAsks()
    const execute = vi.fn(async () => ({ ok: true, text: 'should not run' }))

    const pending = asks.confirm(
      makeRequest({ caller: makeCaller({ stillWaiting: () => alive }) }),
      execute
    )
    const id = views()[0].id

    await vi.advanceTimersByTimeAsync(WRITE_ASK_CALLER_CHECK_MS)
    expect(asks.pendingAsk(id)).toBeDefined()

    alive = false
    await vi.advanceTimersByTimeAsync(WRITE_ASK_CALLER_CHECK_MS)
    const outcome = await pending

    expect(outcome).toEqual({ decision: 'stopped-waiting' })
    expect(execute).not.toHaveBeenCalled()
    expect(views()).toEqual([])
    expect(answered).toHaveBeenCalledWith('tab-1')
    expect(endedEvents).toEqual([{ id, end: { how: 'stopped-waiting' } }])
  })

  it('re-verifies stillWaiting before executing when Allow is clicked after caller dropped', async () => {
    vi.useFakeTimers()
    let alive = true
    const { asks, views, endedEvents } = setupAsks()
    const execute = vi.fn(async () => ({ ok: true, text: 'should not run' }))

    const pending = asks.confirm(
      makeRequest({ caller: makeCaller({ stillWaiting: () => alive }) }),
      execute
    )
    const id = views()[0].id

    alive = false
    asks.answer(id, true, 'computer')
    const outcome = await pending

    expect(outcome).toEqual({ decision: 'stopped-waiting' })
    expect(execute).not.toHaveBeenCalled()
    expect(views()).toEqual([])
    expect(endedEvents).toEqual([{ id, end: { how: 'stopped-waiting' } }])
  })

  it('awaits async verifyStillWaiting before executing and aborts if remote caller died within poll interval', async () => {
    const { asks, views, runningEvents, endedEvents } = setupAsks()
    const execute = vi.fn(async () => ({ ok: true, text: 'should not run' }))

    const pending = asks.confirm(
      makeRequest({
        caller: makeCaller({
          stillWaiting: withAsyncLivenessCheck(
            () => true,
            async () => false
          )
        })
      }),
      execute
    )
    const id = views()[0].id

    asks.answer(id, true, 'phone')
    const outcome = await pending

    expect(outcome).toEqual({ decision: 'stopped-waiting' })
    expect(execute).not.toHaveBeenCalled()
    expect(views()).toEqual([])
    expect(runningEvents).toEqual([{ id, at: 'phone' }])
    expect(endedEvents).toEqual([{ id, end: { how: 'stopped-waiting' } }])
  })

  it('aborts immediately without prompting if caller already stopped waiting', async () => {
    const { asks, views, waits, askedEvents } = setupAsks()
    const execute = vi.fn(async () => ({ ok: true, text: 'should not run' }))

    const outcome = await asks.confirm(
      makeRequest({ caller: makeCaller({ stillWaiting: () => false }) }),
      execute
    )

    expect(outcome).toEqual({ decision: 'stopped-waiting' })
    expect(execute).not.toHaveBeenCalled()
    expect(views()).toEqual([])
    expect(waits).not.toHaveBeenCalled()
    expect(askedEvents).toEqual([])
  })

  it('keeps concurrent asks in the same tab and across tabs independent without overwriting', async () => {
    const { asks, views, answered } = setupAsks()
    const exec1 = vi.fn(async () => ({ ok: true, text: 'first sent' }))
    const exec2 = vi.fn(async () => ({ ok: true, text: 'second sent' }))
    const exec3 = vi.fn(async () => ({ ok: true, text: 'third sent' }))

    const p1 = asks.confirm(
      makeRequest({
        preview: {
          accountLabel: 'alice@example.com',
          actionSummary: 'First',
          target: 'a',
          body: '1'
        }
      }),
      exec1
    )
    const p2 = asks.confirm(
      makeRequest({
        preview: {
          accountLabel: 'alice@example.com',
          actionSummary: 'Second',
          target: 'b',
          body: '2'
        }
      }),
      exec2
    )
    const p3 = asks.confirm(
      makeRequest({
        caller: makeCaller({ tabId: 'tab-2' }),
        preview: {
          accountLabel: 'alice@example.com',
          actionSummary: 'Third',
          target: 'c',
          body: '3'
        }
      }),
      exec3
    )

    expect(views()).toHaveLength(3)
    const [v1, v2, v3] = views()
    expect(new Set([v1.id, v2.id, v3.id]).size).toBe(3)

    asks.answer(v1.id, true, 'computer')
    expect(await p1).toEqual({ decision: 'approved', result: { ok: true, text: 'first sent' } })
    expect(asks.asking('tab-1')).toBe(true)
    expect(asks.summaryOf('tab-1')).toBe('Mail Service: Second')
    expect(answered).not.toHaveBeenCalledWith('tab-1')
    expect(views().map((v) => v.id)).toEqual([v2.id, v3.id])

    asks.answer(v2.id, false, 'computer')
    expect(await p2).toEqual({ decision: 'declined' })
    expect(asks.asking('tab-1')).toBe(false)
    expect(answered).toHaveBeenCalledWith('tab-1')
    expect(asks.asking('tab-2')).toBe(true)

    asks.answer(v3.id, true, 'phone')
    expect(await p3).toEqual({ decision: 'approved', result: { ok: true, text: 'third sent' } })
    expect(asks.asking('tab-2')).toBe(false)
    expect(answered).toHaveBeenCalledWith('tab-2')
  })

  it('surfaces execution failures on the ask bar until dismissed and forwards the error', async () => {
    const { asks, views, endedEvents } = setupAsks()
    const execute = vi.fn(async () => ({ ok: false, text: '429 Too Many Requests' }))

    const pending = asks.confirm(makeRequest(), execute)
    const id = views()[0].id

    asks.answer(id, true, 'computer')
    const outcome = await pending

    expect(outcome).toEqual({
      decision: 'approved',
      result: { ok: false, text: '429 Too Many Requests' }
    })
    expect(views()).toHaveLength(1)
    expect(views()[0]).toMatchObject({
      id,
      phase: 'failed',
      error: '429 Too Many Requests'
    })
    expect(asks.asking('tab-1')).toBe(false)
    expect(endedEvents).toEqual([
      { id, end: { how: 'failed', at: 'computer', error: '429 Too Many Requests' } }
    ])

    asks.dismiss(id)
    expect(views()).toEqual([])
  })

  it('catches thrown execution errors and reports them to both the UI and listeners', async () => {
    const { asks, views, endedEvents } = setupAsks()
    const execute = vi.fn(async () => {
      throw new Error('network offline')
    })

    const pending = asks.confirm(makeRequest(), execute)
    const id = views()[0].id

    asks.answer(id, true, 'phone')
    const outcome = await pending

    expect(outcome).toEqual({
      decision: 'approved',
      result: { ok: false, text: 'network offline' }
    })
    expect(views()[0]).toMatchObject({ phase: 'failed', error: 'network offline' })
    expect(endedEvents).toEqual([
      { id, end: { how: 'failed', at: 'phone', error: 'network offline' } }
    ])
  })

  it('rehomes asks on tab move and cancels pending or clears failed asks on tab close', async () => {
    const { asks, views, endedEvents } = setupAsks()
    const p1 = asks.confirm(makeRequest(), async () => ({ ok: true, text: 'ok' }))
    const p2 = asks.confirm(makeRequest(), async () => ({ ok: false, text: 'boom' }))
    const [first, second] = views()

    asks.answer(second.id, true, 'computer')
    await p2
    expect(views().find((v) => v.id === second.id)?.phase).toBe('failed')

    asks.rehome('tab-1', 'tab-9')
    expect(views().every((v) => v.tabId === 'tab-9')).toBe(true)

    asks.forget('tab-9')
    expect(await p1).toEqual({ decision: 'stopped-waiting' })
    expect(views()).toEqual([])
    expect(endedEvents).toContainEqual({ id: first.id, end: { how: 'tab-closed' } })
  })

  describe('behind a connector command', () => {
    let dir: string
    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-write-asks-'))
    })
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

    function mailRouter(classify: ConnectorDefinition['classify'], asks: WriteAsks) {
      const manifest: PluginManifest = {
        formatVersion: PLUGIN_FORMAT_VERSION,
        id: 'mail-svc',
        name: 'Mail Service',
        does: 'Test mail connector',
        mandatory: false,
        kind: 'connector',
        needs: [],
        commands: [{ verb: 'mail-svc', waitsForOwner: true }]
      }
      const registry = new ConnectorRegistry([manifest])
      registry.register(makeDefinition({ classify }))
      const accounts = new ConnectorAccountStore({
        file: () => path.join(dir, 'connectors.json')
      })
      const added = accounts.addAccount({
        connectorId: 'mail-svc',
        identityKey: 'alice@example.com',
        label: 'alice@example.com',
        status: 'ok'
      })
      accounts.setAccountsIn('/tmp/ws-a', 'mail-svc', [added.id])
      return new ConnectorCommandRouter({
        registry,
        accounts,
        secrets: new ConnectorSecretStore({
          read: async () => null,
          write: async () => true,
          remove: async () => true
        }),
        isButler: () => false,
        sessionFiles: () => ({
          read: async () => ({ whereItReallyIs: '', bytes: Buffer.alloc(0) }),
          saveNew: async () => ''
        }),
        isPluginOn: () => true,
        confirmExternalWrite: asks.confirm
      })
    }

    it('integrates with ConnectorCommandRouter and enforces confirmation regardless of skipPermissions', async () => {
      const run = vi.fn(async () => ({ ok: true, text: 'Dispatched' }))
      const { asks, views } = setupAsks()
      const router = mailRouter(() => ({ tier: 'external-write', preview: PREVIEW, run }), asks)

      const caller = makeCaller()
      const declinedPromise = router.dispatch('mail-svc', ['send'], caller)
      await vi.waitFor(() => expect(views()).toHaveLength(1))
      asks.answer(views()[0].id, false, 'computer')
      const declinedReply = await declinedPromise

      expect(declinedReply.exit).toBe(1)
      expect(declinedReply.text).toBe(WRITE_DECLINED_REFUSAL)
      expect(run).not.toHaveBeenCalled()

      const approvedPromise = router.dispatch('mail-svc', ['send'], caller)
      await vi.waitFor(() => expect(views()).toHaveLength(1))
      asks.answer(views()[0].id, true, 'computer')
      const approvedReply = await approvedPromise

      expect(approvedReply.exit).toBe(0)
      expect(approvedReply.text).toBe('Dispatched')
      expect(run).toHaveBeenCalledTimes(1)
    })

    it('a slow preparation leaves the box less time: it goes 10 minutes after the command started, not after the box appeared', async () => {
      vi.useFakeTimers()
      const preparesMs = 4 * 60_000
      const run = vi.fn(async () => ({ ok: true, text: 'should not run' }))
      const { asks, views } = setupAsks()
      const router = mailRouter(async () => {
        await new Promise((prepared) => setTimeout(prepared, preparesMs))
        return { tier: 'external-write', preview: PREVIEW, run }
      }, asks)

      const reply = router.dispatch('mail-svc', ['send'], makeCaller())
      await vi.advanceTimersByTimeAsync(preparesMs)
      expect(views()).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(CONNECTOR_WRITE_ASK_WAIT_MS - preparesMs - 1)
      expect(views()).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(views()).toEqual([])
      expect(await reply).toEqual({ exit: 1, text: WRITE_DECLINED_REFUSAL })
      expect(run).not.toHaveBeenCalled()
    })
  })
})
