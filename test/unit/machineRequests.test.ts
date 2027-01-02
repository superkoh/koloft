import { describe, it, expect, onTestFinished, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import { app } from 'electron'
import { folderGoneAfterTheFile, tempFolderGoneAfterTheTest } from './helpers/tempFolder'

vi.mock('electron', async () => {
  const nfs = await import('node:fs')
  const nos = await import('node:os')
  const npath = await import('node:path')
  const base = nfs.mkdtempSync(npath.join(nos.tmpdir(), 'koloft-machine-requests-'))
  return { app: { getPath: () => base, getName: () => 'koloft-dev', isPackaged: false } }
})

import { ClaudeBackend, type ClaudeBackendDeps } from '../../src/agents/claude/main/backend'
import { MachineRequests, type MachineRequestDeps } from '../../src/main/remote/machineRequests'
import { NOT_ITS_PASS, replyJson } from '../../src/main/agentRequests'
import { answered, refused } from '../../src/core/command'
import {
  dropPass,
  letSpeakFor,
  letTheTabItRanUnderSpeakFor,
  markStartedBeforeTabPasses,
  passOf,
  TAB_ID_ENV,
  TAB_PASS_ENV,
  takeBackPass
} from '../../src/main/tabPass'
import { markAttached } from '../../src/main/tabIds'
import { mirrorHookDir } from '../../src/main/remote/paths'
import type { RequestCallerState } from '../../src/main/host/machine'

folderGoneAfterTheFile(app.getPath('userData'))

const MACHINE_TABS = {
  'pty-a': { host: 'devbox', tmuxName: 'k-sa' },
  'pty-b': { host: 'devbox', tmuxName: 'k-sb' },
  'pty-c': { host: 'otherbox', tmuxName: 'k-sc' }
} as Record<string, { host: string; tmuxName: string }>

const CODEX_TABS = { 'pty-cx': 'devbox', 'pty-cy': 'otherbox', 'pty-cz': 'devbox' } as Record<
  string,
  string
>

const AGY_TABS = {
  'pty-g': { host: 'devbox', tmuxName: 'k-sg', alive: true },
  'pty-g-exited': { host: 'devbox', tmuxName: 'k-sg-exited', alive: false },
  'pty-h': { host: 'otherbox', tmuxName: 'k-sh', alive: true }
} as Record<string, { host: string; tmuxName: string; alive: boolean }>

const agyTabOfTmuxSession = (host: string, name: string): string | undefined =>
  Object.entries(AGY_TABS).find(([, t]) => t.host === host && t.tmuxName === name && t.alive)?.[0]

const WORKBENCH_SHELLS = {
  'pty-wa': { util: true, ownerTabId: 'pty-a' },
  'pty-wcx': { util: true, ownerTabId: 'pty-cx' },
  'pty-wgone': { util: true, ownerTabId: 'pty-gone' }
} as Record<string, { util: boolean; ownerTabId: string }>

interface FilesOnTheOpenLine {
  hooksWriteAs?: string
  sessionNote?: string
  ownerWords?: string
}

const onTheOpenLine = (file: string | undefined): string =>
  file === undefined ? '-' : Buffer.from(file).toString('base64')

function machineBackend(userData = tempFolderGoneAfterTheTest('koloft-machine-requests-')): {
  userData: string
  boundTo: Map<string, string>
  answeredFor: (string | undefined)[]
  sent: [string, string, string | null][]
  callerSeen: (RequestCallerState | undefined)[]
  callerChecks: string[]
  callerNow: Map<string, RequestCallerState>
  pagesShown: [string | undefined, string][]
  ageThere: Map<string, number>
  ageChecks: string[]
  notBackYet: Set<string>
  askedWhoRanThere: [string, string][]
  theMachineSaysWhoRanThere(says: (tabId: string) => Promise<void>): void
  waits: (() => boolean)[]
  release(): void
  drop(name: string, body: unknown): void
  dropText(name: string, text: string): void
  sessionsOfOtherAgents: Map<string, string>
  ownerWordsHeldAtEachAnswer: Record<string, string>[]
  openLineSays(name: string, body: unknown, files?: FilesOnTheOpenLine): void
  openLineTakesBack(name: string): void
  openLineEnds(): void
} {
  const boundTo = new Map(Object.keys(MACHINE_TABS).map((id) => [id, `sid-of-${id}`]))
  const sessionsOfOtherAgents = new Map([
    ['pty-cx', 'codex:devbox:sid-cx'],
    ['pty-g', 'agy:devbox:sid-g']
  ])
  const answeredFor: (string | undefined)[] = []
  const ownerWordsHeldAtEachAnswer: Record<string, string>[] = []
  const sent: [string, string, string | null][] = []
  const notBackYet = new Set<string>()
  const askedWhoRanThere: [string, string][] = []
  let saysWhoRanThere = async (_tabId: string): Promise<void> => {}
  const pty = {
    get: (id: string) =>
      notBackYet.has(id)
        ? undefined
        : (WORKBENCH_SHELLS[id] ??
          (MACHINE_TABS[id] || CODEX_TABS[id]
            ? { alive: true }
            : AGY_TABS[id] && { alive: AGY_TABS[id].alive })),
    clearResumeIntent: () => {}
  }
  const remoteTargets = (): { host: string; paths: string[] }[] => [{ host: 'devbox', paths: [] }]
  const backend = new ClaudeBackend({
    pty,
    tracker: {
      infoOf: (id: string) => (boundTo.has(id) ? { sessionId: boundTo.get(id) } : undefined),
      bindSession: (id: string, _transcript: string, sid: string) => void boundTo.set(id, sid),
      remoteOf: (id: string) => MACHINE_TABS[id],
      setRemoteTmuxName: () => {},
      list: () => Object.keys(MACHINE_TABS).map((tabId) => ({ tabId, alive: true }))
    },
    remoteTargets,
    sessionRebound: () => {},
    store: () => ({
      onSessionStart: () => {},
      onSessionBound: () => {},
      dropOwnership: () => {}
    }),
    userData: () => userData,
    events: () => {}
  } as unknown as ClaudeBackendDeps)
  const callerSeen: (RequestCallerState | undefined)[] = []
  const callerChecks: string[] = []
  const callerNow = new Map<string, RequestCallerState>()
  const pagesShown: [string | undefined, string][] = []
  const ageThere = new Map<string, number>()
  const ageChecks: string[] = []
  const mirrorDir = mirrorHookDir(userData, 'devbox')
  const copiedByAnEarlierKoloft = fs.existsSync(mirrorDir) ? fs.readdirSync(mirrorDir) : []
  const waits: (() => boolean)[] = []
  let release = (): void => {}
  const held = new Promise<void>((r) => (release = r))
  const requests = new MachineRequests({
    pty,
    agentReply: async (tabId: string | undefined, raw: unknown, stillWaiting?: () => boolean) => {
      answeredFor.push(tabId)
      const [verb, page] = (raw as { argv: string[] }).argv
      if (verb === 'open') pagesShown.push([tabId, page])
      ownerWordsHeldAtEachAnswer.push(
        Object.fromEntries(
          fs
            .readdirSync(mirrorDir)
            .filter((name) => name.endsWith('.said'))
            .map((name) => [name, fs.readFileSync(path.join(mirrorDir, name), 'utf8')])
        )
      )
      if (stillWaiting) {
        waits.push(stillWaiting)
        await held
      }
      return answered(`for ${tabId}`)
    },
    hosts: {
      machine: (host: string) => ({
        answerRequest: async (id: string, reply: string | null) =>
          void sent.push([host, id, reply]),
        requestCallerWaits: async (id: string) => {
          callerChecks.push(id)
          return callerNow.get(id) ?? callerSeen.shift()
        },
        requestAgeMs: async (id: string) => {
          ageChecks.push(id)
          return ageThere.get(id)
        },
        tmux: {
          speakForWhoRanThere: async (tabId: string, tmux: string) => {
            askedWhoRanThere.push([tabId, tmux])
            await saysWhoRanThere(tabId)
          }
        }
      })
    },
    remoteTargets,
    userData: () => userData,
    sessionIdOf: (id: string) => boundTo.get(id) ?? sessionsOfOtherAgents.get(id),
    machineOfTab: (id: string) => MACHINE_TABS[id]?.host ?? CODEX_TABS[id] ?? AGY_TABS[id]?.host,
    cameToTheMirrorThisRun: (host: string, file: string) =>
      path.dirname(file) === mirrorHookDir(userData, host) &&
      !copiedByAnEarlierKoloft.includes(path.basename(file)),
    tabOfTmuxSession: (host: string, name: string) =>
      backend.tabOfTmuxSession(host, name) ?? agyTabOfTmuxSession(host, name)
  } as unknown as MachineRequestDeps)
  backend.watchRemoteHookMirrors()
  requests.watchRemoteHookMirrors()
  return {
    userData,
    boundTo,
    answeredFor,
    sent,
    callerSeen,
    callerChecks,
    callerNow,
    pagesShown,
    ageThere,
    ageChecks,
    notBackYet,
    askedWhoRanThere,
    theMachineSaysWhoRanThere: (says) => void (saysWhoRanThere = says),
    waits,
    release,
    drop: (name, body) => fs.writeFileSync(path.join(mirrorDir, name), JSON.stringify(body)),
    dropText: (name, text) => fs.writeFileSync(path.join(mirrorDir, name), text),
    sessionsOfOtherAgents,
    ownerWordsHeldAtEachAnswer,
    openLineSays: (name, body, files = {}) => {
      const hooksWriteAs = files.hooksWriteAs ?? (body as { tabId: string }).tabId
      const said = [JSON.stringify(body), files.sessionNote, files.ownerWords].map(onTheOpenLine)
      requests.bellSaid('devbox', ['request', name, hooksWriteAs, ...said].join(' '))
    },
    openLineTakesBack: (name) => requests.bellSaid('devbox', `request-taken-back ${name}`),
    openLineEnds: () => requests.bellSilent('devbox')
  }
}

const A_FEW_MIRROR_PULLS_MS = 1500
const A_COPY_THAT_ARRIVES_SOON_MS = 500
const LONGER_THAN_THE_OPEN_LINE_GIVES_A_COPY_MS = 3000
const A_FEW_SECONDS_MS = 5000
const request = (tabId: string, tmux: string, pass: string | null = passOf(tabId)): unknown => ({
  tabId,
  tmux,
  pass,
  argv: ['help'],
  cwd: '/'
})
const keyless = (tabId: string, tmux: string): unknown => request(tabId, tmux, null)
const waitingCommand = (tabId: string, tmux: string, pass?: string): unknown => ({
  ...(request(tabId, tmux, pass) as object),
  pid: 77
})
const plainOpen = (page: string, tabId: string, tmux: string, pass?: string): unknown => ({
  ...(waitingCommand(tabId, tmux, pass) as object),
  argv: ['open', page],
  reply: false
})
const NO_SESSION_ID_UNTIL_ITS_FIRST_HOOK = ''
const TABS_OF_EACH_AGENT = ['pty-a', 'pty-cx', 'pty-g']
const PASS_BEFORE_THE_RESTART = 'a'.repeat(64)
const beforeTheRestart = (tabId: string): string => `${tabId}-before-the-restart`
const commandFromBeforeTheRestart = (
  tabId: string,
  tmux: string,
  pass = PASS_BEFORE_THE_RESTART
): unknown => waitingCommand(beforeTheRestart(tabId), tmux, pass)
const plainOpenFromBeforeTheRestart = (
  page: string,
  tabId: string,
  tmux: string,
  pass = PASS_BEFORE_THE_RESTART
): unknown => plainOpen(page, beforeTheRestart(tabId), tmux, pass)
const A_MINUTE_MS = 60_000
const JUST_UNDER_2_MINUTES_MS = 110_000
const JUST_OVER_2_MINUTES_MS = 130_000
function theClockIsAheadBy(ms: number): void {
  vi.restoreAllMocks()
  const now = Date.now
  vi.spyOn(Date, 'now').mockImplementation(() => now() + ms)
  onTestFinished(() => void vi.restoreAllMocks())
}
function theTabCountsAsTheOneBeforeTheRestart(tabId: string): void {
  letTheTabItRanUnderSpeakFor(
    [`${TAB_ID_ENV}=${beforeTheRestart(tabId)}`, `${TAB_PASS_ENV}=${PASS_BEFORE_THE_RESTART}`],
    tabId
  )
  const itsOwnPass = passOf(tabId)
  onTestFinished(() => {
    dropPass(tabId)
    takeBackPass(tabId, itsOwnPass)
  })
}
const eachTabIsBackUnderANewId = (): void =>
  TABS_OF_EACH_AGENT.forEach(theTabCountsAsTheOneBeforeTheRestart)

describe('koloft requests from a session on a remote machine', () => {
  // PLATFORM§34
  it('answers a request the hook mirror brings back once on the machine, though every pull writes it again, and never rebinds the tab it names', async () => {
    const m = machineBackend()
    m.drop('req-r1.json', request('pty-a', 'k-sa'))
    m.drop('res-r0.json', { exit: 0, text: 'an answer the mirror pulled back' })
    await vi.waitFor(() => expect(m.sent).toHaveLength(1), { timeout: 5000 })
    for (let i = 0; i < 3; i++) {
      await new Promise((r) => setTimeout(r, A_FEW_MIRROR_PULLS_MS / 3))
      m.drop('req-r1.json', request('pty-a', 'k-sa'))
    }
    m.drop('pty-b.json', { tabId: 'pty-b', event: 'start', source: 'clear', sessionId: 'sid-new' })
    await vi.waitFor(() => expect(m.boundTo.get('pty-b')).toBe('sid-new'), { timeout: 5000 })

    expect(m.sent).toEqual([['devbox', 'r1', replyJson(answered('for pty-a'))]])
    expect(m.boundTo.get('pty-a')).toBe('sid-of-pty-a')
  })

  const startOf = (tabId: string, sessionId: string): object => ({
    tabId,
    event: 'start',
    source: 'clear',
    sessionId
  })
  const startNote = (tabId: string, sessionId: string): string =>
    JSON.stringify(startOf(tabId, sessionId))

  it('answers a request only the open line to the machine brought, from a Claude Code tab whose session Koloft knows and from a Codex tab, an Antigravity tab and a Workbench shell of the Codex tab, which leave no note of a session, within a few seconds, and not again when that line says it again or a copy brings it after', async () => {
    const m = machineBackend()
    const asked: [string, unknown, FilesOnTheOpenLine?][] = [
      [
        'req-l1.json',
        request('pty-a', 'k-sa'),
        { sessionNote: startNote('pty-a', 'sid-of-pty-a') }
      ],
      ['req-l2.json', request('pty-cx', '')],
      ['req-l3.json', request('pty-g', 'k-sg')],
      ['req-l4.json', request('pty-wcx', '')]
    ]
    for (const said of asked) m.openLineSays(...said)
    await vi.waitFor(() => expect(m.sent).toHaveLength(4), { timeout: A_FEW_SECONDS_MS })
    for (const said of asked) {
      m.openLineSays(...said)
      m.drop(said[0], said[1])
    }
    await new Promise((r) => setTimeout(r, LONGER_THAN_THE_OPEN_LINE_GIVES_A_COPY_MS))

    expect([...m.sent].sort()).toEqual([
      ['devbox', 'l1', replyJson(answered('for pty-a'))],
      ['devbox', 'l2', replyJson(answered('for pty-cx'))],
      ['devbox', 'l3', replyJson(answered('for pty-g'))],
      ['devbox', 'l4', replyJson(answered('for pty-cx'))]
    ])
    expect([...m.answeredFor].sort()).toEqual(['pty-a', 'pty-cx', 'pty-cx', 'pty-g'])
  }, 15_000)

  it('carries out no request whose command stopped before Koloft acted, whether the open line says so later or in one burst with the request, and none said before that line ended', async () => {
    const m = machineBackend()
    m.openLineSays('req-ended.json', request('pty-a', 'k-sa'))
    m.openLineEnds()
    m.openLineSays('req-later.json', request('pty-a', 'k-sa'))
    m.openLineSays('req-burst.json', request('pty-a', 'k-sa'))
    m.openLineTakesBack('req-burst.json')
    await new Promise((r) => setTimeout(r, A_COPY_THAT_ARRIVES_SOON_MS))
    m.openLineTakesBack('req-later.json')
    m.openLineSays('req-waits.json', request('pty-cx', ''))
    await vi.waitFor(() => expect(m.sent).not.toEqual([]), { timeout: A_FEW_SECONDS_MS })

    expect(m.sent).toEqual([['devbox', 'waits', replyJson(answered('for pty-cx'))]])
    expect(m.answeredFor).toEqual(['pty-cx'])
  }, 15_000)

  it('a request the open line brought from a tab that just started a session Koloft does not know yet, as right after a /clear, waits, and is carried out once Koloft knows that session, unless its command stopped meanwhile', async () => {
    const m = machineBackend()
    const afterClear = { sessionNote: startNote('pty-b', 'sid-after-clear') }
    m.openLineSays('req-stopped.json', request('pty-b', 'k-sb'), afterClear)
    m.openLineSays('req-waits.json', request('pty-b', 'k-sb'), afterClear)
    await new Promise((r) => setTimeout(r, LONGER_THAN_THE_OPEN_LINE_GIVES_A_COPY_MS))
    expect(m.answeredFor).toEqual([])

    m.openLineTakesBack('req-stopped.json')
    m.boundTo.set('pty-b', 'sid-after-clear')
    await vi.waitFor(() => expect(m.sent).not.toEqual([]), { timeout: A_FEW_SECONDS_MS })
    expect(m.sent).toEqual([['devbox', 'waits', replyJson(answered('for pty-b'))]])
    expect(m.answeredFor).toEqual(['pty-b'])
  }, 15_000)

  it('a request the open line brought from a new Codex or Antigravity tab, or from a Workbench shell of one, waits while Koloft has no session for that tab yet and is carried out once it has, while one with a wrong pass is refused without that wait', async () => {
    const m = machineBackend()
    const sessions = [...m.sessionsOfOtherAgents]
    m.sessionsOfOtherAgents.clear()
    m.openLineSays('req-n1.json', request('pty-cx', ''))
    m.openLineSays('req-n2.json', request('pty-g', 'k-sg'))
    m.openLineSays('req-n3.json', request('pty-wcx', ''))
    m.openLineSays('req-n4.json', request('pty-cx', '', 'not-its-pass'))
    await new Promise((r) => setTimeout(r, LONGER_THAN_THE_OPEN_LINE_GIVES_A_COPY_MS))
    expect(m.sent).toEqual([['devbox', 'n4', replyJson(refused(NOT_ITS_PASS))]])

    for (const [tabId, sessionId] of sessions) m.sessionsOfOtherAgents.set(tabId, sessionId)
    await vi.waitFor(() => expect(m.sent).toHaveLength(4), { timeout: A_FEW_SECONDS_MS })
    expect(m.sent.slice(1)).toEqual([
      ['devbox', 'n1', replyJson(answered('for pty-cx'))],
      ['devbox', 'n2', replyJson(answered('for pty-g'))],
      ['devbox', 'n3', replyJson(answered('for pty-cx'))]
    ])
  }, 15_000)

  it('a request the open line brought from a tab whose conversation moved to a new id, which leaves its start note naming the old one for good, is carried out, as Koloft has already copied that very note', async () => {
    const m = machineBackend()
    m.drop('pty-a.json', startOf('pty-a', 'sid-old'))
    await vi.waitFor(() => expect(m.boundTo.get('pty-a')).toBe('sid-old'), { timeout: 5000 })
    m.boundTo.set('pty-a', 'sid-moved')
    m.openLineSays('req-m1.json', request('pty-a', 'k-sa'), {
      sessionNote: startNote('pty-a', 'sid-old')
    })
    await vi.waitFor(() => expect(m.sent).toHaveLength(1), { timeout: A_FEW_SECONDS_MS })
    expect(m.sent).toEqual([['devbox', 'm1', replyJson(answered('for pty-a'))]])
    expect(m.boundTo.get('pty-a')).toBe('sid-moved')
  }, 15_000)

  it('a request the open line brought from a tab attached again after a Koloft restart is held against the note its hooks still write under the tab that started its session, and waits until that very note is copied', async () => {
    const m = machineBackend()
    m.openLineSays('req-s1.json', request('pty-a', 'k-sa'), {
      hooksWriteAs: 'pty-first',
      sessionNote: startNote('pty-first', 'sid-new')
    })
    m.drop('pty-first.json', startOf('pty-first', 'sid-before'))
    await new Promise((r) => setTimeout(r, LONGER_THAN_THE_OPEN_LINE_GIVES_A_COPY_MS))
    expect(m.answeredFor).toEqual([])

    m.drop('pty-first.json', startOf('pty-first', 'sid-new'))
    await vi.waitFor(() => expect(m.sent).toHaveLength(1), { timeout: A_FEW_SECONDS_MS })
    expect(m.sent).toEqual([['devbox', 's1', replyJson(answered('for pty-a'))]])
  }, 15_000)

  it('the owner’s last words the open line brought with a request are in Koloft’s copy, over the older ones, by the time the request is carried out', async () => {
    const m = machineBackend()
    const newest = 'the newest words\nof the owner, 日本 ✓'
    m.dropText('pty-first.said', 'older words')
    m.openLineSays('req-w1.json', request('pty-a', 'k-sa'), {
      hooksWriteAs: 'pty-first',
      ownerWords: newest
    })
    await vi.waitFor(() => expect(m.sent).toHaveLength(1), { timeout: A_FEW_SECONDS_MS })
    expect(m.ownerWordsHeldAtEachAnswer).toEqual([{ 'pty-first.said': newest }])
  }, 15_000)

  it('a request the open line brought waits a moment for the copy, which answers it when it arrives soon, and the line then does not answer it again', async () => {
    const m = machineBackend()
    m.openLineSays('req-l4.json', request('pty-a', 'k-sa'))
    await new Promise((r) => setTimeout(r, A_COPY_THAT_ARRIVES_SOON_MS))
    expect(m.answeredFor).toEqual([])
    m.drop('req-l4.json', request('pty-a', 'k-sa'))
    await vi.waitFor(() => expect(m.sent).toHaveLength(1), { timeout: A_FEW_SECONDS_MS })
    await new Promise((r) => setTimeout(r, LONGER_THAN_THE_OPEN_LINE_GIVES_A_COPY_MS))

    expect(m.sent).toEqual([['devbox', 'l4', replyJson(answered('for pty-a'))]])
    expect(m.answeredFor).toEqual(['pty-a'])
  }, 15_000)

  it('a request the copy brings before Koloft has its tab back, from a Claude Code, a Codex and an Antigravity tab, is answered once the tab is back under a new id and pass, one time only, and one with a wrong pass is then refused', async () => {
    const m = machineBackend()
    m.release()
    for (const id of ['e1', 'e2', 'e3', 'e4']) m.callerNow.set(id, 'runs')
    m.drop('req-e1.json', commandFromBeforeTheRestart('pty-a', 'k-sa'))
    m.drop('req-e2.json', commandFromBeforeTheRestart('pty-cx', ''))
    m.drop('req-e3.json', commandFromBeforeTheRestart('pty-g', 'k-sg'))
    m.drop('req-e4.json', commandFromBeforeTheRestart('pty-cx', '', 'not-its-pass'))
    await new Promise((r) => setTimeout(r, A_FEW_MIRROR_PULLS_MS))
    expect(m.sent).toEqual([])

    eachTabIsBackUnderANewId()
    await vi.waitFor(() => expect(m.sent).toHaveLength(4), { timeout: A_FEW_SECONDS_MS })
    await new Promise((r) => setTimeout(r, A_FEW_MIRROR_PULLS_MS))
    expect([...m.sent].sort()).toEqual([
      ['devbox', 'e1', replyJson(answered('for pty-a'))],
      ['devbox', 'e2', replyJson(answered('for pty-cx'))],
      ['devbox', 'e3', replyJson(answered('for pty-g'))],
      ['devbox', 'e4', replyJson(refused(NOT_ITS_PASS))]
    ])
    expect([...m.answeredFor].sort()).toEqual(TABS_OF_EACH_AGENT)
  }, 15_000)

  it('a request the copy brings from a Claude Code, a Codex and an Antigravity tab that attached to a session that ran on, but whose session Koloft does not know yet, waits until it does, a plain open’s too, instead of being told that Koloft does not know the session', async () => {
    const m = machineBackend()
    m.release()
    const sessions = [...m.sessionsOfOtherAgents]
    m.sessionsOfOtherAgents.clear()
    m.boundTo.set('pty-a', NO_SESSION_ID_UNTIL_ITS_FIRST_HOOK)
    for (const tabId of TABS_OF_EACH_AGENT) {
      markAttached(tabId, true)
      onTestFinished(() => markAttached(tabId, false))
    }
    for (const id of ['s1', 's2', 's3']) m.callerNow.set(id, 'runs')
    m.drop('req-s1.json', waitingCommand('pty-a', 'k-sa'))
    m.drop('req-s2.json', waitingCommand('pty-cx', ''))
    m.drop('req-s3.json', waitingCommand('pty-g', 'k-sg'))
    m.ageThere.set('s4', 0)
    m.drop('req-s4.json', plainOpen('page.md', 'pty-cx', ''))
    await new Promise((r) => setTimeout(r, A_FEW_MIRROR_PULLS_MS))
    expect(m.answeredFor).toEqual([])

    m.boundTo.set('pty-a', 'sid-of-pty-a')
    for (const [tabId, sessionId] of sessions) m.sessionsOfOtherAgents.set(tabId, sessionId)
    await vi.waitFor(() => expect(m.sent).toHaveLength(4), { timeout: A_FEW_SECONDS_MS })
    expect([...m.answeredFor].sort()).toEqual(['pty-a', 'pty-cx', 'pty-cx', 'pty-g'])
    expect(m.pagesShown).toEqual([['pty-cx', 'page.md']])
  }, 15_000)

  it('a request the copy brings from a new tab of each agent, or from a Workbench shell of one, is answered at once though Koloft knows no session of it yet', async () => {
    const m = machineBackend()
    m.release()
    m.sessionsOfOtherAgents.clear()
    m.boundTo.set('pty-a', NO_SESSION_ID_UNTIL_ITS_FIRST_HOOK)
    m.drop('req-t1.json', waitingCommand('pty-a', 'k-sa'))
    m.drop('req-t2.json', waitingCommand('pty-cx', ''))
    m.drop('req-t3.json', waitingCommand('pty-g', 'k-sg'))
    m.drop('req-t4.json', waitingCommand('pty-wcx', ''))
    await vi.waitFor(() => expect(m.sent).toHaveLength(4), { timeout: A_FEW_SECONDS_MS })
    expect([...m.answeredFor].sort()).toEqual(['pty-a', 'pty-cx', 'pty-cx', 'pty-g'])
  })

  it('of the requests that name the id a tab had before Koloft restarted, and that Koloft first sees once that tab is back, one from a tmux session is carried out only if the machine says its command still waits, and taken away there if it was killed, and one a running Codex server sent, which names that id for good, without asking', async () => {
    const m = machineBackend()
    m.release()
    eachTabIsBackUnderANewId()
    for (const id of ['killed-1', 'killed-2']) m.callerNow.set(id, 'gone')
    m.callerNow.set('waits', 'runs')
    m.drop('req-killed-1.json', commandFromBeforeTheRestart('pty-a', 'k-sa'))
    m.drop('req-killed-2.json', commandFromBeforeTheRestart('pty-g', 'k-sg'))
    m.drop('req-waits.json', commandFromBeforeTheRestart('pty-a', 'k-sa'))
    m.drop('req-server.json', commandFromBeforeTheRestart('pty-cx', ''))
    await vi.waitFor(() => expect(m.sent).toHaveLength(4), { timeout: A_FEW_SECONDS_MS })
    await new Promise((r) => setTimeout(r, A_FEW_MIRROR_PULLS_MS))
    expect([...m.sent].sort()).toEqual([
      ['devbox', 'killed-1', null],
      ['devbox', 'killed-2', null],
      ['devbox', 'server', replyJson(answered('for pty-cx'))],
      ['devbox', 'waits', replyJson(answered('for pty-a'))]
    ])
    expect([...m.answeredFor].sort()).toEqual(['pty-a', 'pty-cx'])
    expect([...m.callerChecks].sort()).toEqual(['killed-1', 'killed-2', 'waits'])
  }, 15_000)

  it('of the requests the copy brought before Koloft had their tab back, none is carried out whose command stopped meanwhile, be its request gone from the machine or left there by a kill, which is then taken away, while one the machine could not be asked about is asked about again and then answered', async () => {
    const m = machineBackend()
    m.release()
    m.notBackYet.add('pty-a')
    m.callerNow.set('stopped', 'request-gone')
    m.callerNow.set('killed', 'gone')
    for (const id of ['stopped', 'killed', 'link-down'])
      m.drop(`req-${id}.json`, waitingCommand('pty-a', 'k-sa'))
    await new Promise((r) => setTimeout(r, A_FEW_MIRROR_PULLS_MS))
    m.notBackYet.clear()
    await vi.waitFor(
      () => expect([...new Set(m.callerChecks)].sort()).toEqual(['killed', 'link-down', 'stopped']),
      { timeout: A_FEW_SECONDS_MS }
    )
    expect(m.answeredFor).toEqual([])

    m.callerNow.set('link-down', 'runs')
    await vi.waitFor(() => expect(m.sent).toHaveLength(2), { timeout: A_FEW_SECONDS_MS })
    await new Promise((r) => setTimeout(r, A_FEW_MIRROR_PULLS_MS))
    expect(m.sent).toEqual([
      ['devbox', 'killed', null],
      ['devbox', 'link-down', replyJson(answered('for pty-a'))]
    ])
    expect(m.answeredFor).toEqual(['pty-a'])
  }, 15_000)

  it('a request the open line brings before Koloft has its tab back, from a Claude Code, a Codex and an Antigravity tab, is answered once the tab is back under a new id and pass, one time only, but not one whose command stopped meanwhile, nor one from a tab of another Koloft', async () => {
    const m = machineBackend()
    m.release()
    for (const id of ['b1', 'b2', 'b3']) m.callerNow.set(id, 'runs')
    m.callerNow.set('stopped', 'request-gone')
    m.openLineSays('req-b1.json', commandFromBeforeTheRestart('pty-a', 'k-sa'))
    m.openLineSays('req-b2.json', commandFromBeforeTheRestart('pty-cx', ''))
    m.openLineSays('req-b3.json', commandFromBeforeTheRestart('pty-g', 'k-sg'))
    m.openLineSays('req-stopped.json', commandFromBeforeTheRestart('pty-a', 'k-sa'))
    m.openLineSays('req-another.json', waitingCommand('pty-gone', 'k-gone'))
    await new Promise((r) => setTimeout(r, LONGER_THAN_THE_OPEN_LINE_GIVES_A_COPY_MS))
    expect(m.sent).toEqual([])

    m.openLineTakesBack('req-stopped.json')
    eachTabIsBackUnderANewId()
    await vi.waitFor(() => expect(m.sent).toHaveLength(3), { timeout: A_FEW_SECONDS_MS })
    await new Promise((r) => setTimeout(r, LONGER_THAN_THE_OPEN_LINE_GIVES_A_COPY_MS))
    expect([...m.sent].sort()).toEqual([
      ['devbox', 'b1', replyJson(answered('for pty-a'))],
      ['devbox', 'b2', replyJson(answered('for pty-cx'))],
      ['devbox', 'b3', replyJson(answered('for pty-g'))]
    ])
    expect([...m.answeredFor].sort()).toEqual(TABS_OF_EACH_AGENT)
  }, 15_000)

  // ADR-0052
  it('a request the copy or the open line brings from the tmux session of a Claude Code or Antigravity tab that Koloft started anew, not knowing that session still ran, is answered one time, once the machine can say which id and pass that session ran under, however often it could not before, also when Koloft has found by then that the tab joined a running session; a plain open from there shows its page too; a wrong pass is then refused, and a killed command is not carried out', async () => {
    const m = machineBackend()
    m.release()
    markAttached('pty-b', true)
    onTestFinished(() => markAttached('pty-b', false))
    for (const id of ['copied', 'line', 'wrong', 'joined']) m.callerNow.set(id, 'runs')
    m.callerNow.set('killed', 'gone')
    let theScriptGotThere = false
    m.theMachineSaysWhoRanThere(async (tabId) => {
      if (theScriptGotThere) theTabCountsAsTheOneBeforeTheRestart(tabId)
    })
    m.drop('req-copied.json', commandFromBeforeTheRestart('pty-a', 'k-sa'))
    m.drop('req-wrong.json', commandFromBeforeTheRestart('pty-a', 'k-sa', 'not-its-pass'))
    m.drop('req-killed.json', commandFromBeforeTheRestart('pty-a', 'k-sa'))
    m.drop('req-joined.json', commandFromBeforeTheRestart('pty-b', 'k-sb'))
    m.ageThere.set('page', 0)
    m.drop('req-page.json', plainOpenFromBeforeTheRestart('page.md', 'pty-a', 'k-sa'))
    m.openLineSays('req-line.json', commandFromBeforeTheRestart('pty-g', 'k-sg'))
    await new Promise((r) => setTimeout(r, LONGER_THAN_THE_OPEN_LINE_GIVES_A_COPY_MS))
    expect(m.sent).toEqual([])
    expect([...new Set(m.askedWhoRanThere.map(String))].sort()).toEqual([
      'pty-a,k-sa',
      'pty-b,k-sb',
      'pty-g,k-sg'
    ])

    theScriptGotThere = true
    await vi.waitFor(() => expect(m.sent).toHaveLength(6), { timeout: A_FEW_SECONDS_MS })
    await new Promise((r) => setTimeout(r, LONGER_THAN_THE_OPEN_LINE_GIVES_A_COPY_MS))
    expect([...m.sent].sort()).toEqual([
      ['devbox', 'copied', replyJson(answered('for pty-a'))],
      ['devbox', 'joined', replyJson(answered('for pty-b'))],
      ['devbox', 'killed', null],
      ['devbox', 'line', replyJson(answered('for pty-g'))],
      ['devbox', 'page', null],
      ['devbox', 'wrong', replyJson(refused(NOT_ITS_PASS))]
    ])
    expect([...m.answeredFor].sort()).toEqual(['pty-a', 'pty-a', 'pty-b', 'pty-g'])
    expect(m.pagesShown).toEqual([['pty-a', 'page.md']])
  }, 20_000)

  it('a request the open line brought before Koloft had its tab back is only taken away there when its command was killed meanwhile, which says nothing on the line, and carried out when its command runs in a process-id namespace of its own', async () => {
    const m = machineBackend()
    m.release()
    m.notBackYet.add('pty-a')
    m.callerNow.set('killed', 'gone')
    m.callerNow.set('waits', 'runs-in-a-namespace')
    for (const id of ['killed', 'waits'])
      m.openLineSays(`req-${id}.json`, waitingCommand('pty-a', 'k-sa'))
    await new Promise((r) => setTimeout(r, LONGER_THAN_THE_OPEN_LINE_GIVES_A_COPY_MS))
    m.notBackYet.clear()
    await vi.waitFor(() => expect(m.sent.map(([, id]) => id)).toContain('waits'), {
      timeout: A_FEW_SECONDS_MS
    })
    await new Promise((r) => setTimeout(r, A_FEW_MIRROR_PULLS_MS))
    expect([...m.sent].sort()).toEqual([
      ['devbox', 'killed', null],
      ['devbox', 'waits', replyJson(answered('for pty-a'))]
    ])
    expect(m.answeredFor).toEqual(['pty-a'])
  }, 15_000)

  it('a request the open line brought is answered even when Koloft’s copy of the machine’s folder cannot be written', async () => {
    const m = machineBackend()
    const listeners = process.listeners('uncaughtException')
    process.removeAllListeners('uncaughtException').on('uncaughtException', () => {})
    const copy = mirrorHookDir(m.userData, 'devbox')
    fs.chmodSync(copy, 0o555)
    onTestFinished(() => {
      fs.chmodSync(copy, 0o755)
      process.removeAllListeners('uncaughtException')
      for (const listener of listeners) process.on('uncaughtException', listener)
    })
    m.openLineSays('req-full.json', request('pty-a', 'k-sa'))
    await vi.waitFor(() => expect(m.sent).toHaveLength(1), { timeout: A_FEW_SECONDS_MS })
    expect(m.sent).toEqual([['devbox', 'full', replyJson(answered('for pty-a'))]])
  })

  it('a request that the copy or the open line brought to the Koloft that ran before is not carried out again by the next one, though both still show it, while a new one from the same tab is', async () => {
    const before = machineBackend()
    before.drop('req-old-copy.json', request('pty-a', 'k-sa'))
    before.openLineSays('req-old-line.json', request('pty-a', 'k-sa'))
    await vi.waitFor(() => expect(before.sent).toHaveLength(2), { timeout: A_FEW_SECONDS_MS })
    before.openLineEnds()

    const next = machineBackend(before.userData)
    next.drop('req-old-copy.json', request('pty-a', 'k-sa'))
    for (const id of ['old-copy', 'old-line', 'new'])
      next.openLineSays(`req-${id}.json`, request('pty-a', 'k-sa'))
    await vi.waitFor(() => expect(next.sent.map(([, id]) => id)).toContain('new'), {
      timeout: A_FEW_SECONDS_MS
    })
    await new Promise((r) => setTimeout(r, A_FEW_MIRROR_PULLS_MS))
    expect(next.sent).toEqual([['devbox', 'new', replyJson(answered('for pty-a'))]])
    expect(next.answeredFor).toEqual(['pty-a'])
  }, 15_000)

  async function readsWhileTheOwnerIsAsked(
    seen: (RequestCallerState | undefined)[],
    from: unknown = request('pty-a', 'k-sa')
  ): Promise<{ read: boolean[]; sent: [string, string, string | null][]; checks: string[] }> {
    const m = machineBackend()
    m.callerSeen.push(...seen)
    m.drop('req-r11.json', { ...(from as object), pid: 77 })
    await vi.waitFor(() => expect(m.waits).toHaveLength(1), { timeout: 5000 })
    const read: boolean[] = []
    for (let i = 0; i <= seen.length; i++) {
      read.push(m.waits[0]())
      await new Promise((r) => setTimeout(r, 0))
    }
    m.release()
    await vi.waitFor(() => expect(m.sent).toHaveLength(1), { timeout: 5000 })
    return { read, sent: m.sent, checks: m.callerChecks }
  }

  it.each([
    ['a Claude Code tab', request('pty-a', 'k-sa')],
    ['a Codex tab', request('pty-cx', '')],
    ['an Antigravity tab', request('pty-g', 'k-sg')]
  ])(
    'asks the machine whether the koloft command of %s there still waits while its answer waits on the owner, and takes the answer away once it stopped',
    async (_tab, from) => {
      const { read, sent, checks } = await readsWhileTheOwnerIsAsked(['runs', 'gone'], from)
      expect(read).toEqual([true, true, false])
      expect(sent).toEqual([['devbox', 'r11', null]])
      expect(checks).toContain('r11')
    }
  )

  it('reads a koloft command on the machine as no longer waiting once its pid, first seen running koloft, is gone; a pid never seen running koloft, or only found in another pid namespace, or a broken link keeps it waiting; once it stopped, its answer is taken away instead of written', async () => {
    const { read, sent } = await readsWhileTheOwnerIsAsked([
      'gone',
      'runs-in-a-namespace',
      'gone',
      undefined,
      'runs',
      undefined,
      'gone'
    ])
    expect(read).toEqual([true, true, true, true, true, true, true, false])
    expect(sent).toEqual([['devbox', 'r11', null]])
  })

  it('reads a koloft command on the machine as no longer waiting once its request is gone from there, which an ended command takes with it, even before its pid was ever seen running', async () => {
    const { read, sent } = await readsWhileTheOwnerIsAsked(['gone', 'request-gone'])
    expect(read).toEqual([true, true, false])
    expect(sent).toEqual([['devbox', 'r11', null]])
  })

  it('checks nothing on the machine for a request whose answer never asked the owner, and answers it', async () => {
    const m = machineBackend()
    m.release()
    m.drop('req-r12.json', { ...(request('pty-a', 'k-sa') as object), pid: 78 })
    await vi.waitFor(() => expect(m.sent).toHaveLength(1), { timeout: 5000 })
    expect(m.sent).toEqual([['devbox', 'r12', replyJson(answered('for pty-a'))]])
    expect(m.callerChecks).toEqual([])
  })

  it('answers a request carrying a pass for the tab that pass belongs to, whatever tmux session it names; refuses one naming a tab with another tab’s pass; and leaves one from no tab of its own on that machine unanswered, for the Koloft that owns it', async () => {
    const m = machineBackend()
    m.drop('req-r2.json', request('pty-c', 'k-sc'))
    m.drop('req-r3.json', request('pty-gone', 'k-gone'))
    m.drop('req-r4.json', request('pty-b', 'k-sa'))
    m.drop('req-r5.json', request('pty-b', '', passOf('pty-a')))
    await vi.waitFor(() => expect(m.sent).toHaveLength(2), { timeout: 5000 })
    await new Promise((r) => setTimeout(r, A_FEW_MIRROR_PULLS_MS))

    expect(Object.fromEntries(m.sent.map(([, id, reply]) => [id, reply]))).toEqual({
      r4: replyJson(answered('for pty-b')),
      r5: replyJson(refused(NOT_ITS_PASS))
    })
  })

  it('a request with no pass, as an older Koloft’s koloft sends, is answered only for a session that was already running before Koloft gave tabs a pass, found by its tmux session before its tab id, and only until that tab starts a session of its own; for any other tab of its own it is refused', async () => {
    const m = machineBackend()
    markStartedBeforeTabPasses('pty-a', true)
    m.drop('req-r13.json', keyless('pty-b', 'k-sa'))
    m.drop('req-r14.json', keyless('pty-b', 'k-sb'))
    m.drop('req-r15.json', keyless('pty-gone', 'k-gone'))
    await vi.waitFor(() => expect(m.sent).toHaveLength(2), { timeout: 5000 })
    await new Promise((r) => setTimeout(r, A_FEW_MIRROR_PULLS_MS))

    expect(Object.fromEntries(m.sent.map(([, id, reply]) => [id, reply]))).toEqual({
      r13: replyJson(answered('for pty-a')),
      r14: replyJson(refused(NOT_ITS_PASS))
    })

    markStartedBeforeTabPasses('pty-a', false)
    m.drop('req-r16.json', keyless('pty-a', 'k-sa'))
    await vi.waitFor(() => expect(m.sent).toHaveLength(3), { timeout: 5000 })
    expect(m.sent[2]).toEqual(['devbox', 'r16', replyJson(refused(NOT_ITS_PASS))])
  })

  // ADR-0039
  it('answers a request from a Codex tab on that machine, which names its tab and no tmux session, and leaves one from a Codex tab on another machine unanswered', async () => {
    const m = machineBackend()
    m.drop('req-r6.json', request('pty-cy', ''))
    m.drop('req-r7.json', request('pty-cx', ''))
    await vi.waitFor(() => expect(m.sent).toHaveLength(1), { timeout: 5000 })
    await new Promise((r) => setTimeout(r, A_FEW_MIRROR_PULLS_MS))

    expect(m.sent).toEqual([['devbox', 'r7', replyJson(answered('for pty-cx'))]])
  })

  it('answers a request from an Antigravity tab on that machine carrying its pass, whatever tmux session it names, and leaves one from an Antigravity tab on another machine unanswered', async () => {
    const m = machineBackend()
    m.drop('req-g1.json', request('pty-h', 'k-sh'))
    m.drop('req-g2.json', request('pty-g', 'k-sa'))
    await vi.waitFor(() => expect(m.sent).toHaveLength(1), { timeout: 5000 })
    await new Promise((r) => setTimeout(r, A_FEW_MIRROR_PULLS_MS))

    expect(m.sent).toEqual([['devbox', 'g2', replyJson(answered('for pty-g'))]])
  })

  // ADR-0039 ADR-0052
  it('a Codex tab that joined a server an earlier tab started there answers for the koloft commands that server runs, which carry the earlier tab’s id and pass: a wrong pass for that id is refused, the joining never takes the place of a tab this Koloft knows, and once the joined tab closes such a request is left unanswered', async () => {
    const m = machineBackend()
    letSpeakFor('pty-cz-earlier', 'the-servers-own-pass', 'pty-cz')
    const knownPass = passOf('pty-b')
    letSpeakFor('pty-b', 'a-servers-pass', 'pty-cz')
    m.drop('req-j1.json', request('pty-cz-earlier', '', 'the-servers-own-pass'))
    m.drop('req-j2.json', request('pty-cz-earlier', '', 'not-the-servers-pass'))
    m.drop('req-j3.json', request('pty-b', '', 'a-servers-pass'))
    m.drop('req-j4.json', request('pty-b', '', knownPass))
    await vi.waitFor(() => expect(m.sent).toHaveLength(4), { timeout: 5000 })
    expect(Object.fromEntries(m.sent.map(([, id, reply]) => [id, reply]))).toEqual({
      j1: replyJson(answered('for pty-cz')),
      j2: replyJson(refused(NOT_ITS_PASS)),
      j3: replyJson(refused(NOT_ITS_PASS)),
      j4: replyJson(answered('for pty-b'))
    })

    dropPass('pty-cz')
    m.drop('req-j5.json', request('pty-cz-earlier', '', 'the-servers-own-pass'))
    m.drop('req-j6.json', request('pty-cx', ''))
    await vi.waitFor(() => expect(m.sent).toHaveLength(5), { timeout: 5000 })
    await new Promise((r) => setTimeout(r, A_FEW_MIRROR_PULLS_MS))
    expect(m.sent.slice(4)).toEqual([['devbox', 'j6', replyJson(answered('for pty-cx'))]])
  })

  // ADR-0039 ADR-0052
  it('a Codex tab that joins the server an earlier tab started, after another tab joined it and then failed to start, answers for the koloft commands that server runs', async () => {
    const m = machineBackend()
    letSpeakFor('pty-cw-earlier', 'the-servers-own-pass', 'pty-cw-never-started')
    letSpeakFor('pty-cw-earlier', 'the-servers-own-pass', 'pty-cx')
    m.drop('req-k1.json', request('pty-cw-earlier', '', 'the-servers-own-pass'))
    await vi.waitFor(() => expect(m.sent).toHaveLength(1), { timeout: 5000 })
    expect(m.sent).toEqual([['devbox', 'k1', replyJson(answered('for pty-cx'))]])
  })

  it('a request with no pass from an Antigravity session that was already running before Koloft gave tabs a pass, naming a tab that is gone, is answered for the Antigravity tab that runs its tmux session on that machine, and refused once that tab no longer counts as started before passes', async () => {
    const m = machineBackend()
    markStartedBeforeTabPasses('pty-g', true)
    m.drop('req-g3.json', keyless('pty-old-agy-tab', 'k-sg'))
    m.drop('req-g4.json', keyless('pty-old-agy-tab', 'k-sh'))
    await vi.waitFor(() => expect(m.sent).toHaveLength(1), { timeout: 5000 })
    await new Promise((r) => setTimeout(r, A_FEW_MIRROR_PULLS_MS))
    expect(m.sent).toEqual([['devbox', 'g3', replyJson(answered('for pty-g'))]])

    markStartedBeforeTabPasses('pty-g', false)
    m.drop('req-g5.json', keyless('pty-old-agy-tab', 'k-sg'))
    await vi.waitFor(() => expect(m.sent).toHaveLength(2), { timeout: 5000 })
    expect(m.sent[1]).toEqual(['devbox', 'g5', replyJson(refused(NOT_ITS_PASS))])
  })

  async function keylessAnswer(tmux: string): Promise<string | null> {
    const m = machineBackend()
    const preTabPasses = ['pty-a', 'pty-g', 'pty-g-exited']
    for (const id of preTabPasses) markStartedBeforeTabPasses(id, true)
    try {
      m.drop('req-r17.json', keyless('pty-a', tmux))
      await vi.waitFor(() => expect(m.sent).toHaveLength(1), { timeout: 5000 })
      return m.sent[0][2]
    } finally {
      for (const id of preTabPasses) markStartedBeforeTabPasses(id, false)
    }
  }

  it('a request with no pass is found by the tmux session it runs in, asked of every agent, before the tab id it names: one in an Antigravity tab’s tmux session naming another live tab on that machine counts as the Antigravity tab', async () => {
    expect(await keylessAnswer('k-sg')).toBe(replyJson(answered('for pty-g')))
  })

  it('a request with no pass in the tmux session of an Antigravity tab whose terminal has exited is found by the tab id it names', async () => {
    expect(await keylessAnswer('k-sg-exited')).toBe(replyJson(answered('for pty-a')))
  })

  it('answers a request from a Workbench shell on that machine as the session tab that owns the shell, Claude or Codex, and one whose owner is gone at once, with no tab, instead of leaving it to time out', async () => {
    const m = machineBackend()
    m.drop('req-r8.json', request('pty-wa', ''))
    m.drop('req-r9.json', request('pty-wcx', ''))
    m.drop('req-r10.json', request('pty-wgone', ''))
    await vi.waitFor(() => expect(m.sent).toHaveLength(3), { timeout: 5000 })

    expect(Object.fromEntries(m.sent.map(([, id, reply]) => [id, reply]))).toEqual({
      r8: replyJson(answered('for pty-a')),
      r9: replyJson(answered('for pty-cx')),
      r10: replyJson(answered('for undefined'))
    })
  })

  it('a plain open, which waits for no answer, from a Claude Code, a Codex and an Antigravity tab that is open all along shows its page at once, asks the machine nothing, and is only taken away there', async () => {
    const m = machineBackend()
    m.drop('req-p1.json', plainOpen('one.md', 'pty-a', 'k-sa'))
    m.drop('req-p2.json', plainOpen('two.md', 'pty-cx', ''))
    m.openLineSays('req-p3.json', plainOpen('three.md', 'pty-g', 'k-sg'))
    await vi.waitFor(() => expect(m.sent).toHaveLength(3), { timeout: A_FEW_SECONDS_MS })

    expect([...m.sent].sort()).toEqual([
      ['devbox', 'p1', null],
      ['devbox', 'p2', null],
      ['devbox', 'p3', null]
    ])
    expect([...m.pagesShown].sort()).toEqual([
      ['pty-a', 'one.md'],
      ['pty-cx', 'two.md'],
      ['pty-g', 'three.md']
    ])
    expect([...m.ageChecks, ...m.callerChecks]).toEqual([])
  })

  it.each(['drop', 'openLineSays'] as const)(
    'a plain open sent while its Claude Code, Codex or Antigravity tab is not back after a Koloft restart shows its page once that tab is back, one time only, also when the machine could not be asked at first how old it is; one over 2 minutes old by the machine’s clock, or with a wrong pass, shows nothing and is taken away there (brought by %s)',
    async (brings) => {
      const m = machineBackend()
      const asked: [string, unknown][] = [
        ['req-o1.json', plainOpenFromBeforeTheRestart('claude.md', 'pty-a', 'k-sa')],
        ['req-o2.json', plainOpenFromBeforeTheRestart('codex.md', 'pty-cx', '')],
        ['req-o3.json', plainOpenFromBeforeTheRestart('agy.md', 'pty-g', 'k-sg')],
        ['req-old.json', plainOpenFromBeforeTheRestart('old.md', 'pty-a', 'k-sa')],
        ['req-wrong.json', plainOpenFromBeforeTheRestart('wrong.md', 'pty-cx', '', 'not-its-pass')]
      ]
      for (const id of ['o1', 'o2', 'wrong']) m.ageThere.set(id, JUST_UNDER_2_MINUTES_MS)
      m.ageThere.set('old', JUST_OVER_2_MINUTES_MS)
      for (const request of asked) m[brings](...request)
      await new Promise((r) => setTimeout(r, LONGER_THAN_THE_OPEN_LINE_GIVES_A_COPY_MS))
      expect(m.sent).toEqual([])

      eachTabIsBackUnderANewId()
      await vi.waitFor(() => expect(m.sent).toHaveLength(4), { timeout: A_FEW_SECONDS_MS })
      expect(m.ageChecks).toContain('o3')
      expect([...m.pagesShown].sort()).toEqual([
        ['pty-a', 'claude.md'],
        ['pty-cx', 'codex.md']
      ])

      m.ageThere.set('o3', JUST_UNDER_2_MINUTES_MS)
      await vi.waitFor(() => expect(m.sent).toHaveLength(5), { timeout: A_FEW_SECONDS_MS })
      for (const request of asked) {
        m.drop(...request)
        m.openLineSays(...request)
      }
      await new Promise((r) => setTimeout(r, LONGER_THAN_THE_OPEN_LINE_GIVES_A_COPY_MS))
      expect([...m.sent].sort()).toEqual(
        ['o1', 'o2', 'o3', 'old', 'wrong'].map((id) => ['devbox', id, null])
      )
      expect([...m.pagesShown].sort()).toEqual([
        ['pty-a', 'claude.md'],
        ['pty-cx', 'codex.md'],
        ['pty-g', 'agy.md']
      ])
    },
    20_000
  )

  it('a plain open whose tab never turns up, as one from a tab of another Koloft, whether the copy or the open line brought it, is neither shown nor taken away at first, but taken away once 2 minutes passed since this Koloft first saw it', async () => {
    const m = machineBackend()
    m.drop('req-copied.json', plainOpen('page.md', 'pty-gone', 'k-gone'))
    m.openLineSays('req-line.json', plainOpen('page.md', 'pty-gone', 'k-gone'))
    await new Promise((r) => setTimeout(r, LONGER_THAN_THE_OPEN_LINE_GIVES_A_COPY_MS))
    theClockIsAheadBy(JUST_UNDER_2_MINUTES_MS)
    await new Promise((r) => setTimeout(r, LONGER_THAN_THE_OPEN_LINE_GIVES_A_COPY_MS))
    expect(m.sent).toEqual([])

    theClockIsAheadBy(JUST_OVER_2_MINUTES_MS)
    await vi.waitFor(() => expect(m.sent).toHaveLength(2), { timeout: A_FEW_SECONDS_MS })
    expect([...m.sent].sort()).toEqual([
      ['devbox', 'copied', null],
      ['devbox', 'line', null]
    ])
    expect(m.pagesShown).toEqual([])
  }, 20_000)

  it('a plain open whose page the Koloft that ran before showed is not shown again by the next one, which finds that copy and takes the request away once 2 minutes passed, while a new one is shown', async () => {
    const before = machineBackend()
    before.drop('req-shown.json', plainOpen('shown.md', 'pty-a', 'k-sa'))
    await vi.waitFor(() => expect(before.pagesShown).toHaveLength(1), { timeout: A_FEW_SECONDS_MS })

    const next = machineBackend(before.userData)
    for (const id of ['shown', 'new']) next.ageThere.set(id, 0)
    next.openLineSays('req-shown.json', plainOpen('shown.md', 'pty-a', 'k-sa'))
    next.openLineSays('req-new.json', plainOpen('new.md', 'pty-a', 'k-sa'))
    await new Promise((r) => setTimeout(r, LONGER_THAN_THE_OPEN_LINE_GIVES_A_COPY_MS))
    expect(next.sent).toEqual([['devbox', 'new', null]])

    theClockIsAheadBy(JUST_OVER_2_MINUTES_MS)
    await vi.waitFor(() => expect(next.sent).toHaveLength(2), { timeout: A_FEW_SECONDS_MS })
    expect(next.sent[1]).toEqual(['devbox', 'shown', null])
    expect(next.pagesShown).toEqual([['pty-a', 'new.md']])
  }, 15_000)

  it('of the plain opens that name the id a tab had before Koloft restarted, and that Koloft first sees once that tab is back, each shows its page that is under 2 minutes old, or that a running Codex server, which names that id for good, sent after its tab was back, however old by now; one sent before that and over 2 minutes old shows nothing and is taken away there', async () => {
    const m = machineBackend()
    eachTabIsBackUnderANewId()
    m.ageThere.set('early', A_MINUTE_MS)
    m.drop('req-early.json', plainOpenFromBeforeTheRestart('early.md', 'pty-a', 'k-sa'))
    await vi.waitFor(() => expect(m.sent).toHaveLength(1), { timeout: A_FEW_SECONDS_MS })

    theClockIsAheadBy(10 * A_MINUTE_MS)
    m.ageThere.set('after', 9 * A_MINUTE_MS)
    for (const id of ['before-1', 'before-2']) m.ageThere.set(id, 11 * A_MINUTE_MS)
    m.drop('req-after.json', plainOpenFromBeforeTheRestart('after.md', 'pty-cx', ''))
    m.drop('req-before-1.json', plainOpenFromBeforeTheRestart('before.md', 'pty-cx', ''))
    m.drop('req-before-2.json', plainOpenFromBeforeTheRestart('before.md', 'pty-g', 'k-sg'))
    await vi.waitFor(() => expect(m.sent).toHaveLength(4), { timeout: A_FEW_SECONDS_MS })
    expect([...m.sent].sort()).toEqual(
      ['after', 'before-1', 'before-2', 'early'].map((id) => ['devbox', id, null])
    )
    expect(m.pagesShown).toEqual([
      ['pty-a', 'early.md'],
      ['pty-cx', 'after.md']
    ])
  }, 15_000)
})
