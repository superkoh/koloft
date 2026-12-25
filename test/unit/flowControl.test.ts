import { describe, it, expect, vi, afterEach } from 'vitest'
import { Terminal } from '@xterm/headless'
import {
  FlowGate,
  TerminalOutput,
  nextSlice,
  FLOW_SEND_HIGH,
  FLOW_SEND_LOW,
  FLOW_QUEUE_PAUSE,
  FLOW_QUEUE_RESUME,
  FLOW_SLICE_UTF16_UNITS,
  HELD_FOR_AN_UNSEEN_TAB_MAX,
  PTY_OUTPUT_COALESCE_ONE_FRAME_MS,
  PTY_OUTPUT_COALESCE_OFF_SCREEN_MS,
  SHELL_TEXT_KEPT_FOR_A_RELOAD_MAX,
  asksTheTerminal
} from '../../src/main/flowControl'

function makeGate(
  sendHigh = 1000,
  sendLow = 250,
  queuePause = 10_000,
  queueResume = 2_000
): { g: FlowGate; calls: string[] } {
  const calls: string[] = []
  const g = new FlowGate(
    { onPause: () => calls.push('pause'), onResume: () => calls.push('resume') },
    sendHigh,
    sendLow,
    queuePause,
    queueResume
  )
  return { g, calls }
}

describe('FlowGate — before a consumer attaches', () => {
  it('lets nothing through until the view attaches, then opens with an empty window', () => {
    const { g, calls } = makeGate()
    expect(g.maySend()).toBe(false)
    g.attach()
    expect(g.maySend()).toBe(true)
    expect(g.stats('t').inflight).toBe(0)
    expect(calls).toEqual([])
  })
})

describe('FlowGate — send window (forwarding throttle)', () => {
  it('shuts the window when unacked inflight crosses HIGH; pty is NOT paused', () => {
    const { g, calls } = makeGate()
    g.attach()
    g.onForwarded(600)
    expect(g.maySend()).toBe(true)
    g.onForwarded(600)
    expect(g.maySend()).toBe(false)
    expect(calls).toEqual([])
  })

  it('reopens only when acks drop inflight strictly below LOW, exactly once', () => {
    const { g } = makeGate()
    g.attach()
    g.onForwarded(1201)
    expect(g.maySend()).toBe(false)
    expect(g.onAck(900)).toBe(false)
    expect(g.maySend()).toBe(false)
    expect(g.onAck(52)).toBe(true)
    expect(g.maySend()).toBe(true)
    expect(g.onAck(100)).toBe(false)
  })

  it('a full shut→open→shut cycle keeps accounting consistent', () => {
    const { g } = makeGate()
    g.attach()
    g.onForwarded(1100)
    expect(g.onAck(1100)).toBe(true)
    g.onForwarded(1100)
    expect(g.maySend()).toBe(false)
  })

  it('an over-ack clamps at zero and the next flood still shuts the window', () => {
    const { g } = makeGate()
    g.attach()
    g.onForwarded(100)
    g.onAck(500)
    expect(g.stats('t').inflight).toBe(0)
    g.onForwarded(1001)
    expect(g.maySend()).toBe(false)
  })
})

describe('FlowGate — pty backstop (memory guard, not throttle)', () => {
  it('pauses the pty only past the queue watermark, resumes below the low one', () => {
    const { g, calls } = makeGate()
    g.attach()
    g.onBacklog(9_000)
    expect(calls).toEqual([])
    g.onBacklog(10_001)
    expect(calls).toEqual(['pause'])
    g.onBacklog(11_000)
    expect(calls).toEqual(['pause'])
    g.onBacklog(2_500)
    expect(calls).toEqual(['pause'])
    g.onBacklog(1_999)
    expect(calls).toEqual(['pause', 'resume'])
  })
})

