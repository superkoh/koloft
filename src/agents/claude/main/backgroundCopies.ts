import fs from 'fs'
import os from 'os'
import path from 'path'
import { isDeepStrictEqual } from 'util'
import { PLAN_READY, type InBackground } from '@shared/types'
import type { SessionEvent } from '@shared/sessionEvent'
import {
  BACKGROUND_COPY_LINE,
  processStartUtc,
  REGISTRY_DIR,
  sameStart
} from './claudeSessionRegistry'

const JOBS_DIR = path.join(os.homedir(), '.claude', 'jobs')
const LOOKED_AT_EVERY_MS = 2500
const THIS_COMPUTER = ''

// CC§5
const NEEDS_ITS_FIRST_PROMPT = 'send a prompt to start'
const NEEDS_A_YES_TO_ITS_PLAN = 'approve plan'
const NEEDS_A_YES_OR_AN_ANSWER = /^(?:approve|answer:) /
const WAITS_FOR_ITS_FIRST_MESSAGE = 'Waits for its first message'

interface BackgroundCopy extends InBackground {
  jobId: string
  sessionId: string
  parentId?: string
  name?: string
  promptedAt?: unknown
  statusUpdatedAt?: unknown
}

interface JobEntry {
  kind?: unknown
  jobId?: unknown
  sessionId?: unknown
  name?: unknown
  status?: unknown
  promptedAt?: unknown
  statusUpdatedAt?: unknown
}

interface JobState {
  forkParentSessionId?: unknown
  needs?: unknown
}

function statusOf(status: unknown): InBackground['status'] {
  if (status === 'waiting') return 'approval'
  return status === 'idle' ? 'waiting' : 'working'
}

function asksOf(status: InBackground['status'], needs: unknown): string | undefined {
  if (status === 'working' || typeof needs !== 'string') return undefined
  if (status === 'waiting')
    return needs === NEEDS_ITS_FIRST_PROMPT ? WAITS_FOR_ITS_FIRST_MESSAGE : undefined
  return needs === NEEDS_A_YES_TO_ITS_PLAN
    ? PLAN_READY
    : needs.replace(NEEDS_A_YES_OR_AN_ANSWER, '')
}

function copyFrom(entry: JobEntry, state: JobState): BackgroundCopy | undefined {
  const { jobId, sessionId, promptedAt, statusUpdatedAt } = entry
  if (typeof jobId !== 'string' || typeof sessionId !== 'string') return undefined
  const parentId =
    typeof state.forkParentSessionId === 'string' ? state.forkParentSessionId : undefined
  const status = statusOf(entry.status)
  const asks = asksOf(status, state.needs)
  const name = typeof entry.name === 'string' ? entry.name : undefined
  return {
    jobId,
    sessionId,
    parentId,
    name,
    status,
    ...(asks && { asks }),
    promptedAt,
    statusUpdatedAt
  }
}

function copiesSaid(said: readonly string[]): BackgroundCopy[] {
  return said.flatMap((line) => {
    if (!line.startsWith(BACKGROUND_COPY_LINE)) return []
    const [start, entryText, stateText] = line.slice(BACKGROUND_COPY_LINE.length).split('\t')
    const entry = JSON.parse(entryText)
    return sameStart(start, entry.procStart) ? (copyFrom(entry, JSON.parse(stateText)) ?? []) : []
  })
}

