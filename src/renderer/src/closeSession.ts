import { BACKEND_LABEL } from '@shared/sessionBackend'
import { SHIM_FOUND_NO_ACCOUNT_EXIT } from '@shared/accountUsage'
import { agentUi } from '@agents/uis'
import { isSessionKind, type SessionBackend } from './agentUi'
import { plural } from './sessionRows'
import {
  endedFromOutside,
  type QuitQuestion,
  type SessionInfo,
  type TabKind,
  type TerminalExit,
  type WorkInHand
} from '@shared/types'

export type BusyStatus = 'working' | 'approval'

export type CloseIntent =
  | { kind: 'none' }
  | { kind: 'close' }
  | { kind: 'confirm'; status: BusyStatus; title: string; also?: string[] }

export const CLOSE_CONFIRM_TITLE = 'Close running session?'

export function closeTabIntent(
  tab: { id: string; kind: TabKind; title: string; ended?: unknown } | undefined,
  sessions: SessionInfo[]
): CloseIntent {
  if (!tab) return { kind: 'none' }
  if (tab.ended) return { kind: 'close' }
  const bound = sessions.find((s) => s.tabId === tab.id && s.alive && !!s.sessionId)
  const unseen = bound?.unseen ?? []
  const [first, ...others] =
    bound && !bound.runsOnWithNoTab && (bound.status === 'working' || bound.status === 'approval')
      ? [{ status: bound.status, title: bound.title || tab.title }, ...unseen]
      : unseen
  if (!first) return { kind: 'close' }
  return {
    kind: 'confirm',
    status: first.status,
    title: first.title,
    ...(others.length && { also: others.map((o) => o.title) })
  }
}

type BusyTab = Omit<Extract<CloseIntent, { kind: 'confirm' }>, 'kind'>

function busyLead(title: string, status: BusyStatus, also: string[] = []): string {
  const lead =
    status === 'approval'
      ? `"${title}" has a pending permission prompt. Closing will discard it.`
      : `"${title}" is still working on a task. Closing will interrupt the current turn.`
  return also.length ? `${lead} It also stops ${also.map((t) => `"${t}"`).join(', ')}.` : lead
}

export function closeConfirmBody(
  title: string,
  status: BusyStatus,
  dirty: string[] = [],
  also?: string[]
): string {
  const files = dirty.length
    ? ` It also has unsaved changes in ${unsavedFilesPhrase(dirty)}, which closing will lose.`
    : ''
  return `${busyLead(title, status, also)}${files} The session stays in the list and can be resumed anytime.`
}

export interface FullCloseTarget {
  tabId: string
  sessionId: string
  title: string
  busy?: BusyTab
}

export function fullCloseTarget(
  tab:
    | (Omit<NonNullable<Parameters<typeof closeTabIntent>[0]>, 'ended'> & {
        ended?: {
          note?: string
          why?: unknown
          overseer?: boolean
          row?: { title?: string }
        }
        jobId?: string
        sessionId?: string
        resuming?: boolean
        asleep?: true
      })
    | undefined,
  sessions: SessionInfo[]
): FullCloseTarget | null {
  const allowedEnded = !tab?.ended || !!tab.ended.why
  if (!tab || !isSessionKind(tab.kind) || !allowedEnded || tab.jobId !== undefined) return null
  const bound = sessions.find((s) => s.tabId === tab.id)
  if (bound?.overseer || tab.ended?.overseer) return null
  const sessionId = bound?.sessionId || ((tab.resuming || tab.asleep || tab.ended) && tab.sessionId)
  if (!sessionId) return null
  const intent = closeTabIntent(tab, sessions)
  return {
    tabId: tab.id,
    sessionId,
    title: bound?.title || tab.ended?.row?.title || tab.title,
    ...(intent.kind === 'confirm' && {
      busy: { status: intent.status, title: intent.title, also: intent.also }
    })
  }
}

export const FULL_CLOSE_TITLE = 'Close session for good?'
export const FULL_CLOSE_CHECKING = 'Checking what closing would lose…'

export function fullCloseBody({ title, busy }: Pick<FullCloseTarget, 'title' | 'busy'>): string {
  const lead = busy ? `${busyLead(busy.title, busy.status, busy.also)} ` : ''
  return `${lead}Closing "${title}" for good ends it, takes its row out of the list and deletes its git worktree and branch if it has one. It cannot be resumed from the list afterwards.`
}

export function fullCloseRefusedBody(title: string): string {
  return `Koloft cannot close "${title}" for good. You can still close just its tab: the session stays in the list.`
}

export const QUIT_TITLE = 'Quit Koloft?'

const WORK_SAID: Record<WorkInHand, string> = {
  working: 'working',
  approval: 'waiting for approval',
  background: 'background command running'
}