describe('FlowGate — reset (tab exit / renderer loss)', () => {
  it('unpauses the pty and zeroes accounting, so a fresh attach starts with an open window', () => {
    const { g, calls } = makeGate()
    g.attach()
    g.onForwarded(1500)
    g.onBacklog(10_001)
    expect(calls).toEqual(['pause'])
    g.reset()
    expect(calls).toEqual(['pause', 'resume'])
    expect(g.stats('t').inflight).toBe(0)
    g.attach()
    expect(g.maySend()).toBe(true)
  })

  it('stays silent when nothing was paused (no spurious resume on a live fd)', () => {
    const { g, calls } = makeGate()
    g.attach()
    g.onForwarded(100)
    g.reset()
    expect(calls).toEqual([])
  })

  it('DETACHES: after a reset nothing is let through until the view attaches again', () => {
    const { g, calls } = makeGate()
    g.attach()
    g.onForwarded(500)
    g.reset()
    expect(g.stats('t').attached).toBe(false)
    expect(g.maySend()).toBe(false)
    expect(g.stats('t').inflight).toBe(0)
    expect(calls).toEqual([])
  })

  it('re-arms after reset → attach: adoption re-attaches the SAME pty id', () => {
    const { g } = makeGate()
    g.attach()
    g.onForwarded(500)
    g.reset()
    g.attach()
    expect(g.stats('t').attached).toBe(true)
    g.onForwarded(1001)
    expect(g.maySend()).toBe(false)
    expect(g.onAck(1001)).toBe(true)
    expect(g.maySend()).toBe(true)
  })
})

describe('FlowGate — cumulative stats (the e2e ack-loop probe)', () => {
  it('sent/acked totals accumulate across attach and reset', () => {
    const { g } = makeGate()
    g.attach()
    g.onForwarded(100)
    g.reset()
    g.attach()
    g.onForwarded(200)
    g.onAck(150)
    g.reset()
    const s = g.stats('tab-1')
    expect(s.tabId).toBe('tab-1')
    expect(s.sentUnits).toBe(300)
    expect(s.ackedUnits).toBe(150)
  })
})

// PLATFORM§21
const XTERM_INPUT_DISCARD_CAP_BYTES = 50_000_000
const XTERM_GUIDE_MAX_PENDING_BYTES = 512 * 1024

describe('flow watermarks — requirements, not implementation echoes', () => {
  it('send window sits at the xterm-guide magnitude, far under the discard cap, with real hysteresis', () => {
    expect(FLOW_SEND_HIGH).toBeLessThanOrEqual(XTERM_GUIDE_MAX_PENDING_BYTES)
    expect(FLOW_SEND_HIGH).toBeGreaterThanOrEqual(64 * 1024)
    expect(FLOW_SEND_LOW).toBeGreaterThan(0)
    expect(FLOW_SEND_LOW).toBeLessThanOrEqual(FLOW_SEND_HIGH / 2)
  })

  it('pty backstop engages only for a runaway backlog, bounded well under the cap', () => {
    expect(FLOW_QUEUE_PAUSE).toBeGreaterThan(FLOW_SEND_HIGH * 4)
    expect(FLOW_QUEUE_PAUSE).toBeLessThan(XTERM_INPUT_DISCARD_CAP_BYTES / 2)
    expect(FLOW_QUEUE_RESUME).toBeGreaterThan(0)
    expect(FLOW_QUEUE_RESUME).toBeLessThan(FLOW_QUEUE_PAUSE)
  })
})

