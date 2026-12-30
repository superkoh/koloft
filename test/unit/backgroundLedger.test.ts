import { describe, it, expect } from 'vitest'
import { BackgroundLedger } from '../../src/main/backgroundLedger'

const monitorEvent = (id: string): string =>
  `<task-notification>\n<task-id>${id}</task-id>\n<summary>Monitor event: "service errors"</summary>\n<event>15:05 ERROR</event>\n</task-notification>`
const finished = (id: string): string =>
  `<task-notification>\n<task-id>${id}</task-id>\n<tool-use-id>toolu_${id}</tool-use-id>\n<status>completed</status>\n</task-notification>`

// CC§8
describe('BackgroundLedger — a Monitor known only by its event notices', () => {
  it('is a monitor from its first event, labelled by its description', () => {
    const ledger = new BackgroundLedger()
    expect(ledger.noteNotification(monitorEvent('mon_a'))).toEqual(new Set())
    expect(ledger.isMonitor('mon_a')).toBe(true)
    expect(ledger.labelOf('mon_a')).toBe('service errors')
  })

  it('stays a monitor when another task finishes in the same message, and only that task is gone', () => {
    const ledger = new BackgroundLedger()
    const gone = ledger.noteNotification(monitorEvent('mon_a') + '\n' + finished('shell_b'))
    expect(gone).toEqual(new Set(['shell_b']))
    expect(ledger.isMonitor('mon_a')).toBe(true)
    expect(ledger.isMonitor('shell_b')).toBe(false)
  })
})

// CC§8
describe('BackgroundLedger — the names of helpers that ended, kept for when a message wakes them', () => {
  it('stop piling up: the longest ended lose theirs, one that just ended or is still at work never does, and an ended command leaves none', () => {
    const ledger = new BackgroundLedger()
    const start = (id: string, ack: Record<string, unknown>): void => {
      ledger.noteToolLabel(`toolu_${id}`, `words of ${id}`)
      ledger.noteSpawnAck(ack, [`toolu_${id}`])
    }
    const startHelper = (id: string): void =>
      start(id, { isAsync: true, status: 'async_launched', agentId: id })
    const end = (id: string): void => ledger.noteEnded(ledger.noteNotification(finished(id)))
    const namesKept = (kind: string, upTo: number): number =>
      Array.from({ length: upTo }, (_, i) => ledger.labelOf(`${kind}_${i}`)).filter(Boolean).length
    const startAndEndMany = (from: number, to: number): void => {
      for (let i = from; i < to; i++) {
        startHelper(`helper_${i}`)
        end(`helper_${i}`)
        start(`shell_${i}`, { backgroundTaskId: `shell_${i}` })
        end(`shell_${i}`)
        end('woken_often')
      }
    }
    startHelper('at_work')
    startHelper('woken_often')

    startAndEndMany(0, 500)
    const keptAfter500 = namesKept('helper', 500)
    startAndEndMany(500, 1000)

    expect(namesKept('helper', 1000)).toBe(keptAfter500)
    expect(ledger.labelOf('helper_0')).toBeUndefined()
    expect(ledger.labelOf('helper_999')).toBe('words of helper_999')
    expect(ledger.labelOf('woken_often')).toBe('words of woken_often')
    expect(ledger.labelOf('at_work')).toBe('words of at_work')
    expect(namesKept('shell', 1000)).toBe(0)
  })
})