export function quitLead({ sessions, terminals }: QuitQuestion): string {
  const have = sessions.length + terminals.length === 1 ? 'has' : 'have'
  const who = [
    ...(sessions.length ? [plural(sessions.length, 'session')] : []),
    ...(terminals.length ? [plural(terminals.length, 'terminal')] : [])
  ]
  return `${who.join(' and ')} still ${have} work in hand:`
}

export function quitWorkLines({ sessions, terminals }: QuitQuestion): string {
  return [
    ...sessions.map(({ title, work }) => `${title} · ${WORK_SAID[work]}`),
    ...terminals.map((command) => `${command} · terminal`)
  ].join('\n')
}

export function quitNotes(question: QuitQuestion): string[] {
  const { stopEitherWay, remoteSessionsOpen, someNotBackYet } = question
  const agents = stopEitherWay.join(' and ')
  return [
    'Keep them running and the work goes on without Koloft. Open Koloft again and you are back in the same tabs. Until then Discord, scheduled tasks, the koloft command and git push with an account from Koloft do not work.',
    ...(agents
      ? [`${agents} sessions on this Mac stop either way. They resume when you open Koloft again.`]
      : []),
    ...(remoteSessionsOpen ? ['Sessions on remote machines are not stopped.'] : []),
    ...(someNotBackYet
      ? ['Stop all also stops sessions you left running that are not back in a tab yet.']
      : [])
  ]
}

export const UNSAVED_TITLE = 'Unsaved changes'

export function unsavedFilesPhrase(files: string[]): string {
  if (files.length > 3) return `${files.length} files`
  if (files.length <= 1) return files[0] ?? ''
  return `${files.slice(0, -1).join(', ')} and ${files[files.length - 1]}`
}

export function unsavedBody(files: string[]): string {
  return `Unsaved changes in ${unsavedFilesPhrase(files)}. Closing loses them — Koloft keeps no drafts.`
}

export function sessionEndedBody(title: string, files: string[]): string {
  return `"${title}" ended with unsaved changes in ${unsavedFilesPhrase(files)}. Keep for later holds them until you quit Koloft, which asks again.`
}

export interface WhyItEnded {
  fromOutside: boolean
  beforeItStarted: boolean
  onItsRow: string
  onItsBar: string
  onItsScreen: string
}

export function whyItEnded(
  exit: { exitCode: number; signal?: number; hostStopped?: true; accountIssue?: string },
  backend: SessionBackend,
  everBound: boolean
): WhyItEnded {
  const agent = BACKEND_LABEL[backend]
  const noAccount = agentUi(backend).shimFindsNoAccount
  // ADR-0030
  if (noAccount.inItsSessionTab && !exit.signal && exit.exitCode === SHIM_FOUND_NO_ACCOUNT_EXIT)
    return sameWords(exit.accountIssue || noAccount.notice, !everBound)
  // PLATFORM§29
  const how = exit.signal ? `signal ${exit.signal}` : `exit code ${exit.exitCode}`
  if (!everBound) return sameWords(`${agent} closed before the session started (${how})`, true)
  if (exit.hostStopped) return sameWords(ITS_TERMINAL_HOST_STOPPED, false)
  if (!endedFromOutside(exit)) return sameWords(`${agent} stopped with an error (${how})`, false)
  return {
    fromOutside: true,
    beforeItStarted: false,
    onItsRow: ENDED_FROM_OUTSIDE,
    onItsBar: 'Something outside Koloft ended this session',
    onItsScreen: `${ENDED_FROM_OUTSIDE} (${how})`
  }
}

const ENDED_FROM_OUTSIDE = 'Ended by something outside Koloft'
const ITS_TERMINAL_HOST_STOPPED = 'Koloft’s own terminal host stopped, and this terminal with it'

const sameWords = (words: string, beforeItStarted: boolean): WhyItEnded => ({
  fromOutside: false,
  beforeItStarted,
  onItsRow: words,
  onItsBar: words,
  onItsScreen: words
})

export function endedNoticeText(ended: { title: string; why: WhyItEnded }[]): string {
  const [{ title, why }] = ended
  if (ended.length === 1)
    return why.fromOutside
      ? `“${title}” was ended by something outside Koloft`
      : `“${title}”: ${why.onItsRow}`
  return ended.every((e) => e.why.fromOutside)
    ? `${ended.length} sessions were ended by something outside Koloft`
    : `${ended.length} sessions ended unexpectedly`
}

export const HOW_TO_START_AGAIN = '⇧⌘R starts it again'

export function unexpectedExitWanted<
  T extends { kind: string; sessionId?: string; jobId?: string }
>(
  tab: T | undefined,
  exit: Pick<TerminalExit, 'unexpected'>,
  runStarted: boolean
): tab is T & { kind: SessionBackend } {
  if (!tab || !isSessionKind(tab.kind) || !exit.unexpected) return false
  return !(tab.jobId !== undefined && tab.sessionId === undefined && !runStarted)
}