function runs(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const jsonIn = async (file: string): Promise<Record<string, unknown>> =>
  JSON.parse(await fs.promises.readFile(file, 'utf8'))

export interface BackgroundCopiesDeps {
  mayShow(sessionId: string, parentId: string): boolean
  joined(jobId: string): boolean
  adopt(sessionIds: string[]): void
  tabOf(sessionId: string): string | undefined
  titleOf(sessionId: string): string | undefined
  tell(tabId: string, event: SessionEvent): void
  worksIn(tabId: string): void
  restsIn(tabId: string, as: 'waiting' | 'approval'): void
  startedOver(tabId: string, sessionId: string): void
  changed(): void
}

type Told = Pick<BackgroundCopy, 'status' | 'asks' | 'promptedAt' | 'statusUpdatedAt'> & {
  tabId?: string
}

export class BackgroundCopies {
  private onMachine = new Map<string, Map<string, BackgroundCopy>>()
  private parents = new Map<string, string>()
  private told = new Map<string, Told>()
  private hidden = new Set<string>()
  private lastRead = new Map<string, { process: string; copy: BackgroundCopy }>()
  private looking?: Promise<void>

  constructor(private d: BackgroundCopiesDeps) {}

  watch(): void {
    setInterval(() => void this.lookHere(), LOOKED_AT_EVERY_MS).unref()
  }

  lookHere(): Promise<void> {
    return (this.looking ??= this.copiesHere()
      .then((copies) => this.heard(THIS_COMPUTER, copies))
      .finally(() => (this.looking = undefined)))
  }

  heardFromMachine(host: string, said: readonly string[] | null): void {
    if (!said) return
    let copies: BackgroundCopy[]
    try {
      copies = copiesSaid(said)
    } catch (caughtHalfWritten) {
      return
    }
    this.heard(host, copies)
  }

  rowOf(sessionId: string): { parentId?: string; inBackground?: InBackground } {
    const copy = this.running(sessionId)
    return {
      parentId: this.parents.get(sessionId),
      inBackground: copy?.parentId
        ? { status: copy.status, ...(copy.asks && { asks: copy.asks }) }
        : undefined
    }
  }

  key(): string {
    const all = this.all()
    return all.length ? JSON.stringify(all) : ''
  }

  running(sessionId: string): BackgroundCopy | undefined {
    return this.all().find((copy) => copy.sessionId === sessionId)
  }

  private all(): BackgroundCopy[] {
    return [...this.onMachine.values()].flatMap((copies) => [...copies.values()])
  }

  private async copiesHere(): Promise<BackgroundCopy[]> {
    const names = await fs.promises.readdir(REGISTRY_DIR).catch(() => [])
    const copies = await Promise.all(
      names.filter((name) => /^\d+\.json$/.test(name)).map((name) => this.copyHere(name))
    )
    return copies.flatMap((copy) => copy ?? [])
  }

  private async copyHere(name: string): Promise<BackgroundCopy | undefined> {
    const pid = Number.parseInt(name, 10)
    const known = this.lastRead.get(name)
    try {
      const entry = await jsonIn(path.join(REGISTRY_DIR, name))
      if (entry.kind !== 'bg' || !runs(pid)) return undefined
      const { jobId, procStart } = entry
      if (typeof jobId !== 'string' || typeof procStart !== 'string') return undefined
      const state = await jsonIn(path.join(JOBS_DIR, path.basename(jobId), 'state.json'))
      const copy = copyFrom(entry, state)
      const process = `${pid} ${procStart}`
      if (!copy) return undefined
      if (known?.process !== process) {
        const start = await processStartUtc(pid)
        if (!start || !sameStart(start, procStart)) return undefined
      }
      this.lastRead.set(name, { process, copy })
      return copy
    } catch (goneOrCaughtHalfWritten) {
      return runs(pid) ? known?.copy : undefined
    }
  }

  private heard(machine: string, found: BackgroundCopy[]): void {
    const before = this.onMachine.get(machine)
    const shown = ({ jobId, sessionId, parentId }: BackgroundCopy): boolean =>
      parentId === undefined
        ? this.d.joined(jobId)
        : !!before?.has(jobId) || this.d.mayShow(sessionId, parentId)
    const copies = found.filter(shown)
    this.d.adopt(copies.map((copy) => copy.sessionId))
    const now = new Map(copies.map((copy) => [copy.jobId, copy]))
    this.onMachine.set(machine, now)
    for (const { jobId, sessionId } of before?.values() ?? []) {
      const next = now.get(jobId)
      if (next?.sessionId !== sessionId) this.left(sessionId, next?.sessionId)
    }
    for (const copy of copies) {
      if (copy.parentId) this.parents.set(copy.sessionId, copy.parentId)
      this.tellAbout(copy, !before || this.hidden.has(copy.jobId))
    }
    for (const copy of found) if (!now.has(copy.jobId)) this.hidden.add(copy.jobId)
    if (!isDeepStrictEqual(before ?? new Map(), now)) this.d.changed()
  }

  // CC§5
  private left(sessionId: string, startedOverAs: string | undefined): void {
    const tabId = this.d.tabOf(sessionId)
    this.told.delete(sessionId)
    if (!tabId) this.d.tell(sessionId, { type: 'unseen-turn', key: sessionId, turn: 'gone' })
    else if (startedOverAs) this.d.startedOver(tabId, startedOverAs)
  }

  private tellAbout(copy: BackgroundCopy, wasThereAtTheFirstLook: boolean): void {
    const { sessionId, status, asks, promptedAt, statusUpdatedAt } = copy
    const was = this.told.get(sessionId)
    const now: Told = { tabId: this.d.tabOf(sessionId), status, asks, promptedAt, statusUpdatedAt }
    if (isDeepStrictEqual(was, now)) {
      if (now.tabId && status !== 'working') this.d.restsIn(now.tabId, status)
      return
    }
    this.told.set(sessionId, now)
    const itsTurnEnded =
      status === 'waiting' &&
      (was
        ? was.status !== status || was.promptedAt !== promptedAt
        : !wasThereAtTheFirstLook && !asks)
    if (now.tabId) this.tellTab(now.tabId, was, status, itsTurnEnded)
    else if (status !== 'waiting' || itsTurnEnded)
      this.d.tell(sessionId, {
        type: 'unseen-turn',
        key: sessionId,
        title: this.d.titleOf(sessionId) ?? copy.name,
        turn: status === 'waiting' ? 'ended' : status,
        asked: asks
      })
  }

  private tellTab(
    tabId: string,
    was: Told | undefined,
    status: InBackground['status'],
    itsTurnEnded: boolean
  ): void {
    const sawItBefore = was?.tabId === tabId
    if (status === 'approval') this.d.tell(tabId, { type: 'notify', need: 'approval' })
    else if (status === 'working') {
      if (sawItBefore && was.status === 'waiting') this.d.tell(tabId, { type: 'prompt' })
      else this.d.worksIn(tabId)
    } else if (was && itsTurnEnded) {
      if (was.status === 'waiting') this.d.tell(tabId, { type: 'prompt' })
      this.d.tell(tabId, { type: 'stop' })
    }
  }
}
