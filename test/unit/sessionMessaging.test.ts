import { describe, it, expect } from 'vitest'
import type { MessageToSend } from '../../src/core/agent/sessionBackends'
import { sessionMessaging } from '../../src/main/sessionMessaging'

const MESSAGE: MessageToSend = {
  text: 'hello',
  senderPermission: 'bypass',
  koloftWroteTheOpening: false,
  handedOverAs: 'Discord'
}

describe('a message Koloft sends a session', () => {
  it('counts as Koloft reaching that tab, whether a session verb or a hand-over sends it, though it never goes through the terminal', async () => {
    const reached: string[] = []
    const messaging = sessionMessaging({
      hosts: { machine: () => ({ noteSent: async () => undefined }) },
      hookRegDir: undefined,
      butler: null,
      sessionBackends: {
        permissionClass: () => 'bypass',
        send: async () => 'taken',
        mightNotTakeAMessageNow: async () => false
      },
      noteSent: () => undefined,
      opensAsOnlyKoloftSends: () => false,
      buildHandOver: (d) => d,
      ptyMgr: {
        get: () => undefined,
        type: async () => true,
        whenReady: async () => true,
        koloftReached: (tab) => void reached.push(tab)
      },
      machineOfTab: () => undefined,
      tabIdsOf: (tab) => [tab]
    })
    const backend = 'codex'
    await messaging.forSessionVerbs.send(backend, 'verb-tab', MESSAGE)
    const handOver = messaging.handOver(
      { backendOf: () => backend, boundKey: () => undefined, type: async () => true },
      { typable: () => true }
    )
    await handOver.send(backend, 'handed-tab', MESSAGE)
    expect(reached).toEqual(['verb-tab', 'handed-tab'])
  })
})
