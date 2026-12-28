import { expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import {
  human,
  said,
  text,
  home,
  makeWorkspace,
  writeJsonl,
  newTracker,
  waitFor,
  HANG_NOT_LATENCY_BUDGET_FOR_A_LOADED_CI_MS,
  appendLive,
  TURN_TEXT_WAIT_SHORTENED_MS
} from './sessionTracker'
import type { SessionTracker } from './sessionTracker'
import { encodeCwd } from '@shared/cwdKey'
import { markAttached } from '../../../src/main/tabIds'
import { MAX_READ_TURNS } from '@shared/turns'
import { mirrorHookDir } from '../../../src/main/remote/paths'
import type { ClaudeBackend, ClaudeBackendDeps } from '../../../src/agents/claude/main/backend'
import type { SessionEvent } from '@shared/sessionEvent'

const RCWD = '/home/koh/app'
export const TAB = 'tabTakenBack'
export const OLDER = [human('an older question', 1), said(text('an older answer'), 2)]
export const OPEN_AT_THE_QUIT = [
  human('the question open at the quit', 3),
  said(text('the answer to it'), 4)
]

export const ended: { said: string[]; reply: string; cutShort?: string; error?: string }[] = []

export const statusLine = (sid: string, event: string, more: object = {}): object => ({
  tabId: 'pty-of-the-last-run',
  event,
  sessionId: sid,
  message: '',
  tmux: `k-${sid}`,
  ...(event === 'start' && { source: 'startup' }),
  ...more
})

export async function takenBack(
  sid: string,
  transcript: unknown[],
  beforeTheQuit: object[],
  whileClosed: object[],
  firstPull: {
    records: unknown[]
    readBeforeTheHookLogAsWords?: string
    settledBeforeTheHookLog?: boolean
  } = { records: [] }
): Promise<{
  tracker: SessionTracker
  itsClaudeGoesOn(statusLines: object[], records: unknown[]): void
}> {
  ended.length = 0
  const userData = fs.mkdtempSync(path.join(home, 'user-data-'))
  const projects = path.join(home, 'remote', sid, 'projects')
  const file = path.join(projects, encodeCwd(RCWD), sid + '.jsonl')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, transcript.map((l) => JSON.stringify(l) + '\n').join(''))
  const tracker = newTracker()
  tracker.on('turn-ended', ({ turn }) =>
    ended.push({
      said: turn.said.map((l) => l.text),
      reply: turn.reply,
      ...(turn.cutShort && { cutShort: turn.cutShort }),
      ...(turn.error && { error: turn.error })
    })
  )
  tracker.track(TAB, RCWD, { host: 'devbox', projectsRoot: projects, tmuxName: `k-${sid}` })
  tracker.bindSession(TAB, file, sid, RCWD)
  await waitFor(tracker, (x) => x.tabId === TAB && x.title === 'an older question')
  markAttached(TAB, true)
  if (firstPull.records.length)
    fs.appendFileSync(file, firstPull.records.map((l) => JSON.stringify(l) + '\n').join(''))
  const words = firstPull.readBeforeTheHookLogAsWords
  if (words)
    await expect
      .poll(
        () =>
          tracker
            .turnsOf(sid, MAX_READ_TURNS)
            ?.some((x) => x.reply.includes(words) || x.said.some((l) => l.text === words)),
        { timeout: HANG_NOT_LATENCY_BUDGET_FOR_A_LOADED_CI_MS }
      )
      .toBe(true)
  if (firstPull.settledBeforeTheHookLog) await settled()
  const mirror = mirrorHookDir(userData, 'devbox')
  const log = path.join(mirror, 'pty-of-the-last-run.status.jsonl')
  const lines = (of: object[]): string => of.map((l) => JSON.stringify(l) + '\n').join('')
  fs.mkdirSync(mirror, { recursive: true })
  fs.writeFileSync(log, lines(beforeTheQuit))
  const whenKoloftQuit = fs.statSync(log).size
  fs.appendFileSync(log, lines(whileClosed))
  const { ClaudeBackend } = await import('../../../src/agents/claude/main/backend')
  const backend: ClaudeBackend = new ClaudeBackend({
    pty: {
      get: (id: string) => (id === TAB ? { alive: true } : undefined),
      clearResumeIntent: () => {}
    },
    tracker,
    hosts: { machine: () => ({ tmux: { rename: async () => false } }) },
    remoteTargets: () => [{ host: 'devbox', paths: [] }],
    machines: {
      newInTheMirrorSince: () => 0,
      sizeInTheMirrorBeforeThisRun: (f: string) => (f === log ? whenKoloftQuit : 0),
      mirrorPulledThisRun: () => true
    },
    sessionRebound: () => {},
    store: () => ({ onSessionStart: () => {}, onSessionBound: () => {} }),
    userData: () => userData,
    events: (id: string, event: SessionEvent) => backend.observe(id, event)
  } as unknown as ClaudeBackendDeps)
  backend.watchRemoteHookMirrors()
  return {
    tracker,
    itsClaudeGoesOn: (statusLines, records) => {
      appendLive(file, ...records)
      fs.appendFileSync(log, lines(statusLines))
      backend.mirrorPulled('devbox')
    }
  }
}

// ADR-0062
export async function takenBackOnThisMac(
  sid: string,
  transcript: unknown[],
  beforeTheQuit: object[]
): ReturnType<typeof takenBack> {
  const cwd = makeWorkspace({})
  const file = writeJsonl(cwd, sid, transcript)
  const hooks = fs.mkdtempSync(path.join(home, 'hooks-'))
  const log = path.join(hooks, `${TAB}.status.jsonl`)
  const itsHooksLog = (lines: object[]): void =>
    fs.appendFileSync(
      log,
      lines.map((l) => JSON.stringify({ ...l, tabId: TAB, tmux: '' }) + '\n').join('')
    )
  itsHooksLog(beforeTheQuit)
  const tracker = newTracker()
  const { ClaudeBackend } = await import('../../../src/agents/claude/main/backend')
  const backend: ClaudeBackend = new ClaudeBackend({
    pty: {
      get: (id: string) => (id === TAB ? { alive: true, cwd } : undefined),
      pidOf: () => undefined
    },
    tracker,
    store: () => null,
    events: (id: string, event: SessionEvent) => {
      if (event.type !== 'bound') backend.observe(id, event)
    }
  } as unknown as ClaudeBackendDeps)
  backend.watchLocalHooks(hooks)
  await backend.takeBack({
    tabId: TAB,
    facts: { sessionId: sid, transcript: file, cwd },
    logBytesWhenKoloftLeft: fs.statSync(log).size
  })
  return {
    tracker,
    itsClaudeGoesOn: (statusLines, records) => {
      if (records.length) appendLive(file, ...records)
      itsHooksLog(statusLines)
    }
  }
}

export const untilEnded = { timeout: HANG_NOT_LATENCY_BUDGET_FOR_A_LOADED_CI_MS }
export const settled = (): Promise<void> =>
  new Promise((r) => setTimeout(r, TURN_TEXT_WAIT_SHORTENED_MS * 1.5))

export const QUESTION = 'the question open at the quit'
export const writtenNow = (record: unknown): unknown => ({
  ...(record as object),
  timestamp: new Date().toISOString()
})
