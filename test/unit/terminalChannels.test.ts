import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import os from 'os'
import type { MainIpc } from '@core/ipc'
import { CH } from '@shared/ipcChannels'
import type {
  BackendId,
  CreateTabOptions,
  FlowStats,
  MachineState,
  ScreenAnswer,
  ScreenSize,
  SessionStatus,
  TabCreateAnswer,
  TabKind
} from '@shared/types'
import { SleepingTabs } from '../../src/plugins/sessions/main/sleepingTabs'
import { FLOW_SEND_HIGH, TerminalOutput } from '../../src/main/flowControl'
import type { ShellLaunch } from '../../src/main/host/host'
import { OwnerInput } from '../../src/main/ownerInput'
import { PtyManager } from '../../src/main/ptyManager'
import { ResourceGuard } from '../../src/main/resourceGuard'
import { registerTerminalChannels } from '../../src/main/terminalChannels'
import { FakeTerminals, type FakeTerminal } from './helpers/fakeTerminals'

const FOLDER = os.tmpdir()
const ON_A_MACHINE = 'ssh://devbox/srv/app'
const SETUP = 'export PATH="/koloft/shim:$PATH"; clear'
const SHELL_READS = '\x1b[?2004h'
const CLICK = '\x1b[<0;10;5M'
const FOCUS_IN = '\x1b[I'
const CURSOR_IS_AT = '\x1b[5;1R'
const ARROW_DOWN = '\x1b[B'

