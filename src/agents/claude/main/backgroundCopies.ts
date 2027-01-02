import fs from 'fs'
import os from 'os'
import path from 'path'
import { isDeepStrictEqual } from 'util'
import { PLAN_READY, type InBackground } from '@shared/types'
import type { SessionEvent } from '@shared/sessionEvent'
import { PrivateRecordFile } from '@core/privateFile'
import { cutToATitle } from './sessionAggregate'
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
  cwd: string
  forkedFrom?: string
  typedInTab?: string
  movedInTab?: string
  typedAt?: number
  name?: string
  promptedAt?: unknown
  statusUpdatedAt?: unknown
}

interface JobEntry {
  kind?: unknown
  spare?: unknown
  jobId?: unknown
  sessionId?: unknown
  cwd?: unknown
  name?: unknown
  status?: unknown
  promptedAt?: unknown
  statusUpdatedAt?: unknown
}

interface JobState {
  forkParentSessionId?: unknown
  createdAt?: unknown
  intent?: unknown
  originCwd?: unknown
  template?: unknown
  respawnFlags?: unknown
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

// CC§5
function settingsFileOf({ respawnFlags }: JobState): string | undefined {
  if (!Array.isArray(respawnFlags)) return undefined
  const at = respawnFlags.indexOf('--settings')
  const settings: unknown = at < 0 ? undefined : respawnFlags[at + 1]
  return typeof settings === 'string' ? path.basename(settings) : undefined
}

// CC§5
function tabItCameFrom(state: JobState): Pick<BackgroundCopy, 'typedInTab' | 'movedInTab'> {
  const tab = settingsFileOf(state)?.split('.')[0]
  if (typeof state.originCwd === 'string' && state.template !== 'bg') return { typedInTab: tab }
  return state.forkParentSessionId === undefined ? { movedInTab: tab } : {}
}

// CC§5
export function settingsFilesNamedByJobs(): string[] {
  let jobs: string[]
  try {
    jobs = fs.readdirSync(JOBS_DIR)
  } catch {
    return []
  }
  return jobs.flatMap((job) => {
    try {
      const state = fs.readFileSync(path.join(JOBS_DIR, job, 'state.json'), 'utf8')
      return settingsFileOf(JSON.parse(state)) ?? []
    } catch {
      return []
    }
  })
}

function copyFrom(entry: JobEntry, state: JobState): BackgroundCopy | undefined {
  const { jobId, sessionId, cwd, promptedAt, statusUpdatedAt } = entry
  if (entry.spare) return undefined
  if (typeof jobId !== 'string' || typeof sessionId !== 'string' || typeof cwd !== 'string')
    return undefined
  const forkedFrom =
    typeof state.forkParentSessionId === 'string' ? state.forkParentSessionId : undefined
  const status = statusOf(entry.status)
  const asks = asksOf(status, state.needs)
  const name = entry.name === jobId ? state.intent : entry.name
  return {
    jobId,
    sessionId,
    cwd,
    forkedFrom,
    ...tabItCameFrom(state),
    typedAt: typeof state.createdAt === 'string' ? Date.parse(state.createdAt) : undefined,
    name: typeof name === 'string' ? cutToATitle(name) : undefined,
    status,
    ...(asks && { asks }),
    promptedAt,
    statusUpdatedAt
  }
}

function copySaid(line: string): BackgroundCopy | undefined {
  const [start, entryText, stateText] = line.slice(BACKGROUND_COPY_LINE.length).split('\t')
  const entry = JSON.parse(entryText)
  return sameStart(start, entry.procStart) ? copyFrom(entry, JSON.parse(stateText)) : undefined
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
  parentsFile(): string
  sessionInTab(tabId: string, when: number): string | undefined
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
  private everyJobOn = new Map<string, BackgroundCopy[]>()
  private readonly parents: PrivateRecordFile<string>
  private told = new Map<string, Told>()
  private hidden = new Set<string>()
  private lastRead = new Map<string, { process: string; copy: BackgroundCopy }>()
  private looking?: Promise<void>

  constructor(private d: BackgroundCopiesDeps) {
    this.parents = new PrivateRecordFile(() => d.parentsFile())
  }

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
    const known = this.everyJobOn.get(host) ?? []
    const lines = said.filter((line) => line.startsWith(BACKGROUND_COPY_LINE))
    this.heard(
      host,
      lines.flatMap((line) => {
        try {
          return copySaid(line) ?? []
        } catch (caughtHalfWritten) {
          return known.filter(({ jobId }) => line.includes(`"${jobId}"`))
        }
      })
    )
  }

