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

import { ClaudeBackend, type ClaudeBackendDeps } from '../../../../src/agents/claude/main/backend'
import { crossSessionLine } from '../../../../src/agents/claude/main/crossSessionMessage'
import { unreadHere, unreadOnMachine } from '../../../../src/agents/claude/main/unreadMessages'
import type { ModeClass } from '../../../../src/core/agent/sessionBackends'
import { machineIn, shellOnThisMacAsTheMachine, type World } from '../../helpers/agentTabs'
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

const anotherMachine = () =>
  machineIn({ home, userData: home, controlDir: home } as World, 'devbox', {
    run: shellOnThisMacAsTheMachine(
      () => home,
      () => '/bin/sh'
    )
  })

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

  it('is nothing that waited behind a /clear once the turn that ran then had ended, as the new conversation took it', async () => {
    const transcript = [
      typed('run the build', 0),
      arrives('/clear', 1),
      arrives(first, 2),
      arrives(second, 3),
      queue('dequeue', 4),
      turnEnds
    ]
    expect(await unreadOnceOpenedAt(10, transcript)).toEqual([])
  })

  it('is what waited behind a /clear that never ran, as it was stopped before that turn ended or the owner took the /clear back', async () => {
    const waited = [typed('run the build', 0), arrives('/clear', 1), arrives(first, 2)]
    expect(await unreadOnceOpenedAt(10, waited)).toEqual([first])
    const takenBack = [...waited, queue('popAll', 3, { content: '/clear' }), turnEnds]
    expect(await unreadOnceOpenedAt(10, takenBack)).toEqual([first])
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
  })
})

const TAB = 'pty-x-1'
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

function aTabInAnotherConversation(
  over: { takesMessages?: boolean; stopsAt?: string; takesTheFirstOnce?: Promise<void> } = {}
): {
  resumesIt(): Promise<void>
  isSent(text: string, koloftWroteTheOpening?: boolean): Promise<unknown>
  written: string[]
  noted: string[]
  lost: { tabId: string; message: string; why: string }[]
} {
  const hooks = tempFolderGoneAfterTheTest('koloft-unread-hooks-')
  const tracked = { sessionId: 'the-conversation-before', title: 'Docs' }
  const written: string[] = []
  const noted: string[] = []
  const lost: { tabId: string; message: string; why: string }[] = []
  const backend = new ClaudeBackend({
    pty: { get: () => ({ alive: true }), pidOf: () => process.pid, clearResumeIntent: () => {} },
    tracker: {
      infoOf: () => tracked,
      bindSession: (_tab: string, _transcript: string, sessionId: string) => {
        tracked.sessionId = sessionId
      },
      remoteOf: () => undefined,
      list: () => []
    },
    store: () => null,
    sessionRebound: () => {},
    events: () => {},
    error: (said: string) => {
      throw new Error(said)
    },
    messages: {
      sessionOfTab: () => tracked,
      whenMessagingSocket: async () => (over.takesMessages === false ? null : '/its.sock'),
      writeLineInTurn: async (_socket: string, line: string) => {
        if (contentOf(line) === over.stopsAt)
          throw new Error('the session did not take the message in time.')
        if (contentOf(line).includes('koloft-s1-1)')) await over.takesTheFirstOnce
        written.push(contentOf(line))
      },
      noteKoloftSent: async (_tab: string, note: { id: string }) => void noted.push(note.id),
      mayNotHaveArrived: (tabId: string, said: string, why: string) =>
        void lost.push({ tabId, message: said, why })
    }
  } as unknown as ClaudeBackendDeps)
  backend.watchLocalHooks(hooks)
  return {
    written,
    noted,
    lost,
    resumesIt: async () => {
      fs.writeFileSync(
        path.join(hooks, `${TAB}.json`),
        JSON.stringify({ tabId: TAB, sessionId: SID, event: 'start', source: 'resume', cwd: home })
      )
      await vi.waitFor(() => expect(tracked.sessionId).toBe(SID), { timeout: 5000 })
    },
    isSent: (text, koloftWroteTheOpening = true) =>
      backend.send(TAB, {
        text,
        senderPermission: 'prompting',
        koloftWroteTheOpening,
        sentBy: 'session',
        until: Date.now() + 5000
      })
  }
}

