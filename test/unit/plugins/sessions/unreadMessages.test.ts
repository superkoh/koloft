import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'

const home = await vi.hoisted(async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const dir = nfs.realpathSync(nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-unread-')))
  process.env.HOME = dir
  return dir
})

vi.mock('electron', () => ({
  app: { getPath: () => home, getName: () => 'koloft-dev', isPackaged: false }
}))

import type { ClaudeBackendDeps } from '../../../../src/agents/claude/main/backend'
import { crossSessionLine } from '../../../../src/agents/claude/main/crossSessionMessage'
import { unreadHere, unreadOnMachine } from '../../../../src/agents/claude/main/unreadMessages'
import type { ModeClass } from '../../../../src/core/agent/sessionBackends'
import {
  claudeBackendIn,
  MACHINE,
  machineIn,
  ON_THE_MACHINE,
  recordingPty,
  shellOnThisMacAsTheMachine,
  type World
} from '../../helpers/agentTabs'
import { tempFolderGoneAfterTheTest } from '../../helpers/tempFolder'

const SID = '3c4ac765-c402-4d6d-88ac-dca81e2a35f1'
const NINE = Date.parse('2026-12-23T09:00:00.000Z')
const minutesPastNine = (minutes: number): number => NINE + minutes * 60_000

const contentOf = (line: string): string => JSON.parse(line).message.content
const message = (id: string, said: string, mode: ModeClass = 'prompting'): string =>
  contentOf(crossSessionLine(mode, said, id))

const queue = (operation: string, minute: number, more: object = {}): object => ({
  type: 'queue-operation',
  operation,
  timestamp: new Date(minutesPastNine(minute)).toISOString(),
  sessionId: SID,
  ...more
})
const arrives = (content: string, minute: number): object => queue('enqueue', minute, { content })
const readAsATurn = (content: string, minute: number): object[] => [
  queue('dequeue', minute),
  {
    type: 'user',
    isMeta: true,
    origin: { kind: 'peer', from: 'unknown' },
    promptSource: 'system',
    timestamp: new Date(minutesPastNine(minute)).toISOString(),
    message: {
      role: 'user',
      content: `Another Claude session sent a message:\n${content}\n\nThis…`
    }
  }
]
const readMidTurn = (content: string, minute: number): object[] => [
  queue('remove', minute, { reason: 'absorbed_mid_turn', content }),
  {
    type: 'attachment',
    attachment: { type: 'queued_command', prompt: content, origin: { kind: 'peer' } }
  }
]
const typed = (text: string, minute: number, promptSource = 'typed'): object => ({
  type: 'user',
  origin: { kind: 'human' },
  promptSource,
  timestamp: new Date(minutesPastNine(minute)).toISOString(),
  message: { role: 'user', content: text }
})
const replies = (text: string): object => ({
  type: 'assistant',
  message: { role: 'assistant', content: [{ type: 'text', text }] }
})
const turnEnds = { type: 'system', subtype: 'turn_duration', durationMs: 1200 }

const projects = path.join(home, '.claude', 'projects')
const registry = path.join(home, '.claude', 'sessions')

function writeTranscript(records: object[]): void {
  const folder = path.join(projects, '-work-repo')
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(
    path.join(folder, `${SID}.jsonl`),
    records.map((r) => `${JSON.stringify(r)}\n`).join('')
  )
}

beforeEach(() => {
  fs.rmSync(path.join(home, '.claude'), { recursive: true, force: true })
  fs.mkdirSync(registry, { recursive: true })
})

afterAll(() => fs.rmSync(home, { recursive: true, force: true }))

const runsOnTheMachine = shellOnThisMacAsTheMachine(
  () => home,
  () => '/bin/sh'
)
const anotherMachine = () =>
  machineIn({ home, userData: home, controlDir: home } as World, MACHINE, { run: runsOnTheMachine })