function theApp() {
  const now = {
    status: undefined as SessionStatus | undefined,
    awaitsInput: false,
    hasAnAsk: false,
    asksTheOwner: false,
    turnOver: true,
    guard: undefined as ResourceGuard | undefined,
    mayStartByHand: true,
    modelIsGone: false,
    terminalsRunOn: false
  }
  const shown: string[] = []
  const clipboard = { text: 'copied before' }
  const machinesPulledSoon: string[] = []
  const sizesToldToTheMachine: string[] = []
  const noLongerOwedAnAnswer: string[] = []
  const takenOverByTheOwner: string[] = []
  const ownerIsAt: string[] = []
  const closedForGood: string[] = []
  const exitLog: string[] = []
  const screenAsks = new Map<string, (answer: ScreenAnswer) => void>()

  const terminals = new FakeTerminals()
  const ptyMgr = new PtyManager(terminals)
  const output = new TerminalOutput({
    pause: (id) => ptyMgr.pause(id),
    resume: (id) => ptyMgr.resume(id),
    send: (_id, data) => shown.push(data) > 0,
    rendererUp: () => true,
    now: () => Date.now()
  })
  ptyMgr.on('data', ({ id, data }) => output.push(id, data))
  const sleepers = new SleepingTabs({
    write: (id, data) => ptyMgr.write(id, data),
    ready: async () => true,
    type: (id, keys) => void ptyMgr.type(id, keys)
  })
  const kindOf = (id: string): BackendId | undefined => {
    const kind = ptyMgr.get(id)?.kind
    return kind === 'shell' ? undefined : kind
  }
  const owner = new OwnerInput({
    agentOf: kindOf,
    statusOf: () => now.status,
    awaitsInput: () => now.awaitsInput,
    hasAnAsk: () => now.hasAnAsk,
    asksTheOwner: () => now.asksTheOwner,
    turnOver: () => now.turnOver,
    askedAgain: (id) => noLongerOwedAnAnswer.push(id),
    tookOver: (id) => takenOverByTheOwner.push(id),
    handsOn: (id) => ownerIsAt.push(id)
  })
  const shellIn = (folder: string): ShellLaunch =>
    folder === ON_A_MACHINE
      ? {
          spawnCwd: FOLDER,
          cwd: folder,
          shell: '/bin/sh',
          launchCommand: (id) => `ssh devbox shell-of ${id}`,
          resized: (_id, cols, rows) => sizesToldToTheMachine.push(`${cols}x${rows}`)
        }
      : { spawnCwd: folder || os.homedir(), cwd: folder || os.homedir() }

  const handlers = new Map<string, (...args: never[]) => unknown>()
  const register = (channel: string, handler: (...args: never[]) => unknown): void =>
    void handlers.set(channel, handler)
  const ipc: MainIpc = { handle: register, on: register, onEvent: register, push: () => true }
  registerTerminalChannels(ipc, {
    ptyMgr,
    terminalOutput: output,
    sleepers,
    ownerInput: owner,
    guard: () => now.guard,
    hostOf: () => ({ shell: shellIn }),
    ownersLaunch: async (opts) =>
      now.modelIsGone
        ? { notice: { text: 'That model is gone.', opens: { at: 'accounts' } } }
        : { ...opts, model: 'the-owners-default' },
    mayStartByHand: async () => now.mayStartByHand,
    createSession: async (opts) => ({
      ok: true,
      id: `tab running ${opts.model}`,
      cwd: opts.cwd ?? ''
    }),
    setupLine: () => SETUP,
    typedOnMachine: (host) => machinesPulledSoon.push(host),
    copy: (text) => void (clipboard.text = text),
    terminalsRunOn: () => now.terminalsRunOn,
    killTab: (id, restarting) => {
      ptyMgr.kill(id)
      if (!restarting) closedForGood.push(id)
    },
    screenAsks,
    logUnexpectedExit: ({ id, lines }) => exitLog.push(id, ...lines)
  })
  const call = (channel: string, ...args: unknown[]): unknown =>
    handlers.get(channel)!(...(args as never[]))
  const window = {
    send: (channel: string, ...args: unknown[]): void => void call(channel, ...args),
    invoke: async <T>(channel: string, ...args: unknown[]): Promise<T> =>
      (await call(channel, ...args)) as T,
    screenAtLoad: (): ScreenSize | null => {
      const event: { returnValue?: ScreenSize | null } = {}
      call(CH.terminal.sessionScreen, event)
      return event.returnValue as ScreenSize | null
    },
    create: (opts: CreateTabOptions): Promise<TabCreateAnswer> =>
      window.invoke(CH.terminal.create, opts)
  }
  const openTab = (kind: TabKind = 'claude'): { id: string; terminal: FakeTerminal } => {
    const { id } = ptyMgr.create({ kind, koloftShim: true, cwd: FOLDER })
    return { id, terminal: terminals.last }
  }
  const newShell = async (
    opts: Partial<CreateTabOptions> = {}
  ): Promise<{ id: string; cwd: string; terminal: FakeTerminal }> => {
    const answer = await window.create({ kind: 'shell', cwd: FOLDER, ...opts })
    if (!answer.ok) throw new Error(answer.code)
    return { id: answer.id, cwd: answer.cwd, terminal: terminals.last }
  }
  const fallAsleep = (id: string): void =>
    sleepers.add(id, { sessionId: 's1', kind: 'claude', title: 's1', cwd: FOLDER })
  const wakeAs = async (id: string): Promise<void> => {
    sleepers.settle([{ tabId: id, sessionId: 's1', alive: true }])
    await vi.advanceTimersByTimeAsync(0)
  }
  const slowDown = async (id: string): Promise<void> => {
    const started = 'Thu Nov 12 00:51:03 2026'
    const row = { rssBytes: 1, started, agent: false }
    now.guard = new ResourceGuard({
      koloftPids: () => [1, 2],
      read: async () => ({ pressure: 4 }),
      log: () => {},
      agentTabsOnThisMac: () => [id],
      lookedAt: () => null,
      changed: () => {},
      readTrees: async () => [
        { pid: 10, ppid: 2, tab: id, ...row },
        { pid: 11, ppid: 10, tab: undefined, ...row }
      ],
      giveWay: async () => {}
    })
    await now.guard.tick()
    await now.guard.tick()
  }
  const slowed = async (): Promise<string[]> => {
    await vi.advanceTimersByTimeAsync(0)
    return (await window.invoke<MachineState>(CH.machine.now)).slowed
  }
  return {
    now,
    window,
    shown,
    clipboard,
    machinesPulledSoon,
    sizesToldToTheMachine,
    noLongerOwedAnAnswer,
    takenOverByTheOwner,
    ownerIsAt,
    closedForGood,
    exitLog,
    screenAsks,
    ptyMgr,
    output,
    owner,
    openTab,
    newShell,
    fallAsleep,
    wakeAs,
    slowDown,
    slowed
  }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('opening a tab', () => {
  it('a shell opens in the folder asked for, at the size of its pane, with Koloft’s setup typed first, and the window is told its tab and folder', async () => {
    const { newShell, ptyMgr } = theApp()
    const { id, cwd, terminal } = await newShell({ cols: 111, rows: 33 })
    expect(cwd).toBe(FOLDER)
    expect(ptyMgr.get(id)).toMatchObject({ kind: 'shell', util: false })
    expect(terminal.asked).toMatchObject({ cwd: FOLDER, cols: 111, rows: 33 })
    terminal.said(SHELL_READS)
    expect(terminal.written).toEqual([`${SETUP}\r`])
  })

  it('a shell with no folder named opens in the home folder, and the window is told which that is', async () => {
    const { newShell } = theApp()
    expect((await newShell({ cwd: undefined })).cwd).toBe(os.homedir())
  })

  it('a Workbench shell on another machine connects there, shows the folder there, belongs to its session’s tab, passes on each new size, and has that machine’s changes fetched soon', async () => {
    const { newShell, window, ptyMgr, sizesToldToTheMachine, machinesPulledSoon } = theApp()
    const { id, cwd, terminal } = await newShell({
      cwd: ON_A_MACHINE,
      util: true,
      ownerTabId: 'session-tab'
    })
    expect(cwd).toBe(ON_A_MACHINE)
    expect(terminal.asked).toMatchObject({ cwd: FOLDER, file: '/bin/sh' })
    expect(ptyMgr.get(id)).toMatchObject({
      cwd: ON_A_MACHINE,
      util: true,
      utilMachine: 'devbox',
      ownerTabId: 'session-tab'
    })
    terminal.said(SHELL_READS)
    expect(terminal.written).toEqual([`${SETUP}\rssh devbox shell-of ${id}\r`])
    window.send(CH.terminal.resize, id, 90, 20, false)
    expect(sizesToldToTheMachine).toEqual(['90x20'])
    expect(machinesPulledSoon).toEqual(['devbox'])
  })

  it('after the window reloads, a Workbench shell shows again what it had printed', async () => {
    const { newShell, window, output, shown } = theApp()
    const { id, terminal } = await newShell({ util: true })
    window.send(CH.terminal.attach, id)
    terminal.said('built in 3s')
    output.clear()
    shown.length = 0
    window.send(CH.terminal.attach, id)
    vi.runAllTimers()
    expect(shown.join('')).toBe('built in 3s')
  })

  it('an agent’s tab starts with the owner’s own defaults filled in, unless their model is gone or they said no to starting it, and the window is told which', async () => {
    const { now, window } = theApp()
    const byHand: CreateTabOptions = { kind: 'claude', cwd: FOLDER, byHand: true }
    const started = { ok: true, id: 'tab running the-owners-default', cwd: FOLDER }
    expect(await window.create(byHand)).toEqual(started)
    now.mayStartByHand = false
    expect(await window.create(byHand)).toEqual({ ok: false, code: 'called-off' })
    expect(await window.create({ ...byHand, byHand: undefined })).toEqual(started)
    now.modelIsGone = true
    expect(await window.create(byHand)).toEqual({
      ok: false,
      code: 'model',
      notice: { text: 'That model is gone.', opens: { at: 'accounts' } }
    })
  })
})

describe('what Koloft remembers of the owner’s typing', () => {
  it('words are unsent, a new line included, until Enter sends them: from then on the session owes no old answer and is the owner’s', () => {
    const { window, openTab, owner, noLongerOwedAnAnswer, takenOverByTheOwner } = theApp()
    const { id, terminal } = openTab()
    const start = Date.now()
    window.send(CH.terminal.write, id, 'fix it')
    window.send(CH.terminal.write, id, '\n')
    expect(owner.hasUnsentWords(id)).toBe(true)
    expect(owner.touchedSince(id, start)).toBe(true)
    expect(owner.pressedEnterSince(id, start)).toBe(false)
    expect(owner.sentAPromptAt(id)).toBeUndefined()
    expect(noLongerOwedAnAnswer).toEqual([])

    vi.advanceTimersByTime(50)
    window.send(CH.terminal.write, id, '\r')
    expect(terminal.written).toEqual(['fix it', '\n', '\r'])
    expect(owner.hasUnsentWords(id)).toBe(false)
    expect(owner.typedWordsSince(id, start + 50)).toBe(false)
    expect(owner.pressedEnterSince(id, start + 50)).toBe(true)
    expect(owner.sentAPromptAt(id)).toBe(start + 50)
    expect(owner.touchedSince(id, start)).toBe(false)
    expect(noLongerOwedAnAnswer).toEqual([id])
    expect(takenOverByTheOwner).toEqual([id])
  })

  it.each([
    ['a permission it waits for', { status: 'approval' as const }],
    ['a program that waits for input', { awaitsInput: true }],
    ['a question it asked', { hasAnAsk: true }]
  ])('Enter that answers %s is an answer, not a new prompt', (_what, asking) => {
    const { now, window, openTab, owner, noLongerOwedAnAnswer, takenOverByTheOwner } = theApp()
    const { id } = openTab()
    const start = Date.now()
    Object.assign(now, asking)
    window.send(CH.terminal.write, id, '\r')
    expect(owner.pressedEnterSince(id, start)).toBe(true)
    expect(owner.touchedSince(id, start)).toBe(true)
    expect(owner.sentAPromptAt(id)).toBeUndefined()
    expect(noLongerOwedAnAnswer).toEqual([])
    expect(takenOverByTheOwner).toEqual([])
  })

  it('Enter while the agent still works does not count as the prompt that starts a turn, nor as taking the session over', () => {
    const { now, window, openTab, owner, noLongerOwedAnAnswer, takenOverByTheOwner } = theApp()
    const { id } = openTab()
    Object.assign(now, { status: 'working', turnOver: false })
    window.send(CH.terminal.write, id, 'also this\r')
    expect(owner.sentAPromptAt(id)).toBeUndefined()
    expect(noLongerOwedAnAnswer).toEqual([id])
    expect(takenOverByTheOwner).toEqual([])
  })

  it('a letter pressed while a question is on screen answers it, so it is not left behind as unsent words', () => {
    const { now, window, openTab, owner } = theApp()
    const { id } = openTab()
    const start = Date.now()
    now.asksTheOwner = true
    window.send(CH.terminal.write, id, 'y')
    expect(owner.hasUnsentWords(id)).toBe(false)
    expect(owner.touchedSince(id, start)).toBe(true)
  })

  it('an arrow key is a key press that may move a question’s choice, but no words', () => {
    const { window, openTab, owner } = theApp()
    const { id } = openTab()
    const start = Date.now()
    expect(owner.pressedAKeySince(id, start)).toBe(false)
    window.send(CH.terminal.write, id, ARROW_DOWN)
    expect(owner.pressedAKeySince(id, start)).toBe(true)
    expect(owner.touchedSince(id, start)).toBe(true)
    expect(owner.hasUnsentWords(id)).toBe(false)
  })

  // CC§14
  it.each([
    ['claude', true],
    ['agy', true],
    ['codex', false],
    ['shell', false]
  ] as const)(
    'a mouse click counts as a possible answer to a question on screen (%s: %s), and never as a key press',
    (kind, mayAnswer) => {
      const { window, openTab, owner } = theApp()
      const { id, terminal } = openTab(kind)
      const start = Date.now()
      window.send(CH.terminal.write, id, CLICK)
      expect(terminal.written).toEqual([CLICK])
      expect(owner.touchedSince(id, start)).toBe(mayAnswer)
      expect(owner.pressedAKey(id)).toBe(false)
    }
  )

  it('what the terminal says by itself reaches the program and is not taken for the owner', () => {
    const { window, openTab, owner, ownerIsAt } = theApp()
    const { id, terminal } = openTab()
    const start = Date.now()
    window.send(CH.terminal.write, id, FOCUS_IN)
    window.send(CH.terminal.write, id, CURSOR_IS_AT)
    expect(terminal.written).toEqual([FOCUS_IN, CURSOR_IS_AT])
    expect(owner.touchedSince(id, start)).toBe(false)
    expect(owner.pressedAKey(id)).toBe(false)
    expect(ownerIsAt).toEqual([])
  })

  it('typing or pasting shows the owner is at that session; typing in a plain shell does not', async () => {
    const { window, openTab, ownerIsAt } = theApp()
    const typedIn = openTab().id
    const pastedIn = openTab().id
    window.send(CH.terminal.write, openTab('shell').id, 'ls')
    window.send(CH.terminal.write, typedIn, 'a')
    void window.invoke(CH.terminal.paste, pastedIn, 'text')
    expect(ownerIsAt).toEqual([typedIn, pastedIn])
  })

  it('typing sent to the old tab of a session that woke in a new one reaches the new one, and is remembered there', async () => {
    const { window, openTab, owner, fallAsleep, wakeAs } = theApp()
    fallAsleep('old')
    const { id, terminal } = openTab()
    await wakeAs(id)
    window.send(CH.terminal.write, 'old', 'go')
    expect(terminal.written).toEqual(['go'])
    expect(owner.hasUnsentWords(id)).toBe(true)
    expect(owner.pressedAKey('old')).toBe(false)
  })
})

describe('putting text into a tab', () => {
  it('a comment goes in as the quoted lines, then the note, the window hears back only then, and all of it is the owner’s unsent words', async () => {
    const { window, openTab, owner } = theApp()
    const { id, terminal } = openTab()
    const start = Date.now()
    let heardBack = false
    void window.invoke(CH.terminal.paste, id, 'line 7', 'why?').then(() => (heardBack = true))
    await vi.advanceTimersByTimeAsync(0)
    expect(terminal.written).toEqual(['\x1b[200~\n\nline 7\x1b[201~'])
    expect(heardBack).toBe(false)
    await vi.runAllTimersAsync()
    expect(terminal.written.slice(1)).toEqual(['why?'])
    expect(heardBack).toBe(true)
    expect(owner.hasUnsentWords(id)).toBe(true)
    expect(owner.touchedSince(id, start)).toBe(true)
    expect(owner.pressedAKey(id)).toBe(true)
    expect(owner.sentAPromptAt(id)).toBeUndefined()
  })

  it('text put into a sleeping tab is accepted at once and typed when its session wakes; put in after that, it goes to the woken tab', async () => {
    const { window, openTab, owner, fallAsleep, wakeAs } = theApp()
    fallAsleep('old')
    await window.invoke(CH.terminal.paste, 'old', 'held')
    expect(owner.pressedAKey('old')).toBe(true)
    const { id, terminal } = openTab()
    await wakeAs(id)
    expect(terminal.written).toEqual(['\x1b[200~\n\nheld\x1b[201~'])
    void window.invoke(CH.terminal.paste, 'old', 'later')
    await vi.runAllTimersAsync()
    expect(terminal.written.at(-1)).toBe('\x1b[200~\n\nlater\x1b[201~')
    expect(owner.hasUnsentWords(id)).toBe(true)
  })
})

describe('a tab slowed down while memory is short', () => {
  it('gets its full speed back when the owner types or pastes in it, not when its terminal reports by itself', async () => {
    const { window, openTab, slowDown, slowed } = theApp()
    const { id } = openTab()
    await slowDown(id)
    window.send(CH.terminal.write, id, FOCUS_IN)
    expect(await slowed()).toEqual([id])
    window.send(CH.terminal.write, id, 'a')
    expect(await slowed()).toEqual([])
    await slowDown(id)
    void window.invoke(CH.terminal.paste, id, 'text')
    expect(await slowed()).toEqual([])
  })

  it('the button that gives full speed back works through the old tab of a woken session, and says no when there is nothing left to give', async () => {
    const { window, openTab, fallAsleep, wakeAs, slowDown, slowed } = theApp()
    expect(await window.invoke(CH.machine.now)).toBeNull()
    expect(await window.invoke(CH.machine.free, 'old')).toBe(false)
    fallAsleep('old')
    const { id } = openTab()
    await wakeAs(id)
    await slowDown(id)
    expect(await window.invoke(CH.machine.free, 'old')).toBe(true)
    expect(await slowed()).toEqual([])
    expect(await window.invoke(CH.machine.free, 'old')).toBe(false)
  })
})

describe('what a tab shows', () => {
  it('output waits for the tab’s view, then for the view to say it has shown what it got', async () => {
    const { window, openTab, shown } = theApp()
    const { id, terminal } = openTab()
    const all = FLOW_SEND_HIGH * 2
    const shownSoFar = (): number => shown.join('').length
    terminal.said('x'.repeat(all))
    vi.runAllTimers()
    expect(shown).toEqual([])
    window.send(CH.terminal.attach, id)
    vi.runAllTimers()
    const first = shownSoFar()
    expect(first).toBeLessThan(all)
    expect(await window.invoke<FlowStats[]>(CH.terminal.flowStats)).toMatchObject([
      { tabId: id, sentUnits: first, ackedUnits: 0, blocked: true }
    ])
    window.send(CH.terminal.ack, id, first)
    vi.runAllTimers()
    expect(shownSoFar()).toBe(all)
  })

  it('a tab out of sight gets its output in batches, and what is waiting at once when it is back in sight', () => {
    const { window, openTab, shown } = theApp()
    const { id, terminal } = openTab()
    window.send(CH.terminal.attach, id)
    window.send(CH.terminal.onScreen, id, false)
    terminal.said('1')
    terminal.said('2')
    vi.advanceTimersByTime(50)
    expect(shown).toEqual(['1'])
    window.send(CH.terminal.onScreen, id, true)
    expect(shown).toEqual(['1', '2'])
  })

  it('text a program copies lands on the clipboard; an empty copy leaves the clipboard as it was', () => {
    const { window, clipboard } = theApp()
    window.send(CH.terminal.copy, '')
    expect(clipboard.text).toBe('copied before')
    window.send(CH.terminal.copy, 'a link')
    expect(clipboard.text).toBe('a link')
  })

  it('a reloaded window starts from the last size a session’s tab had, not a Workbench shell’s or a pane squeezed to nothing', () => {
    const { window, openTab } = theApp()
    const { id, terminal } = openTab()
    expect(window.screenAtLoad()).toBeNull()
    window.send(CH.terminal.resize, id, 120, 40, true)
    expect(terminal).toMatchObject({ cols: 120, rows: 40 })
    window.send(CH.terminal.resize, openTab('shell').id, 60, 10, false)
    window.send(CH.terminal.resize, id, 0, 40, true)
    expect(window.screenAtLoad()).toEqual({ cols: 120, rows: 40 })
  })
})

describe('closing a tab', () => {
  it('ends its program, and tells a restart from a close for good', () => {
    const { window, openTab, closedForGood } = theApp()
    const closed = openTab()
    const restarted = openTab()
    window.send(CH.terminal.kill, closed.id)
    window.send(CH.terminal.kill, restarted.id, true)
    expect([closed.terminal.timesHungUp, restarted.terminal.timesHungUp]).toEqual([1, 1])
    expect(closedForGood).toEqual([closed.id])
  })

  it('ends nothing once Koloft is quitting and leaves its sessions running', () => {
    const { now, window, openTab } = theApp()
    const { id, terminal } = openTab()
    now.terminalsRunOn = true
    window.send(CH.terminal.kill, id)
    expect(terminal.timesHungUp).toBe(0)
  })
})

describe('what the window reads off a tab’s screen', () => {
  it('goes to the one who asked for it, once, and an answer nobody waits for any more is dropped', () => {
    const { window, screenAsks } = theApp()
    const got: string[] = []
    screenAsks.set('first', ({ lines }) => got.push(`first: ${lines}`))
    screenAsks.set('second', ({ lines }) => got.push(`second: ${lines}`))
    const answer: ScreenAnswer = { requestId: 'second', lines: ['$ ls'], sizedToPane: true }
    window.send(CH.terminal.screenDone, answer)
    window.send(CH.terminal.screenDone, answer)
    window.send(CH.terminal.screenDone, { ...answer, requestId: 'given up' })
    expect(got).toEqual(['second: $ ls'])
    expect([...screenAsks.keys()]).toEqual(['first'])
  })

  it('the last lines of an agent that ended by itself are kept in the log', () => {
    const { window, exitLog } = theApp()
    window.send(CH.terminal.unexpectedExit, { id: 'tab-1', lines: ['Error: out of memory'] })
    expect(exitLog).toEqual(['tab-1', 'Error: out of memory'])
  })
})
