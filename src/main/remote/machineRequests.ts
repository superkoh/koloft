import fs from 'fs'
import path from 'path'
import { refused, type AgentReply } from '@core/command'
import type { PtyManager } from '../ptyManager'
import type { Machine, RequestCallerState } from '../host/machine'
import { NOT_ITS_PASS, REQUEST_NAME, replyJson, tabSpokenFor } from '../agentRequests'
import { withAsyncLivenessCheck } from '../callerLiveness'
import { holdsPass, isStartedBeforeTabPasses, msSpokenFor, tabSpeakingAs } from '../tabPass'
import { attachedToAnAgentThatKeptRunning } from '../tabIds'
import {
  oncePerName,
  watchAndSweepJsonDrops,
  writeWholeBeforeVisible,
  type DropHandlerFor
} from '../jsonDrops'
import { hookMirrorWatches } from './hookMirrorWatches'
import { requestOnTheBell, type RequestOnTheBell } from './install'
import { mirrorHookDir } from './paths'

export interface MachineRequestDeps {
  pty: Pick<PtyManager, 'get'>
  hosts: { machine(name: string): Machine }
  remoteTargets(): { host: string; paths: string[] }[]
  userData(): string
  machineOfTab(tabId: string): string | undefined
  tabOfTmuxSession(host: string, name: string): string | undefined
  sessionIdOf(tabId: string): string | undefined
  cameToTheMirrorThisRun(machine: string, file: string): boolean
  agentReply(
    tabId: string | undefined,
    raw: unknown,
    stillWaiting?: () => boolean
  ): Promise<AgentReply>
}

class CallerOnTheMachine {
  private state: 'unseen' | 'runs' | 'stopped' = 'unseen'
  private asked = false
  private checking?: Promise<void>

  constructor(
    private host: Machine,
    private requestId: string,
    private pid: number
  ) {}

  stillWaiting = (): boolean => {
    this.asked = true
    void this.check()
    return this.state !== 'stopped'
  }

  verifyStillWaiting = async (): Promise<boolean> => {
    this.asked = true
    return !(await this.stoppedWaiting())
  }

  async stoppedWaiting(): Promise<boolean> {
    if (this.asked && this.state !== 'stopped') {
      await this.checking
      await this.check()
    }
    return this.state === 'stopped'
  }

  private check(): Promise<void> {
    this.checking ??= this.host
      .requestCallerWaits(this.requestId, this.pid)
      .catch(() => undefined)
      .then((seen) => {
        this.checking = undefined
        if (seen === 'request-gone' || (seen === 'gone' && this.state === 'runs'))
          this.state = 'stopped'
        else if (seen === 'runs' && this.state === 'unseen') this.state = 'runs'
      })
    return this.checking
  }
}

const A_PULL_USUALLY_BRINGS_A_REQUEST_WITHIN_MS = 2000
const A_SLOW_LINE_AND_A_TYPED_PASSWORD_BRING_A_TAB_BACK_WITHIN_MS = 120_000
const tooLateForItsPage = (age: number): boolean =>
  age > A_SLOW_LINE_AND_A_TYPED_PASSWORD_BRING_A_TAB_BACK_WITHIN_MS

export class MachineRequests {
  private requestsFrom = new Map<string, DropHandlerFor>()
  private saidByTheBell = new Map<string, Map<string, ReturnType<typeof setTimeout>>>()
  private watchedHookMirrors = hookMirrorWatches(
    () => this.d.userData(),
    () => this.d.remoteTargets(),
    (dir, host) => {
      const drops = this.watchMachineDrops(dir, host)
      return () => {
        this.requestsFrom.delete(host)
        drops?.close()
      }
    }
  )

  constructor(private d: MachineRequestDeps) {}

  watchRemoteHookMirrors(): void {
    this.watchedHookMirrors()
  }

  private watchMachineDrops(dir: string, machine: string): fs.FSWatcher | null {
    const agentRequest = oncePerName((name) => {
      const id = REQUEST_NAME.exec(name)?.[1]
      return id ? (raw): void => this.answerMachineRequest(machine, id, raw) : null
    })
    const onceItsCallerIsKnown = this.onceItsCallerIsKnown(machine, agentRequest)
    this.requestsFrom.set(machine, onceItsCallerIsKnown)
    return watchAndSweepJsonDrops(dir, onceItsCallerIsKnown, onceItsCallerIsKnown)
  }