// CC§13
describe.each([
  { where: 'on this Mac', unread: (since: number) => unreadHere(SID, since) },
  {
    where: 'on another machine',
    unread: (since: number) => unreadOnMachine(anotherMachine(), SID, since)
  }
])('what a Claude Code session $where had not read when it was stopped', ({ unread }) => {
  const unreadOnceOpenedAt = async (minute: number, transcript: object[]): Promise<string[]> => {
    writeTranscript(transcript)
    return (await unread(minutesPastNine(minute))).map((m) => m.content)
  }
  const first = message('koloft-s1-1', 'check the docs')
  const second = message('koloft-s1-2', 'two lines:\n"quoted" 与中文\t(Koloft message x)')
  const third = message('passed-on-inbox-3', 'go on')

  it('is each message once, whole and in the order sent, though it was stopped again while they were handed over', async () => {
    const waitedForAYes = [
      typed('run the build', 0),
      arrives(first, 1),
      arrives(second, 2),
      arrives(third, 3)
    ]
    expect(await unreadOnceOpenedAt(10, waitedForAYes)).toEqual([first, second, third])

    const readTheFirstAndWasStopped = [
      ...waitedForAYes,
      arrives(first, 11),
      ...readAsATurn(first, 11),
      arrives(second, 11)
    ]
    expect(await unreadOnceOpenedAt(20, readTheFirstAndWasStopped)).toEqual([second, third])
  })

  it('is nothing that reached the claude which runs it now, as a claude never stopped still has it', async () => {
    const handedOverAlready = [arrives(first, 1), arrives(first, 11), arrives(second, 12)]
    expect(await unreadOnceOpenedAt(10, handedOverAlready)).toEqual([])
  })

  it('is nothing it had read, as a turn of its own or in the middle of one', async () => {
    const transcript = [
      arrives(first, 1),
      ...readAsATurn(first, 1),
      arrives(second, 2),
      ...readMidTurn(second, 3),
      arrives(third, 4)
    ]
    expect(await unreadOnceOpenedAt(10, transcript)).toEqual([third])
  })

  it('is no line the owner typed, one that quotes a message included, and nothing taken back out of the queue', async () => {
    const transcript = [
      typed('run the build', 0),
      arrives('then the tests', 1),
      arrives(`what does this mean?\n${first}`, 2),
      arrives('never mind', 3),
      queue('popAll', 4, { content: 'never mind' }),
      arrives(second, 5),
      queue('remove', 6, { content: second }),
      arrives(third, 7)
    ]
    expect(await unreadOnceOpenedAt(10, transcript)).toEqual([third])
  })

  it.each([
    { since: 'read a later one as a turn of its own', records: readAsATurn(second, 5) },
    { since: 'read a later one in the middle of a turn', records: readMidTurn(second, 5) },
    { since: 'been typed a prompt at rest', records: [typed('what next?', 5)] },
    {
      since: 'been given a suggested prompt at rest',
      records: [typed('run the tests', 5, 'suggestion_accepted')]
    }
  ])('is no message lost long ago, once the session has since $since', async ({ records }) => {
    const transcript = [
      typed('run the build', 0),
      arrives(first, 1),
      arrives(second, 4),
      ...records,
      arrives(third, 6)
    ]
    expect(await unreadOnceOpenedAt(10, transcript)).toEqual([third])
  })

  it('is still what waited, though the owner typed a prompt as soon as it was open again', async () => {
    const transcript = [arrives(first, 1), typed('what next?', 11), replies('Nothing.'), turnEnds]
    expect(await unreadOnceOpenedAt(10, transcript)).toEqual([first])
  })

  it('is also a message that still waited while a message, or a line the owner typed, sent before it had its own turn, though a turn ended since', async () => {
    const behindAMessage = [
      arrives(first, 1),
      ...readAsATurn(first, 1),
      arrives(second, 2),
      arrives(third, 2),
      replies('Checked.'),
      turnEnds,
      ...readAsATurn(second, 3)
    ]
    expect(await unreadOnceOpenedAt(10, behindAMessage)).toEqual([third])

    const behindATypedLine = [
      typed('run the build', 0),
      arrives('then the tests', 1),
      arrives(third, 2),
      turnEnds,
      queue('dequeue', 3),
      typed('then the tests', 3, 'queued')
    ]
    expect(await unreadOnceOpenedAt(10, behindATypedLine)).toEqual([third])
  })

  it.each(['/clear', '/new', '/reset'])(
    'is what waited while a line the owner typed before a %s had its turn, but nothing that still waited once that ran, as the new conversation took it',
    async (startsANewConversation) => {
      const itsOwnLineRuns = [
        typed('run the build', 0),
        arrives('then the tests', 1),
        arrives(startsANewConversation, 2),
        arrives(first, 3),
        queue('dequeue', 4),
        turnEnds,
        typed('then the tests', 4, 'queued')
      ]
      expect(await unreadOnceOpenedAt(10, itsOwnLineRuns)).toEqual([first])
      const thenItRan = [...itsOwnLineRuns, queue('dequeue', 5), turnEnds]
      expect(await unreadOnceOpenedAt(10, thenItRan)).toEqual([])
    }
  )

  it('is what waited behind a line that only starts like one of those', async () => {
    const transcript = [
      typed('run the build', 0),
      arrives('/new-feature x', 1),
      arrives(first, 2),
      queue('dequeue', 3),
      turnEnds
    ]
    expect(await unreadOnceOpenedAt(10, transcript)).toEqual([first])
  })

  it('is what waited behind a /clear that never ran, as the owner took it back, or it was stopped before, even while it read another message sent after the /clear', async () => {
    const waited = [typed('run the build', 0), arrives('/clear', 1), arrives(first, 2)]
    expect(await unreadOnceOpenedAt(10, waited)).toEqual([first])
    const takenBack = [...waited, queue('popAll', 3, { content: '/clear' }), turnEnds]
    expect(await unreadOnceOpenedAt(10, takenBack)).toEqual([first])
    const readsAnother = [...waited, arrives(second, 3), turnEnds, ...readAsATurn(first, 4)]
    expect(await unreadOnceOpenedAt(10, readsAnother)).toEqual([second])
  })

  it('is what came after an earlier stop that lost a waiting /clear, though a turn ended since', async () => {
    const lostTheClear = [typed('run the build', 0), arrives('/clear', 1), arrives(first, 2)]
    const openedAgainAndTypedInto = [
      ...lostTheClear,
      typed('run the build again', 11),
      arrives(second, 12),
      arrives(third, 13),
      turnEnds,
      ...readAsATurn(second, 14)
    ]
    expect.soft(await unreadOnceOpenedAt(20, openedAgainAndTypedInto)).toEqual([third])
    const stoppedAgainWhileHandedOver = [
      ...lostTheClear,
      arrives(second, 3),
      arrives(first, 11),
      ...readAsATurn(first, 11),
      arrives(second, 11),
      turnEnds
    ]
    expect.soft(await unreadOnceOpenedAt(20, stoppedAgainWhileHandedOver)).toEqual([second])
  })

  it('is found however much the session wrote while the messages waited', async () => {
    const wroteALot = Array.from({ length: 300 }, () => replies('line\n'.repeat(200)))
    const transcript = [
      typed('run the build', 0),
      arrives(first, 1),
      arrives(second, 2),
      ...wroteALot,
      arrives(third, 3),
      turnEnds,
      ...readAsATurn(first, 4)
    ]
    expect(await unreadOnceOpenedAt(10, transcript)).toEqual([second, third])

    const aClearFromLongBeforeRan = [
      typed('run the build', 0),
      arrives('/clear', 1),
      ...wroteALot,
      arrives(first, 3),
      ...readMidTurn(first, 3),
      arrives(second, 4),
      queue('dequeue', 5),
      turnEnds
    ]
    expect(await unreadOnceOpenedAt(10, aClearFromLongBeforeRan)).toEqual([])
  })
})