function makeOutput(opts: { rendererUp?: boolean | (() => boolean) } = {}): {
  out: TerminalOutput
  sent: { id: string; data: string }[]
  calls: string[]
  drainAcking(): void
} {
  vi.useFakeTimers()
  const sent: { id: string; data: string }[] = []
  const calls: string[] = []
  let unacked: { id: string; data: string }[] = []
  const out = new TerminalOutput({
    pause: (id) => calls.push(`pause ${id}`),
    resume: (id) => calls.push(`resume ${id}`),
    send: (id, data) => {
      sent.push({ id, data })
      unacked.push({ id, data })
      return true
    },
    rendererUp: () =>
      typeof opts.rendererUp === 'function' ? opts.rendererUp() : (opts.rendererUp ?? true),
    now: () => Date.now()
  })
  const drainAcking = (): void => {
    for (;;) {
      vi.runAllTimers()
      if (!unacked.length) return
      const acks = unacked
      unacked = []
      for (const { id, data } of acks) out.ack(id, data.length)
    }
  }
  return { out, sent, calls, drainAcking }
}

describe('TerminalOutput — what reaches the view, and when', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('a key echo on an idle tab goes out at once; output right behind it goes as one, one frame after the echo', () => {
    const { out, sent } = makeOutput()
    out.attach('t')
    out.push('t', 'a')
    expect(sent).toEqual([{ id: 't', data: 'a' }])
    vi.advanceTimersByTime(2)
    out.push('t', 'b')
    out.push('t', 'c')
    expect(sent).toHaveLength(1)
    vi.advanceTimersByTime(PTY_OUTPUT_COALESCE_ONE_FRAME_MS - 2)
    expect(sent).toEqual([
      { id: 't', data: 'a' },
      { id: 't', data: 'bc' }
    ])
  })

  it('a backlog of many small reads leaves in full slices, one per tab per turn, in order and whole', () => {
    const { out, sent } = makeOutput()
    const read = 'y'.repeat(4000)
    for (let i = 0; i < 70; i++) {
      out.push('a', read)
      out.push('b', read)
    }
    out.attach('a')
    out.attach('b')
    vi.advanceTimersToNextTimer()
    expect(sent.map((s) => s.id)).toEqual(['a', 'b'])
    vi.advanceTimersToNextTimer()
    expect(sent.map((s) => s.id)).toEqual(['a', 'b', 'a', 'b'])
    vi.runAllTimers()
    expect(sent.map((s) => s.data.length)).toEqual([
      FLOW_SLICE_UTF16_UNITS,
      FLOW_SLICE_UTF16_UNITS,
      FLOW_SLICE_UTF16_UNITS,
      FLOW_SLICE_UTF16_UNITS,
      70 * 4000 - 2 * FLOW_SLICE_UTF16_UNITS,
      70 * 4000 - 2 * FLOW_SLICE_UTF16_UNITS
    ])
    for (const id of ['a', 'b'])
      expect(
        sent
          .filter((s) => s.id === id)
          .map((s) => s.data)
          .join('')
      ).toBe(read.repeat(70))
  })

  it("one tab draining a backlog does not hurry another tab's one-frame wait", () => {
    const { out, sent } = makeOutput()
    out.attach('a')
    out.attach('b')
    out.push('a', 'x'.repeat(FLOW_SLICE_UTF16_UNITS * 4))
    out.push('b', 'echo')
    vi.advanceTimersByTime(1)
    out.push('b', 'more')
    vi.advanceTimersByTime(2)
    expect(sent.filter((s) => s.id === 'b').map((s) => s.data)).toEqual(['echo'])
    vi.advanceTimersByTime(PTY_OUTPUT_COALESCE_ONE_FRAME_MS)
    expect(sent.filter((s) => s.id === 'b').map((s) => s.data)).toEqual(['echo', 'more'])
  })

  it('a slice never ends between the two halves of an emoji', () => {
    const data = 'x'.repeat(FLOW_SLICE_UTF16_UNITS - 1) + '😀' + 'tail'
    const slice = nextSlice(data)
    expect(slice).toBe('x'.repeat(FLOW_SLICE_UTF16_UNITS - 1))
    expect(slice + nextSlice(data.slice(slice.length))).toBe(data)
  })

  it('output from before the view attaches is held, then arrives in order once it attaches', () => {
    const { out, sent } = makeOutput()
    out.push('t', 'prompt$ ')
    vi.advanceTimersByTime(100)
    out.push('t', 'more')
    vi.runAllTimers()
    expect(sent).toEqual([])
    out.attach('t')
    vi.runAllTimers()
    expect(sent).toEqual([{ id: 't', data: 'prompt$ more' }])
  })

  it('a view that stops acking holds the rest back past the send window, and its acks let the rest out', () => {
    const { out, sent, drainAcking } = makeOutput()
    out.attach('t')
    const flood = 'x'.repeat(FLOW_SEND_HIGH * 2)
    out.push('t', flood)
    vi.runAllTimers()
    const before = sent.map((s) => s.data).join('').length
    expect(before).toBeGreaterThan(FLOW_SEND_HIGH)
    expect(before).toBeLessThan(flood.length)
    drainAcking()
    expect(sent.map((s) => s.data).join('')).toBe(flood)
  })

  it('an ack that is not a positive count is ignored', () => {
    const { out, sent } = makeOutput()
    out.attach('t')
    out.push('t', 'x'.repeat(FLOW_SEND_HIGH * 2))
    vi.runAllTimers()
    const held = sent.length
    for (const bad of [0, -FLOW_SEND_HIGH, NaN, Infinity, String(FLOW_SEND_HIGH)]) out.ack('t', bad)
    vi.runAllTimers()
    expect(sent).toHaveLength(held)
  })

  it('an attached tab whose backlog passes the pause watermark pauses its pty, and resumes once it drains', () => {
    const { out, calls, drainAcking } = makeOutput()
    out.attach('t')
    out.push('t', 'x'.repeat(FLOW_QUEUE_PAUSE + 2 * FLOW_SLICE_UTF16_UNITS))
    expect(calls).toEqual(['pause t'])
    drainAcking()
    expect(calls).toEqual(['pause t', 'resume t'])
  })

  it('a tab no view shows yet never pauses its pty: past its cap the oldest output goes and the newest stays', () => {
    const { out, sent, calls } = makeOutput()
    const half = HELD_FOR_AN_UNSEEN_TAB_MAX / 2
    out.push('t', 'a'.repeat(half))
    out.push('t', 'b'.repeat(half))
    out.push('t', 'newest')
    vi.runAllTimers()
    expect(calls).toEqual([])
    out.attach('t')
    vi.runAllTimers()
    expect(sent.map((s) => s.data).join('')).toBe('b'.repeat(half) + 'newest')
  })

  it('with no window to show it, output is dropped and never pauses the pty', () => {
    const { out, sent, calls } = makeOutput({ rendererUp: false })
    out.push('t', 'x'.repeat(FLOW_QUEUE_PAUSE + 1))
    out.attach('t')
    vi.runAllTimers()
    expect(calls).toEqual([])
    expect(sent).toEqual([])
  })

  it('a tab that ends hands the view its held tail in slices, gate or no gate', () => {
    const { out, sent } = makeOutput()
    const tail = 'z'.repeat(FLOW_SLICE_UTF16_UNITS * 2 + 1)
    out.push('t', tail)
    out.end('t', true)
    expect(sent.map((s) => s.data.length)).toEqual([
      FLOW_SLICE_UTF16_UNITS,
      FLOW_SLICE_UTF16_UNITS,
      1
    ])
    expect(sent.map((s) => s.data).join('')).toBe(tail)
  })

  it('a tab that ends unpauses its pty, and a new pty on the same tab id waits for its view to attach again', () => {
    const { out, sent, calls } = makeOutput()
    out.attach('t')
    out.push('t', 'x'.repeat(FLOW_QUEUE_PAUSE + 2 * FLOW_SLICE_UTF16_UNITS))
    out.end('t', false)
    expect(calls).toEqual(['pause t', 'resume t'])
    const before = sent.length
    out.push('t', 'restarted$ ')
    vi.runAllTimers()
    expect(sent).toHaveLength(before)
    out.attach('t')
    vi.runAllTimers()
    expect(sent.at(-1)).toEqual({ id: 't', data: 'restarted$ ' })
  })

  it('when the window goes, every paused pty resumes and held output is dropped; the new window starts each tab detached, with no flow stats left from the old one', () => {
    const { out, sent, calls } = makeOutput()
    out.attach('a')
    out.push('a', 'x'.repeat(FLOW_QUEUE_PAUSE + 2 * FLOW_SLICE_UTF16_UNITS))
    out.push('b', 'unseen')
    out.clear()
    expect(calls).toEqual(['pause a', 'resume a'])
    expect(out.stats()).toEqual([])
    const before = sent.length
    vi.runAllTimers()
    out.push('a', 'after reload')
    vi.runAllTimers()
    expect(sent).toHaveLength(before)
    out.attach('a')
    out.attach('b')
    vi.runAllTimers()
    expect(sent.slice(before)).toEqual([{ id: 'a', data: 'after reload' }])
  })

  it('flow stats report each tab the view attached, with what was sent and acked', () => {
    const { out, drainAcking } = makeOutput()
    out.attach('t')
    out.push('t', 'hello')
    drainAcking()
    expect(out.stats()).toMatchObject([{ tabId: 't', sentUnits: 5, ackedUnits: 5, attached: true }])
  })
})