  private onceItsCallerIsKnown(machine: string, agentRequest: DropHandlerFor): DropHandlerFor {
    const waitedToBeKnownSince = new Map<string, number>()
    const callerAskedAbout = new Set<string>()
    return (name) => {
      const answer = agentRequest(name)
      if (!answer) return null
      return (raw, full): void => {
        const noOneWaits = this.wantsNoAnswer(raw)
        const copy = this.mirrored(machine, name)
        const copiedByAnEarlierRun = !this.d.cameToTheMirrorThisRun(machine, copy)
        if (callerAskedAbout.has(name) || (copiedByAnEarlierRun && !noOneWaits)) return
        const [, id] = REQUEST_NAME.exec(name)!
        const host = this.d.hosts.machine(machine)
        if (copiedByAnEarlierRun || this.waitsToBeKnown(machine, raw)) {
          const since = waitedToBeKnownSince.get(name) ?? Date.now()
          waitedToBeKnownSince.set(name, since)
          if (noOneWaits && tooLateForItsPage(Date.now() - since)) {
            callerAskedAbout.add(name)
            return void host.answerRequest(id, null)
          }
          const tmux = (raw as { tmux?: string } | null)?.tmux ?? ''
          const tabId = this.d.tabOfTmuxSession(machine, tmux)
          if (tabId) void host.tmux.speakForWhoRanThere(tabId, tmux)
          return
        }
        if (!waitedToBeKnownSince.has(name) && !this.sentBeforeItsTabAttached(raw))
          return answer(raw, full)
        callerAskedAbout.add(name)
        const asked = noOneWaits
          ? this.pageStillWanted(host, id, (raw as { tabId: string }).tabId)
          : host.requestCallerWaits(id, (raw as { pid: number }).pid)
        void asked
          .catch(() => undefined)
          .then((seen) => {
            if (seen === 'runs' || seen === 'runs-in-a-namespace') answer(raw, full)
            else if (seen === 'gone') void host.answerRequest(id, null)
            else if (!seen) callerAskedAbout.delete(name)
          })
      }
    }
  }

  private async pageStillWanted(
    host: Machine,
    requestId: string,
    tabId: string
  ): Promise<RequestCallerState | undefined> {
    const age = await host.requestAgeMs(requestId)
    if (age === undefined) return undefined
    const sentOnceItsTabWasBack = age < msSpokenFor(tabId)
    return tooLateForItsPage(age) && !sentOnceItsTabWasBack ? 'gone' : 'runs'
  }

  bellSaid(machine: string, line: string): void {
    const said = requestOnTheBell(line)
    if (!said) return
    const waiting = this.saidByTheBell.get(machine) ?? new Map()
    this.saidByTheBell.set(machine, waiting)
    clearTimeout(waiting.get(said.name))
    waiting.delete(said.name)
    if (said.takenBack) return
    let request: unknown
    try {
      request = JSON.parse(said.request)
    } catch {
      return
    }
    const answerUnlessAPullBroughtIt = (): void => {
      const answer = this.requestsFrom.get(machine)?.(said.name)
      if (answer && !this.knowsWhoAsks(machine, request, said)) {
        if (this.waitsToBeKnown(machine, request)) answer(request, said.name)
        return lookAgainSoon()
      }
      waiting.delete(said.name)
      if (!answer) return
      if (said.ownerWords !== undefined)
        writeWholeBeforeVisible(
          this.mirrored(machine, `${said.hooksWriteAs}.said`),
          said.ownerWords
        )
      answer(request, said.name)
      writeWholeBeforeVisible(this.mirrored(machine, said.name), said.request)
    }
    const lookAgainSoon = (): void =>
      void waiting.set(
        said.name,
        setTimeout(answerUnlessAPullBroughtIt, A_PULL_USUALLY_BRINGS_A_REQUEST_WITHIN_MS).unref()
      )
    lookAgainSoon()
  }

  bellSilent(machine: string): void {
    for (const timer of this.saidByTheBell.get(machine)?.values() ?? []) clearTimeout(timer)
    this.saidByTheBell.delete(machine)
  }

  private mirrored(machine: string, name: string): string {
    return path.join(mirrorHookDir(this.d.userData(), machine), name)
  }

