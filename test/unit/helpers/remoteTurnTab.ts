import fs from 'fs'
import path from 'path'
import type { SessionTracker } from './sessionTracker'
import {
  home,
  human,
  said,
  text,
  newTracker,
  waitFor,
  TURN_TEXT_WAIT_SHORTENED_MS
} from './sessionTracker'
import { encodeCwd } from '@shared/cwdKey'

export const RCWD = '/home/koh/app'
export const ended: {
  turn: { said: { text: string }[]; reply: string; cutShort?: string; error?: string }
  endedAfterTheNextBegan?: boolean
}[] = []
export let file = ''

export async function remoteTurnTab(sid: string): Promise<SessionTracker> {
  ended.length = 0
  const mirror = path.join(home, 'remote', sid, 'projects')
  file = path.join(mirror, encodeCwd(RCWD), sid + '.jsonl')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(
    file,
    [human('earlier question', 1), said(text('earlier answer'), 2)]
      .map((l) => JSON.stringify(l))
      .join('\n') + '\n'
  )
  const tracker = newTracker()
  tracker.on('turn-ended', (e) => ended.push(e))
  tracker.track('tabRT', RCWD, { host: 'devbox', projectsRoot: mirror, tmuxName: `k-${sid}` })
  tracker.bindSession('tabRT', file, sid, RCWD)
  await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.title === 'earlier question')
  return tracker
}

export const appendAsWritten = (...lines: unknown[]): void =>
  fs.appendFileSync(file, lines.map((l) => JSON.stringify(l) + '\n').join(''))
export const append = (...lines: unknown[]): void =>
  appendAsWritten(...lines.map((l) => ({ ...(l as object), timestamp: new Date().toISOString() })))

export async function stopBeforeAnyLine(tracker: SessionTracker): Promise<void> {
  tracker.receive('tabRT', { type: 'prompt' })
  await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.status === 'working')
  tracker.receive('tabRT', { type: 'stop' })
  await waitFor(tracker, (x) => x.tabId === 'tabRT' && x.status !== 'working')
}

export const ITS_LINES_REACH_THE_MIRROR_A_PULL_LATER_MS = 300
export const THE_TYPED_TURN_GOES_ON_AFTER_THE_WAIT_FOR_LAST_WORDS_MS =
  TURN_TEXT_WAIT_SHORTENED_MS * 1.5
export const ITS_STOP_COMES_A_MOMENT_AFTER_ITS_LAST_LINES_MS = 300
export const endedTurns = (): {
  said: string[]
  reply: string
  endedAfterTheNextBegan: boolean
}[] =>
  ended.map((e) => ({
    said: e.turn.said.map((l) => l.text),
    reply: e.turn.reply,
    endedAfterTheNextBegan: !!e.endedAfterTheNextBegan
  }))

export function bindAsItsPromptedTurnReachesTheMirror(sid: string): SessionTracker {
  ended.length = 0
  const mirror = path.join(home, 'remote', sid, 'projects')
  file = path.join(mirror, encodeCwd(RCWD), sid + '.jsonl')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const justBeforeTheBind = new Date(Date.now() - 500).toISOString()
  fs.writeFileSync(
    file,
    [human('first task', 1), said(text('first answer'), 2)]
      .map((l) => JSON.stringify({ ...(l as object), timestamp: justBeforeTheBind }))
      .join('\n') + '\n'
  )
  const tracker = newTracker()
  tracker.on('turn-ended', (e) => ended.push(e))
  tracker.track('tabRT', RCWD, { host: 'devbox', projectsRoot: mirror, tmuxName: `k-${sid}` })
  tracker.bindSession('tabRT', file, sid, RCWD)
  tracker.receive('tabRT', { type: 'prompt' })
  return tracker
}

export function theTurnsNowGoTo(newFile: string): void {
  file = newFile
}