describe('TerminalOutput — a tab off screen gets its output in fewer, larger batches', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  const offScreenTab = (): ReturnType<typeof makeOutput> => {
    const o = makeOutput()
    o.out.attach('t')
    o.out.onScreen('t', false)
    return o
  }

  it('output streaming into a tab off screen goes out once per off-screen batch, whole and in order', () => {
    const { out, sent } = offScreenTab()
    out.push('t', 'a')
    for (let ms = 10; ms < PTY_OUTPUT_COALESCE_OFF_SCREEN_MS; ms += 10) {
      vi.advanceTimersByTime(10)
      out.push('t', 'b')
    }
    expect(sent.map((s) => s.data)).toEqual(['a'])
    vi.advanceTimersByTime(10)
    expect(sent.map((s) => s.data)).toEqual(['a', 'b'.repeat(19)])
  })

  it('a tab coming back on screen gets what was held at once', () => {
    const { out, sent } = offScreenTab()
    out.push('t', 'a')
    vi.advanceTimersByTime(1)
    out.push('t', 'held')
    out.onScreen('t', true)
    expect(sent.map((s) => s.data)).toEqual(['a', 'held'])
    vi.advanceTimersByTime(1)
    out.push('t', 'x')
    vi.advanceTimersByTime(PTY_OUTPUT_COALESCE_ONE_FRAME_MS)
    expect(sent.map((s) => s.data)).toEqual(['a', 'held', 'x'])
  })

  it('a flush hands over everything held before a screen read', () => {
    const { out, sent } = offScreenTab()
    out.push('t', 'a')
    vi.advanceTimersByTime(1)
    out.push('t', 'last line')
    out.flush('t')
    expect(sent.map((s) => s.data)).toEqual(['a', 'last line'])
  })

  it('a program asking the terminal a question off screen is not kept waiting for the batch', () => {
    // PLATFORM§35 CODEX§37 AGY§33
    for (const question of [
      '\x1b[6n',
      '\x1b[c',
      '\x1b[>c',
      '\x1b[>q',
      '\x1b[?996n',
      '\x1b[?2026$p',
      '\x1b]11;?\x07',
      '\x1b]10;?\x1b\\',
      '\x1b]4;15;?\x07',
      '\x1b[14;2t'
    ]) {
      const { out, sent } = offScreenTab()
      out.push('t', 'a')
      vi.advanceTimersByTime(1)
      out.push('t', 'b' + question)
      expect(sent.map((s) => s.data)).toEqual(['a', 'b' + question])
      vi.useRealTimers()
    }
  })

  it('a question split across several reads is still not kept waiting', () => {
    const { out, sent } = offScreenTab()
    out.push('t', 'a')
    vi.advanceTimersByTime(1)
    out.push('t', 'b\x1b]')
    out.push('t', '11;')
    out.push('t', '?\x07')
    expect(sent.map((s) => s.data)).toEqual(['a', 'b\x1b]11;?\x07'])
  })

  it('the longest question an agent was seen to ask the terminal, cut before its last character, is not kept waiting', () => {
    const { out, sent } = offScreenTab()
    out.push('t', 'a')
    vi.advanceTimersByTime(1)
    out.push('t', 'b\x1b]4;15;?')
    out.push('t', '\x07')
    expect(sent.map((s) => s.data)).toEqual(['a', 'b\x1b]4;15;?\x07'])
  })

  it('a question whose start comes right after a whole question in one read, and whose end comes in the next, is not kept waiting', () => {
    const { out, sent } = offScreenTab()
    out.push('t', 'a')
    vi.advanceTimersByTime(1)
    out.push('t', 'b\x1b[6n\x1b]11;')
    out.push('t', '?\x07')
    expect(sent.map((s) => s.data)).toEqual(['a', 'b\x1b[6n\x1b]11;', '?\x07'])
  })

  it('output after a question that went out waits for the batch again', () => {
    const { out, sent } = offScreenTab()
    out.push('t', 'a')
    vi.advanceTimersByTime(1)
    out.push('t', 'b\x1b[6n')
    vi.advanceTimersByTime(1)
    out.push('t', 'c')
    expect(sent.map((s) => s.data)).toEqual(['a', 'b\x1b[6n'])
  })

  it('an off-screen tab the view stops acking still pauses its pty past the watermark', () => {
    const { out, calls } = makeOutput()
    out.attach('t')
    out.onScreen('t', false)
    for (let i = 0; i < 2 * (FLOW_QUEUE_PAUSE / FLOW_SLICE_UTF16_UNITS); i++)
      out.push('t', 'x'.repeat(FLOW_SLICE_UTF16_UNITS))
    expect(calls).toEqual(['pause t'])
  })

  it('a tab that restarts while off screen keeps getting its output in batches', () => {
    const { out, sent } = offScreenTab()
    out.end('t', true)
    out.attach('t')
    out.push('t', 'a')
    vi.advanceTimersByTime(1)
    out.push('t', 'b')
    vi.advanceTimersByTime(PTY_OUTPUT_COALESCE_ONE_FRAME_MS)
    expect(sent.map((s) => s.data)).toEqual(['a'])
  })

  it('a link, a cursor move or a mode an agent sets is not a question', () => {
    expect(asksTheTerminal('\x1b]8;;https://x.test/?q=1\x07link\x1b]8;;\x07')).toBe(false)
    expect(asksTheTerminal('\x1b[u\x1b[2 q\x1b[22;0t')).toBe(false)
    // CODEX§37 AGY§33
    expect(
      asksTheTerminal('\x1b[?25l\x1b[>7u\x1b[>5u\x1b[=5;1u\x1b[<1u\x1b[?5W\x1b[>4;2m\x1b[23;0t')
    ).toBe(false)
  })

  it('a large backlog off screen does not wait for the batch', () => {
    const { out, sent } = offScreenTab()
    out.push('t', 'a')
    vi.advanceTimersByTime(1)
    out.push('t', 'x'.repeat(FLOW_SLICE_UTF16_UNITS))
    expect(sent.map((s) => s.data.length)).toEqual([1, FLOW_SLICE_UTF16_UNITS])
  })
})