  private knowsWhoAsks(machine: string, request: unknown, said: RequestOnTheBell): boolean {
    const { tabId } = this.callerOnMachine(machine, request)
    if (!tabId) return !this.waitsToBeKnown(machine, request)
    const sessionId = this.d.sessionIdOf(tabId)
    if (!sessionId) return false
    if (said.sessionNote === undefined) return true
    if (said.sessionNote.includes(`"sessionId":"${sessionId}"`)) return true
    try {
      const pulled = fs.readFileSync(this.mirrored(machine, `${said.hooksWriteAs}.json`), 'utf8')
      return pulled === said.sessionNote
    } catch {
      return false
    }
  }

  // ADR-0052
  private callerOnMachine(machine: string, raw: unknown): { tabId?: string; refusal?: string } {
    const r = (raw ?? {}) as { tabId?: unknown; tmux?: unknown; pass?: unknown }
    if (typeof r.pass === 'string' && r.pass) {
      const named = typeof r.tabId === 'string' ? r.tabId : ''
      const asked = tabSpeakingAs(named)
      const facts = this.d.pty.get(asked)
      if (!facts) return {}
      if (!holdsPass(named, r.pass)) return { refusal: NOT_ITS_PASS }
      const tabId = tabSpokenFor(asked, facts)
      return this.liveTabOnMachine(machine, tabId) === tabId ? { tabId } : {}
    }
    const named = this.namedOnMachine(machine, r)
    if (!named) return {}
    return isStartedBeforeTabPasses(named) ? { tabId: named } : { refusal: NOT_ITS_PASS }
  }

  private liveTabOnMachine(machine: string, tabId: string): string | undefined {
    return this.d.machineOfTab(tabId) === machine && this.d.pty.get(tabId) ? tabId : undefined
  }

  private namedOnMachine(
    machine: string,
    r: { tabId?: unknown; tmux?: unknown }
  ): string | undefined {
    const tmux = typeof r.tmux === 'string' ? r.tmux : ''
    const byTmux = tmux && this.d.tabOfTmuxSession(machine, tmux)
    if (byTmux) return byTmux
    const asked = typeof r.tabId === 'string' ? r.tabId : ''
    const facts = this.d.pty.get(asked)
    return this.liveTabOnMachine(machine, facts ? tabSpokenFor(asked, facts) : asked)
  }

  private fromOwnWorkbenchShell(raw: unknown): boolean {
    const { tabId } = (raw ?? {}) as { tabId?: unknown }
    return typeof tabId === 'string' && !!this.d.pty.get(tabId)?.util
  }

  private wantsNoAnswer(raw: unknown): boolean {
    return (raw as { reply?: unknown } | null)?.reply === false
  }

  private waitsToBeKnown(machine: string, raw: unknown): boolean {
    const { tabId, refusal } = this.callerOnMachine(machine, raw)
    if (refusal) return false
    if (!tabId) return !this.fromOwnWorkbenchShell(raw)
    return attachedToAnAgentThatKeptRunning(tabId) && !this.d.sessionIdOf(tabId)
  }

  // ADR-0052
  private sentBeforeItsTabAttached(raw: unknown): boolean {
    const { tabId, tmux } = raw as { tabId?: unknown; tmux?: unknown }
    const mayBeEarly = !!tmux || this.wantsNoAnswer(raw)
    return typeof tabId === 'string' && mayBeEarly && tabSpeakingAs(tabId) !== tabId
  }

  private answerMachineRequest(machine: string, requestId: string, raw: unknown): void {
    const { tabId, refusal } = this.callerOnMachine(machine, raw)
    const host = this.d.hosts.machine(machine)
    const noOneWaits = this.wantsNoAnswer(raw)
    if (!tabId && !refusal && !this.fromOwnWorkbenchShell(raw)) {
      if (noOneWaits) void host.answerRequest(requestId, null)
      return
    }
    const pid = (raw as { pid?: unknown } | null)?.pid
    const caller =
      noOneWaits || typeof pid !== 'number'
        ? undefined
        : new CallerOnTheMachine(host, requestId, pid)
    const stillWaiting =
      caller && withAsyncLivenessCheck(caller.stillWaiting, caller.verifyStillWaiting)
    const replied = refusal
      ? Promise.resolve(refused(refusal))
      : this.d.agentReply(tabId, raw, stillWaiting)
    void replied.then(async (reply) => {
      const nobodyReads = noOneWaits || !!(await caller?.stoppedWaiting())
      await host.answerRequest(requestId, nobodyReads ? null : replyJson(reply))
    })
  }
}