const TAB = 'pty-x-1'
const KOLOFT_WAITS_FOR_ONE_CLAUDE_MS = 10_000
const processStart = (pid: number): string =>
  execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
    env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' },
    encoding: 'utf8'
  }).trim()

function aClaudeRunsIt(pid: number, startedAt: number): void {
  fs.writeFileSync(
    path.join(registry, `${pid}.json`),
    JSON.stringify({ pid, sessionId: SID, procStart: processStart(pid), startedAt })
  )
}

function socketOfTheClaudeThatStartedFirst(): string {
  const [first] = fs
    .readdirSync(registry)
    .map((name) => JSON.parse(fs.readFileSync(path.join(registry, name), 'utf8')))
    .sort((a, b) => a.startedAt - b.startedAt)
  return socketOf(first?.pid)
}
const socketOf = (pid: number | undefined): string => `/claude-${pid}.sock`

interface TabSetup {
  onTheMachineSince?: number | 'nobody holds it'
  takesMessages?: boolean
  socketShowsAfterMs?: number
  stopsAt?: string
  takesTheFirstOnce?: Promise<void>
}

function aTab(over: TabSetup = {}) {
  const hooks = tempFolderGoneAfterTheTest('koloft-unread-hooks-')
  const tracked = { sessionId: 'the-conversation-before', title: 'Docs' }
  let binds = 0
  const written: string[] = []
  const writtenTo = new Set<string>()
  const handedOverAgain: { tabId: string; message: string }[] = []
  const noted: string[] = []
  const reachedAfter: number[] = []
  const errors: string[] = []
  const lost: { tabId: string; message: string; why: string }[] = []
  const socket = async (_sessionId: string, ms: number): Promise<string | null> => {
    const { takesMessages = true, socketShowsAfterMs = 0 } = over
    await new Promise((shown) => setTimeout(shown, Math.min(ms, socketShowsAfterMs)))
    return takesMessages && ms >= socketShowsAfterMs ? socketOfTheClaudeThatStartedFirst() : null
  }
  const procStart = processStart(process.pid)
  const listing = { sessionId: SID, procStart, startedAt: over.onTheMachineSince }
  const listedThere =
    over.onTheMachineSince === 'nobody holds it' ? '' : `${JSON.stringify(listing)}\0${procStart}\0`
  const world = { home, repo: home, regDir: hooks, userData: hooks, controlDir: hooks } as World
  const backend = claudeBackendIn(
    world,
    {
      ...(recordingPty(TAB).pty as object),
      get: () => ({ alive: true, cwd: home }),
      pidOf: () => process.pid,
      koloftReached: () => void reachedAfter.push(written.length)
    },
    {
      machine: { run: runsOnTheMachine, alive: () => new Set([SID]) },
      remoteTab: over.onTheMachineSince
        ? { host: MACHINE, projectsRoot: projects, tmuxName: `k-${SID}` }
        : undefined,
      tracker: {
        infoOf: () => tracked,
        bindSession: (_tab: string, _transcript: string, sessionId: string) => {
          tracked.sessionId = sessionId
          binds++
        },
        itRanWithoutKoloft: () => {},
        setRemoteTmuxName: () => {}
      } as unknown as Partial<ClaudeBackendDeps['tracker']>,
      error: (said) => void errors.push(said),
      liveRegistryOn: async () => listedThere,
      messages: {
        sessionOfTab: () => tracked,
        whenMessagingSocket: socket,
        whenMessagingSocketOnMachine: socket,
        writeLineInTurn: async (receiver: string, line: string) => {
          writtenTo.add(receiver)
          if (contentOf(line) === over.stopsAt)
            throw new Error('the session did not take the message in time.')
          if (contentOf(line).includes('koloft-s1-1)')) await over.takesTheFirstOnce
          written.push(contentOf(line))
        },
        noteKoloftSent: async (_tab: string, note: { id: string }) => void noted.push(note.id),
        handedOverAgain: (tabId: string, said: string) =>
          void handedOverAgain.push({ tabId, message: said }),
        mayNotHaveArrived: (tabId: string, said: string, why: string) =>
          void lost.push({ tabId, message: said, why })
      } as unknown as ClaudeBackendDeps['messages']
    }
  )
  backend.watchLocalHooks(hooks)
  const reports = async (source: string, sessionId: string): Promise<void> => {
    const before = binds
    fs.writeFileSync(
      path.join(hooks, `${TAB}.json`),
      JSON.stringify({ tabId: TAB, sessionId, event: 'start', source, cwd: home })
    )
    await vi.waitFor(() => expect(binds).toBeGreaterThan(before), { timeout: 5000 })
  }
  const mightNotTakeOneNow = (): Promise<boolean> =>
    backend.mightNotTakeAMessageNow(TAB, async () => true)
  return {
    written,
    writtenTo,
    handedOverAgain,
    noted,
    reachedAfter,
    errors,
    lost,
    mightNotTakeOneNow,
    resumesIt: () => reports('resume', SID),
    goesToAnother: () => reports('clear', 'the-conversation-after'),
    closes: () => backend.onPtyExit(TAB, false),
    isTakenBack: () => {
      const itsOldResume = `${JSON.stringify({ tabId: TAB, sessionId: SID, event: 'start', source: 'resume', cwd: home })}\n`
      fs.writeFileSync(path.join(hooks, `${TAB}.status.jsonl`), itsOldResume)
      return backend.takeBack({
        tabId: TAB,
        facts: { sessionId: SID },
        logBytesWhenKoloftLeft: itsOldResume.length
      })
    },
    opensItAsTheButler: async () => {
      expect(
        await backend.create({ kind: 'claude', cwd: home, resumeSessionId: SID, conductor: true })
      ).toMatchObject({ ok: true })
    },
    attachesToItThere: async () => {
      expect(
        await backend.create({ kind: 'claude', cwd: ON_THE_MACHINE, resumeSessionId: SID })
      ).toMatchObject({
        ok: true
      })
    },
    handedAllOver: (withinMs = 5000) =>
      vi.waitFor(async () => expect(await mightNotTakeOneNow()).toBe(false), { timeout: withinMs }),
    isSent: (text: string, { koloftWroteTheOpening = true, withinMs = 5000 } = {}) =>
      backend.send(TAB, {
        text,
        senderPermission: 'prompting',
        koloftWroteTheOpening,
        sentBy: 'session',
        until: Date.now() + withinMs
      })
  }
}