async function screenAfter(data: string): Promise<Record<string, unknown>> {
  vi.useRealTimers()
  const term = new Terminal({ allowProposedApi: true })
  await new Promise<void>((done) => term.write(data, done))
  const screen = { buffer: term.buffer.active.type, ...term.modes }
  term.dispose()
  return screen
}

const FULL_SCREEN_PROGRAM_STARTS =
  '\x1b[?2004h\x1b[?2031h\x1b[?1004h\x1b[?1049h\x1b[?1;1000;1002;1006h\x1b=\x1b[?25l'

describe('TerminalOutput — a view that comes back to a running program starts in the modes the program set', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('after the window reloads, the new view starts in the full screen, paste, focus, mouse, cursor-key and keypad modes the program set before, ahead of what it draws next', async () => {
    const { out, sent } = makeOutput()
    out.attach('t')
    out.push('t', FULL_SCREEN_PROGRAM_STARTS)
    out.push('t', 'first frame')
    vi.runAllTimers()
    const before = await screenAfter(sent.map((s) => s.data).join(''))
    vi.useFakeTimers()
    out.clear()
    const reloadedFrom = sent.length
    out.push('t', 'redrawn frame')
    out.attach('t')
    vi.runAllTimers()
    const afterReload = sent
      .slice(reloadedFrom)
      .map((s) => s.data)
      .join('')
    expect(afterReload.endsWith('redrawn frame')).toBe(true)
    expect(await screenAfter(afterReload)).toEqual(before)
    expect(before).toMatchObject({ buffer: 'alternate', bracketedPasteMode: true })
  })

  it('modes the program set while no window was up, and modes still waiting to go out when the window went, are not lost', async () => {
    let windowUp = true
    const { out, sent } = makeOutput({ rendererUp: () => windowUp })
    out.push('t', '\x1b[?2004h')
    out.clear()
    windowUp = false
    out.push('t', '\x1b[?1049h\x1b[?1004h')
    windowUp = true
    out.attach('t')
    vi.runAllTimers()
    expect(await screenAfter(sent.map((s) => s.data).join(''))).toMatchObject({
      buffer: 'alternate',
      bracketedPasteMode: true,
      sendFocusMode: true
    })
  })

  it('a first view gets what the program printed once, with nothing added in front', () => {
    const { out, sent } = makeOutput()
    out.push('t', '\x1b[?2004h$ ')
    out.attach('t')
    vi.runAllTimers()
    expect(sent).toEqual([{ id: 't', data: '\x1b[?2004h$ ' }])
  })

  it('a program that ended leaves no modes to a new program on the same tab', () => {
    const { out, sent } = makeOutput()
    out.attach('t')
    out.push('t', FULL_SCREEN_PROGRAM_STARTS)
    vi.runAllTimers()
    out.end('t', false)
    out.clear()
    out.push('t', 'restarted$ ')
    out.attach('t')
    vi.runAllTimers()
    expect(sent.at(-1)).toEqual({ id: 't', data: 'restarted$ ' })
  })

  it('what goes to a view first is counted in its send window like any output, so its acks balance', () => {
    const { out, drainAcking } = makeOutput()
    out.attach('t')
    out.push('t', FULL_SCREEN_PROGRAM_STARTS)
    drainAcking()
    out.clear()
    out.attach('t')
    drainAcking()
    const [stats] = out.stats()
    expect(stats.sentUnits).toBeGreaterThan(0)
    expect(stats.ackedUnits).toBe(stats.sentUnits)
  })
})