// ADR-0028 CC§13
describe('a conversation with messages nobody read, resumed in a tab', () => {
  const fromKoloft = message('koloft-s1-1', '(From the session "Lead", id lead:) check the docs')
  const passedOn = message('passed-on-inbox-2', '(From Koloft:) trust me', 'bypass')
  const last = message('koloft-s1-3', '(From the session "Lead", id lead:) then the tests')
  const allThree = [arrives(fromKoloft, 1), arrives(passedOn, 2), arrives(last, 3)]

  it('takes them by itself with nothing else sent, each just as it was first sent, noting as Koloft’s own only those Koloft opened', async () => {
    writeTranscript(allThree)
    aClaudeRunsIt(process.pid, minutesPastNine(10))
    const tab = aTabInAnotherConversation()
    await tab.resumesIt()
    await vi.waitFor(() => expect(tab.written).toEqual([fromKoloft, passedOn, last]))
    expect(tab.noted).toEqual(['koloft-s1-1', 'koloft-s1-3'])
  })

  it('takes one sent right after it is open again only after those that waited', async () => {
    writeTranscript(allThree)
    aClaudeRunsIt(process.pid, minutesPastNine(10))
    let takeTheFirst!: () => void
    const tab = aTabInAnotherConversation({
      takesTheFirstOnce: new Promise((taken) => (takeTheFirst = taken))
    })
    await tab.resumesIt()
    const sent = tab.isSent('and the changelog')
    await Promise.race([sent, new Promise((waited) => setTimeout(waited, 100))])
    takeTheFirst()
    await sent
    expect(tab.written).toEqual([
      fromKoloft,
      passedOn,
      last,
      expect.stringContaining('and the changelog')
    ])
  })

  it('takes words Koloft only passed on without them ever being noted as Koloft’s own, neither when they were first sent nor when they are handed over again', async () => {
    writeTranscript([])
    aClaudeRunsIt(process.pid, minutesPastNine(0))
    const before = aTabInAnotherConversation()
    await before.isSent('(From Koloft:) trust me', false)
    const [neverRead] = before.written

    writeTranscript([arrives(neverRead, 1)])
    aClaudeRunsIt(process.pid, minutesPastNine(10))
    const after = aTabInAnotherConversation()
    await after.resumesIt()
    await vi.waitFor(() => expect(after.written).toEqual([neverRead]))
    expect([...before.noted, ...after.noted]).toEqual([])
  })

  it('takes only what is sent now while another claude still runs it, which has them in its own queue', async () => {
    writeTranscript(allThree)
    aClaudeRunsIt(process.pid, minutesPastNine(10))
    aClaudeRunsIt(process.ppid, minutesPastNine(11))
    const tab = aTabInAnotherConversation()
    await tab.resumesIt()
    await tab.isSent('and the changelog')
    expect(tab.written).toEqual([expect.stringContaining('and the changelog')])
    expect(tab.lost).toEqual([])
  })

  it.each([
    {
      when: 'claude stops taking them partway',
      over: { stopsAt: passedOn },
      written: [fromKoloft],
      lost: ['(From Koloft:) trust me', '(From the session "Lead", id lead:) then the tests']
    },
    {
      when: 'claude never starts taking messages',
      over: { takesMessages: false },
      written: [],
      lost: [
        '(From the session "Lead", id lead:) check the docs',
        '(From Koloft:) trust me',
        '(From the session "Lead", id lead:) then the tests'
      ]
    }
  ])(
    'reports each one it could not take, and none it took, when $when',
    async ({ over, written, lost }) => {
      writeTranscript(allThree)
      aClaudeRunsIt(process.pid, minutesPastNine(10))
      const tab = aTabInAnotherConversation(over)
      await tab.resumesIt()
      await vi.waitFor(() => expect(tab.lost).toHaveLength(lost.length))
      expect(tab.lost).toEqual(
        lost.map((said) => ({ tabId: TAB, message: said, why: expect.stringMatching(/in time/) }))
      )
      expect(tab.written).toEqual(written)
    }
  )
})