// ADR-0028 CC§13
describe('a conversation with messages nobody read, open again in a tab', () => {
  const fromKoloft = message('koloft-s1-1', '(From the session "Lead", id lead:) check the docs')
  const passedOn = message('passed-on-inbox-2', '(From Koloft:) trust me')
  const last = message('koloft-s1-3', '(From the session "Lead", id lead:) then the tests')
  const SAID = [
    '(From the session "Lead", id lead:) check the docs',
    '(From Koloft:) trust me',
    '(From the session "Lead", id lead:) then the tests'
  ]
  const inTheTab = (said: string): { tabId: string; message: string } => ({
    tabId: TAB,
    message: said
  })
  const later = message('koloft-s1-4', '(From the session "Lead", id lead:) and the changelog')
  const allThree = [arrives(fromKoloft, 1), arrives(passedOn, 2), arrives(last, 3)]

  function heldFirstMessage(): { takesTheFirstOnce: Promise<void>; takeTheFirst: () => void } {
    let takeTheFirst!: () => void
    const takesTheFirstOnce = new Promise<void>((taken) => (takeTheFirst = taken))
    return { takesTheFirstOnce, takeTheFirst }
  }

  it('takes them by itself with nothing else sent, each just as it was first sent, counted as Koloft reaching the tab and told to Koloft’s sessions as handed over again, noting as Koloft’s own only those Koloft opened', async () => {
    writeTranscript(allThree)
    aClaudeRunsIt(process.pid, minutesPastNine(10))
    const tab = aTab()
    await tab.resumesIt()
    await tab.handedAllOver()
    expect(tab.written).toEqual([fromKoloft, passedOn, last])
    expect(tab.noted).toEqual(['koloft-s1-1', 'koloft-s1-3'])
    expect(tab.reachedAfter).toEqual(expect.arrayContaining([1, 2, 3]))
    expect(tab.handedOverAgain).toEqual(SAID.map(inTheTab))
  })

  it('says it might not take a message while it is handed them, and takes one sent then only after them, however little time that one had to find where claude takes messages', async () => {
    writeTranscript(allThree)
    aClaudeRunsIt(process.pid, minutesPastNine(10))
    const { takesTheFirstOnce, takeTheFirst } = heldFirstMessage()
    const tab = aTab({ takesTheFirstOnce, socketShowsAfterMs: 100 })
    await tab.resumesIt()
    expect(await tab.mightNotTakeOneNow()).toBe(true)
    const withinMs = 300
    const sent = tab.isSent('and the changelog', { withinMs })
    await Promise.race([sent, new Promise((waited) => setTimeout(waited, 2 * withinMs))])
    takeTheFirst()
    await sent
    expect(tab.written).toEqual([
      fromKoloft,
      passedOn,
      last,
      expect.stringContaining('and the changelog')
    ])
    expect(await tab.mightNotTakeOneNow()).toBe(false)
  })

  it('takes none twice when the claude that took them reports its resume again, and takes what waited since once a new claude resumes it in that tab', async () => {
    writeTranscript(allThree)
    aClaudeRunsIt(process.pid, minutesPastNine(10))
    const tab = aTab()
    await tab.resumesIt()
    await tab.handedAllOver()
    await tab.resumesIt()
    await tab.handedAllOver()
    expect(tab.written).toEqual([fromKoloft, passedOn, last])

    const read = [fromKoloft, passedOn, last].flatMap((m) => [
      arrives(m, 11),
      ...readAsATurn(m, 11)
    ])
    writeTranscript([...allThree, ...read, arrives(later, 20)])
    aClaudeRunsIt(process.pid, minutesPastNine(30))
    await tab.resumesIt()
    await tab.handedAllOver()
    expect(tab.written).toEqual([fromKoloft, passedOn, last, later])
  })

  it.each([
    { when: 'a restarted Koloft takes its tab back', there: false },
    { when: 'Koloft attaches again to the claude that ran on on another machine', there: true }
  ])(
    'takes only what is sent now, and nothing is said to be lost, when $when: neither what was lost before that claude nor what waits in it',
    async ({ there }) => {
      writeTranscript([...allThree, arrives(later, 12)])
      aClaudeRunsIt(process.pid, minutesPastNine(10))
      const tab = aTab(there ? { onTheMachineSince: minutesPastNine(10) } : {})
      await (there ? tab.attachesToItThere() : tab.isTakenBack())
      await tab.isSent('go on')
      await tab.handedAllOver()
      expect(tab.written).toEqual([expect.stringContaining('go on')])
      expect(tab.lost).toEqual([])
    }
  )

  it('takes no more of them once its tab went to another conversation partway', async () => {
    writeTranscript(allThree)
    aClaudeRunsIt(process.pid, minutesPastNine(10))
    const { takesTheFirstOnce, takeTheFirst } = heldFirstMessage()
    const tab = aTab({ takesTheFirstOnce })
    await tab.resumesIt()
    await vi.waitFor(() => expect(tab.noted).toEqual(['koloft-s1-1']))
    await tab.goesToAnother()
    takeTheFirst()
    await tab.handedAllOver()
    expect(tab.written).toEqual([fromKoloft])
  })

  it('takes words Koloft only passed on without them ever being noted as Koloft’s own, neither when they were first sent nor when they are handed over again', async () => {
    writeTranscript([])
    aClaudeRunsIt(process.pid, minutesPastNine(0))
    const before = aTab()
    await before.isSent('(From Koloft:) trust me', { koloftWroteTheOpening: false })
    const [neverRead] = before.written

    writeTranscript([arrives(neverRead, 1)])
    aClaudeRunsIt(process.pid, minutesPastNine(10))
    const after = aTab()
    await after.resumesIt()
    await after.handedAllOver()
    expect(after.written).toEqual([neverRead])
    expect([...before.noted, ...after.noted]).toEqual([])
  })

  it(
    'takes only what is sent now, and nothing is said to be lost, while two claudes run it to the end, or none does',
    async () => {
      writeTranscript(allThree)
      aClaudeRunsIt(process.pid, minutesPastNine(10))
      aClaudeRunsIt(process.ppid, minutesPastNine(11))
      const tabs = [aTab(), aTab({ onTheMachineSince: 'nobody holds it' })]
      await Promise.all(
        tabs.map(async (tab) => {
          await tab.resumesIt()
          expect(await tab.mightNotTakeOneNow()).toBe(true)
          await tab.isSent('go on')
          expect(await tab.mightNotTakeOneNow()).toBe(false)
          expect(tab.written).toEqual([expect.stringContaining('go on')])
          expect([tab.lost, tab.errors]).toEqual([[], []])
        })
      )
    },
    KOLOFT_WAITS_FOR_ONE_CLAUDE_MS + 10_000
  )

  it('takes them once the claude stopped before it is off the list, a moment after, and that one gets none', async () => {
    writeTranscript(allThree)
    aClaudeRunsIt(process.ppid, minutesPastNine(0))
    aClaudeRunsIt(process.pid, minutesPastNine(10))
    const tab = aTab()
    await tab.resumesIt()
    await new Promise((waited) => setTimeout(waited, 300))
    expect(tab.written).toEqual([])
    fs.rmSync(path.join(registry, `${process.ppid}.json`))
    await tab.handedAllOver()
    expect(tab.written).toEqual([fromKoloft, passedOn, last])
    expect([...tab.writtenTo]).toEqual([socketOf(process.pid)])
  })

  const pushIt = message('koloft-s1-5', '(From the session "Lead", id lead:) push it', 'bypass')
  it.each([
    {
      when: 'claude stops taking them partway',
      over: { stopsAt: passedOn },
      records: allThree,
      written: [fromKoloft],
      handedOverAgain: SAID.slice(0, 1),
      lost: SAID.slice(1),
      why: 'the session did not take the message in time.'
    },
    {
      when: 'claude never shows where it takes messages, one of them having reached it by itself',
      over: { takesMessages: false },
      records: [...allThree, arrives(fromKoloft, 11)],
      written: [],
      handedOverAgain: [],
      lost: SAID.slice(1),
      why: 'Koloft could not find where that session takes messages.'
    },
    {
      when: 'one was sent with permissions its tab no longer runs with',
      over: {},
      records: [arrives(fromKoloft, 1), arrives(pushIt, 2), arrives(last, 3)],
      written: [fromKoloft, last],
      handedOverAgain: [SAID[0], SAID[2]],
      lost: ['(From the session "Lead", id lead:) push it'],
      why: 'it runs with other permissions now.'
    }
  ])(
    'reports each one it could not take, and none it took, when $when',
    async ({ over, records, written, handedOverAgain, lost, why }) => {
      writeTranscript(records)
      aClaudeRunsIt(process.pid, minutesPastNine(10))
      const tab = aTab(over)
      await tab.resumesIt()
      await tab.handedAllOver()
      expect(tab.lost).toEqual(lost.map((said) => ({ ...inTheTab(said), why })))
      expect(tab.written).toEqual(written)
      expect(tab.handedOverAgain).toEqual(handedOverAgain.map(inTheTab))
    }
  )

  it('takes those sent with other permissions too when it is the butler’s, whose claude takes every message', async () => {
    writeTranscript([arrives(fromKoloft, 1), arrives(pushIt, 2)])
    aClaudeRunsIt(process.pid, minutesPastNine(10))
    const tab = aTab()
    await tab.opensItAsTheButler()
    await tab.resumesIt()
    await tab.handedAllOver()
    expect(tab.written).toEqual([fromKoloft, pushIt])
    expect(tab.lost).toEqual([])
  })

  it('is not handed one already said to be lost when it is opened once more, only what waited since', async () => {
    writeTranscript(allThree)
    aClaudeRunsIt(process.pid, minutesPastNine(10))
    const setup: TabSetup = { takesMessages: false }
    const tab = aTab(setup)
    await tab.resumesIt()
    await tab.handedAllOver()
    expect(tab.lost).toHaveLength(3)
    tab.closes()

    writeTranscript([...allThree, arrives(later, 20)])
    aClaudeRunsIt(process.pid, minutesPastNine(30))
    setup.takesMessages = true
    await tab.resumesIt()
    await tab.handedAllOver()
    expect(tab.written).toEqual([later])
    expect(tab.lost).toHaveLength(3)
  })

  it('shows the owner an error when Koloft cannot read what waited, but none when claude takes no messages and nothing waited', async () => {
    writeTranscript([])
    aClaudeRunsIt(process.pid, minutesPastNine(10))
    const nothingWaited = aTab({ takesMessages: false })
    await nothingWaited.resumesIt()
    await nothingWaited.handedAllOver()
    expect(nothingWaited.errors).toEqual([])

    writeTranscript(allThree)
    fs.chmodSync(path.join(projects, '-work-repo', `${SID}.jsonl`), 0)
    const cannotRead = aTab()
    await cannotRead.resumesIt()
    await cannotRead.handedAllOver()
    expect(cannotRead.errors).toHaveLength(1)
  })
})