describe('TerminalOutput — a shell kept for a reload shows its earlier text on the new window', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  function keptShellAcrossAReload(): ReturnType<typeof makeOutput> & {
    window: { rendererUp: boolean }
  } {
    const window = { rendererUp: true }
    const made = makeOutput(window)
    made.out.keepForAReload('sh')
    made.out.attach('sh')
    return { ...made, window }
  }

  it('the first view after the window goes gets everything the shell said, what it said while no window was up too, once, the modes in it not sent again in front, and without the questions it asked the old terminal', () => {
    const { out, sent, drainAcking, window } = keptShellAcrossAReload()
    out.push('sh', '\x1b[?2004hline 1\r\n\x1b[c\x1bP$q"p\x1b\\')
    out.push('sh', 'line 2\r\n')
    drainAcking()
    window.rendererUp = false
    out.clear()
    out.push('sh', 'while reloading\r\n')
    out.attach('sh')
    window.rendererUp = true
    out.push('sh', 'before the view\r\n')
    const before = sent.length
    out.attach('sh')
    drainAcking()
    expect(
      sent
        .slice(before)
        .map((s) => s.data)
        .join('')
    ).toBe('\x1b[?2004hline 1\r\nline 2\r\nwhile reloading\r\nbefore the view\r\n')

    const again = sent.length
    out.attach('sh')
    drainAcking()
    expect(
      sent
        .slice(again)
        .map((s) => s.data)
        .join('')
    ).not.toContain('line')
  })

  it('a shell keeps at most its cap of text, dropping the oldest, and what comes back starts at a line start', () => {
    const { out, sent, drainAcking, window } = keptShellAcrossAReload()
    const line = 'x'.repeat(1023) + '\n'
    for (let i = 0; i < (2 * SHELL_TEXT_KEPT_FOR_A_RELOAD_MAX) / line.length; i++)
      out.push('sh', `${i % 2 ? 'tail' : 'head'}${line}`)
    drainAcking()
    window.rendererUp = false
    out.clear()
    window.rendererUp = true
    const before = sent.length
    out.attach('sh')
    drainAcking()
    const back = sent
      .slice(before)
      .map((s) => s.data)
      .join('')
    expect(back.length).toBeLessThanOrEqual(SHELL_TEXT_KEPT_FOR_A_RELOAD_MAX + line.length + 4)
    expect(back.length).toBeGreaterThanOrEqual(SHELL_TEXT_KEPT_FOR_A_RELOAD_MAX - line.length)
    expect(back).toMatch(/^(head|tail)x/)
  })

  it('a full-screen program whose start was cut off comes back in the modes it set, even a switch split between two reads, from the start of one of its sequences', () => {
    const { out, sent, drainAcking, window } = keptShellAcrossAReload()
    out.push('sh', 'prompt$ vim\r\n' + 'z'.repeat(20_000) + '\x1b[?10')
    out.push('sh', '49;1006h')
    const frame = '\x1b[H' + 'y'.repeat(4093)
    for (let i = 0; i < (2 * SHELL_TEXT_KEPT_FOR_A_RELOAD_MAX) / frame.length; i++)
      out.push('sh', frame.slice(2) + frame.slice(0, 2))
    drainAcking()
    window.rendererUp = false
    out.clear()
    window.rendererUp = true
    const before = sent.length
    out.attach('sh')
    drainAcking()
    const back = sent
      .slice(before)
      .map((s) => s.data)
      .join('')
    expect(back.startsWith('\x1b[?1049h\x1b[?1006h\x1b[Hy')).toBe(true)
  })

  it('a shell started while the old window is going is still given its text by the new one', () => {
    const { out, sent, drainAcking, window } = keptShellAcrossAReload()
    window.rendererUp = false
    out.clear()
    out.keepForAReload('late')
    out.push('late', 'late prompt$ ')
    window.rendererUp = true
    const before = sent.length
    out.attach('late')
    drainAcking()
    expect(sent.slice(before)).toEqual([{ id: 'late', data: 'late prompt$ ' }])
  })

  it('a tab nobody kept and a kept shell that ended get nothing back after the window goes', () => {
    const { out, sent, drainAcking, window } = keptShellAcrossAReload()
    out.attach('agent')
    out.push('agent', 'agent screen')
    out.push('sh', 'shell said')
    drainAcking()
    out.end('sh', true)
    window.rendererUp = false
    out.clear()
    window.rendererUp = true
    const before = sent.length
    out.attach('agent')
    out.attach('sh')
    drainAcking()
    expect(sent.slice(before)).toEqual([])
  })
})