  oneThatWorksIn(there: (cwd: string, host: string) => boolean): string | undefined {
    for (const [host, jobs] of this.everyJobOn)
      for (const { cwd, sessionId, name } of jobs)
        if (there(cwd, host)) return this.d.titleOf(sessionId) ?? name ?? sessionId
    return undefined
  }

  jobHolding(sessionId: string): string | undefined {
    return this.jobOf(sessionId)?.jobId
  }

  tabItMovedIn(sessionId: string): string | undefined {
    return this.jobOf(sessionId)?.movedInTab
  }

  private jobOf(sessionId: string): BackgroundCopy | undefined {
    return [...this.everyJobOn.values()].flat().find((job) => job.sessionId === sessionId)
  }

  stopped(jobId: string): void {
    for (const [machine, jobs] of this.everyJobOn)
      if (jobs.some((job) => job.jobId === jobId))
        this.heard(
          machine,
          jobs.filter((job) => job.jobId !== jobId)
        )
  }

  carriedOn(from: string, to: string): void {
    const parent = this.parents.get()[from]
    if (parent) this.sitsUnder(to, parent)
    this.itsOwnSitUnder(from, to)
  }

  forget(sessionId: string): void {
    const parent = this.parents.get()[sessionId]
    if (parent) this.itsOwnSitUnder(sessionId, parent)
  }

  rowOf(sessionId: string): { parentId?: string; inBackground?: InBackground } {
    const copy = this.running(sessionId)
    return {
      parentId: this.parents.get()[sessionId],
      inBackground: copy && { status: copy.status, ...(copy.asks && { asks: copy.asks }) }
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

  private sitsUnder(sessionId: string, parentId: string): void {
    const parents = this.parents.get()
    if (parents[sessionId] === parentId) return
    parents[sessionId] = parentId
    this.parents.save()
  }

  private itsOwnSitUnder(sessionId: string, parentId: string): void {
    for (const [child, parent] of Object.entries(this.parents.get()))
      if (parent === sessionId) this.sitsUnder(child, parentId)
    this.parents.forget(sessionId)
  }

  private parentOf(copy: BackgroundCopy, itsSessionBefore: string | undefined): string | undefined {
    const { sessionId, forkedFrom, typedInTab, typedAt = Date.now() } = copy
    const parents = this.parents.get()
    return (
      parents[sessionId] ??
      (itsSessionBefore && parents[itsSessionBefore]) ??
      forkedFrom ??
      (typedInTab && this.d.sessionInTab(typedInTab, typedAt))
    )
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
    this.everyJobOn.set(machine, found)
    const before = this.onMachine.get(machine)
    const copies = found.filter((copy) => {
      const { jobId, sessionId, forkedFrom, typedInTab } = copy
      const parentId =
        forkedFrom || typedInTab ? this.parentOf(copy, before?.get(jobId)?.sessionId) : undefined
      if (parentId === undefined) return this.d.joined(jobId)
      if (!before?.has(jobId) && !this.d.mayShow(sessionId, parentId)) return false
      this.sitsUnder(sessionId, parentId)
      return true
    })
    this.d.adopt(copies.map((copy) => copy.sessionId))
    const now = new Map(copies.map((copy) => [copy.jobId, copy]))
    this.onMachine.set(machine, now)
    for (const { jobId, sessionId } of before?.values() ?? []) {
      const next = now.get(jobId)
      if (next?.sessionId !== sessionId) this.left(sessionId, next?.sessionId)
    }
    for (const copy of copies) this.tellAbout(copy, !before || this.hidden.has(copy.jobId))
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
      !asks &&
      (was ? was.status !== status || was.promptedAt !== promptedAt : !wasThereAtTheFirstLook)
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
